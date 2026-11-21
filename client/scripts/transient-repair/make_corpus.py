"""
Stage 0 corpus for transient/noise repair under speech.

Builds deterministic 8-second scenes from the existing public speech/noise
corpora. No new microphone capture, no personal data and no training.

Noise families:
  breath, keyboard, mouse, fan, street (synthetic proxy)
Continuous scenes are mixed at 0 dB and +10 dB SNR.
Sparse click scenes place real mouse/keyboard transients at known positions so
click attenuation and event-hint timing can be measured separately.
"""
from __future__ import annotations

import json
import math
import random
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(r"D:\RuDiscord_test\output\transient-repair-20261106")
SPEECH = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\data\curated48_read_speech_small")
NOISE = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\data\curated48_noise")
REAL = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\real-noise")
SR = 48_000
DURATION = 8.0
N = int(SR * DURATION)
rng = random.Random(20261106)
np_rng = np.random.default_rng(20261106)


def read(path: Path) -> np.ndarray:
    data, sr = sf.read(path, dtype="float64", always_2d=False)
    if sr != SR:
        raise ValueError(f"{path}: expected 48 kHz, got {sr}")
    if data.ndim > 1:
        data = data.mean(axis=1)
    return np.asarray(data, dtype=np.float64)


def fit(samples: np.ndarray) -> np.ndarray:
    if len(samples) >= N:
        start = max(0, min(len(samples) - N, len(samples) // 2 - N // 2))
        return samples[start:start + N].copy()
    reps = int(math.ceil(N / len(samples)))
    return np.tile(samples, reps)[:N].copy()


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x) + 1e-30))


def normalize_rms(x: np.ndarray, level: float) -> np.ndarray:
    return x * (level / max(rms(x), 1e-12))


def write(name: str, samples: np.ndarray) -> None:
    sf.write(ROOT / f"{name}.wav", np.float32(samples), SR, subtype="FLOAT")


def speech_files() -> list[Path]:
    files = sorted(SPEECH.glob("*.wav"))
    wanted = ["reader_10001", "reader_10531", "reader_07728", "reader_06407"]
    picked = []
    for reader in wanted:
        for path in files:
            if reader in path.name:
                picked.append(path)
                break
    if len(picked) != len(wanted):
        picked = files[:4]
    return picked


def noise_files(kind: str) -> list[Path]:
    if kind == "breath":
        return sorted((REAL / "breath").glob("*.wav")) + sorted(NOISE.glob("breath_*.wav"))[:2]
    if kind == "keyboard":
        return sorted((REAL / "keyboard").glob("*.wav")) + sorted(NOISE.glob("typing_*.wav"))[:2]
    if kind == "mouse":
        return sorted((REAL / "mouse").glob("*.wav")) + sorted(NOISE.glob("dragging_*.wav"))[:1]
    if kind == "fan":
        return sorted(NOISE.glob("fan_*.wav"))[:4]
    raise ValueError(kind)


def synthetic_street() -> np.ndarray:
    """Public-data-free urban proxy: pinkish bed, low rumble and car passes."""
    white = np_rng.standard_normal(N)
    # Simple pink/brown-ish shaping without scipy.
    pink = np.empty_like(white)
    acc = 0.0
    for i, value in enumerate(white):
        acc = 0.995 * acc + 0.005 * value
        pink[i] = value * 0.18 + acc * 2.0
    pink = normalize_rms(pink, 0.02)
    rumble = np.cumsum(np_rng.standard_normal(N)) / math.sqrt(N)
    rumble = normalize_rms(rumble - np.mean(rumble), 0.012)
    street = pink + rumble
    # Two slow car-like swells with band-limited noise.
    for center in (int(2.4 * SR), int(6.1 * SR)):
        width = int(1.4 * SR)
        lo, hi = max(0, center - width // 2), min(N, center + width // 2)
        t = np.linspace(-1, 1, hi - lo)
        envelope = np.exp(-(t / 0.45) ** 2)
        car = np_rng.standard_normal(hi - lo)
        # Cheap smoothing gives the pass a low-mid character.
        kernel = np.ones(64) / 64
        car = np.convolve(car, kernel, mode="same")
        street[lo:hi] += normalize_rms(car, 0.035) * envelope
    return street


def click_stems(kind: str) -> list[np.ndarray]:
    """Extract short single-event stems from measured recordings."""
    stems = []
    files = sorted((REAL / kind).glob("*.wav"))
    for path in files:
        x = read(path)
        # Pick the strongest isolated peak and take 12 ms around it.
        half = int(0.006 * SR)
        # Local peak not too close to the file edge.
        candidates = x[half:-half]
        at = int(np.argmax(np.abs(candidates))) + half
        stem = x[at - half:at + half].copy()
        stem = stem - np.mean(stem)
        if rms(stem) > 1e-5:
            stems.append(stem / max(np.max(np.abs(stem)), 1e-12))
    return stems


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    speeches = speech_files()
    meta = {"sampleRate": SR, "scenes": []}

    clean_speech = []
    for index, path in enumerate(speeches):
        clean = normalize_rms(fit(read(path)), 0.05)
        clean_speech.append(clean)
        name = f"clean-{index:02d}"
        write(f"{name}-input", clean)
        write(f"{name}-clean", clean)
        meta["scenes"].append({"name": name, "kind": "clean", "snrDb": None, "noise": None})

    for kind in ("breath", "keyboard", "mouse", "fan", "street"):
        files = noise_files(kind) if kind != "street" else []
        for noise_index in range(2 if kind != "street" else 1):
            if kind == "street":
                noise = synthetic_street()
            else:
                noise = fit(read(files[noise_index % len(files)]))
            noise = noise - np.mean(noise)
            for snr in (0, 10):
                for speech_index, clean in enumerate(clean_speech):
                    gain = math.sqrt((rms(clean) ** 2) / max(rms(noise) ** 2, 1e-30) / (10 ** (snr / 10)))
                    mix = clean + noise * gain
                    scale = min(1.0, 0.98 / max(np.max(np.abs(mix)), 1e-12))
                    name = f"{kind}-n{noise_index}-snr{snr}-s{speech_index}"
                    write(f"{name}-input", mix * scale)
                    write(f"{name}-clean", clean * scale)
                    meta["scenes"].append({
                        "name": name, "kind": kind, "snrDb": snr, "noise": noise_index,
                        "noiseFile": files[noise_index % len(files)].name if files else "synthetic-street",
                    })

    # Sparse click scenes: exact event times and event hints.
    for kind in ("mouse", "keyboard"):
        stems = click_stems(kind)
        if not stems:
            continue
        for level_index, click_peak in enumerate((0.5, 0.15)):
            for speech_index in range(2):
                clean = clean_speech[speech_index].copy()
                mix = clean.copy()
                hints = []
                positions = [int((0.7 + i * 0.85) * SR) for i in range(8)]
                for i, at in enumerate(positions):
                    stem = stems[i % len(stems)]
                    click = stem * (click_peak / max(np.max(np.abs(stem)), 1e-12))
                    start = at - len(click) // 2
                    mix[start:start + len(click)] += click
                    hints.append({"at": at, "kind": "pointer" if kind == "mouse" else "keyboard"})
                scale = min(1.0, 0.98 / max(np.max(np.abs(mix)), 1e-12))
                name = f"{kind}-sparse-l{level_index}-s{speech_index}"
                write(f"{name}-input", mix * scale)
                write(f"{name}-clean", clean * scale)
                (ROOT / f"{name}-hints.json").write_text(json.dumps(hints), encoding="utf-8")
                meta["scenes"].append({
                    "name": name, "kind": f"{kind}-sparse", "snrDb": None,
                    "clickPeak": click_peak * scale, "hints": hints,
                })

    (ROOT / "corpus.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(json.dumps({"root": str(ROOT), "scenes": len(meta["scenes"])}, indent=2))


if __name__ == "__main__":
    main()
