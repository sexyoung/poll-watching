"""Compare two aligned count-ballots runs with independent event annotations."""
import argparse
import csv
import json
from pathlib import Path


def compare(base, trial, labels):
    if (base["fps"], base["frames"]) != (trial["fps"], trial["frames"]):
        raise ValueError("Scan durations differ")
    rows = []
    for i, (a, b) in enumerate(zip(base["events"], trial["events"], strict=True), 1):
        if (a["start"], a["end"]) != (b["start"], b["end"]):
            raise ValueError(f"Presentation #{i} no longer matches")
        rows.append(dict(event=i, start=a["start"], end=a["end"], baseline=a["candidate"],
                         hybrid=b["candidate"], label=None))
    for r in labels:
        i = int(r["event"])
        if not 1 <= i <= len(rows):
            raise ValueError(f"Unknown event #{i}")
        row = rows[i-1]
        if (row["start"], row["end"]) != (float(r["start"]), float(r["end"])) or row["label"] is not None:
            raise ValueError(f"Duplicate or shifted label #{i}")
        row["label"] = int(r["label"])
    labeled = [r for r in rows if r["label"] is not None]
    if not labeled:
        raise ValueError("No matching annotations")
    for key in ("baseline", "hybrid"):
        correct = sum(r[key] == r["label"] for r in labeled)
        pending = sum(r[key] is None for r in labeled)
        print(key, "numbered", sum(r[key] is not None for r in rows), "/", len(rows),
              " | labeled", len(labeled), "agreed", correct, "disagreed", len(labeled)-correct-pending,
              "pending", pending)
    for r in rows:
        if r["baseline"] != r["hybrid"] or r["label"] is not None and r["hybrid"] != r["label"]:
            print("#{event:03} {baseline} -> {hybrid} reference {label}".format(**r))
    return rows


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("video")
    p.add_argument("baseline", type=Path)
    p.add_argument("hybrid", type=Path)
    p.add_argument("--labels", type=Path, default=Path(__file__).with_name("labels.csv"))
    p.add_argument("--csv", type=Path)
    args = p.parse_args()
    with args.labels.open(encoding="utf-8-sig") as f:
        annotations = [r for r in csv.DictReader(f) if r["video"] == args.video and r["label"]]
    result = compare(json.loads(args.baseline.read_text()), json.loads(args.hybrid.read_text()), annotations)
    if args.csv:
        with args.csv.open("w", newline="", encoding="utf-8-sig") as f:
            writer = csv.DictWriter(f, fieldnames=result[0].keys())
            writer.writeheader()
            writer.writerows(result)
