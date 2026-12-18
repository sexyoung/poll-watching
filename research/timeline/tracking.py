"""Compare independent chronological scans to the original review windows."""
import hashlib
import json
from collections import Counter
from pathlib import Path


def pair(windows, predictions):
    groups = [[i for i, p in enumerate(predictions)
               if p['start'] <= r['end'] and r['start'] <= p['end']] for r in windows]
    uses = Counter(i for group in groups for i in group)
    matches = []
    for group in groups:
        if not group:
            matches.append({'missing': '漏偵'})
        elif len(group) > 1 or uses[group[0]] != 1:
            matches.append({'missing': '配對不明'})
        else:
            matches.append(predictions[group[0]])
    return matches, [p for i, p in enumerate(predictions) if not uses[i]]


def counts(windows, results):
    tally = Counter()
    for r, e in zip(windows, results, strict=True):
        tally['total'] += 1
        if not e.get('missing'):
            tally['matched'] += 1
        label = r.get('ref', {}).get('label')
        if label:
            tally['known'] += 1
            n = e.get('candidate')
            tally[e.get('missing') or ('判錯' if e.get('invalid') else '未判號' if not n else '判對' if n == label else '判錯')] += 1
    return tally


def stage(start):
    return '訓練段' if start < 1000 else '選模段' if start < 1300 else '保留段'


def compare_tracking(folder, windows, baseline):
    digest = hashlib.sha256(Path('public/models/ballot-small.onnx').read_bytes()).hexdigest()
    modes = {'before': windows}
    scans = [('small', .5), ('wide', .55)]
    rings = (folder / 'rings-result.json').exists()
    if rings:
        scans.append(('rings', .55))
    for mode, zone in scans:
        scan = json.loads((folder / (mode + '-result.json')).read_text())
        if (scan['weights'], scan['locator'], scan['frames'], scan['fps'], scan['zone']) != (
                baseline['model'], digest, baseline['frames'], baseline['fps'], zone):
            raise ValueError('Incompatible replay for ' + mode)
        if mode == 'wide':
            previous = scan['events']
        if mode == 'rings':
            model = hashlib.sha256(Path('public/models/ballot-rings.onnx').read_bytes()).hexdigest()
            signature = lambda rows: [(e['start'], e['end'], e['second']) for e in rows]
            if scan['rings'] != model or signature(scan['events']) != signature(previous):
                raise ValueError('Changed ring weights or tracking windows')
        if mode == 'small':
            modes['slow'], _ = pair(windows, scan['standardTracking'])
        modes[mode], extra = pair(windows, scan['events'])
        if any(e.get('missing') == '配對不明' for e in modes[mode]):
            raise ValueError('Review merged or split events before publishing ' + mode)
    summary = {}
    for k, matched in modes.items():
        held = [(r, e) for r, e in zip(windows, matched, strict=True) if stage(r['start']) == '保留段']
        summary[k] = {'all': counts(windows, matched), 'held': counts(*zip(*held))}
    events = []
    for i, r in enumerate(windows):
        new = modes['rings' if rings else 'wide'][i]
        # Keep the original reviewed frame, ID and visual reference. Store
        # actual prediction intervals separately, even for unnumbered lifts.
        event = {k: r[k] for k in ('start', 'end', 'original', 'second', 'shot', 'visual', 'ref') if k in r}
        event.update(candidate=new.get('candidate'), stage=stage(r['start']),
                     history={k: e[i].get('missing') or e[i].get('candidate') for k, e in modes.items()},
                     samples=new.get('samples', 0), rescued=new.get('rescued', 0))
        for field in ('ringFrames', 'faceFrames', 'invalid'):
            if field in new:
                event[field] = new[field]
        if new.get('missing'):
            event['missing'] = new['missing']
        else:
            event['interval'] = [new['start'], new['end']]
        events.append(event)
    for i, e in enumerate(extra, 1):
        key = f'N{i:03}'
        events.append(dict(**e, original=key, shot=key, stage=stage(e['start']), additional=True,
                           visual='新版額外觸發，未列入原目視清單，需核對是否為另一次亮票。'))
    trial = dict(summary=summary, extra=len(extra), locator=digest[:12])
    if rings:
        trial.update(rings=model[:12], clear=sum(r.get('faceFrames', 0) >= 3 for r in events),
                     invalid=sum(bool(r.get('invalid')) for r in events))
    return sorted(events, key=lambda e: e['start']), trial
