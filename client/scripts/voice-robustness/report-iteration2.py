"""Audit and summarize the selected linear fix, including rejected variants."""
import argparse,hashlib,html,json
from pathlib import Path
import numpy as np
import soundfile as sf
p=argparse.ArgumentParser();p.add_argument('--output',required=True);a=p.parse_args();out=Path(a.output).resolve();root=Path(__file__).resolve().parents[3]
load=lambda p:json.loads(Path(p).read_text('utf-8'))
digest=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
selection=load(out/'selected-profile.json')
assert digest(root/'client/scripts/voice-robustness/linear-return-echo.ts')==selection['echoSourceSha256']
assert digest(root/'client/scripts/voice-robustness/reference-evidence.ts')==selection['gateSha256']
echo_roots=['','holdout','stress','codec','final-validation','final-codec','weak']
echo_results={};verified=0;controls=[];speakers=set()
def audit_run(base,mode):
    global verified
    corpus=load(base/'cases.json');run=load(base/mode/'run.json');assert run['corpusSha256']==digest(base/'cases.json')
    assert {r['id'] for r in run['rows']}=={c['id'] for c in corpus['cases']}
    for row in run['rows']:
        assert digest(base/mode/(row['id']+'.wav'))==row['sha256']
        scene=next(c for c in corpus['cases'] if c['id']==row['id'])
        for key,field in [('inputSha256','input'),('referenceSha256','reference')]:
            if key in row:assert digest(base/scene[field])==row[key]
        verified+=1
    return corpus,run
for sub in echo_roots:
    base=out/sub/'echo';corpus,run=audit_run(base,'linear-reference-v3');assert run['adapterSha256']==selection['echoSourceSha256']
    result=load(base/'linear-reference-v3-results.json');assert result['metricSourceSha256']==digest(root/'client/scripts/voice-robustness/score.py')
    echo_results[sub or 'development']=result
    for c in corpus['cases']:
        speakers.add(c['referenceSpeaker']);speakers.add(c['desiredSpeaker'])
        if c['condition'] not in ['no-echo','opus-no-echo']:continue
        before=sf.read(base/c['input'],dtype='float32')[0];after=sf.read(base/'linear-reference-v3'/(c['id']+'.wav'),dtype='float32')[0]
        controls.append({'id':c['id'],'split':sub or 'development','bitExact':bool(np.array_equal(before,after))})
click_results={}
for sub in ['','click-holdout']:
    base=out/sub/'click'
    for model in ['smartnet-v54-psa','smartnet-v5']:audit_run(base,model)
    result=load(base/'results-smartnet-v5.json');assert result['metricSourceSha256']==digest(root/'client/scripts/voice-robustness/score.py')
    assert result['models']['smartnet-v5']['modelSha256']==selection['smartnetCandidateSha256']
    click_results[sub or 'development']=result
final=echo_results['final-validation'];codec=echo_results['final-codec']
linear_final=[r for r in final['rows'] if r['condition'] in ['direct-80ms','room-240ms']]
final_gate=all(r['doubleTalkErrorSnrImprovementDb']>=10 for r in linear_final)
linear_weak=echo_results['weak'];hybrid_weak=load(out/'weak/echo/hybrid-v1-results.json')
trial_ar=load(out/'click/results-smartnet-v5-ar8.json')
base_controls={r['id']:r for r in click_results['development']['models']['smartnet-v5']['rows'] if r['kind']=='control'}
ar_controls=[r for r in trial_ar['models']['smartnet-v5-ar8']['rows'] if r['kind']=='control']
ar_deltas=[r['siSdrDb']-base_controls[r['id']]['siSdrDb'] for r in ar_controls]
echo_count=sum(len(r['rows']) for r in echo_results.values());click_count=sum(len(r['comparison']) for r in click_results.values())
summary={'selected':'linear-reference-v3 research baseline','status':'not-ready-for-production','echoScenes':echo_count,'echoSpeakers':len(speakers),'clickScenes':click_count,'verifiedSelectedOutputFiles':verified,'noEchoExact':sum(c['bitExact'] for c in controls),'noEchoControls':len(controls),'finalDirectAndRoomChecks':len(linear_final),'finalDirectAndRoomPassed':final_gate,'sourceFrozenBeforeFinalValidation':True,'productionModified':False,'arCleanSiSdrDeltaDb':{'min':min(ar_deltas),'median':float(np.median(ar_deltas)),'max':max(ar_deltas)},'remaining':['coded echo regressions','echo-disappearance residue','cold double-talk adaptation','individual click peaks','physical call and listening acceptance']}
lines=['# Шумодав: продолжение исправлений, 18.10.2026','','## Результат','','В отдельном прототипе исправлено обучение компенсации эха при начале чужой речи. Выбранный исследовательский вариант — linear-reference-v3. Текущий клиент, его модель по умолчанию и опубликованные сборки не изменены. Общая аудиоприёмка ещё не пройдена.','','Причина: длинное окно ещё считало вход «только эхом», а адаптивный фильтр уже начинал подстраиваться под голос собеседника. Теперь дополнительная проверка каждого 10 мс блока сразу замораживает обучение при росте остатка. Сам голос не приглушается: из исходного входящего сигнала вычитается оценка возврата известного исходящего сигнала.','','Начальная оценка возврата берётся из подтверждённого прошлого сигнала. Состояние предыдущего блока заполняется настоящей историей, чтобы старт фильтра не создавал ложную ошибку. Исправлена также инициализация при нулевой задержке.','','## Покрытие и независимость','',f'- {echo_count} построенных сцен эха, {len(speakers)} дикторов; разные задержки, окраска, плотный хвост комнаты, изменение уровня, исчезновение эха, очень тихая речь и настоящие Opus-проходы.',f'- {click_count} построенных сцен кликов: 7 дикторов, 8 исходных записей мыши/тачпада, обычный и тихий уровни, контроли чистой речи. Это не 70 независимых устройств.', '- Финальные 15 сцен и 12 Opus-сцен на p238/p240/p241 подготовлены после фиксации хеша выбранного исходника. Параметры по ним не менялись.', '- Старые дополнительные Opus-сцены использованы при выборе вариантов и теперь считаются материалом разработки.','- Тихая речь здесь — ослабленные записи обычной речи; физический шёпот этим не проверен.',f'- Проверены хеши {verified} выбранных обработанных файлов; сверены корпуса и доступные хеши входов. Остальные варианты сохранены отдельно.','','## Эхо: финальная проверка после фиксации параметров','','Числа — уменьшение полной ошибки относительно чистого голоса при одновременной речи. Ошибка включает остаток эха и изменения голоса. Это не только удалённый шум. Положительное значение означает улучшение.','','| Путь | Минимум / медиана / максимум, дБ |','|---|---:|']
for condition in ['direct-80ms','room-240ms','changing-delay','nonlinear-drift-900ms']:
    q=final['conditions'][condition]['doubleTalkErrorSnrImprovementDb'];lines.append(f"| {condition} | {q['min']:.2f} / {q['median']:.2f} / {q['max']:.2f} |")
lines+=['',f"Заранее заданный порог ≥10 дБ в каждой обычной/комнатной сцене: {'пройден' if final_gate else 'не пройден'} ({len(linear_final)} сцен).",f"Без эха: {summary['noEchoExact']}/{summary['noEchoControls']} контролей сохраняют PCM побитово, без дополнительной задержки отсчётов в линейном прототипе. Это не измерение задержки целого звонка.",'','## Где решение ещё не готово','','| Финальная проверка после Opus | Эхо в паузах: минимум / медиана, дБ | Общая ошибка при двух голосах: минимум / медиана улучшения, дБ |','|---|---:|---:|']
for condition in ['opus-direct','opus-room','opus-disappears']:
    c=codec['conditions'][condition];e=c['echoOnlyErleDb'];q=c['doubleTalkErrorSnrImprovementDb'];lines.append(f"| {condition} | {e['min']:.2f} / {e['median']:.2f} | {q['min']:.2f} / {q['median']:.2f} |")
lines+=['','В части кодированных пауз остаток усиливается. После исчезновения эха фильтр не всегда достаточно быстро прекращает вычитание. Если разговор начинается сразу с двух голосов, подтверждение пути может задержаться до паузы. Поэтому подключать прототип ко всем звонкам пока нельзя.','','Opus здесь действительно кодируется и декодируется локально через libsndfile 1.2.2. Это не браузерный RTP/Opus-тест: не проверены пакетные потери, FEC, джиттер, устройства, аппаратный AEC, скрытая вкладка и длительный звонок.','','## Защита тихой речи и отвергнутые варианты','','- Сочетание AEC3 и линейного вычитания улучшило кодированные паузы, но не выбрано: в слабой речи проекция полезного голоса падала примерно до −3.5 дБ. У линейного варианта соответствующие слабые проверки были примерно в пределах −0.31 дБ. Эти проекции не являются уникальным выделением голосового компонента, но различие требует осторожности.', '- Современный Sonora 0.2.0 проверен отдельно нативно: стандартный профиль хорошо подавляет эхо, но в этих условиях ослабляет полезную речь. Профиль с отключённой остаточной маской лучше сохраняет тихий голос, но не даёт общего выигрыша по полной ошибке. Он не выбран. Частотный/фазовый отклик его тракта требует отдельной калибровки, прежде чем трактовать все изменения waveform-метрик как слышимое ухудшение.', '- Локальная опора, декодированная после исходящего Opus, проверена на тех же входящих сигналах. Комнатный путь улучшился, но общего доминирования нет. В приложение доступ к такой опоре не внедрялся.', '- Более сложные варианты и данные сохранены: это не объявление о качестве upstream-библиотек.','','## Клики: SmartNet V5 против текущего v54','','| Набор / уровень | Медиана изменения SI-SDR, дБ | Сцен с ухудшением >0.2 дБ | Медиана ошибки в событийных окнах, RMS / пик, дБ |','|---|---:|---:|---:|']
for split,data in click_results.items():
    for level,s in data['summary'].items():lines.append(f"| {split}, −{level} дБ | {s['siSdrDeltaDb']['median']:+.2f} | {s['siSdrRegressionsOver0_2Db']}/{s['scenes']} | {s['eventTotalErrorRmsMedianDeltaDb']['median']:+.2f} / {s['eventTotalErrorPeakMedianDeltaDb']['median']:+.2f} |")
lines+=['','На новых 30 сценах V5 улучшил общий SI-SDR во всех случаях и среднюю ошибку в событийных окнах. Но отдельные пики кликов и некоторые паузы стали хуже, поэтому V5 не заменил текущую модель.',f"Дополнительная короткая AR-коррекция не выбрана: чистая речь потеряла по SI-SDR до {min(ar_deltas):.2f} дБ относительно V5, а общего выигрыша по пикам нет.",'','В событийных метриках используются известные отдельные чистые/шумовые дорожки только для оценки. Рабочие прототипы не получают времена вставки кликов и чистый голос. Исходные экспозиции в старом обучении v54 неизвестны; это не сертификат обобщения на все устройства.','','## Проверки и материалы','','- 8 целевых Node-проверок прошли: начало второй речи, разные уровни, нулевая задержка, сброс и нечисловой ввод, отказ движка, сохранение и проверка прогресса.','- Каждый завершённый пример новых прогонов сохраняется атомарно. Продолжение отклоняет другой исходник/модель, изменённый или отсутствующий WAV. Старый прерванный каталог linear-reference не используется как валидный прогон.','- listening/A.wav и B.wav — одинаковый фрагмент с одинаковой громкостью, без нормализации отдельных вариантов. Это средний по событийной RMS-метрике пример дополнительного набора.','- listening/click-worst-current.wav и click-worst-v5.wav — намеренно сохранён случай ухудшения пика.','- listening/echo-before.wav и echo-after.wav — пример при одновременной речи.','- selected-profile.json — хеши и заранее заданные условия финальной проверки.','- iteration2-summary.json — машинное резюме; */echo/*-results.json и */click/results-smartnet-v5.json — полные числа.','','## Источники','','Текущие SmartNet/DSP проекта. AEC3 WASM: https://github.com/ennuicastr/webrtcaec3.js . Нативный AEC3: https://github.com/dignifiedquire/sonora (BSD-3-Clause, 0.2.0; Cargo.lock и лицензии в изолированном кэше). Экспериментальная правка Sonora выполнена только в output/sonora-linear-source с хешем исходного архива и самой правки. Голоса VCTK, шумы ESC-50/BigSoundBank из локального корпуса; исходники и атрибуция перечислены в manifests.']
(out/'iteration2-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
(out/'iteration2-summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
page=['<!doctype html><meta charset="utf-8"><title>Проверка эха и кликов</title><style>body{font:16px system-ui;max-width:950px;margin:32px auto;padding:0 16px;background:#15171b;color:#eee}section{padding:18px;margin:20px 0;background:#23262c}audio{width:440px;max-width:100%}a{color:#9bc6ff}p{color:#ccd0d8}</style><h1>Эхо и клики: проверяемые результаты</h1><p>Исследовательский прототип. К звонкам не подключён. Все пары воспроизводятся с общей громкостью без отдельной нормализации.</p><p><a href="iteration2-report.md">Полный отчёт, включая ухудшения</a></p>']
for title,names in [('Одновременная речь: до и после',['echo-before','echo-after']),('Сцена с кликами: A и B',['A','B']),('Пик клика стал хуже: текущий / V5',['click-worst-current','click-worst-v5'])]:
    page.append('<section><h2>'+html.escape(title)+'</h2>')
    for name in names:assert (out/'listening'/(name+'.wav')).is_file();page.append(f'<div>{name}</div><audio controls preload="none" src="listening/{name}.wav"></audio>')
    page.append('</section>')
(out/'iteration2-listen.html').write_text('\n'.join(page),encoding='utf-8');print(json.dumps(summary,indent=2))
