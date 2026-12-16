"""Evaluate the frozen model separately from the long-paper reader, without using old candidate numbers."""
import csv
import json
import sys
from collections import defaultdict
from pathlib import Path
from evaluate import overlap


def evaluate(scan, samples):
    with Path(__file__).with_name('IMG_0008-reference.csv').open() as f:
        refs = defaultdict(dict)
        selected = {}
        for row in csv.DictReader(f):
            i, n = int(row['event']), int(row['frame'])
            refs[i][n] = tuple(int(row[k]) for k in 'xywh')
            if int(row['representative']):
                selected[i] = n
    data = json.loads((scan/'white.json').read_text())
    with (scan/'white.trace').open() as f:
        readings = {n: r for n, *r in map(json.loads, f)}
    tests = json.loads((samples/'0008.json').read_text())
    positives = {t['event']: t for t in tests if t['target']}
    negatives = [t for t in tests if not t['target']]
    if data['fps'] != 20 or data['frames'] != 22408:
        raise ValueError('Expected complete IMG_0008 at 20 fps')
    if len(refs) != len(negatives) or {i: p['n'] for i, p in positives.items()} != selected:
        raise ValueError('Invalid reference or sample set')
    compare = any(len(r) > 4 for r in readings.values())
    results = []
    pairs = []
    for i, group in refs.items():
        frames = []
        legacy_hits = model_hits = proposal_hits = previous_hits = 0
        for n, box in group.items():
            if n not in readings:
                continue
            legacy, ai, proposals, result, *baseline = readings[n]
            if baseline and baseline[0] and overlap(box, {'detection': baseline[0]}) >= .5:
                previous_hits += 1
            if any(overlap(box, {'bounds': b}) >= .5 for b in proposals):
                proposal_hits += 1
            if legacy and overlap(box, {'bounds': legacy}) >= .5:
                legacy_hits += 1
            if ai and overlap(box, {'detection': ai}) >= .5:
                model_hits += 1
            if legacy and result and overlap(box, {'bounds': result}) >= .5:
                frames.append(n)
        row = dict(event=i, frame=selected[i], reference_frames=len(group), proposals=proposal_hits,
                   onnx=model_hits, long_paper=legacy_hits, confidence=positives[i]['confidence'],
                   brightened=positives[i]['brightened'],
                   match=None, candidate=None)
        if compare:
            row['previous'] = previous_hits
        results.append(row)
        for j, e in enumerate(data['events'], 1):
            hits = sum(e['start'] <= n/20 <= e['end'] for n in frames)
            if hits >= 2:
                pairs.append((hits, i, j))
    used = set()
    for hits, i, j in sorted(pairs, reverse=True):
        row = results[i-1]
        if row['match'] or j in used:
            continue
        row.update(match=j, candidate=data['events'][j-1]['candidate'])
        used.add(j)
    print('frames', data['frames'], 'events', len(data['events']), 'matched', len(used),
          'unmatched', len(data['events'])-len(used), 'unresolved', data['unresolved'])
    print('pre-boxed TP', sum(r['confidence'] >= .9 for r in results), '/',len(results),
          'FP',sum(r['confidence'] >= .9 for r in negatives), '/',len(negatives))
    for key in ['proposals','onnx','long_paper'] + (['previous'] if compare else []):
        print(key, 'events with >=2 frames', sum(r[key] >= 2 for r in results),
              'frame hits', sum(r[key] for r in results))
    with (scan/'white-evaluation.csv').open('w',newline='') as f:
        writer = csv.DictWriter(f, fieldnames=list(results[0]))
        writer.writeheader()
        writer.writerows(results)


if __name__ == '__main__':
    evaluate(*map(Path,sys.argv[1:]))
