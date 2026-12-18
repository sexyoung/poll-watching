"""Score after the browser run. Marker labels and windows are never used for inference."""
import csv
import json
import sys
from collections import Counter
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT/'research/timeline'))
from tracking import pair


def refs(phone=False):
    source = 'stamps/labels-v2.csv' if phone else 'timeline/n07y.csv'
    with (ROOT/'research'/source).open(encoding='utf-8-sig') as stream:
        items = list(csv.DictReader(stream))
    out = []
    for r in items:
        if phone and r['video'] != 'IMG_1684.MOV':
            continue
        start, end = float(r['start']), float(r['end'])
        out.append(dict(key=r['event'], start=start, end=end, duration=round(end-start, 3),
                        number=int(r['label']) if r['label'].isdigit() else None))
    return out


def ms(value):
    return round(1000 * value, 1)


def score(windows, run):
    # A stable preview is an actual correct preview followed by no conflicting
    # number through the end of the event. It must also match the final call.
    matches, extra = pair(windows, run['events'])
    results = []
    timeline = {}
    for row in run['rows']:
        if row.get('preview'):
            timeline.setdefault(row['lift'], []).append(row)
    for r, event in zip(windows, matches, strict=True):
        number = r['number']
        if not number:
            continue
        candidate = event.get('candidate')
        status = event.get('missing') or ('未判' if not candidate else '判對' if candidate == number else '判錯')
        previews = timeline.get(event.get('start'), [])
        wrong = [p for p in previews if p['preview'] != number]
        stable = None
        if candidate == number:
            for p in reversed(previews):
                if p['preview'] != number:
                    break
                stable = p['time'] + p.get('elapsed', 0)/1000
        results.append(dict(**r, predicted=candidate, status=status,
                            preview=None if stable is None else ms(stable-event['start']),
                            timely=stable is not None and stable <= r['end'] + 1e-6,
                            wrongPreview=bool(wrong),
                            close=ms(event['closed']-event['end']) if event.get('closed') else None))
    return results


def quantiles(xs):
    xs = sorted(xs)
    if not xs:
        return [None]*3
    return [round(median(xs), 4), round(xs[(95*len(xs)-1)//100], 4), round(xs[(99*len(xs)-1)//100], 4)]


def totals(rows):
    return dict(n=len(rows), **Counter(r['status'] for r in rows), timely=sum(r['timely'] for r in rows),
                wrongPreview=sum(r['wrongPreview'] for r in rows),
                preview=quantiles([r['preview'] for r in rows if r['preview'] is not None])[0],
                close=quantiles([r['close'] for r in rows if r['close'] is not None])[0])


def measured(run):
    times = [r['elapsed'] for r in run['rows'] if r['time'] >= run['start']+2]
    ink = [r['elapsed'] for r in run['rows'] if r['time'] >= run['start']+2 and r['ring']]
    keys = ['file','start','width','height','duration','wall','native','totalVideoFrames','droppedVideoFrames','chromium']
    return dict(**{k:run[k] for k in keys}, frames=len(run['rows']), fps=round(len(run['rows'])/run['wall'],2),
                budget=sum(t>1000/30 for t in times), timed=len(times), ink=len(ink),
                cost=quantiles(times), inkCost=quantiles(ink), first=round(run['rows'][0]['elapsed'],1))


def evaluate(folder):
    video, study, joined = {}, {}, []
    for file in ['quick','late','phone']:
        run = json.loads((folder/(file+'.json')).read_text())
        assert run['native'] and len(run['rows']) > 0
        windows = [r for r in refs(file=='phone') if r['start'] >= run['start'] and r['end'] <= run['start']+run['duration']]
        outcomes = score(windows, run)
        video[file] = dict(**measured(run), totals=totals(outcomes), rows=outcomes)
        if file != 'phone':
            joined.extend(outcomes)
    for key,run in json.loads((folder/'trials.json').read_text()).items():
        rows = [r for r in score(refs(), run) if r['start'] >= 1300]
        short = [r for r in rows if r['duration'] <= .5]
        assert len(rows) == 63 and len(short) == 28
        study[key]=dict(all=totals(rows), short=totals(short), cost=quantiles(run['cost']),
                        closeCost=quantiles(run['closureCost']), calls=len(run['cost'])//2,
                        matches=run['matches'],rows=rows)
    return dict(video=video,study=study,live=totals(joined),quick=totals([r for r in joined if r['duration'] <= .5]))


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    data = evaluate(folder)
    (folder/'summary.json').write_text(json.dumps(data, ensure_ascii=False))
    print('live',data['live'],'short',data['quick'])
    for item in [*data['video'].items(),*data['study'].items()]:
        print(item[0],{k:v for k,v in item[1].items() if k!='rows'})
