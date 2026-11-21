"""Control each isolated mechanical event relative to nearby clean speech.

This is a training-only operator. Events are identified in a noise-only source,
never inferred from a voice/noise mixture. Background is retained at its original
scale; continuous sources without isolated events fall back to the old sampler.
"""
import math
import numpy as np


def event_regions(noise, sample_rate=48000):
    audio = np.asarray(noise)
    if audio.ndim != 1 or not np.isfinite(audio).all():
        raise ValueError('Expected finite mono noise')
    if not len(audio):
        return []
    envelope = np.abs(audio)
    peak = float(envelope.max())
    if peak == 0:
        return []
    threshold = max(peak*.06, float(np.percentile(envelope, 50))*8)
    hot = np.flatnonzero(envelope >= threshold)
    if not len(hot):
        return []
    groups = np.split(hot, np.flatnonzero(np.diff(hot) > int(.005*sample_rate))+1)
    regions = []
    for group in groups:
        # Do not reinterpret a continuous noise bed as one click.
        if group[-1]-group[0] > int(.080*sample_rate):
            continue
        start, end = max(0, int(group[0]) - int(.002*sample_rate)), min(len(audio), int(group[-1])+int(.012*sample_rate)+1)
        if regions and start <= regions[-1][1]:
            regions[-1] = (regions[-1][0], max(end, regions[-1][1]))
        else:
            regions.append((start, end))
    return regions


def scale_event_ratios(noise, speech, rng, ratio_min_db=-28., ratio_max_db=-4., silent_peak_range=(.004, .08)):
    noise, speech = np.asarray(noise, dtype='float32'), np.asarray(speech, dtype='float32')
    if noise.shape != speech.shape or noise.ndim != 1 or not np.isfinite(speech).all():
        raise ValueError('Expected matching finite mono sources')
    if not all(math.isfinite(v) for v in [ratio_min_db,ratio_max_db]) or not -120<=ratio_min_db<=ratio_max_db<=24:
        raise ValueError('Invalid event ratio range')
    if not 0 < silent_peak_range[0] <= silent_peak_range[1]:
        raise ValueError('Invalid silence peak range')
    regions = event_regions(noise)
    result = noise.copy()
    rows = []
    voice_floor = max(float(np.max(abs(speech), initial=0))*.01, 1e-8)
    for start, end in regions:
        original = noise[start:end]
        peak_at = start+int(np.argmax(abs(original)))
        local_peak = float(np.max(abs(speech[max(0, peak_at-480):min(len(speech), peak_at+481)]), initial=0))
        noise_peak = float(np.max(abs(original)))
        if noise_peak == 0:
            continue
        voiced = local_peak > voice_floor
        requested_db = float(rng.uniform(ratio_min_db, ratio_max_db)) if voiced else None
        desired_peak = local_peak*10**(requested_db/20) if voiced else 10**float(rng.uniform(*np.log10(silent_peak_range)))
        # Fade changes near the boundary, not the main transient. Enforce the
        # requested peak after blending (tails can otherwise exceed the peak).
        weight = np.ones(end-start, dtype='float32')
        ramp = min(48, max(0, peak_at-start), max(0, end-peak_at-1))
        if ramp:
            fade = np.sin(np.linspace(0, np.pi/2, ramp, dtype='float32'))**2
            weight[:ramp], weight[-ramp:] = fade, fade[::-1]
        scaled = original*(1+weight*(desired_peak/noise_peak-1))
        scaled *= desired_peak/max(float(np.max(abs(scaled))), 1e-30)
        result[start:end] = scaled
        attained = float(np.max(abs(scaled)))
        rows.append({'start': start, 'end': end, 'peakAt': peak_at, 'voiced': voiced,
                     'requestedDB': requested_db, 'attainedDB': 20*math.log10(attained/local_peak) if voiced else None,
                     'speechPeak': local_peak, 'noisePeak': attained})
    return result, rows
