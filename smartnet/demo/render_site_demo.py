"""Build the three audio tracks that play on the public keyboard-noise demo page.

The previous demo audio was produced by a throwaway script that no longer exists,
against an offline chain that differs from the browser's by up to 12 dB, and with a
model that has since been replaced. All three faults have the same cure: render the
site's audio the way production actually renders it, from a script that lives in the
repository.

What makes this render trustworthy:

  chain   The .onnx the browser downloads is run frame by frame through the worker's
          own STFT - periodic 960-sample Hann centred in 1024, hop 480, causal
          overlap-add - and its 544-sample algorithmic delay is measured and removed
          so the three tracks line up sample-exact. The A/B player crossfades them
          live, so a track that is 11 ms late reads as a different click, not a
          quieter one.

  level   Speech and keyboard were recorded separately, so their ratio is a choice
          rather than a measurement - and a choice is exactly what a demo can lie
          with. It is taken from the owner's own control take, where speech and
          keyboard WERE recorded at once: there the median click peak sits about
          14 dB below the speech peak, and that offset is what is reproduced here.

  source  Speech is corpus material - a Russian public-domain reading from the
          M-AILABS set, redistributable with attribution, which the landing page
          carries. Picked by measurement, not by listening to a handful: of 391
          candidates only 125 keep a real noise floor, the rest are gated to
          digital silence in the pauses and would make a click demo out of a
          recording that has already had its quiet parts erased.
"""

from __future__ import annotations

import argparse
import json
import re
import math
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

SAMPLE_RATE = 48_000
N_FFT = 1024
WIN_LENGTH = 960
HOP = 480
BINS = N_FFT // 2 + 1

REPO = Path(__file__).resolve().parents[2]
OWN48 = Path(r"E:/TarnVeil_GTCRN_Training/data/own48")
CURATED = REPO / "smartnet" / "datasets" / "curated48"

# Чтение из общественного достояния, читает hajdurova. Отобран замером, а не на слух:
# 5 пауз по 330-850 мс, 78 % озвученных кадров, шумовой пол -78 dBFS (то есть пол
# НАСТОЯЩИЙ - у большинства файлов корпуса паузы сведены в цифровой ноль).
SPEECH_WAV = (CURATED / "extracted" / "datasets_fullband" / "clean_fullband"
              / "russian_speech" / "M-AILABS_Speech_Dataset" / "ru_RU_47hrs_48k"
              / "female" / "hajdurova" / "strashnaya_minuta" / "wavs"
              / "strashnaya_minuta_s000335_seg_0.wav")
SPEECH_CREDIT = "M-AILABS Speech Dataset, ru_RU, hajdurova / strashnaya_minuta"
CLICKS_WAV = OWN48 / "2026-08-18-session-b" / "session-b-\u043a\u043b\u0430\u0432\u0438\u0430\u0442\u0443\u0440\u0430.wav"
CONTROL_WAV = OWN48 / "2026-08-18" / "\u043a\u043e\u043d\u0442\u0440\u043e\u043b\u044c-\u043a\u043b\u0430\u0432\u0438\u0430\u0442\u0443\u0440\u0430.wav"
SMARTNET_TS = REPO / "client" / "src" / "lib" / "audio" / "smartnet.ts"
SMARTNET_OFFLINE = REPO / "client" / "scripts" / "smartnet-offline.mjs"


def production_model() -> Path:
    """Модель, которую качает браузер, — по имени из клиента, а не по имени тут.

    Чекпойнт меняется правкой одной строки в `smartnet.ts`; зашитое сюда имя
    означало бы, что сайт продолжает показывать предыдущую модель, и заметить это
    можно было бы только по числам, которых никто не сверяет.
    """
    match = re.search(r"^export const SMARTNET_MODEL = '([^']+)'$",
                      SMARTNET_TS.read_text(encoding="utf-8"), re.M)
    if not match:
        raise SystemExit("не нашёл SMARTNET_MODEL в client/src/lib/audio/smartnet.ts")
    return REPO / "client" / "smartnet-assets" / f"{match.group(1)}.onnx"


# Держится модулем, а не вызовом на месте: этим же путём пользуются пробы рядом
# (probe_click_sources, render_duck_variants и прочие), и им тоже нужен ТОТ чекпойнт,
# который сейчас у людей, а не тот, что был при их написании.
MODEL_ONNX = production_model()

# Отсчитывается от первого ненулевого отсчёта: у файлов корпуса края добиты нулями,
# и от начала файла то же окно уехало бы на другой текст.
SPEECH_FROM_S = 2.20
CLIP_SECONDS = 12.0

SPEECH_PEAK_DBFS = -6.0        # запас под щелчки сверху: сведение не должно клиппировать
CLICK_BELOW_SPEECH_DB = 14.2   # измерено в контрольной записи, см. calibrate_from_control()

# Очереди не прописаны руками, а выводятся из разбора фраз: щелчки обязаны попасть
# и на голос, и в тишину между репликами - подавление в этих двух случаях отличается
# на порядок, и демо, показывающее только одно из них, врёт. Руками расставленные
# времена ломаются молча, стоит поменять источник речи.
PAUSE_BURST = 4                # нажатий в паузу
SPEECH_BURST_EVERY_S = 1.5     # одна очередь на столько секунд речи
PAUSE_MARGIN_S = 0.06          # не подходить к краю паузы ближе этого
GAP_RANGE_S = (0.09, 0.17)     # измеренный интервал между нажатиями: медиана 0.16, p10 0.09

EVENT_LEAD_S = 0.005      # сколько взять до фронта, чтобы не срезать атаку
EVENT_TAIL_S = 0.090      # хвост нажатия вместе с отпусканием клавиши
EVENT_ISOLATION_S = 0.10  # сосед ближе этого - окно грязное, событие пропускаем


def db(value: float) -> float:
    return 20.0 * math.log10(max(float(value), 1e-12))


def read_mono(path: Path) -> np.ndarray:
    audio, rate = sf.read(str(path), dtype="float64", always_2d=True)
    if rate != SAMPLE_RATE:
        raise SystemExit(f"{path.name}: {rate} Hz, ожидается {SAMPLE_RATE}")
    return audio.mean(axis=1)


def high_band_energy(samples: np.ndarray, floor_hz: float = 6000.0) -> tuple[np.ndarray, int]:
    """Огибающая энергии выше 6 кГц - там щелчок есть, а голоса почти нет."""
    window = np.hanning(N_FFT)
    hop = 256
    count = max(0, (samples.size - N_FFT) // hop)
    freqs = np.fft.rfftfreq(N_FFT, 1.0 / SAMPLE_RATE)
    band = freqs >= floor_hz
    energy = np.empty(count)
    for index in range(count):
        chunk = samples[index * hop : index * hop + N_FFT] * window
        energy[index] = np.sum(np.abs(np.fft.rfft(chunk))[band] ** 2)
    return np.sqrt(energy), hop


def find_events(samples: np.ndarray, guard_s: float = 0.05) -> list[int]:
    energy, hop = high_band_energy(samples)
    if energy.size == 0:
        return []
    threshold = max(float(np.median(energy)) * 12.0, float(energy.max()) * 0.015)
    events: list[int] = []
    last = -(10 ** 9)
    for index in np.flatnonzero(energy > threshold):
        position = int(index) * hop
        if position - last > guard_s * SAMPLE_RATE:
            events.append(position)
        last = position
    return events


def extract_clicks(samples: np.ndarray) -> list[np.ndarray]:
    """Одиночные нажатия, вырезанные с фейдами, чтобы срез не звучал сам по себе."""
    events = find_events(samples)
    isolation = round(EVENT_ISOLATION_S * SAMPLE_RATE)
    lead = round(EVENT_LEAD_S * SAMPLE_RATE)
    tail = round(EVENT_TAIL_S * SAMPLE_RATE)
    clicks: list[np.ndarray] = []
    for index, position in enumerate(events):
        before = position - events[index - 1] if index else 10 ** 9
        after = events[index + 1] - position if index + 1 < len(events) else 10 ** 9
        if before < isolation or after < isolation:
            continue
        start, stop = position - lead, position + tail
        if start < 0 or stop > samples.size:
            continue
        piece = samples[start:stop].copy()
        rise = round(0.001 * SAMPLE_RATE)
        fall = round(0.015 * SAMPLE_RATE)
        piece[:rise] *= np.linspace(0.0, 1.0, rise)
        piece[-fall:] *= np.linspace(1.0, 0.0, fall)
        clicks.append(piece)
    return clicks


def calibrate_from_control() -> float:
    """На сколько дБ щелчки тише пика речи там, где их записывали одновременно."""
    control = read_mono(CONTROL_WAV)
    events = find_events(control)
    peaks = [
        db(np.abs(control[max(0, position - 480) : position + 2400]).max())
        for position in events
    ]
    return db(np.abs(control).max()) - float(np.median(peaks))


def phrases(samples: np.ndarray, block: int = 480) -> list[tuple[float, float]]:
    """Границы реплик по блочному RMS с гистерезисом, в секундах."""
    count = samples.size // block
    level = np.sqrt((samples[: count * block].reshape(count, block) ** 2).mean(axis=1))
    high, low = 10.0 ** (-48.0 / 20.0), 10.0 ** (-60.0 / 20.0)
    speaking = False
    start = 0
    found: list[tuple[int, int]] = []
    for index, value in enumerate(level):
        if not speaking and value > high:
            speaking, start = True, index
        # Пауза засчитывается, только если тишина держится четверть секунды: без
        # этого каждый смычный согласный резал бы реплику надвое.
        elif speaking and value < low and bool(np.all(level[index : index + 25] < low)):
            found.append((start, index))
            speaking = False
    if speaking:
        found.append((start, count))
    scale = block / SAMPLE_RATE
    return [(a * scale, b * scale) for a, b in found if b - a >= 15]


def burst_windows(spoken: list[tuple[float, float]], total_s: float) -> list[tuple[float, float, int]]:
    windows: list[tuple[float, float, int]] = []
    gap_starts = [0.0] + [end for _, end in spoken]
    gap_stops = [start for start, _ in spoken] + [total_s]
    for gap_start, gap_stop in zip(gap_starts, gap_stops):
        room = gap_stop - gap_start - 2 * PAUSE_MARGIN_S
        # Сколько влезет, но не больше PAUSE_BURST. Пропускать короткие паузы нельзя:
        # именно в тишине щелчок слышно лучше всего, и демо без них показывает
        # только тот случай, где модель работает хуже.
        keys = min(PAUSE_BURST, int(room / GAP_RANGE_S[0]) + 1)
        if keys >= 2:
            windows.append((gap_start + PAUSE_MARGIN_S, gap_stop - PAUSE_MARGIN_S, keys))
    for start, stop in spoken:
        count = max(1, round((stop - start) / SPEECH_BURST_EVERY_S))
        span = (stop - start) / count
        for index in range(count):
            # Очередь занимает примерно половину своего отрезка, остальное - пауза
            # между очередями: сплошная дробь по всей реплике не машинопись, а треск.
            head = start + index * span + span * 0.12
            keys = max(3, round(span * 0.5 / np.mean(GAP_RANGE_S)))
            windows.append((head, head + span * 0.5, int(keys)))
    return sorted(windows)


def build_click_track(
    clicks: list[np.ndarray], windows: list[tuple[float, float, int]], length: int, seed: int
) -> tuple[np.ndarray, list[int]]:
    rng = np.random.default_rng(seed)
    track = np.zeros(length)
    order = rng.permutation(len(clicks))
    taken = 0
    onsets: list[int] = []
    for start_s, stop_s, count in windows:
        # Внутри очереди интервалы неровные: ровная сетка слышна как машина, а не
        # как человек, и модель ловит период вместо транзиента.
        gaps = rng.uniform(0.9, 1.1, max(count - 1, 1))
        gaps = gaps / gaps.sum() * (stop_s - start_s)
        times = np.concatenate([[start_s], start_s + np.cumsum(gaps)])[:count]
        for moment in times:
            piece = clicks[int(order[taken % len(order)])]
            taken += 1
            at = round(moment * SAMPLE_RATE)
            stop = min(length, at + piece.size)
            if stop <= at:
                continue
            track[at:stop] += piece[: stop - at]
            onsets.append(at + round(EVENT_LEAD_S * SAMPLE_RATE))
    return track, onsets


def run_worker_chain(onnx_path: Path, samples: np.ndarray) -> np.ndarray:
    """Модель — тем же кодом, что стоит в браузере, а не его питоновским двойником.

    Двойник тут был и работал, пока модель оставалась «один граф на одной сетке
    кадров». С v54 это перестало быть правдой: модель смотрит на длинном окне,
    отвечает двумя короткими кадрами, и поверх её выхода стоит заимствование маски
    у соседнего подкадра. Переписать эту сборку на Python — ровно та ошибка, что
    уже стоила здесь нескольких дней (офлайновый тракт молча разошёлся с боевым
    на 12 дБ), поэтому гоняется `smartnet-offline.mjs`, который грузит НАСТОЯЩИЕ
    `smartnetDsp.ts` и `smartnetMaskLookahead.ts`.

    Сверено с прежним питоновским трактом на v33: расхождение −110 дБ, то есть
    разница только в округлении float32.
    """
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        source, target = work / "in.wav", work / "out.wav"
        sf.write(str(source), samples.astype(np.float32), SAMPLE_RATE)
        result = subprocess.run(
            ["node", str(SMARTNET_OFFLINE), str(source), str(target),
             "--model", onnx_path.stem],
            capture_output=True, text=True, encoding="utf-8")
        if result.returncode != 0:
            raise SystemExit("smartnet-offline.mjs упал:" + chr(10) + result.stderr)
        processed, rate = sf.read(str(target), dtype="float64", always_2d=False)
        if rate != SAMPLE_RATE:
            raise SystemExit(f"шумодав вернул {rate} Hz")
        return processed


def measured_delay(reference: np.ndarray, produced: np.ndarray) -> int:
    """Задержку не предполагаем, а меряем: молча ошибиться тут стоит целого демо."""
    length = min(reference.size, produced.size)
    search = 4096
    size = 1 << int(np.ceil(np.log2(length + search + 1)))
    correlation = np.fft.irfft(
        np.fft.rfft(reference[:length], size).conj() * np.fft.rfft(produced[:length], size),
        size,
    )
    window = np.concatenate([correlation[: search + 1], correlation[-search:]])
    peak = int(np.argmax(np.abs(window)))
    return peak if peak <= search else peak - window.size


def run_click_suppressor(samples: np.ndarray, onsets: list[int] | None,
                          overrides: dict[str, float] | None = None,
                          key_duck: bool = False,
                          mode: str = "full") -> np.ndarray:
    """ClickSuppressorV2 - ступень, которая в «Умном» стоит ПЕРЕД моделью всегда.

    Гоняется настоящий `clickSuppressionV2.ts` через Node, а не переписанный на
    Python двойник: двойник разошёлся бы с боевым тихо, а такое расхождение здесь
    уже стоило нескольких дней (12 дБ на сетке кадров).

    `onsets` - позиции доверенных нажатий. В браузере их приносит keydown; у записи
    их нет, поэтому для эталонной дорожки, где никто не печатал, передаётся None.
    """
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        source, target = work / "in.wav", work / "out.wav"
        sf.write(str(source), samples.astype(np.float32), SAMPLE_RATE)
        command = [
            "node", str(REPO / "client" / "scripts" / "click-suppressor-offline.mjs"),
            str(source), str(target), "--mode", mode,
        ]
        if onsets:
            events = work / "events.json"
            events.write_text(json.dumps(onsets), encoding="utf-8")
            command += ["--events", str(events)]
        if key_duck:
            command += ["--key-duck"]
        if overrides:
            command += ["--override",
                        ",".join(f"{name}={value}" for name, value in overrides.items())]
        result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
        if result.returncode != 0:
            raise SystemExit(f"click-suppressor-offline.mjs упал:\n{result.stderr}")
        processed, rate = sf.read(str(target), dtype="float64", always_2d=False)
        if rate != SAMPLE_RATE:
            raise SystemExit(f"подавитель вернул {rate} Hz")
        return processed


def si_sdr(reference: np.ndarray, estimate: np.ndarray) -> float:
    scale = float(np.dot(estimate, reference) / max(np.dot(reference, reference), 1e-12))
    target = scale * reference
    noise = estimate - target
    return 10.0 * math.log10(
        max(float(np.dot(target, target)), 1e-12) / max(float(np.dot(noise, noise)), 1e-12))


def frame_peaks(samples: np.ndarray, frame: int) -> np.ndarray:
    count = samples.size // frame
    return np.abs(samples[: count * frame].reshape(count, frame)).max(axis=1)


def frame_rms(samples: np.ndarray, frame: int) -> np.ndarray:
    count = samples.size // frame
    return np.sqrt((samples[: count * frame].reshape(count, frame) ** 2).mean(axis=1))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--outdir", default=str(REPO / "client" / "public" / "demo"))
    parser.add_argument("--wavdir", default="", help="куда положить WAV для прослушивания")
    parser.add_argument("--seed", type=int, default=20260821)
    parser.add_argument("--frame-ms", type=float, default=20.0)
    parser.add_argument("--no-click-suppressor", dest="click_suppressor", action="store_false",
                        help="только модель, без боевой ступени подавителя ударов")
    # По умолчанию keydown НЕ подаётся. Замерено на этом же клипе: с доверенными
    # событиями подавление в паузах падает с 47.2 до 45.8 дБ (в худшей десятой с 34.2
    # до 26.6), а поверх речи уходит в минус - подсказка ослабляет пороги
    # акустического детектора, и ремонт начинает срабатывать на самой речи. К тому же
    # демонстрация - это запись: клавиш при её прослушивании никто не нажимает.
    parser.add_argument("--trusted-events", dest="trusted_events", action="store_true",
                        help="подать keydown в подавитель, как у печатающего человека")
    args = parser.parse_args()

    length = round(CLIP_SECONDS * SAMPLE_RATE)
    source = read_mono(SPEECH_WAV)
    voiced = np.flatnonzero(np.abs(source) > 1e-6)
    if voiced.size == 0:
        raise SystemExit(f"{SPEECH_WAV.name}: пусто")
    core = source[voiced[0] : voiced[-1] + 1]
    start = round(SPEECH_FROM_S * SAMPLE_RATE)
    speech = core[start : start + length]
    if speech.size < length:
        raise SystemExit("речи не хватает на клип")
    speech = speech * (10.0 ** (SPEECH_PEAK_DBFS / 20.0) / float(np.abs(speech).max()))

    clicks = extract_clicks(read_mono(CLICKS_WAV))
    if not clicks:
        raise SystemExit("не найдено ни одного изолированного нажатия")
    spoken = phrases(speech)
    windows = burst_windows(spoken, CLIP_SECONDS)
    track, onsets = build_click_track(clicks, windows, length, args.seed)

    natural_offset = calibrate_from_control()
    target_peak = SPEECH_PEAK_DBFS - CLICK_BELOW_SPEECH_DB
    # Масштаб один на всю дорожку: собственная динамика машинописи - часть того,
    # как клавиатура звучит, и выравнивать её по щелчкам значит выдумывать звук.
    event_peaks = [float(np.abs(piece).max()) for piece in clicks]
    track = track * (10.0 ** (target_peak / 20.0) / float(np.median(event_peaks)))

    ideal = speech
    before = np.clip(speech + track, -0.999, 0.999)

    # Боевой порядок: подавитель ударов, потом модель. Демо, где стоит одна модель,
    # показывает продукт хуже, чем он есть, - «Умное» держит ClickSuppressorV2
    # включённым всегда и ставит его до шумодава (audioTuning.ts).
    if args.click_suppressor:
        # Доверенные события идут только на дорожку, где печатали: у эталона клавиш
        # не нажимали, значит и keydown браузеру взяться неоткуда.
        model_input = run_click_suppressor(before, onsets if args.trusted_events else None)
        model_reference_input = run_click_suppressor(ideal, None)
    else:
        model_input, model_reference_input = before, ideal

    produced = run_worker_chain(MODEL_ONNX, model_input)
    delay = measured_delay(before[: SAMPLE_RATE * 8], produced[: SAMPLE_RATE * 8])
    after = produced[delay:] if delay > 0 else produced
    # Чистую речь гоняем через ту же цепочку не ради дорожки, а ради метрики: то,
    # что осталось от щелчка поверх голоса, - это разница ДВУХ выходов цепочки.
    # Сравнивать абсолютный пик кадра бессмысленно, там всегда громче речь, и
    # строка «щелчки поверх речи» в прежней таблице мерила именно её.
    reference = run_worker_chain(MODEL_ONNX, model_reference_input)
    reference = reference[delay:] if delay > 0 else reference
    usable = min(ideal.size, before.size, after.size, reference.size)
    ideal, before, after = ideal[:usable], before[:usable], after[:usable]
    reference = reference[:usable]

    frame = round(args.frame_ms / 1000.0 * SAMPLE_RATE)
    frames = usable // frame
    # Кадр щелчка - это его атака и ближайшие 95 мс, как в mouse_benchmark, а не
    # всякий кадр, где от нажатия ещё что-то осталось. Иначе большинство кадров в
    # маске - тихий хвост, где остаток меряет уже не щелчок, а разницу двух
    # прогонов модели по речи, и медиана уходит в минус: «стало громче».
    click_present = np.zeros(frames, dtype=bool)
    for onset in onsets:
        first = max(0, (onset - 240) // frame)
        last = min(frames, (onset + 4560) // frame + 1)
        click_present[first:last] = True
    voice_present = frame_rms(ideal, frame) > 10.0 ** (-50.0 / 20.0)

    # Щелчок меряется ПОНАЖАТНО, а не покадрово. Покадровая маска на 4/5 состоит из
    # тихого хвоста, где остаток - уже не щелчок, а разница двух прогонов модели по
    # речи; медиана по кадрам из-за этого показывала «стало громче на 2.9 дБ», хотя
    # атаки давят на 4-5 дБ. Понажатный пик - это `click_peak_suppression_db` из
    # mouse_benchmark, то есть та же величина, которой меряются модели.
    residual_before = before - ideal
    residual_after = after - reference
    in_pause: list[tuple[float, float]] = []
    on_speech: list[tuple[float, float]] = []
    for onset in onsets:
        low, high = max(0, onset - 240), min(usable, onset + 4560)
        if high - low < frame:
            continue
        was = float(np.abs(residual_before[low:high]).max())
        now = float(np.abs(residual_after[low:high]).max())
        voiced_here = float(np.sqrt((ideal[low:high] ** 2).mean())) > 10.0 ** (-50.0 / 20.0)
        (on_speech if voiced_here else in_pause).append((was, now))

    report = {
        "модель": MODEL_ONNX.name,
        "речь": {
            "файл": SPEECH_WAV.name,
            "источник": SPEECH_CREDIT,
            "от_с": SPEECH_FROM_S,
            "длина_с": CLIP_SECONDS,
            "реплик": len(spoken),
            "пауз_под_щелчки": len(windows) - sum(1 for w in windows if any(
                a <= w[0] < b for a, b in spoken)),
        },
        "щелчки": {
            "файл": CLICKS_WAV.name,
            "нажатий_вырезано": len(clicks),
            "очередей": len(windows),
            "размещено": len(onsets),
        },
        "калибровка": {
            "измерено_в_контроле_дБ": round(natural_offset, 1),
            "применено_дБ": CLICK_BELOW_SPEECH_DB,
            "пик_речи_dBFS": SPEECH_PEAK_DBFS,
            "медианный_пик_щелчка_dBFS": round(target_peak, 1),
        },
        "тракт": ("ClickSuppressorV2 + модель" if args.click_suppressor else "только модель")
                 + (", с keydown" if args.click_suppressor and args.trusted_events else ""),
        "задержка_тракта_отсчётов": delay,
        "кадр_мс": args.frame_ms,
        "уровни": {},
    }
    for name, events in (("щелчки в паузах", in_pause), ("щелчки поверх речи", on_speech)):
        if not events:
            continue
        left = np.array([was for was, _ in events])
        right = np.array([now for _, now in events])
        drop = 20.0 * np.log10(left / np.maximum(right, 1e-12))
        # Уровни даём только по медианному нажатию: у 10-го процентиля уровня и
        # 10-го процентиля подавления разные нажатия, и рядом в одной строке они
        # читались бы как одно и то же измерение. Худшая десятая - только подавление.
        report["уровни"][name] = {
            "нажатий": len(events),
            "медиана": {
                "без_обработки_dBFS": round(db(np.median(left)), 1),
                "после_dBFS": round(db(np.median(right)), 1),
                "подавление_дБ": round(float(np.median(drop)), 1),
            },
            "подавление_худшей_десятой_дБ": round(float(np.percentile(drop, 10.0)), 1),
        }

    speech_mask = ~click_present & voice_present
    if speech_mask.any():
        peaks_before = frame_peaks(before, frame)[: speech_mask.size][speech_mask]
        peaks_after = frame_peaks(after, frame)[: speech_mask.size][speech_mask]
        report["уровни"]["речь без щелчков"] = {
            "кадров": int(speech_mask.sum()),
            "медиана": {
                "без_обработки_dBFS": round(db(np.median(peaks_before)), 1),
                "после_dBFS": round(db(np.median(peaks_after)), 1),
                "подавление_дБ": round(db(np.median(peaks_before)) - db(np.median(peaks_after)), 1),
            },
        }

    # Отдельно - вторая половина сделки: что модель делает с голосом. Строка таблицы
    # про речь смотрит на пик кадра, а слышен средний уровень, поэтому он тут же.
    quiet = ~click_present & voice_present
    speech_before = frame_rms(before, frame)[: quiet.size][quiet]
    speech_after = frame_rms(after, frame)[: quiet.size][quiet]
    report["речь_под_обработкой"] = {
        "средний_сдвиг_дБ": round(
            db(np.sqrt((speech_after ** 2).mean())) - db(np.sqrt((speech_before ** 2).mean())), 2),
        "медиана_покадрового_сдвига_дБ": round(
            float(np.median(20.0 * np.log10(speech_after / np.maximum(speech_before, 1e-12)))), 2),
        "si_sdr_чистой_речи_дБ": round(si_sdr(ideal, reference), 1),
    }

    outdir = Path(args.outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    tracks = {"before": before, "after": after, "ideal": ideal}
    written = {}
    for name, wave in tracks.items():
        # 0.0 - лучшее качество, 1.0 - меньший файл. Проверено round-trip'ом: даже
        # на 58 кбит/с кодек НЕ поднимает подавленные кадры (сдвиг 0.3 дБ и вниз),
        # так что уровень выбран по слышимости речи, а не ради сохранности цифр.
        for suffix, level, kwargs in (
            ("opus", 0.6, dict(format="OGG", subtype="OPUS")),
            ("mp3", 0.2, dict(format="MP3", subtype="MPEG_LAYER_III")),
        ):
            path = outdir / f"keyboard-click-{name}.{suffix}"
            sf.write(str(path), wave.astype(np.float32), SAMPLE_RATE,
                     compression_level=level, **kwargs)
            written[path.name] = path.stat().st_size
    report["файлы"] = written

    if args.wavdir:
        wavdir = Path(args.wavdir)
        wavdir.mkdir(parents=True, exist_ok=True)
        # reference на сайт не идёт, но без него не услышать, что модель делает с
        # голосом отдельно от щелчков - а именно этим за подавление и платят.
        for name, wave in {**tracks, "reference": reference}.items():
            sf.write(str(wavdir / f"{name}.wav"), wave.astype(np.float32), SAMPLE_RATE)

    # Отчёт кладём рядом со скриптом, а не в outdir: всё, что попадает в
    # client/public, уезжает на сайт, и внутренняя телеметрия там ни к чему.
    (Path(__file__).resolve().parent / "render-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
