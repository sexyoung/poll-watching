"""Train a local ink classifier with video cells and CEC illustration fragments."""

import argparse
import base64
import csv
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
import pypdfium2 as pdf
import torch
from torch import nn
from torch.nn import functional as F

HERE = Path(__file__).parent
LABELS = HERE.parent / "stamps" / "labels-v2.csv"
PDF_SHA = "24960934644140a5bd6b0598101b0b9afebc7d1dcb937ab7a0216726f8ad000e"
CLASSES = ("empty", "circle", "symbol", "dense")
SOURCES = {"train": ("0011", "1685"), "test": ("0010", "1684")}
torch.set_num_threads(3)
cv2.setNumThreads(1)


def templates(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != PDF_SHA:
        raise ValueError("Unexpected CEC PDF. Check edition and crop coordinates.")
    with pdf.PdfDocument(path) as doc:
        page = doc[0]
        bitmap = page.render(scale=3500 / page.get_width())
        im = bitmap.to_numpy().copy().astype("int16")
    assert im.shape == (2424, 3500, 3)
    red = np.clip((im[:, :, 2] - im[:, :, 1] - 27) / 165, 0, 1).astype("float32")
    result = {}
    rows = list(csv.DictReader((HERE / "examples.csv").open()))
    assert {r["id"] for r in rows} == {
        k + str(i + 1) for k, n in [("V", 28), ("I", 25)] for i in range(n)
    }
    for row in rows:
        if row["split"] == "review" or row["feature"] == "empty":
            continue
        key = row["id"]
        i = int(key[1:]) - 1
        lefts = (
            [51, 167, 284, 401, 517, 634, 751]
            if key[0] == "V"
            else [909, 1025, 1142, 1259, 1375, 1492, 1609]
        )
        x, y = lefts[i % 7], [160, 422, 683, 944][i // 7]
        l, t, r, b = map(int, (row["roi"] or "-5 -2 95 177").split())
        mask = red[(y + t) * 2 : (y + b) * 2, (x + l) * 2 : (x + r) * 2]
        x, y, w, h = cv2.boundingRect((mask > 0.07).astype("uint8"))
        if w < 6 or h < 6:
            raise ValueError(key)
        # A stamp from a multiple-mark ballot is still locally a stamp.
        kind = row["feature"]
        result[key] = (
            row["split"],
            1 if kind == "multiple" else CLASSES.index(kind),
            mask[y : y + h, x : x + w],
        )
    return result


def video_cells(directory, split):
    refs = list(csv.DictReader(LABELS.open()))
    groups = [[], []]
    for video in SOURCES[split]:
        with (directory / (video + ".cells")).open() as stream:
            cfg = json.loads(next(stream))
            assert cfg["video"] == "IMG_" + video + ".MOV"
            rows = [r for r in refs if r["video"] == cfg["video"]]
            assert rows and all(
                (r["split"] == "train") == (split == "train") for r in rows
            )
            spans = []
            for r in rows:
                if r["label"]:
                    a, b = float(r["start"]), float(r["end"])
                    spans.append(
                        (a + 0.2 * (b - a), b - 0.2 * (b - a), int(r["label"]) - 1)
                    )
            for line in stream:
                f = json.loads(line)
                idx = [i for a, b, i in spans if a <= f["time"] <= b]
                if len(idx) != 1:
                    continue
                cells = np.frombuffer(base64.b64decode(f["patches"]), np.uint8).reshape(
                    cfg["count"], 20, 20
                )
                for i, cell in enumerate(cells):
                    if cell.max() and cell.std() < 38:
                        groups[int(i == idx[0])].append(cell)
    return [np.stack(g) for g in groups]


def simulate(rng, cell, mask, augment=False):
    h, w = mask.shape
    size = rng.uniform(6.5, 12.5)
    m = cv2.getRotationMatrix2D(
        ((w - 1) / 2, (h - 1) / 2), rng.uniform(-165, 165), size / max(h, w)
    )
    m[0] *= rng.uniform(0.82, 1.12)
    m[:, 2] += rng.uniform(6.5, 12.5, 2) - np.array([(w - 1) / 2, (h - 1) / 2])
    # V26 and V20 illustrate same-column overlaps. Add displaced
    # impressions so dense valid impressions are not all called smears.
    if augment and rng.random() < 0.26:
        shift = rng.uniform(-0.33, 0.33, 2)
        dy, dx = int(h * shift[0]), int(w * shift[1])
        both = np.zeros((h + abs(dy), w + abs(dx)), np.float32)
        for iy, ix in ((max(0, dy), max(0, dx)), (max(0, -dy), max(0, -dx))):
            both[iy : iy + h, ix : ix + w] += mask
        mask = both.clip(0, 1)
    a = cv2.warpAffine(mask, m, (20, 20))
    a = cv2.GaussianBlur(a, (7, 7), rng.uniform(0.35, 1.06))
    a /= max(a.max(), 0.02)
    return np.clip(cell - a * rng.uniform(15, 83), 0, 255).astype("uint8")


def dataset(path, bank, split, seed, count):
    rng = np.random.default_rng(seed)
    neg, pos = video_cells(path, split)
    print(
        split, "video backgrounds and weak positives:", len(neg), len(pos), flush=True
    )
    real = len(neg) + len(pos)
    if split == "train":
        # Recreate the range of contrast gains used by the HDR reader.
        for group in [neg, pos]:
            mean = group.mean((1, 2), keepdims=True)
            a = (group - mean) * rng.uniform(0.8, 2.6, (len(group), 1, 1))
            extra = (
                (mean + a + rng.normal(0, 1.8, a.shape)).clip(0, 255).astype("uint8")
            )
            if group is pos:
                pos = np.concatenate([pos, extra, extra[:, ::-1]])
            else:
                neg = np.concatenate([neg, extra[::3]])
    data, labels = [neg, pos], [np.zeros(len(neg)), np.ones(len(pos))]
    for c in (1, 2, 3):
        masks = [m for s, k, m in bank.values() if c == k and s == split]
        aug = [
            simulate(
                rng,
                neg[rng.integers(len(neg))],
                masks[rng.integers(len(masks))],
                split == "train" and c == 1,
            )
            for _ in range(count)
        ]
        data.append(np.stack(aug))
        labels.append(np.full(count, c))
    return (
        torch.tensor(np.concatenate(data)[:, None], dtype=torch.float32),
        torch.tensor(np.concatenate(labels), dtype=torch.long),
        real,
    )


class Ink(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.Sequential(
            nn.Conv2d(1, 12, 3),
            nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Conv2d(12, 20, 3),
            nn.ReLU(),
            nn.Conv2d(20, 24, 3),
            nn.ReLU(),
            nn.Conv2d(24, 32, 3),
            nn.ReLU(),
            nn.AdaptiveMaxPool2d(1),
            nn.Flatten(),
            nn.Linear(32, 4),
        )

    def forward(self, x):
        x = x.float()
        return self.layers(((x.mean((2, 3), keepdim=True) - x) / 16).clamp(-3, 5))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("pdf", type=Path)
    p.add_argument("cells", type=Path)
    p.add_argument("out", type=Path)
    args = p.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    torch.manual_seed(124)
    bank = templates(args.pdf)
    x, y, n = dataset(args.cells, bank, "train", 124, 6500)
    xt, yt, nt = dataset(args.cells, bank, "test", 816, 1200)
    print("train cells", torch.bincount(y).tolist(), flush=True)
    net = Ink()
    opt = torch.optim.AdamW(net.parameters(), lr=0.002)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, 24)
    for epoch in range(24):
        for idx in torch.randperm(len(x)).split(256):
            z = x[idx]
            if torch.rand(()) < 0.5:
                z = z.flip(-1)
            z = (
                z * (0.75 + 0.55 * torch.rand(len(z), 1, 1, 1))
                + torch.randn_like(z) * 1.2
            )
            loss = F.cross_entropy(net(z), y[idx])
            opt.zero_grad()
            loss.backward()
            opt.step()
        schedule.step()
        if epoch in (0, 5, 11, 17, 23):
            print(epoch, loss.item(), flush=True)
    net.eval()
    with torch.no_grad():
        probs = torch.cat([net(s).softmax(1) for s in xt.split(256)])
        cm = torch.bincount(yt * 4 + probs.argmax(1), minlength=16).reshape(4, 4)
        print("test confusion rows=true", cm, flush=True)
    realcm = torch.bincount(yt[:nt] * 4 + probs[:nt].argmax(1), minlength=16).reshape(
        4, 4
    )
    print("real", realcm)
    metrics = {
        "realConfusion": realcm.tolist(),
        "classes": CLASSES,
        "train": torch.bincount(y).tolist(),
        "realTrain": n,
        "realTest": nt,
        "test": cm.tolist(),
        "sources": SOURCES,
        "templates": {k: s for k, (s, _, _) in bank.items()},
    }
    (args.out / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n")
    torch.onnx.export(
        nn.Sequential(net, nn.Softmax(dim=1)).eval(),
        torch.zeros((6, 1, 20, 20), dtype=torch.uint8),
        args.out / "ballot-ink.onnx",
        opset_version=17,
        dynamo=False,
        input_names=["cells"],
        output_names=["probabilities"],
        dynamic_axes={"cells": {0: "batch"}, "probabilities": {0: "batch"}},
    )


if __name__ == "__main__":
    main()
