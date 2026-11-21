"""Measure whether summed preservation gradients hide the correction task."""
import ast,hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from wave_reconstruction_model import waveform_features,feature_window,HOP
from wave_reconstruction_current_model import CurrentBasisReconstruction
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-wave-reconstruction-v2-20261023';sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
assert not(root/'task-gradient-diagnostic.json').exists()
frozen=root/'train-wave-reconstruction.py';plan=load(root/'plan-before-training.json');assert sha(frozen)==plan['trainerSha256']
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in ['read','cache','pick','position']],type_ignores=[]),str(frozen),'exec'),globals())
torch.set_num_threads(2);torch.manual_seed(2026102339);rng=np.random.default_rng(2026102339);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
model=CurrentBasisReconstruction().cuda().eval();model.load_state_dict(torch.load(root/'wave-4000.pt',map_location='cuda',weights_only=True));parameters=list(model.parameters())
cached=[cache(s)for s in load(root/'training-cases.json')['cases']if s['split']=='train'];groups={k:[c for c in cached if c['scene']['kind']==k]for k in ['mixture','control','noise-only']}
normal=[c for c in groups['mixture']if c['scene']['requestedSpeechRmsDbfs']==-24];quiet=[c for c in groups['mixture']if c['scene']['requestedSpeechRmsDbfs']==-42];rows=[]
for trial in range(4):
    selected=[(pick(normal),'positive')for _ in range(4)]+[(pick(quiet),'positive')for _ in range(4)]+[(pick(groups['noise-only']),'positive')for _ in range(2)]+[(pick(groups['control']),'active')for _ in range(4)]
    windows=[];targets=[];base_norm=[]
    for c,mode in selected:
        at=position(c,mode);sl=slice(at,at+HOP);windows.append(feature_window(c['features'],at));targets.append(c['delta'][sl]/c['scale'][sl]);base_norm.append(c['base'][sl]/c['scale'][sl])
    x=torch.tensor(np.stack(windows),device='cuda');target=torch.tensor(np.stack(targets),device='cuda');b=torch.tensor(np.stack(base_norm),device='cuda');pred=model.normalized_correction(x)
    den=target.abs().mean(-1,keepdim=True)+.002*b.abs().mean(-1,keepdim=True)+1e-4
    per=F.smooth_l1_loss(pred/den,target/den,reduction='none',beta=.5).mean(-1)
    vectors=[]
    for loss in [per[:10].mean(),per[10:].mean()]:
        gradient=torch.autograd.grad(loss,parameters,retain_graph=True);vectors.append(torch.cat([g.flatten()for g in gradient]))
    p,n=vectors;pn=float(p.norm());nn=float(n.norm());rows.append(dict(trial=trial,correctionLoss=float(per[:10].detach().mean()),preservationLoss=float(per[10:].detach().mean()),correctionGradientNorm=pn,preservationGradientNorm=nn,preservationToCorrectionGradientRatio=nn/max(pn,1e-30),gradientCosine=float((p@n)/(p.norm()*n.norm()).clamp_min(1e-30))))
result=dict(rows=rows,medianPreservationToCorrectionGradientRatio=float(np.median([r['preservationToCorrectionGradientRatio']for r in rows])),modelSha256=sha(root/'wave-4000.pt'),scriptSha256=sha(Path(__file__)),scope='Frozen model,4 deterministic training-only gradient probes. No optimizer or model selection. Gradient scale dominance does not prove that balancing alone will preserve speech or generalize.')
(root/'task-gradient-diagnostic.json').write_text(json.dumps(result,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(result,indent=2))
