"""Score the Stage 2 pilot end-to-end: v54 vs refiner + v54."""
from __future__ import annotations

import json
import math
import os
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\data\transient-refiner-20261106")
SOURCE = os.environ.get("SOURCE", "input")
OUT = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\runs") / f"transient-refiner-pilot-20261106-{SOURCE}"
SR = 48_000
CLICK_HALF = int(0.030 * SR)
metadata = json.loads((ROOT / "metadata.json").read_text(encoding="utf-8"))


def read(name: str) -> np.ndarray:
    data, sr = sf.read(ROOT / f"{name}.wav", dtype="float64", always_2d=False)
    if sr != SR:
        raise ValueError(name)
    if data.ndim > 1:
        data = data.mean(axis=1)
    return np.asarray(data, dtype=np.float64)


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x) + 1e-30))


def sdr(clean: np.ndarray, out: np.ndarray) -> float:
    return 10 * math.log10(max(np.sum(clean * clean), 1e-30) / max(np.sum((out - clean) ** 2), 1e-30))


rows = []
for entry in metadata["scenes"]:
    if entry["split"] != "val":
        continue
    name = entry["name"]
    clean = read(f"{name}-clean")
    baseline = read(f"{name}-model")
    refined = read(f"{name}-refined-model")
    gains = []
    for click in entry["clicks"]:
        at = int(click["at"])
        lo, hi = max(0, at - CLICK_HALF), min(len(clean), at + CLICK_HALF)
        before = baseline[lo:hi] - clean[lo:hi]
        after = refined[lo:hi] - clean[lo:hi]
        gains.append(20 * math.log10((rms(before) + 1e-12) / (rms(after) + 1e-12)))
    rows.append({
        "name": name,
        "mode": entry["mode"],
        "baseSdr": sdr(clean, baseline),
        "refinedSdr": sdr(clean, refined),
        "sdrDelta": sdr(clean, refined) - sdr(clean, baseline),
        "clickGain": float(np.median(gains)) if gains else None,
        "levelDb": 20 * math.log10((rms(refined) + 1e-12) / (rms(baseline) + 1e-12)),
    })

summary = {}
for mode in sorted({r["mode"] for r in rows}):
    group = [r for r in rows if r["mode"] == mode]
    click = [r["clickGain"] for r in group if r["clickGain"] is not None]
    summary[mode] = {
        "n": len(group),
        "baseSdr": float(np.median([r["baseSdr"] for r in group])),
        "refinedSdr": float(np.median([r["refinedSdr"] for r in group])),
        "sdrDelta": float(np.median([r["sdrDelta"] for r in group])),
        "clickGain": float(np.median(click)) if click else None,
        "levelDb": float(np.median([r["levelDb"] for r in group])),
    }
(OUT / "end_to_end.json").write_text(json.dumps({"rows": rows, "summary": summary}, indent=2), encoding="utf-8")
print(json.dumps(summary, indent=2))
