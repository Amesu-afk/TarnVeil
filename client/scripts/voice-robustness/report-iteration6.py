"""Audit faster release, all regression PCM, fresh browser sources and examples."""
import hashlib,json
from pathlib import Path
from datetime import datetime,timezone
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];scripts=Path(__file__).resolve().parent;out=root/'output/voice-robustness-20261018';play=root/'output/playwright'
load=lambda p:json.loads(p.read_text('utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
selection=load(out/'iteration6-selection.json');sources=selection['sources'];mode=selection['mode'];artifacts={}
for name,value in sources.items():assert sha(scripts/name)==value,('Changed source',name)
assert sha(root/'client/src/lib/audio/gtcrnDsp.ts')==selection['dspSha256']
phase_selection=load(out/'iteration6-phase-instrumentation.json')
assert phase_selection['dspSelectionSha256']==sha(out/'iteration6-selection.json')
for name,value in phase_selection['sources'].items():assert sha(scripts/name)==value
def record(p):artifacts[str(p.relative_to(root))]=sha(p)
def read(p):
    x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-12)))
splits=['','holdout','stress','codec','final-validation','final-codec','weak','fresh-paired-v5','fresh-fast-v6'];offline=[];controls=[];counts={};gains=[]
for sub in splits:
    folder=out/sub/'echo';manifest=load(folder/'cases.json');expected={c['id']:c for c in manifest['cases']};new=load(folder/(mode+'-results.json'));previous=load(folder/'linear-reference-paired-v5-results.json');old={r['id']:r for r in previous['rows']};run=load(folder/mode/'run.json')
    assert new['metricSourceSha256']==previous['metricSourceSha256']==sources['score.py'] and new['fixedOutputDelaySamples']==previous['fixedOutputDelaySamples']==0
    assert run['corpusSha256']==sha(folder/'cases.json') and len(run['rows'])==len(expected)==len(new['rows']) and {r['id'] for r in run['rows']}==set(expected)==set(old)
    for k,n in [('adapterSha256','fast-return-echo.ts'),('spectralSha256','fast-spectral-return-presence.ts'),('stableSha256','stable-return-echo.ts'),('presenceSha256','return-presence.ts'),('runnerSha256','run-fast-echo.mjs'),('checkpointSha256','checkpoint.mjs')]:assert run[k]==sources[n]
    scored={r['id']:r for r in new['rows']};prior_run=load(folder/'linear-reference-paired-v5/run.json');prior_rows={r['id']:r for r in prior_run['rows']};assert prior_run['adapterSha256']==sources['paired-return-echo.ts'] and prior_run['corpusSha256']==run['corpusSha256']
    for row in run['rows']:
        c=expected[row['id']];wave=folder/mode/(row['id']+'.wav');assert sha(wave)==row['sha256']
        for k,n in [('inputSha256','input'),('referenceSha256','reference')]:assert sha(folder/c[n])==row[k]
        y=read(wave);s=read(folder/c['target']);x=read(folder/c['input']);a_path=folder/'linear-reference-paired-v5'/(row['id']+'.wav');assert sha(a_path)==prior_rows[row['id']]['sha256'];a=read(a_path);sl=slice(312000,648000)
        value=db(rms(s[sl]))-db(rms(y[sl]-s[sl]));assert abs(value-scored[row['id']]['doubleTalk']['errorSnrDb'])<1e-6
        assert abs(db(rms(s[sl]))-db(rms(a[sl]-s[sl]))-old[row['id']]['doubleTalk']['errorSnrDb'])<1e-6
        if c['condition'] in ['no-echo','opus-no-echo']:controls.append(bool(np.array_equal(x,y)))
        else:
            r=scored[row['id']];gains.append(r['doubleTalk']['gainDb']);offline.append({'split':sub or 'development','id':row['id'],'deltaErrorSnrDb':value-old[row['id']]['doubleTalk']['errorSnrDb'],'projectedGainDb':r['doubleTalk']['gainDb']})
        for p in [wave,a_path,folder/c['target'],folder/c['input'],folder/c['reference']]:record(p)
    counts[sub or 'development']=len(expected)
    for p in [folder/'cases.json',folder/mode/'run.json',folder/(mode+'-results.json')]:record(p)
regressions=[r for r in offline if r['deltaErrorSnrDb']<-.2]
replays={}
for name,manifest_name,count in [('iteration6-replay-v1','iteration6-development-captures.json',12),('iteration6-fresh-replay','iteration6-fresh-captures.json',4),('iteration6-phase-replay','iteration6-phase-captures.json',4)]:
    data=load(out/name/'results.json');manifest=load(out/manifest_name);assert data['manifestSha256']==sha(out/manifest_name) and len(data['comparisons'])==count and len(data['rows'])==count*2
    for source,value in data['sources'].items():assert value==(sources[source] if source in sources else phase_selection['sources'][source])
    folders={c['id']:root/c['folder'] for c in manifest['captures']}
    for r in data['rows']:
        p=out/name/(r['id']+'.wav');assert sha(p)==r['sha256'];record(p);folder=folders[r['id'].rsplit('--',1)[0]]
        for k,n in [('referenceSha256','friend-reference'),('inputSha256','friend-raw'),('targetSha256','friend-target')]:assert sha(folder/(n+'.wav'))==r[k]
    replays[name]=data;record(out/name/'results.json');record(out/manifest_name)
def transition(c,replay_name,live=False):
    folder=root/c['folder'];x=read(folder/'friend-raw.wav');s=read(folder/'friend-target.wav');active=np.flatnonzero(abs(x[:14*48000]-s[:14*48000])>1e-7);end=float(active[-1]/48000)
    events={k:[t for t in c[k]['releases'] if t>=end] for k in ['previous','fast']}
    result={'echoEndSeconds':end,'releaseTimes':events,'releaseLagSeconds':{k:(v[0]-end if v else None) for k,v in events.items()},'postWindow':next(w for w in c['windows'] if w['start']==10.5 and w['end']==13.5),'quarterSecondWindows':c['windows'][4:]}
    if live:
        y=read(folder/'friend-processed.wav');replay=read(out/replay_name/(c['id']+'--fast.wav'));sl=slice(504000,648000)
        result['liveVsReplayRms']=rms(y[sl]-replay[sl]);result['livePostErrorRms']=rms(y[sl]-s[sl]);result['liveVsReplayBitExact']=bool(np.array_equal(y[sl],replay[sl]));assert result['liveVsReplayRms']<1e-7
        result['liveSha256']=sha(folder/'friend-processed.wav')
    return result
development=next(c for c in replays['iteration6-replay-v1']['comparisons'] if c['id']==selection['developmentCapture']);dev_transition=transition(development,'iteration6-replay-v1')
fresh=next(c for c in replays['iteration6-phase-replay']['comparisons'] if c['id']=='sender-fast-phase2-20261019-disappears');fresh_transition=transition(fresh,'iteration6-phase-replay',True)
browser={};checks={};rtp=[]
initial_room=load(play/'sender-fast-20261019-room/sender-results.json')
initial_room_talk=[w for w in initial_room['senderWindows'] if w['label'].startswith('double-talk')]
initial_room_passed=all(w['totalErrorImprovementDb']>=selection['checks']['roomDoubleTalkErrorImprovementDb'] for w in initial_room_talk)
assert np.array_equal(read(out/'iteration6-fresh-replay/sender-fast-20261019-room--previous.wav'),read(out/'iteration6-fresh-replay/sender-fast-20261019-room--fast.wav'))
for profile in ['disappears','direct','room','no-echo']:
    folder=play/('sender-fast-20261019-'+profile);data=load(folder/'sender-results.json');assert data['metricSha256']==sources['score-sender-aec.py'] and data['provenanceSha256']==sha(folder/'served-source.json')
    for file,value in data['files'].items():assert sha(folder/file)==value;record(folder/file)
routes={'/linear.js':'fast-return-echo.ts','/stable.js':'stable-return-echo.ts','/presence.js':'return-presence.ts','/spectral.js':'fast-spectral-return-presence.ts','/evidence.js':'reference-evidence.ts','/probe.mjs':'phase-aec-browser.mjs','/sender-worklet.mjs':'phase-aec-worklet.mjs'}
for reference,desired,scale,profile in selection['browserCases']:
    folder=play/('sender-fast-phase2-20261019-'+profile);data=load(folder/'sender-results.json');meta=load(folder/'sender-metadata.json');served=load(folder/'served-source.json');by_url={v['url']:v for v in served['sources']}
    assert meta['provenanceSha256']==data['provenanceSha256']==sha(folder/'served-source.json') and data['metadataSha256']==sha(folder/'sender-metadata.json') and data['metricSha256']==sources['score-sender-aec.py']
    assert served['serverSha256']==phase_selection['sources']['serve-phase-fast-aec.mjs'] and meta['filterStats']['state']=='active' and meta['filterStats']['failure'] is None and meta['filterStats']['declaredDelaySamples']==480
    assert served['desiredScale']==meta['desiredScale']==scale and served['echoProfile']==meta['echoProfile']==profile and served['engine']=='fast'
    for url,name in routes.items():assert by_url[url]['sourceSha256']==(sources[name] if name in sources else phase_selection['sources'][name])
    assert by_url['/dsp.js']['sourceSha256']==selection['dspSha256']
    declared=next(c for c in replays['iteration6-phase-replay']['comparisons'] if c['id']=='sender-fast-phase2-20261019-'+profile)
    assert declared['fast']['captureMetadataSha256']==sha(folder/'sender-metadata.json') and declared['fast']['warmupPrefixSamples']==meta['captureStartFrame']-meta['filterStats']['firstProcessFrame']-480
    actual=read(folder/'friend-processed.wav');reproduced=read(out/'iteration6-phase-replay'/(declared['id']+'--fast.wav'));sl=slice(312000,936000)
    declared['liveVsReplayRms']=rms(actual[sl]-reproduced[sl]);declared['liveVsReplayBitExact']=bool(np.array_equal(actual[sl],reproduced[sl]));assert declared['liveVsReplayRms']<1e-7
    for file,value in data['files'].items():assert sha(folder/file)==value;record(folder/file)
    for fixture in served['fixtures']:assert sha(Path(fixture['path']))==fixture['originalSha256']
    if profile in ['direct','room']:
        talk=[w for w in data['senderWindows'] if w['label'].startswith('double-talk')]
        checks[profile]=all(w['totalErrorImprovementDb']>=selection['checks'][profile+'DoubleTalkErrorImprovementDb'] and w['projectedVoiceGainDb']>=selection['checks']['quietProjectedGainMinDb'] for w in talk)
    elif profile=='no-echo':checks[profile]=data['noEchoSenderBitExact'] is True
    else:
        lag=fresh_transition['releaseLagSeconds']['fast'];checks[profile]=lag is not None and lag<=selection['checks']['newTransitionReleaseLagMaxSeconds']
    for side in ['caller','friend']:
        assert any(v.get('mimeType')=='audio/opus' for v in meta[side]);rtp += [{'profile':profile,'side':side,**v} for v in meta[side] if v['type']=='inbound-rtp']
    browser[profile]={'results':data,'metadata':meta}
    for file in ['sender-results.json','sender-metadata.json','served-source.json']:record(folder/file)
checks['developmentPostWindow']=dev_transition['postWindow']['deltaErrorSnrDb']>=selection['checks']['developmentWindowGainMinDb']
replay_regressions=[{'id':c['id'],**w} for d in replays.values() for c in d['comparisons'] for w in c['windows'][:4] if w['deltaErrorSnrDb'] is not None and w['deltaErrorSnrDb']<-.2]
tests=(out/'iteration6-tests.log').read_text('utf-8');assert 'tests 43' in tests and 'pass 43' in tests and 'fail 0' in tests;record(out/'iteration6-tests.log')
examples=load(out/'listening/iteration6/examples.json');assert examples['selectionSha256']==sha(out/'iteration6-selection.json') and examples['generatorSha256']==sha(scripts/'make-iteration6-examples.py')
for s in examples['sets']:
    for file in s['outputs'].values():p=root/file['path'];assert sha(p)==file['sha256'] and file['peakBeforeQuantization']<.98;record(p)
record(out/'listening/iteration6/examples.json')
summary={'generatedAtUtc':datetime.now(timezone.utc).isoformat(),'status':'faster-prototype-room-suppression-and-physical-call-validation-pending','productionModified':False,'sourcesFrozen':True,'testsPassed':43,'offlineScenes':sum(counts.values()),'splitCounts':counts,'noEchoControls':len(controls),'allNoEchoBitExact':all(controls),'regressionsVsPreviousOver0_2Db':regressions,'replayRegressionsVsPreviousOver0_2Db':replay_regressions,'voiceProjectionGainRangeDb':[min(gains),max(gains)],'developmentTransition':dev_transition,'newVoiceTransition':fresh_transition,'newBrowserCaptureCount':8,'phaseValidatedRepeatCount':4,'initialFreshRoomCriteriaPassed':initial_room_passed,'phaseReplayChecks':[{'id':c['id'],'rms':c['liveVsReplayRms'],'bitExact':c['liveVsReplayBitExact']} for c in replays['iteration6-phase-replay']['comparisons']],'browserChecks':checks,'browserChecksPassed':all(checks.values()),'rtpCounters':rtp,'hashedArtifacts':len(artifacts),'artifactSha256':artifacts,'remaining':['Room suppression below the frozen10dB criterion remains, unchanged vs previous engine on identical PCM','Initial causal detection transient is shortened, not eradicated','One prior coded scene remains0.209dB worse than original v3; no new regression vs v5','Physical microphone/headphones/native AEC plus SmartNet and external call unverified','RTP concealment occurred; CPU/glitch-free playout not certified','Listening examples are not user acceptance','Clicks unchanged']}
lines=['# Быстрая реакция на исчезновение эха — 19 октября 2026','','Ускорена реакция исследовательского фильтра без изменения уровня самого входного голоса. Никакой персональной модели голоса или мыши нет. Приложение и модель по умолчанию не менялись.','','## Изменение','','На надёжно изученном пути одно особенно убедительное наблюдение по 24 и более спектральным пикам теперь достаточно для прекращения старого вычитания. Требуются почти нулевые верхняя квартиль и медиана при отрицательной нижней квартиле; положительный когерентный частичный возврат сохраняется как присутствующий. Обычное правило двух подтверждений и подтверждение восстановления сохранены. Плавное освобождение вычитания ускорено с коэффициента 0.25 до 0.65 за 10 мс. Чистая цель недоступна алгоритму.','','## Скорость и границы','','| Запись | Конец входного эха, с | Старый фильтр: начало отпускания, с | Новый: начало отпускания, с |','|---|---:|---:|---:|']
for label,d in [('Проблемная запись разработки',dev_transition),('Новый голос после фиксации',fresh_transition)]:
    old=d['releaseTimes']['previous'];new=d['releaseTimes']['fast'];lines.append(f'| {label} | {d["echoEndSeconds"]:.3f} | {old[0] if old else "none"} | {new[0] if new else "none"} |')
lines += ['',f'В проблемной записи задержка реакции уменьшилась с {dev_transition["releaseLagSeconds"]["previous"]:.3f} до {dev_transition["releaseLagSeconds"]["fast"]:.3f} с. В отдельном окне 10.5–13.5 с RMS ошибки уменьшился с {dev_transition["postWindow"]["previousErrorRms"]:.8g} до {dev_transition["postWindow"]["fastErrorRms"]:.8g}. Последняя величина близка к численному полу идеального цифрового стенда, это не результат акустического звонка. Начальный короткий всплеск сразу после исчезновения эха остаётся; сравниваемые аудиофрагменты включают его.',f'На новом голосе задержка реакции составляет {fresh_transition["releaseLagSeconds"]["fast"]:.3f} с. Живой Worklet отличается от причинного повтора в проверяемом окне на {fresh_transition["liveVsReplayRms"]:.8g} RMS. Для повторов используется только известный сдвиг опоры 480 отсчётов; задержка по чистой цели не подбирается.','','## Сохранение речи','','43 теста прошли, включая частичный возврат 0.05/0.1/0.25/1 с обеими полярностями предсказания, независимые перекрывающиеся гармонические голоса, отпускание/восстановление, тихий чистый вход, сброс и мост 128/480. Это ограниченный набор синтетических проверок, не гарантия для любых голосов.','',f'Проверены {sum(counts.values())} офлайн-сцен: 144 прежних и 24 новых с p252/p253/p254 после фиксации. Ухудшений полной ошибки более 0.2 дБ относительно v5: {len(regressions)}. Все {len(controls)} контролей без эха побитово сохранены. Старые пять регрессий v5 остаются устранёнными; прежнее ухудшение 0.209 дБ в одном кодированном примере относительно исходного v3 сохраняется. Нулевое число новых регрессий не означает полного удаления эха на всех путях.','','Двенадцать прежних и четыре новых синхронных браузерных записи повторены на одинаковых входах. Затем сделаны четыре повторные браузерные записи тех же новых голосов с явной записью фазы блоков; они не объявляются ещё одним независимым набором голосов. Сравнение использует полную ошибку относительно чистого голоса, включающую и остаток возврата, и изменение речи. Проекция голоса сама по себе не подтверждает естественность.','','| Новый браузерный профиль | Выигрыш полной ошибки при речи, дБ | Проекция голоса, дБ | Критерий |','|---|---:|---:|---|']
for profile in ['direct','room']:
    talk=[w for w in browser[profile]['results']['senderWindows'] if w['label'].startswith('double-talk')]
    lines.append('| '+profile+' | '+' / '.join(f'{w["totalErrorImprovementDb"]:.2f}' for w in talk)+' | '+' / '.join(f'{w["projectedVoiceGainDb"]:+.4f}' for w in talk)+' | '+str(checks[profile])+' |')
lines += ['',f'Контроль браузера без эха побитово сохранён: {checks["no-echo"]}. Критерий реакции на новом голосе не позже 0.5 с: {checks["disappears"]}. Все заявленные проверки браузера: {all(checks.values())}. Фиксированная задержка моста — 480 отсчётов (10 мс), не сквозная задержка звонка.','','Браузерный тракт действительно содержит локальные RTCPeerConnection и Opus в обе стороны. Опора — декодированный рендер, микрофон — цифровой возврат плюс отдельный публичный голос. Физический микрофон, акустика, native AEC вместе со SmartNet, Bluetooth и внешний звонок не проверены. RTP-треки имеют независимые временные деформации: после обратного кодека сравнивается только энергия в широких проверенных паузах. ConcealedSamples зарегистрированы даже при нулевых packetsLost, причина не установлена. Стабильная нагрузка/отсутствие срывов не доказаны.','','## Точность измерительного стенда','','Первое точное сравнение с живым Worklet выявило незаписанную фазу блоков 128/480. Первые четыре новых захвата сохранены, но их повтор с нулевой фазой не объявляется тождественным живому Worklet. В повторном стенде записаны captureStartFrame и firstProcessFrame; полный префикс прогрева start-origin-480 берётся прямо из этих меток, включая счётчики периодических проверок, без поиска по выходу/чистому голосу. Все 15 фаз проверены тестом. Неудачная первая версия передачи метки сохранена как rejected-v1 и исключена. Параметры DSP не менялись. Первая новая room-сцена не прошла порог подавления: 5.50/11.54 дБ при разговоре. На точно тех же PCM-входах прежний и ускоренный варианты совпадают, поэтому это ограничение прежнего предсказателя, не цена ускорения.','', '## Примеры для прослушивания','', 'listening/iteration6/examples.md содержит три набора: прежняя проблемная запись, новый голос и очень тихая речь. В каждом A — прежний v5, B — ускоренный, target — чистая цель. Один участок и общее усиление для всех трёх, никаких отдельных нормализаций. Краевые затухания 10 мс и одинаковое преобразование в PCM16. Четыре секунды включают первые мгновения после отключения эха. Все исходники и коэффициенты записаны в examples.json. Самостоятельное слуховое качество этими метриками не подтверждено.','','## Воспроизводимость и следующий рубеж','','iteration6-selection.json заморожен до новых голосов; iteration6-summary.json содержит хеши входов, выходов, исходников, задержки и четвертьсекундные ошибки. Исходники v5 и его отчёт сохранены и повторно проверяются отдельно. Прерванные прогоны возобновлялись только после сверки идентичности и хешей полных файлов.','','Следующий рубеж — сочетание с настоящим браузерным AEC/SmartNet и проверка физических устройств. Дальнейшее уменьшение первых 0.1–0.3 с требует отличать исчезновение возврата от случайной компенсации независимым голосом. Не следует переносить данный прототип во все звонки по одним цифровым сценам. Клики в этой итерации не менялись.']
(out/'iteration6-summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False),encoding='utf-8');(out/'iteration6-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
print(json.dumps({k:summary[k] for k in ['status','testsPassed','offlineScenes','noEchoControls','allNoEchoBitExact','regressionsVsPreviousOver0_2Db','replayRegressionsVsPreviousOver0_2Db','browserChecks','hashedArtifacts']},indent=2))
