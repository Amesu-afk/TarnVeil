"""Quiet-level invariance and identity/silence behavior of direct supervision."""
import argparse
import json
import torch
from capacity_common import load_probes
from smear_direct_loss import smear_direct_loss
from wave_tail_loss import FineSynthesis
parser=argparse.ArgumentParser();parser.add_argument('--probes',required=True);args=parser.parse_args()
torch.set_num_threads(2)
_,rows=load_probes(args.probes,'cpu')
synth=FineSynthesis();rows=[r for r in rows if not r['control'] and r['attenuation']==0]
raw=torch.stack([r['fine'].flatten(0,1) for r in rows])
voice=torch.stack([r['clean'] for r in rows]);target=torch.stack([r['desired'] for r in rows])
levels=torch.ones(len(rows));values=[]
for scale in [1.,.0316227766,.001]:
    output=(raw*scale).clone().requires_grad_(True)
    loss,parts=smear_direct_loss(synth,output,voice*scale,target*scale,raw*scale,levels*scale)
    loss.backward()
    if not torch.isfinite(output.grad).all():raise RuntimeError('Nonfinite quiet-input gradient')
    values.append(float(loss.detach()))
if max(values)-min(values)>2e-4:raise RuntimeError('Quiet input disappears from the objective')
exact=smear_direct_loss(synth,target,voice,target,raw,levels)[0]
# Desired click energy need not be orthogonal to voice: do not force gain=1 on
# ideal target. Its gain penalty must remain numerically negligible here.
if float(exact)>1e-4:raise RuntimeError('Ideal paired target has material loss')
silence=torch.zeros_like(raw,requires_grad=True)
zero=smear_direct_loss(synth,silence,torch.zeros_like(voice),torch.zeros_like(target),torch.zeros_like(raw),levels)[0]
zero.backward()
if float(zero)!=0 or not torch.isfinite(silence.grad).all():raise RuntimeError('Silence objective failed')
clean=smear_direct_loss(synth,voice,voice,voice,voice,levels)[0]
damaged=smear_direct_loss(synth,voice*.8,voice,voice,voice,levels)[0]
if float(clean)!=0 or float(damaged)<=float(clean):raise RuntimeError('Clean voice is not protected')
print(json.dumps({'passed':True,'unprocessedLossAtThreeLevels':values,'idealTargetLoss':float(exact),
                  'silenceLoss':float(zero),'cleanLoss':float(clean),'attenuatedVoiceLoss':float(damaged)}))
