"""Track one full scan and optionally publish the report as each video finishes."""
from pathlib import Path
import argparse
import json
import time

db = json.loads(Path(__file__).with_name('videos.json').read_text())


def update(work, publish=None, previous=None):
    done = 0
    scanned = remaining = 0
    for key, spec in db.items():
        folder = work/key
        if (folder/'result.json').exists():
            scanned += json.loads((folder/'result.json').read_text())['duration']
            done += 1
        else:
            try:
                seconds = json.loads((folder/'progress').read_text())[0]
            except (FileNotFoundError,json.JSONDecodeError):
                seconds = 0
            scanned += seconds
            remaining += max(0,spec['duration']-seconds)
    if publish and previous != done:
        publish(work, Path('ballot-report.html'))
    payload = dict(done=done,seconds=round(scanned),remaining=round(remaining),asof=int(time.time()))
    dest = Path('ballot-media/progress.js')
    dest.parent.mkdir(exist_ok=True)
    tmp=dest.with_suffix('.part')
    tmp.write_text('window.reportProgress?.('+json.dumps(payload)+')\n')
    tmp.replace(dest)
    return done


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('--report',action='store_true',help='Generate HTML and CSV on each change in completed video count')
    args=p.parse_args()
    build = None
    if args.report:
        from report import build
    previous = None
    while True:
        previous = update(args.work, build, previous)
        if previous == len(db):
            break
        time.sleep(45)
