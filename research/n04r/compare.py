"""比較 probe.mjs 原版與 --split 的事件，對照 ballot-report.html 內的人工參考。

python3 research/n04r/compare.py <輸出目錄> id...
每個 id 需要 <目錄>/<id>.base.jsonl 與 <id>.split.jsonl（probe.mjs --events 的輸出）。
參考只在比較時讀取，不影響推論。事件與參考時段有交集即視為對應；
一個參考對到多個事件時取有號次的那個。
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def report_refs():
    text = (ROOT / 'ballot-report.html').read_text(encoding='utf-8')
    refs = {}
    for m in re.finditer(r'"id":"([a-z0-9]+)"', text):
        key = m.group(1)
        if key in refs:
            continue
        start = text.rfind('{"file":', 0, m.start())
        # 解析該影片物件：從 {"file": 開始用 raw_decode 讀一個 JSON 物件。
        try:
            obj, _ = json.JSONDecoder().raw_decode(text, start)
        except json.JSONDecodeError:
            continue
        if obj.get('id') != key:
            continue
        refs[key] = [e['ref'] for e in obj.get('events', []) if e.get('ref')]
    return refs


def load(path):
    events = []
    for line in path.read_text(encoding='utf-8').splitlines():
        if line.startswith('{"t"'):
            events.append(json.loads(line))
    err = path.with_suffix('.err')
    if err.exists():
        tail = [l for l in err.read_text(encoding='utf-8').splitlines() if l.startswith('{"frames"')]
        if tail and json.loads(tail[-1]).get('last'):
            events.append(json.loads(tail[-1])['last'])
    return events


def score(events, refs):
    out = {'判對': 0, '判錯': 0, '未判': 0, '漏偵': 0, '無號參考有報號': 0, '參考外事件': 0}
    used = set()
    detail = []
    for r in refs:
        hits = [i for i, e in enumerate(events) if e['start'] <= r['b'] and e['end'] >= r['a']]
        used.update(hits)
        numbered = [events[i]['candidate'] for i in hits if events[i]['candidate'] is not None]
        got = numbered[0] if numbered else (None if hits else '漏')
        label = r.get('label')
        if label in ('', None):
            if isinstance(got, int):
                out['無號參考有報號'] += 1
        elif got == '漏':
            out['漏偵'] += 1
        elif got is None:
            out['未判'] += 1
        elif got == label:
            out['判對'] += 1
        else:
            out['判錯'] += 1
        detail.append((r['a'], label, got))
    out['參考外事件'] = sum(1 for i in range(len(events)) if i not in used)
    return out, detail


def main():
    folder = Path(sys.argv[1])
    refs = report_refs()
    for key in sys.argv[2:]:
        rows = {}
        for mode in ('base', 'split'):
            path = folder / f'{key}.{mode}.jsonl'
            if path.exists():
                rows[mode] = score(load(path), refs.get(key, []))
        if not rows:
            continue
        print(f'== {key}（參考 {len(refs.get(key, []))} 筆）')
        for mode, (stats, _) in rows.items():
            print(f'  {mode:5}', '  '.join(f'{k} {v}' for k, v in stats.items()))
        if len(rows) == 2:
            for (a, la, ga), (_, _, gb) in zip(rows['base'][1], rows['split'][1]):
                if ga != gb:
                    print(f'    {a:8.2f}s 參考={la!s:>2} 原版={ga!s:>2} 改良={gb!s:>2}')


if __name__ == '__main__':
    main()
