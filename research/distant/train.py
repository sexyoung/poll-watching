"""Train shared per-cell weights, grouping all frames from one lift together."""
import argparse, base64, csv, json
from pathlib import Path
import numpy as np
import torch
from torch import nn

torch.set_num_threads(3)
MAX_FRAMES = 10


def features(groups):
    x = np.zeros((len(groups), MAX_FRAMES, 6, 144), np.float32)
    mask = np.zeros((len(groups), MAX_FRAMES), bool)
    for i, group in enumerate(groups):
        group = sorted(group, key=lambda f: -(f['quality'] + 2*f['pitch']))
        if group:
            large = sorted([r['pitch'] for r in group],reverse=True)
            cutoff = .84 * large[min(1,len(group)-1)]
            group = [r for r in group if r['pitch']>=cutoff]
        for k, f in enumerate(group[:MAX_FRAMES]):
            x[i, k] = np.frombuffer(base64.b64decode(f['cells']), 'u1').reshape(6, 144)
            mask[i, k] = True
    x = x.reshape(*x.shape[:-1], 12, 12)
    # Suppress vertical lines and tolerate washed out paper.
    x = (np.median(x, axis=-2, keepdims=True) + .4*x.mean(axis=(-2,-1),keepdims=True) - 1.4*x)
    x = np.clip(x / np.maximum(4, np.mean(abs(x),axis=(-2,-1), keepdims=True)), -2, 4)
    x = x.reshape(*x.shape[:-2],144)
    # Remove repeated grid lines. Compare each image with the other cells
    # without passing a column index, time, file or event id to the network.
    return torch.tensor(x - 0.6*np.median(x, axis=2, keepdims=True)), torch.tensor(mask)


def pool(net, x, mask):
    raw = net(x).squeeze(-1)
    top = raw.masked_fill(~mask[:, :, None], -100).topk(3, 1).values
    weights = (mask.sum(1, keepdims=True) > torch.arange(3)) * torch.tensor([1., .9, .7])
    return (top * weights[:, :, None]).sum(1) / weights.sum(1, keepdims=True).clamp_min(1)


def fit(x, mask, y, train, epochs, *, scales=None):
    torch.manual_seed(47)
    model = nn.Sequential(nn.Linear(144, 48), nn.ReLU(), nn.Linear(48, 1))
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.012, weight_decay=0.08)
    data, valid = x[train], mask[train]
    if scales is not None:
        views = torch.stack([data, *(v[train] for v in scales)])
        indices = torch.arange(len(data))
    target = y[train, None] == torch.arange(1,7)
    for _ in range(epochs):
        inputs = data
        if _ < epochs*.78:
            if scales is not None:
                # All frames and all six cells of one lift get the same zoom.
                inputs = views[torch.randint(len(views), (len(data),)), indices]
            aug = torch.rand(len(data),1,1,1)*.68 + .7
            inputs = nn.functional.dropout(inputs * aug, .18)
            if _%4 == 1:
                inputs = inputs.reshape(*inputs.shape[:-1],12,12).flip(-1).flatten(-2)
        logits = pool(model, inputs, valid)
        loss = nn.functional.softplus(torch.where(target, -logits + 1, logits + 1))
        loss = (loss * (1 + 2 * target)).mean() + .3 * nn.functional.cross_entropy(
            torch.cat([torch.zeros(len(logits),1),logits],1),y[train])
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
    return model


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('features', type=Path)
    parser.add_argument('labels', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--epochs', type=int, default=200)
    parser.add_argument('--folds', type=int, default=5)
    args = parser.parse_args()
    groups = json.loads(args.features.read_text())
    labels = list(csv.DictReader(args.labels.open()))
    assert len(labels) == len(groups) and all(int(l['event']) == i for i,l in enumerate(labels,1))
    for group, label in zip(groups, labels, strict=True):
        if label['label'] not in ('1','2','3','4','5','6','?','x'):
            raise ValueError('Unknown review label')
        if any(not float(label['start']) <= f['time'] <= float(label['end']) for f in group):
            raise ValueError('Wrong lift window for event ' + label['event'])
    x, mask = features(groups)
    y = torch.tensor([int(l['label']) if l['label'].isdigit() else 0 for l in labels])
    # '?' teaches abstention, not an invalid or unmarked vote. 'x' excludes
    # unpresented sheets. No labels from another recording enter this run.
    eligible = mask.any(1) & torch.tensor([r['label'] != 'x' for r in labels])
    all_scores = {}
    for k in range(args.folds+1):
        # Contiguous time blocks prevent an event leaking adjacent frames.
        test = torch.arange(len(y))*args.folds//len(y) == k
        model = fit(x, mask, y, eligible & ~test, args.epochs)
        with torch.no_grad():
            pred = pool(model, x, mask).masked_fill(~mask.any(1)[:, None], -100)
        if k == args.folds:
            weights = [[float(f'{v:.8g}') for v in p.detach().flatten().tolist()] for p in model.parameters()]
            args.output.write_text(json.dumps(weights, separators=(',',':'))+'\n')
            all_scores['train'] = pred.tolist()
            break
        if k == 0:
            oof = torch.zeros_like(pred)
        oof[test] = pred[test]
    if args.folds:
        all_scores['held'] = oof.tolist()
    args.output.with_suffix('.scores.json').write_text(json.dumps(all_scores))


if __name__ == '__main__':
    main()
