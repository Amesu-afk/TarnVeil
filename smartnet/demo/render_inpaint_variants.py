"""Восстанавливать речь вместо приглушения — самая дешёвая проверка идеи.

Пятнадцать направлений упёрлись в 7 дБ поверх речи, и причина у всех одна: они
ВЫЧИТАЮТ. Под голосом щелчок занимает те же ячейки время-частота, что и речь, поэтому
убавить одно, не убавив другое, нельзя. Оракул, глушащий по настоящей огибающей щелчка
ровно настолько, насколько тот преобладает, даёт 0.3 дБ — вычитание исчерпано в
принципе, а не у нас.

Восстановление устроено иначе: повреждённые 20-30 мс выбрасываются целиком и рисуются
заново по контексту. Размена «щелчок против голоса» тут нет вовсе, потому что щелчок не
приглушается — его просто нет в куске, который мы нарисовали. Цена другая и честная:
кусок ВЫДУМАН.

Прежде чем учить для этого сеть, надо узнать, сколько даёт классика. В кодеках потерю
пакета закрывают повтором последнего периода основного тона, и никакой нейросети там
нет. Если такой заплаты хватает на слух — модель не нужна, всё делается в клиенте.

Тракт: заплата ставится ДО подавителя и модели, то есть щелчка они уже не видят.
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
import soundfile as sf

import render_site_demo as demo
import eval_checkpoints as ev

PITCH_MIN_HZ = 70.0
PITCH_MAX_HZ = 400.0
CONTEXT_MS = 40.0     # сколько прошлого смотрим, чтобы найти период
FADE_MS = 2.0         # склейка на краях: без неё сам стык звучит щелчком
VOICED_THRESHOLD = 0.35   # ниже этой корреляции считаем участок шумным


def pitch_period(context: np.ndarray) -> tuple[int, float]:
    """Период основного тона по автокорреляции и насколько уверенно он найден."""
    low = int(demo.SAMPLE_RATE / PITCH_MAX_HZ)
    high = min(int(demo.SAMPLE_RATE / PITCH_MIN_HZ), context.size - 1)
    if high <= low:
        return low, 0.0
    reference = context[-low:] if low < context.size else context
    best, score = low, 0.0
    energy = float(np.dot(reference, reference))
    for lag in range(low, high):
        piece = context[-(lag + reference.size) : -lag]
        if piece.size != reference.size:
            continue
        denominator = math.sqrt(max(energy * float(np.dot(piece, piece)), 1e-20))
        value = float(np.dot(reference, piece)) / denominator
        if value > score:
            best, score = lag, value
    return best, score


def fill_hole(samples: np.ndarray, start: int, length: int, decay_db: float,
              periods: int = 1, jitter: float = 0.0, noise_end: float = 0.0) -> None:
    """Заплата на месте.

    Владелец про повтор одного периода на 60 мс: «слишком электронный голос». Это
    подпись приёма, а не длины дырки: повтор одного и того же периода даёт идеально
    периодический сигнал, какого в живой речи не бывает. Лечится тремя способами, и
    все три тут параметрами: брать в повтор НЕСКОЛЬКО периодов (сохраняется
    естественная разница между ними), слегка гулять длиной периода, и по мере удаления
    от опоры подмешивать шум - чем дальше, тем меньше веры в периодичность.
    """
    context_length = round(CONTEXT_MS / 1000.0 * demo.SAMPLE_RATE)
    begin = max(0, start - context_length)
    context = samples[begin:start]
    if context.size < 64:
        return
    period, confidence = pitch_period(context)
    fade = round(FADE_MS / 1000.0 * demo.SAMPLE_RATE)
    total = length + fade
    rng = np.random.default_rng(start)
    patch = np.empty(total)

    if confidence >= VOICED_THRESHOLD and period * periods <= context.size:
        unit = context[-period * periods :].copy()
        at = 0
        while at < total:
            piece = unit
            if jitter > 0.0:
                # Гуляем длиной: тянем или жмём кусок на несколько процентов. Живой
                # основной тон и так не стоит на месте.
                scale = 1.0 + rng.uniform(-jitter, jitter)
                target = max(8, int(round(unit.size * scale)))
                piece = np.interp(np.linspace(0, unit.size - 1, target),
                                  np.arange(unit.size), unit)
            take = min(piece.size, total - at)
            patch[at : at + take] = piece[:take]
            at += take
    else:
        patch = rng.choice(context[-min(context.size, 480):], size=total, replace=True)

    if noise_end > 0.0:
        # К концу дырки уходим в шум той же окраски: периодичность там уже выдумка.
        noise = rng.choice(context[-min(context.size, 480):], size=total, replace=True)
        blend = np.linspace(0.0, noise_end, total)
        patch = patch * (1.0 - blend) + noise * blend

    ramp = np.linspace(0.0, decay_db, total)
    patch = patch * 10.0 ** (ramp / 20.0)
    stop = min(samples.size, start + length)
    samples[start:stop] = patch[: stop - start]
    tail = min(fade, samples.size - stop)
    if tail > 0:
        blend = np.linspace(0.0, 1.0, tail)
        samples[stop : stop + tail] = (
            patch[stop - start : stop - start + tail] * (1.0 - blend)
            + samples[stop : stop + tail] * blend)


def inpaint(samples: np.ndarray, onsets: list[int], hole_ms: float,
            lead_ms: float, decay_db: float, **rest) -> np.ndarray:
    out = samples.copy()
    lead = round(lead_ms / 1000.0 * demo.SAMPLE_RATE)
    length = round(hole_ms / 1000.0 * demo.SAMPLE_RATE)
    for onset in sorted(onsets):
        fill_hole(out, max(0, onset - lead), length, decay_db, **rest)
    return out


VARIANTS = {
    "0-как-сейчас": None,
    "e-эталон-60мс-один-период": dict(hole_ms=60.0, lead_ms=3.0, decay_db=-3.0),
    "f-60мс-три-периода": dict(hole_ms=60.0, lead_ms=3.0, decay_db=-3.0, periods=3),
    "g-60мс-три-периода-гуляние": dict(hole_ms=60.0, lead_ms=3.0, decay_db=-3.0,
                                       periods=3, jitter=0.04),
    "h-60мс-уход-в-шум": dict(hole_ms=60.0, lead_ms=3.0, decay_db=-3.0,
                              periods=2, jitter=0.03, noise_end=0.5),
    "i-60мс-всё-вместе": dict(hole_ms=60.0, lead_ms=3.0, decay_db=-8.0,
                              periods=3, jitter=0.04, noise_end=0.35),
    "j-40мс-всё-вместе": dict(hole_ms=40.0, lead_ms=3.0, decay_db=-6.0,
                              periods=3, jitter=0.04, noise_end=0.3),
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--outdir", default=str(
        demo.REPO / "smartnet" / "listening" / "2026-08-22-заплата-2"))
    parser.add_argument("--seed", type=int, default=20260821)
    args = parser.parse_args()

    speech, mixed, onsets = ev.build_clip(args.seed)
    outdir = Path(args.outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    sf.write(str(outdir / "0-вход-со-щелчками.wav"), mixed.astype(np.float32), demo.SAMPLE_RATE)
    sf.write(str(outdir / "0-идеал-чистая-речь.wav"), speech.astype(np.float32), demo.SAMPLE_RATE)

    report = []
    for name, settings in VARIANTS.items():
        fed_mixed = mixed if settings is None else inpaint(mixed, onsets, **settings)
        # Эталон - та же речь БЕЗ щелчков, но с теми же заплатами: иначе в остаток
        # попадёт не щелчок, а то, что заплата сделала с голосом.
        fed_speech = speech if settings is None else inpaint(speech, onsets, **settings)
        after = demo.run_worker_chain(demo.MODEL_ONNX, demo.run_click_suppressor(fed_mixed, None))
        reference = demo.run_worker_chain(demo.MODEL_ONNX, demo.run_click_suppressor(fed_speech, None))
        delay = demo.measured_delay(mixed, after)
        if delay > 0:
            after, reference = after[delay:], reference[delay:]
        usable = min(speech.size, after.size, reference.size)
        sf.write(str(outdir / f"{name}.wav"), after[:usable].astype(np.float32), demo.SAMPLE_RATE)
        sf.write(str(outdir / f"{name}-ГОЛОС-БЕЗ-ЩЕЛЧКОВ.wav"),
                 reference[:usable].astype(np.float32), demo.SAMPLE_RATE)

        residual = after[:usable] - reference[:usable]
        peaks = []
        for onset in onsets:
            low, high = max(0, onset - 240), min(usable, onset + 4560)
            if high - low < 960:
                continue
            if float(np.sqrt((speech[low:high] ** 2).mean())) <= 10.0 ** (-50.0 / 20.0):
                continue
            peaks.append(demo.db(np.abs(residual[low:high]).max()))
        report.append({
            "вариант": name,
            "остаток_поверх_речи_dBFS": round(float(np.median(peaks)), 1) if peaks else None,
            # Цена заплаты: насколько выдуманный кусок разошёлся с настоящей речью.
            "si_sdr_чистой_речи_дБ": round(demo.si_sdr(speech[:usable], reference[:usable]), 1),
        })
        print(f"{name:24s} готово")

    print()
    print(f"{'вариант':24s}{'остаток поверх речи':>22}{'SI-SDR речи':>13}")
    for row in report:
        print(f"{row['вариант']:24s}{row['остаток_поверх_речи_dBFS']:22.1f}"
              f"{row['si_sdr_чистой_речи_дБ']:13.1f}")
    print(f"\nпапка: {outdir}")
    (Path(__file__).resolve().parent / "inpaint-variants.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
