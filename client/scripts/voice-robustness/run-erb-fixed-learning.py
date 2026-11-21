"""Optimize a frozen32-mixture train set and audit the six original losses."""
import argparse
import json
from pathlib import Path
import time

import numpy as np
import soundfile as sf
import torch

from erb_banded_crn import complex_mask, oracle_mask
from erb_expanded_training import context_prediction, make_model, objective, save_json, sha
from erb_fixed_learning import gradient_audit, measure_pack, recipe_terms, summarize, weighted_loss
from click_peak_loss import fine_synthesize


def evaluate(model, batches, scenes, device, prefix=1, oracle=False):
    rows, controls, waves = [], [], []
    model.eval()
    with torch.no_grad():
        for i, batch in enumerate(batches):
            context = None if not prefix else dict(kind='zero', samples=round(prefix*48000))
            prediction = context_prediction(model, batch, device, context=context)
            wave = prediction[0]
            if oracle:
                output = complex_mask(prediction[3], oracle_mask(prediction[3], prediction[2]))
                wave = fine_synthesize(output)[:, 304:304+batch[0].shape[-1]]
            wave = wave.cpu().numpy()
            part, control = measure_pack(wave, batch, scenes[4*i:4*i+4])
            rows.extend(part); controls.append(control); waves.append(wave)
    return dict(summary=summarize(rows, controls), rows=rows, controls=controls,
                prefixSeconds=prefix, oracleUsesCleanTarget=oracle), waves


def save_checkpoint(root, model, optimizer, step, history, elapsed, plan_sha, snapshot=False):
    value = dict(state=model.state_dict(), optimizer=optimizer.state_dict(), step=step,
        torchRng=torch.get_rng_state(), cudaRng=torch.cuda.get_rng_state_all(),
        history=history, elapsedSeconds=elapsed, planSha256=plan_sha)
    temporary = root/'checkpoint-last.pt.new'
    torch.save(value, temporary)
    temporary.replace(root/'checkpoint-last.pt')
    if snapshot:
        # Torch's archives can have different bytes;the tensor contents are the same.
        torch.save(value, root/f'checkpoint-{step}.pt')


def write_examples(root, batches, before, after):
    folder = root/'listening-train-only'; folder.mkdir(exist_ok=True)
    result = []
    for slot, label in enumerate(['mouse-normal', 'keyboard-quiet', 'keyboard-normal', 'mouse-quiet']):
        waves = dict(raw=batches[0][0][slot], initial=before[0][slot],
            final=after[0][slot], reference=batches[0][1][slot])
        peak = max(float(np.max(np.abs(w))) for w in waves.values())
        gain = min(.06 / max(float(np.sqrt(np.mean(waves['reference'].astype('float64')**2))), 1e-9),
                   .95 / max(peak, 1e-9))
        files = {}
        for name, wave in waves.items():
            path = folder/(label+'-'+name+'.wav')
            sf.write(path, wave*gain, 48000, subtype='FLOAT')
            files[name] = str(path)
        result.append(dict(id=f'fixed-00-{slot}', commonGain=gain, files=files,
            boundary='Intentionally optimized TRAIN example;shared gain,exact same timeline. '
                     'Initial means the experimental parent,not the shipping model.'))
    return result


def write_report(root, result):
    initial, final = result['initial']['summary'], result['final']['summary']
    text = ['# Фиксированный тест обучаемости ERB', '',
        '32 намеренно оптимизированные обучающие смеси;8 чистых и8 шумовых контролей. '
        'Результат не измеряет обобщение и не заменяет проверку звонка.', '',
        '| Показатель | Старт | После1000 обновлений |', '|---|---:|---:|',
        f"| Медиана ошибки событий относительно raw | {initial['eventErrorMedianDb']:.3f} дБ | {final['eventErrorMedianDb']:.3f} дБ |",
        f"| P10 | {initial['eventErrorP10Db']:.3f} дБ | {final['eventErrorP10Db']:.3f} дБ |",
        f"| Мышь | {initial['familyMedianDb']['mouse']:.3f} дБ | {final['familyMedianDb']['mouse']:.3f} дБ |",
        f"| Клавиатура | {initial['familyMedianDb']['keyboard']:.3f} дБ | {final['familyMedianDb']['keyboard']:.3f} дБ |",
        f"| Худший NMSE чистой речи | {initial['worstCleanNmseDb']:.3f} дБ | {final['worstCleanNmseDb']:.3f} дБ |",
        '', f"Критерий запоминания смесей: {final['mixtureMemorizationPassed']}. "
        f"Диагностические критерии чистой речи: {final['cleanPreservationPassed']}.", '',
        'Полная ошибка включает изменения речи и оставшийся шум;это не изолированная аттенюация кликов. '
        'Чистый NMSE оценивает ошибку относительно целевой речи,не изменение громкости.', '',
        'Исходные веса последней полной ветки,новый AdamW,LR1e-4,все1784358 параметров, '
        'батч6 с накоплением4. Прежние шесть потерь и веса сохранены. Данные и односекундная '
        'нулевая предыстория фиксированы. Неудача при этом бюджете не доказывает невозможность архитектуры.', '',
        'Градиенты каждой взвешенной части loss измерены на всём фиксированном наборе в начале и конце. '
        'Косинусы локальны и не равны направлению шага Adam;причинность по одному косинусу не устанавливается.', '',
        'Дополнительные предыстории0/6с — проверка того же фиксированного набора после обучения, '
        'не новые голоса и не heldout. Torch PCM использует прежнее фиксированное выравнивание304; '
        'новая браузерная/физическая проверка не выполнялась. Модель приложения не изменена.', '',
        'Файлы: fixed-learning-results.json,gradient-audit-initial.json,gradient-audit-final.json.']
    (root/'report.md').write_text('\n'.join(text)+'\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    root = args.output
    plan_path = root/'plan-before-training.json'
    plan = json.loads(plan_path.read_text())
    assert not (root/'fixed-learning-results.json').exists(), 'Completed results are immutable'
    for name, digest in plan['sourceSha256'].items():
        assert sha(Path(__file__).parent/name) == digest, name
    for name, key in [('fixed-batches.npz', 'fixedBatchesSha256'), ('fixed-scenes.json', 'fixedScenesSha256')]:
        assert sha(root/name) == plan[key], name
    assert sha(plan['warmStartCheckpoint']) == plan['warmStartCheckpointSha256']
    assert sha(plan['sourceManifest']) == plan['sourceManifestSha256']
    assert sha(plan['productModel']) == plan['productModelSha256']
    torch.set_num_threads(2); torch.manual_seed(plan['seed'])
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    device = torch.device('cuda')
    model = make_model(plan).to(device)
    parent = torch.load(plan['warmStartCheckpoint'], map_location='cpu', weights_only=False)
    model.load_state_dict(parent['state'], strict=True)
    parameters = [p for p in model.parameters() if p.requires_grad]
    assert sum(p.numel() for p in parameters) == plan['trainableParameters']
    optimizer = torch.optim.AdamW(parameters, lr=plan['optimizer']['learningRate'], weight_decay=0)
    with np.load(root/'fixed-batches.npz') as arrays:
        batches = [tuple(arrays[k][i].copy() for k in ['inputs','targets','noise','event']) for i in range(8)]
    scenes = json.loads((root/'fixed-scenes.json').read_text())['scenes']
    initial_path = root/'evaluation-0.json'
    if initial_path.exists():
        initial = json.loads(initial_path.read_text())
        with np.load(root/'initial-waves.npz') as waves:
            initial_waves = [waves[f'pack{i}'].copy() for i in range(8)]
    else:
        initial, initial_waves = evaluate(model, batches, scenes, device)
        save_json(initial_path, initial)
        np.savez_compressed(root/'initial-waves.npz', **{f'pack{i}': w for i,w in enumerate(initial_waves)})
        oracle, _ = evaluate(model, batches, scenes, device, oracle=True)
        save_json(root/'oracle-diagnostic.json', oracle)
        # Check the diagnostic decomposition against the actual frozen recipe.
        model.train()
        reference, parts = objective(model, batches[0], device,
            context=dict(kind='zero', samples=48000), event_loss_kind='noise-normalized')
        terms = recipe_terms(context_prediction(model, batches[0], device,
            context=dict(kind='zero', samples=48000)))
        torch.testing.assert_close(weighted_loss(terms), reference, rtol=1e-6, atol=1e-7)
        torch.testing.assert_close(torch.stack(list(terms.values())).detach(), parts, rtol=1e-6, atol=1e-7)
        save_json(root/'recipe-equivalence.json', dict(allSixTermsAndTotalMatched=True))
        del reference, parts, terms
    if not (root/'gradient-audit-initial.json').exists():
        save_json(root/'gradient-audit-initial.json', gradient_audit(model, batches, device))
    history, start, previous = [], 0, 0.
    last = root/'checkpoint-last.pt'
    if last.exists():
        checkpoint = torch.load(last, map_location='cpu', weights_only=False)
        assert checkpoint['planSha256'] == sha(plan_path)
        model.load_state_dict(checkpoint['state']); optimizer.load_state_dict(checkpoint['optimizer'])
        torch.set_rng_state(checkpoint['torchRng']); torch.cuda.set_rng_state_all(checkpoint['cudaRng'])
        history, start, previous = checkpoint['history'], checkpoint['step'], checkpoint['elapsedSeconds']
    status = dict(stage='training', complete=False, optimizerStep=start,
        targetOptimizerSteps=plan['optimizerSteps'], productChanged=False, planSha256=sha(plan_path))
    save_json(root/'study-status.json', status)
    started = time.perf_counter()
    for step in range(start+1, plan['optimizerSteps']+1):
        model.train(); optimizer.zero_grad(set_to_none=True)
        loss_sum = 0.
        for micro in range(plan['accumulation']):
            pack = ((step-1)*plan['accumulation']+micro) % len(batches)
            loss, _ = objective(model, batches[pack], device,
                context=dict(kind='zero', samples=48000), event_loss_kind='noise-normalized')
            assert torch.isfinite(loss)
            (loss/plan['accumulation']).backward()
            loss_sum += float(loss.detach())/plan['accumulation']
        assert all(p.grad is not None and torch.isfinite(p.grad).all() for p in parameters)
        norm = torch.nn.utils.clip_grad_norm_(parameters, plan['optimizer']['gradientClip'])
        optimizer.step()
        if step == 1 or step % 25 == 0:
            row = dict(step=step, loss=loss_sum, gradientNorm=float(norm),
                elapsedSeconds=previous+time.perf_counter()-started)
            history.append(row)
            status.update(optimizerStep=step, **{k:v for k,v in row.items() if k!='step'})
            save_json(root/'study-status.json', status)
            print(json.dumps(row), flush=True)
        if step in plan['snapshots']:
            status.update(stage='evaluating', optimizerStep=step)
            save_json(root/'study-status.json', status)
            evaluation, _ = evaluate(model, batches, scenes, device)
            save_json(root/f'evaluation-{step}.json', evaluation)
            print(json.dumps(dict(step=step, evaluation=evaluation['summary'])), flush=True)
            status.update(stage='training')
        if step % 100 == 0 or step == plan['optimizerSteps']:
            save_checkpoint(root, model, optimizer, step, history,
                previous+time.perf_counter()-started, sha(plan_path), snapshot=step in [500,1000])
    status.update(stage='final-diagnostics'); save_json(root/'study-status.json', status)
    final, final_waves = evaluate(model, batches, scenes, device)
    save_json(root/'gradient-audit-final.json', gradient_audit(model, batches, device))
    prefix_checks = {}
    for seconds in plan['finalPrefixChecksSeconds']:
        evaluation, _ = evaluate(model, batches, scenes, device, prefix=seconds)
        save_json(root/f'evaluation-prefix-{seconds}.json', evaluation)
        prefix_checks[str(seconds)] = evaluation['summary']
    changed = [k for k,v in parent['state'].items() if not torch.equal(v, model.state_dict()[k].cpu())]
    assert any(k.startswith('encoder.') for k in changed) and any(k.startswith('memory.') for k in changed)
    assert sha(plan['warmStartCheckpoint']) == plan['warmStartCheckpointSha256']
    assert sha(plan['productModel']) == plan['productModelSha256']
    result = dict(initial=initial, final=final, prefixChecks=prefix_checks,
        examples=write_examples(root,batches,initial_waves,final_waves),
        optimizerSteps=plan['optimizerSteps'], trainedParameters=plan['trainableParameters'],
        encoderAndGruUpdated=True, checkpointSha256=sha(root/'checkpoint-1000.pt'),
        acceptedImprovement=False, productChanged=False, boundary=plan['boundary'])
    save_json(root/'fixed-learning-results.json', result)
    write_report(root, result)
    status.update(stage='complete', complete=True, optimizerStep=plan['optimizerSteps'], finishedUnix=time.time())
    save_json(root/'study-status.json', status)
    print(json.dumps(dict(stage='complete', summary=final['summary'])), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Keep existing evidence/checkpoints;make failure visible without pretending completion.
        import sys
        if len(sys.argv)>1 and Path(sys.argv[1]).is_dir():
            root=Path(sys.argv[1])
            failure=dict(error=repr(error), failedUnix=time.time())
            save_json(root/'failure.json', failure)
            status_path=root/'study-status.json'
            status=json.loads(status_path.read_text()) if status_path.exists() else {}
            status.update(stage='failed',complete=False,**failure)
            save_json(status_path,status)
        raise
