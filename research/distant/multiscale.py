"""Train one column-independent reader on two recordings, holding out contiguous lifts."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F


if __package__:
    from .train import features, fit, pool
else:
    from train import features, fit, pool

here = Path(__file__).parent
sources = {"n05": here / "labels.csv", "n14": here.parent / "timeline/n14.csv"}
folds = 5


def load(work, key, review):
    folder = work / key
    events = json.loads((folder / "result.json").read_text())["events"]
    # With a wider motion zone, only the original seal-checked, raised rows
    # are eligible. Both readers share those crops. Table frames stay out.
    groups = json.loads((folder / ("rows.json" if key == "n05" else "scale-rows.json")).read_text())
    with review.open() as f:
        # The M rows are human observations missing a detection. They cannot
        # supply a crop or a prediction for a neighbouring model event.
        labels = [r for r in csv.DictReader(f) if r["event"].isdigit()]
    for e, group, r in zip(events, groups, labels, strict=True):
        if (e["shot"], e["start"], e["end"]) != (r["event"], float(r["start"]), float(r["end"])):
            raise ValueError(f"Recheck review for {key} #{e['shot']}")
        if r["label"] not in ("1", "2", "3", "4", "5", "6", "?", "x"):
            raise ValueError("Unexpected label")
        if any(not e["start"] <= f["time"] <= e["end"] for f in group):
            raise ValueError("Crop attached to wrong event")
    return groups, labels


def scale_views(x):
    # Vary the apparent size of the mark inside its own column. No pixels
    # from a neighbouring candidate or a different lift enter an augmentation.
    strips = x.reshape(-1, 6, 12, 12)
    for size in (10, 14):
        view = F.interpolate(strips, size=size, mode="bilinear", align_corners=False, antialias=True)
        view = F.pad(view, (1, 1, 1, 1), mode="replicate") if size == 10 else view[:, :, 1:-1, 1:-1]
        yield view.reshape_as(x)
    # A subpixel alignment error moves the mark within its own column.
    for direction in (-1, 1):
        for dim in (-2, -1):
            shifted = strips.roll(direction, dim)
            shifted.select(dim, 0 if direction == 1 else -1).zero_()
            yield ((strips + shifted) * 0.5).reshape_as(x)


def train(work, output, epochs):
    groups, labels, blocks = [], [], []
    for key, review in sources.items():
        rows, refs = load(work, key, review)
        groups.extend(rows)
        labels.extend(refs)
        blocks.extend(i * folds // len(rows) for i in range(len(rows)))
        pitch = [frame["pitch"] for row, ref in zip(rows, refs) if ref["label"] != "x" for frame in row]
        print(key, len(pitch), "frames, pitch p10/50/90", np.round(np.percentile(pitch, [10, 50, 90]), 1))
    x, mask = features(groups)
    y = torch.tensor([int(r["label"]) if r["label"].isdigit() else 0 for r in labels])
    eligible = mask.any(1) & torch.tensor([r["label"] != "x" for r in labels])
    print("Eligible lifts", int(eligible.sum()), "numbered", int((eligible & (y > 0)).sum()))
    views = list(scale_views(x))
    held = torch.zeros(len(groups), 6)
    for k in range(folds + 1):
        test = torch.tensor(blocks) == k
        net = fit(x, mask, y, eligible & ~test, epochs, scales=views)
        with torch.no_grad():
            scores = pool(net, x, mask).masked_fill(~mask.any(1)[:, None], -100)
        if k < folds:
            held[test] = scores[test]
            print("Held block", k + 1, flush=True)
    weights = [[float(f"{v:.8g}") for v in p.detach().flatten().tolist()] for p in net.parameters()]
    output.write_text(json.dumps(weights, separators=(",", ":")) + "\n")
    output.with_suffix(".scores.json").write_text(
        json.dumps(dict(replay=scores.tolist(), held=held.tolist(), blocks=blocks))
    )
    print("Saved", output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--epochs", type=int, default=220)
    args = parser.parse_args()
    train(args.work, args.output, args.epochs)
