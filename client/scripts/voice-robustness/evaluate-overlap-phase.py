"""Fixed development experiment; clean targets used only for scoring."""
import hashlib
import importlib.util
import json
from pathlib import Path
import numpy as np
import soundfile as sf

base = Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root = base / 'voice-overlap-phase-20261022'
root.mkdir()
script = Path(__file__).with_name('overlap-phase-inpaint.py')
spec = importlib.util.spec_from_file_location('trial', script)
trial = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trial)
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
db = lambda x: float(20*np.log10(max(float(x), 1e-20)))
rms = lambda x: float(np.sqrt(np.mean(x*x)))
corpora = [Path('output/voice-quiet-click-repair-20261021/development/click').resolve(), base/'voice-click-fused-reserve-20261022/click']
protocol = dict(parameters=trial.PARAMETERS, processorSha256=sha(script), runnerSha256=sha(Path(__file__)),
                corpora=[dict(path=str(c),sha256=sha(c/'cases.json')) for c in corpora],
                scope='68 exposed development mixtures/controls. Fixed phase-continuity hypothesis; '
                      'inference sees only raw and repair1600 enhanced waveform. Targets/events only score. '
                      'No private voice, model training, parameter sweep, fresh validation or realtime claim.',
                gates=dict(cleanWholeRegressionMaxDb=.2,cleanWorst100msRegressionMaxDb=1,
                           speechClickMedianImprovementMinDb=1, speechClickP10RegressionMaxDb=.2))
(root/'protocol-before-processing.json').write_text(json.dumps(protocol,indent=2))
(root/'processor-frozen.py').write_bytes(script.read_bytes())
out = root/'output'
out.mkdir()
rows, impacts = [], []

def read(path):
    x,sr=sf.read(path,dtype='float64')
    assert sr==48000 and np.isfinite(x).all() and x.ndim==1
    return x

for corpus in corpora:
    manifest = load(corpus/'cases.json')
    run = load(corpus/'quiet-repair1600/run.json')
    assert run['modelSha256']=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
    before_after = {}
    for scene in manifest['cases']:
        ident=scene['id']
        raw, target = read(corpus/scene['input']), read(corpus/scene['target'])
        path=corpus/'quiet-repair1600'/(ident+'.wav')
        record=next(r for r in run['rows'] if r['id']==ident)
        assert sha(path)==record['sha256'] and sha(corpus/scene['input'])==record['inputSha256']
        before=read(path)
        after,events=trial.process(raw,before)
        before_after[ident]=(before,after)
        sf.write(out/(ident+'.wav'),after,48000,subtype='FLOAT')
        s=slice(144000,336000)
        local=[]
        for start in range(144000,336000,4800):
            sl=slice(start,start+4800)
            local.append(dict(start=start/48000,targetRmsDbfs=db(rms(target[sl])),
                              errorGainDb=db(rms(before[sl]-target[sl]))-db(rms(after[sl]-target[sl]))))
        row=dict(id=ident,kind=scene['kind'],speaker=scene['speaker'],attenuationDb=scene['attenuationDb'],
                 repairs=len(events),events=events,speechErrorGainDb=db(rms(before[s]-target[s]))-db(rms(after[s]-target[s])),
                 worst100ms=min(local,key=lambda x:x['errorGainDb']),outputSha256=sha(out/(ident+'.wav')))
        rows.append(row)
        if scene['kind']=='mixture':
            for event in scene['events']:
                lo,hi=event-480,event+5760
                if not (3.2*48000<lo<hi<6.8*48000):continue
                sl=slice(lo,hi)
                if rms(target[sl])<10**((-42-scene['attenuationDb'])/20):continue
                impacts.append(dict(id=ident,event=event,
                                    errorPeakGainDb=db(np.max(abs(before[sl]-target[sl])))-db(np.max(abs(after[sl]-target[sl]))),
                                    errorRmsGainDb=db(rms(before[sl]-target[sl]))-db(rms(after[sl]-target[sl]))))
        print(json.dumps(dict(id=ident,repairs=len(events),speechErrorGainDb=row['speechErrorGainDb'])),flush=True)
clean=[r for r in rows if r['kind']=='control']
gains=[r['errorPeakGainDb'] for r in impacts]
summary=dict(scenes=len(rows),speechClickEvents=len(gains),
             cleanWorstWholeErrorGainDb=min(r['speechErrorGainDb'] for r in clean),
             cleanWorst100msErrorGainDb=min(r['worst100ms']['errorGainDb'] for r in clean),
             speechClickPeakGainMedianDb=float(np.median(gains)),speechClickPeakGainP10Db=float(np.percentile(gains,10)),
             speechClickPeakGainMinimumDb=min(gains),speechClickEventsImprovedOver1Db=sum(g>1 for g in gains))
gates=dict(cleanWhole=summary['cleanWorstWholeErrorGainDb']>=-.2,
           clean100ms=summary['cleanWorst100msErrorGainDb']>=-1,
           overlapMedian=summary['speechClickPeakGainMedianDb']>=1,
           overlapP10=summary['speechClickPeakGainP10Db']>=-.2)
(root/'results.json').write_text(json.dumps(dict(summary=summary,gates=gates,allPassed=all(gates.values()),rows=rows,impacts=impacts,protocolSha256=sha(root/'protocol-before-processing.json'),boundary=protocol['scope']+' Full error includes speech damage, not a uniquely separated click signal.'),indent=2))
print(json.dumps(dict(summary=summary,gates=gates)),flush=True)
