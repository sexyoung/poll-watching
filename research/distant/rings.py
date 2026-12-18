"""Train a shared per-column classifier from labelled presentations, never from audio."""
import argparse
import base64
import csv
import json
from pathlib import Path
import sys

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from timeline.tracking import pair
from validity.train import templates

torch.set_num_threads(3)


class Rings(nn.Module):
    def __init__(self, view):
        super().__init__()
        self.view = view
        n = dict(raw=3, contrast=2, both=5)[view]
        self.net = nn.Sequential(
            nn.Conv2d(n, 12, 3, padding=1), nn.BatchNorm2d(12), nn.ReLU(),
            nn.Conv2d(12, 16, 3, stride=2, padding=1), nn.BatchNorm2d(16), nn.ReLU(),
            nn.Conv2d(16, 20, 3, stride=2, padding=1), nn.BatchNorm2d(20), nn.ReLU(),
            nn.Flatten(), nn.Dropout(.25), nn.Linear(320, 1),
        )

    def forward(self, cells):
        x = cells.float()
        # Keep unthresholded RGB information even when adaptive contrast
        # clips a shadow. The second residual suppresses printed rules.
        g = x[:, 1:2]
        raw = torch.cat([(g-205)/48, (x[:, :1]-g)/16, (g-x[:, 2:])/64], 1)
        z = g - g.mean((2, 3), keepdim=True)
        norm = (z / (z.square().mean((2, 3), keepdim=True) + 9).sqrt()).clamp(-3, 3)
        local = norm - norm.mean(2, keepdim=True) - norm.mean(3, keepdim=True)
        contrast = torch.cat([norm, local], 1)
        inputs = dict(raw=raw, contrast=contrast, both=torch.cat([raw, contrast], 1))
        return self.net(inputs[self.view]).flatten()


def examples(folder, name):
    rows = {r['i']: np.frombuffer(base64.b64decode(r['cells']), 'uint8').reshape(6, 3, 16, 16)
            for r in json.loads((folder / (name+'.json')).read_text())}
    events = json.loads((folder/'wide-result.json').read_text())['events']
    refs = list(csv.DictReader((HERE.parent/'timeline/n07y.csv').open()))
    for r in refs:
        for field in ['start', 'end']:
            r[field] = float(r[field])
    pairs, _ = pair(refs, events)
    train, val = [], []
    for r, event in zip(refs, pairs, strict=True):
        if r['start'] >= 1300 or r['label'] == '?' or 'missing' in event:
            continue
        first, last = round(event['start']*10), round(event['end']*10)
        assert last < (10000 if r['start'] < 1000 else 13000)
        bag = [rows[i] for i in range(first, last+1) if i in rows]
        if bag:
            target = train if r['start'] < 1000 else val
            target.append((np.stack(bag), int(r['label']) - 1))
    return train, val


def simulate(train, pdf, rng):
    masks = [m for split, kind, m in templates(pdf).values() if kind == 1 and split == 'train']
    clean = np.concatenate([np.delete(b, n, axis=1).reshape(-1, 3, 16, 16) for b, n in train])
    cells = clean[rng.integers(len(clean), size=5000)].astype('float32')
    for cell in cells[::2]:
        mask = masks[rng.integers(len(masks))]
        k = rng.uniform(5, 9) / max(mask.shape)
        mark = cv2.resize(mask, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
        alpha = np.zeros((16, 16), 'float32')
        h, w = mark.shape
        x, y = rng.integers(1, 16-w), rng.integers(2, 17-h)
        alpha[y:y+h, x:x+w] = mark
        opacity = rng.uniform(14, 75)
        shade = cv2.GaussianBlur(alpha, (7, 7), rng.uniform(.5, 1.6)) * opacity
        cell -= shade[None] * np.array([rng.uniform(.7, 1), 1, rng.uniform(.65, 1.1)])[:, None, None]
    return torch.from_numpy(cells), (torch.arange(len(cells)) % 2 == 0).float()


def augment(x):
    x = x.float()
    shape = (len(x), 1, 1, 1)
    x = torch.where(torch.rand(shape) < .5, x.flip(3), x)
    m = x.mean((2, 3), keepdim=True)
    return (m + (x-m)*(.65+torch.rand(shape)*.8) + torch.randn(shape)*9 +
            torch.randn_like(x)*torch.rand(shape)*1.6).round().clamp(0, 255)


def pool(scores):
    return scores.topk(min(3, len(scores)), 0).values.mean(0)


@torch.no_grad()
def evaluate(net, val):
    net.eval()
    pred = net(torch.from_numpy(np.concatenate([b for b, _ in val])).flatten(0, 1)).view(-1, 6)
    parts = pred.split([len(b) for b, _ in val])
    logits = torch.stack([pool(p) for p in parts])
    y = torch.tensor([n for _, n in val])
    loss = F.cross_entropy(logits, y) + .3*F.binary_cross_entropy_with_logits(logits, F.one_hot(y, 6).float())
    return float(loss), int((logits.argmax(1) == y).sum()), logits


def train_model(args):
    rng = np.random.default_rng(28)
    torch.manual_seed(28)
    train, val = examples(args.folder, args.data)
    print('train / val', len(train), len(val), flush=True)
    net = Rings(args.view)
    opt = torch.optim.AdamW(net.parameters(), lr=.002)
    x, y = simulate(train, args.pdf, rng)
    best = float('inf')
    for epoch in range(36):
        net.train()
        if epoch < 6:
            for idx in torch.randperm(len(x)).split(192):
                loss = F.binary_cross_entropy_with_logits(net(augment(x[idx])), y[idx])
                opt.zero_grad()
                loss.backward()
                opt.step()
        else:
            for idx in torch.randperm(len(train)).split(16):
                bags = [train[i] for i in idx]
                y = torch.tensor([n for _, n in bags])
                imgs = torch.from_numpy(np.concatenate([b for b, _ in bags]))
                score = net(augment(imgs.flatten(0, 1))).reshape(-1, 6)
                groups = score.split([len(b) for b, _ in bags])
                logits = torch.stack([pool(p) for p in groups])
                loss = F.cross_entropy(logits, y) + F.binary_cross_entropy_with_logits(logits, F.one_hot(y, 6).float())
                opt.zero_grad()
                loss.backward()
                opt.step()
        value, hits, logits = evaluate(net, val)
        if value < best:
            best = value
            print(epoch, round(value, 3), hits, flush=True)
            torch.save(net.state_dict(), args.out.with_suffix('.pt'))
    net.load_state_dict(torch.load(args.out.with_suffix('.pt'), weights_only=True))
    _, _, logits = evaluate(net, val)
    np.savetxt(args.out.with_suffix('.val'), np.column_stack(([n+1 for _,n in val], logits.numpy())), fmt='%.3f')
    torch.onnx.export(net, torch.zeros(6, 3, 16, 16, dtype=torch.uint8), args.out,
                      input_names=['cells'], output_names=['scores'], opset_version=17, dynamo=False)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('folder', type=Path)
    p.add_argument('pdf', type=Path)
    p.add_argument('out', type=Path)
    p.add_argument('--view', default='both', choices=['both', 'raw', 'contrast'])
    p.add_argument('--data', default='ring-train')
    train_model(p.parse_args())
