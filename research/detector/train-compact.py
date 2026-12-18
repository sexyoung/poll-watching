"""Fine-tune the detector on visually reviewed proposals, preserving the original corner targets."""
import argparse
import csv
import json
from pathlib import Path

import numpy as np
import onnx
import torch
from torch.nn import functional as F

from train import BASE, KEYS, Detector, augment, load, validate


def compact(directory, filename='compact-labels.csv'):
    with (BASE / filename).open() as f:
        rows = list(csv.DictReader(f))
    images, labels = [], []
    for name in sorted({r['video'] for r in rows}):
        boxes = json.loads((directory / (name + '.json')).read_text())
        index = {tuple(str(b[k]) for k in KEYS): i for i, b in enumerate(boxes)}
        patches = np.memmap(directory / (name + '.rgb'), dtype='u1', mode='r').reshape(len(boxes), 3, 40, 64)
        for r in rows:
            if r['video'] != name:
                continue
            key = (r['frame'], *(r[k] for k in KEYS[1:]))
            images.append(patches[index[key]].copy())
            labels.append(int(r['target']))
    print('New positive / negative patches', sum(labels), len(labels) - sum(labels))
    return torch.tensor(np.stack(images), dtype=torch.float), torch.tensor(labels, dtype=torch.float)


def rotate_compact(x):
    # Sample the surrounding rectangular patch after a simulated in-plane
    # rotation. The tight proposal grows on both axes as the sheet tilts.
    angle = (torch.rand(len(x)) - .5) * .82
    c, s = angle.cos(), angle.sin()
    scale = c + s.abs()
    transform = torch.zeros(len(x), 2, 3)
    transform[:, 0, 0] = transform[:, 1, 1] = c * scale
    transform[:, 0, 1] = s * scale * 1.25
    transform[:, 1, 0] = -s * scale * .8
    grid = F.affine_grid(transform, x.shape, align_corners=False)
    return F.grid_sample(x, grid, padding_mode='border', align_corners=False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('original', type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--extend', type=Path, help='Prior compact ONNX checkpoint for expanded-labels.csv')
    args = parser.parse_args()
    (old, labels), valid = load(args.original, BASE / 'labels.csv')
    x, y = compact(args.directory)
    if args.extend:
        if args.extend.resolve() == args.output.resolve():
            parser.error('Use a new output path to preserve the initial checkpoint')
        additional, targets = compact(args.directory, 'expanded-labels.csv')
        x, y = torch.cat([x, x, additional]), torch.cat([y, y, targets])
    net = Detector()
    base = onnx.load(args.extend or BASE.parents[1] / 'public/models/ballot-detector.onnx')
    net.load_state_dict({p.name: torch.tensor(onnx.numpy_helper.to_array(p)) for p in base.graph.initializer})
    validate(net.eval(), *valid)
    # The new annotations only label presence. Supervise corners on the old
    # manually outlined sheets, never treating a proposal as a precise outline.
    optimizer = torch.optim.AdamW(net.parameters(), lr=.000085 if args.extend else .00045)
    for epoch in range(12 if args.extend else 36):
        net.train()
        for ids in torch.randperm(len(x)).split(48):
            ref = torch.randint(len(old), (64,))
            a, b = augment(old[ref], labels[ref])
            c, _ = augment(rotate_compact(x[ids]), torch.zeros(len(ids), 9))
            result = net(torch.cat((a, c)))
            target = torch.cat((b[:, 0], y[ids]))
            loss = F.binary_cross_entropy_with_logits(result[:, 0], target)
            keep = b[:, 0].bool()
            if keep.any():
                loss += 6 * F.smooth_l1_loss(result[:len(b)][keep, 1:], b[keep, 1:], beta=.06)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
    validate(net.eval(), *valid)
    print('Training patches only')
    with torch.no_grad():
        z = net(x)[:, 0].sigmoid() >= .9
        print('TP FP FN', int((z & y.bool()).sum()), int((z & ~y.bool()).sum()), int((~z & y.bool()).sum()))
    torch.save(net.state_dict(), args.directory / ('expanded.pt' if args.extend else 'compact.pt'))
    torch.onnx.export(net, x[:1], args.output, input_names=['patches'], output_names=['detections'],
                      dynamic_axes={'patches': {0: 'batch'}, 'detections': {0: 'batch'}},
                      opset_version=17, dynamo=False)
    onnx.checker.check_model(str(args.output))
