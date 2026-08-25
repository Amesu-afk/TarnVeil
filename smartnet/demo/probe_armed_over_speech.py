"""Помогает ли доверенный keydown поверх речи — с честным контролем.

Первый замер сказал «делает хуже», но он был поставлен неправильно: события шли
только в прогон со щелчками, а эталонный прогон чистой речи оставался невзведённым.
Подсказка меняет пороги акустического детектора (`ratio`, `crestLimit` при `hinted`),
поэтому в остаток `after − reference` попадала не только разница по щелчку, но и всё,
что взведённый детектор сделал с самой речью. Такой остаток растёт даже если щелчок
стал тише.

Здесь три варианта на одном и том же клипе:

  A  событий нет вовсе — то, что стоит на сайте сейчас
  B  события только в прогоне со щелчками — прежний, нечестный контроль
  C  события в ОБОИХ прогонах — состояние детектора одинаковое, различаются только
     щелчки, и остаток меряет наконец щелчок

Отдельно считается цена: что цепочка делает с чистой речью, когда её ведут теми же
событиями (C) против невзведённой (A). Если C выигрывает по щелчку и не проигрывает
по речи, вето над речью в `clickSuppressionV2.ts` стоит пересмотреть; если нет —
запись в коде верна и вопрос закрыт.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

import render_site_demo as demo


def suppression(residual_before: np.ndarray, residual_after: np.ndarray,
                speech: np.ndarray, onsets: list[int], usable: int) -> dict:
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
    return {
        "в_паузе": round(float(np.median(pause)), 1) if pause else None,
        "поверх_речи": round(float(np.median(voiced)), 1) if voiced else None,
        "поверх_речи_худшая_десятая": round(float(np.percentile(voiced, 10)), 1) if voiced else None,
        "нажатий": {"пауза": len(pause), "речь": len(voiced)},
    }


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

    clicks = demo.extract_clicks(demo.read_mono(demo.CLICKS_WAV))
    spoken = demo.phrases(speech)
    windows = demo.burst_windows(spoken, demo.CLIP_SECONDS)
    track, onsets = demo.build_click_track(clicks, windows, length, args.seed)
    peaks = [float(np.abs(piece).max()) for piece in clicks]
    target_peak = demo.SPEECH_PEAK_DBFS - demo.CLICK_BELOW_SPEECH_DB
    track = track * (10.0 ** (target_peak / 20.0) / float(np.median(peaks)))
    mixed = np.clip(speech + track, -0.999, 0.999)

    def chain(samples: np.ndarray, events: list[int] | None) -> np.ndarray:
        return demo.run_worker_chain(demo.MODEL_ONNX, demo.run_click_suppressor(samples, events))

    produced = chain(mixed, None)
    delay = demo.measured_delay(mixed, produced)

    variants = {
        "A: событий нет": (None, None),
        "B: события только в смеси": (onsets, None),
        "C: события в обоих прогонах": (onsets, onsets),
    }
    report = []
    for name, (mix_events, ref_events) in variants.items():
        after = chain(mixed, mix_events)
        reference = chain(speech, ref_events)
        after = after[delay:] if delay > 0 else after
        reference = reference[delay:] if delay > 0 else reference
        usable = min(speech.size, mixed.size, after.size, reference.size)
        row = suppression(
            mixed[:usable] - speech[:usable],
            after[:usable] - reference[:usable],
            speech[:usable], onsets, usable,
        )
        row["вариант"] = name
        # Цена: во что цепочка обошлась чистой речи. Здесь эталон сравнивается с
        # исходной речью, а не с другим эталоном, поэтому цифра честная для всех.
        row["si_sdr_чистой_речи"] = round(demo.si_sdr(speech[:usable], reference[:usable]), 1)
        report.append(row)
        print(f"{name:30s} готово")

    print()
    print(f"{'вариант':30s}{'в паузе':>10}{'поверх речи':>14}{'худшая десятая':>17}{'SI-SDR речи':>13}")
    for row in report:
        print(f"{row['вариант']:30s}{row['в_паузе']:10.1f}{row['поверх_речи']:14.1f}"
              f"{row['поверх_речи_худшая_десятая']:17.1f}{row['si_sdr_чистой_речи']:13.1f}")

    out = Path(__file__).resolve().parent / "probe-armed-over-speech.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
