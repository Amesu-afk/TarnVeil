"""Equal bounded gradient contributions; does not change targets or acceptance gates."""
import torch

def balanced_task_gradients(losses,parameters):
    parameters=list(parameters);groups=[];norms=[]
    for i,loss in enumerate(losses):
        gradient=torch.autograd.grad(loss,parameters,retain_graph=i<len(losses)-1,allow_unused=True)
        norm=torch.stack([g.square().sum()for g in gradient if g is not None]).sum().sqrt()
        if not torch.isfinite(norm):raise ValueError('Non-finite task gradient')
        groups.append(gradient);norms.append(norm)
    for index,p in enumerate(parameters):
        value=torch.zeros_like(p)
        for gradient,norm in zip(groups,norms):
            if gradient[index]is not None:value.add_(gradient[index]/norm.clamp_min(1e-8))
        p.grad=value/len(groups)
    return norms

