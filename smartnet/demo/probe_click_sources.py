"""Is the leak this keyboard, or is it the band the keyboard lives in?

The demo shows clicks surviving on top of speech, and the obvious next move is to
collect more keyboard recordings. That is only the right move if the model is worse
on keyboards it has never heard than on the ones it trained on. If a seen keyboard,
an unseen keyboard and an unseen mouse all leak by the same amount, the ceiling is
not coverage - it is that a keyboard click sits at 2-8 kHz, which is also where /s/
and /t/ live, and the model is not allowed to cut there.

Everything except the click source is held fixed: same speech, same placement, same
levels, same seed, same chain. The clean-speech pass is shared, so the only thing
that moves between rows is which recording the transients came from.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

import render_site_demo as demo

MECHANICAL = Path(r"E:/TarnVeil_GTCRN_Training/smartnet/data/mechanical48")

SOURCES: dict[str, tuple[str, list[Path]]] = {
    "своя клавиатура (демо)": ("не в обучении", [demo.CLICKS_WAV]),
    "своя клавиатура (08-18)": ("9 с в обучении", [demo.OWN48 / "2026-08-18" / "\u0449\u0435\u043b\u0447\u043a\u0438-\u043a\u043b\u0430\u0432\u0438\u0430\u0442\u0443\u0440\u0430.wav"]),
    "computer_keyboard train": ("виденные", sorted((MECHANICAL / "train" / "computer_keyboard").glob("*.wav"))),
    "computer_keyboard eval": ("невиденные", sorted((MECHANICAL / "eval" / "computer_keyboard").glob("*.wav"))),
    "clickety_clack eval": ("невиденные", sorted((MECHANICAL / "eval" / "clickety_clack").glob("*.wav"))),
    "typing eval": ("невиденные", sorted((MECHANICAL / "eval" / "typing").glob("*.wav"))),
    "mouse_click eval": ("невиденные, мышь", sorted((MECHANICAL / "eval" / "mouse_click").glob("*.wav"))),
    "своя мышь (session B)": ("не в обучении, мышь", [demo.OWN48 / "2026-08-18-session-b" / "session-b-\u043c\u044b\u0448\u044c.wav"]),
}

MAX_FILES = 24          # больше не нужно: нажатий и так набирается сотнями
BAND_EDGES = ((250, 1000), (1000, 2000), (2000, 4000), (4000, 8000), (8000, 16000))


def collect(paths: list[Path], limit: int) -> list[np.ndarray]:
    clicks: list[np.ndarray] = []
    for path in paths[:limit]:
        if not path.exists():
            continue
        try:
            samples = demo.read_mono(path)
        except SystemExit:
            continue        # не 48 кГц - такому файлу здесь не место
        clicks.extend(demo.extract_clicks(samples))
    return clicks


def band_ratio(before: np.ndarray, after: np.ndarray) -> list[float]:
    size = 2048
    window = np.hanning(size)
    freqs = np.fft.rfftfreq(size, 1.0 / demo.SAMPLE_RATE)
    acc_before = np.zeros(size // 2 + 1)
    acc_after = np.zeros(size // 2 + 1)
    for start in range(0, max(1, before.size - size), size // 2):
        acc_before += np.abs(np.fft.rfft(before[start : start + size] * window)) ** 2
        acc_after += np.abs(np.fft.rfft(after[start : start + size] * window)) ** 2
    out = []
    for low, high in BAND_EDGES:
        selected = (freqs >= low) & (freqs < high)
        out.append(10.0 * math.log10(
            max(acc_before[selected].sum(), 1e-30) / max(acc_after[selected].sum(), 1e-30)))
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=int, default=20260821)
    args = parser.parse_args()

    length = round(demo.CLIP_SECONDS * demo.SAMPLE_RATE)
    source = demo.read_mono(demo.SPEECH_WAV)
    voiced = np.flatnonzero(np.abs(source) > 1e-6)
    core = source[voiced[0] : voiced[-1] + 1]
    start = round(demo.SPEECH_FROM_S * demo.SAMPLE_RATE)
    speech = core[start : start + length]
    speech = speech * (10.0 ** (demo.SPEECH_PEAK_DBFS / 20.0) / float(np.abs(speech).max()))

    spoken = demo.phrases(speech)
    windows = demo.burst_windows(spoken, demo.CLIP_SECONDS)
    target_peak = demo.SPEECH_PEAK_DBFS - demo.CLICK_BELOW_SPEECH_DB

    reference_full = demo.run_worker_chain(demo.MODEL_ONNX, speech)
    delay = demo.measured_delay(speech, reference_full)
    reference = reference_full[delay:] if delay > 0 else reference_full

    rows = []
    for name, (note, paths) in SOURCES.items():
        clicks = collect(paths, MAX_FILES)
        if not clicks:
            print(f"{name}: нажатий не найдено, пропуск")
            continue
        track, onsets = demo.build_click_track(clicks, windows, length, args.seed)
        peaks = [float(np.abs(piece).max()) for piece in clicks]
        track = track * (10.0 ** (target_peak / 20.0) / float(np.median(peaks)))
        mixed = np.clip(speech + track, -0.999, 0.999)
        produced = demo.run_worker_chain(demo.MODEL_ONNX, mixed)
        after = produced[delay:] if delay > 0 else produced
        usable = min(speech.size, mixed.size, after.size, reference.size)
        residual_before = mixed[:usable] - speech[:usable]
        residual_after = after[:usable] - reference[:usable]

        drops = {"пауза": [], "речь": []}
        stack = {"пауза": ([], []), "речь": ([], [])}
        for onset in onsets:
            low, high = max(0, onset - 240), min(usable, onset + 4560)
            if high - low < 960:
                continue
            was = float(np.abs(residual_before[low:high]).max())
            now = float(np.abs(residual_after[low:high]).max())
            loud = float(np.sqrt((speech[low:high] ** 2).mean())) > 10.0 ** (-50.0 / 20.0)
            key = "речь" if loud else "пауза"
            drops[key].append(20.0 * math.log10(max(was, 1e-12) / max(now, 1e-12)))
            stack[key][0].append(residual_before[low:high])
            stack[key][1].append(residual_after[low:high])
        speech_bands = band_ratio(
            np.concatenate(stack["речь"][0]), np.concatenate(stack["речь"][1])
        ) if stack["речь"][0] else []
        rows.append({
            "источник": name,
            "статус": note,
            "нажатий_вырезано": len(clicks),
            "подавление_в_паузе_дБ": round(float(np.median(drops["пауза"])), 1) if drops["пауза"] else None,
            "подавление_на_речи_дБ": round(float(np.median(drops["речь"])), 1) if drops["речь"] else None,
            "на_речи_по_полосам_дБ": [round(v, 1) for v in speech_bands],
        })
        print(f"{name:26s} готово")

    print()
    header = f"{'источник':26s}{'статус':22s}{'нажатий':>8}{'в паузе':>9}{'на речи':>9}   " + \
        "".join(f"{low // 1000}-{high // 1000}к".rjust(8) for low, high in BAND_EDGES)
    print(header)
    for row in rows:
        line = (f"{row['источник']:26s}{row['статус']:22s}{row['нажатий_вырезано']:8d}"
                f"{row['подавление_в_паузе_дБ'] or 0:9.1f}{row['подавление_на_речи_дБ'] or 0:9.1f}   ")
        line += "".join(f"{v:8.1f}" for v in row["на_речи_по_полосам_дБ"])
        print(line)

    out = Path(__file__).resolve().parent / "probe-click-sources.json"
    out.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
