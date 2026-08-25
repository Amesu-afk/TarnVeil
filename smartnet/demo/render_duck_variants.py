"""Варианты агрессивного дака по событию — на прослушивание, не на метрику.

Владелец послушал кандидатов и сказал: записи очень похожи, клава слышна везде во время
разговора. Это совпало с замерами (подавление поверх речи 5.5-7.6 дБ у всех, разница на
слух неразличима), и из этого следует неприятное: метрика, которую я оптимизировал весь
день, наказывает ровно то, что могло бы жалобу закрыть.

Вещательные де-кликеры не приглушают щелчок - они вырезают его вместе с куском
материала, потому что дырка в двадцать миллисекунд неслышна, а щелчок слышен. По пику
остатка и по SI-SDR это «хуже»: проверено, вариант с событиями над речью дал 4.6 дБ
против 6.9 и SI-SDR 12.8 против 18.2. На слух это может быть лучше, и судить об этом
цифрами нельзя.

Здесь события берутся ТОЧНЫМИ - мы сами их расставляли. В продукте такой источник есть:
браузер получает keydown раньше, чем звук доходит до воркера. То есть это не идеализация,
а верхняя граница того, что даёт уже доступный сигнал.

Дак ставится ДО модели, как `ClickSuppressorV2` в боевом графе. Для каждой настройки
пишутся две дорожки: смесь (слышно, исчез ли щелчок) и чистая речь через тот же дак
(слышно, во что это обошлось голосу). Вторая важнее первой.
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

# hold_ms - сколько держать дак после события; depth_db - насколько приглушить
# (None = до нуля); high_only - трогать ли только полосу выше 2 кГц.
# Владелец послушал первый набор: вариант «80 мс, только выше 2 кГц» ЕДИНСТВЕННЫЙ дал
# слышимое уменьшение клавы за весь день, но «рвёт хороший голос». Значит направление
# верное, а настройка слишком грубая. Здесь тот же приём смягчается по трём осям:
# глубина (полное молчание против частичного), длительность и граница полосы.
# Владелец послушал второй набор: «c лучше убирает клацанье, e вначале больше ловит
# клавы». Обе точки на границе 3 кГц; c глушит полностью и держит 80 мс, e - наполовину
# и 50, отсюда и разница. Значит держимся 3 кГц и полного молчания, а щадим по краям:
# длительностью, затухающим хвостом и отдельной, более мягкой полосой 2-3 кГц.
# Владелец выбрал `l`: выше 3 кГц полностью, 2-3 кГц на -12 дБ. Значит работает не
# «резать всё выше границы», а ГРАДАЦИЯ глубины по полосам. Здесь она уточняется:
# насколько глубоко держать середину, нужна ли третья полоса ниже, и не отпустить ли
# голос раньше, чем кончится звон клавиши.
# Владелец: «на p лучше голос, на q меньше звуков клавы». Это два края одной кривой:
# p глушит полностью 30 мс и дальше придерживает, q глушит полностью все 100. Значит
# нужна форма p с длиной q - полное молчание только на атаке и отпускании, дальше долго
# и вполсилы. Полосы у всех как у выбранного `l`.
# Владелец выбрал `w` (40 мс полного молчания выше 3 кГц, 2-3 кГц на -12 дБ, плавный
# возврат 110 мс) и отметил, что соседние варианты уже неразличимы. Настройка кончена.
#
# Здесь проверяется ЕДИНСТВЕННОЕ, что отделяет прототип от функции: попадание по времени.
# Всё, что слушалось до сих пор, стояло на ТОЧНЫХ позициях нажатий - я их сам расставлял.
# В браузере `keydown` приходит на главный поток раньше, чем звук доходит до воркера, и
# насколько раньше - зависит от машины и буферов захвата. Систематическую часть измеритель
# в `ClickSuppressorV2` учит сам, но учит он её на громких щелчках В ТИШИНЕ, а дак нужен
# поверх речи. Остаётся ошибка, и вопрос ровно в том, сколько от `w` она съедает.
#
# `shift_ms` - систематический промах (дак раньше/позже звука), `jitter_ms` - случайный
# разброс на каждое нажатие, `lead_ms` - насколько раньше открывать дак про запас.
VARIANTS = {
    "0-как-сейчас": None,
    "w-точно-по-времени": dict(hold_ms=40.0, depth_db=None, high_only=True, bands=[(3000.0, None), (2000.0, -12.0)], recover_ms=110.0),
    "w-промах-минус10мс": dict(hold_ms=40.0, depth_db=None, high_only=True, bands=[(3000.0, None), (2000.0, -12.0)], recover_ms=110.0, shift_ms=-10.0),
    "w-промах-плюс10мс": dict(hold_ms=40.0, depth_db=None, high_only=True, bands=[(3000.0, None), (2000.0, -12.0)], recover_ms=110.0, shift_ms=10.0),
    "w-промах-плюс20мс": dict(hold_ms=40.0, depth_db=None, high_only=True, bands=[(3000.0, None), (2000.0, -12.0)], recover_ms=110.0, shift_ms=20.0),
    "w-разброс-10мс": dict(hold_ms=40.0, depth_db=None, high_only=True, bands=[(3000.0, None), (2000.0, -12.0)], recover_ms=110.0, jitter_ms=10.0),
    "w-разброс-20мс": dict(hold_ms=40.0, depth_db=None, high_only=True, bands=[(3000.0, None), (2000.0, -12.0)], recover_ms=110.0, jitter_ms=20.0),
    # Плата за устойчивость: открывать дак заранее, чтобы промах не выпускал атаку.
    "w-запас-15мс-разброс-20мс": dict(hold_ms=40.0, depth_db=None, high_only=True, bands=[(3000.0, None), (2000.0, -12.0)], recover_ms=110.0, jitter_ms=20.0, lead_ms=15.0),
}

LEAD_MS = 2.0    # начать чуть раньше события: атака щелчка приходит до его пика
RAMP_MS = 3.0    # без скоса сам срез стал бы щелчком - это уже проверяли в подавителе
CROSSOVER_HZ = 2000.0


def lowpass(samples: np.ndarray, cutoff: float, order: int = 4) -> np.ndarray:
    """Однополюсный каскад вперёд-назад: нулевая фаза, без scipy."""
    coefficient = 1.0 - math.exp(-2.0 * math.pi * cutoff / demo.SAMPLE_RATE)
    value = samples.copy()
    for _ in range(order):
        forward = np.empty_like(value)
        state = 0.0
        for index in range(value.size):
            state += coefficient * (value[index] - state)
            forward[index] = state
        state = 0.0
        backward = np.empty_like(forward)
        for index in range(forward.size - 1, -1, -1):
            state += coefficient * (forward[index] - state)
            backward[index] = state
        value = backward
    return value


def envelope(length: int, onsets: list[int], hold_ms: float, depth_db: float | None,
             tail_ms: float = 0.0, tail_depth_db: float | None = None,
             recover_ms: float = 0.0) -> np.ndarray:
    """Ступенька: hold_ms на глубине depth_db, затем tail_ms на tail_depth_db.

    Щелчок затухает, а дак держит одну глубину всё время и потому забирает больше
    речи, чем нужно под конец. Хвост позволяет отпустить голос раньше, чем кончится
    звон клавиши.
    """
    gain = np.ones(length)
    floor = 0.0 if depth_db is None else 10.0 ** (depth_db / 20.0)
    lead = round(globals().get("_LEAD_OVERRIDE", LEAD_MS) / 1000.0 * demo.SAMPLE_RATE)
    hold = round(hold_ms / 1000.0 * demo.SAMPLE_RATE)
    ramp = round(RAMP_MS / 1000.0 * demo.SAMPLE_RATE)
    fall = 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, ramp)))     # 1 -> 0
    for onset in onsets:
        start = max(0, onset - lead)
        stop = min(length, start + hold)
        if stop <= start:
            continue
        piece = np.full(stop - start, floor)
        head = min(ramp, piece.size)
        piece[:head] = floor + (1.0 - floor) * fall[:head]
        tail = min(ramp, piece.size)
        piece[-tail:] = np.minimum(piece[-tail:], floor + (1.0 - floor) * fall[:tail][::-1])
        gain[start:stop] = np.minimum(gain[start:stop], piece)
        if tail_ms > 0.0:
            tail_floor = 0.0 if tail_depth_db is None else 10.0 ** (tail_depth_db / 20.0)
            tail_stop = min(length, stop + round(tail_ms / 1000.0 * demo.SAMPLE_RATE))
            if tail_stop > stop:
                shelf = np.full(tail_stop - stop, tail_floor)
                edge = min(ramp, shelf.size)
                shelf[-edge:] = tail_floor + (1.0 - tail_floor) * fall[:edge][::-1]
                gain[stop:tail_stop] = np.minimum(gain[stop:tail_stop], shelf)
            stop = tail_stop
        if recover_ms > 0.0:
            # Плавный возврат вместо ступеньки: щелчок затухает постепенно, и голос
            # логично отпускать так же. Ступенька на выходе сама слышна как призвук.
            span = round(recover_ms / 1000.0 * demo.SAMPLE_RATE)
            back = min(length, stop + span)
            if back > stop:
                curve = 0.5 * (1.0 - np.cos(np.linspace(0.0, math.pi, back - stop)))
                gain[stop:back] = np.minimum(gain[stop:back], floor + (1.0 - floor) * curve)
    return gain


def shift_onsets(onsets: list[int], shift_ms: float, jitter_ms: float,
                 seed: int) -> list[int]:
    """Куда на самом деле попадёт дак: систематический сдвиг плюс случайный разброс."""
    rng = np.random.default_rng(seed)
    shift = shift_ms / 1000.0 * demo.SAMPLE_RATE
    spread = rng.uniform(-jitter_ms, jitter_ms, len(onsets)) / 1000.0 * demo.SAMPLE_RATE
    return [max(0, int(round(at + shift + noise))) for at, noise in zip(onsets, spread)]


def duck(samples: np.ndarray, onsets: list[int], hold_ms: float,
         depth_db: float | None, high_only: bool,
         crossover_hz: float = CROSSOVER_HZ, tail_ms: float = 0.0,
         tail_depth_db: float | None = None, recover_ms: float = 0.0,
         bands: list[tuple[float, float | None]] | None = None,
         shift_ms: float = 0.0, jitter_ms: float = 0.0,
         lead_ms: float = LEAD_MS, seed: int = 7) -> np.ndarray:
    """Дак по полосам. `bands` - список (нижняя граница, глубина), сверху вниз.

    Одна глубина на всю полосу выше кроссовера оказалась грубее, чем нужно: владелец
    выбрал вариант, где выше 3 кГц режется полностью, а 2-3 кГц лишь придерживается.
    Щелчок сидит на 2-4 кГц, но там же согласные, и глубину стоит менять вместе с тем,
    насколько в полосе преобладает щелчок.
    """
    onsets = shift_onsets(onsets, shift_ms, jitter_ms, seed)
    hold_ms = hold_ms + max(0.0, lead_ms - LEAD_MS)   # запас открывается раньше, закрывается там же
    globals()["_LEAD_OVERRIDE"] = lead_ms
    if not high_only:
        return samples * envelope(samples.size, onsets, hold_ms, depth_db, tail_ms,
                                  tail_depth_db, recover_ms)
    if bands is None:
        bands = [(crossover_hz, depth_db)]
    result = lowpass(samples, min(edge for edge, _ in bands))
    previous = None
    for edge, depth in sorted(bands, key=lambda item: -item[0]):
        upper = samples if previous is None else lowpass(samples, previous)
        piece = upper - lowpass(samples, edge)
        result = result + piece * envelope(
            samples.size, onsets, hold_ms, depth, tail_ms, tail_depth_db, recover_ms)
        previous = edge
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--outdir", default=str(
        demo.REPO / "smartnet" / "listening" / "2026-08-22-дак-6-время"))
    parser.add_argument("--seed", type=int, default=20260821)
    args = parser.parse_args()

    speech, mixed, onsets = ev.build_clip(args.seed)
    outdir = Path(args.outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    sf.write(str(outdir / "0-вход-со-щелчками.wav"), mixed.astype(np.float32), demo.SAMPLE_RATE)
    sf.write(str(outdir / "0-идеал-чистая-речь.wav"), speech.astype(np.float32), demo.SAMPLE_RATE)

    # Огибающая для оракула: доля щелчка в общей энергии, сглаженная по 3 мс.
    track = mixed - speech
    smooth = round(0.003 * demo.SAMPLE_RATE)
    kernel = np.ones(smooth) / smooth
    click_energy = np.convolve(np.abs(track), kernel, mode="same")
    voice_energy = np.convolve(np.abs(speech), kernel, mode="same")
    oracle_gain = 1.0 - click_energy / (click_energy + voice_energy + 1e-9)

    report = []
    for name, settings in VARIANTS.items():
        if settings is None:
            fed_mixed, fed_speech = mixed, speech
        elif settings == "oracle_high":
            low_mixed, low_speech = lowpass(mixed, 2000.0), lowpass(speech, 2000.0)
            fed_mixed = low_mixed + (mixed - low_mixed) * oracle_gain
            fed_speech = low_speech + (speech - low_speech) * oracle_gain
        else:
            fed_mixed = duck(mixed, onsets, **settings)
            fed_speech = duck(speech, onsets, **settings)
        after = demo.run_worker_chain(
            demo.MODEL_ONNX, demo.run_click_suppressor(fed_mixed, None))
        reference = demo.run_worker_chain(
            demo.MODEL_ONNX, demo.run_click_suppressor(fed_speech, None))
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
        row = {
            "вариант": name,
            "остаток_поверх_речи_медиана_dBFS": round(float(np.median(peaks)), 1) if peaks else None,
            # Цена: во что дак обошёлся ЧИСТОЙ речи. Именно это и надо слушать.
            "si_sdr_чистой_речи_дБ": round(demo.si_sdr(speech[:usable], reference[:usable]), 1),
        }
        report.append(row)
        print(f"{name:26s} готово")

    print()
    print(f"{'вариант':26s}{'остаток поверх речи':>22}{'SI-SDR речи':>13}")
    for row in report:
        print(f"{row['вариант']:26s}{row['остаток_поверх_речи_медиана_dBFS']:22.1f}"
              f"{row['si_sdr_чистой_речи_дБ']:13.1f}")
    print(f"\nпапка: {outdir}")
    (Path(__file__).resolve().parent / "duck-variants.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
