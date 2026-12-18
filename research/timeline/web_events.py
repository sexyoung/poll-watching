"""Read the web page's visible counters and messages. No access to the recognition code."""
import collections, json, math, re, statistics
from bisect import bisect_left
from datetime import datetime
import subprocess

def counters(values):
    result=collections.Counter()
    for s in values:
        m=re.fullmatch(r'(\d+) 號 (\d+) 票',s)
        if m: result[int(m[1])]=int(m[2])
        else:
            m=re.fullmatch(r'(初判無效|待確認) (\d+) 張',s)
            if not m: raise ValueError('Unknown tally: '+s)
            result[m[1]]=int(m[2])
    return result

def provisional(text):
    m=re.match(r'暫判 (\d+) 號',text)
    return int(m[1]) if m else None

def quantile(nums,q):
    if nums and q==.5: return round(statistics.median(nums),1)
    return sorted(nums)[max(0,math.ceil(q*len(nums))-1)] if nums else None

def final_totals(log):
    # On camera shutdown BallotHud can finish the last lift after the
    # visible status observer stops. The player also samples the DOM totals.
    last=log['changes'][-1]
    if log.get('samples'):
        sample=log['samples'][-1]
        if (sample.get('ended') and not sample.get('error') and sample.get('totals')
                and sample['seconds']>=last['sourceSeconds']):
            return sample['totals']
    return last['totals']

def presentations(log):
    """Reconstruct display windows, never deriving a vote from a tentative label."""
    events=[]
    current=[]
    prev=collections.Counter()
    def close(t, outcome=None, review=''):
        if not current and outcome is None: return
        spans=[]
        for j,c in enumerate(current):
            s=c['status']
            if s.startswith(('等待亮票','正在準備','持續追蹤','辨識中斷')): continue
            start=c['sourceSeconds']
            end=current[j+1]['sourceSeconds'] if j+1<len(current) else t
            spans.append((start,max(start,end),s,provisional(s)))
        # Never turn an outline on a passing object into an additional counted event.
        if outcome is None and not any(n or s.startswith('初判無效') for a,b,s,n in spans): return
        if not spans:
            spans=[(t,t,'沒有可定位的畫面提示',None)]
        first=spans[0][0]
        last=spans[-1][1]
        label=outcome if isinstance(outcome,int) else None
        invalid=outcome=='初判無效'
        numbers=list(dict.fromkeys(n for a,b,s,n in spans if n))
        relevant=[span for span in spans if
                  (label and span[3]==label) or (invalid and span[2].startswith('初判無效')) or
                  (not label and not invalid and not span[3])]
        a,b,text,_=max(relevant or spans,key=lambda z:z[1]-z[0])
        first_number=next((a for a,b,s,n in spans if n),None)
        first_match=next((a for a,b,s,n in spans if n==label and label),None)
        note=review.partition(' · ')[2] if review.startswith('上一張') else ''
        if invalid and not note: note=text if '無效' in text else '請核對原片'
        hints=[]
        for left,right,status,num in spans:
            if not num and not status.startswith('初判無效'): continue
            tag=str(num)+' 號' if num else status
            if hints and hints[-1][2]==tag and left-hints[-1][1]<.3:
                hints[-1][1]=right
            else:
                hints.append([left,right,tag])
        if not label and not note:
            note='結尾或追蹤中斷前僅有暫判，未見計票變化。' if outcome is None else '號次待確認'
        if last-first>8: note+=' 這段超過 8 秒，可能包含多次亮票或背景。'
        events.append(dict(start=first,end=last,second=round((a+b)/2,3),candidate=label,
             settled=round(t,3) if outcome is not None else None,invalid=invalid,provisional=numbers,
             delay=round(1000*(first_number-first)) if first_number is not None else None,
             matchDelay=round(1000*(first_match-first)) if first_match is not None else None,
             note=note,reviewText=review,shotStatus=text,hints=hints))
    for c in log['changes']:
        t=c['sourceSeconds']
        counts=counters(c['totals'])
        diff=counts-prev
        if prev-counts or sum(diff.values())>1: raise ValueError('Unexpected HUD counter change')
        if diff:
            close(t,next(iter(diff)),c.get('review',''))
            current=[]
        elif current and current[-1]['status'].startswith('等待亮票') and t-current[-1]['sourceSeconds']>1:
            close(current[-1]['sourceSeconds'])
            current=[]
        # A single DOM commit may show both the previous total and a fresh outline.
        if not c['status'].startswith(('正在準備','等待亮票','持續追蹤')) or current:
            if not current or c['status']!=current[-1]['status']: current.append(c)
        prev=counts
    total=counters(final_totals(log))
    diff=total-prev
    if prev-total or sum(diff.values())>1: raise ValueError('Unexpected final HUD counter change')
    if diff:
        t=log['samples'][-1]['seconds']
        if current and current[-1]['status'].startswith('等待亮票') and t-current[-1]['sourceSeconds']>1:
            close(current[-1]['sourceSeconds'])
            current=[]
        outcome=next(iter(diff))
        close(t,outcome)
        label=f'{outcome} 號' if isinstance(outcome,int) else outcome
        events[-1]['endTally']=True
        events[-1]['note']=f'片尾結算。網頁最後取樣時，{label}由 {prev[outcome]} 增至 {total[outcome]}。'+events[-1]['note']
    else:
        close(log['duration'])
    if sum(e['settled'] is not None for e in events)!=sum(total.values()): raise ValueError('Incomplete tally')
    return events

def recording_clock(log,path):
    info=json.loads(subprocess.check_output(['ffprobe','-v','error','-of','json','-show_entries',
        'format=duration:format_tags=creation_time',path]))['format']
    duration=float(info['duration'])
    origin=datetime.fromisoformat(info['tags']['creation_time'].replace('Z','+00:00')).timestamp()
    # The Playwright recorder adds a final frozen second. Its start uses the
    # container creation timestamp, not the time of the first model response.
    first=log['first']/1000-origin
    end=log['samples'][-1]['elapsed']
    if abs(duration-end-first-1)>1: raise ValueError(f'Unexpected recording duration {duration} vs {end+first+1}')
    # FFmpeg can shift PTS by the first frame's time. Estimate the shift using
    # the recorded end. Do not let a slow teardown shift the complete movie.
    offset=min(first,max(first-.25,duration-end-1))
    pairs=sorted([(c['sourceSeconds'],c['elapsed']) for c in log['changes']]+
                 [(s['seconds'],s['elapsed']) for s in log['samples']])
    def seek(t):
        i=bisect_left(pairs,(t,-1))
        t0,wall=pairs[max(0,i-1)]
        t1,wall1=pairs[min(i,len(pairs)-1)]
        pos=wall+(wall1-wall)*(t-t0)/(t1-t0) if t1>t0 else wall+t-t0
        return round(max(0,min(duration-.05,offset+pos)),3)
    return seek,duration

def add_media_times(events,log,path):
    seek,duration=recording_clock(log,path)
    for e in events:
        start,end,shot=e['start'],e['end'],e['second']
        for h in e.get('hints',[]):
            h.extend([seek(h[0]),seek(h[1])])
        e['frame']=max(0,round(25*seek(shot)))
        e['shot']='f'+str(e['frame'])
        e['fullStart']=seek(start)
        e['fullEnd']=seek(end)
        e['from']=seek(max(0,start-.8 if end-start<8 else shot-2))
        e['to']=min(duration,round(seek((e.get('settled') or end) if end-start<8 else shot+2)+.65,3))
        if e['to']-e['from']<1: e['from']=max(0,round(e['to']-1,3))
    return duration

def source_range(event, duration):
    """Use the camera clock. A screen recording includes setup and playback drift."""
    start, end, shot = event['start'], event['end'], event['second']
    if end - start < 8:
        left, right = start - .8, (event.get('settled') or end) + .65
    else:
        left, right = shot - 2, shot + 2.65
    right = min(duration, right)
    return [round(max(0, min(left, right - 1)), 3), round(right, 3)]

def select_frames(frames):
    # A balanced expression avoids evaluating one comparison per event on every frame.
    if len(frames)==1:return f'eq(n,{frames[0]})'
    i=len(frames)//2
    return f'if(lt(n,{frames[i]}),{select_frames(frames[:i])},{select_frames(frames[i:])})'

def export_media(src,folder,events,*,preview=True):
    folder.mkdir(parents=True,exist_ok=True)
    target=folder/'preview.mp4'
    # A previous report may contain the same frame numbers from another build.
    # Always extract full-size screenshots from this run's browser recording.
    frames=sorted({e['frame'] for e in events})
    if not preview and not frames: return
    # Without the second encoder, spend the available threads on decoding
    # the recording for the full-size stills.
    cmd=['nice','-n','15' if preview else '5','ffmpeg','-v','error','-nostdin','-y',
         '-threads','2' if preview else '4','-filter_threads','1','-i',str(src)]
    if preview:
        # Keep the recording clock (including all 25 frames per second) for
        # archived, cropped or incompatible inputs. Limit only the video output.
        scale="scale=w='min(768,iw)':h='min(768,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
        cmd+=['-map','0:v:0','-an','-vf',scale,'-c:v','libx264','-threads','2','-preset','veryfast','-crf','28',
              '-maxrate','300k','-bufsize','600k','-g','40',
              '-pix_fmt','yuv420p','-movflags','+faststart',str(folder/'preview.part.mp4')]
    if frames:
        filt=folder/'select.txt'
        filt.write_text("select='"+select_frames(frames)+"'")
        cmd+=['-map','0:v:0','-filter_script:v',str(filt),'-fps_mode','vfr','-threads','1','-q:v','2',
              '-start_number','1',str(folder/'temp-%d.jpg')]
    subprocess.run(cmd,check=True)
    if frames:
        filt.unlink()
        for i,n in enumerate(frames,1):
            (folder/f'temp-{i}.jpg').replace(folder/f'f{n}.jpg')
    if preview: (folder/'preview.part.mp4').replace(target)
