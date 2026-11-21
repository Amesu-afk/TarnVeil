"""Audit the frozen candidate, reused cases, new voices and actual browser taps."""
import hashlib,json,re
from datetime import datetime,timezone
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];scripts=Path(__file__).resolve().parent
out=root/'output/voice-robustness-20261018';play=root/'output/playwright'
load=lambda p:json.loads(p.read_text('utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
selection=load(out/'iteration5-selection.json');mode=selection['mode'];verified=0;artifacts={}
for name,value in selection['sources'].items():assert sha(scripts/name)==value,('Changed frozen source',name)
assert sha(root/'client/src/lib/audio/gtcrnDsp.ts')==selection['dspSha256']
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def record(p):
    global verified
    artifacts[str(p.relative_to(root))]=sha(p);verified+=1
def db(x):return float(20*np.log10(max(float(x),1e-12)))
def snr(y,s):return db(np.sqrt(np.mean(s*s)))-db(np.sqrt(np.mean((y-s)**2)))
def audit_run(folder,name,candidate=False):
    manifest=load(folder/'cases.json');run=load(folder/name/'run.json');scores=load(folder/(name+'-results.json'))
    assert run['corpusSha256']==sha(folder/'cases.json') and scores['metricSourceSha256']==selection['sources']['score.py']
    assert run['dryDelaySamples']==scores['fixedOutputDelaySamples']==0
    expected={c['id']:c for c in manifest['cases']};rows={r['id']:r for r in run['rows']};scored={r['id']:r for r in scores['rows']}
    assert len(rows)==len(run['rows'])==len(expected) and rows.keys()==scored.keys()==expected.keys()
    if candidate:
        for key,source_name in [('adapterSha256','paired-return-echo.ts'),('stableSha256','stable-return-echo.ts'),('presenceSha256','return-presence.ts'),('spectralSha256','spectral-return-presence.ts'),('acceptedSha256','sender-return-echo.ts'),('runnerSha256','run-linear-echo.mjs'),('checkpointSha256','checkpoint.mjs'),('evidenceSha256','reference-evidence.ts')]:assert run[key]==selection['sources'][source_name]
    else:assert run['adapterSha256']==selection['sources']['linear-return-echo.ts']
    controls=[]
    for key,c in expected.items():
        r=rows[key];wave=folder/name/(key+'.wav');assert sha(wave)==r['sha256']
        for k,f in [('inputSha256','input'),('referenceSha256','reference')]:assert sha(folder/c[f])==r[k]
        y,s=read(wave),read(folder/c['target']);sl=slice(312000,648000)
        assert abs(snr(y[sl],s[sl])-scored[key]['doubleTalk']['errorSnrDb'])<1e-6
        if c['condition'] in ['no-echo','opus-no-echo']:controls.append(bool(np.array_equal(y,read(folder/c['input']))))
        if candidate:
            for p in [wave,folder/c['input'],folder/c['reference'],folder/c['target']]:record(p)
    record(folder/'cases.json');record(folder/name/'run.json');record(folder/(name+'-results.json'))
    return manifest,run,scored,controls
offline=[];controls=[];gains=[];p95=[];split_counts={};previous=[]
splits=['','holdout','stress','codec','final-validation','final-codec','weak','fresh-paired-v5']
for sub in splits:
    folder=out/sub/'echo';manifest,run,new,exact=audit_run(folder,mode,True);_,_,old,_=audit_run(folder,'linear-reference-v3');controls+=exact;p95 += [r['p95Ms'] for r in run['rows']];split_counts[sub or 'development']=len(new)
    for key,x in new.items():
        if x['doubleTalkErrorSnrImprovementDb'] is None:continue
        delta=x['doubleTalk']['errorSnrDb']-old[key]['doubleTalk']['errorSnrDb'];gains.append(x['doubleTalk']['gainDb'])
        offline.append({'split':sub or 'development','id':key,'condition':x['condition'],'deltaErrorSnrDb':delta,'projectedVoiceGainDb':x['doubleTalk']['gainDb'],'improvementOverRawDb':x['doubleTalkErrorSnrImprovementDb']})
    if sub in ['weak','stress','final-validation','final-codec']:
        accepted=load(folder/'linear-reference-sender-growth-v2-results.json');assert accepted['metricSourceSha256']==selection['sources']['score.py']
        for x in accepted['rows']:
            if x['doubleTalkErrorSnrImprovementDb'] is None:continue
            old_delta=x['doubleTalk']['errorSnrDb']-old[x['id']]['doubleTalk']['errorSnrDb']
            if old_delta<-.2:previous.append({'split':sub,'id':x['id'],'previousDeltaDb':old_delta,'newDeltaDb':new[x['id']]['doubleTalk']['errorSnrDb']-old[x['id']]['doubleTalk']['errorSnrDb']})
assert len(previous)==5
regressions=[r for r in offline if r['deltaErrorSnrDb']<selection['checks']['regressionThresholdDb']]
replay=load(out/'sender-replay-paired-v5/results.json')
for key,name in [('pairedSha256','paired-return-echo.ts'),('stableSha256','stable-return-echo.ts'),('acceptedSha256','sender-return-echo.ts'),('presenceSha256','return-presence.ts'),('spectralSha256','spectral-return-presence.ts'),('runnerSha256','replay-sender.mjs')]:assert replay[key]==selection['sources'][name]
assert len(replay['rows'])==16 and len(replay['comparisons'])==8
for r in replay['rows']:
    p=out/'sender-replay-paired-v5'/(r['id']+'.wav');assert sha(p)==r['sha256'];record(p)
    capture=r['id'].split('--')[0]
    for k,n in [('referenceSha256','friend-reference'),('inputSha256','friend-raw'),('targetSha256','friend-target')]:assert sha(play/capture/(n+'.wav'))==r[k]
replay_regressions=[{'capture':c['capture'],**w} for c in replay['comparisons'] for w in c['windows'] if w['deltaErrorSnrDb'] is not None and w['deltaErrorSnrDb']<-.2]
record(out/'sender-replay-paired-v5/results.json')
browser={};checks={};rtp=[]
routes={'/dsp.js':None,'/evidence.js':'reference-evidence.ts','/linear.js':'paired-return-echo.ts','/stable.js':'stable-return-echo.ts','/presence.js':'return-presence.ts','/spectral.js':'spectral-return-presence.ts','/probe.mjs':'sender-aec-browser.mjs','/sender-worklet.mjs':'paired-aec-worklet.mjs'}
for reference,desired,scale,profile in selection['browserCases']:
    folder=play/('sender-paired-20261019-'+profile);data=load(folder/'sender-results.json');meta=load(folder/'sender-metadata.json');served=load(folder/'served-source.json');served_sources={s['url']:s for s in served['sources']}
    assert data['metricSha256']==selection['sources']['score-sender-aec.py'] and data['provenanceSha256']==meta['provenanceSha256']==sha(folder/'served-source.json') and data['metadataSha256']==sha(folder/'sender-metadata.json')
    assert served['serverSha256']==selection['sources']['serve-paired-aec.mjs'] and meta['filterStats']['state']=='active' and meta['filterStats']['failure'] is None
    assert meta['filterStats']['declaredDelaySamples']==480 and meta['desiredScale']==served['desiredScale']==scale and meta['echoProfile']==served['echoProfile']==profile
    for route,name in routes.items():assert served_sources[route]['sourceSha256']==(selection['dspSha256'] if name is None else selection['sources'][name])
    for file,value in data['files'].items():assert sha(folder/file)==value;record(folder/file)
    for fixture in served['fixtures']:assert sha(Path(fixture['path']))==fixture['originalSha256']
    assert all('audio/opus' in [r.get('mimeType') for r in meta[side]] for side in ['caller','friend'])
    if profile in ['direct','room']:
        w=[w for w in data['senderWindows'] if w['label'].startswith('double-talk')]
        checks[profile]=all(v['totalErrorImprovementDb']>=selection['checks'][profile+'DoubleTalkErrorImprovementDb'] and v['projectedVoiceGainDb']>=selection['checks']['quietProjectedGainMinDb'] for v in w)
    if profile=='no-echo':checks[profile]=data['noEchoSenderBitExact'] is True
    rtp.append({'profile':profile,'inbound':[{'side':side,**v} for side in ['caller','friend'] for v in meta[side] if v['type']=='inbound-rtp']})
    browser[profile]={'results':data,'metadata':meta}
    for name in ['sender-results.json','sender-metadata.json','served-source.json']:record(folder/name)
fresh_replay=load(out/'fresh-sender-replay/results.json');assert fresh_replay['selectionSha256']==sha(out/'iteration5-selection.json')
assert fresh_replay['runnerSha256']==sha(scripts/'replay-fresh-sender.mjs') and len(fresh_replay['rows'])==8
for r in fresh_replay['rows']:
    p=out/'fresh-sender-replay'/(r['id']+'.wav');assert sha(p)==r['sha256'];record(p)
    profile=r['id'].split('--')[0];folder=play/('sender-paired-20261019-'+profile)
    for key,name in [('referenceSha256','friend-reference'),('inputSha256','friend-raw'),('targetSha256','friend-target')]:assert sha(folder/(name+'.wav'))==r[key]
for c in fresh_replay['comparisons']:assert c['liveSha256']==sha(play/('sender-paired-20261019-'+c['profile'])/'friend-processed.wav')
disappears=next(c for c in fresh_replay['comparisons'] if c['profile']=='disappears');post=next(w for w in disappears['windows'] if w['start']==10.5)
checks['disappears']=post['liveErrorImprovementOverAcceptedDb']>=selection['checks']['disappearsPostVoiceErrorImprovementDb'] and post['liveProjectedVoiceGainDb']>=selection['checks']['quietProjectedGainMinDb']
record(out/'fresh-sender-replay/results.json')
folder=play/'sender-paired-20261019-disappears';x=read(folder/'friend-raw.wav');y=read(folder/'friend-processed.wav');s=read(folder/'friend-target.wav')
active=np.flatnonzero(np.abs(x[:14*48000]-s[:14*48000])>1e-7);echo_end=float(active[-1]/48000)
transition=[]
for start in np.arange(10,14,.25):
    sl=slice(int(start*48000),int((start+.25)*48000));transition.append({'start':float(start),'end':float(start+.25),'inputErrorRms':float(np.sqrt(np.mean((x[sl]-s[sl])**2))),'outputErrorRms':float(np.sqrt(np.mean((y[sl]-s[sl])**2)))})
diagnostic=load(out/'disappears-fresh-diagnostic/presence.json');first_release=next(r['seconds'] for r in diagnostic if r['seconds']>echo_end and r['spectral']['weight']>0)
record(out/'disappears-fresh-diagnostic/presence.json')
tests=(out/'iteration5-tests.log').read_text('utf-8');assert 'tests 36' in tests and 'pass 36' in tests and 'fail 0' in tests;record(out/'iteration5-tests.log')
summary={'status':'research-improvement-with-remaining-regression-not-production-ready','generatedAtUtc':datetime.now(timezone.utc).isoformat(),'productionModified':False,'sourcesFrozen':True,'testsPassed':36,'offlineScenes':sum(split_counts.values()),'splitCounts':split_counts,'noEchoControls':len(controls),'allNoEchoBitExact':all(controls),'originalFiveRegressions':previous,'allOriginalFiveResolved':all(r['newDeltaDb']>=-.2 for r in previous),'offlineRegressionsOver0_2Db':regressions,'freshOfflineRegressions':[r for r in regressions if r['split']=='fresh-paired-v5'],'projectedGainRangeDb':[min(gains),max(gains)],'offlinePerBlockP95MsRange':[min(p95),max(p95)],'recordedBrowserReplays':8,'recordedReplayRegressions':replay_regressions,'newBrowserCaptures':4,'browserChecks':checks,'browserChecksPassed':all(checks.values()),'newDisappearancePostVoice':post,'transitionDiagnostic':{'echoEndSeconds':echo_end,'firstSampledSpectralReleaseSeconds':first_release,'sampleIntervalSeconds':.04,'quarterSecondErrorWindows':transition},'rtpCounters':rtp,'hashedArtifacts':verified,'artifactSha256':artifacts,'boundaries':['No physical microphone/headphones/acoustic call test','No production native AEC plus SmartNet graph integration','RTP concealment counters occurred; CPU/glitch-free playout not certified','Independent RTP decoder tracks are not aligned targets','Click candidate remains unaccepted; no click fix in this iteration','Some delay/coded paths retain substantial echo even when improved vs baseline']}
lines=['# Эхо: следующая итерация, 19 октября 2026','','Кандидат исправляет пять прежних регрессий и заметно уменьшает искусственный возврат после исчезновения эха. Все критерии готовности к выпуску не выполнены. Код приложения и модель по умолчанию не менялись.','','## Что изменено','','Обучение пути защищено от коротких ложных сдвигов задержки и от независимой речи. Проверка исчезновения возврата включается после надёжного изучения пути. Два причинных предсказателя сравниваются по их разнице и опорному звуку; чистый голос используется только в измерениях. Спектральная проверка помогает отпускать старый прогноз при продолжающемся постороннем голосе. Она плавно прекращает вычитание, не задаёт ослабление самому голосу. Идентификации диктора, персонального обучения или новых нейросетевых весов нет.','','## Проверки','','36 тестов прошли: смена/исчезновение/возвращение пути, тихий чистый вход, недостаток независимых наблюдений, невыученный путь, сохранение старого алгоритма в теневой ветви, сброс состояния, 128/480 буферизация и безопасное сохранение файлов. Постоянная буферизация Worklet — 480 отсчётов (10 мс); это не измеренная задержка звонка.','','| Прежняя проблемная сцена | Старый вариант относительно v3, дБ | Новый кандидат относительно v3, дБ |','|---|---:|---:|']
for r in previous:lines.append(f'| {r["split"]}/{r["id"]} | {r["previousDeltaDb"]:+.3f} | {r["newDeltaDb"]:+.3f} |')
lines+=['',f'Проверены {sum(split_counts.values())} цифровые сцены: 120 прежних и 24 новых. У всех {len(controls)} контролей без эха выход побитово совпадает со входом. Новые голоса p249/p250/p251 подготовлены и оценены после фиксации исходников. Параметры после них не менялись. Это новые голоса для данной локальной итерации, не доказательство их отсутствия в историческом обучении SmartNet.','','| Набор | Сцен |','|---|---:|']
for k,v in split_counts.items():lines.append(f'| {k} | {v} |')
lines+=['',f'Относительно v3 остаётся {len(regressions)} ухудшение/ухудшений полной ошибки более 0.2 дБ; на 24 новых сценах — {len(summary["freshOfflineRegressions"])}. Порог был записан до новых тестов и не ослаблялся.','','| Оставшаяся регрессия | Изменение, дБ |','|---|---:|']
for r in regressions:lines.append(f'| {r["split"]}/{r["id"]} | {r["deltaErrorSnrDb"]:+.3f} |')
lines+=['','Сравнение восьми старых синхронных браузерных записей с принятым на слух sender-v2 подтверждает освобождение голоса после исчезновения эха. В позднем участке прежней room-записи 17.5–19.5 с полная ошибка выше на 3.696 дБ: RMS 2.91e-5, при этом выигрыш относительно сырого входа около 39.35 дБ. Малый абсолютный остаток не объявляется неслышимым без прослушивания.','','## Новые браузерные записи','','Четыре последовательных запуска Chromium 156: действительно декодированный входящий Opus является опорой, синтетический микрофон обработан до обратного Opus. Тихий голос имеет общий масштаб 0.03; в disappearance используется обычная громкость. Физический микрофон и динамики не задействованы.','','| Сцена | Полная ошибка при разговоре: выигрыш к сырому входу, дБ | Проекция голоса, дБ | Проверка |','|---|---:|---:|---|']
for profile in ['direct','room']:
    w=[w for w in browser[profile]['results']['senderWindows'] if w['label'].startswith('double-talk')]
    lines.append('| '+profile+' | '+' / '.join(f'{v["totalErrorImprovementDb"]:.2f}' for v in w)+' | '+' / '.join(f'{v["projectedVoiceGainDb"]:+.4f}' for v in w)+' | '+str(checks[profile])+' |')
lines += ['',f'Контроль без эха побитово сохранён: {checks["no-echo"]}. Для исчезновения проверяется отдельное окно 10.5–13.5 с, когда эхо уже отключено, а голос продолжается. Ошибка текущего живого Worklet относительно синхронного чистого голоса: {post["liveCandidateErrorRms"]:.8g} RMS; принятый sender-v2 на точно том же записанном входе: {post["acceptedErrorRms"]:.8g}. Выигрыш {post["liveErrorImprovementOverAcceptedDb"]:.2f} дБ, проекция голоса {post["liveProjectedVoiceGainDb"]:+.5f} дБ. Заранее заданная проверка: {checks["disappears"]}.',f'Разбор по времени: входной цифровой возврат заканчивается около {echo_end:.3f} с. Спектральное освобождение старого прогноза в причинном повторе впервые видно в выборке {first_release:.2f} с (шаг диагностической выборки 40 мс). На участке 10.25–10.50 с остаётся заметный искусственный остаток; с 11.25 с ошибка почти исчезает. Причина провала критерия — запоздалая реакция и начальный всплеск, а не устойчивое ослабление голоса. Сильный независимый голос делает спектральные оценки неоднозначными, требование двух последовательных подтверждений откладывает решение.',f'Расхождение живого Worklet и причинного офлайн-повтора в этом окне: {post["liveVsReplayRms"]:.8g} RMS. Повтор использует только известный сдвиг опоры 480 отсчётов, без подбора по цели.','','После обратного RTP сравниваются только широкие окна с проверенной тишиной контрольного голоса; отдельные декодеры нельзя вычитать как идеально совмещённые компоненты. В метаданных есть concealedSamples при нулевых packetsLost. Это может включать запуск/планирование локального декодера; причина не установлена. Отсутствие аудиосрывов и запас CPU не подтверждены этими проверками. Очень высокие цифры подавления идеального цифрового эха достигают численного пола и не описывают акустику комнаты.','','## Оставшаяся работа','','Следующая цель — быстрее и надёжнее распознавать прекращение возврата под сильным независимым голосом, сохраняя частичный реальный возврат и тихую речь. Свежая неудачная запись теперь является материалом разработки; для следующего кандидата потребуется новая независимая проверка.','','Кандидат ещё не включён в настоящий тракт браузерного AEC и SmartNet. Нужны проверка совместной обработки, замена/сброс устройств, нагрузка AudioWorklet, акустика, наушники/Bluetooth и внешний звонок. Некоторые изменяющиеся/кодированные пути всё ещё оставляют эхо. Общая слышимая естественность речи новыми измерениями не доказана.','','Клики в этой итерации не исправлены. Отзыв пользователя «Разницы почти нет» о прежнем V5 сохраняется; этот вариант не выбран. Положительный отзыв «Возврат меньше, голос сохраняется» относится к предыдущему одному фрагменту sender-v2, а не ко всем новым сценариям.','','## Воспроизводимость','','iteration5-selection.json фиксирует источники, условия и критерии до новых голосов. iteration5-summary.json содержит все результаты, регрессии, RTP-счётчики и хеши входов/выходов. Исторические прерванные прогоны с нулевыми checkpoint-файлами не использованы. Новая атомарная запись синхронизирует временный файл до переименования; некорректный checkpoint отвергается. Старые результаты сохранены отдельно.','','Основные источники: paired-return-echo.ts, stable-return-echo.ts, return-presence.ts, spectral-return-presence.ts. Стенд: serve-paired-aec.mjs и paired-aec-worklet.mjs. Исходные v3 и sender-v2 сохранены. Отчёт проверяет исходники и заново вычисляет полную ошибку из WAV на одной фиксированной временной сетке.']
(out/'iteration5-summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False),encoding='utf-8');(out/'iteration5-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
print(json.dumps({k:v for k,v in summary.items() if k not in ['artifactSha256','rtpCounters','recordedReplayRegressions']},indent=2,ensure_ascii=True))
