"""
Stage 2 pilot: event-conditioned waveform refiner over frozen SmartNet v54.

Input:  v54 output (1 ch) + event hint (1 ch)
Output: v54 output + learned repair residual

The model is small and fully convolutional. Training is a pilot on public
speech + measured mouse/keyboard transients; no personal capture.
"""
from __future__ import annotations

import json
import math
import os
import random
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from torch import nn
import torch.nn.functional as F

ROOT = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\data\transient-refiner-20261106")
SOURCE = os.environ.get("SOURCE", "input")
OUT = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\runs") / f"transient-refiner-pilot-20261106-{SOURCE}"
SR = 48_000
CROP = 960
BATCH = 32
EPOCHS = int(os.environ.get("EPOCHS", "24"))
STEPS = int(os.environ.get("STEPS", "180"))
LR = 1e-3
SEED = 20261106
CLICK_HALF = int(0.030 * SR)
rng = random.Random(SEED)
torch.manual_seed(SEED)


def read(name: str) -> np.ndarray:
    data, sr = sf.read(ROOT / f"{name}.wav", dtype="float64", always_2d=False)
    if sr != SR:
        raise ValueError(f"{name}: {sr}")
    if data.ndim > 1:
        data = data.mean(axis=1)
    return np.asarray(data, dtype=np.float32)


class Block(nn.Module):
    def __init__(self, cin: int, cout: int, stride: int = 1) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv1d(cin, cout, 5, stride=stride, padding=2),
            nn.GroupNorm(8, cout),
            nn.SiLU(),
            nn.Conv1d(cout, cout, 3, padding=1),
            nn.GroupNorm(8, cout),
            nn.SiLU(),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


class Up(nn.Module):
    def __init__(self, cin: int, cout: int) -> None:
        super().__init__()
        self.up = nn.ConvTranspose1d(cin, cout, 4, stride=2, padding=1)
        self.block = Block(cout * 2, cout)

    def forward(self, x: torch.Tensor, skip: torch.Tensor) -> torch.Tensor:
        x = self.up(x)
        if x.shape[-1] != skip.shape[-1]:
            x = F.interpolate(x, size=skip.shape[-1], mode="nearest")
        return self.block(torch.cat([x, skip], dim=1))


class Refiner(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.e1 = Block(2, 32)
        self.e2 = Block(32, 64, stride=2)
        self.e3 = Block(64, 96, stride=2)
        self.e4 = Block(96, 128, stride=2)
        self.bottleneck = Block(128, 192)
        self.d3 = Up(192, 96)
        self.d2 = Up(96, 64)
        self.d1 = Up(64, 32)
        self.out = nn.Conv1d(32, 1, 3, padding=1)
        nn.init.zeros_(self.out.weight)
        nn.init.zeros_(self.out.bias)

    def forward(self, y: torch.Tensor, hint: torch.Tensor) -> torch.Tensor:
        x = torch.stack([y, hint], dim=1)
        e1 = self.e1(x)
        e2 = self.e2(e1)
        e3 = self.e3(e2)
        e4 = self.e4(e3)
        b = self.bottleneck(e4)
        d3 = self.d3(b, e3)
        d2 = self.d2(d3, e2)
        d1 = self.d1(d2, e1)
        # The event hint is the safety gate: without a trusted/acoustic event the
        # refiner must be exactly transparent.
        return y + self.out(d1).squeeze(1) * hint.clamp(0.0, 1.0)


def stft_loss(pred: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
    loss = pred.new_zeros(())
    for n_fft, hop in ((256, 64), (512, 128), (1024, 256)):
        window = torch.hann_window(n_fft, device=pred.device, dtype=pred.dtype)
        p = torch.stft(pred, n_fft, hop, window=window, center=True, return_complex=True)
        t = torch.stft(target, n_fft, hop, window=window, center=True, return_complex=True)
        pm, tm = p.abs(), t.abs()
        loss = loss + ((pm - tm).norm(p=2, dim=(-2, -1)) / (tm.norm(p=2, dim=(-2, -1)) + 1e-6)).mean()
        loss = loss + F.l1_loss(torch.log(pm + 1e-7), torch.log(tm + 1e-7))
    return loss / 3


def load_split(split: str):
    metadata = json.loads((ROOT / "metadata.json").read_text(encoding="utf-8"))
    scenes = []
    for entry in metadata["scenes"]:
        if entry["split"] != split:
            continue
        name = entry["name"]
        clean = read(f"{name}-clean")
        model = read(f"{name}-model")
        source = read(f"{name}-{SOURCE}")
        hint = read(f"{name}-hint")
        length = min(len(clean), len(model), len(source), len(hint))
        clicks = np.zeros(length, dtype=np.float32)
        for click in entry["clicks"]:
            at = int(click["at"])
            lo, hi = max(0, at - 480), min(length, at + 480)
            clicks[lo:hi] = 1.0
        scenes.append({
            "name": name, "clean": clean[:length], "model": model[:length],
            "source": source[:length], "hint": hint[:length], "clicks": clicks, "mode": entry["mode"],
            "clicksMeta": entry["clicks"],
        })
    return scenes


train_scenes = load_split("train")
val_scenes = load_split("val")
print(json.dumps({"train": len(train_scenes), "val": len(val_scenes)}))


def random_crop(scene: dict, size: int = CROP):
    if scene["clicksMeta"] and rng.random() < 0.70:
        click = scene["clicksMeta"][rng.randrange(len(scene["clicksMeta"]))]
        center = int(click["at"])
        start = max(0, min(len(scene["clean"]) - size, center - size // 2))
    else:
        start = rng.randrange(0, len(scene["clean"]) - size)
    end = start + size
    hint = scene["hint"][start:end].copy()
    return (
        torch.from_numpy(scene["source"][start:end].copy()),
        torch.from_numpy(hint),
        torch.from_numpy(scene["clean"][start:end].copy()),
        torch.from_numpy(scene["clicks"][start:end].copy()),
    )


def crop_batch(scenes: list[dict], batch: int = BATCH):
    items = [random_crop(scenes[rng.randrange(len(scenes))]) for _ in range(batch)]
    return tuple(torch.stack([item[i] for item in items]) for i in range(4))


def si_sdr(clean: np.ndarray, output: np.ndarray) -> float:
    error = output - clean
    return 10 * math.log10(max(np.sum(clean * clean), 1e-30) / max(np.sum(error * error), 1e-30))


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x) + 1e-30))


@torch.no_grad()
def validate(model: Refiner) -> dict:
    model.eval()
    device = next(model.parameters()).device
    rows = []
    for scene in val_scenes:
        clean = scene["clean"]
        baseline = scene["source"]
        hint = torch.from_numpy(scene["hint"])[None].to(device)
        output = model(torch.from_numpy(baseline)[None].to(device), hint)[0].cpu().numpy()
        gains = []
        for click in scene["clicksMeta"]:
            at = int(click["at"])
            lo, hi = max(0, at - CLICK_HALF), min(len(clean), at + CLICK_HALF)
            before = baseline[lo:hi] - clean[lo:hi]
            after = output[lo:hi] - clean[lo:hi]
            gains.append(20 * math.log10((rms(before) + 1e-12) / (rms(after) + 1e-12)))
        rows.append({
            "name": scene["name"],
            "baseSdr": si_sdr(clean, baseline),
            "refinedSdr": si_sdr(clean, output),
            "clickGain": float(np.median(gains)) if gains else None,
            "levelDb": 20 * math.log10((rms(output) + 1e-12) / (rms(baseline) + 1e-12)),
        })
    click_gains = [r["clickGain"] for r in rows if r["clickGain"] is not None]
    return {
        "scenes": rows,
        "baseSdr": float(np.median([r["baseSdr"] for r in rows])),
        "refinedSdr": float(np.median([r["refinedSdr"] for r in rows])),
        "sdrDelta": float(np.median([r["refinedSdr"] - r["baseSdr"] for r in rows])),
        "clickGain": float(np.median(click_gains)) if click_gains else None,
        "levelDb": float(np.median([r["levelDb"] for r in rows])),
    }


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = Refiner().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=LR, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=EPOCHS * STEPS, eta_min=LR * 0.05)
    best = None
    history = []
    for epoch in range(1, EPOCHS + 1):
        model.train()
        started = time.time()
        running = 0.0
        for step in range(STEPS):
            y, hint, clean, clicks = crop_batch(train_scenes)
            y, hint, clean, clicks = y.to(device), hint.to(device), clean.to(device), clicks.to(device)
            output = model(y, hint)
            weight = 1.0 + 10.0 * clicks
            loss = (torch.abs(output - clean) * weight).mean()
            loss = loss + 0.35 * stft_loss(output, clean)
            # Keep the model close to identity where there is no click.
            loss = loss + 1.0 * torch.abs((output - y) * (1.0 - clicks)).mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            optimizer.step()
            scheduler.step()
            running += float(loss.detach())
        metrics = validate(model)
        metrics.update({"epoch": epoch, "loss": running / STEPS, "seconds": time.time() - started})
        history.append(metrics)
        print(json.dumps({k: metrics[k] for k in ("epoch", "loss", "baseSdr", "refinedSdr", "sdrDelta", "clickGain", "levelDb", "seconds")}))
        score = metrics["sdrDelta"] + 0.12 * (metrics["clickGain"] or 0)
        if best is None or score > best[0]:
            best = (score, epoch, metrics)
            torch.save({"model": model.state_dict(), "epoch": epoch, "metrics": metrics}, OUT / "best.pt")
    (OUT / "history.json").write_text(json.dumps(history, indent=2), encoding="utf-8")
    (OUT / "report.json").write_text(json.dumps({"best": best[2] if best else None, "history": history}, indent=2), encoding="utf-8")
    print(json.dumps({"bestEpoch": best[1] if best else None, "best": best[2] if best else None}, indent=2))


if __name__ == "__main__":
    main()
