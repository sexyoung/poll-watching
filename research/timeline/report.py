"""Build the offline per-film timeline and materialize seekable, silent playback media."""
import argparse
import collections
import csv
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
from PIL import Image, ImageChops, ImageFilter

if __package__:
    from .tracking import compare_tracking
    from .scales import evaluate, header as scale_columns, mark, transfer_counts
else:
    from tracking import compare_tracking
    from scales import evaluate, header as scale_columns, mark, transfer_counts

here = Path(__file__).parent
manifest = json.loads((here/'videos.json').read_text())
training = {'n05','n16','n18','n23','n27','b13','b16'}
columns = ('影片','起秒','迄秒','截圖秒','判號','參考','核對','票效','判讀理由','參考來源','訓練來源','截圖','片段')
media = Path('ballot-media')


def references():
    refs = collections.defaultdict(list)
    by_name = {Path(v['file']).name: k for k,v in manifest.items() if k.startswith('b')}
    with (here.parent/'stamps/labels-v2.csv').open(encoding='utf-8-sig') as f:
        for r in csv.DictReader(f):
            if not r['label']:
                continue
            key = by_name[r['video']]
            a,b = float(r['start']),float(r['end'])
            refs[key].append(dict(a=a,b=b,second=round((a+b)/2,3),label=int(r['label']),
                                  source='既有覆核 #'+r['event']))
    with (here/'references.csv').open() as f:
        for r in csv.DictReader(f):
            t = float(r['second'])
            y = r['label']
            refs[r['id']].append(dict(a=t-.3,b=t+.3,second=t,label=int(y) if y.isdigit() else y,
                                      source=r['source']+' #'+r['reference']))
    return refs


def align(events, refs):
    # Never score several lifts against the same reference or credit a merged event twice.
    groups = [[i for i,e in enumerate(events) if e['start'] <= r['b'] and e['end'] >= r['a']] for r in refs]
    used = collections.Counter(i for group in groups for i in group)
    for r,group in zip(refs,groups,strict=True):
        if len(group)==1 and used[group[0]]==1:
            events[group[0]]['ref'] = r
        else:
            events.append(dict(start=r['second'],end=r['second'],second=r['second'],ref=r,
                               missing='配對不明' if group else '漏偵',candidate=None,
                               shot='ref'+str(len(events))))
    return sorted(events,key=lambda e:e['start'])


def classify(e, control):
    ref = e.get('ref',{})
    predicted = e['candidate']
    expected = ref.get('label')
    issue = e.get('review',{})
    reason = issue.get('reason')
    e['status'] = ('對照' if control else e.get('missing') or
                   ('無效票' if expected=='invalid' else '未判號' if not predicted else
                    '未核對' if not expected else '判對' if expected==predicted else '判錯'))
    e['validity'] = ('不適用' if control else '無效票' if expected=='invalid' else
                     '疑似無效' if reason in ('unmarked','multiple') else
                     '印痕待查' if reason in ('dense','symbol') else '未確定')
    note = e.get('issue','')
    if reason and reason!='unclear':
        note += f"（{issue['support']}/{issue['frames']} 幀）"
    if control:
        note = '公投或整理畫面，僅記錄程式觸發，不計入候選人統計。'
    elif expected=='invalid':
        note = '使用者先前判定無效，未提供正式理由。'+('影像覆核提示為'+note if note else '本次未取得足夠票面證據。')
    elif e.get('missing'):
        note = '此為目視參考時間，沒有唯一對應的程式事件。'
    elif not predicted and not note:
        note = '沒有取得足以結算的號碼，票效需看完整票面。'
    if e['end']-e['start']>8:
        note += ' 此段超過 8 秒，可能合併多次亮票或持續框到背景。'
    if 'audit' in e:
        note = e['audit']
    e['note'] = note
    return e


def distant_audit(events, meta, output):
    # Scope is reviewed independently of the predicted candidate. Fail on a
    # changed window instead of carrying an old label across a split/merge.
    folder = here.parent/'distant'
    with (folder/'labels.csv').open() as f:
        reviewed = list(csv.DictReader(f))
    with (folder/'validation.csv').open() as f:
        validation = list(csv.DictReader(f))
    digest = hashlib.sha256(Path('src/distant-model.json').read_bytes()).hexdigest()[:12]
    summary = collections.Counter()
    rows, shown = [], []
    for e, r, val in zip(events, reviewed, validation, strict=True):
        if (e['shot'] != r['event'] or e['shot'] != val['event'] or val['model'] != digest or
                e['start'] != float(r['start']) or e['end'] != float(r['end'])):
            raise ValueError('Recheck distant review and weights at '+e['shot'])
        y = r['label']
        visible = y.isdigit()
        old = r['previous']
        held = val['held']
        e['original'] = str(e['shot']).zfill(3)
        e['revisit'] = not old
        e['audit'] = r['note']
        e['held'] = held
        if visible:
            e['ref'] = dict(label=int(y), source=r['source']+' #'+e['original'])
        if y!='x':
            shown.append(e)
        if old:
            continue
        summary['original'] += 1
        summary['excluded' if y=='x' else 'readable' if visible else 'unclear'] += 1
        if visible:
            summary['recovered'] += e['candidate']==int(y)
            summary['correct' if held==y else 'wrong' if held else 'abstained'] += 1
        elif y=='?' and held:
            summary['unverified'] += 1
        status = '排除' if y=='x' else '看不清' if not visible else '可判讀'
        rows.append([e['original'],e['start'],e['end'],e['second'],status,y if visible else '',
                     e['candidate'] or '',held,r['note'],r['source'],
                     media/meta['id']/(e['shot']+'.jpg') if y!='x' else '',
                     f"{media/meta['id']}/preview.mp4#t={max(0,e['start']-.7):.1f},{e['end']+.8:.1f}" if y!='x' else ''])
    meta['audit'] = dict(summary, model=digest)
    write_csv(output.with_name(Path(meta['file']).stem+'-review.csv'),
              ['原編號','起秒','迄秒','截圖秒','目視分類','目視號碼','訓練後回放','留段驗證','判讀依據','來源','截圖','片段'],rows)
    return shown


def reviewed_lifts(events, review):
    """Bind reviewed images to the exact original events, retaining detector misses."""
    original = iter(events)
    rows = []
    for r in review:
        key = r['event']
        start, end, second = (float(r[k]) for k in ('start','end','second'))
        if not start <= second <= end or (rows and start < rows[-1]['end']):
            raise ValueError('Overlapping or invalid review at '+key)
        if key.startswith('M'):
            e = dict(start=start, end=end, shot=key, candidate=None, missing='漏偵')
        else:
            e = next(original, None)
            if not e or (e['shot'],e['start'],e['end']) != (key,start,end):
                raise ValueError('Review must be updated for event '+key)
            e['scanSecond'] = e['second']
        e['original'] = key.zfill(3)
        e['second'] = second
        if r['x']:
            e['reviewCrop'] = [int(r[k]) for k in 'xywh']
        if r['label'] != '?':
            e['ref'] = dict(label=int(r['label']), source='Codex 目視 #'+e['original'])
        e['visual'] = r['note'] or f"第 {r['label']} 欄數字上方可見圈印。"
        rows.append(e)
    if next(original, None):
        raise ValueError('Additional detections require review')
    return rows


def compare_readers(item, output):
    # All readers use the same upstream detector. Misses count only in the
    # overall film score, never as a classification error or a correct answer.
    counts = {key:collections.Counter() for key in ('standard','native','half','fallback')}
    rows = []
    for e in item['events']:
        y = e.get('ref',{}).get('label')
        results = []
        if not e.get('missing'):
            primary = e['candidate']
            native, half = (e['comparison'][k]['candidate'] for k in ('native','half'))
            for mode, prediction in zip(counts, (primary,native,half,primary or half), strict=True):
                mark = ('未核對' if y is None else '未判號' if not prediction else
                        '判對' if prediction == y else '判錯')
                counts[mode][mark] += 1
                results.extend([prediction or '',mark])
        else:
            results = ['', '漏偵'] * len(counts)
        folder = media/item['id']
        rows.append([e['original'],e['start'],e['end'],e['second'],y or '看不清',*results,
                     e['visual'],e['validity'],e.get('scanSecond',''),folder/(e['shot']+'.jpg'),
                     f"{folder}/preview.mp4#t={e['from']},{e['to']}"])
    item['comparisonStats'] = counts
    write_csv(output.with_name(item['reviewFile']),
              ['編號','起秒','迄秒','覆核截圖秒','目視號碼','一般','一般核對','遠景原尺寸','原尺寸核對',
               '遠景半尺寸','半尺寸核對','模擬補讀','補讀後核對','目視依據','票效','原截圖秒','截圖','片段'],rows)


def make_media(folder,key,events):
    out = media/key
    out.mkdir(parents=True,exist_ok=True)
    preview = out/'preview.mp4'
    source = folder/'preview.mp4'
    if not preview.exists() or preview.stat().st_mtime_ns != source.stat().st_mtime_ns or preview.stat().st_size != source.stat().st_size:
        shutil.copy2(source,out/'preview.part')
        (out/'preview.part').replace(preview)
    cap = None
    for e in events:
        dest=out/(e['shot']+'.jpg')
        detail=out/(e['shot']+'-detail.jpg')
        stamp = source.stat().st_mtime
        if 'visual' in e:
            stamp = max(stamp, (here/(key+'.csv')).stat().st_mtime)
        if e.get('additional'):
            stamp = max(stamp, (folder/(e['shot']+'.png')).stat().st_mtime)
        if dest.exists() and dest.stat().st_mtime > stamp and ('visual' not in e or detail.exists()):
            continue
        if key == 'n07y':
            # The input here is rotated differently from the older white run.
            im = Image.open(folder/(e['shot']+'.png'))
        elif 'reviewCrop' in e:
            # The review time and crop are for display only, after inference.
            x,y,w,h = e['reviewCrop']
            png = subprocess.check_output(['ffmpeg','-v','error','-threads','2','-ss',str(e['second']),
                '-i',manifest[key]['file'],'-an','-vf',f'format=rgb24,crop={w}:{h}:{x}:{y}',
                '-frames:v','1','-threads','1','-f','image2pipe','-vcodec','png','-'])
            im = Image.open(io.BytesIO(png))
        elif 'missing' in e:
            import cv2
            if cap is None:
                cap=cv2.VideoCapture(str(source))
            cap.set(cv2.CAP_PROP_POS_FRAMES,int(e['second']*8))
            ok,frame=cap.read()
            if not ok:
                raise RuntimeError(f"Missing reference frame {key} {e['second']}")
            im = Image.fromarray(frame[:,:,::-1])
        else:
            im=Image.open(folder/(e['shot']+'.png'))
        im.thumbnail((1024,768))
        im.save(dest,'JPEG',quality=93)
        if 'visual' in e:
            green = im.getchannel('G')
            background = green.filter(ImageFilter.GaussianBlur(6))
            ImageChops.subtract(green, background, scale=1/10, offset=170).save(detail,'JPEG',quality=96)
    if cap is not None:
        cap.release()


def write_csv(path,head,rows):
    tmp=path.with_suffix('.tmp')
    with tmp.open('w',encoding='utf-8-sig') as f:
        w=csv.writer(f)
        w.writerow(head)
        w.writerows(rows)
    tmp.replace(path)


def tracking_trial(meta, folder, output, windows, baseline):
    events, tracking = compare_tracking(folder, windows, baseline)
    key = 'n07y'
    stats = collections.Counter()
    rows = []
    for e in events:
        classify(e, False)
        e['note'] = e['visual']
        reason = {'blank': '整張票未見圈印，完全空白', 'between': '圈印落在兩欄正中間，無法辨別歸屬'}.get(e.get('invalid'))
        if reason:
            e['validity'] = '初判無效'
            e['status'] = '判錯' if e.get('ref', {}).get('label') else '初判無效'
            e['note'] = f'AI 初判無效票，{reason}。請人工覆核。' + e['visual']
        interval = e.get('interval', [e['start'], e['end']])
        e['from'] = round(max(0, min(e['start'], interval[0]) - .7), 3)
        e['to'] = round(min(baseline['duration'], max(e['end'], interval[1]) + .8), 3)
        label = e.get('ref', {}).get('label')
        stats['refs'] += int(bool(label))
        stats['detected'] += int(not e.get('missing'))
        stats['number'] += int(bool(e['candidate']))
        stats[e['status']] += 1
        history = e.get('history', {})
        previous = [history.get(k) or '未判號' for k in ('before', 'slow', 'small')]
        result = e.get('missing') or e['candidate'] or ('初判無效' if reason else '未判號')
        output_fields = [result]
        if tracking.get('rings'):
            output_fields = ['' if e.get('additional') else history.get('wide') or '未判號',
                             result, e.get('ringFrames', 0), e.get('faceFrames', 0), reason or '']
        rows.append([e['original'], e['stage'], e['start'], e['end'], e['second'], label or '',
                     *(['']*3 if e.get('additional') else previous),
                     *output_fields, e['status'],
                     *(['', ''] if e.get('missing') else interval), e['samples'], e['rescued'], e['note'],
                     media/key/(e['shot']+'.jpg'), f"{media/key}/preview.mp4#t={e['from']},{e['to']}"])
    make_media(folder, key, events)
    filename = 'fucose0725-review.csv'
    write_csv(output.with_name(filename), ['編號','區段','參考或新增起秒','迄秒','截圖秒','目視號碼',
        '舊版 50%','新定位 50%','新定位與快速追蹤 50%','新定位與快速追蹤 55%',
        *(['遠距圈印 55%', '原圖與局部對比幀數', '整票清晰幀數', '初判無效理由'] if tracking.get('rings') else []),
        '55% 核對',
        '55% 偵測起秒','55% 偵測迄秒','偵測到票面幀數','小票補定位幀數','說明','截圖','片段'], rows)
    return dict(id=key, name=Path(meta['file']).name+' · 右側黃票', file=meta['file'],
                station='右側單區 960 × 720', color='yellow', count=6, zone=.55, fps=baseline['fps'],
                frames=baseline['frames'], actual=baseline['duration'], duration=meta['duration'],
                trial=tracking, reviewFile=filename, events=events, stats=stats)


def yellow_trial(meta, work, output):
    # This independent run has its own time windows. It must neither replace
    # the original white-paper series nor count the video twice in totals.
    key = 'n07y'
    folder = work/key
    result = json.loads((folder/'result.json').read_text())
    digest = hashlib.sha256(Path('src/multiscale-model.json').read_bytes()).hexdigest()
    if result['model'] != digest or result['frames'] != 32988 or result['fps'] != 10:
        raise ValueError('Recheck the frozen six-column trial before publishing')
    with (here/(key+'.csv')).open() as f:
        events = reviewed_lifts(result['events'], csv.DictReader(f))
    if (folder / 'wide-result.json').exists():
        return tracking_trial(meta, folder, output, events, result)
    visible = set(result['visible'])
    stats = collections.Counter()
    rows = []
    for e in events:
        classify(e, False)
        e['note'] = e['visual']
        e['from'] = round(max(0, e['start']-.7), 3)
        e['to'] = round(min(result['duration'], e['end']+.8), 3)
        e['visible'] = sum(i in visible for i in range(round(e['start']*10), round(e['end']*10)+1))
        label = e.get('ref', {}).get('label')
        missing = e.get('missing')
        if label:
            stats['refs'] += 1
        if not missing:
            stats['detected'] += 1
            stats['number'] += int(bool(e['candidate']))
        stats[e['status']] += 1
        predictions = []
        for k in ('base', 'alone', 'candidate'):
            value = e.get(k)
            predictions.extend([value or '', mark(value, label, missing) if missing or value else '未判號'])
        rows.append([e['original'], e['start'], e['end'], e['second'], label or '', *predictions,
                     e['visible'], e.get('rows', ''), e.get('used', ''), e['note'],
                     media/key/(e['shot']+'.jpg'), f"{media/key}/preview.mp4#t={e['from']},{e['to']}"])
    trial = transfer_counts(events)
    make_media(folder,key,events)
    filename = 'fucose0725-review.csv'
    write_csv(output.with_name(filename),['編號','起秒','迄秒','截圖秒','目視號碼','一般','一般核對',
        '多尺度單獨','單獨核對','補讀後','補讀核對','偵測到票面幀數','多尺度取樣幀數','判號採用幀數',
        '目視說明','截圖','片段'],rows)
    return dict(id=key, name=Path(meta['file']).name+' · 右側黃票', file=meta['file'],
                station='右側單區 960 × 720', color='yellow', count=6, zone=.5, fps=result['fps'],
                frames=result['frames'], actual=result['duration'], duration=meta['duration'],
                trial=dict(**trial,model=digest[:12]), reviewFile=filename, events=events,stats=stats)


def build(work, output):
    refs = references()
    movies,rows,summary = [],[],[]
    for key,meta in manifest.items():
        item=dict(**meta,id=key,name=Path(meta['file']).name,trained=key in training)
        if key == 'n07' and (work/'n07y/result.json').exists():
            item['yellow'] = yellow_trial(meta,work,output)
        movies.append(item)
        folder=work/key
        result=folder/'result.json'
        if not result.exists():
            progress=folder/'progress'
            try:
                item['progress']=json.loads(progress.read_text())[0]
            except (FileNotFoundError,json.JSONDecodeError):
                pass
            continue
        data=json.loads(result.read_text())
        item.update(actual=data['duration'],fps=data['fps'],cache=data['cache'],frames=data['frames'],
                    partial=abs(data['duration']-meta['duration'])>.75)
        item['warning'] = any(log.exists() and log.stat().st_size for log in
                              [folder/'decode.log', work/'cache'/(key+'.log')])
        if meta.get('raisedZone') and (folder/'rows.json').exists():
            events = distant_audit(data['events'],item,output)
        elif meta.get('compareDistant') and any('comparison' in e for e in data['events']):
            with (here/(key+'.csv')).open() as f:
                events = reviewed_lifts(data['events'],csv.DictReader(f))
        else:
            events=align(data['events'],[r for r in refs[key] if r['second']<data['duration']])
        make_media(folder,key,events)
        stats=collections.Counter()
        for e in events:
            classify(e,meta.get('control'))
            if 'visual' in e:
                e['note'] = e['visual']
            e['from']=round(max(0,e['start']-.7),3)
            e['to']=round(min(item['actual'],e['end']+.8),3)
            if e['end']-e['start']>8:
                e['from']=round(max(0,e['second']-2),3)
                e['to']=round(min(item['actual'],e['second']+2),3)
            ref=e.get('ref',{})
            y=ref.get('label')
            if isinstance(y,int):
                stats['refs']+=1
            if 'missing' not in e:
                stats['detected']+=1
                if e['candidate']:
                    stats['number']+=1
            stats[e['status']]+=1
            if e['validity']=='疑似無效':
                stats['suspect']+=1
            rows.append([item['file'],e['start'],e['end'],e['second'],e['candidate'] or '',
                         '無效票' if y=='invalid' else y,e['status'],e['validity'],e['note'],
                         ref.get('source'), '是' if item['trained'] else '否',
                         media/key/(e['shot']+'.jpg'),f"{media/key}/preview.mp4#t={e['from']},{e['to']}"])
        item.update(events=events,stats=stats)
        if any('comparison' in e for e in events):
            compare_readers(item,output)
        summary.append([meta['file'],meta['duration'],item['actual'],item['fps'],item['frames'],
                        '對照' if meta.get('control') else '訓練來源' if item['trained'] else '其他',
                        f"{stats['判對']/stats['refs']:.1%}" if stats['refs'] and not meta.get('control') else '',
                        f"{stats['number']/stats['detected']:.1%}" if stats['detected'] and not meta.get('control') else '',
                        *[stats[k] for k in ['detected','number','refs','判對','判錯','未判號','未核對','無效票','suspect','漏偵','配對不明']]])
    scale_rows = evaluate(movies,media)
    if scale_rows:
        write_csv(output.with_name('ballot-multiscale.csv'),scale_columns,scale_rows)
    write_csv(output.with_suffix('.csv'),columns,rows)
    write_csv(output.with_name('ballot-summary.csv'),['影片','片長秒','解碼秒','FPS','幀數','用途','辨識率','報號率','事件','報號','參考號碼','判對','判錯','未判號','未核對','無效票','疑似無效','參考漏偵','配對不明'],summary)
    text=(here/'template.html').read_text()
    data=json.dumps(movies,separators=(',',':'),ensure_ascii=False).replace('<','\\u003c')
    text=text.replace('/*MOVIES*/',data).replace('MODEL_HASH',hashlib.sha256(Path('src/stamp-model.json').read_bytes()).hexdigest()[:12])
    tmp=output.with_suffix('.part')
    tmp.write_text(text)
    tmp.replace(output)
    print('Videos:',len(summary),'Rows:',len(rows),flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('--output',type=Path,default=Path('ballot-report.html'))
    args=p.parse_args()
    build(args.work,args.output)
