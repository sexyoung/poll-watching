"""Compare preview rules on identical worker traces with independently stored labels."""
import csv
import json
from pathlib import Path
import sys
from score import refs, score, totals

folder = Path(sys.argv[1])
names = sys.argv[2:] or ['quick', 'late', 'phone']
out = [[], []]
with (folder / 'ballot-early-results.csv').open('w', encoding='utf-8-sig', newline='') as f:
    writer = csv.writer(f)
    writer.writerow(['原檔', '標註編號', '開始秒', '結束秒', '目視號次', '最終號次', '核對',
                     '舊版穩定預覽毫秒', '新版穩定預覽毫秒', '提早毫秒', '舊版亮票內穩定', '新版亮票內穩定',
                     '舊版曾出錯號', '新版曾出錯號'])
    for key in names:
        run = json.loads((folder / (key + '-new.json')).read_text())
        windows = [w for w in refs(key == 'phone')
                   if run['start'] <= w['start'] and w['end'] <= run['start'] + run['duration']]
        before = dict(run, rows=[dict(r, preview=r['original']) for r in run['rows']])
        old, new = score(windows, before), score(windows, run)
        out[0].extend(old)
        out[1].extend(new)
        for a, b in zip(old, new, strict=True):
            assert (a['key'], a['status'], a['predicted']) == (b['key'], b['status'], b['predicted'])
            x, y = a['preview'], b['preview']
            gain = round(x-y, 1) if None not in (x, y) else None
            writer.writerow(['IMG_1684.MOV' if key == 'phone' else 'fucose0725.mp4', a['key'], a['start'], a['end'],
                             a['number'], a['predicted'], a['status'], x, y, gain,
                             *['是' if r[k] else '否' for k in ['timely', 'wrongPreview'] for r in [a, b]]])
for label, rows in zip(['舊版', '新版'], out):
    print(label, totals(rows), '穩定預覽筆數', sum(r['preview'] is not None for r in rows))
    print('半秒內', totals([r for r in rows if r['duration'] <= .5]))
