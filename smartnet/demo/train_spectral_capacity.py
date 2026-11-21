"""Training-only staged ability test; never a release acceptance corpus."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np
import torch
import onnx
from capacity_common import load_probes,tensors
from component_smear_loss import component_target,component_labels,component_smear_loss
from fine_correction_loss import fine_correction_loss
from wave_tail_loss import FineSynthesis
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True);parser.add_argument('--checkpoint',required=True)
parser.add_argument('--probes',required=True);parser.add_argument('--output',required=True)
parser.add_argument('--reset-each-frame',action='store_true')
parser.add_argument('--detector-steps',type=int,default=1000);parser.add_argument('--correction-steps',type=int,default=2000)
parser.add_argument('--pretrained-detector')
parser.add_argument('--correction-target',choices=['waveform','fine-window'],default='waveform')
parser.add_argument('--spectral-correction',action='store_true')
args=parser.parse_args();sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig
from smartnet.export_onnx import SubframeExport
from time_refiner_model import TimeRefinerSmartNet
torch.set_num_threads(2);torch.manual_seed(20261124)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
out=Path(args.output)
if out.exists():raise RuntimeError('Refusing overwrite')
out.mkdir(parents=True)
parent=torch.load(args.checkpoint,map_location='cpu',weights_only=True);config=SmartNetConfig(**parent['model_config'])
model=TimeRefinerSmartNet(config,channels=32,input_scale=16,history_frames=8,localized_gate=True,independent_detector=True,
    bound_history_decay=.8,auxiliary_context=True,refiner_feature_max_gain=32,wide_sample_context=True,
    spectral_detector={'temporal_context':not args.reset_each_frame},spectral_correction=args.spectral_correction).cuda().eval()
loaded=model.load_state_dict(parent['model'],strict=False)
if loaded.unexpected_keys or any(not(k.startswith(('refiner.','detector.')) or k in {'ifft_basis','fft_basis','correction_support'}) for k in loaded.missing_keys):raise RuntimeError('Core mismatch')
if args.pretrained_detector:
    detected=torch.load(args.pretrained_detector,map_location='cpu',weights_only=True)
    if detected['time_refiner']['spectral_detector']!=model.time_refiner_config['spectral_detector']:raise RuntimeError('Detector architecture mismatch')
    weights={key.removeprefix('detector.'):value for key,value in detected['model'].items() if key.startswith('detector.')}
    model.detector.load_state_dict(weights)
model.feature_max_gain=1.;manifest,rows=load_probes(args.probes);synth=FineSynthesis().cuda()

def batch_loss(indices,detector_only=False):
    long,fine,_,clean,_,levels=tensors(rows,indices);raw=fine.flatten(1,2)
    h,p=model.initial_state(len(indices),'cuda');output=model(long,h,p,fine_spectrum=fine)[0]
    loss,parts=component_smear_loss(synth,output,model.base_enhanced.detach(),raw,clean,raw-clean,levels,
        model.local_click_logits,localizer_labels='event-change',event_normalization='event',
        localization_weight=0 if not detector_only else .2,detector_only=detector_only)
    if not detector_only and args.correction_target=='fine-window':
        loss,extra=fine_correction_loss(synth,model,model.base_enhanced.detach(),raw,clean,raw-clean)
        parts.update(extra)
    return loss,parts

def auc(values,labels):
    pos=int(labels.sum());neg=len(labels)-pos
    if not pos or not neg:return None
    _,inverse,counts=np.unique(values,return_inverse=True,return_counts=True)
    positive=np.bincount(inverse,weights=labels,minlength=len(counts));negative=counts-positive
    return float(np.sum(positive*(np.cumsum(negative)-negative*.5))/(pos*neg))

def evaluate():
    model.eval();records=[]
    with torch.no_grad():
        for i,row in enumerate(rows):
            loss,parts=batch_loss([i]);raw=row['fine'].flatten(0,1)[None];clean=row['clean'][None]
            goal,base,_,active,events,_,_=component_target(synth,model.base_enhanced,raw,clean,raw-clean)
            labels=component_labels(goal,base,active,torch.ones(1,device='cuda')*10**(-row['attenuation']/20),events,'event-change')
            labels=labels.unfold(-1,512,240)[0,8:-2,16:-16].flatten().cpu().numpy()
            scores=torch.sigmoid(model.local_click_logits)[0,8:-2,16:-16].flatten().cpu().numpy()
            marked=scores>.5;tp=int((marked&labels).sum());fp=int((marked&~labels).sum())
            records.append({'id':row['id'],'attenuation':row['attenuation'],'control':row['control'],'loss':float(loss),
                **{k:float(v) for k,v in parts.items()},'auc':auc(scores,labels),
                'recall':tp/max(int(labels.sum()),1) if labels.any() else None,'precision':tp/max(tp+fp,1) if tp+fp else None,
                'falsePositiveRate':float(marked[~labels].mean())})
    return records

before=evaluate();results=[];start=time.monotonic()
for phase,steps in [('detector',args.detector_steps),('refiner',args.correction_steps)]:
    for name,parameter in model.named_parameters():parameter.requires_grad_(name.startswith(phase+'.'))
    frozen={name:value.detach().cpu().clone() for name,value in model.state_dict().items() if not name.startswith(phase+'.')}
    optimizer=torch.optim.Adam([p for p in model.parameters() if p.requires_grad],lr=.0005)
    rng=np.random.default_rng(20261124+(phase=='refiner'));order=np.arange(len(rows));history=[]
    for step in range(1,steps+1):
        if (step-1)%4==0:rng.shuffle(order)
        selected=order[((step-1)%4)*4:((step-1)%4+1)*4]
        model.eval();getattr(model,phase).train();loss,parts=batch_loss(selected,phase=='detector')
        if not torch.isfinite(loss):raise RuntimeError('Nonfinite ability loss')
        optimizer.zero_grad(set_to_none=True);loss.backward()
        torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad],5.,error_if_nonfinite=True);optimizer.step()
        if step%200==0:
            record={'phase':phase,'step':step,'loss':float(loss.detach()),'seconds':time.monotonic()-start,**{k:float(v) for k,v in parts.items()}}
            history.append(record);print(json.dumps(record),flush=True)
    changed=[name for name,value in frozen.items() if not torch.equal(value,model.state_dict()[name].detach().cpu())]
    if changed:raise RuntimeError('Frozen branch changed: '+str(changed))
    scores=evaluate();results.append({'phase':phase,'steps':steps,'history':history,'scores':scores,'frozenTensorCount':len(frozen),'frozenChanged':changed})
    print(json.dumps({'phase':phase,'medianAUC':float(np.median([r['auc'] for r in scores if r['auc'] is not None])),
        'fixedEventError':[r['componentEventError'] for r in scores if not r['control']]}),flush=True)
after=results[-1]['scores'];state={k:v.detach().cpu() for k,v in model.state_dict().items()}
torch.save({'model_config':config.to_dict(),'model':state,'feature_gain':{'target':.5,'max':1.},'conditioning':'held-level',
    'time_refiner':model.time_refiner_config,'step':args.correction_steps,'parent':args.checkpoint,
    'production_candidate':False,'scope':'Intentionally overfit training-only pairs'},out/'capacity.pt')
model.cpu().eval();h,p=model.initial_state(1)
torch.onnx.export(SubframeExport(model,None),(torch.randn(1,1,513,2),h,p,torch.randn(1,1,2,257,2)),str(out/'capacity.onnx'),
    input_names=['spectrum','hidden','previous_log_magnitude','fine_spectrum'],output_names=['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'],opset_version=18,dynamo=False)
onnx.checker.check_model(onnx.load(out/'capacity.onnx'))
gains=[-10*np.log10(max(a['componentEventError'],1e-20)/b['componentEventError']) for a,b in zip(after,before) if not a['control']]
result={'before':before,'phases':results,'after':after,'fitGainsDB':gains,'seconds':time.monotonic()-start,
    'temporalContext':not args.reset_each_frame,'spectralCorrection':args.spectral_correction,'correctionTarget':args.correction_target,'pretrainedDetector':args.pretrained_detector,'manifestSHA256':hashlib.sha256((Path(args.probes)/'manifest.json').read_bytes()).hexdigest(),
    'scope':'Deliberately memorized training-only probes. Fresh holdout and mixed user recording unused. No quality/generalization claim.',
    'productionCandidate':False}
(out/'result.json').write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({'completed':True,'fitGainsDB':gains,'seconds':result['seconds']}))
