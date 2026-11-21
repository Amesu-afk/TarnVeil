"""Broad random paired mixtures with the explicit SI-SDR/asymmetric5 recipe."""
import argparse,hashlib,json,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from erb_core_model import ErbCoreCRN
from erb_recipe_losses import si_sdr_loss,asymmetric_spectral,zero_energy,speech_level
from click_peak_loss import fine_synthesize

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-training.json');sources=load(root/'training-sources.json');assert not(root/'training-result.json').exists()
for n,d in plan['sourceSha256'].items():assert sha(Path(__file__).parent/n)==d
torch.set_num_threads(2);torch.manual_seed(plan['seed']);rng=np.random.default_rng(plan['seed']);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
def read(r):
    assert sha(Path(r['path']))==r['sha256'];x,sr=sf.read(r['path'],dtype='float32',always_2d=True);assert sr==48000;return x.mean(1)
speech=[read(r)for r in sources['speech']];noise=[read(r)for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['mouse_click','real_mouse']];keyboard=[i for i in range(len(noise))if i not in mouse]
seen_speech=set();seen_noise=set();snr=[];event_stats=dict(anchoredToActiveSpeech=0,pairs=0);length=76800
def excerpt(wave,n):
    start=int(rng.integers(max(1,len(wave)-n+1)));part=wave[start:start+n];return np.pad(part,(0,max(0,n-len(part))))
def pair(quiet,step):
    i=int(rng.integers(len(speech)));seen_speech.add(i);s=excerpt(speech[i],length-4800);s=np.pad(s,(0,4800));rms=float(np.sqrt(np.mean(s.astype('float64')**2)))
    if rms<=1e-8:
        source=speech[i];peak=int(np.argmax(abs(source)));start=max(0,min(max(0,len(source)-(length-4800)),peak-(length-4800)//2));part=source[start:start+length-4800];s=np.pad(part,(0,length-len(part)));rms=float(np.sqrt(np.mean(s.astype('float64')**2)))
    assert rms>1e-8
    voice_db=float(rng.uniform(-48,-36)if quiet else rng.uniform(-30,-18));s=s*(10**(voice_db/20)/rms)
    # Keep the independently drawn voice level unless its actual source clips.
    if abs(s).max()>=.9:s=s*(.9/float(abs(s).max()))
    choices=mouse if(step+int(quiet))%2==0 else keyboard;j=int(rng.choice(choices));seen_noise.add(j);source=noise[j]
    if rng.random()<.5:
        cumulative=np.r_[0,np.cumsum(s.astype('float64')**2)];index=np.arange(length);energy=(cumulative[np.minimum(length,index+481)]-cumulative[np.maximum(0,index-480)])/960
        active=np.flatnonzero(energy>max(float(energy.max())*.1,1e-10));at=int(rng.choice(active))if len(active)else length//2
        peak=int(np.argmax(abs(source)));start=max(0,peak-at);placement=max(0,at-peak);n=np.zeros(length,dtype='float32');size=min(len(source)-start,length-placement);n[placement:placement+size]=source[start:start+size];event_stats['anchoredToActiveSpeech']+=1
    else:n=excerpt(source,length)
    maximum=float(abs(n).max())
    # A quiet background-only excerpt must not be amplified and relabelled as a
    # mechanical event. Retain an actual source event before independent scaling.
    if maximum<max(1e-10,float(abs(source).max())*.05):
        hits=np.flatnonzero(abs(source)>float(abs(source).max())*.1);event=int(rng.choice(hits));start=max(0,min(max(0,len(source)-length),event-int(rng.integers(480,length-480))));part=source[start:start+length];n=np.pad(part,(0,max(0,length-len(part))));maximum=float(abs(n).max())
    if maximum<=1e-10:
        peak=int(np.argmax(abs(source)));start=max(0,min(max(0,len(source)-length),peak-length//2));part=source[start:start+length];n=np.pad(part,(0,max(0,length-len(part))));maximum=float(abs(n).max())
    if maximum<=1e-10:raise RuntimeError('No usable noise in declared source')
    noise_db=float(rng.choice([-50,-42,-34,-26])+rng.uniform(-3,3));n=n*(10**(noise_db/20)/max(maximum,1e-10));x=s+n
    if abs(x).max()>=.98:raise RuntimeError('Mixture clips; source/gain needs audit')
    snr.append(float(10*np.log10(max(float(np.mean(s*s)),1e-20)/max(float(np.mean(n*n)),1e-20))));event_stats['pairs']+=1
    return s.astype('float32'),n.astype('float32')
model=ErbCoreCRN().cuda().train();optimizer=torch.optim.AdamW(model.parameters(),lr=.0003,weight_decay=0);window=torch.hann_window(480,device='cuda');history=[];started=time.monotonic()
print(json.dumps(dict(stage='training',steps=8000,parameters=sum(p.numel()for p in model.parameters()),speechFiles=len(speech),noiseFiles=len(noise))),flush=True)
for step in range(1,8001):
    sa,na=pair(False,step);sb,nb=pair(True,step);inputs=np.stack([sa+na,sb+nb,sa,sb,na,nb]);targets=np.stack([sa,sb,sa,sb,np.zeros_like(na),np.zeros_like(nb)])
    prefix=round([.1,1.,3.,6.][(step//20-1)%4]*48000)if step%20==0 else 0
    x=torch.tensor(np.pad(inputs,((0,0),(prefix,480))),device='cuda');truth=torch.tensor(np.pad(targets,((0,0),(prefix,480))),device='cuda')
    def stft(v):return torch.view_as_real(torch.stft(F.pad(v,(304,0)),512,240,480,window,center=False,return_complex=True).transpose(1,2))
    raw_spectrum=stft(x);target_spectrum=stft(truth);enhanced,_=model(raw_spectrum);wave=fine_synthesize(enhanced)[:,304:];n=wave.shape[-1];reference=truth[:,:n]
    si=si_sdr_loss(wave[:4],reference[:4]);asym=asymmetric_spectral(enhanced[:4],target_spectrum[:4],raw_spectrum[:4],5.)
    silence=zero_energy(wave[4:],x[4:,:n]);level=speech_level(wave[:4],reference[:4]);loss=si+asym+.5*silence+.1*level
    assert torch.isfinite(loss),(step,'loss')
    optimizer.zero_grad(set_to_none=True);loss.backward();norm=torch.nn.utils.clip_grad_norm_(model.parameters(),3);assert torch.isfinite(norm),(step,'gradient');optimizer.step()
    if step%200==0:
        row=dict(step=step,seconds=time.monotonic()-started,loss=float(loss.detach()),siSdr=float(si.detach()),asym5=float(asym.detach()),noiseEnergy=float(silence.detach()),level=float(level.detach()),gradientNorm=float(norm),speechSeen=len(seen_speech),noiseSeen=len(seen_noise),prefixSeconds=prefix/48000)
        history.append(row);(root/'training-progress.json').write_text(json.dumps(dict(history=history),indent=2),encoding='utf-8');print(json.dumps(row),flush=True)
    if step in [2000,4000,8000]:torch.save(dict(state={k:v.detach().cpu()for k,v in model.state_dict().items()},step=step),root/f'erb-core-{step}.pt')
result=dict(history=history,seconds=time.monotonic()-started,checkpointSha256=sha(root/'erb-core-8000.pt'),planSha256=sha(root/'plan-before-training.json'),parameters=sum(p.numel()for p in model.parameters()),speechFilesSeen=len(seen_speech),noiseFilesSeen=len(seen_noise),snrDistribution=dict(minimum=float(np.min(snr)),median=float(np.median(snr)),maximum=float(np.max(snr))),eventStats=event_stats,acceptedImprovement=False,productChanged=False)
(root/'training-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(stage='complete',seconds=result['seconds'],speechSeen=len(seen_speech),noiseSeen=len(seen_noise))),flush=True)
