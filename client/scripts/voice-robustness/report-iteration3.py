"""Audit the browser test, quiet-guard ablation and exact-zero safeguard."""
import argparse,hashlib,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--output',required=True);p.add_argument('--browser',required=True);a=p.parse_args()
out=Path(a.output).resolve();browser=Path(a.browser).resolve();root=Path(__file__).resolve().parents[3];scripts=root/'client/scripts/voice-robustness'
load=lambda p:json.loads(p.read_text('utf-8'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
selection=load(out/'selected-profile.json');assert sha(scripts/'linear-return-echo.ts')==selection['echoSourceSha256']
assert sha(scripts/'reference-evidence.ts')==selection['gateSha256']
subsets=['','holdout','stress','codec','final-validation','final-codec','weak'];modes={'bounded':'linear-reference-energy-bounded-v1','silence-safe':'linear-reference-silence-safe-v1'}
verified=0;safe_exact=0;safe_controls=0;safe_changed=0;deltas={'bounded':[],'silence-safe':[]}
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==48000 and np.isfinite(x).all();return x
for sub in subsets:
    base=out/sub/'echo';manifest=load(base/'cases.json');old_run=load(base/'linear-reference-v3/run.json');old_scores=load(base/'linear-reference-v3-results.json');old_by_id={r['id']:r for r in old_run['rows']};old_quality={r['id']:r for r in old_scores['rows']}
    for label,mode in modes.items():
        run=load(base/mode/'run.json');scores=load(base/(mode+'-results.json'))
        source='energy-bounded-return-echo.ts' if label=='bounded' else 'silence-safe-return-echo.ts'
        assert run['adapterSha256']==sha(scripts/source) and run['baseAdapterSha256']==selection['echoSourceSha256']
        assert run['evidenceSha256']==selection['gateSha256'] and run['corpusSha256']==sha(base/'cases.json')
        assert scores['metricSourceSha256']==sha(scripts/'score.py')
        assert len(run['rows'])==len(manifest['cases']) and {r['id'] for r in run['rows']}=={c['id'] for c in manifest['cases']}
        row_by_id={r['id']:r for r in run['rows']}
        for c in manifest['cases']:
            key=c['id'];row=row_by_id[key];path=base/mode/(key+'.wav');assert sha(path)==row['sha256']
            assert sha(base/c['input'])==row['inputSha256'] and sha(base/c['reference'])==row['referenceSha256'];verified+=1
            if label=='silence-safe':
                original_path=base/'linear-reference-v3'/(key+'.wav');assert sha(original_path)==old_by_id[key]['sha256']
                original=read(original_path);current=read(path);incoming=read(base/c['input']);assert len(incoming)%480==0
                nonzero=np.repeat(np.any(incoming.reshape(-1,480)!=0,axis=1),480)
                assert np.array_equal(current[nonzero],original[nonzero]),'Changed nonzero input block'
                assert np.all(current[~nonzero]==0),'Generated sound from zero input'
                safe_exact+=1;safe_changed+=int(not np.array_equal(current,original))
                if c['condition'] in ['no-echo','opus-no-echo']:
                    assert np.array_equal(incoming,current);safe_controls+=1
        for row in scores['rows']:
            if row['doubleTalkErrorSnrImprovementDb'] is not None:deltas[label].append({'split':sub or 'development','id':row['id'],'deltaDb':row['doubleTalk']['errorSnrDb']-old_quality[row['id']]['doubleTalk']['errorSnrDb']})
guard_path=out/'click-holdout/click/smartnet-v54-psa-guard-off-analysis.json';guard=load(guard_path)
assert guard['metricSha256']==sha(scripts/'score-guard-ablation.py') and guard['protectedReproductionExact']
assert guard['runSha256']==sha(guard_path.parent/'smartnet-v54-psa-guard-off/run.json')
feedback=load(out/'listening/feedback.json');listening=load(out/'listening/metadata.json')
for name in ['A','B']:assert sha(out/'listening'/(name+'.wav'))==listening['hashes'][name]
browser_results={}
for mode in ['selected','bounded','silence-safe']:
    base=browser/(mode+'-analysis');data=load(base/'results.json');assert data['runnerSha256']==sha(scripts/'score-browser-echo.mjs')
    assert data['referenceSha256']==sha(browser/'browser-reference.wav') and data['captureSha256']==sha(browser/'browser-return.wav')
    assert data['metadataSha256']==sha(browser/'browser-metadata.json') and data['baseAdapterSha256']==selection['echoSourceSha256']
    for row in data['rows']:assert sha(base/(row['condition']+'.wav'))==row['sha256'];verified+=1
    assert data['browserMetadata']['returnRms']>1e-5;browser_results[mode]=data
timing=load(browser/'timing-diagnostic.json');assert timing['diagnosticSha256']==sha(scripts/'inspect-browser-timing.py') and timing['captureSha256']==sha(browser/'browser-return.wav')
bounded_regressions=sum(r['deltaDb']<-.2 for r in deltas['bounded']);safe_regressions=sum(r['deltaDb']<-.2 for r in deltas['silence-safe'])
assert safe_regressions==0
summary={'status':'research-not-production-ready','userClickFeedback':feedback,'validatedLocalBrowserCaptures':1,'browserPhysicalMicrophones':0,'browserDesiredVoicePassedThroughRtp':False,'baselineSourceUnchanged':True,'productionModified':False,'safeScenesAudited':safe_exact,'safeScenesChangedOnlyAtZeroInput':safe_changed,'safeNoEchoControlsExact':safe_controls,'safeDoubleTalkRegressionsOver0_2Db':safe_regressions,'energyBoundedRejected':True,'energyBoundedDoubleTalkRegressionsOver0_2Db':bounded_regressions,'comparedEchoScenesWithSpeech':len(deltas['bounded']),'newOutputFilesHashed':verified,'guardAblation':guard['summary'],'remaining':['audible click attack without speech damage','variable browser reference/decoder timing','coded echo and double-talk','physical external call acceptance']}
metadata=browser_results['selected']['browserMetadata'];selected_echo=next(r for r in browser_results['selected']['rows'] if r['condition']=='echo-only');safe_gone=next(r for r in browser_results['silence-safe']['rows'] if r['condition']=='echo-disappears')
assert all(w['outputErrorRms']==0 for w in safe_gone['windows'] if w['start']>=14)
lines=['# Продолжение: браузерное эхо и остаточный клик','','## Что изменилось','','Добавлен точечный вариант silence-safe-return-echo: если очередной входящий блок полностью нулевой, выход тоже нулевой. История сигнала и состояние фильтра продолжают двигаться. Для ненулевого входа, включая очень тихую речь, побитово сохраняется поведение исходного v3. Это исправление прототипа, а не включённая функция звонков.','',f'Проверены {safe_exact} прежних сцен; в {safe_changed} изменился выход только на нулевых входящих блоках. Все {safe_controls} контролей без эха побитово сохранены. Ухудшений полной ошибки одновременной речи более 0.2 дБ нет. Эти данные переиспользованы при разработке; это не новая независимая приёмка.','','## Прослушивание и клики','',f'На представительном фрагменте A/B пользователь сообщил: «{feedback["userFeedback"]}». A — V5, B — текущий v54; одинаковый четырёхсекундный участок и общий коэффициент громкости. Это отзыв об одном примере, а не утверждение о всех записях. V5 не заменяет текущую модель.','','Отдельно проверено снятие только защиты тихой речи с текущего v54: 30 сцен, 3 голоса, 4 записи мышей, обычный уровень и −18 дБ. Оба выхода получены из одного результата нейросети; защищённый выход во всех 30 случаях побитово совпал с сохранённым исходным прогоном.','','| Уровень | Изменение медианного пика ошибки во время речи, минимум / медиана / максимум, дБ |','|---|---:|']
for level,g in guard['summary'].items():
    d=g['eventPeakImprovementDb'];lines.append(f'| −{level} дБ | {d["min"]:+.3f} / {d["median"]:+.3f} / {d["max"]:+.3f} |')
lines+=['','Положительное значение означает выигрыш при снятии защиты. По этим сценам защита не является основной причиной остаточного удара клика. Её отключение как исправление не выбрано.','','## Настоящий локальный RTP/Opus','','В Chrome создана пара RTCPeerConnection. Публичная запись прошла через Opus к синтетическому собеседнику, задержку 80 мс и усиление 0.3, затем через второй Opus назад. Захвачены исходная опора и фактический возврат в одном AudioWorklet. Не использовались микрофон, учётные записи, физические колонки, внешний ICE-сервер или сеть Интернета.','',f'Валидная запись: {metadata["seconds"]:.2f} с, RMS опоры {metadata["referenceRms"]:.6f}, возврата {metadata["returnRms"]:.6f}. Кодек подтверждён getStats: audio/opus, 48 кГц. В SDP и отправителях запрошено ограничение 64 кбит/с; это не утверждение о постоянной фактической скорости.','','Первая попытка была невалидной: RTP был connected, но обратная дорожка содержала только нули. Chromium не запустил удалённые декодеры без активного HTML audio renderer. Добавлены беззвучные элементы с volume=0 и отказ при отсутствии сигнала. Первые нулевые файлы сохранены отдельно и не входят в результаты.','','| Участок, с | Уменьшение энергии эха исходным v3, дБ |','|---|---:|']
for w in selected_echo['windows']:lines.append(f'| {w["start"]}–{w["end"]} | {w["totalErrorImprovementDb"]:+.2f} |')
lines+=['','Выигрыш значительно слабее фиксированных офлайн-сцен. При добавлении второго голоса после декодера исходный вариант слегка ухудшил полную ошибку в двух участках. Этот второй голос не проходил через RTP; это отдельная ограниченная проверка фильтра, а не настоящий разговор двух людей.','','Диагностика задержки использует только прошлую опору в отдельных секундных окнах. В захвате наблюдается меняющееся выравнивание, в том числе при активном голосе. Результаты диагностики не подаются фильтру. Это основание проверять синхронизацию опоры и декодера; не доказательство одной конкретной причины или сетевой задержки.','','Точечная защита зануляет искусственный остаток после полного обнуления входа на 14-й секунде. Обычные участки браузерного эха остаются как у v3: общего устранения эха пока нет.','','## Почему общий ограничитель отклонён','',f'Вариант energy-bounded ограничивал энергию каждого 10 мс блока и устранял искусственный остаток на нулевом входе. Но в {bounded_regressions} из {len(deltas["bounded"])} сцен с эхом ухудшил полную ошибку одновременной речи более чем на 0.2 дБ относительно v3. При вычитании эха полезный голос может стать энергетически больше исходной смеси из-за разрушительной интерференции. Поэтому ограничитель общей энергии не является общей защитой голоса. Его тесты проверяют только математическое свойство, а вариант не выбран.','','## Проверки и границы','','13 целевых Node-тестов прошли, включая исчезновение возврата, крайне тихий ненулевой вход, сброс, сохранение состояния, отказ движка и целостность прогресса. Проверены хеши новых файлов и неизменность исходного v3. Приложение, модель по умолчанию и опубликованные сборки не изменены.','','Короткая слышимая атака клика и устойчивое подавление кодированного эха остаются открытыми. Следующий узел для эха — переменная синхронизация опоры с фактическим декодированным возвратом при сохранении защиты одновременной и тихой речи. Для кликов нужны изменения, дающие выигрыш по отдельной атаке и на слух; общий SI-SDR и снятие защиты такого результата не подтвердили.','','Полные данные: iteration3-summary.json; click-holdout/click/*-guard-off-analysis.json; */echo/linear-reference-silence-safe-v1-results.json; браузерный каталог '+str(browser)+'. Числа относятся к указанным построенным сценам и одной локальной браузерной записи. Физический звонок с другом, аппаратный AEC, Bluetooth, длительная работа и внешняя сеть не проверены.']
(out/'iteration3-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8');(out/'iteration3-summary.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False),encoding='utf-8');print(json.dumps(summary,indent=2,ensure_ascii=False))
