"""Versioned disjoint public sources and fixed training/validation scenes."""
import collections,hashlib,json,random,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
from voice_source_contract import canonical_family,reject_overlap
from voice_training_cases import compose,place,scale_voice,scale_noise,RATE
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-learnability-v1-20261023';root.mkdir(exist_ok=True)
assert not(root/'input-sources.json').exists()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
original_path=base/'voice-overlap-general-20261022/input-sources.json';original=load(original_path)
evaluation=[];known_speakers=set()
manifests=[Path(r['path'])for r in original['evaluationManifests']]+[base/'voice-click-fused-reserve-20261022/click/cases.json',Path('D:/RuDiscord_test/output/voice-quiet-click-validation-20261021/click/cases.json')]
for p in manifests:
    data=load(p);evaluation+=data['noiseSources'];known_speakers.update(r['speaker']for r in data['speechSources'])
forbidden={canonical_family(r)for r in evaluation}
forbidden.update(canonical_family(s)for s in original['coverageExtension']['excludedGroups'])
reserved={'p295','p300','p302'};noise=[];removed=[]
for row in original['noise']:
    p=Path(row['path']);assert sha(p)==row['sha256'];r={**row,'canonicalFamily':canonical_family(row)}
    (removed if r['canonicalFamily']in forbidden else noise).append(r)
speech=[]
for row in original['speech']:
    p=Path(row['path']);assert sha(p)==row['sha256']
    if row['speaker']in known_speakers|reserved:raise ValueError('Excluded speaker in training input')
    speech.append(row)
reject_overlap(noise,evaluation)
selector=random.Random(2026102330);speakers=sorted({r['speaker']for r in speech});selector.shuffle(speakers);validation_speakers=set(speakers[:8])
families={canonical_family(r)for r in noise};validation_families=set()
for kind,count in [('real_mouse',4),('mouse_click',2),('computer_keyboard',1),('typing',1)]:
    choices=sorted({r['canonicalFamily']for r in noise if r['kind']==kind}-validation_families);selector.shuffle(choices);validation_families.update(choices[:count])
train=dict(speech=[r for r in speech if r['speaker']not in validation_speakers],noise=[r for r in noise if r['canonicalFamily']not in validation_families])
validation=dict(speech=[r for r in speech if r['speaker']in validation_speakers],noise=[r for r in noise if r['canonicalFamily']in validation_families])
reject_overlap(train['noise'],validation['noise']);assert not {r['speaker']for r in train['speech']}&{r['speaker']for r in validation['speech']}
manifest=dict(schemaVersion=2,seed=2026102330,speech=train['speech'],noise=train['noise'],validation=validation,
    originalManifestSha256=sha(original_path),removedForFamilyOverlap=removed,forbiddenFamilies=sorted(forbidden),reservedSpeakersUntouched=sorted(reserved),
    coverageGaps=['No eligible real_trackpad recording after conservative MacBook family exclusion. Acquire independent sources before claiming trackpad generalization.','Current speech is read VCTK; attenuated speech is not natural whispered speech or multilingual certification.'],
    contractSha256=sha(Path(__file__).parent/'voice_source_contract.py'),
    scope='New fixed experiment only. Original manifests/models/results preserved. Training/validation disjoint by canonical recording family and speaker; actual physical-device identity and original v54 training exposure are unknown. Reserved voices are not opened.')
(root/'input-sources.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8')
cache={}
def read(row):
    if row['path']not in cache:
        x,sr=sf.read(row['path'],dtype='float32',always_2d=True);assert sr==RATE;cache[row['path']]=x.mean(1)
    return cache[row['path']]
def excerpt(row,rng,n):
    x=read(row);start=int(rng.integers(max(1,len(x)-n+1)));clip=x[start:start+n]
    return np.pad(clip,(0,max(0,n-len(clip)))),start
def event_excerpt(row,n,event_at):
    x=read(row)[:RATE*10];peak=int(np.argmax(abs(x)));source_start=max(0,peak-event_at);target_start=max(0,event_at-peak);size=min(len(x)-source_start,n-target_start)
    result=np.zeros(n,dtype='float32');result[target_start:target_start+size]=x[source_start:source_start+size]
    return result,dict(sourceStart=source_start,placement=target_start,sourcePeak=peak,event=event_at)
def make_cases(split,count_mix,count_clean,count_noise,count_silence,seed):
    part=train if split=='train'else validation;rng=np.random.default_rng(seed);folder=root/split;folder.mkdir();cases=[];n=76800
    voices=list(part['speech']);rng.shuffle(voices);mouse=[r for r in part['noise']if r['kind']in ['real_mouse','real_trackpad','mouse_click']];rng.shuffle(mouse)
    prefixes=list(np.tile([.1,1.,3.,6.],max(1,(count_mix+3)//4)))[:count_mix];rng.shuffle(prefixes)
    def save(kind,index,x,s,z,prefix,metadata):
        total=RATE*10;x=np.pad(x,(0,total-len(x)));s=np.pad(s,(0,total-len(s)));z=np.pad(z,(0,total-len(z)))
        ident=f'{split}-{kind}-{index:02d}'
        record=dict(id=ident,kind=kind,input=str(folder/(ident+'-input.wav')),target=str(folder/(ident+'-speech.wav')),noise=str(folder/(ident+'-noise.wav')),
            activeStartSeconds=prefix,activeEndSeconds=prefix+n/RATE,**metadata)
        for key,wave in [('input',x),('target',s),('noise',z)]:
            assert len(wave)==480000 and np.isfinite(wave).all();sf.write(record[key],wave,RATE,subtype='FLOAT');record[key+'Sha256']=sha(Path(record[key]))
        assert np.max(abs(x-(s+z)))<1e-7;cases.append(record)
    for i in range(count_mix):
        voice=voices[i%len(voices)];source=mouse[i%len(mouse)];s,start=excerpt(voice,rng,n);event_at=[9600,24000,48000,62400][i%4];z,event=event_excerpt(source,n,event_at)
        voice_db=-24 if i<count_mix//2 else -42;noise_db=[-26,-34,-42,-50][i%4];prefix=float(prefixes[i]);x,s,z=compose(s,z,voice_db,noise_db,prefix)
        save('mixture',i,x,s,z,prefix,dict(speechSource=voice,noiseSource=source,speechOffset=start,eventSample=round(prefix*RATE)+event_at,requestedSpeechRmsDbfs=voice_db,requestedNoisePeakDbfs=noise_db,eventPlacement=event))
    for i in range(count_clean):
        voice=voices[(i+count_mix)%len(voices)];s,start=excerpt(voice,rng,n);prefix=[.1,1.,3.,6.][i%4];level=-24 if i<count_clean//2 else -42
        s=place(scale_voice(s,level),RATE*10,round(prefix*RATE));save('control',i,s,s,np.zeros_like(s),prefix,dict(speechSource=voice,speechOffset=start,requestedSpeechRmsDbfs=level))
    for i in range(count_noise):
        source=part['noise'][(i+count_mix)%len(part['noise'])];z,event=event_excerpt(source,n,24000);prefix=[.1,1.,3.,6.][i%4];level=[-26,-34,-42,-50][i%4]
        z=place(scale_noise(z,level),RATE*10,round(prefix*RATE));save('noise-only',i,z,np.zeros_like(z),z,prefix,dict(noiseSource=source,requestedNoisePeakDbfs=level,eventPlacement=event))
    for i in range(count_silence):
        prefix=[.1,1.,3.,6.][i%4];zero=np.zeros(RATE*10,dtype='float32');save('silence',i,zero,zero,zero,prefix,{})
    data=dict(rate=RATE,seed=seed,cases=cases,boundary='Fixed learnability '+split+' scenes, no personal audio. Same-core loudness is varied independently for speech/noise. Zero padding only, no repeated short noise, no normalization at listening. Exact source hashes and offsets retained.')
    (folder/'cases.json').write_text(json.dumps(data,indent=2),encoding='utf-8');return data
training=make_cases('train',16,8,4,4,2026102331);valid=make_cases('validation',8,4,2,2,2026102332)
summary=dict(trainSpeechFiles=len(train['speech']),trainSpeakers=len({r['speaker']for r in train['speech']}),trainNoiseFiles=len(train['noise']),trainNoiseFamilies=len({r['canonicalFamily']for r in train['noise']}),validationSpeakers=len(validation_speakers),validationNoiseFamilies=len(validation_families),removedNoiseFiles=len(removed),removedFamilies=sorted({r['canonicalFamily']for r in removed}),eligibleTrackpadFiles=sum(r['kind']=='real_trackpad'for r in noise),trainingCases=len(training['cases']),validationCases=len(valid['cases']),independentLevelPairs=sorted({(r['requestedSpeechRmsDbfs'],r['requestedNoisePeakDbfs'])for r in training['cases']if r['kind']=='mixture'}),sourceManifestSha256=sha(root/'input-sources.json'),trainCasesSha256=sha(root/'train/cases.json'),validationCasesSha256=sha(root/'validation/cases.json'))
(root/'preparation.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
for name in [Path(__file__).name,'voice_source_contract.py','voice_training_cases.py','safe_projection_loss.py','test_voice_training_contract.py']:
    shutil.copyfile(Path(__file__).parent/name,root/name)
print(json.dumps(summary,indent=2))
