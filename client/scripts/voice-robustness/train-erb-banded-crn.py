"""Fixed learnability pilot for ERB+causal2D+grouped-GRU+complex mask."""
import argparse,hashlib,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from erb_banded_crn import ErbBandedCRN,oracle_mask
from click_peak_loss import fine_synthesize

p=argparse.ArgumentParser();p.add_argument('lab',type=Path);p.add_argument('output',type=Path);a=p.parse_args();root=a.output;root.mkdir()
scripts=Path(__file__).parent;load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
corpus=load(a.lab/'voice-slowfast-learnedbank-20261024/corpus.json')
torch.set_num_threads(2);torch.manual_seed(2026102408);rng=np.random.default_rng(2026102408)
torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
model=ErbBandedCRN().cuda();parameters=sum(p.numel()for p in model.parameters())
source_names=['erb_banded_crn.py','test_erb_banded_crn.py',Path(__file__).name,'click_peak_loss.py']
source_hash={name:sha(scripts/name)for name in source_names}
plan=dict(seed=2026102408,steps=1200,snapshots=[600,1200],finalSnapshot=1200,parameters=parameters,
    architecture='48kHz,512FFT/480window/240hop fineSTFT.64 nonempty ERB-spaced bands plus full257-bin complex detail. Four causal5frequencyx3time convolution stages, frequency-only ERB interpolation, four independent recurrent band lanes sharing a two-layer160-unitGRU, causal transposed decoder and bounded real/imaginary complex ratio mask.',
    frontend='Reuse exact current JS fine-STFT grids and source sample clock. Causal100ms feature-level normalization with explicit absolute-level feature; transmitted input is never normalized. No VAD gate or inference skipping during speech.',
    initializer='From scratch. Zero mask head gives exact spectrum identity. No pretrained waveform model is reused. Small controlled learnability study, not equal-training-budget proof of architecture superiority.',
    state='Every causal convolution/deconvolution carries two input frames; per-frame normalization never crosses time; feature histories and grouped-GRU state carried. No future neural frames read.',
    training='Same48publictrain/24known-development scenes. Six strata normal/quiet mouse,normal/quiet keyboard,clean control,noise-only. Raw/pairedclean/physicalnoise triplets accumulated as three microbatches before one optimizer step. Preserve every original prefix; crop only known zero tail after last source activity plus100ms flush, never truncate pre-event state.',
    loss='Direct clean waveform reconstruction in known-noise support,10ms error tail,off-event and paired-clean whole/100ms preservation,noise-only-to-zero,complex spectrum error and continuous real/imaginary oracle-mask-logit supervision. No source labels at inference.',
    optimizer=dict(kind='AdamW',learningRate=.0003,weightDecay=0,gradientClip=3),
    qualityProfiles=['unguarded-diagnostic','current-protect12-bounded-v1-primary'],
    gates=dict(trainMedianEventErrorGainVsRawMinDb=3,cleanWholeRegressionVsCurrentMaxDb=.2,clean100msRegressionVsCurrentMaxDb=1,quietMixtureRegressionVsCurrentMaxDb=.2,eventMedianGainVsCurrentMinDb=1,eventP10RegressionVsCurrentMaxDb=.2),
    sourceSha256=source_hash,sourceCorpusSha256=sha(a.lab/'voice-slowfast-learnedbank-20261024/corpus.json'),
    modelBaselineSha256=sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx')),dspSha256=sha(Path('client/src/lib/audio/smartnetDsp.ts')),guardSha256=sha(Path('client/src/lib/audio/smartnetQuietProtection.ts')),
    boundary='One fixed pilot, no threshold/checkpoint selection from development. Closedp295/p300/p302 untouched. Public source recording/family split inherited; already exposeddevelopment is not fresh or physical evidence. No personal training,capture,app wiring or deployment. Native/Python timing is not a browser deadline claim.')
(root/'plan-before-training.json').write_text(json.dumps(plan,indent=2),encoding='utf-8');(root/'corpus.json').write_text(json.dumps(corpus,indent=2),encoding='utf-8')
for name in source_names:shutil.copyfile(scripts/name,root/name)
data={}
for key,r in corpus['registry'].items():
    assert sha(Path(r['wave']))==r['waveSha256'];x,sr=sf.read(r['wave'],dtype='float32');assert sr==48000 and len(x)==480000
    assert sha(Path(r['fine']))==r['hashes']['fine'];data[key]=dict(raw=torch.from_numpy(x),fine=torch.from_numpy(np.fromfile(r['fine'],dtype='float32').reshape(2200,257,2)))
records=[]
for s in corpus['cases']:
    if s['split']!='train':continue
    assert s.get('speechSource',{}).get('speaker')not in ['p295','p300','p302']
    n=data[s['registry']['noise']]['raw'].numpy();peak=float(abs(n).max());active=abs(n)>peak*.03 if peak else np.zeros(len(n),bool);cs=np.r_[0,np.cumsum(active,dtype='int64')];idx=np.arange(len(n));mask=(cs[np.minimum(len(n),idx+481)]-cs[np.maximum(0,idx-5760)])>0
    last=0
    for field in ['input','target','noise']:
        nonzero=np.flatnonzero(data[s['registry'][field]]['raw'].numpy()!=0)
        if len(nonzero):last=max(last,int(nonzero[-1]))
    hops=min(1100,max(12,int(np.ceil((last+4800)/480))));frames=hops*2;length=min(480000,hops*480-304)
    records.append(dict(scene=s,mask=torch.from_numpy(mask[:length].astype('float32')),frames=frames,length=length))
groups={(f,l):[r for r in records if r['scene']['kind']=='mixture'and r['scene']['family']==f and r['scene']['requestedSpeechRmsDbfs']==l]for f in ['mouse','keyboard']for l in [-24,-42]}
groups['clean']=[r for r in records if r['scene']['kind']=='control'];groups['noise']=[r for r in records if r['scene']['kind']=='noise-only'];schedule=[('mouse',-24),('mouse',-42),('keyboard',-24),('keyboard',-42),'clean','noise']
optimizer=torch.optim.AdamW(model.parameters(),lr=.0003,weight_decay=0);ratio=lambda x,y:torch.log1p(x/(y+1e-12));history=[];started=time.monotonic();model.train()
print(json.dumps(dict(stage='training',steps=1200,parameters=parameters,GRUparameters=sum(p.numel()for p in model.memory.parameters()))),flush=True)
for step in range(1,1201):
    group=groups[schedule[(step-1)%6]];record=group[int(rng.integers(len(group)))];s=record['scene'];length=record['length'];frames=record['frames'];mask=record['mask'].cuda();voice=data[s['registry']['target']]['raw'][:length].cuda();noise=data[s['registry']['noise']]['raw'][:length].cuda()
    optimizer.zero_grad(set_to_none=True);terms={}
    for branch,key in enumerate([s['registry'][name]for name in ['input','target','noise']]):
        raw=data[key]['raw'][:length].cuda();spectrum=data[key]['fine'][None,:frames].cuda()
        target=(data[s['registry']['target']]['fine'][None,:frames].cuda()if branch!=2 else torch.zeros_like(spectrum))
        wanted=voice if branch!=2 else torch.zeros_like(voice)
        enhanced,_,logits=model(spectrum,return_logits=True);wave=fine_synthesize(enhanced)[0,304:304+length];error=wave-wanted
        if branch==0:
            positive=ratio((error.square()*mask).sum(),(noise.square()*mask).sum()+1e-6*(raw.square()*mask).sum());outside=ratio((error.square()*(1-mask)).sum(),(voice.square()*(1-mask)).sum()+1e-6*voice.square().sum())
            ep=F.avg_pool1d(error[None,None].square(),480,stride=240)[0,0];npower=F.avg_pool1d(noise[None,None].square(),480,stride=240)[0,0];support=F.avg_pool1d(mask[None,None],480,stride=240)[0,0]>0
            values=torch.log1p(ep/(npower+.0001*voice.square().mean()+1e-12));tail=values[support].topk(max(1,int(support.sum())//5)).values.mean()if support.any()else error.sum()*0
            loss=positive+.5*outside+.25*tail;terms.update(positive=float(positive.detach()),outside=float(outside.detach()))
        elif branch==1:
            clean=ratio(error.square().sum(),voice.square().sum());cp=F.avg_pool1d(error[None,None].square(),4800,stride=2400)[0,0];sp=F.avg_pool1d(voice[None,None].square(),4800,stride=2400)[0,0]
            tail=torch.log1p(cp/(sp+.01*voice.square().mean()+1e-12)).topk(max(1,len(cp)//5)).values.mean();loss=2*clean+tail;terms['clean']=float(clean.detach())
        else:
            value=ratio(wave.square().sum(),noise.square().sum());loss=.5*value;terms['noiseOnly']=float(value.detach())
        power=spectrum.square().sum(-1);weights=power/power.sum(-1,keepdim=True).clamp_min(1e-20)
        desired=oracle_mask(spectrum,target).detach();logit_loss=(F.smooth_l1_loss(logits,desired,beta=1,reduction='none').mean(-1)*weights).sum(-1).mean()
        spectral=torch.log1p((enhanced-target).square().sum((-1,-2))/((target.square().sum((-1,-2))+.01*spectrum.square().sum((-1,-2))).clamp_min(1e-12))).mean()
        loss=loss+.2*spectral+.1*logit_loss;assert torch.isfinite(loss),(step,branch)
        loss.backward();terms['loss'+str(branch)]=float(loss.detach())
    norm=torch.nn.utils.clip_grad_norm_(model.parameters(),3);assert torch.isfinite(norm);optimizer.step()
    if step%100==0:
        row=dict(step=step,seconds=time.monotonic()-started,case=s['id'],gradientNorm=float(norm),**terms);history.append(row);(root/'training-progress.json').write_text(json.dumps(dict(history=history),indent=2),encoding='utf-8');print(json.dumps(row),flush=True)
    if step in [600,1200]:torch.save(dict(state={k:v.detach().cpu()for k,v in model.state_dict().items()},step=step,parameters=parameters),root/f'erb-crn-{step}.pt')
result=dict(history=history,seconds=time.monotonic()-started,parameters=parameters,checkpointSha256=sha(root/'erb-crn-1200.pt'),midpointSha256=sha(root/'erb-crn-600.pt'),planSha256=sha(root/'plan-before-training.json'),acceptedImprovement=False,productChanged=False)
(root/'training-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(stage='complete',seconds=result['seconds'])),flush=True)
