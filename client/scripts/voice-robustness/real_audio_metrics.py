"""Descriptive raw-relative statistics;never infer separated noise from mixtures."""
import numpy as np


def level(power):return float(10*np.log10(max(float(power),1e-30)))


def describe_output(raw,output,rate=48000):
    raw=np.asarray(raw,dtype='float64');output=np.asarray(output,dtype='float64')
    assert raw.ndim==1 and output.shape==raw.shape and len(raw)>0
    assert np.isfinite(raw).all()and np.isfinite(output).all()
    source=float(np.mean(raw**2));power=float(np.mean(output**2));cross=float(np.dot(raw,output))
    projection=cross/max(float(np.dot(raw,raw)),1e-30)
    worst=None;width=rate//10
    for at in range(0,len(raw)-width+1,width//2):
        r=raw[at:at+width];p=float(np.mean(r*r))
        if p<=max(source*.01,1e-14):continue
        value=float(np.dot(output[at:at+width],r)/max(float(np.dot(r,r)),1e-30))
        item=dict(startSeconds=at/rate,projectionDb=level(value*value),positive=value>0)
        if worst is None or item['projectionDb']<worst['projectionDb']:worst=item
    return dict(samples=len(raw),rmsDbfs=level(power),peak=float(np.max(np.abs(output))),
        overFullScaleSamples=int(np.count_nonzero(np.abs(output)>1)),
        exactZero=bool(np.count_nonzero(output)==0),
        levelChangeVsRawDb=None if source<=1e-30 else level(power/source),
        waveformDifferenceNmseDb=None if source<=1e-30 else level(np.mean((output-raw)**2)/source),
        projectionOnRawDb=None if source<=1e-30 else level(projection*projection),
        projectionPositive=None if source<=1e-30 else projection>0,worstActive100msProjection=worst,
        boundary='Raw-relative descriptive values only. A mixture has no isolated clean target; '
            'these values are not speech quality,SI-SDR or isolated click attenuation.')
