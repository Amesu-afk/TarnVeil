"""Synthesis normalized from the pinned analysis/synthesis pair, not speech."""
import torch
import torch.nn.functional as F

def decode_checkpoint(model,encoded,length):
    # The downloaded checkpoint declares transform=stft256. Its transform pair
    # already carries a sqrt-Hann window on analysis AND synthesis. The generic
    # DCT decoder's divide-by-overlap-count would halve even an identity signal.
    # Derive the overlap normalization from the fixed transform weights instead.
    analysis=model.encoder.conv.weight.squeeze(1)
    synthesis=model.decoder.linear.weight
    window=torch.diag(synthesis@analysis)
    if not torch.isfinite(window).all() or window.min()<0 or not torch.allclose(window[:256]+window[256:],torch.ones_like(window[:256]),atol=2e-4,rtol=0):
        raise ValueError('Unexpected pinned transform pair')
    batch,freq,frames,_=encoded.shape
    packed=encoded.permute(0,1,3,2).reshape(batch,freq*2,frames)
    reconstructed=model.decoder.linear(packed.transpose(1,2))
    total=(frames-1)*256+512
    y=F.fold(reconstructed.transpose(1,2),output_size=(1,total),kernel_size=(1,512),stride=(1,256)).squeeze(2).squeeze(1)
    normalization=F.fold(window[None,:,None].expand(1,-1,frames),output_size=(1,total),kernel_size=(1,512),stride=(1,256)).squeeze(2).squeeze(1)
    y=y/normalization.clamp_min(1e-8)
    y=y[:,256:256+length]
    if y.shape[-1]<length:y=F.pad(y,(0,length-y.shape[-1]))
    return y
