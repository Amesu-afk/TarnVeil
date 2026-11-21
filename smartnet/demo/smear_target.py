"""Training-only, causal Hann targets for known clicks over separate speech."""
import numpy as np
from event_ratio_augmentation import event_regions


def hann_click_target(noise, speech, width_samples=1201):
    noise, speech = np.asarray(noise,dtype='float32'), np.asarray(speech,dtype='float32')
    if noise.shape != speech.shape or noise.ndim != 1 or not np.isfinite(noise).all() or not np.isfinite(speech).all():
        raise ValueError('Expected finite matching sources')
    if type(width_samples) is not int or width_samples < 3:
        raise ValueError('Invalid Hann width')
    kernel = np.hanning(width_samples).astype('float64');kernel /= kernel.sum()
    smeared = np.zeros(len(noise),dtype='float64')
    voice_floor = max(float(np.max(abs(speech),initial=0))*.01,1e-8)
    rows = []
    for start,end in event_regions(noise):
        peak_at = start+int(np.argmax(abs(noise[start:end])))
        local = float(np.max(abs(speech[max(0,peak_at-480):min(len(speech),peak_at+481)]),initial=0))
        if local <= voice_floor:
            continue
        pulse = noise[start:end].astype('float64')
        target = np.convolve(pulse,kernel,mode='full')
        original_energy = float(np.dot(pulse,pulse))
        target *= np.sqrt(original_energy/max(float(np.dot(target,target)),1e-30))
        usable = min(len(target),len(noise)-start)
        smeared[start:start+usable] += target[:usable]
        rows.append({'start':start,'end':end,'energy':original_energy,
                     'renderedEnergy':float(np.dot(target[:usable],target[:usable])), 'tailTruncated':usable<len(target)})
    return (speech+smeared).astype('float32'), rows
