"""Build a portable interactive review. Videos here are for playback only."""
import base64
import csv
import json
from pathlib import Path
import subprocess
import sys

from score import evaluate, refs, pair

HERE = Path(__file__).resolve().parent
NAMES = {'base':'現行模型', 'quality':'品質加權', 'print':'印刷背景消除', 'fusion':'多幀融合', 'all':'三種合用'}


def attach(folder, file, video):
    raw = json.loads((folder/(file+'.json')).read_text())
    start = video['start']
    windows = [r for r in refs(file=='phone') if r['start'] >= start and r['end'] <= start+video['duration']]
    matched, _ = pair(windows,raw['events'])
    indexed = {r['key']:e for r,e in zip(windows,matched,strict=True)}
    for r in video['rows']:
        e = indexed[r['key']]
        lo = max(0, min(r['start'],e.get('start',r['start']))-start-.35)
        hi = min(raw['duration'],max(r['end'],e.get('closed') or r['end'])-start+.4)
        lo = int(lo*30)/30
        path = folder/f"{file}-{r['key']}.mp4"
        if not path.exists():
            subprocess.run(['ffmpeg','-nostdin','-v','error','-threads','2','-ss',str(lo),'-i',str(folder/(file+'.mp4')),
                '-t',str(hi-lo),'-an','-vf','scale=-2:900' if file=='phone' else 'null','-pix_fmt','yuv420p',
                '-c:v','libx264','-threads','3','-crf','21','-preset','veryfast','-movflags','+faststart',str(path)],check=True)
        r['clip']=base64.b64encode(path.read_bytes()).decode()
        r['offset']=lo+start
        r['closed']=e.get('closed')
        r['detected']=e.get('start')
        r['points']=[[round(f['time']+f['elapsed']/1000-r['offset'],4),f['preview'],round(f['elapsed'],1)]
                     for f in raw['rows'] if lo<=f['time']-start<=hi and f.get('lift')==e.get('start')]
        r['file']=file


def export(folder, dest):
    data=evaluate(folder)
    for key,v in data['video'].items():
        attach(folder,key,v)
    with dest.with_suffix('.csv').open('w',encoding='utf-8-sig') as out:
        w=csv.writer(out)
        w.writerow(['來源','影片','編號','目視起秒','目視迄秒','時長秒','目視號碼','判號','結算核對',
                    '首次穩定正確預覽距偵測起點 ms','時段內穩定判對','曾暫顯錯號','最後偵測至結算 ms'])
        for k,v in data['video'].items():
            for r in v['rows']:
                w.writerow(['30 fps 原速','IMG_1684.MOV' if k=='phone' else 'fucose0725.mp4',r['key'],
                    r['start'],r['end'],r['duration'],r['number'],r['predicted'],r['status'],r['preview'],
                    '是' if r['timely'] else '否','是' if r['wrongPreview'] else '否',r['close']])
        for k,v in data['study'].items():
            for r in v['rows']:
                w.writerow(['10 fps 回放 · '+NAMES[k],'fucose0725.mp4',r['key'],r['start'],r['end'],
                            r['duration'],r['number'],r['predicted'],r['status'],'','','',''])
    js=json.dumps(data,ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')
    fonts = []
    for i, name in enumerate(['tc', 'tc-117', 'tc-122', 'tc-123']):
        font = (HERE.parents[2]/'ballot-media'/(name+'.woff2')).read_bytes()
        url = 'data:font/woff2;base64,'+base64.b64encode(font).decode()
        fonts.append('@font-face{font-family:TC'+str(i)+';src:url('+url+') format("woff2");font-display:swap}')
    template = (HERE/'template.html').read_text().replace('/* LOCAL_FONTS */', ''.join(fonts))
    dest.write_text(template.replace('EMBEDDED_DATA',js))


if __name__ == '__main__':
    export(Path(sys.argv[1]), Path(sys.argv[2]))
