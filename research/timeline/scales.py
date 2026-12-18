"""Append a side-by-side evaluation without rewriting the original live predictions."""

from collections import Counter
import csv
import hashlib
from pathlib import Path

header = [
    "影片",
    "編號",
    "起秒",
    "迄秒",
    "比較方式",
    "目視號碼",
    "基準判號",
    "基準核對",
    "新模型單獨判號",
    "單獨核對",
    "補讀後判號",
    "補讀後核對",
    "最終模型補讀回放",
    "保留段",
    "可用影格",
    "模型",
    "截圖",
    "片段",
]


def mark(candidate, label, missing):
    if missing:
        return missing
    if label is None:
        return "未核對"
    if not candidate:
        return "未判號"
    return "判對" if candidate == label else "判錯"


def evaluate(movies, media):
    path = Path(__file__).parent.parent / "distant/scale-validation.csv"
    if not path.exists():
        return []
    model = hashlib.sha256(Path("src/multiscale-model.json").read_bytes()).hexdigest()[:12]
    with path.open() as f:
        records = {(r["film"], r["event"]): r for r in csv.DictReader(f)}
    rows = []
    for m in movies:
        key = m["id"]
        if not m.get("events") or (key, "1") not in records:
            continue
        if (key == "n05" and "audit" not in m) or (key == "n14" and "comparisonStats" not in m):
            continue
        trained = bool(records[key, "1"]["fold"])
        method = "同片五段驗證" if trained else "跨片驗證"
        counts = {k: Counter() for k in ("base", "alone", "test", "replay")}
        shown = set()
        for e in m["events"]:
            missing = e.get("missing")
            label = e.get("ref", {}).get("label")
            b = e.get("held", e["candidate"])
            baseline = int(b) if b else None
            r = {}
            if not missing:
                r = records[key, e["shot"]]
                if (model, e["start"], e["end"]) != (r["model"], float(r["start"]), float(r["end"])):
                    raise ValueError("Revalidate multi-scale results for " + key + " #" + e["shot"])
                if (int(r["base"]) if r["base"] else None) != baseline:
                    raise ValueError("Baseline changed for " + key + " #" + e["shot"])
                shown.add(e["shot"])
            value = r.get("held" if trained else "replay")
            test = int(value) if value else None
            replay = int(r["replay"]) if r.get("replay") else None
            alone = int(r["alone"]) if r.get("alone") else None
            status = {}
            for name, number in [("base", baseline), ("alone", alone), ("test", test), ("replay", replay)]:
                status[name] = mark(number, label, missing)
                if label is not None:
                    counts[name][status[name]] += 1
                elif number:
                    counts[name]["未核對"] += 1
            e["scales"] = dict(
                alone=alone, prediction=test, replay=replay, status=status["test"], baseline=status["base"]
            )
            rows.append(
                [
                    m["name"],
                    e.get("original", e["shot"]),
                    e["start"],
                    e["end"],
                    method,
                    label or "",
                    baseline or "",
                    status["base"],
                    alone or "",
                    status["alone"],
                    test or "",
                    status["test"],
                    replay or "",
                    r.get("fold", ""),
                    r.get("rows", ""),
                    model,
                    media / key / (e["shot"] + ".jpg"),
                    f"{media / key}/preview.mp4#t={e['from']},{e['to']}",
                ]
            )
        excluded = [r for (k, shot), r in records.items() if k == key and shot not in shown]
        m["scales"] = dict(
            method=method,
            model=model,
            trained=trained,
            counts=counts,
            excluded=len(excluded),
            triggers=sum(bool(r["held"]) for r in excluded),
        )
    return rows


def transfer_counts(events):
    """Compare frozen readers without giving a missed presentation a prediction."""
    modes = ("base", "alone", "candidate")
    counts = {k: Counter() for k in modes}
    extra, missed = Counter(), Counter()
    for e in events:
        label = e.get("ref", {}).get("label")
        for k in modes:
            if label:
                counts[k][mark(e.get(k), label, e.get("missing"))] += 1
            elif e.get(k):
                counts[k]["未核對"] += 1
        if e.get("missing") and label:
            frames = e["visible"]
            missed["zero" if not frames else "short" if frames < 4 else "other"] += 1
        if e.get("base") and e["base"] != e["candidate"]:
            raise ValueError("A supplemental prediction overwrote the original")
        if not e.get("base") and e["candidate"]:
            extra[mark(e["candidate"], label, None)] += 1
    return dict(counts=counts, extra=extra, missed=missed)
