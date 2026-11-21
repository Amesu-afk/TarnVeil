"""Ensure audio correction did not update the frozen detector or core."""
import argparse
import json
from pathlib import Path
import torch
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--detector',required=True);parser.add_argument('--corrected',required=True)
parser.add_argument('--output',required=True);args=parser.parse_args()
before=torch.load(args.detector,map_location='cpu',weights_only=True)['model']
after=torch.load(args.corrected,map_location='cpu',weights_only=True)['model']
fixed={k:v for k,v in before.items() if not k.startswith('refiner.')}
changed=[k for k,v in fixed.items() if k not in after or not torch.equal(v,after[k])]
if changed:raise RuntimeError('Frozen tensors changed: '+str(changed))
result={'passed':True,'fixedTensorCount':len(fixed),'detectorTensorCount':sum(k.startswith('detector.') for k in fixed),
    'detector':args.detector,'corrected':args.corrected,'changed':[],
    'boundary':'Parameter preservation, not perceptual quality'}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8');print(json.dumps(result))
