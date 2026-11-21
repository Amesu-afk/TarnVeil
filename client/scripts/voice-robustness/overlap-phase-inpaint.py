"""Raw acoustic transient locator, complex continuity repair of enhanced audio.

No event positions, input actions, targets or speaker identity at inference.
This is a fixed hypothesis to be rejected if clean consonants are damaged.
"""
import numpy as np

PARAMETERS = dict(rate=48000, size=512, hop=120, context=[3, 4, 5, 6, 7],
                  rawRatio=4., rawBroadbandFraction=.4, lowestHz=700.,
                  enhancedRatio=2., repairFraction=.75, futureSamples=7*120+512)

def process(raw, enhanced):
    p = PARAMETERS
    size, hop = p['size'], p['hop']
    assert len(raw) == len(enhanced)
    win = np.sqrt(np.hanning(size+1)[:-1])
    x, y = (np.pad(np.asarray(v, dtype='float64'), (size, size+hop)) for v in [raw, enhanced])
    starts = np.arange(0, len(x)-size+1, hop)
    fft = lambda a: np.fft.rfft(np.stack([a[i:i+size]*win for i in starts]))
    X, Y = fft(x), fft(y)
    mag, outmag = abs(X), abs(Y)
    delta = np.zeros_like(Y)
    bands = np.fft.rfftfreq(size, 1/p['rate']) >= p['lowestHz']
    offsets = np.array(p['context'])
    events = []
    for i in range(7, len(starts)-7):
        support = np.maximum(np.median(mag[i-offsets], axis=0), np.median(mag[i+offsets], axis=0))
        relevant = bands & (mag[i] > .03*np.max(mag[i, bands], initial=0))
        burst = mag[i] > p['rawRatio']*np.maximum(support, 1e-20)
        fraction = np.sum(relevant & burst)/max(1, np.sum(relevant))
        if fraction < p['rawBroadbandFraction']:
            continue
        model_support = np.maximum(np.median(outmag[i-offsets], axis=0), np.median(outmag[i+offsets], axis=0))
        repair = bands & burst & (outmag[i] > p['enhancedRatio']*np.maximum(model_support, 1e-20))
        if not np.any(repair):
            continue
        # Extrapolate phase from each side into the damaged frame. Persistent
        # voiced bins keep support and are excluded rather than broadband-ducked.
        left = Y[i-4]*np.exp(4j*np.angle(Y[i-4]*np.conj(Y[i-5])))
        right = Y[i+4]*np.exp(-4j*np.angle(Y[i+5]*np.conj(Y[i+4])))
        prediction = (left+right)*.5
        prediction *= np.minimum(1, outmag[i]/np.maximum(abs(prediction), 1e-20))
        delta[i, repair] = p['repairFraction']*(prediction[repair]-Y[i, repair])
        events.append(dict(centerSample=int(starts[i]+size//2-size), bins=int(np.sum(repair)), rawFraction=float(fraction)))
    correction, norm = np.zeros(len(y)), np.zeros(len(y))
    for start, patch in zip(starts, np.fft.irfft(delta, n=size)):
        correction[start:start+size] += patch*win
        norm[start:start+size] += win*win
    out = (np.asarray(enhanced)+(correction/np.maximum(norm, 1e-15))[size:size+len(enhanced)]).astype('float32')
    assert np.isfinite(out).all()
    return out, events
