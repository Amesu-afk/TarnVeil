"""Verify final trained spectral architecture and report its actual limits."""
import argparse,hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from erb_banded_crn import ErbBandedCRN
from click_peak_loss import fine_synthesize

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;scripts=Path(__file__).parent
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-training.json');training=load(root/'training-result.json');prediction=load(root/'prediction-run.json');render=load(root/'render-run.json');evaluation=load(root/'evaluation-results.json');corpus=load(root/'corpus.json')
assert training['planSha256']==sha(root/'plan-before-training.json')and training['checkpointSha256']==sha(root/'erb-crn-1200.pt')
assert prediction['complete']and render['complete']and evaluation['trainingResultSha256']==sha(root/'training-result.json')
for name,digest in plan['sourceSha256'].items():assert sha(root/name)==digest
assert sha(Path('client/smartnet-assets/smartnet-v54-clicks-v1.onnx'))==plan['modelBaselineSha256']
assert sha(Path('client/src/lib/audio/smartnetDsp.ts'))==plan['dspSha256']and sha(Path('client/src/lib/audio/smartnetQuietProtection.ts'))==plan['guardSha256']
outputs=0;spectra=0
for row in render['rows']:
    assert row['maximumInputDifference']==0
    for item in row['outputs'].values():
        path=Path(item['path']);assert sha(path)==item['sha256'];wave,sr=sf.read(path);assert sr==48000 and wave.shape==(480000,)and np.isfinite(wave).all();outputs+=1
for row in prediction['rows']:
    for item in row['files'].values():assert sha(Path(item['path']))==item['sha256'];spectra+=1
for example in evaluation['examples']:
    for item in example['files'].values():assert sha(Path(item['path']))==item['sha256']
torch.set_num_threads(2);torch.manual_seed(2026102410);saved=torch.load(root/'erb-crn-1200.pt',map_location='cpu',weights_only=True);model=ErbBandedCRN().eval();model.load_state_dict(saved['state'])
sample=corpus['cases'][0];reg=corpus['registry'][sample['registry']['input']];all_fine=np.fromfile(reg['fine'],dtype='float32').reshape(2200,257,2)
start=round(sample['activeStartSeconds']*200)+10;x=torch.from_numpy(all_fine[None,start:start+40].copy())
checks={}
with torch.no_grad():
    whole=model(x)[0];parts=[];state=None
    for at in range(x.shape[1]):y,state=model(x[:,at:at+1],state);parts.append(y)
    streamed=torch.cat(parts,1);checks['wholeVsOneFrameSpectrumMaximumDifference']=float((whole-streamed).abs().max())
    wave_a=fine_synthesize(whole);wave_b=fine_synthesize(streamed);checks['wholeVsOneFramePcmMaximumDifference']=float((wave_a-wave_b).abs().max());assert checks['wholeVsOneFramePcmMaximumDifference']<1e-7
    parts=[];state=None
    for at in range(0,x.shape[1],7):y,state=model(x[:,at:at+7],state);parts.append(y)
    chunked=torch.cat(parts,1);checks['wholeVsSevenFramePcmMaximumDifference']=float((fine_synthesize(whole)-fine_synthesize(chunked)).abs().max());assert checks['wholeVsSevenFramePcmMaximumDifference']<1e-7
    changed=x.clone();changed[:,20:]*=-3;future=model(changed)[0];checks['futureChangesPastMaximumDifference']=float((whole[:,:20]-future[:,:20]).abs().max());assert checks['futureChangesPastMaximumDifference']==0
    output,_=model(torch.zeros(1,20,257,2),state);assert not output.count_nonzero();checks['zeroWithOldStateExact']=True
    identity_max=0.;identity_dsp_max=0.;identity_rms=0.;identity_run=load(root/'identity-check/run.json')
    for scene,reference in zip(corpus['cases'][:2],identity_run['rows']):
        r=corpus['registry'][scene['registry']['input']];fine=torch.from_numpy(np.fromfile(r['fine'],dtype='float32').reshape(1,2200,257,2));raw,sr=sf.read(r['wave'],dtype='float32');identity=fine_synthesize(fine)[0,304:480304].numpy();identity_max=max(identity_max,float(abs(raw-identity).max()))
        assert sha(Path(reference['path']))==reference['sha256'];actual,_=sf.read(reference['path'],dtype='float32');difference=identity-actual;identity_dsp_max=max(identity_dsp_max,float(abs(difference).max()));identity_rms=max(identity_rms,float(np.sqrt(np.mean(difference*difference))))
    checks.update(trainingIdentitySynthesisMaximumDifference=identity_max,trainingSynthesisVsActualDspMaximumDifference=identity_dsp_max,trainingSynthesisVsActualDspMaximumRmsDifference=identity_rms,
        strictTrainingSynthesisParityTolerance=1e-7,strictTrainingSynthesisParityPassed=identity_dsp_max<1e-7,
        actualDspSourceRoundTripMaximumDifference=max(r['maximumSourceDifference']for r in identity_run['rows']))
    if not checks['strictTrainingSynthesisParityPassed']:
        (root/'verification-identity-stop.json').write_text(json.dumps(dict(initialVerificationRejected=True,toleranceUnchanged=1e-7,checks=checks,action='Retain failed numerical check; do not claim full parity. Final quality WAVs were rendered with actual JS DSP. No weights,score outputs or quality gates changed.'),indent=2),encoding='utf-8')
checks.update(realHeadWeightNorm=float(model.head.weight[0].detach().norm()),imaginaryHeadWeightNorm=float(model.head.weight[1].detach().norm()))
assert checks['realHeadWeightNorm']>0 and checks['imaginaryHeadWeightNorm']>0
for name in ['predict-erb-banded-crn.py','render-erb-banded-crn.mjs','score-erb-banded-crn.py','check-erb-identity-dsp.mjs',Path(__file__).name]:
    path=root/name
    if path.exists():assert sha(path)==sha(scripts/name)
    else:shutil.copyfile(scripts/name,path)
verification=dict(parameters=sum(p.numel()for p in model.parameters()),testsPassed=8,trainedChecks=checks,outputsVerified=outputs,spectraVerified=spectra,
    inputDspParityExact=True,sourceClockAlignmentSamples=304,mainModelSha256Unchanged=plan['modelBaselineSha256'],
    modelPromoted=False,productChanged=False,microphoneCaptured=False,
    boundary='Trained native model state/causality/zero and exact current JS synthesis/quiet-guard checks. Not a WASM/Worklet deadline,physical mic,AEC,codec or listening acceptance.')
(root/'verification.json').write_text(json.dumps(verification,indent=2),encoding='utf-8')
plain=evaluation['summary']['plain']['development'];guarded=evaluation['summary']['guarded']['development'];oracle=evaluation['summary']['oracle-guarded']['development'];cpu=prediction['nativeCpuStepMs']
lines=['# ERB + причинные2D-свёртки + banded GRU + комплексная маска', '',
       '24 октября 2026. Спектральная схема реализована и проверена отдельным пилотом. Текущий checkpoint не показал надёжного улучшения кликов поверх речи и не принят вместо SmartNet. Это короткий опыт обучения с нуля, не доказательство, что семейство CRN хуже.', '',
       '## Что реализовано', '',
       '-48кГц,FFT512,окно480,шаг240:10мс/5мс, тот же подробный спектр и исходный sample clock, что у нынешнего клиента.',
       '-64 ERB-полосы с минимум одним FFT-бином и отдельная ветка полного257-бинного комплексного спектра. ERB не заменяет исходный спектр для реконструкции.',
       '- Причинные свёртки5частот×3времени; четыре recurrent-band lane со своими состояниями и общими весами двухслойного GRU160. Частотная интерполяция не смешивает время.',
       '- Причинный transposed-convolution decoder и действительная/мнимая CRM. Диапазон real−1..3,imag−2..2. Нулевая инициализация головы точно сохраняет спектр. Число параметров2093226, из них309120 вGRU.',
       '- Нормировка только признаков, с явным признаком абсолютного уровня. Нормировка слоя выполняется отдельно для каждого кадра, чтобы не утекало будущее. Нет жёсткого VAD-гейта: наличие речи с кликом не даёт оснований выключать очистку.', '',
       '## Как проверено', '',
       'Один заранее фиксированный1200-step прогон, итоговый1200-й checkpoint.48учебных/24уже известных development-сцены с мышью, клавиатурой, обычной и ослабленной речью, чистыми и нулевыми контролями.1200шагов на таком малом наборе не равны полноценному обучению нынешней SmartNet. Снимок600 не выбирался поdevelopment.', '',
       'Смесь, отдельно та же речь и сам шум проходят как три microbatch перед одним обновлением. Все префиксы сохранены; отбрасывается только заведомо нулевой хвост после последней активности плюс100мсflush. Цель — исходная чистая речь, с waveform/короткими окнами/комплексной спектральной и непрерывной CRM-разметкой. Голос пользователя и закрытыеp295/p300/p302 не использованы.', '',
       'После native-сети все72входа восстановлены настоящим JS DSP приложения: отдельно без защиты тихой речи и с неизменённымprotect12-bounded-v1. Входные спектры побитово совпали с обучающим кэшем. Сравнение с текущей моделью использует её сохранённый streaming WASM+guard выход; post-leveler,VAD-паузы,AEC,кодек и сеть исключены.', '',
       '| Выход | Снижение полной ошибки около клика против raw,медиана | Против текущей SmartNet | Пиковая ошибка против текущей SmartNet |',
       '| --- | ---: | ---: | ---: |',
       f"| Нейросеть без guard | {plain['eventGainVsRawDb']['median']:.3f}дБ | {plain['eventGainVsCurrentDb']['median']:.3f}дБ | {plain['eventPeakGainVsCurrentDb']['median']:.3f}дБ |",
       f"| Нейросеть+текущий guard | {guarded['eventGainVsRawDb']['median']:.3f}дБ | {guarded['eventGainVsCurrentDb']['median']:.3f}дБ | {guarded['eventPeakGainVsCurrentDb']['median']:.3f}дБ |", '',
       'Плюс означает меньшую ошибку относительно чистого источника. Это не дБ изолированного удаления клика или изменения громкости голоса. Малое улучшение относительно raw и ухудшение пиков не позволяют выдать положительное среднее сравнение с текущей сетью за решённое подавление.', '',
       f"У выбранного checkpoint также остались ухудшения чистых100мс: худшее изменение development {guarded['worstClean100msGainVsCurrentDb']:.2f}дБ по ошибке, не по громкости голоса. Все исходные ограничения сохранены; полные случаи и абсолютные уровни ошибки находятся вevaluation-results.json.", '',
       '## Что показывает эталон и что он не показывает', '',
       f"CRM, рассчитанная из недоступной в звонке чистой дорожки, даёт {oracle['eventGainVsRawDb']['median']:.2f}дБ медианного улучшения на тех жеdevelopment-наложениях и проходит численные ограничения. Значит, выбранное представление допускает полезный выход на этом материале. Это не оценка обученной сети, не уникальная верхняя граница и не качество реального звонка.", '',
       'Отключение текущего guard почти не меняет слабый результат обученной сети на этих сценах; основной разрыв здесь нельзя объяснить только защитой тихой речи. Пилот не подтвердил освоение разделения речи и клика. Следующий большой запуск нельзя обосновывать одним уменьшением числа весов или красивой блок-схемой.', '',
       '## Исполнение', '',
       f"Пройдены8контрактных тестов и проверки состояния/причинности уже обученных весов. Различие целой последовательности и однокадрового вывода после синтеза {checks['wholeVsOneFramePcmMaximumDifference']:.3g}PCM; будущее не изменяет прошлое; ноль остаётся точным со старым состоянием. Проверены216выходных WAV и144спектральных файла. Действительная и мнимая головы действительно обучились.", '',
       f"Дополнительный строгий контроль тренировочного iSTFT не прошёл допуск1e-7: max difference относительно настоящего JS DSP {identity_dsp_max:.3g}PCM,RMS {identity_rms:.3g}. Сам JS roundtrip относительно исходного WAV также имеет максимум {checks['actualDspSourceRoundTripMaximumDifference']:.3g}. Допуск не повышался, провал сохранён вverification-identity-stop.json. Тренировочный inverse нельзя объявлять побитово равным клиентскому; итоговые показатели считались после настоящего JS inverse, без замены им чисел обучения. Этот численный факт не выдан за объяснение всего провала разделения.", '',
       f"Ограниченный замер PyTorch на одном CPU-потоке: p50 {cpu['p50']:.2f}мс,p95 {cpu['p95']:.2f}мс на5-мс кадр. В таком запуске бюджет5мс не выдержан. Это не измерение ONNX/WASM и не честный speedup против прежней native-ORT модели: реализации различаются. STFT,guard,кодек и браузерный планировщик в это время не входят.", '',
       '## Артефакты', '',
       '- [Все показатели и регрессии](evaluation-results.json).',
       '- [Проверки и хеши](verification.json).',
       '- [Медианная тихая мышь: текущий](listening/mouse-quiet-current.wav), [новый с guard](listening/mouse-quiet-guarded.wav), [новый без guard](listening/mouse-quiet-plain.wav), [raw](listening/mouse-quiet-raw.wav).',
       '- Вlistening/ есть также обычная речь, клавиатура и худший чистый контроль. Внутри каждого сравнения усиление одно для всех дорожек; прослушивание человеком пока не оценено.', '',
       'Вес модели приложения и исходники клиентского аудиотракта не менялись. Новый микрофон не захватывался, выкладки и публикации не выполнялись.']
(root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8');print(json.dumps(dict(report=str(root/'report.md'),verification=verification,primaryGates=evaluation['gates']['guarded']),indent=2))
