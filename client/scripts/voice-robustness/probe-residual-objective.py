"""Frozen objective/gradient diagnosis on fresh mixtures from public training records."""
import ast,hashlib,importlib.util,json,sys,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');out=base/'voice-deep-analysis-20261023';assert not(out/'residual-objective-probe.json').exists()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def imp(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);return m
m=imp('conditioned_probe',base/'voice-conditioned-residual-v2-20261023/conditioned-residual-model.py');synth=imp('synth_probe',base/'voice-conditioned-residual-v2-20261023/click_peak_loss.py')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt',map_location='cpu',weights_only=True)
teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model'])
models={}
for kind,folder in [('raw','voice-conditioned-residual-v2-20261023'),('neural','voice-neural-basis-residual-20261023')]:
    model=m.ConditionedResidual().cuda().train();model.load_state_dict(torch.load(base/folder/'conditioned-3000.pt',map_location='cuda',weights_only=True));models[kind]=model
frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch','grids'}],type_ignores=[]),str(frozen),'exec'),globals())
sources=load(base/'voice-overlap-general-20261022/input-sources.json');speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
rng=np.random.default_rng(2026102327);window=torch.hann_window(960,device='cuda');fine_window=torch.hann_window(480,device='cuda');rows=[];gradients=[]
frame=lambda t:t.square().sum(-1).mean(-1);db=lambda x:float(10*np.log10(max(float(x),1e-30)))
for trial in range(32):
    x,s=batch()
    with torch.no_grad():
        both=torch.cat([x,s]);long,fine,raw=grids(both);h,q=teacher.initial_state(8,'cuda');y=teacher(long,h,q,fine_spectrum=fine)[0]
        for pair in range(4):
            if torch.equal(both[pair],both[pair+4]):y[pair+4].copy_(y[pair])
        target=y[:4]-y[4:];features=m.features(raw,y);rp=frame(raw[:4]);yp=frame(y[:4]);sp=frame(y[4:]);tp=frame(target);den=tp+.001*sp+.0001*rp+1e-15
    for basis,model in models.items():
        with torch.set_grad_enabled(trial<4):
            mask,logits,_=model(features,model.initial_state(8,'cuda'));estimate=m.correction(raw if basis=='raw'else y,mask)
            error=frame(estimate[:4]-target);identity=tp/den;residual=(error/den).mean()
            clean=(frame(estimate[4:])/(sp+.001*frame(raw[4:])+1e-15)).mean()
            wave=synth.fine_synthesize(estimate[:4]-target)[:,304:];reference=synth.fine_synthesize(target)[:,304:];voice=synth.fine_synthesize(y[4:])[:,304:];n=wave.shape[-1]//480*480
            pool=lambda v:F.avg_pool1d(v[:,:n,None].transpose(1,2).square(),480,stride=240)[:,0]
            time=torch.log1p(pool(wave)/(pool(reference)+.001*pool(voice)+1e-15)).mean()
            label=tp>.01*(yp+sp+1e-15);pos=(F.softplus(-logits[:4])*label).sum()/label.sum().clamp_min(1);neg=(F.softplus(logits[:4])*(~label)).sum()/(~label).sum().clamp_min(1);classification=.5*(pos+neg)+F.softplus(logits[4:]).mean()
            for i,name in [(1,'noise-only'),(2,'normal-overlap'),(3,'quiet-overlap')]:
                t=target[i];e=estimate[i];gated=.5*e*(logits[i].sigmoid()>=.9)[:,None,None]
                rows.append(dict(trial=trial,basis=basis,kind=name,identityNormalizedResidual=float(identity[i].mean()),learnedNormalizedResidual=float((error[i]/den[i]).mean()),
                    fullStrengthUngatedSpectralResidualGainDb=db(t.square().sum())-db((t-e).square().sum()),
                    declaredGatedSpectralResidualGainDb=db(t.square().sum())-db((t-gated).square().sum()),
                    estimateToTargetPowerDb=db(e.square().sum())-db(t.square().sum()),
                    estimateDesiredCosine=float((e*t).sum()/(e.square().sum()*t.square().sum()).sqrt().clamp_min(1e-30))))
            if trial<4:
                parameters=list(model.parameters());norms={}
                for name,loss in [('residual',residual),('cleanWeighted',2*clean),('timeWeighted',.5*time),('classificationWeighted',.25*classification)]:
                    values=torch.autograd.grad(loss,parameters,retain_graph=True,allow_unused=True)
                    norms[name]=float(torch.stack([v.square().sum()for v in values if v is not None]).sum().sqrt())
                gradients.append(dict(trial=trial,basis=basis,weightedGradientNorms=norms))
            del mask,logits,estimate
summary={}
for basis in models:
    summary[basis]={}
    for kind in ['noise-only','normal-overlap','quiet-overlap']:
        r=[v for v in rows if v['basis']==basis and v['kind']==kind]
        summary[basis][kind]={key:float(np.median([v[key]for v in r]))for key in ['identityNormalizedResidual','learnedNormalizedResidual','fullStrengthUngatedSpectralResidualGainDb','declaredGatedSpectralResidualGainDb','estimateToTargetPowerDb','estimateDesiredCosine']}
result=dict(summary=summary,gradientSamples=gradients,rows=rows,scriptSha256=sha(Path(__file__)),
    scope='32 deterministic fresh mixtures from the same public training record pool, NOT held-out generalization evidence. No optimizer or weight updates. Head train() enables GRU backward only; architecture has no dropout/batchnorm. Gradient norms sampled in4 batches per head and do not alone prove causal loss dominance. Spectral paired residual includes speech changes, before quiet guard; not audible or waveform-quality acceptance.')
(out/'residual-objective-probe.json').write_text(json.dumps(result,indent=2));shutil.copyfile(Path(__file__),out/Path(__file__).name);print(json.dumps(dict(summary=summary,gradientSamples=gradients),indent=2))
