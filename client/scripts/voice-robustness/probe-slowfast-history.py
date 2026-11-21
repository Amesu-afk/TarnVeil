import argparse,hashlib,json,sys
from pathlib import Path
import torch
from slowfast_waveform_model import JointSlowFast
p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.manual_seed(2026102407);rows=[]
for folder,step in [(root,1600),(root/'latent-supervision-800',800)]:
    state=torch.load(folder/f'slowfast-{step}.pt',map_location='cpu',weights_only=True);model=JointSlowFast(TarnVeilSmartNet(SmartNetConfig(**state['config']))).eval();model.load_state_dict(state['state'])
    x=torch.randn(1,48000)*.02;c=torch.randn(1,100,512)
    with torch.no_grad():
        full=model.fast(x,c);old=model.fast(x[:,16800:24960],c[:,35:52]);correct=model.fast(x[:,10560:24960],c[:,22:52])
    rows.append(dict(step=step,old150msHistoryMaximumDifference=float((full[:,24000:24480]-old[:,7200:7680]).abs().max()),
        corrected280msHistoryMaximumDifference=float((full[:,24000:24480]-correct[:,13440:13920]).abs().max())))
result=dict(reason='Seven kernel3 dilations1..64 require254ms fast history, not126ms.150ms was insufficient. Use280ms including context/bank boundaries.',
    initialVerificationRejected=True,unchangedPcmTolerance=2e-7,weightsOrWholeRecordResultsChanged=False,rows=rows)
(root/'verification-history-stop.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result,indent=2))
