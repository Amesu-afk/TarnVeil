"""Audit the frozen selected-delay experiment; never changes inference policy."""
import hashlib,json,re
from pathlib import Path
import numpy as np
import soundfile as sf

repo=Path(__file__).resolve().parents[3]
root=repo/'output/voice-residual-reference-20261021'
scripts=Path(__file__).resolve().parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
db=lambda x:float(20*np.log10(max(abs(float(x)),1e-12)))

def read(p):
 x,sr=sf.read(p,dtype='float64');assert sr==48000 and np.isfinite(x).all();return x

def audit_scores(folder,profile):
 score=load(folder/'scores.json');run=load(folder/'run.json')
 assert score['runSha256']==sha(folder/'run.json')
 assert len(score['rows'])==len(run['rows'])
 for a,b in zip(score['rows'],run['rows'],strict=True):
  assert a['id']==b['sceneId']
  for name,digest in b['files'].items():assert sha(folder/name)==digest,(folder,name)
 return score

def aggregate(scores,profile):
 rows=[r for score in scores for r in score['rows']]
 speech=[];silent=[]
 for r in rows:
  for w in r['windows']:
   p=w['profiles'][profile]
   entry={'id':r['id'],'window':w['label'],'start':w['start'],'end':w['end'],'targetRms':w['targetRms'],'baselineErrorRms':w['v12ErrorRms'],**p}
   if w['targetRms']>1e-10:speech.append(entry)
   elif max(p['addedRmsDb'],p['addedPeakDb'])>.2:
    entry['baselineRmsDbfs']=db(w['v12ErrorRms']);entry['candidateRmsDbfs']=db(w['v12ErrorRms'])+p['addedRmsDb'];silent.append(entry)
 controls=[{'id':r['id'],'exact':r['bitExactToV12'][profile]}for r in rows if str(r['condition']).startswith('no-echo')]
 return {'cases':len(rows),'speechWindows':len(speech),'speechRangeDb':[min(w['errorGainDb']for w in speech),max(w['errorGainDb']for w in speech)],'speechRegressionsOverPoint2Db':[w for w in speech if w['errorGainDb']<-.2],'silentRegressionsOverPoint2Db':silent,'noEchoControls':controls}

selection=load(root/'selection.json')
source_audit={name:sha(scripts/name)==digest for name,digest in selection['sources'].items()}
production_audit={name:sha(repo/'client/src/lib/audio'/name)==digest for name,digest in selection['productionSources'].items()}
assert all(source_audit.values()) and all(production_audit.values())
model=repo/'client/smartnet-assets/smartnet-v54-psa.onnx';assert sha(model)==selection['modelSha256']
development=[audit_scores(root/'selected-development'/name,'selectedDelay')for name in ['negative','p259','p260']]
fresh=[audit_scores(root/'fresh-results'/name,'selectedDelay')for name in ['p261','p262','p263']]
direct=[audit_scores(root/'development'/name,'delayGuard')for name in ['negative','p259','p260']]
dev_summary=aggregate(development,'selectedDelay');fresh_summary=aggregate(fresh,'selectedDelay');direct_summary=aggregate(direct,'delayGuard')
assert dev_summary['cases']==22 and fresh_summary['cases']==21
assert all(c['exact']for c in dev_summary['noEchoControls']+fresh_summary['noEchoControls'])

parity={group:load(root/'shared-parity'/(group+'.json'))for group in ['development','fresh']}
for group,record in parity.items():
 assert len(record['rows'])==({'development':22,'fresh':21}[group]) and all(r['exact']for r in record['rows'])
 for name,digest in record['sources'].items():assert sha(scripts/name)==digest
derivation=load(root/'shared-derivation.json')
assert derivation['selectorPolicySha256']==selection['sources']['selected-delay-return.ts']
for name,digest in derivation['sources'].items():assert sha(scripts/name)==digest
snapshot=root/'shared-source-snapshot';snapshot.mkdir(exist_ok=True)
for name in [*derivation['sources'],'check-shared-delay.mjs','shared-selected-delay-return.test.mjs',Path(__file__).name]:
 p=scripts/name;(snapshot/(sha(p)+'-'+name)).write_bytes(p.read_bytes())

def scored_browser(path):
 d=load(path/'results.json')
 for b,folder in [('baseline',repo/'output/playwright/voice-delay-single-20261021-p262-a'),('candidate',path)]:
  # Results live in a separate scoring directory, not the capture directory.
  if b=='candidate':folder=repo/'output/playwright'/('voice-delay-shared-20261021-p262'if path.name=='shared-browser'else'voice-delay-single-20261021-p262-b')
  assert d['branches'][b]['metadataSha256']==sha(folder/'metadata.json')
 return d

serial=scored_browser(root/'single-browser');shared=scored_browser(root/'shared-browser')
pair=load(repo/'output/playwright/voice-delay-reference-20261021-colored/results.json')
optimized_folder=repo/'output/playwright/voice-delay-shared-20261021-p262'
optimized_meta=load(optimized_folder/'metadata.json');served=load(optimized_folder/'served-source.json')
assert optimized_meta['provenanceSha256']==sha(optimized_folder/'served-source.json')
for row in served['sources']:
 assert sha(Path(row['path']))==row['sourceSha256'],row['path']
assert served['modelSha256']==selection['modelSha256']
assert shared['branches']['candidate']['rawFastMatchesExactly']
assert shared['branches']['candidate']['stats']['underrunSamples']==0
assert not shared['branches']['candidate']['failures']

examples=load(root/'listening-v1/examples.json')
for name,digest in examples['files'].items():assert sha(root/'listening-v1'/name)==digest
old_b=read(repo/'output/playwright/voice-delay-single-20261021-p262-b/aligned.wav')
new_b=read(optimized_folder/'aligned.wav')
sl=slice(17*48000,20*48000)
clip_difference=new_b[sl]-old_b[sl]
clip_a=read(root/'listening-v1/A-previous.wav');clip_b=read(root/'listening-v1/B-selected.wav')
a=read(repo/'output/playwright/voice-delay-single-20261021-p262-a/aligned.wav')[sl]*examples['commonGain']
b=new_b[sl]*examples['commonGain']
clip_a_error=float(np.max(abs(a-clip_a)));clip_b_error=float(np.max(abs(b-clip_b)))
assert clip_a_error<2**-22 and clip_b_error<2**-22
clip_proof={'optimizedVersusPreviouslyHeardFloatSamplesExact':bool(np.array_equal(new_b[sl],old_b[sl])),'differenceRms':float(np.sqrt(np.mean(clip_difference**2))),'differenceMax':float(np.max(abs(clip_difference))),'AexportMaxDifference':clip_a_error,'BexportMaxDifference':clip_b_error,'exportTolerance':2**-22,'note':'Previously exported PCM24 examples remain immutable. Serial scorer regenerated the baseline aligned.wav container; decoded audio agrees with the original listening export within PCM24 quantization.'}

tests=(root/'tests.log').read_text(encoding='utf-8');passed=int(re.search(r'pass (\d+)',tests).group(1));failed=int(re.search(r'fail (\d+)',tests).group(1));assert passed==85 and failed==0
assert not (root/'typecheck.log').read_text(encoding='utf-8').strip()
feedback=load(root/'listening-v1/user-feedback.json')

def get_window(scores,scene,label,profile):
 r=next(r for s in scores for r in s['rows']if r['id']==scene)
 w=next(w for w in r['windows']if w['label']==label)
 return {'id':scene,'window':label,**{k:w[k]for k in ['start','end','targetRms','v12ErrorRms','v12GainDb']},**w['profiles'][profile]}

source_control=get_window(development,'colored-noise','after','selectedDelay')
unsafe=get_window(direct,'p259-from-p260-room-240ms-quiet','after','delayGuard')
selected_recovery=get_window(development,'p259-from-p260-room-240ms-quiet','after','selectedDelay')
best=get_window(fresh,'p262-from-p263-room-240ms-quiet','late','selectedDelay')
runtime={
 'pairedStress':{b:pair['runtime'][b]['stats']for b in ['baseline','candidate']},
 'serialBeforeSharing':{b:{k:v for k,v in serial['branches'][b].items()if k!='files'}for b in ['baseline','candidate']},
 'serialShared':{b:{k:v for k,v in shared['branches'][b].items()if k!='files'}for b in ['baseline','candidate']},
 'sharedWindows':shared['windows']}
summary={'date':'2026-10-21','status':'Partial audible near-speech improvement; background voice unresolved; research only','development':dev_summary,'fresh':fresh_summary,'directRejected':direct_summary,'sourceControl':source_control,'directQuietFailure':unsafe,'selectedQuietRecovery':selected_recovery,'strongestFreshExample':best,'runtime':runtime,'sampleParityCases':43,'clipProof':clip_proof,'userFeedback':feedback,'checks':{'testsPassed':passed,'testsFailed':failed,'typecheck':'passed','frozenSourcesMatch':source_audit,'productionSourcesMatch':production_audit,'modelSha256':sha(model)},'latency':{'aecSamples':480,'smartnetPlayoutSamples':1872,'combinedSamples':2352,'combinedMs':49,'boundary':'Before codec/network. Selector uses up to640ms rolling evidence; no additional audio buffer, but decisions are not instantaneous.'},'boundaries':['Synthetic public mixtures; quiet copies attenuate ordinary speech by0.03, not physical whispers.','Fresh speakers p261/p262/p263 selected after policy freeze; original NN training exposure unknown.','No microphone, native capture AEC, RTP, external call or new physical acoustic validation in this phase.','Prior Razer capture had no measurable return and does not prove echo cancellation efficacy. Personal recording not used for tuning.','The0.2dB screen is a conservative numerical regression check, not a perceptual guarantee.','Current app, model, v12 guard, releases and production routing were not changed.','Background voice and clicks are still unresolved. Best numerical example is not a typical-effect estimate.'],'evidenceFiles':{}}
evidence=[root/'selection.json',root/'shared-derivation.json',root/'source-listening.json',root/'listening-v1/user-feedback.json',root/'listening-v1/examples.json',root/'shared-parity/development.json',root/'shared-parity/fresh.json',root/'tests.log',root/'typecheck.log',root/'single-browser/results.json',root/'shared-browser/results.json',repo/'output/playwright/voice-delay-reference-20261021-colored/results.json']
for folder in [root/'selected-development'/n for n in ['negative','p259','p260']]+[root/'fresh-results'/n for n in ['p261','p262','p263']]+[root/'development'/n for n in ['negative','p259','p260']]:evidence.extend([folder/'run.json',folder/'scores.json'])
summary['evidenceFiles']={str(p.relative_to(repo)):sha(p)for p in evidence}
(root/'summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False),encoding='utf-8')

noise=dev_summary['silentRegressionsOverPoint2Db']+fresh_summary['silentRegressionsOverPoint2Db']
noise_rows='\n'.join(f"| {w['id']} | {w['start']}–{w['end']} | {w['addedRmsDb']:+.3f} | {w['addedPeakDb']:+.3f} | {w['baselineRmsDbfs']:.1f} → {w['candidateRmsDbfs']:.1f} |"for w in noise)
def stage_row(name,s):return f"| {name} | {s['cases']} | {s['speechRangeDb'][0]:+.3f}…{s['speechRangeDb'][1]:+.3f} | {len(s['speechRegressionsOverPoint2Db'])} | {sum(c['exact']for c in s['noEchoControls'])}/{len(s['noEchoControls'])} |"
report=f"""# Сохранение речи при остаточном возврате — 21 октября 2026

В выбранном трёхсекундном примере пользователь слышит более разборчивую основную речь. Фоновый голос почти не изменился. Это частичный результат; удаление возврата и кликов остаётся открытой задачей. Эксперимент в рабочее приложение не подключён.

## Что изменено

Диагностика обнаружила сброс обученного фильтра при ложном изменении задержки: стабильная ветвь подтверждала перемещения только после достижения очень малого остатка. На записи с добавленным фоном оценка задержки колебалась и сбрасывала коэффициенты. В одном контрольном случае при корреляции около0.988 число обновлений возвращалось к нулю. Сохранены `growth-diagnostic.json` и `delay-candidate-diagnostic.json`.

Более ранняя проверка перемещения сохраняет фильтр, но сама по себе небезопасна: на тихой комнате p259 полная ошибка ухудшилась на {abs(unsafe['errorGainDb']):.3f}dB. Этот прямой вариант отклонён. Текущий прототип выбирает между прежним и новым прогнозом по накопленному свидетельству с оценкой неопределённости. При сомнении использует прежнюю ветвь. Для проблемного окна p259 остаточное изменение ошибки {selected_recovery['errorGainDb']:+.3f}dB.

Новый выбор не использует чистый голос или персональный профиль. Порог и источники заморожены в `selection.json` до новых голосов. Общий одинаковый прогноз затем вычислен один раз для двух ветвей: три адаптивных фильтра вместо четырёх. Все отсчёты 43 сцен, включая знак нуля, совпали с замороженным прототипом. Отдельно проверен сброс состояния с повторным использованием входных буферов.

## Проверки качества

Знак плюс означает уменьшение полной ошибки относительно чистой построенной цели. Это не оценка разборчивости или отдельного уровня эха.

| Набор | Сцены | Изменение ошибки речевых окон, dB | Ухудшения больше0.2dB | Контроли без эха, точное совпадение |
|---|---:|---:|---:|---:|
{stage_row('Разработка',dev_summary)}
{stage_row('Новые p261/p262/p263',fresh_summary)}

Новые 21 сцена включают обычную и ослабленную речь, комнатный возврат, изменение задержки и усиления, исчезновение возврата. Голоса новые для этой локальной проверки; их наличие в обучении исходной нейросети неизвестно. Ослабление0.03 не имитирует все особенности настоящего шёпота.

В старом контрольном фрагменте с цветным шумом10.5–13.5с, где пользователь различал первые два слова, текущий выбор почти ничего не изменил: {source_control['errorGainDb']:+.3f}dB. Выигрыш прямой отклонённой ветви нельзя приписывать текущему варианту.

Все окна без ближней речи с ростом RMS или пика больше0.2dB перечислены ниже. Порог служит численной проверкой регрессии и не гарантирует слышимость.

| Сцена | Окно, с | RMS, dB | Пик, dB | RMS до → после, dBFS |
|---|---:|---:|---:|---:|
{noise_rows}

## Прослушивание и браузер

Пример p262,17–20с выбран по наибольшему численному выигрышу среди новых сцен; это не оценка типичного эффекта. В окне17.5–19.5с ошибка уменьшилась на {best['errorGainDb']:.3f}dB, проекция нужной речи изменилась с {best['v12GainDb']:.3f} до {best['gainDb']:.3f}dB. Такой показатель объединяет искажения и помехи; он не доказывает подавление фонового голоса.

Отзыв пользователя: «{feedback['answer']}». Отзыв относится только к этому примеру. Аудио A/B/C сохранено в `listening-v1`: единый коэффициент40, один интервал, без отдельной нормализации; C — чистая построенная цель. Экспортированные файлы проверены по SHA. Оптимизированный браузерный B совпал с ранее прослушанным B отсчёт в отсчёт в17–20с: **{clip_proof['optimizedVersusPreviouslyHeardFloatSamplesExact']}**. Повторный scorer пересоздал контейнер baseline `aligned.wav`; декодированный звук соответствует неизменному PCM24 A в пределах квантования.

| Браузерный запуск | Пропущенные отсчёты A/B | Ошибки / обход / поздние блоки |
|---|---:|---|
| Две полные ветви одновременно, стресс | 4320 / 4352 | 0 / 0 / 0 |
| Последовательно, до общей ветви | 0 / 320 | 0 / 0 / 0 |
| Последовательно, с общей ветвью | 0 / 0 | 0 / 0 / 0 |

Это повтор на данном ПК, не доказательство отсутствия пропусков на всех устройствах и не изолированный бенчмарк ускорения. В старом B три коротких пропуска были вне прослушанного интервала. Для старого серийного B сырое сравнение с офлайн не строго точное: RMS разницы {serial['branches']['candidate']['rawFastDifferenceRms']:.3g}; это явно сохранено в результатах. Новый оптимизированный браузерный Fast совпал с офлайн точно. Оба используют реальные Worklet/Worker и исходную модель; временное совмещение задано часами, без поиска по эталону.

Буферизация:480 отсчётов AEC +1872 SmartNet =49мс до кодека и сети. Дополнительного аудиобуфера у выбора нет, но решение использует до640мс истории; реакция не мгновенная.

## Границы результата

85 исследовательских тестов прошли, ошибок0; проверка типов прошла. SHA модели v54-psa и защитного v12-кода совпадают с замороженными. Рабочий граф, модель и релизы не менялись.

Постмодельный комплексный коррелятор и удержание коэффициента доверия сохранены как диагностические варианты: убедительного выигрыша на слышимом контрольном возврате не дали. Модель не переобучалась, скрытое состояние не ослаблялось, вход не усиливался.

Эта стадия использует сохранённые публичные голоса и построенные отражения. Нового микрофонного захвата, native capture AEC, RTP, внешнего звонка или физической акустической сертификации здесь нет. Предыдущая запись Razer не содержала измеримого возврата и не доказывает эффективность AEC; персональная запись в настройке нового варианта не использовалась.

Полные значения, регрессии, SHA и телеметрия: [summary.json]({(root/'summary.json').as_posix()}). Следующая задача — получить слышимое уменьшение фонового голоса при сохранении обнаруженного выигрыша нужной речи. Автоматически усиливать подавление всего сигнала по этому отзыву нельзя.
"""
(root/'report.md').write_text(report,encoding='utf-8')
print(json.dumps({'development':dev_summary['cases'],'fresh':fresh_summary['cases'],'freshSpeechRegressions':len(fresh_summary['speechRegressionsOverPoint2Db']),'noiseFlags':len(noise),'clipProof':clip_proof,'tests':passed,'report':str(root/'report.md')},ensure_ascii=False,indent=2))
