"""
Stage 2 data: clean speech + real mouse/keyboard transients + event hints.

Creates paired (mixture, clean) scenes and metadata. SmartNet v54 output is
generated afterwards with client/scripts/smartnet-offline.mjs. No personal
recording and no model training happens here.
"""
from __future__ import annotations

import json
import math
import random
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\data\transient-refiner-20261106")
SPEECH = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\data\curated48_read_speech_small")
REAL = Path(r"E:\TarnVeil_GTCRN_Training\smartnet\real-noise")
SR = 48_000
DURATION = 4.0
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


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x) + 1e-30))


def fit_around_energy(x: np.ndarray) -> np.ndarray:
    if len(x) <= N:
        return np.pad(x, (0, N - len(x)))
    # Pick the 4 s window with the largest speech energy, then center it.
    step = SR // 2
    best = max(range(0, len(x) - N + 1, step), key=lambda at: rms(x[at:at + N]))
    return x[best:best + N].copy()


def normalize(x: np.ndarray, level: float = 0.05) -> np.ndarray:
    return x * (level / max(rms(x), 1e-12))


def extract_clicks(path: Path, count: int) -> list[np.ndarray]:
    x = read(path)
    half = int(0.006 * SR)
    candidates = np.abs(x[half:-half])
    # Greedy separated peaks.
    order = np.argsort(candidates)[::-1]
    chosen: list[int] = []
    for index in order:
        at = int(index) + half
        if all(abs(at - other) > int(0.06 * SR) for other in chosen):
            chosen.append(at)
        if len(chosen) >= count:
            break
    stems = []
    for at in chosen:
        stem = x[at - half:at + half].copy()
        stem -= np.mean(stem)
        peak = max(np.max(np.abs(stem)), 1e-12)
        stems.append(stem / peak)
    return stems


def hint_envelope(length: int, positions: list[int]) -> np.ndarray:
    hint = np.zeros(length, dtype=np.float32)
    half = int(0.010 * SR)
    fade = int(0.002 * SR)
    for at in positions:
        start, end = max(0, at - half), min(length, at + half)
        if start >= end:
            continue
        hint[start:end] = 1.0
        if fade:
            hint[start:min(end, start + fade)] *= np.linspace(0, 1, max(1, min(end, start + fade) - start))
            hint[max(start, end - fade):end] *= np.linspace(1, 0, max(1, end - max(start, end - fade)))
    return hint


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    speech_files = sorted(SPEECH.glob("*.wav"))
    rng.shuffle(speech_files)
    # Hold out whole readers for validation where possible.
    readers: dict[str, list[Path]] = {}
    for path in speech_files:
        parts = path.name.split("_")
        reader = parts[4] if len(parts) > 4 else "unknown"
        readers.setdefault(reader, []).append(path)
    reader_names = sorted(readers)
    val_readers = set(reader_names[::6][:6])
    train_speech = [p for r in reader_names if r not in val_readers for p in readers[r]][:100]
    val_speech = [p for r in sorted(val_readers) for p in readers[r]][:24]
    if len(train_speech) < 80 or len(val_speech) < 12:
        train_speech = speech_files[:100]
        val_speech = speech_files[100:124]

    mouse = sorted((REAL / "mouse").glob("*.wav"))
    keyboard = sorted((REAL / "keyboard").glob("*.wav"))
    train_stems = extract_clicks(mouse[0], 12) + extract_clicks(mouse[1], 8) + extract_clicks(keyboard[0], 12)
    val_stems = extract_clicks(mouse[-1], 8) + extract_clicks(keyboard[-1], 8)

    metadata = {
        "sampleRate": SR,
        "durationSamples": N,
        "trainStems": len(train_stems),
        "valStems": len(val_stems),
        "scenes": [],
    }

    def build(split: str, speech_files: list[Path], stems: list[np.ndarray], count: int) -> None:
        for index in range(count):
            speech = normalize(fit_around_energy(read(speech_files[index % len(speech_files)])))
            clicks: list[dict] = []
            mix = speech.copy()
            # 10 %: clean control; 10 %: event hint without a click.
            mode = "clean"
            draw = rng.random()
            if draw < 0.10:
                mode = "clean"
            elif draw < 0.20:
                mode = "hint-only"
            else:
                mode = "click"
            hint_positions: list[int] = []
            if mode in ("click", "hint-only"):
                events = rng.randint(4, 10)
                for event in range(events):
                    at = rng.randint(int(0.15 * SR), N - int(0.15 * SR))
                    hint_positions.append(at)
                    if mode == "click":
                        stem = stems[rng.randrange(len(stems))]
                        peak = 10 ** (rng.uniform(-30, -8) / 20)
                        whole = np.zeros(N)
                        start = at - len(stem) // 2
                        whole[start:start + len(stem)] = stem * peak
                        mix += whole
                        clicks.append({"at": at, "peak": peak})
            scale = min(1.0, 0.98 / max(np.max(np.abs(mix)), 1e-12))
            mix *= scale
            speech *= scale
            hint = hint_envelope(N, hint_positions)
            name = f"{split}-{index:03d}"
            sf.write(ROOT / f"{name}-input.wav", np.float32(mix), SR, subtype="FLOAT")
            sf.write(ROOT / f"{name}-clean.wav", np.float32(speech), SR, subtype="FLOAT")
            sf.write(ROOT / f"{name}-hint.wav", np.float32(hint), SR, subtype="FLOAT")
            metadata["scenes"].append({
                "name": name, "split": split, "mode": mode,
                "clicks": clicks, "hintPositions": hint_positions,
                "speech": speech_files[index % len(speech_files)].name,
            })

    build("train", train_speech, train_stems, 100)
    build("val", val_speech, val_stems, 24)
    (ROOT / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(json.dumps({"root": str(ROOT), "train": 100, "val": 24, "trainStems": len(train_stems), "valStems": len(val_stems)}, indent=2))


if __name__ == "__main__":
    main()
