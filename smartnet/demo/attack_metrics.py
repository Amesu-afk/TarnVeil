"""Frozen attack proxies, not a psychoacoustic audibility estimator."""
import numpy as np


def event_attack(wave, centers, sample_rate=48000):
    wave = np.asarray(wave, dtype='float64')
    if wave.ndim != 1 or not np.isfinite(wave).all():
        raise ValueError('Expected finite mono audio')
    excluded = np.zeros(len(wave), dtype=bool)
    for at in centers:
        excluded[max(0, at-240):min(len(wave), at+2160)] = True
    rows = []
    for at in centers:
        start, end = max(0, at-240), min(len(wave), at+2160)
        event = wave[start:end]
        if len(event) < 96:
            continue
        peak, rms = float(np.max(abs(event))), float(np.sqrt(np.mean(event**2)))
        left, right = max(0, at-4800), min(len(wave), at+4800)
        background = []
        for pos in range(left, right-95, 48):
            if not excluded[pos:pos+96].any():
                background.append(float(np.sqrt(np.mean(wave[pos:pos+96]**2))))
        floor = max(peak*1e-9, 1e-15)
        reference = float(np.median(background)) if background else None
        rows.append({'center': int(at), 'windowSamples': len(event), 'backgroundWindows': len(background),
                     'prominenceDB': 20*float(np.log10(max(peak, floor)/max(reference, floor))) if reference is not None else None,
                     'crestDB': 20*float(np.log10(max(peak, floor)/max(rms, floor))),
                     'onsetSlew': float(np.max(abs(np.diff(event))))/max(peak, floor)})
    return rows


def median_attack(rows):
    return {key: float(np.median([r[key] for r in rows if r[key] is not None])) if any(r[key] is not None for r in rows) else None
            for key in ['prominenceDB', 'crestDB', 'onsetSlew']}


def spectral_profile(wave, sample_rate=48000):
    wave = np.asarray(wave, dtype='float64')
    spectrum = np.fft.rfft(wave)
    power = abs(spectrum)**2
    if len(power) > 1:
        power[1:-1] *= 2
    frequencies = np.fft.rfftfreq(len(wave), 1/sample_rate)
    total = max(float(power.sum()), 1e-30)
    return {'energy': float(np.dot(wave, wave)), 'peak': float(np.max(abs(wave))),
            'centroidHz': float(np.dot(frequencies, power)/total),
            'bandShare': {f'{low}-{high}': float(power[(frequencies >= low)&(frequencies < high)].sum()/total)
                          for low, high in [(0,2000),(2000,6000),(6000,12000),(12000,24001)]}}
