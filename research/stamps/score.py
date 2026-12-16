"""Score replay JSON files by time, retaining unmatched references in the denominator."""
import argparse
import csv
import json
from pathlib import Path


def evaluate(events, labels):
    matches = []
    for row in labels:
        start, end = float(row['start']), float(row['end'])
        matches.append([i for i, e in enumerate(events) if start <= e['end'] and e['start'] <= end])
    # Do not claim credit for a merged or split presentation.
    used = [i for group in matches for i in group]
    ok = wrong = absent = 0
    for row, group in zip(labels, matches, strict=True):
        if len(group) != 1 or used.count(group[0]) > 1:
            absent += 1
            print('Check alignment', row['video'], row['event'], group)
            continue
        value = events[group[0]]['candidate']
        if value == int(row['label']):
            ok += 1
        elif value is not None:
            wrong += 1
        if value != int(row['label']):
            print('Review', row['video'], row['event'], 'expected', row['label'], 'got', value)
    return ok, wrong, len(labels) - ok - wrong - absent, absent


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('runs', nargs='+', type=Path)
    parser.add_argument('--labels', type=Path, default=Path(__file__).with_name('labels-v2.csv'))
    args = parser.parse_args()
    with args.labels.open(encoding='utf-8-sig') as f:
        refs = list(csv.DictReader(f))
    results = {}
    print('video | agreed | wrong | pending | missing or ambiguous')
    for path in args.runs:
        run = json.loads(path.read_text())
        video = run['video']
        rows = [r for r in refs if r['video'] == video]
        if not rows or any(r['split'] == 'train' for r in rows) or video in results:
            raise ValueError(f'Unknown, training, or duplicate video {video}')
        results[video] = evaluate(run['events'], [r for r in rows if r['label']])
        print(video, *results[video])
    print('total', *(sum(column) for column in zip(*results.values(), strict=True)))
