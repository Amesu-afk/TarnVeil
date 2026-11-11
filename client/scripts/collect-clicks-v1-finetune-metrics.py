"""Collect the metrics quoted by the clicks-v1 fine-tune report."""
from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import soundfile as sf

REPO = Path(__file__).resolve().parents[2]
STAGE0 = REPO / "output" / "transient-repair-20261106"
QUIET = REPO / "output" / "voice-quiet-click-repair-v2-20261021"
OUT = REPO / "output" / "smartnet-clicks-v1-finetune-20261106"

CANDIDATES = {
    "full": "clicksguard",
    "decoder": "decoderguard",
    "distill": "distill",
    "targeted": "targeted",
}
RAW = ["psa", "full", "decoder", "targeted", "distill", "aggressive"]
RAW_SUFFIX = {
    "psa": "mopsa",
    "full": "mofull",
    "decoder": "modec",
    "targeted": "motargeted",
    "distill": "modistill",
    "aggressive": "moaggr",
}
RAW_SCENES = [
    "breath-n0-snr0-s0",
    "breath-n0-snr10-s0",
    "mouse-n0-snr0-s0",
    "mouse-n0-snr10-s0",
    "keyboard-n0-snr0-s0",
    "keyboard-n0-snr10-s0",
    "fan-n0-snr0-s0",
    "fan-n0-snr10-s0",
    "street-n0-snr0-s0",
    "street-n0-snr10-s0",
    "keyboard-sparse-l0-s0",
    "mouse-sparse-l0-s0",
]
CLEAN_SCENES = ["clean-00", "clean-01", "clean-02", "clean-03"]


def si_sdr(clean: np.ndarray, estimate: np.ndarray) -> float:
    error = estimate - clean
    return float(10 * np.log10(np.sum(clean * clean) / max(np.sum(error * error), 1e-20)))


def read(path: Path) -> np.ndarray:
    return sf.read(path, dtype="float64")[0]


def stage0_metrics() -> dict:
    corpus = json.loads((STAGE0 / "corpus.json").read_text(encoding="utf-8"))
    groups: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))
    for scene in corpus["scenes"]:
        name = scene["name"]
        clean = read(STAGE0 / f"{name}-clean.wav")
        production = read(STAGE0 / f"{name}-model.wav")
        key = f"{scene['kind']}|{scene['snrDb']}"
        for label, suffix in CANDIDATES.items():
            candidate = read(STAGE0 / f"{name}-{suffix}.wav")
            groups[key][label].append(si_sdr(clean, candidate) - si_sdr(clean, production))
    return {
        key: {label: round(float(np.median(values)), 3) for label, values in labels.items()}
        for key, labels in sorted(groups.items())
    }


def raw_metrics() -> dict:
    rows = {}
    for name in RAW_SCENES + CLEAN_SCENES:
        clean = read(STAGE0 / f"{name}-clean.wav")
        production = read(STAGE0 / f"{name}-moprod.wav")
        baseline = si_sdr(clean, production)
        row = {"production": round(baseline, 3)}
        for label in RAW:
            candidate = read(STAGE0 / f"{name}-{RAW_SUFFIX[label]}.wav")
            row[label] = round(si_sdr(clean, candidate) - baseline, 3)
        rows[name] = row
    return rows


def quiet_metrics() -> dict:
    rows = {}
    for name in CANDIDATES:
        path = QUIET / {"full": "speechguard-clicks-v1", "decoder": "decoder-guard", "distill": "distill", "targeted": "targeted"}[name] / "screen.json"
        summary = json.loads(path.read_text(encoding="utf-8"))["summary"]
        rows[name] = {
            "quietPauseMedianDb": summary["quietPause"]["median"],
            "quietSpeechMedianDb": summary["quietSpeechClicks"]["median"],
            "normalPauseMedianDb": summary["normalPause"]["median"],
            "normalSpeechMedianDb": summary["normalSpeechClicks"]["median"],
            "speechWindowRegressions": len(summary["speechWindowRegressedCases"]),
            "clean100msRegressionCases": len(summary["cleanRegressedCases"]),
        }
    return rows


def main() -> None:
    metrics = {
        "stage0ProductionProfileDeltaVsProduction": stage0_metrics(),
        "rawModelOnlyDeltaVsProduction": raw_metrics(),
        "quietCorpusVsProduction": quiet_metrics(),
        "boundary": (
            "Stage 0 is a reused development proxy corpus. Raw model-only removes the pause gate, "
            "so it measures the network rather than the gate. The quiet corpus is reused development "
            "and includes previously exposed failures; it is not fresh evidence."
        ),
    }
    (OUT / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(metrics["quietCorpusVsProduction"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
