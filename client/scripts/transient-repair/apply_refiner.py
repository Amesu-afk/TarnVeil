"""Apply the Stage 2 pilot refiner to validation scenes."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

from train_refiner import Refiner, ROOT, SR, SOURCE

RUN = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\runs") / f"transient-refiner-pilot-20261106-{SOURCE}"
OUT = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\data\transient-refiner-20261106")


def read(path: Path) -> np.ndarray:
    data, sr = sf.read(path, dtype="float64", always_2d=False)
    if sr != SR:
        raise ValueError(f"{path}: {sr}")
    if data.ndim > 1:
        data = data.mean(axis=1)
    return np.asarray(data, dtype=np.float32)


def main() -> None:
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = Refiner().to(device)
    checkpoint = torch.load(RUN / "best.pt", map_location=device, weights_only=False)
    model.load_state_dict(checkpoint["model"])
    model.eval()
    metadata = json.loads((ROOT / "metadata.json").read_text(encoding="utf-8"))
    rows = []
    with torch.no_grad():
        for entry in metadata["scenes"]:
            if entry["split"] != "val":
                continue
            name = entry["name"]
            source = torch.from_numpy(read(ROOT / f"{name}-input.wav"))[None].to(device)
            hint = torch.from_numpy(read(ROOT / f"{name}-hint.wav"))[None].to(device)
            output = model(source, hint)[0].cpu().numpy()
            sf.write(ROOT / f"{name}-refined.wav", np.float32(output), SR, subtype="FLOAT")
            rows.append({"name": name, "mode": entry["mode"], "epoch": checkpoint["epoch"]})
    (RUN / "applied.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    print(json.dumps({"scenes": len(rows), "epoch": checkpoint["epoch"], "root": str(ROOT)}, indent=2))


if __name__ == "__main__":
    main()
