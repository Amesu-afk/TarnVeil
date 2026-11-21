"""Preserve unsuccessful overlap hypotheses and the verified runtime change."""
import ast,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf

base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-overlap-next-stage-20261022';root.mkdir()
load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
normal_root=base/'voice-click-invariant-browser-20261022';normal=load(normal_root/'results.json');replay=load(normal_root/'independent-replay/results.json')
assert normal['allModelHealthy'] and normal['allGateDeadlinesMet'] and len(replay['rows'])==8
assert all(r['modelMaxDifference']==r['vadProbabilityMaxDifference']==0 for r in replay['rows'])
fault_root=base/'voice-click-invariant-delay-20261022';fault=load(fault_root/'results.json');fault_replay=load(fault_root/'independent-replay/results.json')
assert fault['allModelHealthy'] and not fault['allGateDeadlinesMet'] and len(fault_replay['rows'])==2
phase=load(base/'voice-overlap-phase-20261022/results.json');network=load(base/'voice-overlap-localnet-20261022/evaluation/results.json');quiet=load(base/'voice-quiet-context-20261022/results.json')
assert not phase['allPassed'] and not network['allPassed'] and not quiet['allPassed']
invariant=load(base/'voice-click-causal-pair-20261022/invariant-check.json')
protocol=load(base/'voice-mic-overlap-check-20261022/capture-protocol.json')
guards=load(base/'voice-mic-overlap-check-20261022/prepared-guards.json')
assert protocol['status']=='PREPARED_AWAITING_NEW_EXPLICIT_CAPTURE_CONSENT'
assert all(x['noAccessOnLoad']and x['noMicRequestOnRejectedRoute']for x in guards['rows'])
normal_global=[]
for row in normal['rows']:
 m=load(normal_root/'captures'/row['id']/'metadata.json');stats=m['stats'];g=stats['fusedGate']
 normal_global.append(dict(id=row['id'],delayMs=row['delayMs'],allRenderedUnknownSamples=g['unknownSamples'],
                           allRenderedLateExactZeroSamples=g['invariantZeroSamples'],
                           allRenderedProtectedUnitySamples=g['protectedUnitySamples'],
                           underrunSamples=stats['underrunSamples'],bypassSamples=stats['bypassSamples']))
assert all(r['allRenderedUnknownSamples']==r['underrunSamples']==r['bypassSamples']==0 for r in normal_global)
fault_rows=[]
for row in fault['rows']:
 m=load(fault_root/'captures'/row['id']/'metadata.json');g=m['stats']['fusedGate']
 fault_rows.append(dict(id=row['id'],fixtureUnknownNonzeroSamples=row['fixtureUnknownSamples'],
                        fixtureLateExactZeroSamples=row['fixtureInvariantZeroSamples'],
                        allRenderedProtectedUnitySamples=g['protectedUnitySamples']))
for r in load(normal_root/'runtime-manifest.json')['records']:
 if 'originalSha256'in r and '/client/src/'in Path(r['source']).as_posix():assert sha(Path(r['source']))==r['originalSha256']
assert sha(Path('client/smartnet-assets/smartnet-v54-psa.onnx'))=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'

# Diagnostic listening only: reproduce the STILL OPEN short-speech issue.
# The rejected experiments are deliberately absent from these audio examples.
examples=[];out=root/'listening';out.mkdir();source=base/'voice-click-fused-reserve-20261022'
for ident,lo,hi in [('clean-p275-a18',4.05,4.75),('clean-p274-a18',5.8,6.5)]:
 paths=[source/'click/quiet-repair1600'/(ident+'.wav'),source/'fused-output'/(ident+'.wav'),source/'click'/(ident+'.wav')]
 chunks=[]
 for p in paths:
  x,sr=sf.read(p,dtype='float64');assert sr==48000;chunks.append(x[round(lo*48000):round(hi*48000)])
 gain=64 if max(np.max(abs(x))for x in chunks)*64<.9 else 32
 assert max(np.max(abs(x))for x in chunks)*gain<1
 parts=[]
 for x in chunks:
  if parts:parts.append(np.zeros(28800))
  y=x.copy()*gain;y[:240]*=np.linspace(0,1,240);y[-240:]*=np.linspace(1,0,240);parts.append(y)
 p=out/(ident+'-short--ABC.wav');sf.write(p,np.concatenate(parts),48000,subtype='PCM_24')
 examples.append(dict(path=str(p),sha256=sha(p),sourceInterval=[lo,hi],commonGain=gain,
                      commonGainDb=float(20*np.log10(gain)),sourceHashes=[sha(p)for p in paths],
                      stages=['A repair1600 only','B accepted extra pause protection','C raw clean reference'],
                      purpose='Diagnostic of the still open quiet100ms issue; not a new improvement example.'))
(out/'manifest.json').write_text(json.dumps(dict(examples=examples,scope='Same-clock offline outputs at fixed304 alignment. Common gain per example, no separate normalization;5ms endpoint fades. Previously exposed public voices. No rejected model or revised weak-tail output is presented as accepted.'),indent=2))
summary=dict(status='PARTIAL_RUNTIME_CHANGE_VERIFIED_OVERLAP_AND_QUIET_FIXES_REJECTED_CAPTURE_PENDING',
             normalBrowser=normal_global,artificial20msVadDeliveryDelay=fault_rows,
             invariantOracle=invariant,phaseRepair=phase['summary'],localNetwork=network['summary'],
             weakQuietProtection=quiet['summary'],preparedCapture=protocol,examples=examples,
             evidenceHashes={str(p):sha(p)for p in [normal_root/'results.json',normal_root/'independent-replay/results.json',fault_root/'results.json',fault_root/'independent-replay/results.json',base/'voice-overlap-phase-20261022/results.json',base/'voice-overlap-localnet-20261022/evaluation/results.json',base/'voice-quiet-context-20261022/results.json']},
             applicationSourceAndShippedModelUnchanged=True)
(root/'stage-summary.json').write_text(json.dumps(summary,indent=2))
report=f'''# Клики поверх речи, короткая тихая речь и нулевые участки

Работа частично завершена: в изолированный runtime добавлены безопасные решения для уже защищённой речи и точного цифрового нуля. Три новых изменения качества не прошли заданные проверки и не приняты. Микрофонный стенд подготовлен; нового микрофонного захвата пока не было.

## Доставка решений и нулевые участки

Если уже известен коэффициент1, будущие решения могут только добавить защиту речи, поэтому звук можно выдать сразу. Для точного цифрового0 любой будущий коэффициент даёт тот же0. Никакого порога «считать тихое нулём» нет: даже ненулевой1e−30 проходит обычную защиту. Опоздавшие данные на нулях отдельно помечаются кодом3; их нельзя считать вовремя доставленной классификацией. Неизвестные ненулевые участки по-прежнему выдаются без дополнительного приглушения и учитываются как пропуски решения.

Проверка против прежней независимой Python-огибающей: {invariant['checkedSamples']} отсчётов в комбинациях будущей речи; отдельно проверены ненулевой малый сигнал, отказ и reset. В обычном свежем браузерном прогоне всех8 ранее использованных сцен:0 пропусков модели,0 неизвестных решений и0 поздних нулевых решений на всём записанном времени, включая служебные прогрев/хвост. Задержка49мс. Все8 модельных PCM и VAD вероятности воспроизведены независимо точно. Этот прогон не доказывает отсутствие планировочных задержек под любой нагрузкой; в нём быстрые ветки инвариантности фактически не потребовались.

Поэтому выполнен отдельный тест с намеренной задержкой доставки VAD на20мс. Модель продолжала работать без пропусков; её PCM и вероятности VAD снова воспроизведены точно. Внутри10-секундного цифрового нуля {fault_rows[0]['fixtureLateExactZeroSamples']} отсчётов помечены как поздние данные, но нулевой звук выдан точно. На публичной речи ранее известная защита выдала звук без ожидания на {fault_rows[1]['allRenderedProtectedUnitySamples']} отсчётах за всё время прогона; {fault_rows[1]['fixtureUnknownNonzeroSamples']} действительно неизвестных ненулевых отсчётов внутри записи остались явно отмечены. При искусственном опоздании это отрицательная проверка сроков, а не успешный прогон без пропусков. Параллельно работал независимый CPU replay, поэтому по этому тесту нельзя оценивать частоту естественных задержек или сравнивать скорость двух вариантов.

## Клики поверх речи: два отклонённых варианта

1. Поиск короткого широкополосного импульса в сыром спектре и восстановление комплексного спектра по соседям. Проверено68 известных публичных сцен, включая чистые контроли. Медианный выигрыш пика полной ошибки на152 речевых событиях: {phase['summary']['speechClickPeakGainMedianDb']:.3f}дБ. У28 событий выигрыш больше1дБ, но чистая речь ухудшилась до {phase['summary']['cleanWorstWholeErrorGainDb']:.3f}дБ по ошибке целого речевого окна, отдельные100мс хуже. **Отклонено**: импульсный критерий затрагивает согласные.
2. Отдельная локальная спектральная сеть8465 параметров, один фиксированный600-шаговый запуск. Обучение только на60 публичных речевых файлах и72 публичных шумах из ранее исключённого из проверок списка, без личной записи. Фиксированный финальный снимок проверен на тех же68 известных сценах. Медианный выигрыш речевого события {network['summary']['speechClickPeakGainMedianDb']:.3f}дБ, худшая ошибка целого чистого речевого окна {network['summary']['cleanWorstWholeErrorGainDb']:.3f}дБ хуже. **Отклонено**: слабый выигрыш и повреждение речи. Это новый исследовательский фильтр, его не подключали к браузерному стенду или микрофону. Маска, checkpoint, ONNX, протокол обучения и отрицательные результаты сохранены.

Полная ошибка содержит и остаток клика, и повреждение речи; эти цифры не являются измерением изолированного источника клика. На известных смесях нельзя заявлять подтверждённое обобщение на новые устройства/голоса. Последующие изменения потребуют новой независимой проверки после прохождения разработки.

## Самые тихие короткие фрагменты

Один фиксированный контекстный veto: две слабые оценки основной модели разрешают защиту только в течение1с после сильного подтверждения речи. По30 известным публичным сценам худшая ошибка тихих чистых100мс улучшилась с прежних−4,72дБ до {quiet['summary']['cleanQuietWorst100msErrorGainVsModelDb']:.3f}дБ относительно модели без дополнительного приглушения. Но в одной паузе вернулся пик на {quiet['summary']['pauseWorstPeakRegressionVsOldDb']:.3f}дБ. **Отклонено как общий кандидат**: нельзя считать сохранение хвоста ценой возврата клика завершением задачи.

В listening/ сохранены два коротких диагностических A/B/C старого принятого варианта вокруг спорных100мс, с одинаковым усилением A/B/C внутри каждого файла. A — только repair1600, B — принятое дополнительное подавление пауз, C — исходный чистый сигнал. Это демонстрация оставшейся проблемы, не новый удачный вариант. Ни один отклонённый эксперимент не выдан за улучшение.

## Реальный микрофонный тракт

Подготовлен ручной16-секундный тест Razer:2с тишины,4с тихой речи,4с кликов,4с той же речи с кликами,2с тишины. Фраза: «Тихо. Пять. Шесть. Начало и конец слов слышны». Сохраняются одновременно raw/model/gated/gain/unknown на одних часах. Точная гарнитура Razer, mono, AECtrue, NS/AGCfalse. Выход на наушники заглушен, дальний контрольный голос не воспроизводится. Новый захват требует отдельного согласия; кнопка запускается пользователем. Локальные файлы: D:\\RuDiscord_test\\output\\voice-mic-overlap-check-20261022, без обучения. Проверены на mock-среде отсутствие автоматического запроса микрофона при загрузке и отказ до захвата при неправильном устройстве/ошибке подготовки. Положительный реальный маршрут и настройки ещё не проверены.

Веса поставляемого SmartNet, исходники приложения и публичный сайт этим этапом не менялись. Реальное подавление кликов поверх речи, краткие самые тихие слова и физический capture остаются открытыми задачами; сделанный шаг по безопасной выдаче звука не заменяет их решения.
'''
(root/'report.md').write_text(report,encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'),status=summary['status'],examples=examples),indent=2))
