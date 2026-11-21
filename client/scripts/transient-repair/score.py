"""Score Stage 0/1: SmartNet alone vs SmartNet + ClickSuppressorV2."""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(r"D:\RuDiscord_test\output\transient-repair-20261106")
corpus = json.loads((ROOT / "corpus.json").read_text(encoding="utf-8"))
SR = 48_000
CLICK_HALF = int(0.030 * SR)


def read(name: str) -> np.ndarray:
    data, sr = sf.read(ROOT / f"{name}.wav", dtype="float64", always_2d=False)
    if sr != SR:
        raise ValueError(f"{name}: {sr}")
    if data.ndim > 1:
        data = data.mean(axis=1)
    return np.asarray(data, dtype=np.float64)


def db(value: float) -> float:
    return 20 * math.log10(max(value, 1e-12))


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x) + 1e-30))


def si_sdr(clean: np.ndarray, output: np.ndarray) -> float:
    error = output - clean
    return 10 * math.log10(max(np.sum(clean * clean), 1e-30) / max(np.sum(error * error), 1e-30))


def worst_window_db(clean: np.ndarray, output: np.ndarray, size: int = 4800) -> float:
    best = 0.0
    for start in range(0, max(1, len(clean) - size + 1), size):
        error = output[start:start + size] - clean[start:start + size]
        best = max(best, rms(error))
    return db(best)


rows = []
for scene in corpus["scenes"]:
    name = scene["name"]
    clean = read(f"{name}-clean")
    input_audio = read(f"{name}-input")
    model = read(f"{name}-model")
    v2 = read(f"{name}-v2")
    row = {
        "name": name,
        "kind": scene["kind"],
        "snrDb": scene["snrDb"],
        "siSdrModel": si_sdr(clean, model),
        "siSdrV2": si_sdr(clean, v2),
        "siSdrDelta": si_sdr(clean, v2) - si_sdr(clean, model),
        "rmsClean": rms(clean),
        "rmsModel": rms(model),
        "rmsV2": rms(v2),
        "rmsDeltaDb": db(rms(v2)) - db(rms(model)),
        "worst100Model": worst_window_db(clean, model),
        "worst100V2": worst_window_db(clean, v2),
        "inputResidualDb": db(rms(input_audio - clean)),
        "modelResidualDb": db(rms(model - clean)),
        "v2ResidualDb": db(rms(v2 - clean)),
        "v2ModelMaxDiff": float(np.max(np.abs(v2 - model))),
    }
    hints = scene.get("hints")
    if hints:
        click_model, click_v2, peak_model, peak_v2 = [], [], [], []
        for hint in hints:
            at = int(hint["at"])
            start, end = max(0, at - CLICK_HALF), min(len(clean), at + CLICK_HALF)
            model_res = model[start:end] - clean[start:end]
            v2_res = v2[start:end] - clean[start:end]
            click_model.append(rms(model_res))
            click_v2.append(rms(v2_res))
            peak_model.append(float(np.max(np.abs(model_res))))
            peak_v2.append(float(np.max(np.abs(v2_res))))
        row["clickRmsModelDb"] = db(float(np.median(click_model)))
        row["clickRmsV2Db"] = db(float(np.median(click_v2)))
        row["clickRmsGainDb"] = row["clickRmsModelDb"] - row["clickRmsV2Db"]
        row["clickPeakModelDb"] = db(float(np.median(peak_model)))
        row["clickPeakV2Db"] = db(float(np.median(peak_v2)))
        row["clickPeakGainDb"] = row["clickPeakModelDb"] - row["clickPeakV2Db"]
    rows.append(row)

(ROOT / "scores.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")


def median(values):
    return float(np.median(values)) if values else None


summary = []
for kind in sorted({r["kind"] for r in rows}):
    for snr in sorted({r["snrDb"] for r in rows if r["kind"] == kind}, key=lambda x: (x is None, x)):
        group = [r for r in rows if r["kind"] == kind and r["snrDb"] == snr]
        if not group:
            continue
        summary.append({
            "kind": kind,
            "snrDb": snr,
            "n": len(group),
            "siSdrModel": median([r["siSdrModel"] for r in group]),
            "siSdrV2": median([r["siSdrV2"] for r in group]),
            "siSdrDelta": median([r["siSdrDelta"] for r in group]),
            "rmsDeltaDb": median([r["rmsDeltaDb"] for r in group]),
            "worst100Model": median([r["worst100Model"] for r in group]),
            "worst100V2": median([r["worst100V2"] for r in group]),
            "clickRmsGainDb": median([r["clickRmsGainDb"] for r in group if "clickRmsGainDb" in r]),
            "clickPeakGainDb": median([r["clickPeakGainDb"] for r in group if "clickPeakGainDb" in r]),
        })
(ROOT / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

lines = ["# Stage 0/1: transient repair under speech", "", "SmartNet v54 (production profile) vs v54 + ClickSuppressorV2 (post-model, full mode).", "", "| kind | SNR | n | SI-SDR model | SI-SDR v2 | Δ SI-SDR | RMS Δ | click RMS gain | click peak gain |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
for s in summary:
    click_rms = "" if s["clickRmsGainDb"] is None else f"{s['clickRmsGainDb']:+.2f}"
    click_peak = "" if s["clickPeakGainDb"] is None else f"{s['clickPeakGainDb']:+.2f}"
    lines.append(
        f"| {s['kind']} | {s['snrDb']} | {s['n']} | {s['siSdrModel']:.2f} | {s['siSdrV2']:.2f} | {s['siSdrDelta']:+.3f} | {s['rmsDeltaDb']:+.3f} | "
        f"{click_rms} | {click_peak} |"
    )
lines += ["", "Positive click gain means the click residual became quieter after V2.", "", "Caveat: street is a synthetic proxy; no fresh microphone capture; V2 was applied after v54 with exact event hints only on sparse scenes."]
(ROOT / "report.md").write_text("\n".join(lines), encoding="utf-8")
print(json.dumps(summary, indent=2))
