"""Freeze broad public training sources and source-disjoint validation mixtures."""
import argparse,hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
from voice_source_contract import reject_overlap,canonical_family
from voice_training_cases import scale_voice,scale_noise,place

p=argparse.ArgumentParser();p.add_argument('lab',type=Path);p.add_argument('output',type=Path);a=p.parse_args();root=a.output;root.mkdir();scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
source_path=a.lab/'voice-learnability-v1-20261023/input-sources.json';sources=load(source_path);reject_overlap(sources['noise'],sources['validation']['noise'])
assert not {r['speaker']for r in sources['speech']}&{r['speaker']for r in sources['validation']['speech']}
assert not {r['speaker']for r in sources['speech']+sources['validation']['speech']}&{'p295','p300','p302'}
durations={}
for name,part in [('train',sources),('validation',sources['validation'])]:
    durations[name]={}
    for kind in ['speech','noise']:
        seconds=0
        for r in part[kind]:assert sha(Path(r['path']))==r['sha256'];seconds+=sf.info(r['path']).duration
        durations[name][kind+'Minutes']=seconds/60
names=['erb_core_model.py','erb_recipe_losses.py','test_erb_core_recipe.py','erb_banded_crn.py','voice_source_contract.py','voice_training_cases.py','click_peak_loss.py','train-erb-core-recipe.py',Path(__file__).name]
source_hash={n:sha(scripts/n)for n in names}
plan=dict(seed=2026102411,steps=8000,snapshots=[2000,4000,8000],finalSnapshot=8000,
    architecture='Heavy encoder/groupedGRU/decoder operate on64ERB bands only. Full257-bin complex STFT bypasses the core. ERB code is expanded to FFT bins; a shared13->16->2 pointwise1x1 head adds cheap phase/detail correction. No second full-spectrum convolutional encoder.',
    loss='SI-SDR on speech references (normalized by20,capped -30..60dB),plus compressed spectral asymmetric underestimation loss5,plus explicit noise-only output energy and speech absolute-level controls. Pure-zero SI-SDR excluded. No statement that5 is universally optimal.',
    coefficients=dict(siSdr=1,asymmetricSpectrum=1,noiseEnergy=.5,speechLevel=.1),
    training='Two independently scaled speech/noise mixtures per update,one normal andonequiet,with their pairedclean and noise-only controls (six examples). Peak of recorded mouse/keyboard anchored to active speech in half the pairs. Full recordings are eligible,not just first10s. Every20th update includes a0.1/1/3/6s zero prefix; no reset at speech start.',
    levels=dict(normalVoiceRmsDbfs=[-30,-18],quietVoiceRmsDbfs=[-48,-36],noisePeakCentersDbfs=[-50,-42,-34,-26],noisePeakJitterDb=3),
    optimizer=dict(kind='AdamW',learningRate=.0003,weightDecay=0,gradientClip=3),
    sourceManifestSha256=sha(source_path),sourceSha256=source_hash,durations=durations,
    gates=dict(cleanWholeRegressionMaxDb=.2,cleanWorst100msRegressionMaxDb=1,quietMixtureRegressionMaxDb=.2,eventMedianPeakGainMinDb=1,eventP10RegressionMaxDb=.2,noiseOnlyPeakRegressionMaxDb=.2),
    baselineModelSha256=sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx')),dspSha256=sha(Path('client/src/lib/audio/smartnetDsp.ts')),guardSha256=sha(Path('client/src/lib/audio/smartnetQuietProtection.ts')),
    boundary='Public369speech/127noise training files,not hours of unique clicks. Validation75speech/9noise files are excluded by speaker/recording family from this run. Known72 are continuity checks; new24mixtures are frozen before training but source pools have prior experimental exposure. Reservedp295/p300/p302 untouched. No private capture,enrollment,app change or deployment.')
(root/'plan-before-training.json').write_text(json.dumps(plan,indent=2),encoding='utf-8');(root/'training-sources.json').write_text(json.dumps(sources,indent=2),encoding='utf-8')
for n in names:shutil.copyfile(scripts/n,root/n)
known=load(a.lab/'voice-slowfast-learnedbank-20261024/corpus.json');cases=[dict(s,evaluationGroup='known72')for s in known['cases']]
rng=np.random.default_rng(2026102412);part=sources['validation'];folder=root/'new-validation';folder.mkdir();fresh=[];used={s.get('speechSource',{}).get('sha256')for s in known['cases']}
def read(row):
    x,sr=sf.read(row['path'],dtype='float32',always_2d=True);assert sr==48000;return x.mean(1)
def speech_clip(row):
    x=read(row);n=76800;start=int(rng.integers(max(1,len(x)-n+1)));return np.pad(x[start:start+n],(0,max(0,n-len(x[start:start+n])))),start
def noise_clip(row,event_at):
    x=read(row);peak=int(np.argmax(abs(x)));source=max(0,peak-event_at);dest=max(0,event_at-peak);result=np.zeros(76800,dtype='float32');n=min(len(x)-source,len(result)-dest);result[dest:dest+n]=x[source:source+n];return result
def save(kind,index,s,n,prefix,metadata):
    start=round(prefix*48000);speech=place(s,480000,start);noise=place(n,480000,start);raw=speech+noise;assert abs(raw).max()<.98
    ident=f'new24-{kind}-{index:02d}';record=dict(id=ident,kind=kind,split='development',family=metadata.pop('family',kind),evaluationGroup='new24',activeStartSeconds=prefix,activeEndSeconds=prefix+1.6,**metadata)
    for key,wave in [('input',raw),('target',speech),('noise',noise)]:
        path=folder/(ident+'-'+key+'.wav');sf.write(path,wave,48000,subtype='FLOAT');record[key]=str(path);record[key+'Sha256']=sha(path)
    record['baselineFile']=str(folder/'current-reference'/(ident+'.wav'));record['baselineSha256']=None;fresh.append(record)
speakers=sorted({r['speaker']for r in part['speech']});zero=np.zeros(76800,dtype='float32')
for i,speaker in enumerate(speakers):
    choices=[r for r in part['speech']if r['speaker']==speaker and r['sha256']not in used];assert len(choices)>=2
    for j,level in enumerate([-24,-42]):
        speech_row=choices[j];used.add(speech_row['sha256']);s,offset=speech_clip(speech_row);s=scale_voice(s,level);family='mouse'if(i+j)%2==0 else'keyboard'
        noises=[r for r in part['noise']if(r['kind']in ['mouse_click','real_mouse'])==(family=='mouse')];noise_row=noises[(i+j)%len(noises)];event=9600+12000*((i+j)%5);n=scale_noise(noise_clip(noise_row,event),[-26,-34,-42,-50][(i+j)%4]);prefix=[.1,1.,3.,6.][(i+j)%4]
        save('mixture',i*2+j,s,n,prefix,dict(family=family,speechSource=speech_row,speechOffset=offset,noiseSource=noise_row,requestedSpeechRmsDbfs=level,eventSample=round(prefix*48000)+event))
for i in range(4):
    choices=[r for r in part['speech']if r['sha256']not in used];r=choices[i];used.add(r['sha256']);s,offset=speech_clip(r);level=-24 if i<2 else-42
    save('control',i,scale_voice(s,level),zero,[.1,1.,3.,6.][i],dict(speechSource=r,speechOffset=offset,requestedSpeechRmsDbfs=level))
for i in range(2):
    r=part['noise'][i];save('noise-only',i,zero,scale_noise(noise_clip(r,24000),[-26,-42][i]),[1.,3.][i],dict(noiseSource=r))
for i in range(2):save('silence',i,zero,zero,[.1,6.][i],{})
assert len(fresh)==24
(folder/'cases.json').write_text(json.dumps(dict(rate=48000,cases=fresh,boundary=plan['boundary']),indent=2),encoding='utf-8')
(root/'cases-before-training.json').write_text(json.dumps(dict(cases=cases+fresh,registry=known['registry'],sourceManifestSha256=sha(source_path)),indent=2),encoding='utf-8')
print(json.dumps(dict(root=str(root),trainingSpeech=len(sources['speech']),trainingNoise=len(sources['noise']),frozenEvaluationCases=len(cases)+len(fresh),durations=durations),indent=2))
