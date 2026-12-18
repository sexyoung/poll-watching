"""Recreate manually reviewed hard negatives in the detector's patch coordinates."""
import csv
import json
from pathlib import Path
import subprocess
import numpy as np

HERE = Path(__file__).resolve().parent


def background():
    videos = json.loads((HERE.parent / 'timeline/videos.json').read_text())
    with (HERE / 'small-background.csv').open() as f:
        rows = list(csv.DictReader(f))
    batch = []
    for key in sorted(set(row['video'] for row in rows)):
        boxes = {int(r['frame']): r for r in rows if r['video'] == key}
        # Display-oriented 1080 x 1920 frames. No audio or candidate labels.
        cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', '-filter_threads', '1',
               '-i', videos[key]['file'], '-an', '-vf', 'scale=1080:1920', '-fps_mode', 'passthrough',
               '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
        with subprocess.Popen(cmd, stdout=subprocess.PIPE) as p:
            i = -1
            while raw := p.stdout.read(1080 * 1920 * 3):
                i += 1
                if i not in boxes:
                    continue
                frame = np.frombuffer(raw, np.uint8).reshape(1920, 1080, 3)
                x, y, w, h = [int(boxes[i][k]) for k in ('x', 'y', 'w', 'h')]
                # Same sampling and margins as patch() in ballot-proposals.ts.
                u = np.floor(x + w * (np.arange(64) - 7.5) / 48).astype(int).clip(0, 1079)
                v = np.floor(y + h * (np.arange(40) - 7.5) / 24).astype(int).clip(0, 1919)
                batch.append(frame[v[:, None], u].transpose(2, 0, 1))
            if p.wait():
                raise RuntimeError('Failed to decode ' + key)
    assert len(batch) == len(rows)
    # Keep NCHW contiguous as in the saved training patches. The strides
    # also determine how seeded per-pixel noise is drawn during refinement.
    return np.ascontiguousarray(np.stack(batch))


def refine(net, old, labels, x, y):
    """Teach the small proposal CNN to reject signs while retaining the previous detector."""
    from copy import deepcopy
    import torch
    from torch.nn import functional as F

    negatives = torch.from_numpy(background()).float()
    teacher = deepcopy(net).eval().requires_grad_(False)
    torch.set_num_threads(2)
    torch.manual_seed(71)
    optimizer = torch.optim.AdamW(net.parameters(), lr=.00011)
    positives = torch.where(labels[:, 0] > 0)[0]
    net.train()
    for step in range(120):
        indices = torch.randint(len(old), (48,))
        indices[:24] = positives[torch.randint(len(positives), (24,))]
        small = torch.randint(len(x), (48,))
        ref = torch.cat([old[indices], x[small]])
        hard = negatives[torch.randint(len(negatives), (16,))]
        if step % 2:
            hard = (hard + torch.randn_like(hard) * 3 + torch.randn(len(hard), 1, 1, 1) * 8).clamp(0, 255)

        target = teacher(ref)
        output = net(torch.cat([ref, hard]))
        keep = output[:len(ref)]
        loss = .45 * F.smooth_l1_loss(keep[:, 0], target[:, 0])
        loss += 4 * F.smooth_l1_loss(keep[:, 1:], target[:, 1:], beta=.01)
        loss += F.binary_cross_entropy_with_logits(keep[:, 0], torch.cat([labels[indices, 0], y[small]]))
        # Preserve positive margins on small, distant papers. The negative
        # images are never used for learning the corners or a vote number.
        loss += 5 * F.relu(target[:, 0].clamp(max=5) - keep[:, 0]).square().mean()
        loss += .16 * F.softplus(output[len(ref):, 0]).mean()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()

    net.eval()
    with torch.no_grad():
        fp = int((net(negatives)[:, 0].sigmoid() >= .9).sum())
        print('Reviewed signs still above threshold', fp, 'of', len(negatives))
