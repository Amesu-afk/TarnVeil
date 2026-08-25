"""Судить кандидата по понажатному подавлению, а не по training loss.

Отбор по лоссу в этом проекте закрыт: 2026-08-16 выяснилось, что лосс уводит прод вниз,
а «best» выбирался по полнополосной ошибке, тогда как щелчок слышен верхами. Поэтому
здесь каждый чекпойнт гоняется через ту же цепочку, что стоит на сайте и в приложении —
ClickSuppressorV2, затем модель, — и меряется тем же понажатным пиком остатка.

Сравнивать можно только с прогнанным здесь же прод-чекпойнтом: числа из отчёта рендера
получены через ONNX, а тут torch, и хотя `enhance_like_worker` совпадает с воркером до
−127 дБ, смешивать два источника в одной таблице незачем.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
import torch

import render_site_demo as demo

TRAINING_ROOT = Path(r"E:/TarnVeil_GTCRN_Training/smartnet")
sys.path.insert(0, str(TRAINING_ROOT))

from smartnet.analyse_click_response import load_model  # noqa: E402
from smartnet.render_real import enhance_like_worker, enhance_multires  # noqa: E402
from smartnet.render_samples import inverse_stft  # noqa: E402
from smartnet.train import stft as forward_stft  # noqa: E402

# Разрешение анализа - свойство ПРОГОНА, а не константа модуля. `analyse_click_response`
# держит 1024/960/480 на уровне файла, и модель, обученную на другом окне, такой тракт
# либо уронит, либо накормит не тем. Поэтому параметры берём из config.json рядом с
# чекпойнтом, а константы оставляем запасным вариантом для старых прогонов.
DEFAULT_AUDIO = {"n_fft": 1024, "win_length": 960, "hop": 480}


def audio_of(checkpoint: Path) -> dict:
    config = checkpoint.parent / "config.json"
    if not config.exists():
        return dict(DEFAULT_AUDIO)
    section = json.loads(config.read_text(encoding="utf-8")).get("audio", {})
    return {key: int(section.get(key, value)) for key, value in DEFAULT_AUDIO.items()}


def enhance_at(model, waves: torch.Tensor, device: torch.device, audio: dict) -> torch.Tensor:
    """enhance_like_worker, но на сетке кадров этого прогона."""
    if int(getattr(model.config, "subframes", 1)) > 1:
        return enhance_multires(model, waves, device)
    if audio == DEFAULT_AUDIO:
        return enhance_like_worker(model, waves, device)
    n_fft, hop, win = audio["n_fft"], audio["hop"], audio["win_length"]
    lag = n_fft - hop
    padding = torch.zeros(waves.shape[0], lag, dtype=waves.dtype)
    padded = torch.cat([padding, waves], dim=1).to(device)
    window = torch.hann_window(win, device=device)
    spectrum = forward_stft(padded, n_fft, hop, win, window)
    with torch.inference_mode():
        enhanced = model(spectrum, *model.initial_state(spectrum.shape[0], device))[0]
    waves_out = torch.stack(
        [inverse_stft(item.cpu(), n_fft, hop, win) for item in enhanced])
    return waves_out[:, lag:]


def build_clip(seed: int):
    length = round(demo.CLIP_SECONDS * demo.SAMPLE_RATE)
    source = demo.read_mono(demo.SPEECH_WAV)
    voiced = np.flatnonzero(np.abs(source) > 1e-6)
    core = source[voiced[0] : voiced[-1] + 1]
    start = round(demo.SPEECH_FROM_S * demo.SAMPLE_RATE)
    speech = core[start : start + length]
    speech = speech * (10.0 ** (demo.SPEECH_PEAK_DBFS / 20.0) / float(np.abs(speech).max()))
    clicks = demo.extract_clicks(demo.read_mono(demo.CLICKS_WAV))
    spoken = demo.phrases(speech)
    windows = demo.burst_windows(spoken, demo.CLIP_SECONDS)
    track, onsets = demo.build_click_track(clicks, windows, length, seed)
    peaks = [float(np.abs(piece).max()) for piece in clicks]
    track = track * (10.0 ** ((demo.SPEECH_PEAK_DBFS - demo.CLICK_BELOW_SPEECH_DB) / 20.0)
                     / float(np.median(peaks)))
    mixed = np.clip(speech + track, -0.999, 0.999)
    return speech, mixed, onsets


def score_outputs(speech: np.ndarray, mixed: np.ndarray, onsets: list[int],
                  after: np.ndarray, reference: np.ndarray) -> dict:
    """Score already rendered and input-aligned clean/mixed model outputs."""
    usable = min(speech.size, mixed.size, after.size, reference.size)
    residual_before = mixed[:usable] - speech[:usable]
    residual_after = after[:usable] - reference[:usable]

    pause: list[float] = []
    voiced: list[float] = []
    for onset in onsets:
        low, high = max(0, onset - 240), min(usable, onset + 4560)
        if high - low < 960:
            continue
        was = float(np.abs(residual_before[low:high]).max())
        now = float(np.abs(residual_after[low:high]).max())
        drop = 20.0 * math.log10(max(was, 1e-12) / max(now, 1e-12))
        loud = float(np.sqrt((speech[low:high] ** 2).mean())) > 10.0 ** (-50.0 / 20.0)
        (voiced if loud else pause).append(drop)

    # Сколько нажатий поверх речи всё ещё громче ОДНОВРЕМЕННОЙ речи в 2-4 кГц - той
    # единственной полосе, где по замеру 2026-08-21 щелчок реально торчит наружу.
    def band(x, low, high, lo=2000.0, hi=4000.0):
        size = 512
        window = np.hanning(size)
        freqs = np.fft.rfftfreq(size, 1.0 / demo.SAMPLE_RATE)
        selected = (freqs >= lo) & (freqs < hi)
        total, count = 0.0, 0
        for at in range(low, max(low + 1, high - size), size // 2):
            total += float(np.sum(np.abs(np.fft.rfft(x[at : at + size] * window)) ** 2 * selected))
            count += 1
        return math.sqrt(total / max(count, 1))

    sticking = 0
    for onset in onsets:
        low, high = max(0, onset - 240), min(usable, onset + 4560)
        if high - low < 960:
            continue
        if float(np.sqrt((speech[low:high] ** 2).mean())) <= 10.0 ** (-50.0 / 20.0):
            continue
        if band(residual_after, low, high) > band(reference[:usable], low, high):
            sticking += 1

    return {
        "в_паузе_дБ": round(float(np.median(pause)), 1) if pause else None,
        "поверх_речи_дБ": round(float(np.median(voiced)), 1) if voiced else None,
        "худшая_десятая_дБ": round(float(np.percentile(voiced, 10)), 1) if voiced else None,
        "торчит_наружу_нажатий": sticking,
        "из_нажатий_поверх_речи": len(voiced),
        "si_sdr_чистой_речи_дБ": round(demo.si_sdr(speech[:usable], reference[:usable]), 1),
    }


def render_outputs(model, device, mixed, suppressed_mixed, suppressed_speech,
                   audio: dict | None = None) -> tuple[np.ndarray, np.ndarray, int]:
    """Render clean/mixed paths and remove the model's measured causal delay."""
    with torch.inference_mode():
        waves = torch.from_numpy(np.stack([suppressed_speech, suppressed_mixed]).astype(np.float32))
        out = enhance_at(model, waves, device, audio or DEFAULT_AUDIO).numpy()
    reference, after = out[0], out[1]
    delay = demo.measured_delay(mixed, after)
    if delay > 0:
        after, reference = after[delay:], reference[delay:]
    return reference, after, delay


def score(model, device, speech, mixed, onsets, suppressed_mixed, suppressed_speech,
          audio: dict | None = None) -> dict:
    reference, after, _ = render_outputs(
        model, device, mixed, suppressed_mixed, suppressed_speech, audio)
    return score_outputs(speech, mixed, onsets, after, reference)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoints", nargs="+", required=True, help="метка=путь")
    parser.add_argument("--seed", type=int, default=20260821)
    parser.add_argument("--suppressor-mode", choices=("full", "quiet-only"), default="full")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()

    speech, mixed, onsets = build_clip(args.seed)
    # Подавитель не зависит от модели, поэтому гоняется один раз на оба входа.
    suppressed_mixed = demo.run_click_suppressor(mixed, None, mode=args.suppressor_mode)
    suppressed_speech = demo.run_click_suppressor(speech, None, mode=args.suppressor_mode)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    rows = []
    for pair in args.checkpoints:
        label, _, path = pair.partition("=")
        checkpoint = Path(path)
        if not checkpoint.exists():
            print(f"{label}: нет файла {checkpoint}")
            continue
        # Часть старых веток - другая архитектура (у deep filtering и подкадрового
        # состояние из трёх частей, а общий прогон ждёт двух). Такой чекпойнт просто
        # пропускаем: он требует своего тракта, а не общего.
        try:
            model = load_model(checkpoint.resolve(), device)
            row = score(model, device, speech, mixed, onsets, suppressed_mixed,
                        suppressed_speech, audio_of(checkpoint))
        except Exception as error:
            print(f"{label:28s} не идёт через общий тракт: {type(error).__name__}: {error}")
            continue
        row["чекпойнт"] = label
        row["режим_ClickSuppressorV2"] = args.suppressor_mode
        rows.append(row)
        print(f"{label:28s} готово")

    print()
    print(f"{'чекпойнт':28s}{'в паузе':>10}{'поверх речи':>14}{'худшая 10%':>13}"
          f"{'торчит':>9}{'SI-SDR речи':>13}")
    for row in rows:
        print(f"{row['чекпойнт']:28s}{row['в_паузе_дБ']:10.1f}{row['поверх_речи_дБ']:14.1f}"
              f"{row['худшая_десятая_дБ']:13.1f}"
              f"{row['торчит_наружу_нажатий']:5d}/{row['из_нажатий_поверх_речи']:<3d}"
              f"{row['si_sdr_чистой_речи_дБ']:13.1f}")

    out = args.output or Path(__file__).resolve().parent / "eval-checkpoints.json"
    out.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
