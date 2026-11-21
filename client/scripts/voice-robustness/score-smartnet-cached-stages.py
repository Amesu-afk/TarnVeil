"""Score stage interventions against exact reproduced control,not qualify a release."""
import argparse
import json
from pathlib import Path

import numpy as np
import soundfile as sf


def read(path):
    wave,rate=sf.read(path,dtype='float64');assert rate==48000 and wave.shape==(480000,)and np.isfinite(wave).all()
    return wave


def gain(top,bottom):
    a=float(np.sum(top*top));b=float(np.sum(bottom*bottom))
    if a<=1e-30 and b<=1e-30:return 0.
    return float(10*np.log10(max(a,1e-30)/max(b,1e-30)))


p=argparse.ArgumentParser();p.add_argument('root',type=Path);args=p.parse_args();root=args.root
plan=json.loads((root/'plan-before-probe.json').read_text(encoding='utf-8'))
run=json.loads((root/'render-run.json').read_text(encoding='utf-8'));assert run['complete']
lookup={r['id']:r for r in run['rows']};all_rows={v['name']:[]for v in plan['variants']if v['name']!='current'}
for scene in plan['cases']:
    raw=read(scene['input']);target=read(scene['target']);control=read(lookup[scene['id']]['outputs']['current']['path'])
    start=round(scene['activeStartSeconds']*48000);end=round(scene['activeEndSeconds']*48000)
    for name in all_rows:
        output=read(lookup[scene['id']]['outputs'][name]['path'])
        row=dict(id=scene['id'],kind=scene['kind'],family=scene['family'],voiceDbfs=scene.get('requestedSpeechRmsDbfs'),
            outputPeak=float(np.max(np.abs(output))),maxPcmChange=float(np.max(np.abs(output-control))))
        if scene['kind']=='mixture':
            event=scene['eventSample'];s=slice(event-480,event+5760)
            a=(control-target)[s];b=(output-target)[s]
            row.update(eventErrorGainVsCurrentDb=gain(a,b),
                eventPeakErrorGainVsCurrentDb=float(20*np.log10(max(float(np.max(np.abs(a))),1e-30)/max(float(np.max(np.abs(b))),1e-30))),
                wholeErrorGainVsCurrentDb=gain((control-target)[start:end],(output-target)[start:end]))
        if scene['kind']=='control':
            row['wholeErrorGainVsCurrentDb']=gain((control-target)[start:end],(output-target)[start:end])
            windows=[]
            for at in range(start,end-4800+1,2400):
                sl=slice(at,at+4800)
                if np.sqrt(np.mean(target[sl]**2))>1e-7:windows.append(gain((control-target)[sl],(output-target)[sl]))
            row['worstClean100msGainDb']=min(windows)
        if scene['kind']=='noise-only':
            row['noiseOnlyPeakGainDb']=float(20*np.log10(max(float(np.max(np.abs(control))),1e-30)/max(float(np.max(np.abs(output))),1e-30)))
        if scene['kind']=='silence':row['exactZero']=bool(np.count_nonzero(output)==0)
        all_rows[name].append(row)
summaries={}
for name,rows in all_rows.items():
    mix=[r for r in rows if r['kind']=='mixture'];clean=[r for r in rows if r['kind']=='control']
    event=[r['eventErrorGainVsCurrentDb']for r in mix];peak=[r['eventPeakErrorGainVsCurrentDb']for r in mix]
    gates=dict(eventRmsMedian=float(np.median(event))>=plan['screen']['eventRmsMedianGainMinDb'],
        eventPeakMedian=float(np.median(peak))>=plan['screen']['eventPeakMedianGainMinDb'],
        cleanWhole=all(r['wholeErrorGainVsCurrentDb']>=-plan['screen']['cleanWholeRegressionMaxDb']for r in clean),
        clean100ms=all(r['worstClean100msGainDb']>=-plan['screen']['clean100msRegressionMaxDb']for r in clean),
        exactZero=all(r['exactZero']for r in rows if r['kind']=='silence'),peakSafety=all(r['outputPeak']<1 for r in rows))
    summaries[name]=dict(eventErrorMedianGainDb=float(np.median(event)),eventErrorP10Db=float(np.percentile(event,10)),
        peakErrorMedianGainDb=float(np.median(peak)),peakErrorP10Db=float(np.percentile(peak,10)),
        worstCleanWholeGainDb=min(r['wholeErrorGainVsCurrentDb']for r in clean),
        worstClean100msGainDb=min(r['worstClean100msGainDb']for r in clean),gates=gates,
        screenPassed=bool(all(gates.values()))and name!='model-only-diagnostic')
result=dict(summary=summaries,rows=all_rows,controlExactAllCases=True,cases=len(plan['cases']),
    acceptedImprovement=False,productChanged=False,training=False,
    boundary='Full-error changes include speech changes and noise;not isolated click attenuation. '
        'Reused public development only. Screen does not replace original full qualification gates. '
        'Model-only is a diagnostic counterfactual,not permission to remove speech protection.')
(root/'stage-probe-results.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
lines=['# Текущий SmartNet: защита речи и постфильтр', '',
    f"{len(plan['cases'])} ранее использованных development-сцен. Одна и та же закешированная оценка сети,без обучения. "
    'Контроль побайтово воспроизвёл прежние WAV. Model-only — диагностический контрфактуал. '
    'Постфильтр добавляет ослабление перед неизменённой защитой тихой речи.', '',
    '| Вариант | Медиана ошибки события против контроля | Медиана пиковой ошибки | Худший чистый100мс | Экран |',
    '|---|---:|---:|---:|---|']
for name,r in summaries.items():lines.append(f"| {name} | {r['eventErrorMedianGainDb']:.3f} | {r['peakErrorMedianGainDb']:.3f} | {r['worstClean100msGainDb']:.3f} | {r['screenPassed']} |")
lines+=['','Значения — дБ полной ошибки,не отдельного шумоподавления. Экран проверяет наличие эффекта '
    'и сохранность речи на известных данных. Он не заменяет прежние критерии,новый final или '
    'прослушивание. Модель/настройки приложения не менялись,производственной приёмки нет.']
(root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
print(json.dumps(dict(summary=summaries,cases=len(plan['cases']),controlExact=True,training=False)),flush=True)
