"""Run the pinned web app, in real time, on each source from videos.json."""
import argparse, concurrent.futures, json, shutil, subprocess, time, traceback
from pathlib import Path
from web_sources import STATIONS, VIDEOS, prepare, settings

def log(*args):
    print(time.strftime('%F %T'),*args,flush=True)

def camera(work, key):
    folder=work/'results'/key
    folder.mkdir(exist_ok=True,parents=True)
    if (folder/'record.pending').exists() and (folder/'record.webm').exists(): return
    v=VIDEOS[key]
    clip=work/'input'/(key+'.mp4')
    info=json.loads(clip.with_suffix('.json').read_text())['input']
    size='768x1024' if info['height']>info['width'] else '1024x768'
    zone=settings(key)
    cmd=['node','tools/test-ballot-camera.mjs','--dist',str(work/'dist'),'--prepared','--input',str(clip),
         '--count',str(v['count']),'--size',size,'--out',str(folder/'record')]
    if zone!='1': cmd+=['--zone',zone]
    log('start',key,size,zone)
    with (folder/'test.log').open('a') as f:
        subprocess.run(cmd,stdout=f,stderr=f,check=True,timeout=round(float(info['duration'])*1.2)+240)
    output=json.loads((folder/'record.pending').read_text())
    last=output['samples'][-1]
    if not last['ended'] or output['errors'] or output['settings'] != [str(v['count']),zone]:
        raise ValueError(str(last))
    log('captured',key,last['seconds'],'dropped',last['dropped'],'of',last['frames'])
    if not args.keep: clip.unlink(missing_ok=True)

def batch(keys):
    work=args.work.resolve()
    if not (work/'dist/index.html').exists():
        subprocess.run(['pnpm','build'],check=True)
        shutil.copytree('dist',work/'dist')
    started=set()
    failures=set()
    active={}
    prep=None
    last=-1e6
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.jobs+1) as pool:
        while len(started)<len(keys) or active:
            if prep and prep[1].done():
                try: prep[1].result()
                except Exception:
                    log('FAILED prepare',prep[0]);traceback.print_exc()
                    failures.add(prep[0]);started.add(prep[0])
                prep=None
            for k,f in list(active.items()):
                if not f.done(): continue
                del active[k]
                try: f.result()
                except Exception:
                    log('FAILED capture',k);traceback.print_exc()
                    failures.add(k)
            for k in keys:
                if (work/'results'/k/'record.pending').exists() and (work/'results'/k/'record.webm').exists(): started.add(k)
            remaining=[k for k in keys if k not in started]
            ready=[k for k in remaining if (work/'input'/(k+'.mp4')).exists()]
            if ready and len(active)<args.jobs and time.monotonic()-last>=args.stagger:
                key=ready[0]
                started.add(key)
                active[key]=pool.submit(camera,work,key)
                last=time.monotonic()
            if not args.prepared and not prep and len(ready)<args.jobs+1:
                unseen=[k for k in remaining if k not in ready]
                if unseen:
                    key=unseen[0]
                    log('preparing',key)
                    prep=(key,pool.submit(prepare,key,work))
            time.sleep(1)
    log('Finished',len(keys)-len(failures),'failed',sorted(failures))
    if failures: raise SystemExit(1)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work',type=Path)
    parser.add_argument('keys',nargs='*')
    parser.add_argument('--jobs',type=int,default=2)
    parser.add_argument('--prepared',action='store_true')
    parser.add_argument('--keep',action='store_true')
    parser.add_argument('--stagger',type=float,default=9)
    args=parser.parse_args()
    batch(list(dict.fromkeys(args.keys)) or sorted(STATIONS,key=lambda k:-VIDEOS[k]['duration']))
