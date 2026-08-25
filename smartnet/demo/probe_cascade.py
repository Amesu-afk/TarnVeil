"""Есть ли смысл в двух разрешениях сразу — дешёвая проверка до того, как строить.

Три точки по разрешению показали размен: окно 10 мс даёт лучшее за день подавление в
паузах (50.6) и худшее поверх речи (4.1), окно 20 мс - наоборот (47.2 и 7.0). Отсюда
идея многоразрешающего тракта: пусть короткое окно локализует транзиент, длинное отделяет
его от голоса, а решения сводятся.

Построить это как следует - две модели, обученные вместе, и нетривиальное сведение, то
есть несколько дней. Но у нас УЖЕ обучены обе: `v33` на 20 мс и `v42` на 10 мс. Каскад
из них - не тот тракт, который стоило бы выкатывать (вторая ступень не видела выхода
первой при обучении), зато он отвечает на единственный вопрос, ради которого стоит
начинать работу: дополняют ли разрешения друг друга ХОТЬ СКОЛЬКО-НИБУДЬ.

Если каскад обходит одиночную модель поверх речи - идея живая и её стоит строить.
Если нет - она умирает за двадцать минут вместо нескольких дней.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

import render_site_demo as demo
import eval_checkpoints as ev


def measure(speech, mixed, onsets, after, reference) -> dict:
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
    return {
        "в_паузе_дБ": round(float(np.median(pause)), 1) if pause else None,
        "поверх_речи_дБ": round(float(np.median(voiced)), 1) if voiced else None,
        "худшая_десятая_дБ": round(float(np.percentile(voiced, 10)), 1) if voiced else None,
        "si_sdr_чистой_речи_дБ": round(demo.si_sdr(speech[:usable], reference[:usable]), 1),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--long", required=True, help="ONNX модели с окном 20 мс")
    parser.add_argument("--short", required=True, help="ONNX модели с окном 10 мс")
    parser.add_argument("--seed", type=int, default=20260821)
    args = parser.parse_args()

    long_model, short_model = Path(args.long), Path(args.short)
    speech, mixed, onsets = ev.build_clip(args.seed)
    suppressed = {
        "mixed": demo.run_click_suppressor(mixed, None),
        "speech": demo.run_click_suppressor(speech, None),
    }

    def through(models, source):
        signal = suppressed[source]
        for path in models:
            signal = demo.run_worker_chain(path, signal)
        return signal

    variants = {
        "только 20 мс (прод)": [long_model],
        "только 10 мс": [short_model],
        "каскад 20 -> 10": [long_model, short_model],
        "каскад 10 -> 20": [short_model, long_model],
    }
    report = []
    for name, models in variants.items():
        row = measure(speech, mixed, onsets, through(models, "mixed"), through(models, "speech"))
        row["вариант"] = name
        report.append(row)
        print(f"{name:22s} готово")

    print()
    print(f"{'вариант':22s}{'в паузе':>10}{'поверх речи':>14}{'худшая 10%':>13}{'SI-SDR речи':>13}")
    for row in report:
        print(f"{row['вариант']:22s}{row['в_паузе_дБ']:10.1f}{row['поверх_речи_дБ']:14.1f}"
              f"{row['худшая_десятая_дБ']:13.1f}{row['si_sdr_чистой_речи_дБ']:13.1f}")

    out = Path(__file__).resolve().parent / "probe-cascade.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
