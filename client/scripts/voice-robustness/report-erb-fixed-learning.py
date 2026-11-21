"""Post-run readable diagnostics,retaining every frozen measurement and gate."""
import argparse
import json
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

from erb_expanded_training import context_prediction, make_model, save_json, sha


def main():
    p=argparse.ArgumentParser()
    p.add_argument('output',type=Path)
    args=p.parse_args(); root=args.output
    load=lambda path:json.loads(Path(path).read_text(encoding='utf-8'))
    result=load(root/'fixed-learning-results.json')
    status=load(root/'study-status.json')
    assert status['complete'] and status['optimizerStep']==1000
    plan=load(root/'plan-before-training.json')
    assert sha(root/'checkpoint-1000.pt')==result['checkpointSha256']
    assert sha(root/'fixed-batches.npz')==plan['fixedBatchesSha256']
    initial={r['id']:r for r in result['initial']['rows']}
    final=result['final']['rows']
    lines=['# Разбор фиксированного обучения', '',
        'Этот отчёт составлен после завершения опыта. Исходный план,результаты и пороги '
        'сохранены без изменений. Все32 смеси использованы в обучении;обобщение не измерялось.', '',
        '| Шаг | Медиана ошибки событий против raw | Мышь | Клавиатура | Худший чистый100мс NMSE |',
        '|---|---:|---:|---:|---:|']
    for step in plan['snapshots']:
        s=load(root/f'evaluation-{step}.json')['summary']
        lines.append(f"| {step} | {s['eventErrorMedianDb']:.3f} | {s['familyMedianDb']['mouse']:.3f} | "
            f"{s['familyMedianDb']['keyboard']:.3f} | {s['worstCleanActive100msNmseDb']:.3f} |")
    lines+=['','Все значения в дБ. Выигрыш полной ошибки включает изменения речи и остаточный шум; '
        'он не равен изолированному подавлению клика. Чистый NMSE — ошибка относительно цели,не громкость.', '',
        '| Тип шума | Начальная медиана пиковой ошибки против raw | Итоговая медиана | ИтоговыйP10 |',
        '|---|---:|---:|---:|']
    for family in ['mouse','keyboard']:
        rows=[v for v in final if v['family']==family]
        old=[initial[v['id']]['eventPeakErrorGainVsRawDb']for v in rows]
        now=[v['eventPeakErrorGainVsRawDb']for v in rows]
        lines.append(f'| {family} | {np.median(old):.3f} | {np.median(now):.3f} | {np.percentile(now,10):.3f} |')
    weak=[r for r in final if r['eventErrorGainVsRawDb']<.5]
    lines+=['',f'После опыта у {len(weak)} из32смесей выигрыш ошибки события менее0,5дБ. '
        'Это описательный срез после опыта,не новый критерий принятия.', '',
        '| Самые слабые примеры | Тип | Уровень речи | Старт | Финал |', '|---|---|---|---:|---:|']
    for r in sorted(final,key=lambda v:v['eventErrorGainVsRawDb'])[:6]:
        lines.append(f"| {r['id']} | {r['family']} | {r['level']} | "
            f"{initial[r['id']]['eventErrorGainVsRawDb']:.3f} | {r['eventErrorGainVsRawDb']:.3f} |")
    audits=[load(root/f'gradient-audit-{name}.json')for name in ['initial','final']]
    lines+=['','| Часть loss | Норма градиента на старте | В конце | Косинус с event на старте | В конце |',
        '|---|---:|---:|---:|---:|']
    for term in audits[0]['weightedGradientNorms']:
        cos=[a['eventGradientCosines'][term]for a in audits]
        fmt=lambda v:'undefined'if v is None else f'{v:.4f}'
        lines.append(f"| {term} | {audits[0]['weightedGradientNorms'][term]:.4f} | "
            f"{audits[1]['weightedGradientNorms'][term]:.4f} | {fmt(cos[0])} | {fmt(cos[1])} |")
    lines+=['','Градиенты уже умножены на прежние веса loss и усреднены по всем8пакетам. '
        'Положительный косинус означает согласование локальных направлений уменьшения потерь. '
        'Отрицательный — локальный конфликт. Это не направление шага Adam и не доказательство '
        'единственной причины провала большого опыта.', '',
        'На этом тесте одновременно изменились состав данных,предыстория и LR относительно большого '
        'прогона. Выучивание фиксированного набора подтверждает работоспособность обучения в данном '
        'режиме;по нему нельзя приписать результат только LR или только обобщению.', '',
        'Проверки предыстории0/6с относятся к тем же оптимизированным примерам. Все исходные '
        'диагностические флаги находятся в fixed-learning-results.json.', '',
        'Дополнительные аудиопримеры ниже выбраны как самый слабый итоговый пример каждого типа '
        'шума. Это постфактум выбранные обучающие примеры,не независимая оценка. В каждом наборе '
        'применены одно время и один общий коэффициент усиления. Initial — исследовательская '
        'стартовая модель,не модель приложения.']
    # Import from the frozen model dependencies;assert their hashes before inference.
    for name in ['erb_expanded_training.py','erb_core_model.py','erb_banded_crn.py',
                 'erb_phase_context_model.py','erb_recipe_losses.py','click_peak_loss.py']:
        assert sha(Path(__file__).parent/name)==plan['sourceSha256'][name],name
    torch.set_num_threads(2)
    torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
    model=make_model(plan).cuda().eval()
    model.load_state_dict(torch.load(root/'checkpoint-1000.pt',map_location='cpu',weights_only=False)['state'])
    listen=root/'listening-worst-train-only'
    assert not listen.exists(),'Do not overwrite listening evidence'
    listen.mkdir()
    examples=[]
    with np.load(root/'fixed-batches.npz')as arrays,np.load(root/'initial-waves.npz')as before,torch.no_grad():
        for family in ['mouse','keyboard']:
            r=min((v for v in final if v['family']==family),key=lambda v:v['eventErrorGainVsRawDb'])
            pack,slot=r['pack'],r['slot']
            batch=tuple(arrays[k][pack]for k in ['inputs','targets','noise','event'])
            wave=context_prediction(model,batch,torch.device('cuda'),context=dict(kind='zero',samples=48000))[0]
            waves=dict(raw=batch[0][slot],initial=before[f'pack{pack}'][slot],
                final=wave[slot].cpu().numpy(),reference=batch[1][slot])
            gain=min(.06/max(float(np.sqrt(np.mean(waves['reference'].astype('float64')**2))),1e-9),
                .95/max(max(float(np.max(np.abs(v)))for v in waves.values()),1e-9))
            files={}
            for key,value in waves.items():
                path=listen/(r['id']+'-'+key+'.wav')
                sf.write(path,value*gain,48000,subtype='FLOAT');files[key]=str(path)
            examples.append(dict(id=r['id'],selection='Worst final full-event error gain within noise type',
                commonGain=gain,files=files))
            lines+=['','- '+r['id']+': '+' | '.join(f'[{k}]({v})'for k,v in files.items())]
    (root/'diagnostic-report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    save_json(root/'postrun-report-provenance.json',dict(sourceSha256=sha(Path(__file__)),
        checkpointSha256=result['checkpointSha256'],examples=examples,
        acceptedImprovement=False,productChanged=False))
    print(json.dumps(dict(report=str(root/'diagnostic-report.md'),weakCasesUnderPoint5Db=len(weak))),flush=True)


if __name__=='__main__':
    main()
