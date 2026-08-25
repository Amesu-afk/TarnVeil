"""Measure the upper bound of switching v33 to v45 only around real click events.

This is deliberately not a production gate. It uses the synthetic scene's exact
click positions and its clean speech track, then crossfades between two independently
rendered full-chain outputs. If even this oracle cannot meet the promotion bars, a
learned gate or a dual-model browser implementation cannot rescue the approach.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

import eval_checkpoints as ev
import render_site_demo as demo


def voiced_onsets(speech: np.ndarray, onsets: list[int]) -> list[int]:
    result: list[int] = []
    for onset in onsets:
        low, high = max(0, onset - 240), min(speech.size, onset + 4560)
        if high - low < 960:
            continue
        level = float(np.sqrt((speech[low:high] ** 2).mean()))
        if level > 10.0 ** (-50.0 / 20.0):
            result.append(onset)
    return result


def event_mask(length: int, onsets: list[int], pre_ms: float,
               hold_ms: float, fade_ms: float) -> np.ndarray:
    """Return a max-combined linear crossfade envelope for exact event windows."""
    pre = round(pre_ms * demo.SAMPLE_RATE / 1000.0)
    hold = round(hold_ms * demo.SAMPLE_RATE / 1000.0)
    fade = max(1, round(fade_ms * demo.SAMPLE_RATE / 1000.0))
    mask = np.zeros(length, dtype=np.float32)
    for onset in onsets:
        plateau_start = onset - pre
        plateau_end = onset + hold
        start = max(0, plateau_start - fade)
        end = min(length, plateau_end + fade)
        if start >= end:
            continue
        local = np.ones(end - start, dtype=np.float32)
        attack_end = min(end, max(start, plateau_start))
        if attack_end > start:
            local[:attack_end - start] = np.linspace(
                0.0, 1.0, attack_end - start, endpoint=False, dtype=np.float32)
        release_start = min(end, max(start, plateau_end))
        if end > release_start:
            local[release_start - start:] = np.linspace(
                1.0, 0.0, end - release_start, endpoint=False, dtype=np.float32)
        mask[start:end] = np.maximum(mask[start:end], local)
    return mask


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--v33", type=Path, required=True)
    parser.add_argument("--v45", type=Path, required=True)
    parser.add_argument("--suppressor-mode", choices=("full", "quiet-only"), default="quiet-only")
    parser.add_argument("--seed", type=int, default=20260821)
    parser.add_argument("--pre-ms", type=float, default=5.0)
    parser.add_argument("--fade-ms", type=float, default=2.0)
    parser.add_argument("--hold-ms", type=float, nargs="+", default=(10, 20, 30, 50, 80, 120))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    speech, mixed, onsets = ev.build_clip(args.seed)
    suppressed_mixed = demo.run_click_suppressor(mixed, None, mode=args.suppressor_mode)
    suppressed_speech = demo.run_click_suppressor(speech, None, mode=args.suppressor_mode)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    rendered: dict[str, tuple[np.ndarray, np.ndarray, int]] = {}
    for label, checkpoint in (("v33_prod", args.v33), ("v45c_120k", args.v45)):
        model = ev.load_model(checkpoint.resolve(), device)
        rendered[label] = ev.render_outputs(
            model, device, mixed, suppressed_mixed, suppressed_speech, ev.audio_of(checkpoint))

    length = min(
        speech.size,
        mixed.size,
        *(wave.size for pair in rendered.values() for wave in pair[:2]),
    )
    exact_voiced = voiced_onsets(speech[:length], onsets)
    rows: list[dict] = []

    for label, (reference, after, delay) in rendered.items():
        row = ev.score_outputs(speech[:length], mixed[:length], onsets, after[:length], reference[:length])
        row.update({
            "вариант": label,
            "режим_ClickSuppressorV2": args.suppressor_mode,
            "задержка_модели_отсчётов": delay,
        })
        rows.append(row)

    v33_reference, v33_after, _ = rendered["v33_prod"]
    v45_reference, v45_after, _ = rendered["v45c_120k"]
    for hold_ms in args.hold_ms:
        mask = event_mask(length, exact_voiced, args.pre_ms, hold_ms, args.fade_ms)
        hybrid_after = v33_after[:length] + (v45_after[:length] - v33_after[:length]) * mask
        # Switch the counterfactual clean path too. This charges the oracle for
        # v45's voice change and for both crossfades instead of gifting it v33's
        # clean-speech score while selecting v45 only on the noisy path.
        hybrid_reference = (
            v33_reference[:length]
            + (v45_reference[:length] - v33_reference[:length]) * mask
        )
        row = ev.score_outputs(
            speech[:length], mixed[:length], onsets, hybrid_after, hybrid_reference)
        row.update({
            "вариант": f"oracle_{hold_ms:g}ms",
            "режим_ClickSuppressorV2": args.suppressor_mode,
            "окно_до_мс": args.pre_ms,
            "окно_после_мс": hold_ms,
            "crossfade_мс": args.fade_ms,
            "доля_v45": round(float(mask.mean()), 4),
            "точных_событий_поверх_речи": len(exact_voiced),
        })
        rows.append(row)

    args.output.write_text(
        json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"ClickSuppressorV2: {args.suppressor_mode}; voiced events: {len(exact_voiced)}")
    print(f"{'variant':20s}{'pause':>8}{'speech':>9}{'p10':>8}{'sticks':>9}{'SI-SDR':>9}{'v45':>8}")
    for row in rows:
        share = row.get("доля_v45", 1.0 if row["вариант"] == "v45c_120k" else 0.0)
        print(
            f"{row['вариант']:20s}{row['в_паузе_дБ']:8.1f}"
            f"{row['поверх_речи_дБ']:9.1f}{row['худшая_десятая_дБ']:8.1f}"
            f"{row['торчит_наружу_нажатий']:5d}/{row['из_нажатий_поверх_речи']:<3d}"
            f"{row['si_sdr_чистой_речи_дБ']:9.1f}{share:8.3f}"
        )


if __name__ == "__main__":
    main()
