"""Source-informed training support only; never an inference input."""
import numpy as np

def correction_support(noise,threshold=.03,before=480,after=5760,ramp=240):
    n=np.asarray(noise,dtype='float32');peak=float(np.max(abs(n)))
    if peak==0:return np.zeros(len(n),dtype='float32')
    hit=np.flatnonzero(abs(n)>peak*threshold);difference=np.zeros(len(n)+1,dtype='int32')
    np.add.at(difference,np.maximum(0,hit-before),1);np.add.at(difference,np.minimum(len(n),hit+after+1),-1)
    mask=(np.cumsum(difference[:-1])>0).astype('float64');total=np.concatenate([np.zeros(1),np.cumsum(mask)])
    end=np.arange(1,len(n)+1);start=np.maximum(0,end-ramp)
    return ((total[end]-total[start])/ramp).astype('float32')

