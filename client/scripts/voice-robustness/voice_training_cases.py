"""Explicit independent voice RMS/noise peak scaling and zero-padded placement."""
import numpy as np
RATE=48000

def place(wave,total,start):
    if start<0 or start+len(wave)>total:raise ValueError('Wave outside scene')
    out=np.zeros(total,dtype='float32');out[start:start+len(wave)]=wave;return out

def scale_voice(wave,rms_dbfs):
    wave=np.asarray(wave,dtype='float32');power=float(np.mean(wave.astype('float64')**2))
    if power<=1e-16:raise ValueError('No usable public speech')
    result=wave*(10**(rms_dbfs/20)/np.sqrt(power))
    if np.max(abs(result))>=.98:raise ValueError('Requested speech level clips')
    return result.astype('float32')

def scale_noise(wave,peak_dbfs):
    wave=np.asarray(wave,dtype='float32');peak=float(np.max(abs(wave)))
    if peak<=1e-10:raise ValueError('No usable public noise')
    return (wave*(10**(peak_dbfs/20)/peak)).astype('float32')

def compose(speech,noise,voice_dbfs,noise_dbfs,prefix_seconds,tail_seconds=.6):
    if len(speech)!=len(noise):raise ValueError('Mismatched scene support')
    prefix=round(prefix_seconds*RATE);total=prefix+len(speech)+round(tail_seconds*RATE)
    s=place(scale_voice(speech,voice_dbfs),total,prefix);n=place(scale_noise(noise,noise_dbfs),total,prefix)
    x=s+n
    if np.max(abs(x))>=.98:raise ValueError('Mixture clips')
    return x,s,n

