"""Export detector scores with the exact causal fine-grid overlap order."""
import argparse
import json
from pathlib import Path
import sys
import time
import numpy as np
import torch

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root',required=True)
parser.add_argument('--checkpoint',required=True)
parser.add_argument('--cache',required=True)
parser.add_argument('--output',required=True)
parser.add_argument('--preview-samples',type=int,default=0,help='Use scores further inside the same already-arrived fine window; never another fine frame')
args=parser.parse_args()
if args.preview_samples not in {0,120,240}:parser.error('Preview must be 0, 120 or 240 samples within the current fine window')
sys.path.insert(0,args.project_root)
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model,apply_feature_config

torch.set_num_threads(2)
torch.backends.cuda.matmul.allow_tf32=False
torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load(args.checkpoint,map_location='cpu',weights_only=True)
model=apply_feature_config(create_conditioned_model(SmartNetConfig(**checkpoint['model_config']),checkpoint),checkpoint).cuda().eval()
model.load_state_dict(checkpoint['model'])
if not model.detector_state_size:
    raise ValueError('Expected a stateful spectral detector')
if any(torch.count_nonzero(checkpoint['model'][key]) for key in ['refiner.4.weight','refiner.4.bias']):
    raise ValueError('Expected a detector with a neutral correction head')
cache,out=Path(args.cache),Path(args.output)
out.mkdir(parents=True,exist_ok=True)
manifest=json.loads((cache/'frames.json').read_text('utf8'))
window=np.pad(np.hanning(481)[:-1],(16,16))**2
started=time.monotonic();rows=[]
with torch.inference_mode():
    for case in manifest['cases']:
        source=Path(case.get('cacheDir',cache));ident=case['id'];frames=case['frames']
        x=np.fromfile(source/f'{ident}-long.f32','float32').reshape(1,frames,513,2)
        raw=np.fromfile(source/f'{ident}-fine.f32','float32').reshape(1,frames,2,257,2)
        for attenuation in [0,15,30]:
            path=out/f'{ident}-{attenuation}.f32'
            if path.exists():raise FileExistsError(path)
            level=10**(-attenuation/20);h,p=model.initial_state(1,'cuda');scores=[]
            for at in range(0,frames,96):
                _,h,p,_=model(torch.from_numpy(x[:,at:at+96]*level).cuda(),h,p,fine_spectrum=torch.from_numpy(raw[:,at:at+96]*level).cuda())
                current=torch.sigmoid(model.local_click_logits)[0]
                if args.preview_samples:
                    # Fine spectra cover 512 samples which are already present
                    # in the current 10 ms hop. Pool each frame separately;
                    # concatenating adjacent frames here would add lookahead.
                    pooled=torch.nn.functional.max_pool1d(torch.nn.functional.pad(current[:,None],(0,args.preview_samples)),args.preview_samples+1,stride=1)[:,0]
                    current=pooled
                scores.append(current.cpu().numpy())
            grids=np.concatenate(scores,axis=0)
            grids[:2]=0  # Same neutral first hop as the conditioned base.
            gate=np.empty(frames*480,dtype='float32');numerator=np.zeros(512);denominator=np.zeros(512)
            for i,grid in enumerate(grids):
                numerator+=grid*window;denominator+=window
                gate[i*240:(i+1)*240]=np.divide(numerator[:240],denominator[:240],out=np.zeros(240),where=denominator[:240]>1e-6)
                numerator[:-240]=numerator[240:];numerator[-240:]=0
                denominator[:-240]=denominator[240:];denominator[-240:]=0
            if not np.isfinite(gate).all() or np.any(gate<0) or np.any(gate>1):raise ValueError('Invalid gate')
            gate.tofile(path)
            rows.append({'case':ident,'attenuation':attenuation,'samples':len(gate),'max':float(gate.max())})
        print(json.dumps({'case':ident,'seconds':time.monotonic()-started}),flush=True)
result={'checkpoint':args.checkpoint,'cases':len(rows),'rows':rows,'seconds':time.monotonic()-started,'sameWindowPreviewSamples':args.preview_samples,
 'scoreAlignment':'Unaligned synthesis output: identical 512/240 causal overlap order, Hann-squared score weights, neutral first hop',
 'extraFutureFrames':0,'boundary':'Scores only; no claim of calibrated probabilities, source separation or audible suppression'}
(out/'scores.json').write_text(json.dumps(result,indent=2),encoding='utf8')
