"""Measure declared event-ratio coverage on known paired development sources."""
import argparse
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--cases',required=True);parser.add_argument('--output',required=True)
parser.add_argument('--range-db',nargs=2,type=float,default=[-28.,-4.])
args=parser.parse_args();records=[]
for case in json.loads(Path(args.cases).read_text())['cases']:
    if case['kind']=='clean':continue
    voice,rate=sf.read(case['target'],dtype='float64');mixed,other=sf.read(case['input'],dtype='float64')
    if rate!=48000 or other!=rate or voice.shape!=mixed.shape:raise ValueError('Invalid paired source')
    noise=mixed-voice;floor=max(float(abs(voice).max())*.01,1e-8);events=[]
    for a,b in event_regions(noise):
        at=a+int(np.argmax(abs(noise[a:b])))
        if not 48000<=at<len(voice)-2400:continue
        vp=float(abs(voice[max(0,at-480):min(len(voice),at+481)]).max())
        if vp<=floor:continue
        events.append(20*float(np.log10(abs(noise[a:b]).max()/vp)))
    if events:records.append({'case':case['id'],'voicedEvents':len(events),'ratiosDB':events,
        'p10p50p90DB':np.quantile(events,[.1,.5,.9]).tolist(),
        'belowFraction':float(np.mean(np.array(events)<args.range_db[0])),
        'aboveFraction':float(np.mean(np.array(events)>args.range_db[1]))})
values=np.array([v for r in records for v in r['ratiosDB']])
result={'scope':'Repeated known older voice plus mouse sources; not a measurement of the current mixed microphone recording.',
    'declaredTrainingRangeDB':args.range_db,'voicedEvents':len(values),'p10p50p90DB':np.quantile(values,[.1,.5,.9]).tolist(),
    'belowFraction':float(np.mean(values<args.range_db[0])),'aboveFraction':float(np.mean(values>args.range_db[1])),
    'rows':records,'productionCandidate':False}
Path(args.output).write_text(json.dumps(result,indent=2),encoding='utf8')
print(json.dumps({k:v for k,v in result.items() if k!='rows'}))
