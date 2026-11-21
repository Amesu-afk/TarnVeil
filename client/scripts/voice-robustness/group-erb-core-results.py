"""Keep source-exposed continuity scenes separate from frozen new validation."""
import argparse,json,hashlib
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
corpus=load(root/'corpus.json');result=load(root/'evaluation-results.json');cases={s['id']:s for s in corpus['cases']}
def group(s):return'new24'if s['evaluationGroup']=='new24'else('known-train-sources'if s['split']=='train'else'known-validation')
def stats(v):
    x=np.array(v);return dict(count=len(x),median=float(np.median(x)),p10=float(np.percentile(x,10)),minimum=float(x.min()),maximum=float(x.max()),regressionsOverPoint2Db=int(np.sum(x<-.2)))
summary={};gates={}
for profile,rows in result['rows'].items():
    summary[profile]={};gates[profile]={}
    for name in ['known-train-sources','known-validation','new24']:
        part=[r for r in rows if group(cases[r['id']])==name];mix=[r for r in part if r['kind']=='mixture'];clean=[r for r in part if r['kind']=='control'];noise=[r for r in part if r['kind']=='noise-only']
        s=dict(eventGainVsRawDb=stats([r['eventErrorGainVsRawDb']for r in mix]),eventGainVsCurrentDb=stats([r['eventErrorGainVsCurrentDb']for r in mix]),eventPeakGainVsCurrentDb=stats([r['eventPeakGainVsCurrentDb']for r in mix]),
            cleanWholeGainVsCurrentDb=stats([r['wholeErrorGainVsCurrentDb']for r in clean]),worstClean100msGainVsCurrentDb=min(r['worstActive100ms']['errorGainVsCurrentDb']for r in clean),
            noiseOnlyPeakGainVsCurrentDb=stats([r['noisePeakGainVsCurrentDb']for r in noise]),
            mouseEventGainVsCurrentDb=stats([r['eventErrorGainVsCurrentDb']for r in mix if r['family']=='mouse']),keyboardEventGainVsCurrentDb=stats([r['eventErrorGainVsCurrentDb']for r in mix if r['family']=='keyboard']))
        summary[profile][name]=s;gates[profile][name]=dict(cleanWhole=all(r['wholeErrorGainVsCurrentDb']>=-.2 for r in clean),clean100ms=all(r['worstActive100ms']['errorGainVsCurrentDb']>=-1 for r in clean),
            quietMixture=all(r['wholeErrorGainVsCurrentDb']>=-.2 for r in mix if r['voiceDbfs']==-42),rawEventMedian=s['eventGainVsRawDb']['median']>=3,eventMedianRms=s['eventGainVsCurrentDb']['median']>=1,eventP10Rms=s['eventGainVsCurrentDb']['p10']>=-.2,eventMedianPeak=s['eventPeakGainVsCurrentDb']['median']>=1,eventP10Peak=s['eventPeakGainVsCurrentDb']['p10']>=-.2,
            noiseOnlyPeak=all(r['noisePeakGainVsCurrentDb']>=-.2 for r in noise),exactZero=all(r['exactZero']for r in part if r['kind']=='silence'),peakSafety=all(r['outputPeak']<1 for r in part))
new_rows=[r for r in result['rows']['guarded']if group(cases[r['id']])=='new24'];selected=[]
for family in ['mouse','keyboard']:
    for level in [-24,-42]:
        choices=sorted((r for r in new_rows if r['kind']=='mixture'and r['family']==family and r['voiceDbfs']==level),key=lambda r:r['eventErrorGainVsCurrentDb']);selected.append((family+('-quiet'if level==-42 else'-normal'),choices[len(choices)//2]['id']))
selected.append(('worst-clean',min((r for r in new_rows if r['kind']=='control'),key=lambda r:r['worstActive100ms']['errorGainVsCurrentDb'])['id']))
folder=root/'listening-new24';folder.mkdir();examples=[];rms=lambda x:float(np.sqrt(np.mean(x*x)))
for name,ident in selected:
    s=cases[ident];start=max(0,round(s['activeStartSeconds']*48000)-24000);end=min(480000,start+144000);sl=slice(start,end)
    paths=dict(raw=s['input'],current=s['baselineFile'],plain=str(root/'plain'/(ident+'.wav')),guarded=str(root/'guarded'/(ident+'.wav')),reference=s['target'])
    tracks={k:sf.read(v,dtype='float64')[0]for k,v in paths.items()};gain=min(.06/max(rms(tracks['reference'][sl]),1e-8),.95/max(float(abs(v[sl]).max())for v in tracks.values()));files={}
    for key,wave in tracks.items():path=folder/(name+'-'+key+'.wav');sf.write(path,(wave[sl]*gain).astype('float32'),48000,subtype='FLOAT');files[key]=dict(path=str(path),sha256=sha(path))
    examples.append(dict(name=name,id=ident,sharedGain=gain,startSeconds=start/48000,seconds=(end-start)/48000,files=files))
output=dict(summary=summary,gates=gates,newValidationAllGatesPassed=all(gates['guarded']['new24'].values()),examples=examples,
    evaluationResultsSha256=sha(root/'evaluation-results.json'),sourceSha256=sha(Path(__file__)),
    boundary='New24mixtures were frozen before this training run and have speaker/recording-family-disjoint sources. Pools have prior experimental exposure; not unseen-by-all-history or device-independent certification. Known-train-sources are not fixed training mixtures for this random-mixture run.')
if(root/'calibration-result.json').exists():
    output['calibrationDecisionUsesKnownDevelopment']=True;output['boundary']+=' One scalar fitted on training-only clean speech; calibration decision follows the original validation,so this is reused development.'
(root/'grouped-results.json').write_text(json.dumps(output,indent=2),encoding='utf-8');print(json.dumps(dict(guarded=summary['guarded'],guardedGates=gates['guarded']),indent=2))
