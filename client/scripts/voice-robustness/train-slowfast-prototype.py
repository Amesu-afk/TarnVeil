"""One slow/fast architecture pilot with paired clean/noise and full history."""
import argparse,hashlib,json,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from slowfast_waveform_model import JointSlowFast,smartnet_context

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-preparation.json');corpus=load(root/'corpus.json');assert corpus['planSha256']==sha(root/'plan-before-preparation.json')and not(root/'training-result.json').exists()
for name,digest in plan['sourceSha256'].items():assert sha(Path(__file__).parent/name)==digest
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.manual_seed(plan['seed']);rng=np.random.default_rng(plan['seed'])
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
parent=Path('output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt');checkpoint=torch.load(parent,map_location='cpu',weights_only=True)
assert sha(parent)=='51c55868bbccf29bff950bd8a5648ac7f0239d26fc75de2d1b29189633086748'
base=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval();base.load_state_dict(checkpoint['model']);model=JointSlowFast(base).cuda()
slow_names=('encoder1.','encoder2.','encoder3.','encoder4.','to_recurrent.','recurrent.')
slow_params=[p for n,p in model.slow.named_parameters()if n.startswith(slow_names)]
for p in model.slow.parameters():p.requires_grad_(False)
optimizer=torch.optim.AdamW([dict(params=list(model.fast.parameters()),lr=.0003),dict(params=slow_params,lr=.00001)],weight_decay=0)
data={}
for key,r in corpus['registry'].items():
    assert sha(Path(r['wave']))==r['waveSha256'];x,sr=sf.read(r['wave'],dtype='float32');assert sr==48000 and x.shape==(480000,)
    raw=torch.from_numpy(np.pad(x,(0,48000)))
    arrays={}
    for field,shape in [('long',(1100,513,2)),('fine',(1100,2,257,2))]:
        path=Path(r[field]);assert sha(path)==r['hashes'][field];arrays[field]=torch.from_numpy(np.fromfile(path,dtype='float32').reshape(shape))
    data[key]=dict(raw=raw,**arrays)
records=[]
for s in corpus['cases']:
    if s['split']!='train':continue
    noise=data[s['registry']['noise']]['raw'].numpy();active=abs(noise)>float(abs(noise).max())*.03 if abs(noise).max()>0 else np.zeros(len(noise),bool)
    # Label-only dilation,10ms before/120ms after; O(N), no giant pooling kernel.
    cs=np.r_[0,np.cumsum(active,dtype='int64')];index=np.arange(len(noise));mask=(cs[np.minimum(len(noise),index+481)]-cs[np.maximum(0,index-5760)])>0
    records.append(dict(scene=s,mask=torch.from_numpy(mask.astype('float32'))))
groups={(family,level):[r for r in records if r['scene']['kind']=='mixture'and r['scene']['family']==family and r['scene']['requestedSpeechRmsDbfs']==level]for family in ['mouse','keyboard']for level in [-24,-42]}
groups['clean']=[r for r in records if r['scene']['kind']=='control'];groups['noise']=[r for r in records if r['scene']['kind']=='noise-only']
schedule=[('mouse',-24),('mouse',-42),('keyboard',-24),('keyboard',-42),'clean','noise']
with torch.no_grad():
    test=next(iter(data.values()));long=test['long'][None,:8].cuda();fine=test['fine'][None,:8].cuda();h,q=model.slow.initial_state(1,'cuda')
    expected=model.slow(long,h,q,fine_spectrum=fine)[3];context,_,_=smartnet_context(model.slow,long,fine);actual=model.slow.auxiliary_head(context)
    context_error=float((expected-actual).abs().max());assert context_error<1e-7
preflight=dict(contextMatchesOriginalAuxiliaryMaximumDifference=context_error,fastParameters=sum(p.numel()for p in model.fast.parameters()),jointSlowParameters=sum(p.numel()for p in slow_params),parentCheckpointSha256=sha(parent),corpusSha256=sha(root/'corpus.json'))
(root/'preflight.json').write_text(json.dumps(preflight,indent=2),encoding='utf-8')
initial_fast={k:v.detach().cpu().clone()for k,v in model.fast.state_dict().items()};initial_slow={k:v.detach().cpu().clone()for k,v in model.slow.state_dict().items()}
mean_ratio=lambda numerator,denominator:torch.log1p(numerator/(denominator+1e-12))
windows={n:torch.hann_window(n,device='cuda')for n in [192,960]}
history=[];started=time.monotonic();model.train()
print(json.dumps(dict(stage='training',steps=1600,preflight=preflight)),flush=True)
for step in range(1,1601):
    if step==401:
        for p in slow_params:p.requires_grad_(True)
    group=groups[schedule[(step-1)%6]];record=group[int(rng.integers(len(group)))];s=record['scene'];keys=[s['registry'][key]for key in ['input','target','noise']]
    raw=torch.stack([data[k]['raw']for k in keys]).cuda();long=torch.stack([data[k]['long']for k in keys]).cuda();fine=torch.stack([data[k]['fine']for k in keys]).cuda();mask=record['mask'].cuda();voice=raw[1];noise=raw[2]
    y=model(raw,long,fine);error=y[0]-voice
    positive=mean_ratio((error.square()*mask).sum(),(noise.square()*mask).sum()+1e-6*(raw[0].square()*mask).sum())
    outside=mean_ratio((error.square()*(1-mask)).sum(),(voice.square()*(1-mask)).sum()+1e-6*voice.square().sum())
    clean=mean_ratio((y[1]-voice).square().sum(),voice.square().sum())
    cp=F.avg_pool1d((y[1]-voice)[None,None].square(),4800,stride=2400)[0,0];sp=F.avg_pool1d(voice[None,None].square(),4800,stride=2400)[0,0]
    clean_tail=torch.log1p(cp/(sp+.01*voice.square().mean()+1e-12)).topk(max(1,len(cp)//5)).values.mean()
    npower=F.avg_pool1d(noise[None,None].square(),480,stride=240)[0,0];epower=F.avg_pool1d(error[None,None].square(),480,stride=240)[0,0];support=F.avg_pool1d(mask[None,None],480,stride=240)[0,0]>0
    peak_values=torch.log1p(epower/(npower+.0001*voice.square().mean()+1e-12));peak=(peak_values[support].topk(max(1,int(support.sum())//5)).values.mean()if support.any()else error.sum()*0)
    noise_only=mean_ratio(y[2].square().sum(),noise.square().sum())
    spectral=error.sum()*0
    for n,window in windows.items():
        scale=voice.square().mean().sqrt().clamp_min(1e-6)
        estimate=torch.stft(y[:2]/scale,n,n//2,n,window,center=False,return_complex=True)
        target=torch.stft(voice[None].expand(2,-1)/scale,n,n//2,n,window,center=False,return_complex=True)
        spectral+=(torch.log1p(estimate.abs())-torch.log1p(target.abs())).square().mean()
    bank=model.fast.bank_regularizer();loss=positive+.5*outside+2*clean+clean_tail+.25*peak+.5*noise_only+.05*spectral+.01*bank
    assert torch.isfinite(loss),(step,s['id'])
    optimizer.zero_grad(set_to_none=True);loss.backward();norm=torch.nn.utils.clip_grad_norm_([p for p in model.parameters()if p.requires_grad],3);assert torch.isfinite(norm),(step,'gradient');optimizer.step()
    if step%100==0:
        row=dict(step=step,phase='fast-warmup'if step<=400 else'joint',seconds=time.monotonic()-started,case=s['id'],loss=float(loss.detach()),positive=float(positive.detach()),clean=float(clean.detach()),cleanTail=float(clean_tail.detach()),noiseOnly=float(noise_only.detach()),bank=float(bank.detach()),gradientNorm=float(norm))
        history.append(row);(root/'training-progress.json').write_text(json.dumps(dict(history=history),indent=2),encoding='utf-8');print(json.dumps(row),flush=True)
    if step in [400,1600]:torch.save(dict(state={k:v.detach().cpu()for k,v in model.state_dict().items()},config=checkpoint['model_config'],step=step),root/f'slowfast-{step}.pt')
changed_fast=[k for k,v in model.fast.state_dict().items()if not torch.equal(v.cpu(),initial_fast[k])];changed_slow=[k for k,v in model.slow.state_dict().items()if not torch.equal(v.cpu(),initial_slow[k])]
assert changed_fast and any(k.startswith('analysis.')for k in changed_fast)and any(k.startswith('synthesis.')for k in changed_fast)and changed_slow
result=dict(history=history,seconds=time.monotonic()-started,checkpointSha256=sha(root/'slowfast-1600.pt'),warmupCheckpointSha256=sha(root/'slowfast-400.pt'),
    planSha256=sha(root/'plan-before-preparation.json'),changedFast=changed_fast,changedSlow=changed_slow,acceptedImprovement=False,productChanged=False)
(root/'training-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(stage='complete',seconds=result['seconds'],changedFastTensors=len(changed_fast),changedSlowTensors=len(changed_slow))),flush=True)
