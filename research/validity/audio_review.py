"""Offline listening aid for pending rows in ballot-ink-report.csv.

Run from the project root with FFmpeg and openai-whisper==20250625.
The default small model is downloaded on first use if not cached.

python research/validity/audio_review.py ballot-ink-report.csv /tmp/voice-run --controls

Use a new directory for each run. It receives mono WAV excerpts and
listening.jsonl with source times in seconds. The two windows share one
keyword flag per event. Recheck the recording before interpreting the flag.
No transcript changes the count. A
speaker at another table or the reply can occur within the same window.
"""

import argparse
import csv
import json
import subprocess
import wave
from pathlib import Path

import numpy as np
import torch
import whisper

RATE = 16000
PROMPT = "開票所唱票。三號一票，五號一票，無效票一票，七號一票，廢票一票，十號一票。"


def extract(row, root, dest):
    source = (root / row["影片"]).resolve()
    if not source.is_relative_to(root.resolve()) or not source.is_file():
        raise ValueError(row["影片"])
    start, end = float(row["原片起秒"]), float(row["原片迄秒"])
    if not 0 <= start < end <= start + 120:
        raise ValueError("Check ballot timestamps")
    left = max(0, start - 2.5)
    pcm = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-ss",
            str(left),
            "-i",
            str(source),
            "-t",
            str(end + 4 - left),
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            str(RATE),
            "-f",
            "s16le",
            "pipe:1",
        ]
    )
    if not pcm:
        raise ValueError(f"No audio at {left} in {source.name}")
    name = f"{source.stem}-{int(row['片段起始秒'])}-{int(row['段次']):03}.wav"
    with wave.open(str(dest / name), "wb") as f:
        f.setparams((1, 2, RATE, 0, "NONE", ""))
        f.writeframes(pcm)
    signal = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    # The call can come mid-lift or while the ballot is being lowered.
    windows = [(start - 0.2, end + 1.6), (end - 1.3, end + 2.2)]
    excerpts = []
    for a, b in windows:
        a = max(a, left)
        b = min(b, left + len(signal) / RATE)
        if b <= a:
            continue
        audio = signal[round((a - left) * RATE) : round((b - left) * RATE)]
        mel = whisper.log_mel_spectrogram(whisper.pad_or_trim(audio))
        excerpts.append((round(a, 3), round(b, 3), mel))
    return {
        "video": source.name,
        "event": row["段次"],
        "clip": name,
        "offset": round(left, 3),
        "start": start,
        "end": end,
        "windows": [],
    }, excerpts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--videos", type=Path, default=Path("videos"))
    parser.add_argument("--model", default="small")
    parser.add_argument(
        "--controls", action="store_true", help="Include immediate neighbours"
    )
    args = parser.parse_args()
    with args.report.open(encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    pending = {i for i, r in enumerate(rows) if r["原程式結算"] == "待確認"}
    selected = set(pending)
    if args.controls:
        for i in pending:
            for j in (i - 1, i + 1):
                if 0 <= j < len(rows) and all(
                    rows[j][k] == rows[i][k] for k in ("影片", "片段起始秒")
                ):
                    selected.add(j)
    args.out.mkdir(parents=True, exist_ok=False)
    torch.set_num_threads(5)
    model = whisper.load_model(args.model, device="cpu")
    options = whisper.DecodingOptions(
        language="zh", prompt=PROMPT, fp16=False, without_timestamps=True, sample_len=40
    )
    indices = sorted(selected)
    with (args.out / "listening.jsonl").open("x", encoding="utf-8") as dest:
        for offset in range(0, len(indices), 4):
            group = []
            batch = []
            for i in indices[offset : offset + 4]:
                event, excerpts = extract(rows[i], args.videos, args.out)
                event["control"] = i not in pending
                group.append(event)
                batch.extend((event, *x) for x in excerpts)
            if batch:
                outputs = model.decode(torch.stack([x[3] for x in batch]), options)
                for (event, a, b, _), out in zip(batch, outputs, strict=True):
                    event["windows"].append({"start": a, "end": b, "text": out.text})
            for event in group:
                texts = [r["text"].replace(" ", "") for r in event["windows"]]
                event["keyword"] = any(
                    k in s for k in ("無效票", "无效票", "廢票", "废票") for s in texts
                )
                print(json.dumps(event, ensure_ascii=False), file=dest, flush=True)


if __name__ == "__main__":
    main()
