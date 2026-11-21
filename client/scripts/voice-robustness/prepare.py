"""Freeze speaker-independent echo scenes and recorded-mouse mixtures. No fitting."""
import argparse, hashlib, json
from pathlib import Path
import numpy as np
import soundfile as sf

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--training-root',required=True)
p.add_argument('--output',required=True)
p.add_argument('--speakers',default='p225,p226,p227,p228,p229,p230')
p.add_argument('--echo-only',action='store_true')
p.add_argument('--click-only',action='store_true')
p.add_argument('--echo-conditions',default='no-echo,direct-80ms,room-240ms,changing-delay,nonlinear-drift-900ms')
p.add_argument('--mouse-root')
p.add_argument('--mouse-files',default='esc50_5-219318-A-31_48k_mono.wav,esc50_5-223103-A-31_48k_mono.wav,esc50_5-232802-A-31_48k_mono.wav,esc50_5-244651-A-31_48k_mono.wav')
a=p.parse_args()
if a.echo_only and a.click_only:raise ValueError('Choose one task')
root=Path(__file__).resolve().parents[3]; data=Path(a.training_root); out=Path(a.output).resolve()
existing=[out/k/'cases.json' for k in ['echo','click'] if not (k=='echo' and a.click_only) and not (k=='click' and a.echo_only)]
if any(path.exists() for path in existing):raise RuntimeError('Corpus already exists; choose a new output directory')
rate=48000
for d in ['echo','click']: (out/d).mkdir(parents=True,exist_ok=True)
def read(path):
    x,sr=sf.read(path,dtype='float32',always_2d=True)
    if sr!=rate or not np.isfinite(x).all(): raise ValueError('Finite 48kHz audio required')
    return x.mean(1)
def sha(path):return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def save(folder,name,x):
    if not np.isfinite(x).all() or abs(x).max()>=1:raise ValueError('Clipped/invalid scene')
    sf.write(out/folder/(name+'.wav'),x,rate,subtype='FLOAT')
speakers=a.speakers.split(',');voices={}; speech_sources=[]
if len(speakers)<2 or len(set(speakers))!=len(speakers) or any(not s.startswith('p') or not s[1:].isdigit() for s in speakers):raise ValueError('Distinct VCTK speaker IDs required')
for speaker in speakers:
    chunks=[]; used=[]
    for path in sorted((data/'data/vctk48'/speaker).glob('*.wav')):
        x=read(path); active=np.flatnonzero(abs(x)>1e-4)
        if len(active):
            x=x[active[0]:active[-1]+1]; x[:min(240,len(x))]*=np.linspace(0,1,min(240,len(x)));x[-min(240,len(x)):]*=np.linspace(1,0,min(240,len(x)))
            chunks.extend([x,np.zeros(9600,dtype=np.float32)]);used.append({'path':str(path),'sha256':sha(path)})
        if sum(len(c) for c in chunks)>=20*rate:break
    x=np.concatenate(chunks)[:20*rate]; assert len(x)==20*rate
    x*=.2/max(abs(x).max(),1e-9);voices[speaker]=x
    speech_sources.append({'speaker':speaker,'files':used})
echo_cases=[]
paths=a.echo_conditions.split(',')
allowed={'no-echo','direct-80ms','room-240ms','changing-delay','nonlinear-drift-900ms','echo-disappears','double-talk-start','dense-room','gain-change','zero-delay'}
if not paths or len(set(paths))!=len(paths) or not set(paths)<=allowed:raise ValueError('Invalid echo conditions')
for index,speaker in enumerate([] if a.click_only else speakers):
    remote=speakers[(index+1)%len(speakers)];reference=voices[speaker].copy()
    target=voices[remote].copy()
    # Initial echo-only convergence, overlapping speech, echo-only again, overlap.
    target[:6*rate]=0;target[14*rate:17*rate]=0
    for condition in paths:
        scene_target=target.copy()
        if condition=='double-talk-start':
            scene_target=voices[remote].copy();scene_target[14*rate:17*rate]=0
        echo=np.zeros_like(reference);delay=0
        if condition!='no-echo':
            delay={'direct-80ms':3840,'room-240ms':11520,'changing-delay':7680,'nonlinear-drift-900ms':43200,'echo-disappears':3840,'double-talk-start':3840,'dense-room':11520,'gain-change':3840,'zero-delay':0}[condition]
            filtered=reference.copy()
            if condition in ['room-240ms','changing-delay','nonlinear-drift-900ms']:
                filtered=np.convolve(filtered,np.array([.65,.22,.09,.04],dtype=np.float32),mode='full')[:len(filtered)]
                for n,g in [(480,.12),(1920,-.07),(4320,.035)]: filtered[n:]+=reference[:-n]*g
            if condition=='nonlinear-drift-900ms':
                positions=np.minimum(np.arange(len(filtered))*1.00015,len(filtered)-1)
                filtered=np.interp(positions,np.arange(len(filtered)),filtered)
                filtered=np.tanh(filtered*8)/8
                filtered=np.round(filtered*4096)/4096
            if condition=='dense-room':
                noise_rng=np.random.default_rng(2026101801)
                ir=noise_rng.normal(0,1,9600)*np.exp(-np.arange(9600)/1800)
                ir*=.12/np.linalg.norm(ir);ir[0]+=1.
                n=1<<(len(reference)+len(ir)-1).bit_length()
                filtered=np.fft.irfft(np.fft.rfft(reference,n)*np.fft.rfft(ir,n),n)[:len(reference)]
            if delay:echo[delay:]=filtered[:-delay]*.3
            else:echo[:]=filtered*.3
            if condition=='changing-delay':
                switch=10*rate;new=13440
                echo[switch:]=filtered[switch-new:len(filtered)-new]*.3
            if condition=='echo-disappears':echo[10*rate:]=0
            if condition=='gain-change':echo[10*rate:]*=.25
        key=f'{speaker}-from-{remote}-{condition}'
        save('echo',key+'-reference',reference);save('echo',key+'-target',scene_target);save('echo',key+'-input',scene_target+echo);save('echo',key+'-echo',echo)
        echo_cases.append({'id':key,'referenceSpeaker':speaker,'desiredSpeaker':remote,'condition':condition,'initialDelaySamples':delay,'input':key+'-input.wav','reference':key+'-reference.wav','target':key+'-target.wav','echo':key+'-echo.wav'})
click_root=Path(a.mouse_root).resolve() if a.mouse_root else root/'smartnet/datasets/curated48/extracted/mouse_click_cc0/wav48/test'
names=a.mouse_files.split(',')
if any(Path(name).name!=name or not name.endswith('.wav') for name in names):raise ValueError('Mouse filenames only')
click_cases=[];noise_sources=[]
for speaker in ([] if a.echo_only else speakers[:4]):
    clean=np.zeros(10*rate,dtype=np.float32);clean[3*rate:7*rate]=voices[speaker][rate:5*rate]
    clean[3*rate:3*rate+480]*=np.linspace(0,1,480);clean[7*rate-480:7*rate]*=np.linspace(1,0,480)
    for level in [0,18]:
        key=f'clean-{speaker}-a{level}';save('click',key,clean*10**(-level/20))
        click_cases.append({'id':key,'kind':'control','input':key+'.wav','target':key+'.wav','speaker':speaker,'attenuationDb':level})
    for index,name in enumerate(names):
        source=click_root/name;raw=read(source);raw*=.05/max(abs(raw).max(),1e-9)
        noise=np.zeros_like(clean);noise[rate:9*rate]=np.resize(raw,8*rate)
        hits=np.flatnonzero(abs(noise)>.008);groups=np.split(hits,np.flatnonzero(np.diff(hits)>3840)+1)
        events=[int(g[np.argmax(abs(noise[g]))]) for g in groups if len(g)]
        if speaker==speakers[0]:noise_sources.append({'path':str(source),'sha256':sha(source),'corpusSplit':click_root.name,'sourceId':Path(name).stem})
        for level in [0,18]:
            key=f'{speaker}-mouse{index}-a{level}';scale=10**(-level/20)
            save('click',key+'-input',(clean+noise)*scale);save('click',key+'-noise',noise*scale)
            click_cases.append({'id':key,'kind':'mixture','input':key+'-input.wav','target':f'clean-{speaker}-a{level}.wav','noise':key+'-noise.wav','speaker':speaker,'attenuationDb':level,'noiseSource':name,'events':events})
boundary='Synthetic mixtures of recorded public corpus speech/noises; no personal voice enrollment or fitting. Local test split is not proof of non-exposure to original SmartNet training or unseen physical devices. No live call/microphone/Opus path.'
for kind,cases in [('echo',echo_cases),('click',click_cases)]:
    if not cases:continue
    (out/kind/'cases.json').write_text(json.dumps({'seed':20261018,'rate':rate,'boundary':boundary,'speechSources':speech_sources,'noiseSources':noise_sources if kind=='click' else [],'cases':cases},indent=2),encoding='utf-8')
print(json.dumps({'echoScenes':len(echo_cases),'echoSpeakers':speakers,'clickScenes':len(click_cases),'clickSpeakers':speakers[:4] if click_cases else [],'noiseSources':len(noise_sources)}))
