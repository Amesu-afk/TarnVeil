"""Verify and summarize the history audit and the one controlled new study."""
import argparse,hashlib,json,shutil
from pathlib import Path
import numpy as np
import onnxruntime as ort

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;out=root/'decoder-continuous-800';scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-render.json');cache=load(root/'cache-run.json');grid=load(root/'training-grid.json');oracle=load(root/'oracle-results.json');fit=load(root/'learning-results.json');training=load(out/'training-result.json');gate=load(out/'learning-gate.json')
assert cache['complete']and len(cache['rows'])==72 and grid['complete']
assert cache['planSha256']==sha(root/'plan-before-render.json')and fit['learningPlanSha256']==sha(root/'learning-plan-before-fit.json')
assert training['planSha256']==sha(out/'plan-before-training.json')and training['onnxSha256']==sha(out/'decoder-800.onnx')and training['checkpointSha256']==sha(out/'decoder-800.pt')
assert sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx'))==plan['modelSha256']
for name,key in [('smartnetDsp.ts','dspSha256'),('smartnetQuietProtection.ts','guardSha256')]:assert sha(Path('client/src/lib/audio')/name)==cache[key]
verified_files=0
for r in cache['rows']:
    folder=root/'cache'/r['id']
    for name,expected in r['hashes'].items():assert sha(folder/(name+'.f32'))==expected;verified_files+=1
    assert sha(root/(r['id']+'.wav'))==r['baselineSha256']and sha(root/(r['id']+'-oracle.wav'))==r['oracleSha256'];verified_files+=2
for r in grid['rows']:
    for name,expected in r['hashes'].items():assert sha(root/'cache'/r['id']/('full-'+name+'.f32'))==expected;verified_files+=1
for arm in ['correction-only','balanced-controls']:
    saved=load(root/arm/'fit-results.json');assert saved['modelSha256']==sha(root/arm/'candidate.onnx')
    for r in saved['rows']:assert sha(root/arm/(r['id']+'.f32'))==r['fineSha256'];verified_files+=1
# Zero proof on the actual exported final model, including a nonzero old state.
opts=ort.SessionOptions();opts.intra_op_num_threads=1;opts.inter_op_num_threads=1
session=ort.InferenceSession(str(out/'decoder-800.onnx'),opts,providers=['CPUExecutionProvider']);zero_max=0.
for old_state in [0.,.25]:
    result=session.run(['enhanced'],dict(spectrum=np.zeros((1,1,513,2),np.float32),fine_spectrum=np.zeros((1,1,2,257,2),np.float32),hidden=np.full((1,1,512),old_state,np.float32),previous_log_magnitude=np.zeros((1,513),np.float32)))[0]
    zero_max=max(zero_max,float(abs(result).max()))
assert zero_max==0
for name in ['audit-smartnet-history.py','prepare-continuous-logit.py','continuous-logit-target.mjs','continuous-logit-target.test.mjs','cache-continuous-logit.mjs','fit-continuous-logit.py','make-continuous-training-grid.mjs','check-continuous-decoder-fit.py',Path(__file__).name]:
    destination=root/name
    if destination.exists():assert sha(destination)==sha(scripts/name)
    else:shutil.copyfile(scripts/name,destination)
verification=dict(verifiedArtifactFiles=verified_files,exactOriginalDebugParityCases=2,maximumOriginalDebugSpectrumDifference=max(r['originalDebugMaximumSpectrumDifference']for r in cache['rows']),
    debugGraphNodesAndWeightsUnchanged=plan['nodesAndWeightsUnchanged'],nativeExportMaximumSpectrumDifference=training['nativeExportMaximumSpectrumDifference'],
    candidateZeroPcmExact=True,mainModelSha256Unchanged=plan['modelSha256'],decoderGatePassed=gate['fitGatePassed'],
    acceptedImprovement=False,productChanged=False,microphoneCaptured=False,
    boundary='Three new mathematical contract tests passed. Native export/zero and exact original-WASM cache checks are numerical evidence. Candidate streaming WASM quality/runtime/listening/device checks intentionally not advanced after failed learnability gate.')
(root/'verification.json').write_text(json.dumps(verification,indent=2),encoding='utf-8')
lines=['# Непрерывная цель ослабления внутри текущей SmartNet', '',
       '24 октября 2026. Контролируемый опыт после проверки истории. Нового принятого исправления кликов поверх речи нет. Поставляемая модель не менялась.', '',
       '## Чем опыт отличается от уже сделанного', '',
       'Дообучение целиком, decoder-only, mask-only и обучение до sigmoid уже были. Старый logit-loss обучал нулевой gain на шуме и удерживал teacher на foreground смеси. Здесь целевой gain непрерывный: рассчитан из отдельной чистой комплексной дорожки, при текущих ограничениях выхода. На чистых контролях и вне исходной шумовой области целью остаётся прежний logit. Чистая/шумовая дорожки используются только в разметке и оценке.', '',
       '## Полезность диагностического эталона', '',
       f"На учебных наложениях после исходного guard/DSP медианное снижение полной ошибки в области клика {oracle['summary']['train']['medianEventFullErrorRmsGainDb']:.2f} дБ, на уже известном development {oracle['summary']['development']['medianEventFullErrorRmsGainDb']:.2f} дБ. Контроли чистой речи и нуля точны. Это обработка с недоступной в звонке чистой дорожкой, не работающий оценщик и не дБ изолированного удаления клика.", '',
       '## Что реально обучено', '',
       'Сначала рассчитаны два фиксированных ridge-решения только482 параметров последней головы на замороженных точных WASM-признаках. Это диагностирует линейный выход при этих признаках; не устанавливает предел всей сети. Изначально намеченные1600 SGD-шагов этой узкой проверки заменены прямым решением до подбора весов, что отдельно записано в learning-plan-before-fit.json. Скрытого выбора checkpoint или регуляризации по development не было.', '',
       '| Вариант | Fit поправки train, медиана | Fit development, медиана | Порог train3дБ |',
       '| --- | ---: | ---: | --- |']
for arm in fit['arms']:
    lines.append(f"| {arm['arm']} | {arm['summary']['train']['medianComplexCorrectionFitGainDb']:.3f} дБ | {arm['summary']['development']['medianComplexCorrectionFitGainDb']:.3f} дБ | {'Пройден'if arm['fitGatePassed']else'Не пройден'} |")
lines.append(f"| Декодер+голова,800шагов | {gate['summary']['train']['medianComplexCorrectionFitGainDb']:.3f} дБ | {gate['summary']['development']['medianComplexCorrectionFitGainDb']:.3f} дБ | {'Пройден'if gate['fitGatePassed']else'Не пройден'} |")
lines += ['', 'Fit — уменьшение ошибки совпадения с заданной комплексной поправкой, не уровень остаточного клика, громкости речи или разборчивости. Положительное значение на обучении без переноса на проверку не является полезным шумодавом.', '',
          'Декодер и голова: один заранее зафиксированный800-й checkpoint,232710 обучаемых параметров. Энкодер, GRU и auxiliary head остаются побитово прежними. Полные11-секундные последовательности сохраняют префиксы0.1/1/3/6с и состояние; краткого сброса перед событием нет. Только публичные48 train/24 known-development сцены, мышь и клавиатура.44 ненулевые учебные сцены дают supervision,4 нулевых являются отдельными контролями. Резервные p295/p300/p302 не читались.', '',
          '## Проверки и решение', '',
          f"Проверены хеши {verified_files} файлов артефактов. Исходный и расширенный для чтения признаков ONNX на двух фиксированных полных входах дали max spectral difference0. Сами узлы и веса исходного графа не менялись; добавлены лишь выходы диагностики. Все72 базовых/эталонных WAV прошли исходный JS DSP и quiet guard. Неполный хвост не отрезается, задержка синтеза фиксирована304samples.", '',
          f"Новый обученный экспорт согласован с native: максимум {training['nativeExportMaximumSpectrumDifference']:.3g} в проверенных спектрах. Нулевой выход фактического экспорта точен и при ненулевой старой памяти. Три теста oracle-проекции прошли. Это не измерение CPU/deadline браузера и не акустическое доказательство.", '',
          'Ни линейные варианты, ни дообученный декодер не прошли обязательную обучаемость. Поэтому они не продвигаются в полный кандидатный runtime, прослушивание как улучшение или приложение. Основной вывод узкий: полезная допустимая цель существует на этих известных смесях, но проверенные способы обучения к ней не дали устойчивого переноса. Из этого не следует ни невозможность собственного решения, ни готовность просто увеличить число шагов.', '',
          'Важная граница: этот этап оценивает нейросеть+quiet guard, отдельно от интегрированного подавления пауз, post-leveler, captureAEC, кодека, сети, физического микрофона и естественного шёпота. Ни одно из чисел oracle нельзя представлять как достигнутое качество звонка.']
(root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
audit=root.parent/'voice-history-audit-20261024'
with (audit/'report.md').open('a',encoding='utf-8')as f:f.write('\n## Выполненный следующий опыт\n\nПосле аудита проведён [непрерывный gain/logit опыт](../voice-continuous-logit-20261024/report.md): точный WASM-эталон, два линейных расчёта и один800-step decoder fit. Ни один обученный вариант не прошёл порог обучаемости. Полезность эталона не выдана за достигнутое подавление.\n')
print(json.dumps(dict(report=str(root/'report.md'),historyReport=str(audit/'report.md'),verification=verification),indent=2))
