"""Build the listening page for the clicks-v1 speech-guard fine-tunes."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DST = REPO / "output" / "smartnet-clicks-v1-finetune-20261106"
DST.mkdir(parents=True, exist_ok=True)

NORMAL = [
    ("keyboard-n0-snr0-s0", "Клавиатура под речью, 0 dB"),
    ("mouse-n0-snr0-s0", "Мышь под речью, 0 dB"),
    ("breath-n0-snr0-s0", "Дыхание под речью, 0 dB"),
    ("fan-n0-snr0-s0", "Вентилятор под речью, 0 dB"),
    ("street-n0-snr0-s0", "Улица (proxy), 0 dB"),
    ("keyboard-sparse-l0-s0", "Громкие клики клавиатуры"),
    ("mouse-sparse-l0-s0", "Громкие клики мыши"),
]
NORMAL_ROOT = REPO / "output" / "transient-repair-20261106"
NORMAL_TRACKS = [
    ("input", "Вход"),
    ("production", "v54-clicks-v1"),
    ("full", "Speech-guard full"),
    ("decoder", "Speech-guard decoder"),
    ("targeted", "Targeted distill"),
    ("clean", "Чистая речь"),
]
NORMAL_SUFFIX = {
    "input": "input",
    "production": "model",
    "full": "clicksguard",
    "decoder": "decoderguard",
    "targeted": "targeted",
    "clean": "clean",
}

QUIET = [
    ("clean-p268-a18", "Тихая чистая речь, −18 dB"),
    ("p268-mouse1-a18", "Тихая мышь под речью, −18 dB"),
    ("p269-mouse1-a18", "Тихая мышь под речью, −18 dB"),
]
QUIET_ROOT = REPO / "output" / "voice-quiet-click-repair-20261021" / "development" / "click"
QUIET_PRODUCTION = QUIET_ROOT / "quiet-repair1600"
QUIET_CANDIDATES = REPO / "output" / "voice-quiet-click-repair-v2-20261021"


def copy(src: Path, name: str) -> str:
    if not src.exists():
        raise SystemExit(f"missing source: {src}")
    shutil.copyfile(src, DST / name)
    return name


def main() -> None:
    cases = {row["id"]: row for row in json.loads((QUIET_ROOT / "cases.json").read_text(encoding="utf-8"))["cases"]}
    sections: list[tuple[str, str, str, list[tuple[str, str]]]] = []

    for scene, label in NORMAL:
        tracks = []
        for track, title in NORMAL_TRACKS:
            filename = f"{scene}-{track}.wav"
            copy(NORMAL_ROOT / f"{scene}-{NORMAL_SUFFIX[track]}.wav", filename)
            tracks.append((track, title))
        sections.append((scene, label, "", tracks))

    for scene, label in QUIET:
        case = cases[scene]
        tracks = []
        copy(Path(case["input"]), f"{scene}-input.wav")
        tracks.append(("input", "Вход"))
        copy(QUIET_PRODUCTION / f"{scene}.wav", f"{scene}-production.wav")
        tracks.append(("production", "v54-clicks-v1"))
        for track, folder, title in [
            ("full", "speechguard-clicks-v1", "Speech-guard full"),
            ("decoder", "decoder-guard", "Speech-guard decoder"),
            ("targeted", "targeted", "Targeted distill"),
        ]:
            copy(QUIET_CANDIDATES / folder / f"{scene}.wav", f"{scene}-{track}.wav")
            tracks.append((track, title))
        copy(Path(case["target"]), f"{scene}-clean.wav")
        tracks.append(("clean", "Чистая речь"))
        sections.append(
            (
                scene,
                label,
                "Тихий корпус: вход уже ослаблен на 18 dB, паузы дополнительно защищены.",
                tracks,
            )
        )

    rows: list[str] = []
    for index, (scene, label, note, tracks) in enumerate(sections):
        rows.append(f"  <section>\n    <h2>{label}</h2>\n")
        if note:
            rows.append(f'    <p class="note">{note}</p>\n')
        rows.append(
            f'    <audio id="a-{index}" controls preload="metadata"></audio>\n'
            f'    <div class="tracks" data-scene="{scene}" data-audio="a-{index}">\n'
        )
        for track, title in tracks:
            active = ' class="active"' if track == "input" else ""
            rows.append(f'      <button data-track="{track}"{active}>{title}</button>\n')
        rows.append("    </div>\n  </section>\n")

    html = (
        """<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>clicks-v1 fine-tune: прослушивание</title>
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
  <h1>clicks-v1 fine-tune</h1>
  <p class="lead">Точная production-база repair1600 (encoder-1600.pt). Full — сильнее всего улучшает нормальные сцены, но просаживает тихие клики. Decoder — компромисс. Targeted distill — почти без изменений и без регрессии. Слушайте, пожалуйста, в наушниках и сравнивайте с v54-clicks-v1.</p>

"""
        + "".join(rows)
        + """  <section>
    <h2>Что смотреть</h2>
    <p class="note">Full: нормальные сцены заметно чище, но в тихом корпусе клики в паузах возвращаются. Decoder: слабее улучшение, меньше регрессия. Targeted: метрики почти равны production. Ни один вариант пока не принят в прод.</p>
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
        audio.src = `${scene}-${button.dataset.track}.wav`
        audio.currentTime = time
        group.querySelectorAll('button').forEach(item => item.classList.toggle('active', item === button))
        if (wasPlaying) void audio.play()
      })
    }
    audio.src = `${scene}-input.wav`
  }
</script>
</body>
</html>
"""
    )
    (DST / "index.html").write_text(html, encoding="utf-8")
    print(f"written {DST} with {len(list(DST.iterdir()))} files")


if __name__ == "__main__":
    main()
