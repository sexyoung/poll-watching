"""Train a ballot proposal classifier and four-corner regressor, then export for the worker."""
import argparse
import csv
from copy import deepcopy
import json
from pathlib import Path
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

torch.set_num_threads(4)
torch.manual_seed(42)
BASE = Path(__file__).parent
KEYS = 'n tint x y w h'.split()


def load(directory, labels):
    with labels.open() as f:
        rows = list(csv.DictReader(f))
    result = {'train': [], 'validation': []}
    if {'0008', '1684'} & {r['video'] for r in rows}:
        raise ValueError('Keep the replay videos outside model selection and training')
    for video in sorted(set(r['video'] for r in rows)):
        selected = [r for r in rows if r['video'] == video]
        if len({r['split'] for r in selected}) != 1:
            raise ValueError('Never split a video between training and validation')
        boxes = json.loads((directory / (video + '.json')).read_text())
        pixels = np.memmap(directory / (video + '.rgb'), dtype='u1', mode='r').reshape(len(boxes),3,40,64)
        index = {tuple(str(b[k]) for k in KEYS): i for i,b in enumerate(boxes)}
        for r in selected:
            key = (r['frame'], *(r[k] for k in KEYS[1:]))
            corners = [float(r[c+a] or 0) for c in ('tl','tr','br','bl') for a in 'xy']
            sample = (pixels[index[key]].copy(), [int(r['target']), *corners])
            # The rarer white positives receive additional independent augmentations.
            repeats = 3 if r['split']=='train' and r['tint']=='white' and r['target']=='1' else 1
            result[r['split']].extend([sample] * repeats)
    datasets = []
    for group in result.values():
        images, targets = zip(*group)
        datasets.append((torch.from_numpy(np.stack(images)).float(), torch.tensor(targets)))
    return datasets


class Detector(nn.Module):
    def __init__(self):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(3, 12, 5, 2, 2), nn.ReLU(),
            nn.Conv2d(12, 20, 3, 2, 1), nn.ReLU(),
            nn.Conv2d(20, 24, 3, 2, 1), nn.ReLU(),
            nn.Flatten(), nn.Linear(24*5*8, 48), nn.ReLU(),
        )
        self.classifier = nn.Linear(48, 1)
        self.offsets = nn.Linear(48, 8)
        self.register_buffer('rect', torch.tensor([[0.,0.,1.,0.,1.,1.,0.,1.]]))

    def forward(self, pixels):
        z = self.features((pixels - 180) / 70)
        return torch.cat([self.classifier(z), self.rect + self.offsets(z)*.1], dim=1)


def augment(x, y):
    # Warp the image and its labels together in patch coordinates.
    size = len(x)
    a = torch.eye(2,3).repeat(size,1,1)
    a += (torch.rand_like(a)-.5) * torch.tensor([[.12,.09,.08],[.22,.15,.11]])
    grid = F.affine_grid(a,x.shape,align_corners=False)
    x = F.grid_sample(x,grid,padding_mode='border',align_corners=False)
    scale = torch.tensor([.75,.6])
    points = (y[:,1:].reshape(-1,4,2)-.5)*2*scale
    moved = (points - a[:,:,2].unsqueeze(1)) @ torch.linalg.inv(a[:,:,:2]).transpose(1,2)
    y[:,1:] = (moved/scale/2+.5).flatten(1)
    shape = (size,1,1,1)
    # Vary background context and reduce reliance on paper tint.
    other = x[torch.randperm(size)]
    # Decouple the exposure of the paper and its surroundings. In a backlit
    # room the ceiling can be brighter than the white sheet.
    other = (other - 180) * (.35 + torch.rand(shape)) + 130 + 100*torch.rand(shape)
    x = (x-205)*(.65+.75*torch.rand(shape)) + 215 - 68*torch.rand(shape)
    mix = torch.rand(shape)**.55
    mix = mix.expand(-1,1,40,64).clone()
    mix[:,:,8:32,8:56] = 0
    x = x*(1-mix)+other*mix
    x = torch.lerp(x, x.mean(1,keepdim=True), torch.rand(shape)**2)
    x = (x-180)*(.8+.4*torch.rand(shape))+168+32*torch.rand(shape)
    x += (torch.rand(size,3,1,1)-.5)*14
    return (x+torch.randn_like(x)*2).clamp(0,255), y


@torch.no_grad()
def validate(net, x, y):
    output = net(x)
    positive = y[:,0].bool()
    predicted = output[:,0].sigmoid() >= .9
    err = (output[positive,1:] - y[positive,1:]).abs()
    tp = int((positive & predicted).sum())
    fp = int((~positive & predicted).sum())
    print('validation TP FP FN TN', *(int(k.sum()) for k in (
        positive & predicted, ~positive & predicted, positive & ~predicted, ~positive & ~predicted)),
        'mean abs corner error (box units)', round(err.mean().item(),4))
    return 2*tp/(tp+fp+int(positive.sum()))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('directory', type=Path)
    p.add_argument('--labels', type=Path, default=BASE/'labels.csv')
    p.add_argument('--output', type=Path, required=True)
    args = p.parse_args()
    (x,y), valid = load(args.directory, args.labels)
    net = Detector()
    optimizer = torch.optim.AdamW(net.parameters(),lr=.002)
    best = -1
    # Balance normal and underexposed scenes when selecting a checkpoint.
    xval, yval = valid
    selection = (torch.cat((xval, (xval-45).clamp(0,255))), torch.cat((yval,yval)))
    for epoch in range(38):
        net.train()
        for ids in torch.randperm(len(x)).split(96):
            batch, target = augment(x[ids],y[ids])
            output = net(batch)
            positive = target[:,0].bool()
            loss = F.binary_cross_entropy_with_logits(output[:,0],target[:,0])
            if positive.any():
                loss += 6*F.smooth_l1_loss(output[positive,1:],target[positive,1:],beta=.06)
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        if epoch % 5 == 2:
            print('epoch',epoch+1)
            score = validate(net.eval(),*selection)
            if score > best:
                best = score
                checkpoint = deepcopy(dict(model=net.state_dict(),optimizer=optimizer.state_dict(),epochs=epoch+1))
    net.eval()
    print('selected epoch',checkpoint['epochs'])
    net.load_state_dict(checkpoint['model'])
    validate(net,*valid)
    torch.save(checkpoint,args.directory/'detector.pt')
    torch.onnx.export(net,x[:1],args.output,input_names=['patches'],output_names=['detections'],
        dynamic_axes={'patches':{0:'batch'},'detections':{0:'batch'}},opset_version=17,dynamo=False)
