"""Fixed high-band interpolation trial with externally supplied event times.

Research only: the event centers are unavailable source information, not a
deployable detector. Uses our existing short_ar_repair implementation. There is
no model training and no code from the referenced IPOL article.
"""
import numpy as np

from short_ar_repair import predictor, repair

RATE = 48000
CUTOFF = 4000
ORDER = 24
CONTEXT = 1920
CONTEXT_GAP = 24
HALF_HOLE = 48
EDGE = 8
VALIDATION_OFFSETS = (480, 960)
MAX_VALIDATION_NMSE = .5


def highpass(wave):
    x = np.asarray(wave, dtype='float64')
    w = 2*np.pi*CUTOFF/RATE
    c, s = np.cos(w), np.sin(w)
    alpha = s/np.sqrt(2)
    a0 = 1+alpha
    b0, b1, b2 = (1+c)/2/a0, -(1+c)/a0, (1+c)/2/a0
    a1, a2 = -2*c/a0, (1-alpha)/a0
    out = np.empty(len(x), dtype='float64')
    x1 = x2 = y1 = y2 = 0.
    for i, value in enumerate(x):
        y = b0*value+b1*x1+b2*x2-a1*y1-a2*y2
        out[i] = y
        x2, x1, y2, y1 = x1, value, y1, y
    return out


def boundaries(center):
    return center-HALF_HOLE, center+HALF_HOLE+1


def local_replacement(high, center):
    start, end = boundaries(center)
    context_end = start-CONTEXT_GAP
    # The existing solver's amplitude bound reads 48 samples past the hole.
    if context_end < CONTEXT or end+48 > len(high):
        return None
    a = predictor(high[context_end-CONTEXT:context_end], ORDER)
    if a[0] == 0:
        # A zero context has no learned spectral structure. The identity AR
        # polynomial supplies the same explicit least-energy fallback in both
        # noisy audio and the forced clean counterfactual.
        a = np.r_[1., np.zeros(ORDER)]
    left, right = start-48, end+48
    segment = high[left:right]
    width = end-start
    # Give the unchanged solver exactly this hole, bypassing its detector.
    plan = (48+3, a, np.ones(width-6), 1.)
    result, holes = repair(segment, [plan], threshold=0., max_hole=width)
    if holes != [(48, 48+width)]:
        raise RuntimeError('Solver did not reconstruct the declared interval')
    return result[48:48+width].astype('float64')


def analyze(wave, centers):
    x = np.asarray(wave, dtype='float32')
    if x.ndim != 1 or not np.isfinite(x).all():
        raise ValueError('Expected finite mono audio')
    centers = list(centers)
    if any(not isinstance(c, (int, np.integer)) for c in centers):
        raise ValueError('Event centers must be integer samples')
    if any(b-a <= 2*HALF_HOLE for a, b in zip(centers, centers[1:])):
        raise ValueError('Expected sorted nonoverlapping short holes')
    high = highpass(x)
    events = []
    for center in centers:
        replacement = local_replacement(high, center)
        if replacement is None:
            continue
        scores = []
        for offset in VALIDATION_OFFSETS:
            probe = center-offset
            predicted = local_replacement(high, probe)
            if predicted is None:
                scores.append(None)
                continue
            start, end = boundaries(probe)
            reference = high[start:end]
            scores.append(float(np.sum((predicted-reference)**2) /
                                max(float(np.dot(reference, reference)), 1e-30)))
        predictable = all(s is not None and s <= MAX_VALIDATION_NMSE for s in scores)
        events.append({'center': int(center), 'replacement': replacement,
                       'validationNMSE': scores, 'predictable': predictable})
    return high, events


def apply(wave, high, events, guarded=False, allowed_centers=None):
    x = np.asarray(wave, dtype='float32')
    if len(high) != len(x):
        raise ValueError('High-band size mismatch')
    output = x.copy()
    width = 2*HALF_HOLE+1
    window = np.ones(width)
    ramp = .5-.5*np.cos(np.pi*np.arange(EDGE)/(EDGE-1))
    window[:EDGE], window[-EDGE:] = ramp, ramp[::-1]
    changed = []
    for event in events:
        center = event['center']
        if guarded and not event['predictable']:
            continue
        if allowed_centers is not None and center not in allowed_centers:
            continue
        start, end = boundaries(center)
        output[start:end] = x[start:end]+window*(event['replacement']-high[start:end])
        changed.append(center)
    if not np.isfinite(output).all():
        raise RuntimeError('Interpolation produced nonfinite audio')
    return output, changed


def process(wave, centers, guarded=True):
    if not centers:
        return np.asarray(wave, dtype='float32').copy(), []
    high, events = analyze(wave, centers)
    return apply(wave, high, events, guarded=guarded)
