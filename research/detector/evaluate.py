"""Match completed presentations to a prior review, without using its answers for inference."""
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path
import sys


def overlap(reference, reading):
    x, y, w, h = reference
    if 'detection' in reading:
        quad = reading['detection']['corners']
        xs, ys = ([p[k] for p in quad] for k in 'xy')
        u, v = min(xs), min(ys)
        a, b = max(xs) - u, max(ys) - v
    else:
        u, v, a, b = (reading['bounds'][k] for k in 'xywh')
    intersection = max(0, min(x+w, u+a)-max(x, u)) * max(0, min(y+h, v+b)-max(y, v))
    return intersection / (w*h + a*b - intersection)


def compare(result, trace):
    boxes = defaultdict(dict)
    reviewed = {}
    with Path(__file__).with_name('IMG_1684-reference.csv').open() as f:
        for row in csv.DictReader(f):
            i = int(row['event'])
            boxes[i][int(row['frame'])] = tuple(int(row[k]) for k in 'xywh')
            reviewed[i] = int(row['reviewed']) if row['reviewed'] else None
    data = json.loads(Path(result).read_text())
    if data['fps'] != 20 or data['frames'] != 5173:
        raise ValueError('Expected the complete IMG_1684 at 20 fps')
    with open(trace) as f:
        readings = dict(map(json.loads, f))
    remaining = dict(enumerate(data['events'], 1))
    matches = {}
    # Require two spatially matching frames inside a single event. Assign
    # strongest overlaps first, never credit a merged event more than once.
    pairs = []
    for i, group in boxes.items():
        hits = [n for n, box in group.items() if n in readings and overlap(box, readings[n]) >= .5]
        for j, e in remaining.items():
            frames = [n for n in hits if e['start'] <= n/20 <= e['end']]
            if len(frames) >= 2:
                pairs.append((len(frames), i, j, frames))
    for _, i, j, frames in sorted(pairs, reverse=True):
        if i not in matches and j in remaining:
            matches[i] = (j, remaining.pop(j), frames)
    summary = Counter(events=len(data['events']), matched=len(matches), extra=len(remaining))
    for i, expected in reviewed.items():
        if i in matches:
            _, event, frames = matches[i]
            if sum('detection' in readings[n] for n in frames) >= 2:
                summary['model'] += 1
            prediction = event['candidate']
        else:
            prediction = None
        if expected is None:
            summary['unreviewed'] += 1
            summary['unverified_predictions'] += int(prediction is not None)
        elif prediction is None:
            summary['unresolved'] += 1
        else:
            summary['agree' if expected == prediction else 'disagree'] += 1
    return summary, matches, remaining, readings, boxes, reviewed


if __name__ == '__main__':
    print(json.dumps(compare(*sys.argv[1:])[0], indent=2))
