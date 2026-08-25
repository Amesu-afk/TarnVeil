"""Пороги акустического детектора НАД РЕЧЬЮ: их поставили осторожно, но не мерили.

Всё, что перебрано 2026-08-21 - данные, цель, размер, шесть механизмов, структура
памяти, структура свёрток, разрешение анализа, - упёрлось в 7 дБ поверх речи. Причина
общая: маска приглушает ячейку время-частота целиком, а под голосом щелчок с ним
перекрывается при любом разрешении.

`ClickSuppressorV2` этому потолку не подчиняется: он работает в области ОТСЧЁТОВ и
вырезает две миллисекунды, не трогая остальные восемнадцать. Над речью он почти
выключен четырьмя воротами - crest, отношение к фону, наклон и два вето по спектру и
переходам через ноль, - и все они выставлены по соображениям, а не по замеру.

Взведённую по keydown половину уже померили честным контролем: над речью она вредит.
Здесь - вторая, независимая половина, акустическая. Обучение не нужно: меняются числа,
всё остальное держится неизменным.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

import render_site_demo as demo
import eval_checkpoints as ev

# Ослабляем по одному, потом всё вместе: так видно, какие ворота держат, а какие нет.
SETTINGS: dict[str, dict[str, float]] = {
    "как сейчас": {},
    "crest 2.6 -> 2.2": {"CREST_SPEECH": 2.2},
    "crest 2.6 -> 2.0": {"CREST_SPEECH": 2.0},
    "отношение 2.5 -> 2.0": {"RATIO_SPEECH": 2.0},
    "наклон 0.65 -> 0.45": {"SLOPE_SPEECH": 0.45},
    "контраст 0.55 -> 0.30": {"SPEECH_CONTRAST": 0.30},
    "переходы 0.28 -> 0.18": {"SPEECH_CLICK_ZCR": 0.18},
    "всё мягче разом": {
        "CREST_SPEECH": 2.2, "RATIO_SPEECH": 2.0, "SLOPE_SPEECH": 0.45,
        "SPEECH_CONTRAST": 0.30, "SPEECH_CLICK_ZCR": 0.18,
    },
    "всё мягче, крайнее": {
        "CREST_SPEECH": 2.0, "RATIO_SPEECH": 1.7, "SLOPE_SPEECH": 0.35,
        "SPEECH_CONTRAST": 0.20, "SPEECH_CLICK_ZCR": 0.12,
    },
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", type=int, default=20260821)
    args = parser.parse_args()

    speech, mixed, onsets = ev.build_clip(args.seed)
    report = []
    for name, overrides in SETTINGS.items():
        # Подавитель гоняется по обоим входам с ОДНИМИ порогами, иначе разница по
        # порогам утекла бы в остаток и выдала себя за разницу по щелчку.
        after = demo.run_worker_chain(
            demo.MODEL_ONNX, demo.run_click_suppressor(mixed, None, overrides))
        reference = demo.run_worker_chain(
            demo.MODEL_ONNX, demo.run_click_suppressor(speech, None, overrides))
        delay = demo.measured_delay(mixed, after)
        if delay > 0:
            after, reference = after[delay:], reference[delay:]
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

        row = {
            "настройка": name,
            "пороги": overrides,
            "в_паузе_дБ": round(float(np.median(pause)), 1),
            "поверх_речи_дБ": round(float(np.median(voiced)), 1),
            "худшая_десятая_дБ": round(float(np.percentile(voiced, 10)), 1),
            # Цена: что цепочка сделала с чистой речью при ЭТИХ порогах.
            "si_sdr_чистой_речи_дБ": round(demo.si_sdr(speech[:usable], reference[:usable]), 1),
        }
        report.append(row)
        print(f"{name:24s} готово")

    print()
    print(f"{'настройка':24s}{'в паузе':>10}{'поверх речи':>14}{'худшая 10%':>13}{'SI-SDR речи':>13}")
    for row in report:
        print(f"{row['настройка']:24s}{row['в_паузе_дБ']:10.1f}{row['поверх_речи_дБ']:14.1f}"
              f"{row['худшая_десятая_дБ']:13.1f}{row['si_sdr_чистой_речи_дБ']:13.1f}")

    out = Path(__file__).resolve().parent / "probe-suppressor-thresholds.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
