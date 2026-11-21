"""Freeze recipe experiment, source splits, compute gains and quality failures."""
import argparse,hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from erb_core_model import ErbCoreCRN
from voice_source_contract import reject_overlap,canonical_family
from click_peak_loss import fine_synthesize

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;child=root/'calibrated-gain';scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-training.json');training=load(root/'training-result.json');sources=load(root/'training-sources.json');corpus=load(root/'corpus.json');groups=load(root/'grouped-results.json');calgroups=load(child/'grouped-results.json');calibration=load(child/'calibration-result.json');preflight=load(root/'preflight.json');prediction=load(root/'prediction-run.json')
assert training['planSha256']==sha(root/'plan-before-training.json')and training['checkpointSha256']==sha(root/'erb-core-8000.pt')
for name,digest in plan['sourceSha256'].items():assert sha(root/name)==digest
assert preflight['trainerSha256']==sha(root/'train-erb-core-recipe.py')
assert training['speechFilesSeen']==369 and training['noiseFilesSeen']==127
reject_overlap(sources['noise'],sources['validation']['noise']);assert not{r['speaker']for r in sources['speech']}&{r['speaker']for r in sources['validation']['speech']}
assert sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx'))==plan['baselineModelSha256']
assert sha(Path('client/src/lib/audio/smartnetDsp.ts'))==plan['dspSha256']and sha(Path('client/src/lib/audio/smartnetQuietProtection.ts'))==plan['guardSha256']
train_hashes={r['sha256']for r in sources['speech']};assert all(r['sha256']in train_hashes for r in load(child/'calibration-plan-before-fit.json')['speechSources'])
assert calibration['parentTrainingResultSha256']==sha(root/'training-result.json')and calibration['neuralWeightsUnchanged']
outputs=spectral_files=0
for folder in [root,child]:
    render=load(folder/'render-run.json');assert render['complete']and len(render['rows'])==96
    for row in render['rows']:
        assert row['maximumInputDifference']==0
        for item in row['outputs'].values():
            path=Path(item['path']);assert sha(path)==item['sha256'];y,sr=sf.read(path);assert sr==48000 and y.shape==(480000,)and np.isfinite(y).all();outputs+=1
    grouped=load(folder/'grouped-results.json');assert grouped['evaluationResultsSha256']==sha(folder/'evaluation-results.json')
    for e in grouped['examples']:
        for item in e['files'].values():assert sha(Path(item['path']))==item['sha256']
for row in prediction['rows']:
    for item in row['files'].values():assert sha(Path(item['path']))==item['sha256'];spectral_files+=1
torch.set_num_threads(2);torch.manual_seed(2026102416);model=ErbCoreCRN().eval();model.load_state_dict(torch.load(root/'erb-core-8000.pt',map_location='cpu',weights_only=True)['state'])
sample=next(s for s in corpus['cases']if s['evaluationGroup']=='new24'and s['kind']=='mixture');reg=corpus['registry'][sample['registry']['input']];fine=np.fromfile(reg['fine'],dtype='float32').reshape(2200,257,2);at=round(sample['activeStartSeconds']*200)+10;x=torch.from_numpy(fine[None,at:at+40].copy());checks={}
with torch.no_grad():
    full=model(x)[0];state=None;parts=[]
    for i in range(40):y,state=model(x[:,i:i+1],state);parts.append(y)
    streamed=torch.cat(parts,1);checks['streamingSpectrumMaximumDifference']=float((full-streamed).abs().max());checks['streamingPcmMaximumDifference']=float((fine_synthesize(full)-fine_synthesize(streamed)).abs().max());assert checks['streamingPcmMaximumDifference']<1e-7
    future=x.clone();future[:,20:]*=-3;checks['futureChangesPastMaximumDifference']=float((full[:,:20]-model(future)[0][:,:20]).abs().max());assert checks['futureChangesPastMaximumDifference']==0
    zero,_=model(torch.zeros_like(x),state);assert not zero.count_nonzero();checks['zeroWithOldStateExact']=True
    seen=[];hooks=[m.register_forward_pre_hook(lambda _m,args:seen.append(args[0].shape[2]))for m in list(model.encoder)+list(model.decoder)];model(x)
    for hook in hooks:hook.remove()
    checks['maximumHeavyCoreFrequencyBins']=max(seen);assert max(seen)<=64
    checks['fullSpectrumLayersPointwiseOnly']=all(m.kernel_size==(1,1)for m in model.fine_head if isinstance(m,torch.nn.Conv2d));assert checks['fullSpectrumLayersPointwiseOnly']
    # Retain the old strict numerical diagnostic instead of claiming bit parity.
    identity_root=root.parent/'voice-erb-banded-crn-20261024/identity-check';reference=load(identity_root/'run.json');maximum=0.;rms=0.
    for scene,item in zip(corpus['cases'][:2],reference['rows']):
        r=corpus['registry'][scene['registry']['input']];v=torch.from_numpy(np.fromfile(r['fine'],dtype='float32').reshape(1,2200,257,2));actual,_=sf.read(item['path'],dtype='float32');difference=fine_synthesize(v)[0,304:480304].numpy()-actual;maximum=max(maximum,float(abs(difference).max()));rms=max(rms,float(np.sqrt(np.mean(difference*difference))))
    checks.update(trainingSynthesisVsDspMaximumDifference=maximum,trainingSynthesisVsDspRmsDifference=rms,strictTrainingSynthesisParityTolerance=1e-7,strictTrainingSynthesisParityPassed=maximum<1e-7)
# Preserve the exact scorer versions already bound to both result hashes.
assert sha(root/'score-erb-core-recipe.py')==load(root/'recipe-score-wrapper-plan.json')['wrapperSha256']
old_group_expected=groups['sourceSha256'];current_group=(scripts/'group-erb-core-results.py').read_text(encoding='utf-8')
block="if(root/'calibration-result.json').exists():\n    output['calibrationDecisionUsesKnownDevelopment']=True;output['boundary']+=' One scalar fitted on training-only clean speech; calibration decision follows the original validation,so this is reused development.'\n"
old_group=current_group.replace(block,'').encode('utf-8');assert hashlib.sha256(old_group).hexdigest()==old_group_expected
(root/'group-erb-core-results.py').write_bytes(old_group)
for name in ['score-erb-core-recipe.py','group-erb-core-results.py']:shutil.copyfile(scripts/name,child/name)
for name in ['check-erb-core-sampler.py','freeze-erb-core-preparation.py','prepare-erb-core-evaluation.mjs','predict-erb-core-recipe.py','render-erb-core-recipe.mjs','calibrate-erb-core-gain.py',Path(__file__).name]:
    path=root/name
    if path.exists():assert sha(path)==sha(scripts/name)
    else:shutil.copyfile(scripts/name,path)
verification=dict(parameters=sum(p.numel()for p in model.parameters()),modelContractsPassed=6,trainedChecks=checks,
    scenarioOutputReferencesVerified=outputs,networkSpectrumFilesVerified=spectral_files,seenTrainingSpeechFiles=369,seenTrainingNoiseFiles=127,
    trainingSpeakers=len({r['speaker']for r in sources['speech']}),validationSpeakers=len({r['speaker']for r in sources['validation']['speech']}),trainingNoiseFamilies=len({canonical_family(r)for r in sources['noise']}),validationNoiseFamilies=len({canonical_family(r)for r in sources['validation']['noise']}),
    calibrationGain=calibration['gamma'],calibrationGainDb=calibration['gainDb'],calibrationTrainingClips=72,
    currentModelSha256Unchanged=plan['baselineModelSha256'],newValidationAllGatesPassedBeforeCalibration=groups['newValidationAllGatesPassed'],reusedDevelopmentAllGatesPassedAfterCalibration=calgroups['newValidationAllGatesPassed'],
    modelPromoted=False,productChanged=False,microphoneCaptured=False)
(root/'verification.json').write_text(json.dumps(verification,indent=2),encoding='utf-8')
before=groups['summary']['guarded']['new24'];after=calgroups['summary']['guarded']['new24'];cpu=prediction['nativeCpuStepMs'];same=preflight['cpuSameBackend']
lines=['# ERB-core: сжатое ядро, SI-SDR и асимметричный спектральный loss×5', '',
       '24 октября 2026. Более точный вариант предложенного рецепта реализован и прошёл один расширенный8000-step прогон. Вычислительная стоимость уменьшилась. Надёжное удаление кликов поверх речи не получено; модель не принята для замены текущей SmartNet.', '',
       '## Исправление архитектуры', '',
       'Тяжёлая сеть теперь работает только в64ERB-полосах. Полный257-бинный комплексный STFT проходит к реконструкции как сигнал. На нём есть лишь дешёвая общая1×1голова13→16→2,без второго частотно-временного энкодера. Четыре независимых частотных recurrent-lane используют общие веса двухслойного GRU192. Модель содержит1784212параметров.', '',
       'Выход — полная действительная/мнимая комплексная маска. SI-SDR и асимметричный compressed-spectrum loss действительно включены. Множитель5 применяется к ошибке недооценки спектра,а не превращается в25при возведении разности в квадрат. На тишине SI-SDR не вычисляется: шумовые примеры имеют отдельный energy loss. Есть отдельный контроль абсолютного уровня речи. Жёсткий VAD-гейт не использован: он не решает наложение клика на речь.', '',
       '## Данные и обучение', '',
       'Использованы все369публичных речевых файлов36дикторов и127записей мыши/клавиатуры:34.46мин речи и29.14мин шума. Это не часы уникальных записей кликов. Генератор создавал новые смеси,парную чистую речь иnoise-only,с независимыми уровнями нормальной/тихой речи и кликов. Часть пиков помещалась на активную речь. Короткие нулевые отрезки не нормировались как клики; правки самплера и первоначальный план сохранены до первого шага обучения.', '',
       'Каждый20-й шаг включает0.1/1/3/6с нулевого префикса без сброса перед словом.8000-йcheckpoint выбран заранее;2000/4000сохранены,но по проверочным результатам не выбирались. Все369/127источников реально использованы. Коэффициенты loss заданы до обучения и не объявляются универсальными.', '',
       'До обучения заморожены24новые смеси/контроля с8отдельными проверочными дикторами и отдельными семействами шума для этого запуска. Ещё72старые сцены служат проверкой преемственности. Исходные пулы уже участвовали в прошлых исследованиях; это не полностью неизвестные всей истории устройства или корпуса. Закрытыеp295/p300/p302 не читались.', '',
       '## Вычислительная стоимость', '',
       f"Однопоточный PyTorch,одинаковый вход и перенос состояния до обучения: прежний тяжёлый спектральный прототип p95 {same['old-heavy-full-spectrum']['p95']:.2f}мс,новое ERB-ядро {same['new-erb-core']['p95']:.2f}мс на5-мс кадр. После обучения у новой модели p95 {cpu['p95']:.2f}мс. Это модель без STFT/guard/кодека/Worker/WASM; сравнение не является speedup всего звонка или сравнением с production-native-ORT.", '',
       '## Проверка качества и уровня', '',
       f"Обнаружен общий сдвиг уровня. На72чистых учебных клипах36учебных дикторов рассчитана ровно одна поправкаγ={calibration['gamma']:.8f} ({calibration['gainDb']:.3f}дБ). Она одинаково применяется ко всем выходам; нейросетевые веса не менялись. Проверочные входы,цели иметрики в расчётγ не поступали. Однако решение проверить калибровку принято после первого просмотра validation,поэтому её повторная оценка — development,не новая независимая приёмка.", '',
       '| Выход на new24 | Полная ошибка около клика против raw,медиана | Против текущей нейросети+guard | Пиковая ошибка против текущей |',
       '| --- | ---: | ---: | ---: |',
       f"| Исходные веса | {before['eventGainVsRawDb']['median']:.3f}дБ | {before['eventGainVsCurrentDb']['median']:.3f}дБ | {before['eventPeakGainVsCurrentDb']['median']:.3f}дБ |",
       f"| Те же веса+общийγ | {after['eventGainVsRawDb']['median']:.3f}дБ | {after['eventGainVsCurrentDb']['median']:.3f}дБ | {after['eventPeakGainVsCurrentDb']['median']:.3f}дБ |", '',
       'Плюс означает меньшую ошибку относительно известной чистой речи. Это не дБ изолированного удаления клика. После коррекции уровня проходят численные проверки чистой речи,но ошибка в области кликов относительно raw почти не уменьшается. Положительный RMS против старой сети нельзя выдавать за15дБ подавления мыши: он во многом отражает сохранение речи. Пики,худшие окна итихие смеси по-прежнему имеют регрессии. Ни один исходный порог не ослаблен.', '',
       '## Воспроизводимость и границы', '',
       f"Пройдены6новых контрактных тестов: максимум64полосы у тяжёлых блоков,точная identity-инициализация,ноль со старым состоянием,причинность,потоковый перенос,asym×5 и корректные loss на тишине/уровне. У обученных весов whole-vs-stream максимум {checks['streamingPcmMaximumDifference']:.3g}PCM;будущее не меняет прошлое. Источники разделены на{verification['trainingNoiseFamilies']}/{verification['validationNoiseFamilies']}семейств шума для данного запуска. Проверены576ссылок на выходные WAV и192файла сетевых спектров.", '',
       f"Тренировочный differentiable iSTFT не объявляется побитово равным клиентскому: сохранён строгий контроль1e-7,известный max difference {checks['trainingSynthesisVsDspMaximumDifference']:.3g}PCM,RMS {checks['trainingSynthesisVsDspRmsDifference']:.3g};он не прошёл. Это не переименовано в успех. Все итоговые сравнения считались после настоящего JS DSP,с фиксированной304-sample привязкой; входные спектры96сцен совпали точно. Никакой подгонки задержки по чистому эталону нет.", '',
       'В интерфейс звонка модель не подключалась. Браузерный/ONNX/WASM deadline,акустический AEC,устройства,естественный шёпот и субъективное прослушивание не сертифицированы. Исходная модель приложения сохранилаSHA-256. Нового микрофонного захвата,персонального обучения или выкладки не было.', '',
       '## Материалы', '',
       '- [Новые и старые группы отдельно](grouped-results.json).',
       '- [Те же группы после общего учебногоγ](calibrated-gain/grouped-results.json).',
       '- [Проверки](verification.json),[данные калибровки](calibrated-gain/calibration-result.json).',
       '- Новая тихая мышь:[текущий](calibrated-gain/listening-new24/mouse-quiet-current.wav),[новое ядро](calibrated-gain/listening-new24/mouse-quiet-guarded.wav),[raw](calibrated-gain/listening-new24/mouse-quiet-raw.wav).',
       '- Новая тихая клавиатура:[текущий](calibrated-gain/listening-new24/keyboard-quiet-current.wav),[новое ядро](calibrated-gain/listening-new24/keyboard-quiet-guarded.wav),[raw](calibrated-gain/listening-new24/keyboard-quiet-raw.wav).', '',
       'Во всех группах используется одно усиление воспроизведения,общийγ является явной частью проверяемой модели,не отдельной нормировкой дорожек. Примеры выбраны фиксированным медианным правилом,а не как самые удачные.']
(root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8');print(json.dumps(dict(report=str(root/'report.md'),verification=verification),indent=2))
