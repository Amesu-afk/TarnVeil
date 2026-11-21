"""One fixed follow-up: supervise actual physical noise in the learned basis."""
import argparse,hashlib,json,shutil,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from slowfast_waveform_model import JointSlowFast

p=argparse.ArgumentParser();p.add_argument('parent',type=Path);a=p.parse_args();parent=a.parent;root=parent/'latent-supervision-800';root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
corpus=load(parent/'corpus.json');original=load(parent/'plan-before-preparation.json');study=load(parent/'training-result.json');assert sha(parent/'slowfast-1600.pt')==study['checkpointSha256']
plan={**original,'steps':800,'snapshots':[800],'finalSnapshot':800,'seed':2026102406,
    'warmStartSha256':study['checkpointSha256'],'parentDiagnosticSha256':sha(parent/'component-diagnostic.json'),
    'architectureChangedFromParent':False,'frozenBank':True,
    'lossAddition':'1x normalized known-physical-noise latent component fit on mixtures,0.5x noise-only latent fit,2x clean latent-to-zero. Targets are E(actual noise), clamped to the existing reachable coefficient interval for that input, detached. Linear learned analysis, not a conditional y/x attribution. No true noise at inference.',
    'training':'Same48train/24already exposeddevelopment. Full raw/pairedclean/noise triplets,11s. Fixed800final only; no snapshot search. Learned analysis/synthesis frozen to avoid moving/collapsing targets. Slow context and temporal/common decoder train jointly.',
    'optimizer':{'fastLearningRate':.0001,'slowJointLearningRate':.000005,'gradientClip':3},
    'trainerSha256':sha(Path(__file__)),'modelSourceSha256':sha(Path(__file__).parent/'slowfast_waveform_model.py')}
(root/'plan-before-preparation.json').write_text(json.dumps(plan,indent=2),encoding='utf-8');shutil.copyfile(parent/'corpus.json',root/'corpus.json');shutil.copyfile(Path(__file__),root/Path(__file__).name)
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.manual_seed(plan['seed']);rng=np.random.default_rng(plan['seed']);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load(parent/'slowfast-1600.pt',map_location='cpu',weights_only=True);model=JointSlowFast(TarnVeilSmartNet(SmartNetConfig(**checkpoint['config']))).cuda();model.load_state_dict(checkpoint['state']);initial={k:v.cpu().clone()for k,v in model.state_dict().items()}
slow_names=('encoder1.','encoder2.','encoder3.','encoder4.','to_recurrent.','recurrent.')
for n,p in model.slow.named_parameters():p.requires_grad_(n.startswith(slow_names))
for p in model.fast.analysis.parameters():p.requires_grad_(False)
for p in model.fast.synthesis.parameters():p.requires_grad_(False)
optimizer=torch.optim.AdamW([dict(params=[p for p in model.fast.parameters()if p.requires_grad],lr=.0001),dict(params=[p for p in model.slow.parameters()if p.requires_grad],lr=.000005)],weight_decay=0)
data={}
for key,r in corpus['registry'].items():
    assert sha(Path(r['wave']))==r['waveSha256'];x,sr=sf.read(r['wave'],dtype='float32');assert sr==48000
    arrays=dict(raw=torch.from_numpy(np.pad(x,(0,48000))))
    for field,shape in [('long',(1100,513,2)),('fine',(1100,2,257,2))]:
        path=Path(r[field]);assert sha(path)==r['hashes'][field];arrays[field]=torch.from_numpy(np.fromfile(path,dtype='float32').reshape(shape))
    data[key]=arrays
records=[]
for s in corpus['cases']:
    if s['split']!='train':continue
    noise=data[s['registry']['noise']]['raw'].numpy();active=abs(noise)>float(abs(noise).max())*.03 if abs(noise).max()>0 else np.zeros(len(noise),bool)
    cs=np.r_[0,np.cumsum(active,dtype='int64')];i=np.arange(len(noise));mask=(cs[np.minimum(len(noise),i+481)]-cs[np.maximum(0,i-5760)])>0
    records.append(dict(scene=s,mask=torch.from_numpy(mask.astype('float32'))))
groups={(f,l):[r for r in records if r['scene']['kind']=='mixture'and r['scene']['family']==f and r['scene']['requestedSpeechRmsDbfs']==l]for f in ['mouse','keyboard']for l in [-24,-42]}
groups['clean']=[r for r in records if r['scene']['kind']=='control'];groups['noise']=[r for r in records if r['scene']['kind']=='noise-only'];schedule=[('mouse',-24),('mouse',-42),('keyboard',-24),('keyboard',-42),'clean','noise']
tap={};hooks=[model.fast.analysis.register_forward_hook(lambda _m,_i,y:tap.update(coefficients=y)),model.fast.head.register_forward_hook(lambda _m,_i,y:tap.update(parameters=y))]
ratio=lambda a,b:torch.log1p(a/(b+1e-12));history=[];started=time.monotonic();model.train();windows={n:torch.hann_window(n,device='cuda')for n in [192,960]}
print(json.dumps(dict(stage='latent-training',steps=800,frozenBank=True)),flush=True)
for step in range(1,801):
    group=groups[schedule[(step-1)%6]];record=group[int(rng.integers(len(group)))];s=record['scene'];keys=[s['registry'][k]for k in ['input','target','noise']]
    raw=torch.stack([data[k]['raw']for k in keys]).cuda();long=torch.stack([data[k]['long']for k in keys]).cuda();fine=torch.stack([data[k]['fine']for k in keys]).cuda();mask=record['mask'].cuda();voice=raw[1];noise=raw[2]
    y=model(raw,long,fine);coeff=tap['coefficients'];parameters=tap['parameters'];padded=F.pad(raw[:,None],(144,144));power=F.avg_pool1d(padded.square(),192,stride=48);scale=torch.where(power>0,power.clamp_min(1e-20).sqrt(),torch.zeros_like(power))
    gain,addition=parameters.chunk(2,1);predicted=torch.tanh(gain)*coeff+.1*torch.tanh(addition)*scale
    with torch.no_grad():
        physical=coeff[2].detach();targets=[]
        for branch in [0,2]:
            bound=coeff[branch].abs()+.1*scale[branch];targets.append(physical.clamp(-bound,bound))
        event=physical.square().mean(0);support=(event>event.max()*.001)&(event>1e-20)
    latent_mix=ratio(((predicted[0]-targets[0]).square()*support).sum(),(targets[0].square()*support).sum())
    latent_noise=ratio(((predicted[2]-targets[1]).square()*support).sum(),(targets[1].square()*support).sum())
    latent_clean=ratio(predicted[1].square().sum(),coeff[1].square().sum())
    error=y[0]-voice;positive=ratio((error.square()*mask).sum(),(noise.square()*mask).sum()+1e-6*(raw[0].square()*mask).sum());outside=ratio((error.square()*(1-mask)).sum(),(voice.square()*(1-mask)).sum()+1e-6*voice.square().sum())
    clean=ratio((y[1]-voice).square().sum(),voice.square().sum());cp=F.avg_pool1d((y[1]-voice)[None,None].square(),4800,stride=2400)[0,0];sp=F.avg_pool1d(voice[None,None].square(),4800,stride=2400)[0,0]
    clean_tail=torch.log1p(cp/(sp+.01*voice.square().mean()+1e-12)).topk(max(1,len(cp)//5)).values.mean()
    npower=F.avg_pool1d(noise[None,None].square(),480,stride=240)[0,0];epower=F.avg_pool1d(error[None,None].square(),480,stride=240)[0,0];es=F.avg_pool1d(mask[None,None],480,stride=240)[0,0]>0
    peaks=torch.log1p(epower/(npower+.0001*voice.square().mean()+1e-12));peak=peaks[es].topk(max(1,int(es.sum())//5)).values.mean()if es.any()else error.sum()*0
    noise_only=ratio(y[2].square().sum(),noise.square().sum());spectral=error.sum()*0
    for n,window in windows.items():
        reference_scale=voice.square().mean().sqrt().clamp_min(1e-6);a=torch.stft(y[:2]/reference_scale,n,n//2,n,window,center=False,return_complex=True);b=torch.stft(voice[None].expand(2,-1)/reference_scale,n,n//2,n,window,center=False,return_complex=True);spectral+=(torch.log1p(a.abs())-torch.log1p(b.abs())).square().mean()
    loss=positive+.5*outside+2*clean+clean_tail+.25*peak+.5*noise_only+.05*spectral+latent_mix+.5*latent_noise+2*latent_clean
    assert torch.isfinite(loss)
    optimizer.zero_grad(set_to_none=True);loss.backward();norm=torch.nn.utils.clip_grad_norm_([p for p in model.parameters()if p.requires_grad],3);assert torch.isfinite(norm);optimizer.step()
    if step%100==0:
        row=dict(step=step,seconds=time.monotonic()-started,case=s['id'],loss=float(loss.detach()),positive=float(positive.detach()),latentMix=float(latent_mix.detach()),latentNoise=float(latent_noise.detach()),clean=float(clean.detach()),gradientNorm=float(norm));history.append(row);(root/'training-progress.json').write_text(json.dumps(dict(history=history),indent=2),encoding='utf-8');print(json.dumps(row),flush=True)
for hook in hooks:hook.remove()
state={k:v.detach().cpu()for k,v in model.state_dict().items()};assert all(torch.equal(v,initial[k])for k,v in state.items()if k.startswith(('fast.analysis.','fast.synthesis.')))
torch.save(dict(state=state,config=checkpoint['config'],step=800),root/'slowfast-800.pt')
result=dict(history=history,seconds=time.monotonic()-started,checkpointSha256=sha(root/'slowfast-800.pt'),parentCheckpointSha256=study['checkpointSha256'],planSha256=sha(root/'plan-before-preparation.json'),
    bankFrozenExact=True,changedTensors=[k for k,v in state.items()if not torch.equal(v,initial[k])],acceptedImprovement=False,productChanged=False)
(root/'training-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(stage='complete',seconds=result['seconds'])),flush=True)
