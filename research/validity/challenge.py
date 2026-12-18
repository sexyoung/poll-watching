"""Generate repeatable, synthetic row sequences on unseen white/yellow video crops."""

import argparse
import base64
import csv
import json
from pathlib import Path

import cv2
import numpy as np
from train import LABELS, templates


def backgrounds(path):
    refs = list(csv.DictReader(LABELS.open()))
    with path.open() as f:
        meta = json.loads(next(f))
        assert meta["video"] in ("IMG_0008.MOV", "IMG_1688.MOV")
        spans = [
            (float(r["start"]), float(r["end"]), int(r["label"]) - 1)
            for r in refs
            if r["video"] == meta["video"] and r["label"]
        ]
        events = []
        for line in f:
            row = json.loads(line)
            t = row["time"]
            match = next(
                ((a, b, i) for a, b, i in spans if a + 0.1 <= t <= b - 0.1), None
            )
            if not match:
                continue
            cells = np.frombuffer(base64.b64decode(row["patches"]), np.uint8).reshape(
                meta["count"], 20, 20
            )
            a, _b, i = match
            if not events or events[-1][0] != a:
                events.append((a, []))
            # Replace the labelled column with a different column from this frame.
            keep = np.delete(cells, i, axis=0)
            if keep.max((1, 2)).min() > 0:
                events[-1][1].append(
                    np.insert(keep, i, keep[(i + 1) % len(keep)], axis=0)
                )
        return [np.stack(g) for _, g in events if len(g) >= 12]


def generate(args):
    bank = templates(args.pdf)
    rng = np.random.default_rng(735)
    for video in ["0008", "1688"]:
        groups = backgrounds(args.cells / (video + ".cells"))
        for target, keys in [
            ("empty", []),
            ("one", ["V7"]),
            ("same", ["V18", "V27"]),
            ("multiple", ["I4", "I5"]),
            ("symbol", ["I10", "I12", "I21"]),
            ("dense", ["I14", "I16"]),
        ]:
            for n in range(40):
                group = groups[n % len(groups)]
                start = rng.integers(len(group) - 11)
                row = group[start : start + 12].copy()
                cols = []
                if keys:
                    key = keys[n % len(keys)]
                    split, _, mask = bank[key]
                    assert split == "test"
                    h, w = mask.shape
                    cols = rng.choice(
                        row.shape[1], 2 if target == "multiple" else 1, replace=False
                    )
                    for col in cols:
                        size = rng.uniform(7, 12)
                        angle = rng.uniform(-70, 70)
                        strength = rng.uniform(25, 76)
                        center = rng.uniform(7, 12, 2)
                        for frame in row:
                            m = cv2.getRotationMatrix2D(
                                ((w - 1) / 2, (h - 1) / 2),
                                angle + rng.normal(0, 3),
                                size / max(h, w),
                            )
                            m[:, 2] += (
                                center
                                + rng.normal(0, 0.65, 2)
                                - np.array([(w - 1) / 2, (h - 1) / 2])
                            )
                            ink = cv2.GaussianBlur(
                                cv2.warpAffine(mask, m, (20, 20)),
                                (7, 7),
                                rng.uniform(0.4, 0.92),
                            )
                            frame[col] = np.clip(
                                frame[col] - ink * strength / max(0.02, ink.max()),
                                0,
                                255,
                            )
                print(
                    json.dumps(
                        {
                            "video": video,
                            "target": target,
                            "columns": sorted(int(c + 1) for c in cols),
                            "count": row.shape[1],
                            "patches": base64.b64encode(row.tobytes()).decode(),
                        }
                    )
                )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("pdf", type=Path)
    p.add_argument("cells", type=Path)
    generate(p.parse_args())
