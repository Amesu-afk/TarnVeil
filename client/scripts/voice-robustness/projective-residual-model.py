"""Frequency-local real suppression, conditioned on the actual frozen neural output."""
import torch
from torch import nn
import torch.nn.functional as F
from conditioned_residual_base import ConditionedResidual

class ProjectiveResidual(ConditionedResidual):
    def __init__(self):
        super().__init__()
        del self.confidence
        self.head=nn.ConvTranspose2d(16,1,(5,1),stride=(2,1),padding=(2,0))
        nn.init.zeros_(self.head.weight);nn.init.constant_(self.head.bias,-4)
    def forward(self,x,hidden):
        a=F.silu(self.enc1(x));b=F.silu(self.enc2(a));c=F.silu(self.enc3(b));batch,_,_,frames=c.shape
        sequence=c.permute(0,3,1,2).reshape(batch,frames,-1)
        context,carried=self.memory(F.silu(self.project(sequence)),hidden)
        d=c+self.expand(context).reshape(batch,frames,32,33).permute(0,2,3,1)
        d=F.silu(self.dec2(d)+b);d=F.silu(self.dec1(d)+a)
        return self.head(d)[:,0].permute(0,2,1),carried

def checks():
    torch.manual_seed(2026102323);model=ProjectiveResidual().eval();x=torch.randn(1,8,257,20)
    with torch.no_grad():
        assert not (((model(x,model.initial_state())[0].sigmoid()-.1)/.9).clamp_min(0)).count_nonzero()
        model.head.weight.normal_(0,.01);full=model(x,model.initial_state());h=model.initial_state();parts=[]
        for at in range(0,20,2):
            out,h=model(x[...,at:at+2],h);parts.append(out)
        difference=float((full[0]-torch.cat(parts,1)).abs().max());assert difference<1e-5
        changed=x.clone();changed[...,10:]*=-2
        assert torch.equal(full[0][:,:10],model(changed,model.initial_state())[0][:,:10])
    return dict(initialAppliedCorrectionExactlyZero=True,wholeVsTwoFineFrameStepMaxDifference=difference,futureHopsDoNotChangePast=True)
