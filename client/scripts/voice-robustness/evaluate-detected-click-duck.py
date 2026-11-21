"""Fixed bounded event attenuation after primary PCM; public development only."""
import hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-detected-click-duck-20261023';root.mkdir();corpus=root/'screen';corpus.mkdir();out=corpus/'detector-duck';out.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
detector=base/'voice-spectral-click-detector-20261023';training=load(detector/'training-result.json')
plan=dict(threshold=.5,minimumGain=.5,attackSamples=240,holdAfterSamples=960,releaseSamples=240,
    detectorSha256=training['onnxSha256'],scriptSha256=sha(Path(__file__)),
    extraMixtureShortSpeechGate=dict(worst100msErrorRegressionMaxDb=1,minimumTargetRmsDbfs=-90),
    futureBound='Detector10ms future plus5ms backward attack; source-clock envelope. Native offline only; no runtime budget proof.',
    scope='New exploratory bounded output-gain branch. All parameters fixed before processing on exposed16. No ref/target or speech identity in inference. Strict classifier.99 failure retained; .5 chosen after diagnostic on known development, not an independent calibrated threshold. No training, capture or promotion.')
(root/'plan-before-processing.json').write_text(json.dumps(plan,indent=2));shutil.copyfile(Path(__file__),root/Path(__file__).name)
manifest=load(base/'voice-overlap-decoder-20261022/screen/cases.json');(corpus/'cases.json').write_text(json.dumps(manifest,indent=2))
detector_rows={r['id']:r for r in load(detector/'screen-results.json')['rows']};rows=[];windows=[]
def db(x):return float(20*np.log10(max(float(x),1e-20)))
for scene in manifest['cases']:
    ident=scene['id'];baseline=Path(scene['baselineFile']);assert sha(baseline)==scene['baselineRecord']['sha256']
    x,sr=sf.read(baseline,dtype='float32');assert sr==48000 and len(x)==480000
    pp=detector/'screen'/(ident+'-probabilities.f32');assert sha(pp)==detector_rows[ident]['probabilitiesSha256']
    p=np.fromfile(pp,dtype='float32');hit=p>=.5
    delta=np.diff(np.r_[False,hit,False].astype('int8'));starts=np.flatnonzero(delta==1);ends=np.flatnonzero(delta==-1)
    gain=np.ones(len(x),dtype='float32')
    for start,end in zip(starts,ends):
        end=min(len(x),end+960);attack=max(0,start-240);release=min(len(x),end+240)
        gain[attack:start]=np.minimum(gain[attack:start],np.linspace(1,.5,start-attack,endpoint=False))
        gain[start:end]=.5
        gain[end:release]=np.minimum(gain[end:release],np.linspace(.5,1,release-end,endpoint=False))
    output=x*gain;assert np.all(abs(output)<=abs(x)) and np.isfinite(output).all()
    path=out/(ident+'.wav');sf.write(path,output,48000,subtype='FLOAT')
    # Reference is read only after inference for this separate short-speech gate.
    target,tsr=sf.read(scene['target'],dtype='float64');assert tsr==sr
    if scene['kind']=='mixture':
        for start in range(144000,336000,4800):
            s=slice(start,start+4800);target_rms=float(np.sqrt(np.mean(target[s]**2)))
            if db(target_rms)<=-90:continue
            before=np.sqrt(np.mean((x[s].astype('float64')-target[s])**2));after=np.sqrt(np.mean((output[s].astype('float64')-target[s])**2))
            windows.append(dict(id=ident,start=start/48000,targetRmsDbfs=db(target_rms),errorGainDb=db(before)-db(after)))
    side=scene['baselineRecord'].get('speechFile');speech={}
    if side:
        destination=out/(ident+'-speech.json');destination.write_bytes((baseline.parent/side).read_bytes());speech=dict(speechFile=destination.name,speechSha256=sha(destination))
    row=dict(id=ident,inputSha256=sha(Path(scene['input'])),sha256=sha(path),attenuatedSamples=int(np.sum(gain<1)),minimumGain=float(gain.min()),**speech)
    rows.append(row);print(json.dumps(dict(id=ident,attenuatedSamples=row['attenuatedSamples'])),flush=True)
(out/'run.json').write_text(json.dumps(dict(modelSha256=training['onnxSha256'],corpusSha256=sha(corpus/'cases.json'),profile='protect12-bounded-v1',complete=True,rows=rows,scope=plan['scope']),indent=2))
(root/'training-result.json').write_text(json.dumps(dict(onnxSha256=training['onnxSha256'],frozenEncoderMemoryAndAuxiliaryExact=True,scope='No new training; bounded gain on frozen accepted PCM.'),indent=2))
worst=min(windows,key=lambda w:w['errorGainDb'])
(root/'mixture-short-results.json').write_text(json.dumps(dict(worst=worst,passed=worst['errorGainDb']>=-1,windows=windows),indent=2))
print(json.dumps(dict(worstMixture100ms=worst)),flush=True)
