"""Read-only causal inventory and audit report; no production audio changes."""
import hashlib,json,re
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];root=repo/'output/voice-pipeline-audit-20261021';scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8-sig'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();rms=lambda x:float(np.sqrt(np.mean(x*x)));db=lambda x:float(20*np.log10(max(abs(float(x)),1e-20)))
def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x
inventory=load(root/'inventory.json');assert all(sha(repo/p)==h for p,h in inventory['sourceHashes'].items())
assert not (root/'git-trackedStatus.txt').read_text(encoding='utf-8').strip()
public=load(root/'public-browser-results.json');removed=load(root/'removed-stages/scores.json');fallback=load(root/'fallback-mechanism.json');headers=load(root/'public-cache-headers.json')
assert public['publicModelSha256']==inventory['modelSha256']=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
assert fallback['sourceSha256']==inventory['sourceHashes']['client/src/lib/audio/smartnetPlayout.ts']
assert fallback['timely']['underrunSamples']==0 and fallback['timely']['peak']==0 and fallback['stalled']['peak']==fallback['inputClickPeak']

cold_folder=repo/'output/playwright/public-voice-audit-cold-20261021/p231-mouse1-a18--off';cold=load(cold_folder/'metadata.json');cold_run=load(root/'replay-cold/run.json');cold_row=cold_run['rows'][0]
assert sha(cold_folder/'raw.wav')==cold_row['rawSha256'] and sha(root/'replay-cold'/cold_row['file'])==cold_row['sha256']
offset=cold['sourceStartFrame']-cold['captureStartFrame'];delay=cold['stats']['playbackDelaySamples'];n=480000
actual=read(cold_folder/'model.wav')[offset+delay:offset+delay+n];expected=read(root/'replay-cold'/cold_row['file'])[offset:offset+n]
cold_result={'id':cold['id'],'rawSha256':sha(cold_folder/'raw.wav'),'metadataSha256':sha(cold_folder/'metadata.json'),'modelDifferenceRms':rms(actual-expected),'modelDifferenceMax':float(np.max(abs(actual-expected))),'exact':bool(np.array_equal(actual,expected)),'stats':cold['stats'],'failures':cold['failures'],'boundary':'Fresh page/Worker AND transport-style RESET together. Exact cold parity does not isolate which factor explains the earlier reused/non-RESET discrepancies.'}
assert cold_result['exact']

# Same source, same480 phase, model/profile unchanged: level is the intended variable.
corpus=repo/'output/voice-robustness-20261018/click-holdout/click';scenes={c['id']:c for c in load(corpus/'cases.json')['cases']};level=[]
for attenuation in [0,18]:
 ident='p231-mouse1-a'+str(attenuation);scene=scenes[ident];x=read(corpus/scene['input']);y=read(root/'removed-stages'/(ident+'--current.wav'));sl=slice(48000,144000)
 level.append({'id':ident,'inputSha256':sha(corpus/scene['input']),'attenuationDb':attenuation,'rawPeakDbfs':db(np.max(abs(x[sl]))),'modelPeakDbfs':db(np.max(abs(y[sl]))),'peakReductionDb':db(np.max(abs(x[sl])))-db(np.max(abs(y[sl]))),'rmsReductionDb':db(rms(x[sl]))-db(rms(y[sl]))})
normal=read(corpus/scenes['p231-mouse1-a0']['input']);quiet=read(corpus/scenes['p231-mouse1-a18']['input']);level_scale_error=float(np.max(abs(quiet-normal*10**(-18/20))));assert level_scale_error<1e-7

# Verify the user's last files, without turning their numeric difference into acceptance.
demo=repo/'output/voice-click-20261021/listening';demo_manifest=load(demo/'examples.json');feedback=load(demo/'user-feedback.json')
for group in demo_manifest['examples']:
 for name,h in group['files'].items():assert sha(demo/name)==h
a=read(demo/'pause-A-current.wav');b=read(demo/'pause-B-trial.wav')
demo_check={'feedback':feedback,'sha256A':sha(demo/'pause-A-current.wav'),'sha256B':sha(demo/'pause-B-trial.wav'),'identicalDecodedSamples':bool(np.array_equal(a,b)),'rmsDifferenceDb':db(rms(a))-db(rms(b)),'peakDifferenceDb':db(np.max(abs(a)))-db(np.max(abs(b))),'acceptance':'No audible click improvement accepted; file difference is not proof of perceptual benefit.'}
feedback_new={'date':'2026-10-21','request':'Даже на примере нет разницы; разобраться во всем шумодаве и проверить, что добавили или убрали','environment':'User confirms public TarnVeil site in a browser','status':'Audit only; production application/model unchanged'}
(root/'user-request.json').write_text(json.dumps(feedback_new,ensure_ascii=False,indent=2),encoding='utf-8')

ablation_folder=corpus/'smartnet-v54-psa-guard-off';ablation_run=load(ablation_folder/'run.json');ablation=load(corpus/'smartnet-v54-psa-guard-off-analysis.json')
assert ablation['runSha256']==sha(ablation_folder/'run.json') and ablation['protectedReproductionExact']
for r in ablation_run['rows']:assert sha(ablation_folder/(r['id']+'.wav'))==r['sha256']
assert ablation_run['guardSha256']==inventory['sourceHashes']['client/src/lib/audio/smartnetQuietProtection.ts']

timeline=[{'date':'2026-08-30','commit':'a9399be','change':'Removed mask borrowing/lookahead from ordinary SmartNet; same current neural output synthesized directly.','removedDelaySamples':240},
 {'date':'2026-08-30','commit':'2e2b833','change':'effectiveClickSuppression(smartnet) changed true to false; ClickSuppressorV2 no longer created for SmartNet.','removedDelaySamples':384},
 {'date':'2026-10-12','commit':'232f70d','change':'protect12-bounded-v1 made ordinary SmartNet default. Worker lifecycle, raw-fill playout/fallback, native runtime and pre-gain observation also changed in this release. Weights unchanged.'},
 {'date':'2026-10-12 to current HEAD','change':'Current audio-source directory unchanged since232f70d. Later transport changes concern track attachments/screen audio/activity state; full diff saved.'},
 {'date':'current research turns','change':'Click, reference-AEC and residual-speech trials remain under scripts/output; not connected to the public call graph.'}]
diagnostic_gaps=[{'file':'client/src/lib/audio/micAbRecorder.ts','issue':'Both branches explicitly create old full/quiet-only ClickV2 then call createSmartNetNode(context) without current quiet-protection options. UI labels still refer to current full/production v33. This diagnostic is not ordinary current SmartNet. Desktop-only UI; not the last Codex click example.'},
 {'file':'client/scripts/smartnet-offline.mjs','issue':'Historical default applies no SmartNetQuietProtection while its header claims the same worker path. This was historically appropriate before the guard promotion, but cannot describe ordinary SmartNet after12October. Current voice-robustness run-click runner does apply the guard.'},
 {'file':'public audit capture harness','issue':'First v1/v2 taps started before the receiver was ready and lost an initial prefix. They are excluded from quality/parity conclusions. v3 has an explicit capture-ready barrier and Worklet source clock.'},
 {'file':'public audit replay','issue':'Reused/non-RESET v3 recordings do not all reproduce exactly offline: maximum differences retained. They must not be called bit-exact proof or used as a causal on/off guard comparison because complete phases differ. Cold Worker with caller RESET reproduces exactly. Cause of reused-run discrepancy not isolated.'}]
files={}
evidence=[root/'inventory.json',root/'public-browser-results.json',root/'public-cache-headers.json',root/'fallback-mechanism.json',root/'removed-stages/run.json',root/'removed-stages/scores.json',root/'replay-v3/run.json',root/'replay-cold/run.json',demo/'examples.json',demo/'user-feedback.json',corpus/'smartnet-v54-psa-guard-off-analysis.json']
for p in evidence:files[str(p.relative_to(repo))]=sha(p)
summary={'date':'2026-10-21','status':'Audit completed with explicit runtime/device and parity gaps; no denoiser fix claimed','head':(root/'git-head.txt').read_text(encoding='utf-8').strip(),'productionUnchanged':True,'publicModelSha256':public['publicModelSha256'],'timeline':timeline,'sourceInventory':inventory,'publicBrowser':public,'coldParity':cold_result,'levelSensitivityControlled':{'rows':level,'rawScalingMaxError':level_scale_error,'boundary':'Single recorded mouse path, same model480phase, ordinary vs -18dB entire input. Current branch reproduces frozen baseline exactly; not a universal or device benchmark.'},'removedStageCounterfactuals':removed,'matchedQuietGuardAblation':{'cases':30,'summary':ablation['summary'],'protectedReproductionExact':True},'rawFallbackReproduction':fallback,'lastClickExample':demo_check,'diagnosticGaps':diagnostic_gaps,'evidenceFiles':files,'reportSourceSha256':sha(Path(__file__)),'boundaries':['No new physical microphone capture, installed-device or friend runtime telemetry.','No model training, coefficient tuning, production setting/code change, install or deployment.','Synthetic saved public stimuli bypass native AEC; browser capture effectiveness and real external call remain unverified.','Post-leveler/comfort modules executed from current source alongside exact public neural assets; this does not certify every deployed transport branch.','Restored-stage metrics include speech distortion and are not listening acceptance.']}
(root/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
snapshot=root/'audit-source';snapshot.mkdir(exist_ok=True)
for name in ['report-pipeline-audit.py','score-public-pipeline-audit.py','replay-public-pipeline.mjs','audit-removed-stages.mjs','score-removed-stages.py','audit-audio-inventory.mjs','audit-raw-fallback.mjs','serve-public-pipeline-audit.mjs','public-pipeline-audit.mjs','public-audit-source-worklet.mjs']:
 p=scripts/name;(snapshot/(sha(p)+'-'+name)).write_bytes(p.read_bytes())

level_rows='\n'.join(f"| {r['attenuationDb']} | {r['rawPeakDbfs']:.2f} | {r['modelPeakDbfs']:.2f} | {r['peakReductionDb']:.2f} |"for r in level)
restored_rows='\n'.join(f"| {name} | {r['pause']['median']:+.3f} | {r['speech']['median']:+.3f} | {len(r['cleanRegressedCases'])}/4 |"for name,r in removed['summary'].items())
browser_rows='\n'.join(f"| {r['id']} | {r['stats']['underrunSamples']} | {r['stats']['bypassSamples']} | {r['modelDifferenceMax']:.4g} |"for r in public['rows'])
report=f"""# Аудит всего тракта «Умного», 21 октября 2026

**Последнее сравнение кликов не прошло прослушивание.** Пользователь не слышит разницы. Предыдущие7.5dB описывали выбранный участок, а не доказанное улучшение слухового восприятия. Рабочий шумодав на сайте нашими последними экспериментами не изменялся.

Проверены история Git, текущий граф, опубликованные JS/Worker/Worklet и SHA модели, захватные политики, усиление и добавление фона, временный исходный проход, две удалённые стадии и соответствие диагностик обычному звонку. Физический микрофон не записывался.

## Что добавили или убрали

| Когда | Изменение | Что это означает сейчас |
|---|---|---|
|30августа, a9399be|Убрано заимствование маски у следующего подкадра|Минус5мс ожидания; класс остался для экспериментов|
|30августа, 2e2b833|Отдельный ClickV2 в «Умном» принудительно выключен|Сейчас клики обрабатывает сама модель; даже запрошенный флаг не создаёт ClickV2|
|12октября, 232f70d|Защита тихой речи protect12-bounded-v1 включена по умолчанию|Она может возвращать часть подавленной спектральной составляющей ради тихой речи|
|Ранее уже существовали;12октября уточнены наблюдения и условия|Выравнивание громкости после модели и комфортный шум|Это отдельные стадии, они не входят в одни лишь результаты ONNX|
|После12октября до текущего HEAD|Файлы audio DSP не менялись|Последние правки транспорта затрагивают другие функции; полный diff сохранён|
|Последние исследовательские этапы|AEC/эхозащита/новые фильтры кликов остались на стенде|На публичный сайт не подключены; они не образовали новый каскад обычного звонка|

Сайт отдаёт v54 с SHA `{public['publicModelSha256']}` — он совпал с локальным и замороженным. Модель имеет длительное неизменяемое кеширование; HTML — `no-cache`, Worker — под хешированным именем. Service worker не содержит кеширующего fetch-обработчика. Это проверка свежей выдачи сайта, не содержимого старой вкладки друга.

## Фактическая цепочка

```mermaid
flowchart LR
 A[Захват браузера: AEC по настройке] --> B[SmartNet v54]
 B --> C[Защита тихой речи]
 C --> D[Автовыравнивание при включённом AGC]
 D --> E[Ручное усиление]
 E --> F[Лимитер при усилении больше100%]
 F --> G[Отправляемая дорожка и Opus]
 H[Генерируемый комфортный шум] --> G
```

При активном SmartNet браузерные NS и AGC выключаются; AEC остаётся отдельной настройкой. AGC пользователя реализован post-leveler. При отказе модели включается браузерное подавление. Отдельные ClickV2 и ownVoiceGate для SmartNet не создаются. После модели нет рабочего reference-AEC из наших экспериментов: обычный SmartNet получает микрофонный сигнал и не получает фактический звук собеседника как reference. Эхо пока зависит от браузерного AEC, а подавление другой речи нельзя считать подтверждённым свойством этого одноканального шумодава.

## Основные подтверждённые причины и ограничения

**1. Нейросеть сильно зависит от уровня входа.** На одной и той же мыши, с одинаковой фазой480отсчётов, модель/профиль не менялись; второй вход ослаблен на18dB. Пики в объявленной паузе1–3с:

| Ослабление входа, dB | Пик до, dBFS | Пик после модели, dBFS | Подавление пика, dB |
|---:|---:|---:|---:|
{level_rows}

Это прямой пример пропуска тихих кликов самой моделью. Он существует без новых исследовательских фильтров и без сетевой передачи. Результат одного источника не доказывает универсальность. Поднимать весь вход автоматически — отдельный уже спорный подход; эти данные сами по себе не разрешают такое исправление без сохранения речи.

**2. После очистки приложение добавляет свой фон.** В новых цифровых запусках модель на исходной тишине выдала точный ноль, а полный тракт — около−74dBFS RMS. На выбранной тихой паузе модель дала примерно−86dBFS RMS, а полный тракт примерно−75dBFS. Этот фон генерируется отдельно от микрофона. Он объясняет часть шороха и разницу между «выходом модели» и слышимой дорожкой, но не создаёт копию голоса или механические клики. На обычной речи post-leveler поднимал сигнал примерно на2.4dB RMS; на тихой ветви gain оставался1. Следовательно, автогромкость не была причиной утечки тихих кликов в этой проверке.

**3. При опоздании результата есть исходный проход.** Неизменённый SmartNetPlayout восстановлен в контролируемом сценарии. Идеальный модельный выход полностью убирает импульс. При задержке доставки модельных блоков пик проходит в исходной амплитуде {fallback['inputClickPeak']:.5f}; недостающих отсчётов1184. Это доказанный механизм возможной утечки, но не доказательство сбоя у друга. Свежие браузерные прогоны на этом ПК имели0 underrun/bypass/failures.

**4. Возврат удалённых стадий не дал безопасного исправления.**8 архивных сцен:4 чистых контроля и4 смеси. Текущая ветвь каждого файла воспроизвела замороженный baseline точно. Восстановление ClickV2 использует только акустический детектор, без событий OS/DOM. Оно также меняет фазу входа модели из-за8мс буфера; измерение оценивает всю такую замену. Восстановление маски оставляет нынешнюю защиту речи и добавляет5мс.

| Возвращаемая стадия | Медиана изменения пика ошибки в паузах, dB | Под речью, dB | Чистые контроли с ухудшением100мс окон |
|---|---:|---:|---:|
{restored_rows}

Это полная ошибка относительно цели, включая повреждение речи, а не уникально отделённая мышь. Значения не являются оценкой слышимости. Оснований просто включить старые стадии обратно не найдено.

**5. Защита тихой речи не подтверждена как основная причина кликов.** Сохранённая проверка30 сцен снимает только guard при общем инференсе и точном воспроизведении защищённой ветви. Медиана изменения кликовых пиков —0dB на обоих уровнях. В отдельных окнах есть отличия; глобального выигрыша от отключения нет. Публичные guard-on/off записи ниже имеют разные полные фазы и поэтому не подменяют этот причинный тест.

## Проверка опубликованного исполнения

Использованы точные неизменённые публичные JS, Worker, Worklet, ONNX и ORT, отданные через локальный прокси. Постмодельные leveler/comfort взяты из текущих локальных production-исходников. Все исходники и сетевые хеши сохранены. Микрофон, аккаунт, native AEC, звонок и сеть SFU не использовались.

| Запись | Underrun samples | Bypass samples | Max разница с независимым replay |
|---|---:|---:|---:|
{browser_rows}
| Холодный Worker, RESET как в транспорте | {cold['stats']['underrunSamples']} | {cold['stats']['bypassSamples']} | {cold_result['modelDifferenceMax']:.4g} |

В v1/v2 рекордер начинал отправлять PCM раньше готовности приёмника: эти записи исключены из качественных/паритетных выводов. В v3 добавлен барьер готовности и Worklet-часы источника, проверен весь вход PCM. Полный нулевой прогрев сохраняется.

Независимый replay повторных запусков без транспортного RESET совпал не во всех случаях; максимальные разницы в таблице оставлены явно. После холодного старта вместе с обязательным RESET получено точное совпадение. Эти два фактора изменены вместе, поэтому причиной расхождения пока нельзя объявлять именно reuse Worker. Это остаётся границей диагностики, а не установленным дефектом звонка. Обычный transport перед подключением источника посылает RESET. Время1872отсчёта≈39мс относится только к playout SmartNet до кодека/сети, не к полному звонку.

## Где диагностические инструменты не равны звонку

- Встроенный desktop A/B сравнивает старые `ClickV2 full/quiet-only`, обе ветви вызывают фабрику без текущего quiet-профиля. Подписи «текущий full» и `production v33` устарели. Он не является baseline обычного SmartNet. На браузерный звонок друга этот desktop A/B не влияет.
- Старый `smartnet-offline.mjs` по умолчанию тоже не применяет нынешний guard, хотя заголовок заявляет тот же путь, что Worker. Исторические результаты до включения guard этим не опровергаются. После12октября такой default нельзя считать полным актуальным трактом.
- Последние наши файлы кликов получены правильным `run-click` с guard, но только на выходе модели, без генерируемого фона, полного AGC/устройства/кодека. Ошибку старого A/B нельзя приписывать именно им. Экспортированные A/B различаются по PCM и хешам; пользовательский отзыв всё равно означает отсутствие принятого слышимого выигрыша.

## Что следует исправлять дальше

Сначала нужен один эталонный диагностический путь обычного звонка: одинаковый RESET/прогрев, фактический профиль, taps до/после модели и постобработки, учёт пропусков и исключение искусственного фона из оценки микрофонного шума. Политика генерируемого шума требует отдельного решения: он добавляется уже после успешного подавления. Затем отдельно проверяются тихие и перекрывающие речь клики самой модели. Отключение quiet-защиты или возвращение ClickV2 без проверки согласных проблему не решает.

Ни одна из этих находок не используется для незаметной замены шумодава. Production-исходники, настройки и веса в этом аудите не менялись и ничего не публиковалось. Физическая причина эха/кликов в звонке друга без его runtime-данных остаётся непроверенной.

Полные численные значения, исходники, хеши, Git-diff и границы: [summary.json]({(root/'summary.json').as_posix()}).
"""
(root/'report.md').write_text(report,encoding='utf-8')
print(json.dumps({'report':str(root/'report.md'),'levelSensitivity':level,'coldExact':cold_result['exact'],'productionUnchanged':True,'timelineItems':len(timeline)},ensure_ascii=False,indent=2))
