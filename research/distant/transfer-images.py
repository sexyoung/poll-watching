"""Materialize reviewed stills directly from the exact model input, after the blind run."""

import argparse
import csv
import json
import sys
from pathlib import Path
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'timeline'))
from tracking import pair

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("folder", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
args.output.mkdir(exist_ok=True, parents=True)
frames = np.memmap(args.folder / "right.yuv", dtype="uint8", mode="r").reshape(-1, 1080, 960)
with (Path(__file__).parent.parent / "timeline/n07y.csv").open() as f:
    for row in csv.DictReader(f):
        index = round(float(row["second"]) * 10)
        frame = cv2.cvtColor(frames[index], cv2.COLOR_YUV2BGR_I420)
        x, y, w, h = [int(row[k]) for k in ("x", "y", "w", "h")]
        crop = frame[y : y + h, x : x + w]
        if crop.shape[:2] != (h, w) or not cv2.imwrite(str(args.output / (row["event"] + ".png")), crop):
            raise ValueError("Cannot export reviewed frame " + row["event"])

# Keep new detections outside the original reference windows separate.
# Crop the selected box with context, without using reference coordinates.

wide = args.folder / 'wide-result.json'
if wide.exists():
    with (Path(__file__).parent.parent / "timeline/n07y.csv").open() as f:
        windows = [{k: float(row[k]) for k in ('start', 'end')} for row in csv.DictReader(f)]
    _, extra = pair(windows, json.loads(wide.read_text())['events'])
    for i, event in enumerate(extra, 1):
        box = event['box']
        x = max(0, min(960 - 300, round(box['x'] + box['w'] / 2 - 150)))
        y = max(0, min(720 - 170, round(box['y'] + box['h'] / 2 - 85)))
        frame = cv2.cvtColor(frames[round(event['second'] * 10)], cv2.COLOR_YUV2BGR_I420)
        if not cv2.imwrite(str(args.output / f'N{i:03}.png'), frame[y:y+170, x:x+300]):
            raise ValueError('Cannot write additional detection')
