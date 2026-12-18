"""Render silent, annotated excerpts from worker traces. Run from project root."""
import argparse
from bisect import bisect_right
from functools import lru_cache
import json
from pathlib import Path
import subprocess as sp

from PIL import Image, ImageDraw, ImageFont

W, H, HEADER = 1280, 960, 64
NAVY, MINT, AMBER, WHITE = '#0C1A2A', '#52FFCB', '#FFD16B', '#F2F7FF'
# Crop for playback only. Detection uses the entire configured station.
SHOTS = {
    'quick': ('fucose0725.mp4', '遠距亮票', (166, 70, 700, 490), [(1418.0, 1423.1)]),
    'late': ('fucose0725.mp4', '遠距亮票', (138, 24, 700, 490), [(1821.5, 1823.8), (1847.3, 1849.6)]),
    'phone': ('IMG_1684.MOV', '正面亮票', (0, 812, 1020, 714), [(72.5, 80.2)]),
    'near': ('IMG_0011.MOV', '近距亮票', (64, 0, 1000, 700), [(2.65, 5.65), (8.15, 11.55)]),
    'white': ('IMG_0008.MOV', '右側長票', (44, 18, 880, 616), [(315.6, 324.35)]),
    'review': ('IMG_0008.MOV', '右側長票   #46', (44, 18, 880, 616), [(324.65, 330.05)]),
}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('folder', type=Path)
parser.add_argument('out', type=Path)
parser.add_argument('font', type=Path, help='Traditional Chinese OpenType font')
parser.add_argument('shots', nargs='*')
args = parser.parse_args()
args.out.mkdir(exist_ok=True, parents=True)


@lru_cache(None)
def font(size, latin=False):
    return ImageFont.truetype('DejaVuSans-Bold.ttf' if latin else str(args.font), size)


def text(draw, x, y, s, color, size, latin=False, anchor='mm', stroke=0):
    draw.text((x, y), s, font=font(size, latin), fill=color, anchor=anchor, stroke_width=stroke)


def clock(t):
    ticks = round(t * 100)
    return f'{ticks//6000:02d}:{ticks//100%60:02d}.{ticks%100:02d}'


def paint(img, kind, t, row, number, mode, review=None):
    label, topic, (left, top, w, h), _ = SHOTS[kind]
    scene = Image.new('RGB', (W, H), NAVY)
    scene.paste(img, (0, HEADER))
    d = ImageDraw.Draw(scene)
    d.rounded_rectangle((25, 17, 31, 47), 3, fill=AMBER if review else MINT)
    text(d, 49, 30, topic, WHITE, 26, anchor='lm', stroke=1)
    if kind != 'review':
        text(d, 242, 31, 'AI 暫判', MINT, 22)
    text(d, 331, 32, label, '#BCD1E6', 23, True, 'lm')
    text(d, 906, 32, clock(t), WHITE, 24, True)
    d.rounded_rectangle((1044, 11, 1256, 53), 10, fill='#21384D')
    text(d, 1150, 31, mode, AMBER if review else MINT, 22, stroke=1)
    if not row or not row['visible']:
        return scene
    data = row['reading']
    b = data.get('raisedBox') or data['bounds']
    # Allow for the edge of the paper outside the printed grid.
    pad_x = b['w'] * (.075 if 'longPaper' in data else .044) + 3
    pad_y = b['h'] * .065 + 3
    x0 = round((b['x'] - left - pad_x) * W / w)
    x1 = round((b['x'] - left + b['w'] + pad_x) * W / w)
    y0 = HEADER + round((b['y'] - top - pad_y) * W / w)
    y1 = HEADER + round((b['y'] - top + b['h'] + pad_y) * W / w)
    if y1 > H - 64 or y0 < HEADER - 6 or x1 <= 0 or x0 >= W:
        return scene
    x0, x1, y0 = max(5, x0), min(W-6, x1), max(HEADER + 5, y0)
    cx = (x0 + x1) // 2
    color = AMBER if review else MINT if number else WHITE
    d.rounded_rectangle((x0-3, y0-3, x1+3, y1+3), 14, outline=NAVY, width=10)
    d.rounded_rectangle((x0, y0, x1, y1), 11, outline=color, width=5)
    if review:
        cx = max(358, min(W - 358, cx))
        y = y1 + 10
        d.rounded_rectangle((cx-339, y, cx+339, y+130), 16, fill=NAVY, outline=color, width=3)
        text(d, cx, y+35, '人工註記  ·  無效票', AMBER, 32, stroke=1)
        text(d, cx, y+88, '模型待覆核  ·  圈選列未見清楚印記', WHITE, 28)
    elif number:
        y = y1 + 6
        cx = max(75, min(W-75, cx))
        d.rounded_rectangle((cx-64, y, cx+64, y+65), 13, fill=MINT, outline=NAVY, width=3)
        text(d, cx, y+31, str(number), NAVY, 48, True)
    else:
        y = y1 + 7
        cx = max(78, min(W-78, cx))
        d.rounded_rectangle((cx-69, y, cx+69, y+49), 12, fill=NAVY, outline=WHITE, width=2)
        text(d, cx, y+23, '辨識中', WHITE, 24, stroke=1)
    return scene


def frames(kind, start, stop, run):
    label, _, (x, y, w, h), _ = SHOTS[kind]
    grid = kind in ('near', 'white', 'review')
    rate = 20 if grid else 30
    pos = round((start - run['start']) * rate)
    fps = f'fps={rate},' if grid else ''
    if grid:
        src = Path('videos') / label
        # Decode from the same seek point and use the same fps filter as examples.mjs.
        offset = run['start']
        fps += f'trim=start_frame={pos},setpts=PTS-STARTPTS,'
        if kind in ('white', 'review'):
            x += 600
    else:
        src = args.folder / (kind + '.mp4')
        offset = pos / rate
    length = round((stop - start) * rate)
    vf = f'{fps}crop={w}:{h}:{x}:{y},scale={W}:{H-HEADER}:flags=lanczos'
    cmd = ['ffmpeg', '-loglevel', 'error', '-threads', '3', '-filter_threads', '2', '-ss', str(offset), '-i', str(src),
           '-an', '-vf', vf, '-frames:v', str(length), '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-threads', '1', '-']
    with sp.Popen(cmd, stdout=sp.PIPE) as proc:
        for i in range(length):
            buf = proc.stdout.read(W * (H-HEADER) * 3)
            yield start + i/rate, Image.frombytes('RGB', (W, H-HEADER), buf)
    if proc.returncode:
        raise RuntimeError(cmd)


def render(kind):
    src = 'white' if kind == 'review' else kind
    path = args.folder / (src + ('.json' if src in ('near', 'white') else '-new.json'))
    run = json.loads(path.read_text())
    rows = run['rows']
    times = [r['time'] for r in rows]
    ready = [t + r['elapsed']/1000 for t, r in zip(times, rows)]
    assert ready == sorted(ready)
    dst = args.out / f'ballot-{kind}.mp4'
    cmd = ['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}',
           '-r', '30', '-i', '-', '-an', '-c:v', 'libx264', '-crf', '17', '-threads', '4', '-preset', 'veryfast',
           '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(dst)]
    with sp.Popen(cmd, stdin=sp.PIPE) as proc:
        for start, stop in SHOTS[kind][-1]:
            replay = []
            summary = []
            for i, (t, img) in enumerate(frames(kind, start, stop, run)):
                # Geometry belongs to this source frame. Only display a preview once
                # its measured processing time has elapsed, and only on this lift.
                k = bisect_right(times, t + .00001) - 1
                j = bisect_right(ready, t + .00001) - 1
                row = rows[k] if k >= 0 and t-times[k] < .06 else None
                n = None
                if row and row['visible'] and j >= 0 and rows[j].get('lift') == row.get('lift') and t-times[j] < .10:
                    n = rows[j]['preview']
                if n and (not summary or summary[-1][1] != n):
                    summary.append((round(t, 3), n))
                mode = '原速   1×'
                output = paint(img, kind, t, row, n, mode).tobytes()
                repeats = 1 if kind in ('quick', 'late', 'phone') else 2 - i % 2
                for _ in range(repeats):
                    proc.stdin.write(output)
                if kind in ('quick', 'late'):
                    replay.append((t, img, row, n))
                if kind == 'review' and abs(t - 326.95) < .001:
                    still = (t, img, row)
            print(kind, start, summary, flush=True)
            for t, img, row, n in replay:
                output = paint(img, kind, t, row, n, '慢放   1/3×').tobytes()
                for _ in range(3):
                    proc.stdin.write(output)
            if kind == 'review':
                t, img, row = still
                event = next(e for e in run['events'] if e['start'] == row['lift'])
                assert event['closed'] <= stop and event['candidate'] is None and event['review']['reason'] == 'unmarked'
                output = paint(img, kind, t, row, None, '定格覆核', event['review']).tobytes()
                for _ in range(90):
                    proc.stdin.write(output)
    if proc.returncode:
        raise RuntimeError(cmd)


for name in args.shots or SHOTS:
    render(name)

if not args.shots:
    sequence = ['phone', 'quick', 'late', 'near', 'white', 'review']
    playlist = ''.join(f"file 'file:ballot-{name}.mp4'\n" for name in sequence)
    sp.run(['ffmpeg', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-f', 'concat',
            '-safe', '0', '-i', 'pipe:0', '-c', 'copy', '-movflags', '+faststart', 'ballot-early-demo.mp4'],
           cwd=args.out, input=playlist.encode(), check=True)
