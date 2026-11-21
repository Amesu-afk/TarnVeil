"""Isolated short-hole LPC experiment, not a production AudioWorklet.

Fits a stable predictor from past samples; optionally cancels predictable pitch
excitation in the detector. Repairs use up to one 5 ms future block. This is a
research implementation of autoregressive interpolation, not IPOL source code.
"""
import numpy as np


def predictor(context, order=24):
    x = context.astype('float64')
    r = np.array([np.dot(x[i:], x[:len(x)-i]) for i in range(order+1)])
    if r[0] < 1e-24:
        return np.zeros(order+1)
    r[0] *= 1.005
    a = np.ones(1)
    energy = r[0]
    for n in range(1, order+1):
        reflection = -(r[n] + np.dot(a[1:], r[n-1:0:-1])) / max(energy, 1e-30)
        reflection = float(np.clip(reflection, -.98, .98))
        a = np.r_[a, 0.] + reflection*np.r_[0., a[::-1]]
        energy *= 1-reflection*reflection
    return a


def prepare(wave, pitch=True):
    x = np.asarray(wave, dtype='float64')
    hop, context_size, order = 240, 1920, 24
    plans = []
    for at in range(context_size, len(x)-hop, hop):
        context = x[at-context_size:at]
        a = predictor(context, order)
        if a[0] == 0:
            continue
        local = x[at-context_size:at+hop]
        residual = np.convolve(local, a, mode='full')[:len(local)]
        past = residual[order:context_size]
        innovation = residual[context_size:].copy()
        if pitch:
            # A voiced glottal pulse is allowed when its excitation repeats at
            # the estimated pitch lag. The detector remains scale independent.
            ref = past[-480:]
            candidates = range(120, 686, 4)
            values = [(float(np.dot(ref, past[-480-lag:-lag]) /
                              max(np.sqrt(np.dot(ref,ref)*np.dot(past[-480-lag:-lag],past[-480-lag:-lag])),1e-30)),lag)
                      for lag in candidates]
            correlation, lag = max(values)
            if correlation > .35:
                gain = float(np.clip(np.dot(ref,past[-480-lag:-lag]) /
                                     max(np.dot(past[-480-lag:-lag],past[-480-lag:-lag]),1e-30),-.9,.9))
                innovation -= gain*residual[context_size-lag:context_size-lag+hop]
                past = residual[order+lag:context_size]-gain*residual[order:context_size-lag]
        # A word can start after a quiet context. A past-only threshold then
        # mistakes the whole onset for outliers. Median current innovation
        # responds to speech while sparse spikes have little influence on it.
        scale = max(float(np.median(abs(past)))/.67448975,
                    float(np.median(abs(innovation)))/.67448975,
                    float(np.sqrt(np.mean(innovation**2)))*.4, 1e-15)
        plans.append((at,a,innovation,scale))
    return plans


def repair(wave, plans, threshold=6., max_hole=48, blend=1.):
    x = np.asarray(wave,dtype='float64')
    output = x.copy()
    events = []
    for at,a,innovation,scale in plans:
        marked = np.flatnonzero(abs(innovation)>threshold*scale)
        if not len(marked):
            continue
        groups = np.split(marked,np.flatnonzero(np.diff(marked)>6)+1)
        for group in groups:
            start,end = at+int(group[0])-3,at+int(group[-1])+4
            if end-start > max_hole or start<len(a) or end+len(a)>=len(x):
                continue
            width = end-start
            matrix = np.zeros((width+len(a)-1,width))
            known = np.zeros(width+len(a)-1)
            for row,t in enumerate(range(start,end+len(a)-1)):
                for lag,value in enumerate(a):
                    index = t-lag
                    if start<=index<end:
                        matrix[row,index-start] += value
                    else:
                        known[row] += value*x[index]
            normal = matrix.T@matrix
            normal.flat[::width+1] += .001
            replacement = np.linalg.solve(normal,-matrix.T@known)
            limit = 2*float(abs(x[start-48:end+48]).max())
            replacement = replacement.clip(-limit,limit)
            output[start:end] = x[start:end]*(1-blend)+replacement*blend
            events.append((start,end))
    return output.astype('float32'),events
