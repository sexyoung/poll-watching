"""Adapt StampNet to manually reviewed short/white ballots, retaining six-column training data."""
import argparse
import csv
import json
from pathlib import Path
import torch
import torch.nn.functional as F
from train import StampNet, normalize, load, check

here = Path(__file__).parent


def fit(known, extra, output):
    def tensors(groups):
        x, y = [], []
        for _, cells, label in groups:
            x.append(cells.flatten(0, 1))
            y.append((torch.arange(1, cells.size(1)+1) == label).repeat(len(cells)))
        x, y = torch.cat(x), torch.cat(y)
        keep = x.amax((1, 2)) > 0
        print(len(groups), 'events', int(keep.sum()), 'visible cells', int(y[keep].sum()), 'marked')
        return normalize(x[keep, None]), y[keep].float()

    original, old_labels = tensors(known)
    added, labels = tensors(extra)
    net = StampNet()
    weights = json.loads((here/'stamp-v2.json').read_text())
    with torch.no_grad():
        for p, a in zip(net.parameters(), weights, strict=True):
            p.copy_(torch.tensor(a).reshape_as(p))
    opt = torch.optim.AdamW(net.parameters(), lr=.00035)
    for epoch in range(1, 13):
        for idx in torch.randperm(len(original)).split(192):
            new = torch.randint(len(added), (48,))
            x = torch.cat([original[idx], added[new]])
            y = torch.cat([old_labels[idx], labels[new]])
            if torch.rand(()) < .5:
                x = x.flip(-1)
            if torch.rand(()) < .5:
                x = x.flip(-2)
            # Random ink contrast, blur and sensor noise.
            x = x.lerp(F.avg_pool2d(x, 3, 1, 1, count_include_pad=False), torch.rand(len(x), 1, 1, 1)*.32)
            x = x * (.55 + torch.rand(len(x), 1, 1, 1)) + torch.randn_like(x)*.05
            logits = net(x.clamp(-2, 3))
            per_cell = F.binary_cross_entropy_with_logits(logits, y, reduction='none', pos_weight=torch.tensor(1.6))
            # The reference applies to a lift. A single frame can be unreadable or misaligned.
            confidence = 1 - (logits.detach().sigmoid() - y).abs()
            loss = (per_cell * (.35 + .65 * (confidence * 4).clamp_max(1))).mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
        if epoch in (3, 6, 12):
            params = [[round(v, 7) for v in p.detach().flatten().tolist()] for p in net.parameters()]
            (output/f'stamp-{epoch}.json').write_text(json.dumps(params, separators=(',', ':'))+'\n')
    return net.eval()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('old', type=Path)
    p.add_argument('compact', type=Path)
    p.add_argument('output', type=Path)
    args = p.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    with (here/'labels-v2.csv').open(encoding='utf-8-sig') as f:
        rows = list(csv.DictReader(f))
    old = [g for i in ('0011', '1685') for g in load(args.old/(i+'.cells'), rows, 'train')]
    with (here/'compact-stamps.csv').open() as f:
        windows = list(csv.DictReader(f))
    extra = []
    for clip in sorted({r['clip'] for r in windows}):
        labels = [r for r in windows if r['clip'] == clip]
        extra.extend(load(args.compact/(clip+'.cells'), labels, 'train'))
    net = fit(old, extra, args.output)
    check(net, [g for i in ('0010','1684') for g in load(args.old/(i+'.cells'), rows, 'validation')])
