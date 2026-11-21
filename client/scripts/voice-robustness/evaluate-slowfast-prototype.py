"""Compare the fixed final two-branch model with raw and current WASM outputs."""
import argparse,hashlib,json,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from slowfast_waveform_model import JointSlowFast,smartnet_context

p=argparse.ArgumentParser();p.add_argument('output',type=Path);p.add_argument('--step',type=int,default=1600);a=p.parse_args();root=a.output
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-preparation.json');corpus=load(root/'corpus.json');training=load(root/'training-result.json')
assert sha(root/f'slowfast-{a.step}.pt')==training['checkpointSha256']and not(root/'evaluation-plan.json').exists()
evaluation_plan=dict(finalSnapshot=a.step,warmup400='Train-only diagnostic, never selected on development.'if a.step==1600 else'Parent1600 train-only results; no snapshot selection.',
    trainingPlanSha256=sha(root/'plan-before-preparation.json'),trainingResultSha256=sha(root/'training-result.json'),sourceSha256=sha(Path(__file__)),
    alignment='File outputs share raw source sample clock. No target correlation/alignment search.191sample future support is explicit; call buffering/cost unmeasured.',
    metrics='Full error against known raw clean speech in130ms event windows, whole1.6s speech,100ms active windows, target projection, noise-only residual and exact zeros. Full errors combine voice damage and residual noise.',
    examples='Median event-gain development scene for normal/quiet mouse and keyboard, plus worst clean active100ms. Same target-derived gain shared by raw/current/candidate/reference.',
    boundary='Previously exposed24 development scenes, no new holdout. Current comparator is actual original neural+quiet-guard WASM cache, not complete pause/leveler/AEC/codec/browser call. Native GPU prototype quality only; no accepted listening or device result.')
(root/'evaluation-plan.json').write_text(json.dumps(evaluation_plan,indent=2),encoding='utf-8')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load(root/f'slowfast-{a.step}.pt',map_location='cpu',weights_only=True)
model=JointSlowFast(TarnVeilSmartNet(SmartNetConfig(**checkpoint['config']))).cuda().eval();model.load_state_dict(checkpoint['state'])
cached={}
def data(key):
    if key not in cached:
        r=corpus['registry'][key];assert sha(Path(r['wave']))==r['waveSha256'];x,sr=sf.read(r['wave'],dtype='float32');assert sr==48000
        arrays=dict(raw=torch.from_numpy(np.pad(x,(0,48000))))
        for field,shape in [('long',(1100,513,2)),('fine',(1100,2,257,2))]:
            path=Path(r[field]);assert sha(path)==r['hashes'][field];arrays[field]=torch.from_numpy(np.fromfile(path,dtype='float32').reshape(shape))
        cached[key]=arrays
    return cached[key]
def predict(s):
    d=data(s['registry']['input']);started=time.perf_counter()
    with torch.no_grad():y=model(d['raw'][None].cuda(),d['long'][None].cuda(),d['fine'][None].cuda())[0,:480000].cpu().numpy()
    return y,(time.perf_counter()-started)*1000
def rms(x):return float(np.sqrt(np.mean(np.asarray(x,dtype='float64')**2)))
def db(x):return float(20*np.log10(max(float(x),1e-20)))
def improvement(a,b):return db(a)-db(b)
def statistics(values):
    x=np.array(values);return dict(count=len(x),median=float(np.median(x)),p10=float(np.percentile(x,10)),minimum=float(x.min()),maximum=float(x.max()),regressionsOverPoint2Db=int(np.sum(x<-.2)))
def score(s,y):
    truth=data(s['registry']['target'])['raw'].numpy()[:480000].astype('float64');raw=data(s['registry']['input'])['raw'].numpy()[:480000].astype('float64')
    assert sha(Path(s['baselineFile']))==s['baselineSha256'];baseline,sr=sf.read(s['baselineFile']);assert sr==48000
    y=y.astype('float64');start=round(s['activeStartSeconds']*48000);end=round(s['activeEndSeconds']*48000);sl=slice(start,end)
    row=dict(id=s['id'],split=s['split'],kind=s['kind'],family=s['family'],voiceDbfs=s.get('requestedSpeechRmsDbfs'),outputPeak=float(abs(y).max()),
             wholeErrorGainVsRawDb=improvement(rms((raw-truth)[sl]),rms((y-truth)[sl])),wholeErrorGainVsCurrentDb=improvement(rms((baseline-truth)[sl]),rms((y-truth)[sl])),
             wholeRawErrorDbfs=db(rms((raw-truth)[sl])),wholeCurrentErrorDbfs=db(rms((baseline-truth)[sl])),wholeCandidateErrorDbfs=db(rms((y-truth)[sl])))
    active=[]
    for at in range(start,end-4800+1,2400):
        w=slice(at,at+4800)
        if rms(truth[w])<=1e-7:continue
        projection=lambda z:db(abs(float(np.dot(z[w],truth[w])))/max(float(np.dot(truth[w],truth[w])),1e-30))
        active.append(dict(startSeconds=at/48000,errorGainVsCurrentDb=improvement(rms((baseline-truth)[w]),rms((y-truth)[w])),projectionChangeDb=projection(y)-projection(baseline)))
    if active:row['worstActive100ms']=min(active,key=lambda w:w['errorGainVsCurrentDb'])
    if s['kind']=='mixture':
        e=s['eventSample'];event=slice(e-480,e+5760)
        row.update(eventErrorGainVsRawDb=improvement(rms((raw-truth)[event]),rms((y-truth)[event])),
                   eventErrorGainVsCurrentDb=improvement(rms((baseline-truth)[event]),rms((y-truth)[event])),
                   eventPeakErrorGainVsCurrentDb=improvement(float(abs((baseline-truth)[event]).max()),float(abs((y-truth)[event]).max())))
    if s['kind']=='silence':row['exactZero']=bool(np.count_nonzero(y)==0)
    if s['kind']=='noise-only':row['noisePeakGainVsCurrentDb']=improvement(float(abs(baseline).max()),float(abs(y).max()))
    return row

out=root/'native-final';out.mkdir();rows=[];signals={}
for s in corpus['cases']:
    y,ms=predict(s);assert np.isfinite(y).all();path=out/(s['id']+'.wav');sf.write(path,y,48000,subtype='FLOAT')
    row=score(s,y);row.update(sha256=sha(path),nativeWhole11sInferenceMs=ms);rows.append(row)
    signals[s['id']]=y
summary={}
for split in ['train','development']:
    part=[r for r in rows if r['split']==split];mix=[r for r in part if r['kind']=='mixture'];clean=[r for r in part if r['kind']=='control']
    summary[split]=dict(eventGainVsRawDb=statistics([r['eventErrorGainVsRawDb']for r in mix]),eventGainVsCurrentDb=statistics([r['eventErrorGainVsCurrentDb']for r in mix]),
        eventPeakGainVsCurrentDb=statistics([r['eventPeakErrorGainVsCurrentDb']for r in mix]),cleanWholeGainVsCurrentDb=statistics([r['wholeErrorGainVsCurrentDb']for r in clean]),
        worstClean100msGainVsCurrentDb=min(r['worstActive100ms']['errorGainVsCurrentDb']for r in clean),
        mouseEventGainVsCurrentDb=statistics([r['eventErrorGainVsCurrentDb']for r in mix if r['family']=='mouse']),keyboardEventGainVsCurrentDb=statistics([r['eventErrorGainVsCurrentDb']for r in mix if r['family']=='keyboard']))
gates=dict(trainLearnability=summary['train']['eventGainVsRawDb']['median']>=3,
    cleanWhole=all(r['wholeErrorGainVsCurrentDb']>=-.2 for r in rows if r['kind']=='control'),
    clean100ms=all(r['worstActive100ms']['errorGainVsCurrentDb']>=-1 for r in rows if r['kind']=='control'),
    quietMixture=all(r['wholeErrorGainVsCurrentDb']>=-.2 for r in rows if r['kind']=='mixture'and r['voiceDbfs']==-42),
    eventMedian=summary['development']['eventGainVsCurrentDb']['median']>=1,
    eventP10=summary['development']['eventGainVsCurrentDb']['p10']>=-.2,
    exactZero=all(r['exactZero']for r in rows if r['kind']=='silence'),peakSafety=all(r['outputPeak']<1 for r in rows))
# A400 snapshot is a train-only diagnostic of the frozen-slow first phase.
warm_rows=[]
if a.step==1600:
    warm=torch.load(root/'slowfast-400.pt',map_location='cpu',weights_only=True);model.load_state_dict(warm['state'])
    for s in corpus['cases']:
        if s['split']=='train'and s['kind']=='mixture':y,_=predict(s);warm_rows.append(score(s,y))
    warm_summary=dict(eventGainVsRawDb=statistics([r['eventErrorGainVsRawDb']for r in warm_rows]),eventGainVsCurrentDb=statistics([r['eventErrorGainVsCurrentDb']for r in warm_rows]))
else:
    previous=load(root.parent/'evaluation-results.json')['summary']['train'];warm_summary=dict(referenceSnapshot=1600,eventGainVsRawDb=previous['eventGainVsRawDb'],eventGainVsCurrentDb=previous['eventGainVsCurrentDb'])
(root/'warmup-train-only.json').write_text(json.dumps(dict(summary=warm_summary,rows=warm_rows),indent=2),encoding='utf-8')
examples=[];listening=root/'listening';listening.mkdir()
selected=[]
for family in ['mouse','keyboard']:
    for level in [-24,-42]:
        choices=sorted((r for r in rows if r['split']=='development'and r['kind']=='mixture'and r['family']==family and r['voiceDbfs']==level),key=lambda r:r['eventErrorGainVsCurrentDb'])
        selected.append((family+('-quiet'if level==-42 else'-normal'),choices[len(choices)//2]['id']))
worst=min((r for r in rows if r['kind']=='control'),key=lambda r:r['worstActive100ms']['errorGainVsCurrentDb']);selected.append(('worst-clean',worst['id']))
for name,ident in selected:
    s=next(s for s in corpus['cases']if s['id']==ident);start=max(0,round(s['activeStartSeconds']*48000)-24000);end=min(480000,start+144000);sl=slice(start,end)
    raw=data(s['registry']['input'])['raw'].numpy()[:480000];truth=data(s['registry']['target'])['raw'].numpy()[:480000];current,_=sf.read(s['baselineFile'],dtype='float32');candidate=signals[ident]
    tracks=dict(raw=raw,current=current,candidate=candidate,reference=truth);shared=min(.06/max(rms(truth[sl]),1e-8),.95/max(float(abs(v[sl]).max())for v in tracks.values()))
    files={}
    for key,v in tracks.items():path=listening/(name+'-'+key+'.wav');sf.write(path,(v[sl]*shared).astype('float32'),48000,subtype='FLOAT');files[key]=dict(path=str(path),sha256=sha(path))
    examples.append(dict(name=name,id=ident,startSeconds=start/48000,seconds=(end-start)/48000,sharedGain=shared,files=files))
result=dict(summary=summary,gates=gates,allDefinedGatesPassed=all(gates.values()),warmupTrainOnly=warm_summary,rows=rows,examples=examples,
    trainingResultSha256=sha(root/'training-result.json'),evaluationPlanSha256=sha(root/'evaluation-plan.json'),
    acceptedImprovement=False,productChanged=False,boundary=evaluation_plan['boundary']+' Future191samples are not measured call latency; native whole-record cost is not a browser deadline test. Paired-counterfactual and full pause/runtime quality gates remain separate.')
(root/'evaluation-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps(dict(summary=summary,gates=gates,warmupTrainOnly=warm_summary),indent=2),flush=True)
