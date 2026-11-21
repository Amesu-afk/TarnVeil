"""Audit actual production SmartNet integration, its failures and examples."""
import json,hashlib
from datetime import datetime,timezone
from pathlib import Path
import numpy as np
import soundfile as sf
root=Path(__file__).resolve().parents[3];scripts=Path(__file__).resolve().parent;out=root/'output/voice-chain-20261019';play=root/'output/playwright'
load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
selection=load(out/'selection.json');artifacts={}
for name,value in selection['sources'].items():assert sha(scripts/name)==value,('Changed research source',name)
for name,value in selection['productionSources'].items():assert sha(root/'client/src/lib/audio'/name)==value,('Changed production source',name)
assert sha(root/'client/smartnet-assets/smartnet-v54-psa.onnx')==selection['modelSha256']
def record(p):artifacts[str(p.relative_to(root))]=sha(p)
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
def rms(x):return float(np.sqrt(np.mean(x*x)))
def db(x):return float(20*np.log10(max(float(x),1e-12)))
offline=load(out/'offline-results.json');assert offline['metricSha256']==sha(scripts/'score-chain-offline.py') and offline['selectionSha256']==sha(out/'selection.json') and len(offline['rows'])==18
for file,value in offline['files'].items():assert sha(root/file)==value;record(root/file)
assert len(offline['controls'])==6 and all(v['fastBitExact'] and v['modelBranchBitExact']for v in offline['controls'])
fresh=load(out/'fresh/echo/cases.json')
for c in fresh['cases']:
 for key in ['input','reference','target','echo']:record(out/'fresh/echo'/c[key])
record(out/'offline-results.json');record(out/'fresh/echo/cases.json')
browser={};runtime_ok=True;regressions=[];voice_failures=[];p95=[];delays=[]
for name in ['pilot','disappears','direct','room','no-echo']:
 folder=play/('voice-chain-20261019-'+name);data=load(folder/'chain-results.json');meta=load(folder/'chain-metadata.json');served=load(folder/'served-source.json')
 assert data['metricSha256']==selection['sources']['score-chain-browser.py'] and data['metadataSha256']==sha(folder/'chain-metadata.json') and data['provenanceSha256']==meta['provenanceSha256']==sha(folder/'served-source.json')
 assert served['modelSha256']==selection['modelSha256'] and served['quietProtection']==selection['profile'] and served['serverSha256']==selection['sources']['serve-chain-probe.mjs']
 for source in served['sources']:assert sha(Path(source['path']))==source['sourceSha256']
 for fixture in served['fixtures']:assert sha(Path(fixture['path']))==fixture['originalSha256']
 assert meta['model']=='smartnet-v54-psa' and meta['quietProtection']['quietProtection']==selection['profile'] and meta['filterStats']['state']=='active' and meta['filterStats']['declaredDelaySamples']==480
 for branch in ['baseline','chain']:
  stats=meta[branch]['stats'];good=not meta[branch]['failures'] and stats['bypassSamples']==0 and stats['underrunSamples']==0 and stats['runtime']=='wasm';runtime_ok &= good
  p95 += [v['inferenceP95']for v in meta[branch]['history']if 'inferenceP95'in v]
  delay=stats['playbackDelaySamples']+(480 if branch=='chain'else 0);assert data['declaredAlignmentSamples'][branch]==delay;delays.append(delay)
 for file,value in data['files'].items():assert sha(folder/file)==value;record(folder/file)
 for file in ['chain-results.json','chain-metadata.json','served-source.json']:record(folder/file)
 if name!='pilot':
  for w in data['windows']:
   if w['label'].startswith('speech'):
    if w['deltaErrorSnrDb']<-.2:regressions.append({'capture':name,**w})
    if w['chain']['projectedGainDb']<selection['checks']['speechProjectedGainMinDb']:voice_failures.append({'capture':name,**w})
 browser[name]={'results':data,'metadata':meta}
checks={}
for name,key in [('direct','minimumDirectSpeechErrorGainDb'),('room','minimumRoomSpeechErrorGainDb')]:
 talk=[w for w in browser[name]['results']['windows']if w['label'].startswith('speech')]
 checks[name]=all(w['deltaErrorSnrDb']>=selection['checks'][key]and w['chain']['projectedGainDb']>=selection['checks']['speechProjectedGainMinDb']for w in talk)
checks['noEcho']=all(abs(w['deltaErrorSnrDb'])<.2 for w in browser['no-echo']['results']['windows'])
checks['disappears']=all(w['deltaErrorSnrDb']>=-.2 and w['chain']['projectedGainDb']>=selection['checks']['speechProjectedGainMinDb']for w in browser['disappears']['results']['windows']if w['label'].startswith('speech'))
checks['runtime']=runtime_ok
smoke_folder=play/'voice-chain-20261019-no-echo/native-smoke';smoke=load(smoke_folder/'smoke-metadata.json');launch=load(out/'fake-launch-proof.json')
assert launch['fakeDeviceFlag'] and launch['fakeFileFlag'] and launch['fileSha256']==sha(out/'fake-input.wav') and 'Fake' in smoke['label']
assert smoke['settings']['echoCancellation'] is True and smoke['settings']['noiseSuppression'] is False and smoke['settings']['autoGainControl'] is False
assert not smoke['smartnet']['failures'] and smoke['smartnet']['stats']['bypassSamples']==0
full_folder=play/'voice-chain-20261019-native-full/native-smoke';full=load(full_folder/'smoke-metadata.json');full_selection=load(out/'native-full-selection.json');full_launch=load(out/'fake-native-full-launch-proof.json')
for name,value in full_selection['sources'].items():assert sha(scripts/name)==value
assert full_selection['selectionSha256']==sha(out/'selection.json') and full_selection['fakeFileSha256']==full_launch['fileSha256']==sha(out/'fake-input.wav') and full_launch['fakeDeviceFlag'] and full_launch['fakeFileFlag'] and 'Fake'in full['label']
assert full['settings']['echoCancellation'] is True and full['settings']['noiseSuppression'] is False and full['settings']['autoGainControl'] is False
assert full['filterStats']['state']=='active' and not full['smartnet']['failures'] and full['smartnet']['stats']['bypassSamples']==0 and full['smartnet']['stats']['underrunSamples']==0
native_input=read(full_folder/'fake-native-input.wav');native_output=read(full_folder/'fake-smartnet-output.wav');delay=full['declaredTotalDelaySamples'];sl=slice(96000,288000);target=native_input[sl];output=native_output[96000+delay:288000+delay];native_gain=db(abs(np.dot(target,output)/np.dot(target,target)))
for folder in [smoke_folder,full_folder]:
 served=load(folder.parent/'served-source.json');meta=load(folder/'smoke-metadata.json');assert meta['provenanceSha256']==sha(folder.parent/'served-source.json') and served['modelSha256']==selection['modelSha256']
 for source in served['sources']:assert sha(Path(source['path']))==source['sourceSha256']
 record(folder.parent/'served-source.json')
 for p in folder.glob('*'):record(p)
for p in [out/'selection.json',out/'native-full-selection.json',out/'fake-launch-proof.json',out/'fake-native-full-launch-proof.json',out/'fake-input.wav']:record(p)
examples=load(out/'listening/examples.json');assert examples['selectionSha256']==sha(out/'selection.json') and examples['generatorSha256']==sha(scripts/'make-chain-examples.py')
for e in examples['sets']:
 for v in e['outputs'].values():assert sha(root/v['path'])==v['sha256'] and sha(root/v['sourcePath'])==v['sourceSha256'] and v['peak']<.98;record(root/v['path'])
record(out/'listening/examples.json')
node_tests=(out/'research-tests.log').read_text(encoding='utf-8');assert 'tests 45'in node_tests and 'pass 45'in node_tests and 'fail 0'in node_tests;record(out/'research-tests.log')
production_tests=load(out/'production-tests.json');assert production_tests['success'] and production_tests['numFailedTests']==production_tests['numFailedTestSuites']==0 and production_tests['numPassedTests']>0 and len(production_tests['testResults'])==7
record(out/'production-tests.json');record(out/'production-tests.log')
room_folder=play/'voice-chain-20261019-room';s=read(room_folder/'desired-target.wav');f=read(room_folder/'echo-filter.wav');sl=slice(840000,936000);fast_room_gain=db(abs(np.dot(s[sl],f[840480:936480])/np.dot(s[sl],s[sl])))
summary={'generatedAtUtc':datetime.now(timezone.utc).isoformat(),'status':'actual-smartnet-integration-partial-not-production-ready','productionChanged':False,'researchTestsPassed':45,'productionTestsPassed':production_tests['numPassedTests'],'productionTestFiles':len(production_tests['testResults']),'offlineScenes':18,'newVoices':selection['speakers'],'quietScenes':6,'noEchoControls':offline['controls'],'offlineRegressions':offline['regressionsOver0_2Db'],'offlineQuietProjectionRangeDb':offline['quietProjectedGainRangeDb'],'newRtpCaptures':4,'developmentRtpCaptures':1,'runtimeAllProcessedNoBypass':runtime_ok,'browserChecks':checks,'browserRegressions':regressions,'browserVoiceGainFailures':voice_failures,'workerP95MsRange':[min(p95),max(p95)],'declaredDelaySamplesRange':[min(delays),max(delays)],'nativeCaptureSettings':smoke['settings'],'nativeFullSettings':full['settings'],'nativeFullStats':full['smartnet']['stats'],'nativeFullEchoStats':full['filterStats'],'nativeFullGainToCapturedVoiceDb':native_gain,'roomLateFastOnlyProjectionGainDb':fast_room_gain,'hashedArtifacts':len(artifacts),'artifactSha256':artifacts,'remaining':['Native acoustic AEC and physical hardware not tested','Main RTP mixture bypasses native capture AEC','One offline post-disappearance window regresses0.352dB','Quiet room late voice projection drops1.787dB after SmartNet versus0.029dB at FastAEC output','RTP concealment and external SFU/device timing remain separate','Clicks and neural weights unchanged']}
lines=['# Следующий рубеж: штатный SmartNet в полном каскаде','','Собран отдельный браузерный стенд с настоящими createSmartNetNode, Worker, AudioWorklet, WASM и текущими весами smartnet-v54-psa. Сравниваются штатный SmartNet и тот же SmartNet после FastAEC. Настройки по умолчанию, веса и код приложения не менялись. Готовности к выпуску этот этап не подтвердил.','','## Что действительно проверено','','Пять последовательных локальных RTP-прогонов: один пилотный и четыре с новыми для этой итерации голосами p255/p256/p257. Их источники/критерии зафиксированы до подготовки. Веса могли видеть эти голоса при историческом обучении — обратное не доказано. На одном и том же цифровом микрофоне одновременно работают обе ветки. Опора нового фильтра — реально декодированный входящий Opus. Результат обеих веток действительно проходит обратный Opus.','',f'Штатная модель и quietProtection={selection["profile"]} использованы без переключения checkpoint. Во всех пяти запусках Worker/Worklet работали без underrunSamples и bypassSamples, без runtime-failure. P95 обработки блока в собранных окнах: {min(p95):.2f}–{max(p95):.2f} мс при шаге модели 10 мс. Это результат этого компьютера, не гарантия нагрузки на других устройствах.','','Задержки компенсированы только по playbackDelaySamples, сообщённому настоящим SmartNetPlayout. В этих запусках SmartNet даёт 1872 отсчёта (39 мс), а ветка с новым мостом — 2352 отсчёта (49 мс). Дополнение составляет 10 мс. Это задержка данного локального тракта до кодека, не сквозная задержка звонка. Подгонки задержки по чистой речи нет.','','| Новый профиль | Выигрыш полной ошибки речи к штатному SmartNet, дБ | Проекция голоса, дБ | Критерий |','|---|---:|---:|---|']
for name in ['disappears','direct','room','no-echo']:
 talk=[w for w in browser[name]['results']['windows']if w['label'].startswith('speech')];passed=checks.get(name,checks['noEcho']if name=='no-echo'else None)
 lines.append('| '+name+' | '+' / '.join(f'{w["deltaErrorSnrDb"]:+.2f}'for w in talk)+' | '+' / '.join(f'{w["chain"]["projectedGainDb"]:+.3f}'for w in talk)+' | '+str(passed)+' |')
lines+=['','Полная ошибка включает остаточный возврат и изменение желаемого голоса. Проекция не является уникальным выделением компонента, поэтому выводы не делаются только по уровню. После обратного RTP сравнивается лишь энергия широких окон с проверенной тишиной контрольной дорожки; декодеры нельзя вычитать как синхронные чистые компоненты. ConcealedSamples сохранены в метаданных и не приравниваются к пропускам SmartNet.','','## Выявленная граница','','В позднем тихом участке room проекция голоса падает примерно на 1.79 дБ уже после SmartNet; на выходе FastAEC в том же участке она меняется лишь на '+f'{fast_room_gain:.3f}'+' дБ. Возврата меньше, но этот критерий сохранения голоса не пройден. В отдельном чистом тихом контроле штатный SmartNet такой потери не показывает: проблема возникает при оставшемся отражённом сигнале и его обработке моделью. Это локализация взаимодействия, не доказательство уникального разделения эха и речи.','','Детерминированная проверка включает 18 новых сцен: 12 обычных и 6 с масштабом голоса 0.03. Все шесть контролей без эха дают побитово одинаковые ветки модели. Диапазон проекции тихого голоса в этих офлайн-сценах: '+f'{offline["quietProjectedGainRangeDb"][0]:+.3f}…{offline["quietProjectedGainRangeDb"][1]:+.3f}'+' дБ. Это ослабленная записанная речь, не физический шёпот.','',f'В {len(offline["regressionsOver0_2Db"])} из 54 речевых окон офлайн-сцен полная ошибка ухудшилась более чем на заранее заданные 0.2 дБ. p255-from-p256-echo-disappears, 10.5–13.5 с: −0.352 дБ относительно штатного SmartNet. Пример сохранён; критерий не ослаблялся. Сильный выигрыш в остальных сценах не отменяет этот случай.','','## Захват с браузерным AEC','','Дополнительно выполнены две проверки настоящего getUserMedia только с публичным WAV через явно подменённый Chromium audio device. Подмена подтверждена по аргументам дочернего процесса, label=Fake Default Audio Input и хешу файла. Физический микрофон не запрашивался.','','Первая проверка: capture(AEC requested) → штатный SmartNet. Вторая: capture(AEC requested) → FastAEC → штатный SmartNet с независимой цифровой опорой и без эха в fake-входе. В обеих getSettings подтверждает echoCancellation=true, noiseSuppression=false, autoGainControl=false, sampleRate=48000. SmartNet остаётся активен без аварийного обхода. Полная ветка имеет проекцию к захваченному голосу '+f'{native_gain:+.3f}'+' дБ; состояние/обновления FastAEC сохранены в summary.','','Это проверка совместимости полного API-графа и безопасности без эха. Во время этих захватов нет акустического пути и согласованного немьютированного render для native AEC. Основная RTP-смесь тоже не проходит через capture AEC. Поэтому удаление эха аппаратным/браузерным AEC, его взаимодействие с реальной акустикой, Bluetooth и внешним звонком НЕ подтверждены. Chrome использует сигнал воспроизведения как опору: https://developer.chrome.com/blog/more-native-echo-cancellation/ . Подменный файл служит тестовым входом: https://chromium.googlesource.com/chromium/src/+/4cdbc38ac425f5f66467c1290f11aa0e7e98c6a3%5E%21/ .','','## Примеры и воспроизводимость','','listening/examples.md содержит все четыре профиля, включая неуспешный room. A — штатный SmartNet; B — FastAEC перед ним; target — чистый голос. Это реальные захваченные браузерные выходы до обратного кодека, а не перерисованные офлайн-фильтром версии. В каждой тройке общий участок, усиление, затухания краёв 10 мс и PCM16. Файлы и компенсация заявленных часов хешированы в examples.json. Слуховое качество ожидает оценки пользователя.','','45 исследовательских Node-тестов прошли. Также прошли 142 целевых теста в семи файлах настоящего SmartNet Worker/Worklet/Playout, quiet guard, модели и mediaConstraints; подробные результаты — production-tests.json. Хеши source/weights/corpus/output записаны в selection.json и summary.json; предыдущие исследовательские профили не изменены.','','Следующая техническая задача — защитить тихую речь от дополнительного подавления модели при остаточных отражениях, а затем проверить настоящий capture AEC с устройствами. Клики, профиль шумодава по умолчанию и нейросетевые веса в этом этапе не менялись.']
(out/'summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False),encoding='utf-8');(out/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
print(json.dumps({k:summary[k]for k in ['status','researchTestsPassed','offlineScenes','runtimeAllProcessedNoBypass','browserChecks','workerP95MsRange','nativeFullGainToCapturedVoiceDb','hashedArtifacts']},indent=2))
