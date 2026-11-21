"""Fit one scalar on training-only clean speech; never normalize test cases."""
import argparse,hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from erb_core_model import ErbCoreCRN
from click_peak_loss import fine_synthesize
p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();parent=a.output;root=parent/'calibrated-gain';root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
training=load(parent/'training-result.json');sources=load(parent/'training-sources.json');corpus=load(parent/'corpus.json');render=load(parent/'render-run.json')
assert sha(parent/'erb-core-8000.pt')==training['checkpointSha256']
selected=[]
for speaker in sorted({r['speaker']for r in sources['speech']}):selected.append(sorted((r for r in sources['speech']if r['speaker']==speaker),key=lambda r:r['path'])[0])
plan=dict(seed=2026102415,neuralCheckpointSha256=training['checkpointSha256'],speechSources=selected,voiceLevelsDbfs=[-24,-42],
    fit='One positive scalar minimizing mean clean-speech relative waveform error on training-source clips only. Same scalar applied to every output after synthesis/guard. No per-case target fit or loudness normalization.',
    modelWeightsChanged=False,validationUse='Earlier validation exposed a possible level bias and is now development for this calibration decision. Calibration parameter itself uses no validation input,targets or metrics; no independent acceptance claim.',
    sourceSha256=sha(Path(__file__)))
(root/'calibration-plan-before-fit.json').write_text(json.dumps(plan,indent=2),encoding='utf-8')
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False;model=ErbCoreCRN().cuda().eval();model.load_state_dict(torch.load(parent/'erb-core-8000.pt',map_location='cpu',weights_only=True)['state']);window=torch.hann_window(480,device='cuda');rows=[];numerator=denominator=0.
with torch.no_grad():
    for i,r in enumerate(selected):
        assert sha(Path(r['path']))==r['sha256'];wave,sr=sf.read(r['path'],dtype='float32',always_2d=True);assert sr==48000;wave=wave.mean(1);length=76800;peak=int(np.argmax(abs(wave)));start=max(0,min(max(0,len(wave)-length),peak-length//2));clip=wave[start:start+length];clip=np.pad(clip,(0,max(0,length-len(clip))));rms=float(np.sqrt(np.mean(clip.astype('float64')**2)));assert rms>1e-8
        for level in [-24,-42]:
            voice=clip*(10**(level/20)/rms)
            if abs(voice).max()>=.95:voice*=.95/float(abs(voice).max())
            prefix=round([.1,1.,3.,6.][i%4]*48000);raw=np.pad(voice,(prefix,48000));x=torch.tensor(raw[None],device='cuda');spectrum=torch.view_as_real(torch.stft(F.pad(x,(304,0)),512,240,480,window,center=False,return_complex=True).transpose(1,2));enhanced,_=model(spectrum);y=fine_synthesize(enhanced)[0,304:].cpu().numpy();truth=raw[:len(y)].astype('float64');y=y.astype('float64');power=float(truth@truth);cross=float(truth@y)/power;output_power=float(y@y)/power;numerator+=cross;denominator+=output_power
            rows.append(dict(speaker=r['speaker'],sourceSha256=r['sha256'],sourceOffset=start,levelDbfs=level,projectionGain=float(cross),outputPowerRatio=output_power))
gamma=numerator/denominator;assert np.isfinite(gamma)and gamma>0
result=dict(gamma=gamma,gainDb=float(20*np.log10(gamma)),trainingOnlyClips=len(rows),speakers=len(selected),rows=rows,
    parentTrainingResultSha256=sha(parent/'training-result.json'),planSha256=sha(root/'calibration-plan-before-fit.json'),neuralWeightsUnchanged=True)
(root/'calibration-result.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
new_rows=[]
for record in render['rows']:
    outputs={}
    for name,item in record['outputs'].items():
        if name=='oracle-guarded':outputs[name]=item;continue
        path=Path(item['path']);assert sha(path)==item['sha256'];y,sr=sf.read(path,dtype='float32');assert sr==48000;folder=root/name;folder.mkdir(exist_ok=True);destination=folder/path.name;sf.write(destination,(y*gamma).astype('float32'),48000,subtype='FLOAT');outputs[name]=dict(path=str(destination),sha256=sha(destination))
    new_rows.append(dict(id=record['id'],maximumInputDifference=0,outputs=outputs))
(root/'render-run.json').write_text(json.dumps(dict(complete=True,rows=new_rows,parentRenderSha256=sha(parent/'render-run.json'),gamma=gamma,oracleUnchangedDiagnostic=True),indent=2),encoding='utf-8')
for name in ['corpus.json','plan-before-training.json']:shutil.copyfile(parent/name,root/name)
metadata={**training,'gainCalibrationSha256':sha(root/'calibration-result.json'),'neuralWeightsUnchanged':True,'parentTrainingResultSha256':sha(parent/'training-result.json')}
(root/'training-result.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),root/Path(__file__).name)
print(json.dumps(dict(gamma=gamma,gainDb=result['gainDb'],trainingOnlyClips=len(rows),speakers=len(selected),neuralWeightsUnchanged=True),indent=2))
