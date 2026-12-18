"""Fit a two-column pink-paper classifier to the archived, reviewed stamp features."""
import argparse
import json
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent


def fit(path):
    rows = np.loadtxt(path, delimiter=',', skiprows=1)
    if rows.ndim != 2 or rows.shape[1] != 8 or not np.isfinite(rows).all():
        raise ValueError('Expected event, time, target and five features')
    y = rows[:, 2]
    if set(y) != {0, 1} or len(rows) % 2 or not np.all(y[::2] + y[1::2] == 1):
        raise ValueError('Expected one marked and one unmarked cell per pair')
    if not np.array_equal(rows[::2, :2], rows[1::2, :2]):
        raise ValueError('Unpaired frame')
    x = np.column_stack([np.ones(len(rows)), rows[:, 3:]])
    # Weight each lift equally, regardless of how long the presenter paused.
    w = np.array([1 / np.count_nonzero(rows[:, 0] == r[0]) for r in rows])
    w *= len(rows) / w.sum()
    scale = np.array([1., .3, .25, .18, .35, .5])
    x *= scale
    theta = np.zeros(x.shape[1])
    prior = np.diag([.01, 2., 2., 2., 2., 2.])
    for _ in range(32):
        probs = 1 / (1 + np.exp(-np.clip(x @ theta, -30, 30)))
        grad = x.T @ (w * (probs - y))
        h = x.T @ ((w * probs * (1 - probs))[:, None] * x)
        theta -= np.linalg.solve(h + prior, grad + prior @ theta)
    return [round(float(v), 7) for v in theta * scale]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    weights = fit(HERE / 'pink-cells.csv')
    args.output.write_text(json.dumps(weights, separators=(',', ':')) + '\n')
