"""Estimate a correction at the actual frozen-neural output, before quiet protection."""
import torch
from torch import nn
import torch.nn.functional as F

def features(raw,neural):
    power=raw.square().sum(-1);energy=power.mean(-1)
    average=F.avg_pool1d(F.pad(energy[:,None],(19,0)),20,stride=1)[:,0]
    scale=(average+1e-12).sqrt()[...,None]
    lograw=torch.log1p(power.sqrt()/scale)
    logbase=torch.log1p(neural.square().sum(-1).sqrt()/scale)
    previous=F.pad(lograw[:,:-1],(0,0,1,0))
    return torch.cat([raw/scale[...,None],neural/scale[...,None],lograw[...,None],logbase[...,None],
        (lograw-logbase)[...,None],(lograw-previous)[...,None]],-1).permute(0,3,2,1)

def correction(raw,mask):
    xr,xi=raw.unbind(-1);mr,mi=mask.unbind(-1)
    return torch.stack([xr*mr-xi*mi,xr*mi+xi*mr],-1)

class ConditionedResidual(nn.Module):
    def __init__(self):
        super().__init__()
        self.enc1=nn.Conv2d(8,16,(5,1),stride=(2,1),padding=(2,0))
        self.enc2=nn.Conv2d(16,32,(5,1),stride=(2,1),padding=(2,0))
        self.enc3=nn.Conv2d(32,32,(5,1),stride=(2,1),padding=(2,0))
        self.project=nn.Linear(32*33,96);self.memory=nn.GRU(96,96,batch_first=True);self.expand=nn.Linear(96,32*33)
        self.dec2=nn.ConvTranspose2d(32,32,(5,1),stride=(2,1),padding=(2,0))
        self.dec1=nn.ConvTranspose2d(32,16,(5,1),stride=(2,1),padding=(2,0))
        self.head=nn.ConvTranspose2d(16,2,(5,1),stride=(2,1),padding=(2,0));self.confidence=nn.Linear(96,1)
        nn.init.zeros_(self.head.weight);nn.init.zeros_(self.head.bias)
        nn.init.zeros_(self.confidence.weight);nn.init.constant_(self.confidence.bias,-4)
    def initial_state(self,batch=1,device='cpu'):return torch.zeros(1,batch,96,device=device)
    def forward(self,x,hidden):
        a=F.silu(self.enc1(x));b=F.silu(self.enc2(a));c=F.silu(self.enc3(b));batch,_,_,frames=c.shape
        sequence=c.permute(0,3,1,2).reshape(batch,frames,-1)
        context,carried=self.memory(F.silu(self.project(sequence)),hidden)
        d=c+self.expand(context).reshape(batch,frames,32,33).permute(0,2,3,1)
        d=F.silu(self.dec2(d)+b);d=F.silu(self.dec1(d)+a)
        return torch.tanh(self.head(d)).permute(0,3,2,1),self.confidence(context)[...,0],carried

def checks():
    torch.manual_seed(2026102313);model=ConditionedResidual().eval();x=torch.randn(1,8,257,20)
    with torch.no_grad():
        assert not model(x,model.initial_state())[0].count_nonzero()
        model.head.weight.normal_(0,.01);model.confidence.weight.normal_(0,.01)
        full=model(x,model.initial_state());state=model.initial_state();parts=[[],[]]
        for at in range(0,20,2):
            a,b,state=model(x[...,at:at+2],state);parts[0].append(a);parts[1].append(b)
        difference=max(float((full[0]-torch.cat(parts[0],1)).abs().max()),float((full[1]-torch.cat(parts[1],1)).abs().max()))
        assert difference<1e-5
        changed=x.clone();changed[...,10:]*=-2
        assert torch.equal(full[0][:,:10],model(changed,model.initial_state())[0][:,:10])
    return dict(initialCorrectionExactlyZero=True,wholeVsTwoFineFrameStepMaxDifference=difference,
        futureHopsDoNotChangePast=True,scope='Raw and neural fine frames from the same already available main-model hop. No extra input lookahead declared; actual serial inference cost must be measured.')
