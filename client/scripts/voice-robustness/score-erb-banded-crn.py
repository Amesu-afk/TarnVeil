"""Matched spectral-CRN quality gates; retain all failures and raw comparator."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-training.json');corpus=load(root/'corpus.json');run=load(root/'render-run.json');assert run['complete']
protocol=dict(renderRunSha256=sha(root/'render-run.json'),primary='guarded',secondary='plain',oracle='oracle-guarded uses unavailable clean target',
    alignment='Source sample clock and fixed304-sample synthesis alignment. No per-model target alignment or loudness fitting.',
    examples='Median development event gain per mouse/keyboard and normal/quiet level,plus worst clean100ms. One shared clean-target-based gain for each raw/current/plain/guarded/reference group.',
    additionalLegacyChecks='Keep peak event and noise-only peak gates alongside RMS gates. No old failure is relabelled a pass.',sourceSha256=sha(Path(__file__)))
(root/'score-plan-before-scoring.json').write_text(json.dumps(protocol,indent=2),encoding='utf-8')
def read(path,expected=None):
    if expected:assert sha(Path(path))==expected
    x,sr=sf.read(path,dtype='float64');assert sr==48000 and x.shape==(480000,)and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-20)))
def gain(a,b):return db(a)-db(b)
def stats(values):
    v=np.array(values);return dict(count=len(v),median=float(np.median(v)),p10=float(np.percentile(v,10)),minimum=float(v.min()),maximum=float(v.max()),regressionsOverPoint2Db=int(np.sum(v<-.2)))
lookup={r['id']:r for r in run['rows']};rows={profile:[]for profile in ['plain','guarded','oracle-guarded']};signals={}
for s in corpus['cases']:
    raw=read(s['input'],s['inputSha256']);truth=read(s['target'],s['targetSha256']);base=read(s['baselineFile'],s['baselineSha256']);start=round(s['activeStartSeconds']*48000);end=round(s['activeEndSeconds']*48000);sl=slice(start,end)
    signals[s['id']]=dict(raw=raw,reference=truth,current=base)
    for profile in rows:
        record=lookup[s['id']]['outputs'][profile];y=read(record['path'],record['sha256']);signals[s['id']][profile]=y
        row=dict(id=s['id'],split=s['split'],kind=s['kind'],family=s['family'],voiceDbfs=s.get('requestedSpeechRmsDbfs'),outputPeak=float(abs(y).max()),
            wholeErrorGainVsCurrentDb=gain(rms((base-truth)[sl]),rms((y-truth)[sl])),candidateErrorDbfs=db(rms((y-truth)[sl])),currentErrorDbfs=db(rms((base-truth)[sl])))
        windows=[]
        for at in range(start,end-4800+1,2400):
            w=slice(at,at+4800)
            if rms(truth[w])<=1e-7:continue
            projection=lambda z:db(abs(float(np.dot(z[w],truth[w])))/max(float(np.dot(truth[w],truth[w])),1e-30))
            windows.append(dict(startSeconds=at/48000,errorGainVsCurrentDb=gain(rms((base-truth)[w]),rms((y-truth)[w])),projectionChangeDb=projection(y)-projection(base)))
        if windows:row['worstActive100ms']=min(windows,key=lambda w:w['errorGainVsCurrentDb'])
        if s['kind']=='mixture':
            e=s['eventSample'];w=slice(e-480,e+5760)
            row.update(eventErrorGainVsRawDb=gain(rms((raw-truth)[w]),rms((y-truth)[w])),eventErrorGainVsCurrentDb=gain(rms((base-truth)[w]),rms((y-truth)[w])),eventPeakGainVsCurrentDb=gain(float(abs((base-truth)[w]).max()),float(abs((y-truth)[w]).max())))
        if s['kind']=='silence':row['exactZero']=bool(np.count_nonzero(y)==0)
        if s['kind']=='noise-only':row['noisePeakGainVsCurrentDb']=gain(float(abs(base).max()),float(abs(y).max()))
        rows[profile].append(row)
summaries={};allgates={}
for profile,values in rows.items():
    summaries[profile]={}
    for split in ['train','development']:
        part=[r for r in values if r['split']==split];mix=[r for r in part if r['kind']=='mixture'];clean=[r for r in part if r['kind']=='control']
        summaries[profile][split]=dict(eventGainVsRawDb=stats([r['eventErrorGainVsRawDb']for r in mix]),eventGainVsCurrentDb=stats([r['eventErrorGainVsCurrentDb']for r in mix]),eventPeakGainVsCurrentDb=stats([r['eventPeakGainVsCurrentDb']for r in mix]),cleanWholeGainVsCurrentDb=stats([r['wholeErrorGainVsCurrentDb']for r in clean]),worstClean100msGainVsCurrentDb=min(r['worstActive100ms']['errorGainVsCurrentDb']for r in clean),
            mouseGainVsCurrentDb=stats([r['eventErrorGainVsCurrentDb']for r in mix if r['family']=='mouse']),keyboardGainVsCurrentDb=stats([r['eventErrorGainVsCurrentDb']for r in mix if r['family']=='keyboard']))
    development=summaries[profile]['development'];allgates[profile]=dict(trainLearnability=summaries[profile]['train']['eventGainVsRawDb']['median']>=3,
        cleanWhole=all(r['wholeErrorGainVsCurrentDb']>=-.2 for r in values if r['kind']=='control'),clean100ms=all(r['worstActive100ms']['errorGainVsCurrentDb']>=-1 for r in values if r['kind']=='control'),
        quietMixture=all(r['wholeErrorGainVsCurrentDb']>=-.2 for r in values if r['kind']=='mixture'and r['voiceDbfs']==-42),eventMedian=development['eventGainVsCurrentDb']['median']>=1,eventP10=development['eventGainVsCurrentDb']['p10']>=-.2,
        peakMedian=development['eventPeakGainVsCurrentDb']['median']>=1,peakP10=development['eventPeakGainVsCurrentDb']['p10']>=-.2,
        noiseOnlyPeak=all(r['noisePeakGainVsCurrentDb']>=-.2 for r in values if r['kind']=='noise-only'),exactZero=all(r['exactZero']for r in values if r['kind']=='silence'),peakSafety=all(r['outputPeak']<1 for r in values))
examples=[];folder=root/'listening';folder.mkdir();selected=[]
for family in ['mouse','keyboard']:
    for level in [-24,-42]:
        choices=sorted((r for r in rows['guarded']if r['split']=='development'and r['kind']=='mixture'and r['family']==family and r['voiceDbfs']==level),key=lambda r:r['eventErrorGainVsCurrentDb'])
        selected.append((family+('-quiet'if level==-42 else'-normal'),choices[len(choices)//2]['id']))
worst=min((r for r in rows['guarded']if r['kind']=='control'),key=lambda r:r['worstActive100ms']['errorGainVsCurrentDb']);selected.append(('worst-clean',worst['id']))
for name,ident in selected:
    s=next(s for s in corpus['cases']if s['id']==ident);start=max(0,round(s['activeStartSeconds']*48000)-24000);end=min(480000,start+144000);sl=slice(start,end);tracks=signals[ident]
    shared=min(.06/max(rms(tracks['reference'][sl]),1e-8),.95/max(float(abs(v[sl]).max())for v in tracks.values()));files={}
    for profile in ['raw','current','plain','guarded','reference']:
        path=folder/(name+'-'+profile+'.wav');sf.write(path,(tracks[profile][sl]*shared).astype('float32'),48000,subtype='FLOAT');files[profile]=dict(path=str(path),sha256=sha(path))
    examples.append(dict(name=name,id=ident,startSeconds=start/48000,seconds=(end-start)/48000,sharedGain=shared,files=files))
result=dict(summary=summaries,gates=allgates,primaryAllGatesPassed=all(allgates['guarded'].values()),rows=rows,examples=examples,protocolSha256=sha(root/'score-plan-before-scoring.json'),trainingResultSha256=sha(root/'training-result.json'),
    acceptedImprovement=False,productChanged=False,boundary='48train/24already exposeddevelopment. Full errors mix speech change and residual noise. Oracle has unavailable reference; CPU and parameter counts do not certify real-time browser quality. Native learned model,actual application guard/synthesis; no mic or deployment.')
(root/'evaluation-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(summary=summaries,gates=allgates),indent=2),flush=True)
