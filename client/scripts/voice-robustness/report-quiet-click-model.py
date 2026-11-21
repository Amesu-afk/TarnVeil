"""Freeze honest training, regression and listening evidence for quiet clicks."""
import hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
repo=Path(__file__).resolve().parents[3];first=repo/'output/voice-quiet-click-model-v2-20261021';root=repo/'output/voice-quiet-click-model-v3-20261021';load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();rows=[];evidence={}
for folder,names in [(first,['quiet-encoder200','quiet-encoder800']),(root,['quiet-preserve200','quiet-preserve1600','quiet-blend25','quiet-blend50','quiet-control0'])]:
 selection=load(folder/'selection.json');assert sha(folder/'trainer-frozen.py')==selection['trainingScriptSha256'];assert sha(folder/'training-sources.json')==selection['trainingSourcesSha256'];assert selection['shippedModelSha256']==sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx')
 model_checks=load(folder/'model-checks.json');assert all(c['futureDoesNotChangePrefix']and c['maxStreamingNativeOnnxDifference']<1e-4 for c in model_checks['candidates'])
 for name in names:
  corpus=folder/'development/click';out=corpus/name;run=load(out/'run.json');screen=load(out/'screen.json');assert screen['runSha256']==sha(out/'run.json');assert run['modelSha256']==sha(Path(folder/(('blend-'+{'quiet-blend25':'a25','quiet-blend50':'a50','quiet-control0':'a00'}[name]+'.onnx')if'blend'in name or name=='quiet-control0'else'encoder-'+name.split('encoder')[-1]+'.onnx'))if name.startswith('quiet-encoder')or'blend'in name or name=='quiet-control0'else folder/('encoder-'+name.split('preserve')[-1]+'.onnx'))
  for r in run['rows']:assert sha(out/(r['id']+'.wav'))==r['sha256']
  speech=[r for r in screen['rows']if r['kind']=='control'];row={'variant':name,'folder':str(folder.relative_to(repo)),'modelSha256':run['modelSha256'],'summary':screen['summary'],'worstCleanSpeechErrorGainDb':min(r['speechErrorGainDb']for r in speech),'worstCleanProjectionDeltaDb':max(abs(r['speechProjectionDeltaDb'])for r in speech),'scope':'development control'if name=='quiet-control0'else'development candidate, not accepted'};rows.append(row)
  for p in [out/'run.json',out/'screen.json']:evidence[str(p.relative_to(repo))]=sha(p)
 for p in [folder/'selection.json',folder/'training-sources.json',folder/'model-checks.json',folder/'training-result.json']:evidence[str(p.relative_to(repo))]=sha(p)
assert not any(r['summary']['passesDevelopment']for r in rows)
control=root/'development/click/quiet-control0';base=root/'development/click/smartnet-v54-psa';control_proof=[]
for r in load(control/'run.json')['rows']:
 a=control/(r['id']+'.wav');b=base/(r['id']+'.wav');x,sr=sf.read(a,dtype='float32');y,_=sf.read(b,dtype='float32');assert sr==48000;assert np.array_equal(x,y);control_proof.append({'id':r['id'],'waveformExact':True,'fileByteExact':sha(a)==sha(b)})
examples=[]
for folder,name in [(first,'quiet-encoder800'),(root,'quiet-preserve1600')]:
 out=folder/('listening-'+name);m=load(out/'examples.json')
 for n,h in m['files'].items():assert sha(out/n)==h
 examples.append({'variant':name,'path':str(out.relative_to(repo)),'manifestSha256':sha(out/'examples.json'),'details':m})
training_sources=load(root/'training-sources.json');source_speakers=sorted({s['speaker']for s in training_sources['speech']});fresh_unspent=all(not(folder/'fresh').exists()for folder in [first,root])
summary={'status':'Quiet-pause suppression learned; all candidates fail conservative speech checks; no production replacement','rows':rows,'controlReexport':control_proof,'training':{'speechFiles':len(training_sources['speech']),'speakers':source_speakers,'noiseFiles':len(training_sources['noise']),'sources':'Public VCTK and mechanical-noise recordings only','personalRecordingsUsed':False,'originalModelTrainingExposure':'unknown'},'freshPlannedVoices':training_sources['freshSpeakers'],'freshSourcesUnspent':fresh_unspent,'examples':examples,'speechFeedback':'Pending; no auditory acceptance claimed','productionModelSha256':sha(repo/'client/smartnet-assets/smartnet-v54-psa.onnx'),'evidenceFiles':evidence,'boundary':['Initial interrupted v1 stopped at checkpoint fsync; preserved but not evaluated. v2/v3 are independent complete runs.','Eight reused development scenes, four clean controls; event counts are correlated and are not independent devices.','Relative full-error changes can be large on a very accurate clean baseline. They are not voice-level changes or a perceptual score.','All candidates run through the actual current48kHz STFT/WASM and protect12-bounded-v1. Model weights changed; app DSP/defaults/model asset did not.','No new audio frame, feature preamplification or decay of recurrent state. Runtime load and live device/call behavior of the candidates are unverified.','The auxiliary speech score also stays low on many nonzero quiet reference frames. No new speech gate was enabled.']}
(root/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
table='\n'.join(f"| {r['variant']} | {r['summary']['quietPause']['median']:+.2f} | {r['summary']['quietSpeechClicks']['median']:+.2f} | {r['worstCleanSpeechErrorGainDb']:+.2f} | {len(r['summary']['cleanRegressedCases'])}/4 |"for r in rows)
report=f"""# Дообучение модели для тихих ударов — 21 октября 2026

Созданы отдельные модели, которые значительно уменьшают тихие удары в паузах на проверенных записях. Готового исправления для обычного звонка пока нет: ни один вариант не прошёл все численные ограничения сохранения речи. На сайт и в рабочую модель ничего не установлено. Прослушивание новых моделей пользователем ещё не принято.

## Что сделано

Начальная точка — исходный v54 checkpoint80000, согласованный с опубликованной ONNX на трёх уровнях. Обучение проходит на локальной RTX3070.60 речевых файлов от{len(source_speakers)} дикторов и72 шумовых записи; персональные записи не используются. Оригинальная обучающая выборка v54 известна не полностью, поэтому независимость от неё не заявляется.

Первый полный опыт:800 шагов, изменяются233280 параметров входных энкодеров. Потеря учит тихий вход приближаться к подавлению того же звука обычного уровня и отдельно ограничивает изменения чистой речи. Второй опыт:1600 шагов, двухсекундный контекст, усиленный в64раза вес сохранения речи, разрешена адаптация контекстных слоёв. Декодеры и выходная маска сохранены точно. Архитектура исходного потока, ширина состояния и число инференсов не менялись; дополнительных аудиокадров ожидания нет. Это не измерение скорости на устройстве.

Дополнительно проверены два промежуточных изменения весов второй модели и контрольный повторный экспорт исходных весов без обучения. Все8 контрольных WAV повторного экспорта совпали с исходной моделью. Следовательно, измеренные изменения обученных вариантов не объясняются одним только переэкспортом.

## Численные результаты на разработке

Плюс означает уменьшение пика полной ошибки в окнах130мс. В паузах эталон речи нулевой; под речью показатель включает и помеху, и искажение голоса. Это не оценка разборчивости. Короткие100мс окна контролируются отдельно; порог0.2dB консервативный и не является границей слышимости.

| Вариант | Медиана тихих ударов в паузе, dB | Под тихой речью, dB | Худшее изменение полной ошибки чистой речи, dB | Чистые записи с регрессиями100мс |
|---|---:|---:|---:|---:|
{table}

Первый encoder800 изменяет проекцию уровня чистого голоса менее чем на0.02dB, но увеличивает ошибку его формы. Например, для quiet p231 отношение сигнал/ошибка меняется примерно38.48→24.96dB. Это не означает падение громкости речи на13.5dB; разборчивость и согласные надо оценивать отдельно. Более ограниченная preserve1600 уменьшила этот проигрыш до примерно1.67dB на худшем чистом окне полного речевого участка, но короткие окна всё ещё не проходят проверку.

Новые дикторы p268/p269/p270 и заранее исключённые записи мышек остаются неиспользованными в оценке. Подбирать параметры по ним не стали, пока ни один кандидат не прошёл development.8 сцен разработки уже использовались ранее; это не новый независимый набор устройств.

## Исполнение

Проверены неизменность замороженных весов, отсутствие влияния будущего на уже полученный префикс и потоковый native/ONNX экспорт. Максимальная ошибка экспорта меньше1e-4. Обучающая причинная сетка отдельно сверена с DSP клиента: относительная RMS-разница long/fine меньше2e-7. Полный текущий WASM с quiet guard применён к каждому проверяемому варианту; входы и результаты связаны SHA в run.json.

Исходная модель на сайте имеет SHA `{summary['productionModelSha256']}` и не заменялась. Стартовый прерванный опыт остановился на сохранении checkpoint в Windows, сохранён отдельно и не использован для выводов; полные v2/v3 запущены независимо после исправления записи.

## Записи для прослушивания

Выбран тот же quiet p231/mouse1, где сравнения раньше не дали слышимой разницы. Фрагмент1–7с включает клики в паузе и речь. Усиление общее для A/B/эталона; нет отдельной нормализации вариантов. В едином WAV сначала A0–6с, пауза0.6с, затем B6.6–12.6с.

- [Первый более агрессивный вариант A→B]({(first/'listening-quiet-encoder800/AB-single-player.wav').as_posix()}) — именно к нему относится заданный пользователю вопрос.
- [Чистая речь для первого сравнения]({(first/'listening-quiet-encoder800/C-target.wav').as_posix()}).
- [Более ограниченный вариант A→B]({(root/'listening-quiet-preserve1600/AB-single-player.wav').as_posix()}) — отдельная запись, не подмена предыдущего B.

Это выход нейросетевой стадии с обычным guard, без post-leveler, искусственного фона, capture AEC, Opus или сети. Нельзя считать эти файлы новым физическим звонком. Слышимость улучшения и сохранность слов остаются предметом оценки пользователя; модели не объявлены принятыми по качеству.

Все регрессии и SHA: [summary.json]({(root/'summary.json').as_posix()}).
"""
(root/'report.md').write_text(report,encoding='utf-8');print(json.dumps({'modelsCompared':len(rows),'allDevelopmentGatesFailed':True,'freshUnused':fresh_unspent,'reexportExactScenes':len(control_proof),'report':str(root/'report.md')},indent=2))
