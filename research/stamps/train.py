"""Train a shared convolutional stamp detector. Input comes from count-ballots --samples."""
import argparse
import base64
import csv
import json
from pathlib import Path

import torch
from torch import nn
import torch.nn.functional as F

torch.set_num_threads(2)
torch.manual_seed(42)


def load(path, labels, split):
    with path.open() as f:
        header = json.loads(next(f))
        video = header["video"]
        events = [r for r in labels if r["video"] == video]
        if not events or any(r["split"] != split for r in events):
            raise ValueError(f"{video} is not exclusively in {split}")
        events = [r for r in events if r["label"]]
        count = header["count"]
        groups = []
        rows = [json.loads(line) for line in f]
        previous = -1
        for r in sorted(events, key=lambda e: float(e["start"])):
            a, b, y = float(r["start"]), float(r["end"]), int(r["label"])
            if a <= previous or b < a or not 0 <= y <= count:
                raise ValueError(f"Invalid or overlapping annotation {r}")
            previous = b
            if int(r["count"]) != count or header["zone"] != float(r["zone"]):
                raise ValueError(f"Scan settings differ for {video}")
            # Skip the hand-off and badly blurred frames in training only.
            pad = (b - a) * .12 if split == "train" else 0
            samples = [v for v in rows if a + pad <= v["time"] <= b - pad]
            if split == "train":
                # Four-corner crops have no printed-grid quality score. Keep
                # these alongside crisp grid crops to cover distant cameras.
                samples = [v for v in samples if v["quality"] >= 6 or v["quality"] == 0]
            data = bytearray().join(base64.b64decode(v["patches"]) for v in samples)
            if not data:
                print("No aligned cells:", video, r["event"])
                continue
            x = torch.frombuffer(data, dtype=torch.uint8).view(len(samples), count, 20, 20)
            groups.append((r["event"], x, y))
        print(split, video, len(groups), "events", sum(x.shape[0] for _, x, _ in groups), "frames")
        return groups


def normalize(x):
    x = x.float()
    return ((x.mean((-2, -1), keepdim=True) - x) / 16).clamp(-2, 3)


class StampNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(1, 6, 5, stride=2), nn.ReLU(),
            nn.Conv2d(6, 8, 3), nn.ReLU(),
            nn.Conv2d(8, 1, 1),
        )

    def forward(self, x):
        # Search for one local impression anywhere inside the crop.
        return self.features(x).flatten(1).amax(1)


def train(groups):
    crops, targets = [], []
    for _, x, label in groups:
        y = torch.arange(1, x.size(1) + 1) == label
        crops.append(x.flatten(0, 1))
        targets.append(y.repeat(len(x)))
    x, y = torch.cat(crops), torch.cat(targets).float()
    visible = x.amax((1, 2)) > 0
    x, y = normalize(x[visible, None]), y[visible]
    print(len(x), "visible cells,", int(y.sum()), "positive weak labels")
    model = StampNet()
    optimizer = torch.optim.AdamW(model.parameters(), lr=.004)
    for epoch in range(40):
        for idx in torch.randperm(len(x)).split(192):
            batch = x[idx]
            # Do not rely on which way the paper slants or how dark the ink is.
            if torch.rand(()) < .5:
                batch = batch.flip(-1)
            if torch.rand(()) < .5:
                batch = batch.flip(-2)
            # Exposure and compression differ between cameras.
            if torch.rand(()) < .35:
                blur = F.avg_pool2d(batch, 3, stride=1, padding=1, count_include_pad=False)
                batch = batch.lerp(blur, .55 * torch.rand(len(idx), 1, 1, 1))
            batch = batch * (.45 + 1.1 * torch.rand(len(idx), 1, 1, 1))
            batch = batch + torch.randn_like(batch) * .055
            logits = model(batch.clamp(-2, 3))
            # Partial paper and column shifts produce noisy per-frame labels.
            # After warm-up reduce the weight of strongly contradictory crops.
            loss = F.binary_cross_entropy_with_logits(logits, y[idx], pos_weight=torch.tensor(1.6), reduction='none')
            if epoch >= 10:
                agreement = 1 - (logits.detach().sigmoid() - y[idx]).abs()
                loss *= .45 + .55 * (agreement * 4).clamp_max(1)
            loss = loss.mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
    return model.eval()


@torch.no_grad()
def check(model, groups):
    correct = wrong = abstained = 0
    for event, x, label in groups:
        scores = model(normalize(x.reshape(-1, 1, 20, 20))).sigmoid().view(x.shape[:2])
        scores[x.amax((2, 3)) == 0] = 0
        hits = (scores >= .8).sum(0)
        chosen = (hits >= max(2, (len(x) + 2) // 3)).nonzero().flatten()
        if len(chosen) != 1:
            abstained += 1
        elif int(chosen[0]) + 1 == label:
            correct += 1
            continue
        else:
            wrong += 1
        print("Review", event, label, hits.tolist(), scores.amax(0).mul(100).int().tolist())
    print("Validation CNN (fixed 1/3 quorum):", correct, "agreed,", wrong, "disagreed,", abstained, "abstained")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--labels", type=Path, default=Path(__file__).with_name("labels-v2.csv"))
    p.add_argument("--train", nargs="+", type=Path, required=True)
    p.add_argument("--validation", nargs="+", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    with args.labels.open(encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    train_data = [g for path in args.train for g in load(path, rows, "train")]
    validation_data = [g for path in args.validation for g in load(path, rows, "validation")]
    if not train_data or not validation_data:
        raise ValueError("Missing training or validation data")
    net = train(train_data)
    check(net, validation_data)
    params = [[round(v, 7) for v in param.detach().flatten().tolist()] for param in net.parameters()]
    args.output.write_text(json.dumps(params, separators=(",", ":")) + "\n")
