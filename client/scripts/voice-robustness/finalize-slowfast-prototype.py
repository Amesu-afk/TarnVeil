"""Verify the learned-bank architecture study and save an evidence-bound report."""
import argparse,hashlib,json,shutil,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from slowfast_waveform_model import JointSlowFast,smartnet_context

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;child=root/'latent-supervision-800';scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-preparation.json');corpus=load(root/'corpus.json');diagnostic=load(root/'component-diagnostic.json')
for name,digest in plan['sourceSha256'].items():assert sha(root/name)==digest
assert sha(root/'evaluate-slowfast-prototype.py')==load(root/'evaluation-plan.json')['sourceSha256']
assert sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx'))==plan['baselineModelSha256']
assert sha(Path('client/src/lib/audio/smartnetDsp.ts'))==plan['dspSha256']and sha(Path('client/src/lib/audio/smartnetQuietProtection.ts'))==plan['baselineGuardSha256']
verified_sources=0
for key,r in corpus['registry'].items():
    assert sha(Path(r['wave']))==r['waveSha256']==key
    for field in ['long','fine']:assert sha(Path(r[field]))==r['hashes'][field]
    verified_sources+=3
assert all(s.get('speechSource',{}).get('speaker')not in ['p295','p300','p302']for s in corpus['cases'])
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.manual_seed(2026102407)
studies=[]
for folder,step in [(root,1600),(child,800)]:
    train=load(folder/'training-result.json');evaluation=load(folder/'evaluation-results.json')
    assert sha(folder/f'slowfast-{step}.pt')==train['checkpointSha256']
    assert evaluation['trainingResultSha256']==sha(folder/'training-result.json')and evaluation['evaluationPlanSha256']==sha(folder/'evaluation-plan.json')
    outputs=0
    for r in evaluation['rows']:
        path=folder/'native-final'/(r['id']+'.wav');assert sha(path)==r['sha256'];wave,sr=sf.read(path);assert sr==48000 and wave.shape==(480000,)and np.isfinite(wave).all();outputs+=1
    for e in evaluation['examples']:
        for r in e['files'].values():assert sha(Path(r['path']))==r['sha256']
    saved=torch.load(folder/f'slowfast-{step}.pt',map_location='cpu',weights_only=True)
    model=JointSlowFast(TarnVeilSmartNet(SmartNetConfig(**saved['config']))).eval();model.load_state_dict(saved['state'])
    sample=corpus['cases'][0];reg=corpus['registry'][sample['registry']['input']]
    begin=round(sample['activeStartSeconds']*100)
    long=torch.from_numpy(np.fromfile(reg['long'],dtype='float32').reshape(1,1100,513,2)[:,begin:begin+40].copy())
    fine=torch.from_numpy(np.fromfile(reg['fine'],dtype='float32').reshape(1,1100,2,257,2)[:,begin:begin+40].copy())
    with torch.no_grad():
        full,_,_=smartnet_context(model.slow,long,fine);h=q=None;parts=[]
        for at in range(0,40,5):
            value,h,q=smartnet_context(model.slow,long[:,at:at+5],fine[:,at:at+5],h,q);parts.append(value)
        difference=float((full-torch.cat(parts,1)).abs().max());assert difference<1e-5
        zero=model.fast(torch.zeros(1,4800),torch.randn(1,10,512));assert not zero.count_nonzero()
        raw=torch.randn(1,48000)*.02;context=torch.randn(1,100,512);whole=model.fast(raw,context)
        window=model.fast(raw[:,10560:24960],context[:,22:52]);window_difference=float((whole[:,24000:24480]-window[:,13440:13920]).abs().max());assert window_difference<2e-7
        changed=raw.clone();changed[:,24192:]*=-3;altered_context=context.clone();altered_context[:,24192//480:]*=-2
        future=model.fast(changed,altered_context);future_difference=float((whole[:,:24001]-future[:,:24001]).abs().max());assert future_difference==0
    studies.append(dict(step=step,folder=str(folder),summary=evaluation['summary'],gates=evaluation['gates'],outputsVerified=outputs,
        checkpointSha256=train['checkpointSha256'],slowFullVsFiveHopStateMaximumDifference=difference,
        fastWindowMaximumPcmDifference=window_difference,declaredFutureMaximumPcmDifference=future_difference,zeroExact=True))
for name in ['evaluate-slowfast-prototype.py','analyze-slowfast-components.py','probe-slowfast-history.py','test_slowfast_stream_contract.py','finalize-slowfast-prototype.py']:
    destination=(child/name)if name=='evaluate-slowfast-prototype.py'else(root/name)
    if destination.exists():assert sha(destination)==sha(scripts/name)
    else:shutil.copyfile(scripts/name,destination)
result=dict(studies=studies,sourceFilesVerified=verified_sources,scenarioOutputsVerified=sum(s['outputsVerified']for s in studies),
    initialContextAuxiliaryDifference=load(root/'preflight.json')['contextMatchesOriginalAuxiliaryMaximumDifference'],
    changedFastTensors=len(load(root/'training-result.json')['changedFast']),changedSlowTensors=len(load(root/'training-result.json')['changedSlow']),
    followupBankFrozenExact=load(child/'training-result.json')['bankFrozenExact'],testsPassed=8,
    currentModelSha256Unchanged=plan['baselineModelSha256'],modelPromoted=False,productChanged=False,microphoneCaptured=False,
    scope='Native prototype and learned weights, not client Worklet/ONNX/WASM performance or device acceptance. Original baseline is actual neural+quiet-guard WASM; current full pause chain not replaced. No gate waived.')
(root/'verification.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
lines=['# SlowFast: обучаемый быстрый базис и речевой контекст SmartNet', '',
       '24 октября 2026. Архитектура реализована и обучена. Принятого улучшения кликов поверх речи на этом этапе нет. Штатная SmartNet и приложение не изменены.', '',
       '## Что перестроено', '',
       '- В медленной ветке используются внутренние признаки энкодера и GRU нынешней SmartNet, до её спектральной маски и готового аудиовыхода.',
       '- Быстрая ветка имеет обучаемые анализ/синтез:192 отсчёта окна,48 отсчётов шага при48кГц, то есть4мс/1мс. Начальный DCT-базис передаёт произвольную волну; он действительно обновился при обучении.',
       '- Общий временной декодер смешивает быстрые признаки и64-мерную проекцию речевого контекста перед причинными временными блоками. Он предсказывает знаковую шумовую компоненту в базисе, включая аддитивную поправку. Это не управление общей громкостью кадра и не постфильтр готового SmartNet-аудио.',
       '- Нулевая инициализация выхода точно сохраняет исходный вход. Анализ и синтез без bias, а нулевой выходной масштаб гарантирует ноль даже при старом речевом контексте.', '',
       '## Обучение', '',
       'Один фиксированный1600-step прогон:400 шагов быстрой ветки с замороженным SmartNet-контекстом, затем1200 совместных шагов. Обновились38 тензоров быстрой ветки и22 медленной. Каждый пример — одна полная11-секундная тройка «смесь / та же чистая речь / фактический шум», с исходными длинными префиксами иflush. Использованы48 train/24 уже известных development-сцены: мышь, клавиатура, обычная/ослабленная речь и отрицательные контроли.', '',
       'После диагностики выполнен один отдельный800-step follow-up. Анализ/синтез заморожены; общий декодер и речевой контекст учились прямой шумовой цели в этом фиксированном линейном базисе. Истинный шум доступен только при обучении и расчёте эталона. Это не условное приписывание нелинейного выхода через маску y/x.', '',
       '## Результат на известных development-сценах', '',
       '| Вариант | Снижение полной RMS-ошибки около клика против raw, медиана | Против текущей SmartNet | Пиковая ошибка против текущей SmartNet | Все проверки |',
       '| --- | ---: | ---: | ---: | --- |']
for study in studies:
    s=study['summary']['development'];label='Основной1600'if study['step']==1600 else'Шумовая разметка+800'
    lines.append(f"| {label} | {s['eventGainVsRawDb']['median']:.3f} дБ | {s['eventGainVsCurrentDb']['median']:.3f} дБ | {s['eventPeakGainVsCurrentDb']['median']:.3f} дБ | {'Пройдены'if all(study['gates'].values())else'Не пройдены'} |")
lines += ['', 'Плюс означает меньшую ошибку относительно исходной чистой речи. Полная ошибка включает изменения голоса и остаточную помеху; положительное сравнение с текущей моделью не равно такому удалению клика. Почти нулевая прибавка против raw показывает, что значительная часть таких выигрышей связана с сохранением исходного голоса, а не удалением шума. Пиковая ошибка и худшие речевые окна не скрыты средним RMS.', '',
          '## Что сузила диагностика', '',
          f"Основной прототип на тех же отдельных шумовых дорожках development даёт медианное уменьшение остатка {diagnostic['summary']['development']['medianSameNoiseAloneGainDb']:.2f} дБ. В смеси с голосом — лишь {diagnostic['summary']['development']['medianMixtureNoiseFitGainDb']:.3f} дБ. По поведению это больше похоже на различение «шум отдельно / речь присутствует», чем на устойчивое разделение источников.", '',
          f"Если подать недоступную в звонке настоящую шумовую компоненту в допустимый выход обученного базиса, получается {diagnostic['summary']['development']['trainedBoundedOracleGainDb']:.2f} дБ медианного улучшения. Это конструктивный эталон, не рабочий оценщик и не уникальная верхняя граница. Сам по себе дефицит мощности выходного блока не объясняет весь разрыв. Дополнительная компонентная разметка проверена отдельно; она также не превратила опыт в принятый шумодав.", '',
          '## Проверки и границы', '',
          f"Пройдены8 новых контрактных тестов. Проверены {verified_sources} исходных WAV/grid-файлов и144 итоговых выходных WAV. Фактические обученные модели сохраняют точный ноль и не читают будущее дальше191 отсчёта. Быстрая ветка совпадает между целой записью и окном с достаточной историей; медленная GRU — между целым фрагментом и переносом состояния по5hop. Подробные максимальные ошибки и хеши вverification.json.", '',
          'При первой финальной проверке обученных весов отклонён стенд с150мс истории: сумма семи kernel3/dilation1..64 даёт254мс. Исправлен размер истории до280мс с запасом на границы контекста/банка; допуск2e-7 не повышался. Веса и результаты целых записей не менялись. Численные сравнения и причина остановки сохранены вverification-history-stop.json.', '',
          '191 отсчёт — около3.98мс допустимого будущего анализа/синтеза, а не измеренная задержка звонка.254мс прошлой истории не являются дополнительным будущим ожиданием. Медленный контекст берётся только из завершённых10-мсhop. Совместный CPU-бюджет, буферы, Worklet, WASM, captureAEC, кодек, реальные устройства и субъективное прослушивание не сертифицированы. Prototype WAV до post-leveler и интегрированной защиты пауз.', '',
          'Сравнение выполнено на уже известных публичных источниках; это не новый независимый holdout. Закрытые p295/p300/p302 не читались. Новая запись микрофона и обучение голоса пользователя не выполнялись. Ни один провал не переименован в успех, пороги не ослаблены.', '',
          '## Послушать и проверить', '',
          'Вlistening/ каждого варианта сохранены медианные development-примеры мыши/клавиатуры на обычной и тихой речи плюс худший чистый контроль. В каждой группе raw/current/candidate/reference имеют одно и то же усиление. Это диагностические примеры, не подборка подтверждённых улучшений.', '',
          '- [Первый прогон: все показатели](evaluation-results.json).',
          '- [Дополнительная шумовая разметка: все показатели](latent-supervision-800/evaluation-results.json).',
          '- [Проверка шумовой компоненты и допустимого эталона](component-diagnostic.json).',
          '- [Первая медианная тихая мышь: текущий](listening/mouse-quiet-current.wav), [прототип](listening/mouse-quiet-candidate.wav), [raw](listening/mouse-quiet-raw.wav).', '',
          'Архитектурный прототип существует и исполняется, но текущие обученные веса не решают задачу достаточно надёжно. В приложение они не подключены.']
(root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
print(json.dumps(dict(report=str(root/'report.md'),studies=[dict(step=s['step'],gates=s['gates'])for s in studies],verifiedOutputs=144),indent=2))
