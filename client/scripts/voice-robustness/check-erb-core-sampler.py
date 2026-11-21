"""Train-only sampler and compute checks before the longer fixed run."""
import argparse,ast,json,time,hashlib
from pathlib import Path
import numpy as np
import torch
import soundfile as sf
from erb_core_model import ErbCoreCRN
from erb_banded_crn import ErbBandedCRN
from erb_recipe_losses import si_sdr_loss,asymmetric_spectral,zero_energy,speech_level
from click_peak_loss import fine_synthesize
p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
plan=json.loads((root/'plan-before-training.json').read_text());sources=json.loads((root/'training-sources.json').read_text());sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
trainer=root/'train-erb-core-recipe.py';tree=ast.parse(trainer.read_text());rng=np.random.default_rng(plan['seed']);length=76800;seen_speech=set();seen_noise=set();snr=[];event_stats=dict(anchoredToActiveSpeech=0,pairs=0)
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in ['read','excerpt','pair']],type_ignores=[]),str(trainer),'exec'),globals())
speech=[read(r)for r in sources['speech']];noise=[read(r)for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['mouse_click','real_mouse']];keyboard=[i for i in range(len(noise))if i not in mouse]
for i in range(1000):s,n=pair(bool(i%2),i//2);assert np.isfinite(s+n).all()and np.max(abs(s+n))<.98 and np.max(abs(n))>0
torch.set_num_threads(1);torch.manual_seed(2026102413);probe=torch.randn(1,160,257,2)*.02;cpu={}
for name,model in [('old-heavy-full-spectrum',ErbBandedCRN()),('new-erb-core',ErbCoreCRN())]:
    model.eval();state=None;times=[]
    with torch.no_grad():
        for i in range(160):
            started=time.perf_counter();_,state=model(probe[:,i:i+1],state)
            if i>=30:times.append((time.perf_counter()-started)*1000)
    cpu[name]=dict(parameters=sum(p.numel()for p in model.parameters()),p50=float(np.median(times)),p95=float(np.percentile(times,95)),maximum=float(np.max(times)),threads=1)
torch.set_num_threads(2);model=ErbCoreCRN().cuda();sa,na=pair(False,1001);sb,nb=pair(True,1002);x=torch.tensor(np.stack([sa+na,sb+nb,sa,sb,na,nb]),device='cuda');reference=torch.tensor(np.stack([sa,sb,sa,sb,np.zeros_like(na),np.zeros_like(nb)]),device='cuda');window=torch.hann_window(480,device='cuda')
grid=lambda y:torch.view_as_real(torch.stft(torch.nn.functional.pad(y,(304,0)),512,240,480,window,center=False,return_complex=True).transpose(1,2))
raw=grid(x);target=grid(reference);enhanced,_=model(raw);wave=fine_synthesize(enhanced)[:,304:];n=wave.shape[-1];truth=reference[:,:n]
loss=si_sdr_loss(wave[:4],truth[:4])+asymmetric_spectral(enhanced[:4],target[:4],raw[:4],5)+.5*zero_energy(wave[4:],x[4:,:n])+.1*speech_level(wave[:4],truth[:4]);loss.backward()
assert torch.isfinite(loss)and all(torch.isfinite(p.grad).all()for p in model.parameters()if p.grad is not None)
result=dict(samplerPairs=1002,speechFilesExercised=len(seen_speech),noiseFilesExercised=len(seen_noise),samplerSnrDb=dict(minimum=float(np.min(snr)),median=float(np.median(snr)),maximum=float(np.max(snr))),
    cpuSameBackend=cpu,initialRecipeLoss=float(loss.detach()),finiteInitialGradients=True,trainerSha256=sha(trainer),sourceSha256=sha(Path(__file__)),boundary='Train-only generation check. Fresh native one-thread PyTorch comparison with same input/state protocol; no STFT,guard,codec,Worker/WASM or microphone evidence.')
(root/'preflight.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result,indent=2))
