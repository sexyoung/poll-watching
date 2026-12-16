"""Export the web classifier as a portable ONNX copy. Input: uint8 [N,1,20,20]."""
import argparse
import json
from pathlib import Path

import torch
from train import StampNet, normalize


class Classifier(torch.nn.Module):
    def __init__(self, weights):
        super().__init__()
        self.net = StampNet()
        for param, values in zip(self.net.parameters(), weights, strict=True):
            param.data.copy_(torch.tensor(values).reshape_as(param))

    def forward(self, cells):
        score = self.net(normalize(cells)).sigmoid()
        return torch.where(cells.float().amax((1, 2, 3)) > 0, score, 0.)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("weights", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    model = Classifier(json.loads(args.weights.read_text())).eval()
    inputs = torch.zeros((2, 1, 20, 20), dtype=torch.uint8)
    torch.onnx.export(model, inputs, args.output, opset_version=17, dynamo=False,
                      input_names=["cells"], output_names=["scores"],
                      dynamic_axes={"cells": {0: "batch"}, "scores": {0: "batch"}})
