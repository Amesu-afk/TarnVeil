"""Build a listening page for the stationary-noise post-filter prototype."""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

REPO = Path(__file__).resolve().parents[2]
PROTOTYPE = REPO / "client" / "scripts" / "postfilter-prototype.py"
OUT = REPO / "output" / "postfilter-prototype-20261106"
LISTENING = OUT / "listening"
STAGE0 = REPO / "output" / "transient-repair-20261106"
QUIET = REPO / "output" / "voice-quiet-click-repair-20261021" / "development" / "click"

GENTLE = dict(over_subtraction=1.0, gain_floor_db=-6.0, flux_tau=1.0, mask_aware=False)
STRONG = dict(over_subtraction=1.5, gain_floor_db=-12.0, flux_tau=1.0, mask_aware=False)


def load_prototype():
    spec = importlib.util.spec_from_file_location("postfilter_prototype", PROTOTYPE)
    module = importlib.util.module_from_spec(spec)
    sys.modules["postfilter_prototype"] = module
    spec.loader.exec_module(module)
    return module


def read(path: Path) -> np.ndarray:
    wave, rate = sf.read(path, dtype="float64")
    if rate != 48_000:
        raise ValueError(f"{path}: expected 48 kHz, got {rate}")
    return wave


def add_track(scene: str, label: str, source: Path, clean: Path, module, rows: list[tuple[str, str]]) -> None:
    production = read(source)
    clean_wave = read(clean)
    for name, config in [("gentle", GENTLE), ("strong", STRONG)]:
        filtered = module.postfilter(production, module.PostFilterConfig(**config))
        scale = float(np.sqrt(np.mean(production * production)) / max(float(np.sqrt(np.mean(filtered * filtered))), 1e-12))
        sf.write(LISTENING / f"{scene}-{name}.wav", filtered * scale, 48_000, subtype="FLOAT")
    sf.write(LISTENING / f"{scene}-production.wav", production, 48_000, subtype="FLOAT")
    sf.write(LISTENING / f"{scene}-clean.wav", clean_wave, 48_000, subtype="FLOAT")
    rows.extend([("production", "v54-clicks-v1"), ("gentle", "Post-filter gentle"), ("strong", "Post-filter strong"), ("clean", "Чистая речь")])


def main() -> None:
    LISTENING.mkdir(parents=True, exist_ok=True)
    module = load_prototype()
    cases = {
        row["id"]: row
        for row in json.loads((QUIET / "cases.json").read_text(encoding="utf-8"))["cases"]
    }

    sections: list[tuple[str, str, str, list[tuple[str, str]]]] = []
    normal = [
        ("fan-n0-snr0-s0", "Вентилятор под речью, 0 dB"),
        ("street-n0-snr0-s0", "Улица (proxy), 0 dB"),
        ("breath-n0-snr0-s0", "Дыхание под речью, 0 dB"),
        ("keyboard-n0-snr0-s0", "Клавиатура под речью, 0 dB"),
        ("mouse-n0-snr0-s0", "Мышь под речью, 0 dB"),
        ("keyboard-sparse-l0-s0", "Громкие клики клавиатуры"),
        ("mouse-sparse-l0-s0", "Громкие клики мыши"),
        ("clean-00", "Чистая речь"),
    ]
    for scene, label in normal:
        tracks: list[tuple[str, str]] = []
        add_track(scene, label, STAGE0 / f"{scene}-model.wav", STAGE0 / f"{scene}-clean.wav", module, tracks)
        sections.append((scene, label, "Прототип применяется к output прода; уровень выровнен по production.", tracks))

    quiet_scene = "p268-mouse1-a18"
    tracks = []
    add_track(
        quiet_scene,
        "Тихая мышь под речью, −18 dB",
        QUIET / "quiet-repair1600" / f"{quiet_scene}.wav",
        Path(cases[quiet_scene]["target"]),
        module,
        tracks,
    )
    sections.append(
        (
            quiet_scene,
            "Тихая мышь под речью, −18 dB",
            "Проверка, что post-filter не возвращает клики в паузах.",
            tracks,
        )
    )

    rows: list[str] = []
    for index, (scene, label, note, tracks) in enumerate(sections):
        rows.append(f"  <section>\n    <h2>{label}</h2>\n    <p class=\"note\">{note}</p>\n")
        rows.append(
            f'    <audio id="a-{index}" controls preload="metadata"></audio>\n'
            f'    <div class="tracks" data-scene="{scene}" data-audio="a-{index}">\n'
        )
        for track, title in tracks:
            active = ' class="active"' if track == "production" else ""
            rows.append(f'      <button data-track="{track}"{active}>{title}</button>\n')
        rows.append("    </div>\n  </section>\n")

    html = (
        """<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Post-filter prototype: прослушивание</title>
<style>
  :root { color-scheme: dark; --bg:#16171c; --panel:#20232b; --text:#e9ecf5; --muted:#9aa3b5; --accent:#a998ff; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:16px/1.5 system-ui, "Segoe UI", sans-serif; }
  main { max-width:1000px; margin:0 auto; padding:32px 20px 64px; }
  h1 { font-size:clamp(24px,4vw,38px); margin:0 0 8px; }
  .lead { color:var(--muted); margin:0 0 28px; }
  section { background:var(--panel); border:1px solid #303440; border-radius:16px; padding:20px; margin:18px 0; }
  h2 { margin:0 0 4px; font-size:21px; }
  .note { color:var(--muted); margin:0 0 14px; }
  audio { width:100%; margin:10px 0 14px; }
  .tracks { display:flex; flex-wrap:wrap; gap:8px; }
  button { background:#2a2e39; color:var(--text); border:1px solid #3b4150; border-radius:10px; padding:9px 13px; font:inherit; cursor:pointer; }
  button:hover { border-color:var(--accent); }
  button.active { background:var(--accent); border-color:var(--accent); color:#17131f; font-weight:650; }
</style>
</head>
<body>
<main>
  <h1>Stationary-noise post-filter</h1>
  <p class="lead">Прототип поверх production output: minimum-statistics шумовой пол, Wiener-гейн и защита по spectral flux. Gentle — почти незаметный, strong — агрессивнее. Сравнивайте с v54-clicks-v1 и чистой речью.</p>

"""
        + "".join(rows)
        + """  <section>
    <h2>Граница</h2>
    <p class="note">Объективные метрики не показали выигрыша: даже oracle-гейн по магнитуде даёт около +0.02 dB на большинстве сцен, а на fan/street — минус. Остаточная ошибка модели в основном фазовая/неаддитивная, поэтому magnitude post-filter её не убирает. Страница нужна, чтобы проверить, слышно ли что-то субъективно.</p>
  </section>
</main>
<script>
  for (const group of document.querySelectorAll('.tracks')) {
    const audio = document.getElementById(group.dataset.audio)
    const scene = group.dataset.scene
    for (const button of group.querySelectorAll('button')) {
      button.addEventListener('click', () => {
        const wasPlaying = !audio.paused
        const time = audio.currentTime
        audio.src = `listening/${scene}-${button.dataset.track}.wav`
        audio.currentTime = time
        group.querySelectorAll('button').forEach(item => item.classList.toggle('active', item === button))
        if (wasPlaying) void audio.play()
      })
    }
    audio.src = `listening/${scene}-production.wav`
  }
</script>
</body>
</html>
"""
    )
    (OUT / "index.html").write_text(html, encoding="utf-8")
    print(f"written {OUT} with {len(list(LISTENING.iterdir()))} wav files")


if __name__ == "__main__":
    main()
