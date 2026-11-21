"""Train the actual bounded gain, with a nonzero safe-mask objective on silence."""
import torch
import torch.nn.functional as F
DEAD_ZONE=.1
STRENGTH=.5

def applied_gain(logits):
    return 1-STRENGTH*((logits.sigmoid()-DEAD_ZONE)/(1-DEAD_ZONE)).clamp_min(0)

def feasible_target(neural,goal,raw,identity_rows):
    power=neural.square().sum(-1)
    dot=(neural*goal).sum(-1)
    gain=(dot/power.clamp_min(1e-20)).clamp(.5,1)
    removal=2*(1-gain)
    # Tiny optimal changes are deliberately represented by the identity branch.
    removal=torch.where(removal>.1,removal,torch.zeros_like(removal))
    exact_zero=raw.abs().sum((-1,-2))==0
    safe=exact_zero[...,None]|identity_rows[:,None,None]
    removal=torch.where(safe,torch.zeros_like(removal),removal)
    probability=torch.where(removal>0,DEAD_ZONE+(1-DEAD_ZONE)*removal,torch.zeros_like(removal))
    return probability,neural*(1-STRENGTH*removal)[...,None]

def balanced_mask_loss(logits,target,neural):
    error=F.binary_cross_entropy_with_logits(logits,target,reduction='none')
    positive=target>DEAD_ZONE;negative=~positive
    power=neural.square().sum(-1)
    weight=(power/(power.mean(-1,keepdim=True)+1e-20)).clamp_max(16)*positive
    pos=(error*weight).sum((1,2))/weight.sum((1,2)).clamp_min(1e-20)
    # Uniform negatives are essential: zero-power bins still supervise the mask.
    neg=(error*negative).sum((1,2))/negative.sum((1,2)).clamp_min(1)
    return torch.where(positive.any((1,2)),.5*(pos+neg),neg)

def objectives(logits,neural,goal,raw,identity_rows):
    target,oracle=feasible_target(neural,goal,raw,identity_rows)
    candidate=neural*applied_gain(logits)[...,None]
    mask=balanced_mask_loss(logits,target,neural)
    power=lambda x:x.square().sum(-1).mean(-1)
    scale=power(goal)+.01*power(neural)+.001*power(neural).mean(-1,keepdim=True)+1e-20
    fit=(power(candidate-oracle)/scale).mean(-1)
    regression=((power(candidate-goal)-power(neural-goal)).clamp_min(0)/scale).mean(-1)
    return mask+fit+2*regression,dict(mask=mask,fit=fit,regression=regression),candidate,oracle

