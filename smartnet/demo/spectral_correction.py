"""Past-window frequency correction decoded back into the same fine window."""
import math
import torch
import torch.nn.functional as F


class SpectralCorrection(torch.nn.Module):
    def __init__(self,feature_channels,channels,history_frames,fft_basis,ifft_basis):
        super().__init__()
        self.register_buffer('fft_basis',fft_basis.clone())
        self.register_buffer('ifft_basis',ifft_basis.clone())
        self.register_buffer('frequency',torch.linspace(0,1,257)[None,None,None])
        self.network=torch.nn.Sequential(
            torch.nn.Conv2d(6+feature_channels-3+1,channels,(history_frames+1,9),padding=(0,4)),torch.nn.SiLU(),
            torch.nn.Conv2d(channels,channels,(1,9),padding=(0,8),dilation=(1,2)),torch.nn.SiLU(),
            torch.nn.Conv2d(channels,2,(1,5),padding=(0,2)))
        torch.nn.init.zeros_(self.network[-1].weight);torch.nn.init.zeros_(self.network[-1].bias)

    def forward(self,features):
        batch,_,frames,_=features.shape
        spectra=F.linear(features[:,:3],self.fft_basis).reshape(batch,3,frames,257,2)
        spectra=spectra.permute(0,1,4,2,3).reshape(batch,6,frames,257)
        context=features[:,3:,...,:1].expand(-1,-1,-1,257)
        position=self.frequency.expand(batch,-1,frames,-1)
        predicted=self.network(torch.cat((spectra,context,position),1))
        predicted=predicted.permute(0,2,3,1).flatten(-2)
        # Unit-scale spectral features should produce unit-scale local logits.
        local=F.linear(predicted,self.ifft_basis)*math.sqrt(512)
        return local[:,None]
