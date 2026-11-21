"""Check whether the frozen speech gate permits correction at training clicks."""
import ast,hashlib,json,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-filter-eligibility-20261022';out.mkdir()
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);rng=np.random.default_rng(2026102261);torch.manual_seed(2026102261)
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest();frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch','grids'}],type_ignores=[]),str(frozen),'exec'),globals())
sources=json.loads((base/'voice-overlap-general-20261022/input-sources.json').read_text());speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
checkpoint=torch.load('D:/RuDiscord_test/output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt',map_location='cpu',weights_only=True);model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();model.load_state_dict(checkpoint['model']);window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda')
rows={name:dict(overlapImpulseFrames=0,anyCorrectionFrames=0,fullCorrectionFrames=0,belowOriginalSpeechLabelFrames=0)for name in ['normal-overlap','quiet-overlap']}
with torch.no_grad():
 for iteration in range(32):
  x,s=batch();long,fine,_=grids(x);h,q=model.initial_state(4,'cuda');aux=model(long,h,q,fine_spectrum=fine)[3];p=torch.sigmoid(aux[...,0]);noise=x-s
  nwin=F.pad(noise,(544,0)).unfold(-1,1024,480);swin=F.pad(s,(544,0)).unfold(-1,1024,480)
  pulse=nwin.abs().amax(-1)>.15*noise.abs().amax(-1,keepdim=True).clamp_min(1e-8)
  voice=swin.square().mean(-1).sqrt()>.005*s.abs().amax(-1,keepdim=True)
  for index,name in [(2,'normal-overlap'),(3,'quiet-overlap')]:
   active=pulse[index]&voice[index];row=rows[name];row['overlapImpulseFrames']+=int(active.sum());row['anyCorrectionFrames']+=int((active&(p[index]>.1)).sum());row['fullCorrectionFrames']+=int((active&(p[index]>=.2)).sum());row['belowOriginalSpeechLabelFrames']+=int((active&(swin[index].square().mean(-1).sqrt()<.002)).sum())
for row in rows.values():
 row['anyCorrectionPercent']=100*row['anyCorrectionFrames']/max(1,row['overlapImpulseFrames']);row['fullCorrectionPercent']=100*row['fullCorrectionFrames']/max(1,row['overlapImpulseFrames'])
result=dict(rows=rows,publicTrainingBatches=32,scriptSha256=sha(Path(__file__)),scope='Training-only diagnostic on source-disjoint public crops, not quality validation. Source pulse/voice labels only measure gate eligibility. Original speech auxiliary uses an absolute target-waveform activity label; original transient label uses a binary event mask. This does not prove the cause of the friend call.')
(out/'results.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
