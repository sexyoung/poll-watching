"""Build silent camera inputs. No predictions, labels or frame sampling."""
import json, shutil, subprocess, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCES = json.loads((HERE/'videos.json').read_text())
VIDEOS = {key: value.copy() for key,value in SOURCES.items()}
# Fixed rectangles in source pixels (x, y, width, height). Leave the piles on
# both tables below the bottom edges, even when the camera pans upwards.
_both = VIDEOS['n04']
_both.update(station='全畫面對照',comparison=True)
VIDEOS['n04l'] = dict(file=_both['file'], duration=_both['duration'],
                      count=18, zone=1, crop=[144,166,640,480], station='左側長白票')
VIDEOS['n04r'] = dict(file=_both['file'], duration=_both['duration'],
                      count=6, zone=1, crop=[1104,180,544,408], station='右側黃票')
# The right-hand yellow station is a separate pass, never a second reader on the same page.
VIDEOS['n07'].update(crop=[0,0,960,1080],station='左側白票',portraitUntil=504.31)
VIDEOS['n07y'] = dict(file=VIDEOS['n07']['file'], duration=VIDEOS['n07']['duration'],
                      count=6, zone=.55, crop=[960,0,960,720], rotate=True, station='右側黃票')
# The original full-frame run mixed two counts. Only publish the two
# stations, keeping the video timeline and the left edge of the white paper.
_shuang = VIDEOS.pop('n25')
VIDEOS['n25l'] = dict(file=_shuang['file'], duration=_shuang['duration'],
                      count=18, zone=1, crop=[0,158,512,480], station='左側長白票', stationOnly=True)
VIDEOS['n25r'] = dict(file=_shuang['file'], duration=_shuang['duration'],
                      count=6, zone=1, crop=[960,198,640,480], station='右側黃票', stationOnly=True)

# Keep historical mixed-camera entries readable without scheduling or
# waiting for them on a fresh one-station run.
STATIONS = [k for k, v in VIDEOS.items() if not v.get('comparison')]

def settings(key):
    v=VIDEOS[key]
    # Use only regions available through the actual UI. Treat the default as full frame.
    zone=v.get('raisedZone',v['zone'])
    return str(zone) if zone in (.44,.5,.55) else '1'

def probe(path):
    return json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_entries',
      'stream=width,height,codec_name,duration,avg_frame_rate,nb_frames:stream_side_data=rotation','-of','json',path]))['streams'][0]

def trim_broken_tail(path, info, result, log):
    # A truncated H.264 source can leave a partial NAL unit in the final
    # packet even though stream copy succeeded. Only trim a temporary copy
    # when the shorter file has no remaining packet errors.
    if (float(info['duration']) - float(result['duration']) <= .75 or
            'Invalid NAL unit size' not in log.read_text() or
            int(result.get('nb_frames', 0)) < 2):
        return False
    frames = int(result['nb_frames']) - 1
    shorter = path.with_suffix('.trim.mp4')
    try:
        with log.open('a') as errors:
            subprocess.run(['ffmpeg','-nostdin','-y','-v','error','-i',str(path),
                '-map','0:v:0','-c:v','copy','-frames:v',str(frames),str(shorter)],
                check=True,stderr=errors)
        check = subprocess.run(['ffprobe','-v','error','-count_packets','-select_streams','v:0',
            '-show_entries','stream=nb_read_packets','-of','csv=p=0',str(shorter)],
            capture_output=True,text=True,check=True)
        if check.stderr or check.stdout.strip() != str(frames):
            raise ValueError('Unable to isolate a single broken final packet in '+str(path))
        shorter.replace(path)
        return True
    finally:
        shorter.unlink(missing_ok=True)

def prepare(key,work):
    v=VIDEOS[key]
    folder=work/'input'
    folder.mkdir(parents=True,exist_ok=True)
    target=folder/(key+'.mp4')
    if target.exists(): return target
    src=v['file']
    if '.zip/' in src:
        z,name=src.split('.zip/')
        src=folder/(key+'.mov')
        with zipfile.ZipFile(z+'.zip') as archive:
            if not src.exists() or src.stat().st_size!=archive.getinfo(name).file_size:
                with archive.open(name) as i, src.open('wb') as o: shutil.copyfileobj(i,o)
    info=probe(src)
    filters=[]
    rotation=any(item.get('rotation') for item in info.get('side_data_list',[]))
    if v.get('rotate'): filters.append('transpose=2')
    if v.get('crop'):
        x,y,w,h=v['crop']
        filters.append(f'crop={w}:{h}:{x}:{y}:exact=1')
        if w%2 or h%2: filters.append('pad=ceil(iw/2)*2:ceil(ih/2)*2')
    elif max(info['width'],info['height'])>1920:
        filters.append("scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2")
    # The left station is filmed upright until the phone turns. Keep the
    # same output size and retain every source frame across the transition.
    if 'portraitUntil' in v:
        turn=v['portraitUntil']
        later=','.join(filters).replace(':exact=1','')
        filters=[f'split=2[first][rest];[first]trim=end={turn},crop=1080:1216:0:0,scale=960:1080,setsar=1[p];'
                 f'[rest]trim=start={turn},setpts=PTS-STARTPTS,{later},setsar=1[l];[p][l]concat=n=2:v=1:a=0']
    copy=info['codec_name']=='h264' and not filters and not rotation
    tmp=target.with_suffix('.part.mp4')
    args=['nice','-n','10','ffmpeg','-nostdin','-y','-v','error','-threads','3','-filter_threads','1','-i',str(src),
          '-map','0:v:0','-an','-sn','-dn']
    if filters: args+=['-vf',','.join(filters)]
    if copy: args+=['-c:v','copy']
    else: args+=['-c:v','libx264','-threads','3','-crf','12','-preset','veryfast','-pix_fmt','yuv420p','-fps_mode','passthrough']
    with (folder/(key+'.log')).open('w') as log:
        subprocess.run(args+[str(tmp)],check=True,stderr=log)
    result=probe(tmp)
    if not float(result['duration']): raise RuntimeError('No playable media '+key)
    if 'portraitUntil' in v and (result.get('nb_frames')!=info.get('nb_frames')
            or abs(float(result['duration'])-float(info['duration']))>.15):
        raise RuntimeError('Frame count or timeline changed at the camera turn '+key)
    metadata={'original':info,'input':result,'filters':filters,'remux':copy}
    if copy and trim_broken_tail(tmp,info,result,folder/(key+'.log')):
        metadata.update(input=probe(tmp),omitted_corrupt_last_packet=True)
    (folder/(key+'.json')).write_text(json.dumps(metadata,indent=2))
    tmp.replace(target)
    return target

if __name__=='__main__':
    import sys, time
    for key in sys.argv[2:]:
        print(time.ctime(),'prepare',key,flush=True)
        print(prepare(key,Path(sys.argv[1])),flush=True)
