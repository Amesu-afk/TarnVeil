"""Descriptive audit only: existing public audio, no training or fresh capture."""
import ast,collections,hashlib,json,re,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-deep-analysis-20261023';root.mkdir(exist_ok=True)
assert not(root/'evidence-audit.json').exists()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
sources=load(base/'voice-overlap-general-20261022/input-sources.json');manifest=load(base/'voice-conditioned-residual-v2-20261023/screen/cases.json')
def alias(row):
    s=row.get('sourceId','')+' '+row['path'];match=re.search(r'(?:esc50_)?[1-5]-(\d+)-[A-Z]-\d+',s)
    if match:return 'freesound_'+match[1]
    match=re.search(r'freesound_(\d+)',s)
    if match:return 'freesound_'+match[1]
    if 'macbook' in s.lower() and 'trackpad' in s.lower():return 'bigsoundbank_macbook_trackpad'
    match=re.search(r'bigsoundbank_(\d+)',s)
    return 'bigsoundbank_'+match[1] if match else row.get('sourceId',Path(row['path']).stem)
stats=[]
for kind in ['speech','noise']:
    entries=[]
    for row in sources[kind]:
        p=Path(row['path']);assert sha(p)==row['sha256'];info=sf.info(p)
        entries.append(dict(path=str(p),seconds=info.duration,usedSeconds=min(10,info.duration)if kind=='noise'else info.duration,sampleRate=info.samplerate,sha256=row['sha256']))
    stats.append(dict(kind=kind,files=len(entries),uniqueSha256=len({r['sha256']for r in entries}),totalSeconds=sum(r['seconds']for r in entries),usedSeconds=sum(r['usedSeconds']for r in entries),rates=sorted({r['sampleRate']for r in entries})))
train_noise={alias(r)for r in sources['noise']};eval_noise=[];eval_speakers=set()
eval_paths=[Path(r['path'])for r in sources['evaluationManifests']]+[base/'voice-click-fused-reserve-20261022/click/cases.json',Path('D:/RuDiscord_test/output/voice-quiet-click-validation-20261021/click/cases.json')]
for p in eval_paths:
    data=load(p);eval_noise.extend(data['noiseSources']);eval_speakers.update(r['speaker']for r in data['speechSources'])
overlap=train_noise&{alias(r)for r in eval_noise}
family_overlap=[dict(alias=key,training=[r for r in sources['noise']if alias(r)==key],evaluation=[r for r in eval_noise if alias(r)==key])for key in sorted(overlap)]
assert not {r['speaker']for r in sources['speech']}&eval_speakers
frozen=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';assert sha(frozen)==load(frozen.parent/'plan-before-training.json')['trainerSha256']
tree=ast.parse(frozen.read_text(encoding='utf-8'));exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch'}],type_ignores=[]),str(frozen),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600;rng=np.random.default_rng(2026102326)
db=lambda v:float(20*np.log10(max(float(v),1e-20)));rms=lambda x:float(np.sqrt(np.mean(x*x,dtype='float64')))
training=[]
for index in range(128):
    x,s=batch();x=x.cpu().numpy().astype('float64');s=s.cpu().numpy().astype('float64')
    for row in [2,3]:
        noise=x[row]-s[row]
        training.append(dict(batch=index,kind='normal'if row==2 else 'quiet',voicePeakDbfs=db(abs(s[row]).max()),noisePeakDbfs=db(abs(noise).max()),voiceRmsDbfs=db(rms(s[row])),noiseRmsDbfs=db(rms(noise)),snrDb=db(rms(s[row]))-db(rms(noise))))
def distribution(rows,keys):return {key:dict(p10=float(np.percentile([r[key]for r in rows],10)),median=float(np.median([r[key]for r in rows])),p90=float(np.percentile([r[key]for r in rows],90)))for key in keys}
training_summary={kind:distribution([r for r in training if r['kind']==kind],['voicePeakDbfs','noisePeakDbfs','voiceRmsDbfs','noiseRmsDbfs','snrDb'])for kind in ['normal','quiet']}
evaluation=[]
for scene in manifest['cases']:
    if scene['kind']!='mixture':continue
    x,sr=sf.read(scene['input']);s,ssr=sf.read(scene['target']);assert sr==ssr==48000;section=slice(144000,336000);n=x-s
    evaluation.append(dict(id=scene['id'],noiseSource=scene['noiseSource'],voicePeakDbfs=db(abs(s[section]).max()),noisePeakDbfs=db(abs(n[section]).max()),voiceRmsDbfs=db(rms(s[section])),noiseRmsDbfs=db(rms(n[section])),snrDb=db(rms(s[section]))-db(rms(n[section]))))
metric_rows=[]
for folder in ['voice-conditioned-residual-v2-20261023','voice-neural-basis-residual-20261023','voice-projective-residual-20261023']:
    quality=load(base/folder/'screen-results.json');scene_by_id={s['id']:s for s in manifest['cases']}
    for kind in ['control','mixture']:
        row=min((r for r in quality['rows']if r['kind']==kind),key=lambda r:r['worstActive100ms']['errorGainDb']);scene=scene_by_id[row['id']];w=row['worstActive100ms'];start=round(w['start']*48000);section=slice(start,start+4800)
        a,sr=sf.read(scene['baselineFile']);b,bsr=sf.read(base/folder/'screen/component-post'/(scene['id']+'.wav'));s,ssr=sf.read(scene['target']);assert sr==bsr==ssr==48000
        a,b,s=a[section],b[section],s[section];den=float(s@s);ga=float(a@s)/den;gb=float(b@s)/den
        metric_rows.append(dict(experiment=folder,kind=kind,id=row['id'],start=w['start'],errorRegressionDb=-w['errorGainDb'],targetRmsDbfs=db(rms(s)),beforeErrorDbfs=db(rms(a-s)),afterErrorDbfs=db(rms(b-s)),outputChangeRmsDbfs=db(rms(b-a)),outputChangeRelativeToTargetDb=db(rms(b-a))-db(rms(s)),rmsLevelChangeDb=db(rms(b))-db(rms(a)),voiceProjectionBeforeDb=db(ga)if ga>0 else None,voiceProjectionAfterDb=db(gb)if gb>0 else None))
events=load(base/'voice-conditioned-residual-v2-20261023/screen-results.json')['events'];by_id={s['id']:s for s in manifest['cases']}
result=dict(corpus=stats,speechSpeakers=len({r['speaker']for r in sources['speech']}),speechFilenameUtteranceIds=dict(collections.Counter(re.search(r'p\d+_(\d+)_',r['path'])[1]for r in sources['speech'])),
    noiseKinds=dict(collections.Counter(r['kind']for r in sources['noise'])),noiseRecordingAliases=len(train_noise),knownEvaluationNoiseAliases=len({alias(r)for r in eval_noise}),trainEvalNoiseAliasIntersection=sorted(overlap),familyOverlapDetails=family_overlap,trainEvalSpeakersIntersection=[],
    trainingMixtures=training_summary,evaluationMixtures=evaluation,evaluationDistributions=distribution(evaluation,['voiceRmsDbfs','noiseRmsDbfs','snrDb']),
    fixedDevelopment=dict(cases=len(manifest['cases']),speakers=len({s['speaker']for s in manifest['cases']}),mixtures=len(evaluation),noiseSources=len({s['noiseSource']for s in manifest['cases']if s['kind']=='mixture'}),eligibleEvents=len(events),uniqueSourceEventPositions=len({(by_id[e['id']]['noiseSource'],e['event'])for e in events})),
    worstWindowInterpretation=metric_rows,scriptSha256=sha(Path(__file__)),sourceManifestSha256=sha(base/'voice-overlap-general-20261022/input-sources.json'),
    scope='Descriptive audit of the small recent experiment corpus and generator, not all original v54 training. Fresh deterministic public training draws; no optimizer steps or private capture. Repeated filename utterance IDs do not by themselves prove repeated transcripts. Error ratios, absolute error and voice projection do not certify audible damage.')
(root/'evidence-audit.json').write_text(json.dumps(result,indent=2));shutil.copyfile(Path(__file__),root/Path(__file__).name)
print(json.dumps(result,indent=2))
