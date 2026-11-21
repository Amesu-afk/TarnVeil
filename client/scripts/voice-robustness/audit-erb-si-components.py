"""Separate paired-clean and mixture contributions to SI parameter gradients."""
import argparse
import json
from pathlib import Path

import numpy as np
import torch

from erb_expanded_training import context_prediction,make_model,save_json,sha,event_waveform_loss
from erb_fixed_learning import alignment
from erb_hard_probe import hard_pack
from erb_recipe_losses import si_sdr_loss


def main():
    p=argparse.ArgumentParser();p.add_argument('output',type=Path);args=p.parse_args();root=args.output
    plan=json.loads((root/'plan-before-training.json').read_text(encoding='utf-8'))
    assert not(root/'si-source-audit.json').exists()
    for key in ['parentCheckpoint','fixture','scenes']:assert sha(plan[key])==plan[key+'Sha256']
    torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
    model=make_model(plan).cuda().train()
    model.load_state_dict(torch.load(plan['parentCheckpoint'],map_location='cpu',weights_only=False)['state'])
    params=list(model.parameters());scenes=json.loads(Path(plan['scenes']).read_text(encoding='utf-8'))['scenes']
    with np.load(plan['fixture'])as a:
        batches=[tuple(a[k][i].copy()for k in ['inputs','targets','noise','event'])for i in range(8)]
    rows=[]
    for ident in plan['hardIds']:
        scene=next(s for s in scenes if s['id']==ident);batch=hard_pack(batches[scene['pack']],scene['slot'])
        wave,_,_,_,tensors=context_prediction(model,batch,torch.device('cuda'),context=dict(kind='zero',samples=48000))
        _,target,noise,event=tensors
        terms=dict(siMixtures=.8*si_sdr_loss(wave[:4],target[:4]),
            siClean=.2*si_sdr_loss(wave[4:5],target[4:5]),
            eventWave=.25*event_waveform_loss(wave[:4]-target[:4],noise,target[:4],event,'noise-normalized'))
        vectors={}
        for i,(name,term)in enumerate(terms.items()):
            grads=torch.autograd.grad(term,params,retain_graph=i<2,allow_unused=True)
            vectors[name]=torch.cat([(torch.zeros(p.numel())if g is None else g.detach().flatten().cpu())for p,g in zip(params,grads)]).numpy()
        vectors['siTotal']=vectors['siMixtures']+vectors['siClean']
        result=alignment(vectors)
        result.update(id=ident,mixtureSiSdrDbCapped60=float(-20*terms['siMixtures'].detach()/.8),
            cleanSiSdrDbCapped60=float(-20*terms['siClean'].detach()/.2))
        rows.append(result)
    save_json(root/'si-source-audit.json',dict(rows=rows,sourceSha256=sha(Path(__file__)),
        parentCheckpointSha256=plan['parentCheckpointSha256'],
        boundary='Exact0.8mixture+0.2paired-clean decomposition of the original five-speech-track SI loss. '
            'Local gradients at the common parent. Not an Adam update or generalization claim.'))
    print(json.dumps([dict(id=r['id'],norms=r['weightedGradientNorms'],
        mixtureSiDb=r['mixtureSiSdrDbCapped60'],cleanSiDb=r['cleanSiSdrDbCapped60'])for r in rows]),flush=True)


if __name__=='__main__':main()
