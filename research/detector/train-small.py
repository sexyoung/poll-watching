"""Fine-tune the small yellow proposal detector. No vote labels or audio."""
import argparse
import csv
import json
from copy import deepcopy
from pathlib import Path

import numpy as np
import onnx
import torch
from torch.nn import functional as F

from train import BASE, Detector, augment, load, validate


def small_samples(directory):
    # Review crops surround the paper. They are NOT corner annotations.
    # Discard ambiguous matches, and never infer a negative from a missed lift.
    active = {}
    with (BASE.parent / 'timeline/n07y.csv').open() as f:
        for r in csv.DictReader(f):
            start, end = [round(float(r[k]) * 10) for k in ('start', 'end')]
            if start >= 13000:
                break
            assert end < (10000 if start < 10000 else 13000)
            for n in range(start, end + 1):
                active[n] = (r['event'], int(r['x']) + 118, int(r['y']) + 65)
    boxes = json.loads((directory / 'small.json').read_text())
    rgb = np.memmap(directory / 'small.rgb', dtype='u1', mode='r').reshape(len(boxes), 3, 40, 64)
    samples = [[], []]
    for image, box in zip(rgb, boxes, strict=True):
        n, x, y, w, h = (box[k] for k in ('n', 'x', 'y', 'w', 'h'))
        assert 0 <= n < 13000
        if n in active:
            key, cx, cy = active[n]
            if w < 116 or h < 48 or w > 2.7 * h or abs(x + w/2 - cx) > 67 or abs(y + h/2 - cy) > 80:
                continue
            samples[n >= 10000].append((image, 1, key))
        elif n < 4800:
            samples[0].append((image, 0, None))
    for group in samples:
        x, y, keys = zip(*group)
        print('patches, positive, lifts', len(x), sum(y), len(set(keys) - {None}))
        yield torch.tensor(np.stack(x), dtype=torch.float32), torch.tensor(y, dtype=torch.float32)


def train(directory, original, output, include_background=False):
    (old, labels), valid = load(original, BASE / 'labels.csv')
    (x, y), (hold, expected) = small_samples(directory)
    net = Detector()
    base = onnx.load(BASE.parents[1] / 'public/models/ballot-detector.onnx')
    net.load_state_dict({p.name: torch.tensor(onnx.numpy_helper.to_array(p)) for p in base.graph.initializer})
    optimizer = torch.optim.AdamW(net.parameters(), lr=.00018)
    best = -1
    for epoch in range(17):
        if epoch:
            net.train()
            for ids in torch.randperm(len(x)).split(48):
                ref = torch.randint(len(old), (80,))
                a, b = augment(old[ref], labels[ref])
                c, _ = augment(x[ids], torch.zeros(len(ids), 9))
                # Vary the effective resolution and simulate motion smear.
                if torch.rand(()) < .5:
                    c = F.avg_pool2d(c, (3, 5), stride=1, padding=(1, 2), count_include_pad=False)
                result = net(torch.cat((a, c)))
                target = torch.cat((b[:, 0], y[ids]))
                loss = F.binary_cross_entropy_with_logits(result[:, 0], target)
                # Only the original outlined dataset supervises the corners.
                keep = b[:, 0].bool()
                loss += 6 * F.smooth_l1_loss(result[:len(b)][keep, 1:], b[keep, 1:], beta=.06)
                optimizer.zero_grad()
                loss.backward()
                optimizer.step()
        if epoch % 2 == 0:
            net.eval()
            with torch.no_grad():
                original_f1 = validate(net, *valid)
                positive = net(hold)[:, 0].sigmoid() >= .9
                tp = int((positive & expected.bool()).sum())
                score = original_f1 + 2 * tp / (int(positive.sum()) + int(expected.sum()))
                print('epoch', epoch, 'new TP', tp, 'FP', int(positive.sum()) - tp)
                if epoch and score > best:
                    best, selected, state = score, epoch, deepcopy(net.state_dict())
    print('selected', selected)
    net.load_state_dict(state)
    if include_background:
        from small_background import refine
        refine(net, old, labels, x, y)
        validate(net, *valid)
        with torch.no_grad():
            positives = net(hold)[:, 0].sigmoid() >= .9
            print('Small validation recalled', int((positives & expected.bool()).sum()), 'of', int(expected.sum()))
    torch.onnx.export(net, x[:1], output, input_names=['patches'], output_names=['detections'],
                      dynamic_axes={'patches': {0: 'batch'}, 'detections': {0: 'batch'}},
                      opset_version=17, dynamo=False)
    onnx.checker.check_model(str(output))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('directory', type=Path)
    p.add_argument('original', type=Path)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--with-background', action='store_true', help='Include reviewed false detections from IMG_0077')
    args = p.parse_args()
    train(args.directory, args.original, args.output, args.with_background)
