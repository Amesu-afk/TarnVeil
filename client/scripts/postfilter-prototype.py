"""Prototype a stationary-noise post-filter on top of the SmartNet output.

The filter is deliberately conservative: it estimates a slow noise floor from
the model output, applies a Wiener-like gain, and blends back to identity on
frames with high spectral flux (speech onsets and clicks).  It runs offline on
the existing corpus so the algorithm can be rejected before any client code is
touched.
"""
from __future__ import annotations

import argparse
import json
from collections import defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F

SAMPLE_RATE = 48_000
N_FFT = 960
WIN_LENGTH = 960
HOP = 480


@dataclass(frozen=True)
class PostFilterConfig:
    over_subtraction: float = 1.2
    noise_bias: float = 2.0
    noise_rise: float = 1.0005
    gain_floor_db: float = -9.0
    flux_tau: float = 1.2
    frequency_smoothing: bool = True
    temporal_attack: float = 0.55
    temporal_release: float = 0.92
    mask_aware: bool = True


def stft(wave: torch.Tensor) -> torch.Tensor:
    window = torch.hann_window(WIN_LENGTH, periodic=True, device=wave.device, dtype=wave.dtype)
    return torch.stft(
        wave,
        n_fft=N_FFT,
        hop_length=HOP,
        win_length=WIN_LENGTH,
        window=window,
        center=False,
        return_complex=True,
    )


def istft(spec: torch.Tensor, length: int) -> torch.Tensor:
    """Weighted overlap-add with an explicit window-square normaliser.

    torch.istft rejects the last partially covered frame with center=False on
    some lengths; this version is simple, exact for the analysis grid, and easy
    to port to the client later.
    """
    frames = spec.shape[1]
    total = (frames - 1) * HOP + WIN_LENGTH
    wave = torch.zeros(total, device=spec.device, dtype=spec.real.dtype)
    window_sum = torch.zeros(total, device=spec.device, dtype=spec.real.dtype)
    window = torch.hann_window(WIN_LENGTH, periodic=True, device=spec.device, dtype=spec.real.dtype)
    time_frames = torch.fft.irfft(spec, n=N_FFT, dim=0)[:WIN_LENGTH]
    for frame in range(frames):
        start = frame * HOP
        wave[start:start + WIN_LENGTH] += time_frames[:, frame] * window
        window_sum[start:start + WIN_LENGTH] += window * window
    wave = wave / window_sum.clamp_min(1e-8)
    return wave[:length]


def smooth_frequency(values: torch.Tensor) -> torch.Tensor:
    padded = F.pad(values, (0, 0, 1, 1))
    return 0.25 * padded[:-2] + 0.5 * padded[1:-1] + 0.25 * padded[2:]


def estimate_noise(power: torch.Tensor, rise: float) -> torch.Tensor:
    """Causal minimum tracker with a fast fall and a slow rise."""
    noise = torch.empty_like(power)
    previous = power[:, 0].clone()
    for frame in range(power.shape[1]):
        current = power[:, frame]
        previous = torch.where(current < previous, current, torch.minimum(current, previous * rise))
        noise[:, frame] = previous
    return noise


def postfilter(wave: np.ndarray, config: PostFilterConfig, reference: np.ndarray | None = None) -> np.ndarray:
    tensor = torch.from_numpy(np.asarray(wave, dtype=np.float32))
    if tensor.ndim != 1:
        raise ValueError("expected mono waveform")
    original_length = tensor.numel()
    padded_length = ((original_length + HOP - 1) // HOP) * HOP
    if padded_length > original_length:
        tensor = F.pad(tensor, (0, padded_length - original_length))
    spec = stft(tensor)
    power = spec.abs().square().clamp_min(1e-12)

    if config.mask_aware and reference is not None:
        # The model's own attenuation says how much of the input noise is left.
        # If it already removed a bin, its residual is small and the post-filter
        # stays out of the way; where the model passed noise through, the
        # residual estimate is large and the gain moves down.
        reference_tensor = torch.from_numpy(np.asarray(reference, dtype=np.float32))
        if reference_tensor.numel() < padded_length:
            reference_tensor = F.pad(reference_tensor, (0, padded_length - reference_tensor.numel()))
        else:
            reference_tensor = reference_tensor[:padded_length]
        reference_power = stft(reference_tensor).abs().square().clamp_min(1e-12)
        noise_in = estimate_noise(
            smooth_frequency(reference_power), config.noise_rise
        ) * config.noise_bias
        noise = (power / reference_power) * noise_in
    else:
        smoothed = smooth_frequency(power) if config.frequency_smoothing else power
        noise = estimate_noise(smoothed, config.noise_rise) * config.noise_bias

    snr = (power / (config.over_subtraction * noise).clamp_min(1e-12) - 1.0).clamp_min(0.0)
    gain = snr / (1.0 + snr)
    gain = gain.clamp_min(10.0 ** (config.gain_floor_db / 20.0))
    if config.frequency_smoothing:
        gain = smooth_frequency(gain)

    # High flux means a speech onset or a click. Move the gain back to one
    # there; a stationary fan or street does not produce that jump.
    log_power = torch.log(power + 1e-10)
    flux = torch.zeros(power.shape[1], device=power.device, dtype=power.dtype)
    flux[1:] = (log_power[:, 1:] - log_power[:, :-1]).clamp_min(0.0).mean(dim=0)
    stationarity = torch.exp(-flux / config.flux_tau).clamp(0.0, 1.0)
    gain = 1.0 - stationarity[None, :] * (1.0 - gain)

    smoothed_gain = torch.empty_like(gain)
    previous = gain[:, 0].clone()
    for frame in range(gain.shape[1]):
        current = gain[:, frame]
        coefficient = torch.where(
            current < previous,
            torch.full_like(current, config.temporal_attack),
            torch.full_like(current, config.temporal_release),
        )
        previous = coefficient * previous + (1.0 - coefficient) * current
        smoothed_gain[:, frame] = previous

    filtered = istft(spec * smoothed_gain, padded_length)
    return filtered[:original_length].detach().cpu().numpy().astype(np.float64)


def si_sdr(clean: np.ndarray, estimate: np.ndarray) -> float:
    error = estimate - clean
    return float(10.0 * np.log10(np.sum(clean * clean) / max(np.sum(error * error), 1e-20)))


def click_gain(production: np.ndarray, filtered: np.ndarray, clean: np.ndarray, hints: list[dict]) -> float | None:
    if not hints:
        return None
    values = []
    for hint in hints:
        at = int(hint["at"])
        lo, hi = max(0, at - 1440), min(len(clean), at + 1440)
        before = production[lo:hi] - clean[lo:hi]
        after = filtered[lo:hi] - clean[lo:hi]
        before_rms = float(np.sqrt(np.mean(before * before)) + 1e-12)
        after_rms = float(np.sqrt(np.mean(after * after)) + 1e-12)
        values.append(20.0 * np.log10(before_rms / after_rms))
    return float(np.median(values))


def read(path: Path) -> np.ndarray:
    wave, rate = sf.read(path, dtype="float64")
    if rate != SAMPLE_RATE:
        raise ValueError(f"{path}: expected {SAMPLE_RATE} Hz, got {rate}")
    return wave


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--corpus", default="output/transient-repair-20261106")
    parser.add_argument("--out", default="output/postfilter-prototype-20261106")
    parser.add_argument("--scenes", nargs="*", help="scene names; default: all corpus scenes")
    args = parser.parse_args()

    repo = Path(__file__).resolve().parents[2]
    corpus = (repo / args.corpus).resolve()
    out = (repo / args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    metadata = json.loads((corpus / "corpus.json").read_text(encoding="utf-8"))
    selected = set(args.scenes) if args.scenes else None
    scenes = [scene for scene in metadata["scenes"] if selected is None or scene["name"] in selected]

    configs = [
        PostFilterConfig(over_subtraction=1.0, gain_floor_db=-6.0, flux_tau=1.0),
        PostFilterConfig(over_subtraction=1.0, gain_floor_db=-9.0, flux_tau=1.0),
        PostFilterConfig(over_subtraction=1.2, gain_floor_db=-6.0, flux_tau=1.0),
        PostFilterConfig(over_subtraction=1.2, gain_floor_db=-9.0, flux_tau=1.0),
        PostFilterConfig(over_subtraction=1.5, gain_floor_db=-6.0, flux_tau=1.0),
        PostFilterConfig(over_subtraction=1.5, gain_floor_db=-9.0, flux_tau=1.0),
        PostFilterConfig(over_subtraction=1.2, gain_floor_db=-9.0, flux_tau=2.0),
        PostFilterConfig(over_subtraction=1.2, gain_floor_db=-12.0, flux_tau=1.0),
    ]

    results = []
    for config_index, config in enumerate(configs):
        groups: dict[str, list[float]] = defaultdict(list)
        click_values: list[float] = []
        clean_deltas: list[float] = []
        for scene in scenes:
            name = scene["name"]
            clean = read(corpus / f"{name}-clean.wav")
            production = read(corpus / f"{name}-model.wav")
            reference = read(corpus / f"{name}-input.wav")
            filtered = postfilter(production, config, reference)
            # The client applies its own makeup gain; compare at the same
            # output level so a broadband gain change is not scored as quality.
            scale = float(np.sqrt(np.mean(production * production)) / max(float(np.sqrt(np.mean(filtered * filtered))), 1e-12))
            filtered = filtered * scale
            delta = si_sdr(clean, filtered) - si_sdr(clean, production)
            group = f"{scene['kind']}|{scene['snrDb']}"
            groups[group].append(delta)
            if scene["kind"] == "clean":
                clean_deltas.append(delta)
            gain = click_gain(production, filtered, clean, scene.get("hints", []))
            if gain is not None:
                click_values.append(gain)
            if config_index == 0:
                sf.write(out / f"{name}-post.wav", filtered, SAMPLE_RATE, subtype="FLOAT")
        row = {
            "config": asdict(config),
            "groups": {group: round(float(np.median(values)), 3) for group, values in sorted(groups.items())},
            "cleanMedian": round(float(np.median(clean_deltas)), 3) if clean_deltas else None,
            "clickMedian": round(float(np.median(click_values)), 3) if click_values else None,
        }
        results.append(row)
        print(json.dumps(row, ensure_ascii=False))

    (out / "grid.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
