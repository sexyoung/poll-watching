"""Rebuild each video from the original stream or a full-length silent analysis copy."""
import argparse
import concurrent.futures
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
import zipfile

here = Path(__file__).parent
manifest = json.loads((here/'videos.json').read_text())


def scan(key):
    item = manifest[key]
    work = args.work/key
    work.mkdir(exist_ok=True, parents=True)
    if (work/'result.json').exists():
        return
    source = item['file']
    if '.zip/' in source:
        archive, member = source.split('.zip/')
        source = work/Path(member).name
        with zipfile.ZipFile(archive+'.zip') as z, z.open(member) as f, source.open('wb') as out:
            shutil.copyfileobj(f, out)
    cache = args.work/'cache'/(key+'.mkv')
    cmd = ['node', here/'scan.mjs', key, cache if cache.exists() else source, args.work]
    if cache.exists():
        cmd.append('cached')
    print(time.ctime(), 'start', key, flush=True)
    with (work/'decode.log').open('w') as log:
        code = subprocess.run(cmd, stderr=log).returncode
    print(time.ctime(), 'exit', key, code, flush=True)
    return code


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('ids', nargs='*', help='IDs in videos.json, defaults to all')
    p.add_argument('--jobs', type=int, default=3)
    args = p.parse_args()
    with concurrent.futures.ThreadPoolExecutor(args.jobs) as pool:
        results = list(pool.map(scan, args.ids or manifest))
    sys.exit(int(any(results)))
