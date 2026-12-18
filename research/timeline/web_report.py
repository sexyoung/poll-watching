"""Publish only results observed on the production web page. References are for scoring only."""
import argparse, collections, csv, json, subprocess, time, traceback
from pathlib import Path
from urllib.parse import quote
from web_sources import HERE, SOURCES, STATIONS, VIDEOS, settings
from bisect import bisect_right
from web_events import provisional, presentations, quantile, add_media_times, export_media, counters, final_totals, source_range

MEDIA=Path('ballot-media/web')
# Exclude the entire source if even a subset trained a detector, including
# background-only patches. Both stations of a movie share the same source.
TRAIN={'n03','n05','n07','n07y','n14','n16','n18','n19','n22','n23','n27',
       'b13','b16','b18','b20','b21'}
def read_csv(path):
    with path.open(encoding='utf-8-sig') as f: return list(csv.DictReader(f))

TRAIN.update('n'+r['video'][3:] for r in read_csv(HERE.parent/'detector/expanded-labels.csv')
             if r['video'].startswith('new'))
_training_files={v['file'] for k,v in SOURCES.items() if k in TRAIN}
TRAIN.update(k for k,v in VIDEOS.items() if v['file'] in _training_files)

def station_annotations(name):
    # All annotations from the retired full-frame test concern the yellow station.
    for row in read_csv(HERE/name):
        if row['id']=='n25': row['id']='n25r'
        yield row

def references():
    data=collections.defaultdict(list)
    def add(k,a,b,label,source,t=None):
        if label=='x': return
        data[k].append(dict(a=a,b=b,second=t if t is not None else round((a+b)/2,3),
            label=int(label) if label.isdigit() else label if label=='invalid' else '',source=source))
    names={Path(v['file']).name:k for k,v in VIDEOS.items() if k.startswith('b')}
    for r in read_csv(HERE.parent/'stamps/labels-v2.csv'):
        if r['label']: add(names[r['video']],float(r['start']),float(r['end']),r['label'],'既有覆核 #'+r['event'])
    for r in station_annotations('references.csv'):
        if r['id'] in ('n05','n14'): continue
        t=float(r['second'])
        add(r['id'],t-.3,t+.3,r['label'],r['source'].replace('本輪','先前')+' #'+r['reference'],t)
    for k,f in [('n05',HERE.parent/'distant/labels.csv'),('n14',HERE/'n14.csv'),('n07y',HERE/'n07y.csv')]:
        for r in read_csv(f):
            add(k,float(r['start']),float(r['end']),r['label'],r.get('source','既有目視').replace('本輪','先前')+' #'+r['event'],
                float(r['second']) if r.get('second') else None)
    # The existing six IMG_0079 labels only cover the raised yellow ballots.
    data['n04r'].extend(r.copy() for r in data['n04'])
    data['n04r'].sort(key=lambda r:r['second'])
    return data

def match(events, refs):
    pairs=[[i for i,e in enumerate(events) if e['start']<=r['b'] and e['end']>=r['a']] for r in refs]
    used=collections.Counter(i for group in pairs for i in group)
    for i,n in used.items():
        if n>1:
            events[i]['overlap']=n
            events[i]['note']+=f' 此段與 {n} 筆參考重疊，請核對是否合併。'
    for ref,group in zip(refs,pairs):
        if len(group)==1 and used[group[0]]==1: events[group[0]]['ref']=ref
        else:
            t=ref['second']
            events.append(dict(start=t,end=t,second=t,ref=ref,candidate=None,missing='配對不明' if group else '漏偵',
              note='參考時間與網頁事件無法一對一配對。' if group else '此參考時段沒有對應的網頁計票或暫判。'))
    events.sort(key=lambda e:e['start'])

def annotate_references(events,changes):
    # A HUD number at an annotated instant is useful for diagnosing a
    # merged window, but is never a vote or a scoring input.
    times=[c['sourceSeconds'] for c in changes]
    for e in events:
        if not e.get('ref'): continue
        t=e['ref']['second']
        i=bisect_right(times,t)
        status=changes[i-1]['status'] if i else '正在準備辨識'
        e['atReference']=status
        number=provisional(status)
        if number: e['displayed']=number
        if not e.get('missing'): continue
        if e['missing']=='配對不明':
            e['note']='此參考與其他亮票共用一段網頁紀錄，或同時對到多段。無法逐張核對結算。'
        e['note']+=f' {t:.2f} 秒畫面顯示「{status}」。'
        for c in changes[i:i+25]:
            if c['sourceSeconds']>t+.3: break
            n=provisional(c['status'])
            if n and n!=number:
                e['note']+=f" {c['sourceSeconds']:.2f} 秒暫判 {n} 號。"
                e['nearby']=n
                break

def describe(e,control):
    ref=e.get('ref',{}).get('label')
    pred=e['candidate']
    review=e.get('reviewText','')
    if e.get('missing'): status=e['missing']
    elif control: status='對照'
    elif e.get('settled') is None: status='未結算'
    elif ref=='invalid': status='無效票'
    elif e['invalid']: status='初判無效'
    elif pred is None: status='未判號'
    elif not ref: status='未核對'
    else: status='判對' if ref==pred else '判錯'
    if control: validity='不適用'
    elif e.get('invalid'): validity='初判無效'
    elif ref=='invalid':
        validity='無效票'
        e['note']='使用者先前判為無效票，未提供正式理由。'+e['note']
    elif '未見清楚印記' in review or '同時有印痕' in review: validity='疑似無效'
    elif '異常筆畫' in review or '大片印痕' in review: validity='印痕待查'
    else: validity='未確定'
    e.update(status=status,validity=validity)
    if e.get('provisional') and e['provisional']!=[pred]:
        e['note']='畫面曾暫判 '+ '、'.join(map(str,e['provisional']))+' 號。'+e['note']
    if e.get('delay') is not None and e['delay']>=0:
        e['note']+=f" 首次暫判 {e['delay']} 毫秒。"
    if e.get('settled') is not None and e.get('matchDelay') is not None and e['matchDelay']!=e['delay']:
        e['note']+=f" 首次顯示最終號次 {e['matchDelay']} 毫秒。"
    e['note']=e['note'].strip()

def stats(events):
    s=collections.Counter()
    for e in events:
        s[e['status']]+=1
        s['refs']+=int(isinstance(e.get('ref',{}).get('label'),int))
        s['merged']+=int(bool(e.get('overlap')))
        if e.get('settled') is None: continue
        s['detected']+=1
        s['number']+=int(bool(e['candidate']))
        s['invalid']+=int(bool(e.get('invalid')))
        s['pending']+=int(not e['candidate'] and not e.get('invalid'))
        s['suspect']+=int(e['validity']=='疑似無效')
    delays=[e['matchDelay'] for e in events if e.get('matchDelay') is not None]
    s.update(timed=len(delays),quick=sum(d<=500 for d in delays))
    return dict(s,median=quantile(delays,.5),p90=quantile(delays,.9))

def entry(k):
    v=VIDEOS[k]
    return dict(file=v['file'],name=Path(v['file']).name+(' · '+v['station'] if v.get('station') else ''),
        station=v.get('station','單區'),id=k,count=v['count'],duration=v['duration'],control=v.get('control',False),
        uncertain=v.get('uncertain',False),zone=float(settings(k)),crop=v.get('crop'),trained=k in TRAIN)

def atomic(path,txt):
    tmp=path.with_suffix(path.suffix+'.tmp')
    tmp.write_text(txt)
    tmp.replace(path)

def playback(item, original):
    """Keep the source and recording clocks separate, including for older reports."""
    if VIDEOS.get(item.get('id'),{}).get('stationOnly'): return {}
    path = Path(item['file'])
    info = {}
    if path.is_file() and path.parts[0] == 'videos' and '..' not in path.parts:
        info['original'] = quote(path.as_posix())
        # Cropped stations must remain isolated. A damaged file may seek
        # successfully to the start but fail partway through a presentation.
        if not (item.get('crop') or item.get('partial') or item.get('warning')):
            codec = original.get('codec_name')
            if codec in ('h264', 'hevc') and path.suffix.lower() in ('.mov', '.mp4', '.m4v'):
                info['codec'] = codec
    return info

def prepare_playback(work, movie):
    if 'playback' not in movie:
        # Old recordings contain the only copy of the visible overlay.
        metadata = work/'input'/(movie['id']+'.json')
        original = json.loads(metadata.read_text())['original'] if metadata.exists() else {}
        movie['playback'] = dict(playback(movie, original), recording=True)
    if movie['playback'].get('codec'):
        for e in movie['events']:
            e['sourceRange'] = source_range(e, movie['actual'])

def clip_url(m, e):
    p = m['playback']
    if p.get('codec') == 'h264':
        a,b = e['sourceRange']
        return f"{p['original']}#t={a},{b}"
    return f"{MEDIA/m['id']}/preview.mp4#t={e['from']},{e['to']}"

def export_review_crops(item, events, dst):
    """Supplement the web screenshots with original pixels at annotated instants."""
    crops={float(r['second']):r for r in read_csv(HERE/'web-review-crops.csv') if r['id']==item['id']}
    if not crops: return
    left,top,width,height=item['crop']
    # Keep a scored reference at its annotated instant. Other close-ups
    # are visual reviews only, attached to a single overlapping event.
    for t in crops:
        hits=[e for e in events if e.get('ref',{}).get('second')==t]
        if not hits: hits=[e for e in events if e['start']<=t<=e['end']]
        if len(hits)!=1: continue
        e=hits[0]
        if e.get('ref',{}).get('second',t)!=t or e.get('referenceImage'): continue
        x,y,w,h=(int(crops[t][key]) for key in ('x','y','w','h'))
        if not (left<=x<x+w<=left+width and top<=y<y+h<=top+height):
            raise ValueError(f"Review crop outside {item['id']} at {t}")
        # Preserve the colour image above its high-pass view. The latter
        # is for visual inspection and never enters the camera stream.
        filt=(f'crop={w}:{h}:{x}:{y}:exact=1,format=yuv420p,split[raw][grey];'
              '[grey]format=gray,split[a][b];[b]gblur=sigma=3[c];'
              "[a][c]blend=all_expr='(A-B)*9+176',format=yuv420p[d];"
              '[raw][d]vstack,scale=iw*3:ih*3:flags=lanczos')
        name=f'review-{round(t*1000)}.jpg'
        subprocess.run(['ffmpeg','-v','error','-nostdin','-y','-threads','2','-ss',str(t),
                        '-i',item['file'],'-filter_complex_threads','1','-filter_complex',filt,
                        '-frames:v','1','-q:v','2',str(dst/name)],check=True)
        if not (dst/name).is_file(): raise ValueError(f'Missing review frame at {t}')
        e.update(referenceImage=name,imageSecond=t)

def process(work,k,refs):
    folder=work/'results'/k
    dst=MEDIA/k
    raw=folder/'record.pending'
    log=json.loads(raw.read_text())
    sample=log['samples'][-1]
    item=entry(k)
    if log['errors'] or not sample['ended'] or log['settings']!=[str(item['count']),settings(k)]:
        raise ValueError('Incomplete page '+k)
    events=presentations(log)
    duration=sample['seconds']
    match(events,[r for r in refs if 0<=r['second']<duration])
    annotate_references(events,log['changes'])
    video=folder/'record.webm'
    rec_duration=add_media_times(events,log,video)
    for e in events: describe(e,item['control'])
    counts=stats(events)
    totals=counters(final_totals(log))
    if sum(totals.values())!=counts.get('detected',0): raise ValueError('Tally mismatch '+k)
    inputs=json.loads((work/'input'/(k+'.json')).read_text())
    locked=next((c.get('paper','').split('已鎖定')[1].split('重新')[0].split(' · ')[0] for c in log['changes'] if '已鎖定' in c.get('paper','')),'')
    item.update(actual=duration,partial=abs(item['duration']-duration)>.75,warning=bool((work/'input'/(k+'.log')).stat().st_size),
        events=events,stats=counts,models=log['models'],build=Path(log['build']).name,browser=log['browser'],
        size=log['size'],frames=sample['frames'],dropped=sample['dropped'],recording=rec_duration,locked=locked,
        startup=next((round(r['sourceSeconds']*1000) for r in log['changes'] if r['status']!='正在準備辨識'),None),
        elapsed=sample['elapsed'],reencoded=not inputs['remux'],totals=final_totals(log))
    print(time.ctime(),'media',k,len(events),counts,flush=True)
    dst.mkdir(parents=True,exist_ok=True)
    replay=item['playback']=playback(item, inputs['original'])
    outlines=folder/'record.outlines'
    if replay.get('codec') and outlines.is_file():
        data=json.loads(outlines.read_text())
        if data['frames'] and data['size']==log['size']:
            # A local script also works when the HTML is opened via file://.
            payload=json.dumps(data,ensure_ascii=False,separators=(',',':'))
            atomic(dst/'outlines.js', f"window.ballotOutlines({json.dumps(k)},{payload})")
            replay['outlines']=True
    replay['recording']=replay.get('codec')!='h264' or (bool(events) and not replay.get('outlines'))
    export_media(video,dst,events,preview=replay['recording'])
    export_review_crops(item,events,dst)
    if any(not (dst/(e['shot']+'.jpg')).is_file() for e in events): raise ValueError('Incomplete photos '+k)
    # Retain the original log in the work folder and export a portable copy alongside the recording.
    log['args'].update(input=item['file'],crop=item['crop'])
    for key in ['dist','out']: log['args'].pop(key,None)
    atomic(dst/'web.json',json.dumps(log,ensure_ascii=False,separators=(',',':')))
    atomic(folder/'web.json',json.dumps(item,ensure_ascii=False,separators=(',',':')))

def write_csv(path,rows):
    tmp=path.with_suffix('.tmp')
    with tmp.open('w',newline='',encoding='utf-8-sig') as f: csv.writer(f).writerows(rows)
    tmp.replace(path)

def progress(work,movies):
    seconds=remaining=0
    active=[]
    for m in movies:
        if 'events' in m:
            seconds+=m['actual']
        else:
            path=work/'results'/m['id']/'record.progress'
            if path.exists():
                sample=json.loads(path.read_text())
                m['progress']=sample['seconds']
                active.append(dict(id=m['id'],seconds=sample['seconds'],duration=sample['duration'],
                                   updated=sample.get('updated',0),dropped=sample.get('dropped',0),
                                   totals=sample.get('totals',[])))
            seconds+=m.get('progress',0)
            remaining+=max(0,m['duration']-m.get('progress',0))
    progress=dict(seconds=seconds,remaining=remaining,done=sum('events' in m for m in movies),asof=time.time(),active=active)
    for m in movies:
        if not m.get('retesting'): continue
        path=work/'results'/m['id']/'record.progress'
        if path.exists():
            sample=json.loads(path.read_text())
            progress['retest']=dict(id=m['id'],seconds=sample['seconds'],duration=sample['duration'],
                                    updated=sample['updated'],dropped=sample['dropped'],totals=sample.get('totals',[]))
        break
    atomic(MEDIA/'progress.js','window.reportProgress?.('+json.dumps(progress)+')')
    return progress

def compare_replay(previous, current):
    """Find the new clips for previously unresolved events without changing their scores."""
    def overlaps(a,b):
        common=min(a['end'],b['end'])-max(a['start'],b['start'])
        return common>0 and common>=.5*min(a['end']-a['start'],b['end']-b['start'])
    pairs={i:[j for j,e in enumerate(current) if not e.get('missing') and overlaps(b,e)]
           for i,b in enumerate(previous) if not b.get('missing')}
    uses=collections.Counter(j for hits in pairs.values() for j in hits)
    rows=[]
    for i,hits in pairs.items():
        old=previous[i]
        if old['status'] not in ('未判號','未結算'): continue
        if not hits: result='時段未對應'
        elif len(hits)>1: result='原時段拆成多段'
        elif uses[hits[0]]>1: result='多段合併'
        elif current[hits[0]].get('overlap'): result='多筆參考重疊'
        else: result=current[hits[0]]['status']
        rows.append(dict(index=i,start=old['start'],end=old['end'],status=old['status'],
                         previews=old.get('provisional',[]),hits=hits,result=result))
    return rows

def attach_reviews(movies, reviews):
    # Link human-readable notes after scoring. Neither predictions nor
    # reference labels are inputs to the review-to-timestamp match.
    index={m['id']:m for m in movies if 'events' in m}
    for m in index.values():
        m['reviews']=[]
        for e in m['events']: e.pop('reviews',None)
    for row in reviews:
        m=index.get(row['id'])
        if m is None: continue
        t=float(row['second'])
        if not 0<=t<=m['actual']: raise ValueError('Review timestamp outside '+row['id'])
        note=dict(t=t,reading=row['reading'],evidence=row['evidence'])
        exact=[i for i,e in enumerate(m['events']) if abs(e.get('ref',{}).get('second',-1)-t)<.01]
        hits=exact or [i for i,e in enumerate(m['events']) if e['start']<=t<=e['end']]
        if len(hits)==1:
            m['events'][hits[0]].setdefault('reviews',[]).append(note)
            note['index']=hits[0]
        m['reviews'].append(note)
    for movie in index.values():
        movie['reviews'].sort(key=lambda r:r['t'])

def publish(work,movies):
    for movie in movies:
        if 'events' in movie: prepare_playback(work, movie)
        movie['trained']=movie['id'] in TRAIN
        if VIDEOS[movie['id']].get('comparison'):
            movie.update(comparison=True, station=VIDEOS[movie['id']]['station'], name=entry(movie['id'])['name'])
    reviews=list(station_annotations('web-reviews.csv'))
    attach_reviews(movies,reviews+[dict(r,id='n04r') for r in reviews if r['id']=='n04'])
    rows=[['區域','影片','原片起秒','原片迄秒','截圖秒','計入號次','參考','核對','票效','原因與提示','參考來源','訓練來源','截圖','回放片段','暫判號次','結算秒','首次暫判毫秒','首次出現最終號次毫秒','截圖附近網頁提示','暫判出現時間與號次','參考時刻網頁提示','Codex 畫面複核（不計票）']]
    summary=[['區域','影片','範圍','候選人數','亮票區域','片長秒','播放秒','結算','報號','待確認','初判無效','未結算','可核號','判對','判錯','漏偵','配對不明','辨識率','報號率','首次網頁回應毫秒','反應樣本','最終號次中位毫秒','最終號次P90毫秒','瀏覽器影片幀','播放掉幀','版本','紀錄']]
    for m in movies:
        if 'events' not in m: continue
        k=m['id']
        s=collections.Counter(m['stats'])
        for e in m['events']:
            r=e.get('ref',{})
            y=r.get('label')
            rows.append([k,m['file'],e['start'],e['end'],e['second'],e['candidate'] or '',
                '無效票' if y=='invalid' else y,e['status'],e['validity'],e['note'],r.get('source'),'是' if m['trained'] else '否',
                MEDIA/k/(e['shot']+'.jpg'),clip_url(m,e),
                '、'.join(map(str,e.get('provisional',[]))),e.get('settled'),e.get('delay'),e.get('matchDelay'),e.get('shotStatus'),
                '、'.join(f'{h[0]}s {h[2]}' for h in e.get('hints',[])),e.get('atReference'),
                ' / '.join(f"{v['t']}s {v['reading']} {v['evidence']}" for v in e.get('reviews',[]))])
        summary.append([k,m['file'],'全畫面對照，排除彙總' if m.get('comparison') else '對照' if m['control'] else '訓練來源' if m['trained'] else '其他',m['count'],m['zone'],m['duration'],m['actual'],
            *[s[j] for j in ['detected','number','pending','invalid','未結算','refs','判對','判錯','漏偵','配對不明']],
            f"{s['判對']/s['refs']:.1%}" if s['refs'] and not m['control'] else '',
            f"{s['number']/s['detected']:.1%}" if s['detected'] and not m['control'] else '',
            m['startup'],s['timed'],s['median'],s['p90'],m['frames'],m['dropped'],m['build'],MEDIA/k/'web.json'])
    write_csv(Path('ballot-summary.csv'),summary)
    write_csv(Path('ballot-report.csv'),rows)
    raw=json.dumps(movies,ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')
    page=(HERE/'web-template.html').read_text().replace('/*MOVIES*/',raw)
    atomic(Path('ballot-report.html'),page)
    print(time.ctime(),'Published',len(summary)-1,'of',len(movies),'rows',len(rows)-1,flush=True)

def main(args):
    work=args.work.resolve()
    MEDIA.mkdir(exist_ok=True,parents=True)
    refs=references()
    last=None
    failed=set()
    while True:
        movies=[]
        pending=[]
        for key in VIDEOS:
            folder=work/'results'/key
            if key not in STATIONS and not folder.exists(): continue
            if (folder/'web.json').is_file():
                item=json.loads((folder/'web.json').read_text())
            else:
                item=entry(key)
                if key not in failed and (folder/'record.pending').exists() and (folder/'record.webm').exists() and (folder/'record.webm').stat().st_size:
                    pending.append(key)
            movies.append(item)
        p=progress(work,movies)
        if p['done']!=last:
            publish(work,movies)
            last=p['done']
        if last==len(movies): break
        if pending:
            k=min(pending,key=lambda k:VIDEOS[k]['duration'])
            try: process(work,k,refs[k])
            except Exception:
                traceback.print_exc()
                failed.add(k)
            continue
        if not args.watch: break
        time.sleep(20)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('--watch',action='store_true')
    main(p.parse_args())
