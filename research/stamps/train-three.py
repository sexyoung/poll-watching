"""Fit the locked compact yellow StampNet on manually inspected cells."""
import argparse
import base64
from copy import deepcopy
import csv
import json
from pathlib import Path

import torch
from torch.nn import functional as F

from train import StampNet, normalize

HERE = Path(__file__).resolve().parent


def existing_samples(folder):
    # Keep the same bank of three-column examples for both specialists.
    # Only the newly collected rows change their column count.
    with (HERE / 'compact-stamps.csv').open() as labels:
        for row in csv.DictReader(labels):
            if int(row['count']) != 3 or row['split'] != 'train':
                continue
            samples = (folder / (row['clip'] + '.cells')).read_text().splitlines()
            if json.loads(samples[0])['count'] != 3:
                raise ValueError('Unexpected number of columns')
            for sample in map(json.loads, samples[1:]):
                if float(row['start']) <= sample['time'] <= float(row['end']):
                    yield dict(grid=sample['patches'], num=int(row['label']))


def tensors(rows, count=3):
    if not rows or not all(1 <= r['num'] <= count for r in rows):
        raise ValueError('Missing or invalid annotations')
    raw = bytearray().join(base64.b64decode(r['grid']) for r in rows)
    data = torch.frombuffer(raw, dtype=torch.uint8).reshape(len(rows)*count, 1, 20, 20)
    labels = torch.tensor([r['num'] for r in rows])
    return normalize(data), (torch.arange(1, count + 1)[None, :] == labels[:, None]).flatten().float()


def train(folder, samples, output, count=3):
    torch.set_num_threads(2)
    torch.manual_seed(107)
    net = StampNet()
    weights = json.loads((HERE.parents[1] / 'src/stamp-model.json').read_text())
    with torch.no_grad():
        for param, values in zip(net.parameters(), weights, strict=True):
            param.copy_(torch.tensor(values).reshape_as(param))
    old, targets = tensors(list(existing_samples(folder)))
    fresh, labels = tensors([r for r in json.loads(samples.read_text()) if r['split'] == 'train'], count)
    print(len(old), 'original cells,', len(fresh), 'additional cells')
    # Distill the original margins so that a handful of dim or bent sheets
    # cannot replace the existing evidence from two other polling stations.
    teacher = deepcopy(net).eval().requires_grad_(False)
    baseline = teacher(old)
    optimizer = torch.optim.AdamW(net.parameters(), lr=.00035)
    for step in range(160):
        ids = torch.randint(len(fresh), (128,))
        prior = torch.randint(len(old), (128,))
        x = fresh[ids] * (torch.rand(len(ids), 1, 1, 1) * .55 + .78)
        if step % 2:
            x = x.flip(-1)
        if step % 3:
            x = (x + .05 * torch.randn_like(x)).clamp(-2, 3)
        new, keep = net(torch.cat([x, old[prior]])).chunk(2)
        loss = F.binary_cross_entropy_with_logits(new, labels[ids])
        loss += .22 * F.smooth_l1_loss(keep, baseline[prior])
        loss += .20 * F.binary_cross_entropy_with_logits(keep, targets[prior])
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
    model = [[round(a, 8) for a in p.detach().flatten().tolist()] for p in net.parameters()]
    output.write_text(json.dumps(model, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('samples', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--count', type=int, choices=(2, 3), default=3)
    args = parser.parse_args()
    train(args.original, args.samples, args.output, args.count)
