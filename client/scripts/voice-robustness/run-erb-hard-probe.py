"""Three finite native optimizer probes;retain negative results and speech damage."""
import argparse
import json
from pathlib import Path
import shutil
import time

import numpy as np
import soundfile as sf
import torch

from erb_expanded_training import context_prediction,make_model,objective,save_json,sha
from erb_fixed_learning import gradient_audit,recipe_terms
from erb_hard_probe import arm_loss,arm_weights,hard_pack,evaluate_full,evaluate_hard,retention_summary
from erb_lr_contracts import tensor_tree_equal


def checkpoint(path,value):
    temporary=path.with_suffix('.pt.new');torch.save(value,temporary);temporary.replace(path)


def main():
    p=argparse.ArgumentParser();p.add_argument('output',type=Path);args=p.parse_args();root=args.output
    plan_path=root/'plan-before-training.json';plan=json.loads(plan_path.read_text(encoding='utf-8'))
    assert not(root/'hard-probe-results.json').exists(),'Completed experiments are immutable'
    for name,digest in plan['sourceSha256'].items():assert sha(Path(__file__).parent/name)==digest,name
    for key in ['parentCheckpoint','fixture','scenes','productModel']:assert sha(plan[key])==plan[key+'Sha256'],key
    assert shutil.disk_usage(root).free>=plan['minimumFreeDiskBytes']
    torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
    device=torch.device('cuda')
    with np.load(plan['fixture'])as arrays:
        batches=[tuple(arrays[k][i].copy()for k in ['inputs','targets','noise','event'])for i in range(8)]
    scenes=json.loads(Path(plan['scenes']).read_text(encoding='utf-8'))['scenes']
    hard=[next(s for s in scenes if s['id']==ident)for ident in plan['hardIds']]
    packs=[hard_pack(batches[s['pack']],s['slot'])for s in hard]
    parent=torch.load(plan['parentCheckpoint'],map_location='cpu',weights_only=False)
    status=dict(stage='initial-diagnostics',complete=False,startedUnix=time.time(),productChanged=False)
    save_json(root/'study-status.json',status)
    def fresh_model():
        torch.manual_seed(plan['seed']);m=make_model(plan).to(device);m.load_state_dict(parent['state'],strict=True)
        assert all(torch.equal(v,m.state_dict()[k].cpu())for k,v in parent['state'].items())
        assert sum(p.numel()for p in m.parameters()if p.requires_grad)==plan['trainableParameters']
        return m
    model=fresh_model()
    if not(root/'initial-full.json').exists():
        initial,initial_waves=evaluate_full(model,batches,scenes,device)
        initial_hard=evaluate_hard(model,packs,hard,device)
        save_json(root/'initial-full.json',initial);save_json(root/'initial-hard.json',initial_hard)
        np.savez_compressed(root/'initial-waves.npz',**{f'pack{i}':w for i,w in enumerate(initial_waves)})
        model.train()
        with torch.no_grad():
            loss,_=objective(model,packs[0],device,context=dict(kind='zero',samples=48000),event_loss_kind='noise-normalized')
            terms=recipe_terms(context_prediction(model,packs[0],device,context=dict(kind='zero',samples=48000)))
            torch.testing.assert_close(arm_loss(terms,'control'),loss,rtol=1e-6,atol=1e-7)
        save_json(root/'recipe-equivalence.json',dict(controlMatchesFrozenRecipe=True))
    initial=json.loads((root/'initial-full.json').read_text(encoding='utf-8'))
    for s,batch in zip(hard,packs):
        path=root/('gradient-'+s['id']+'.json')
        if not path.exists():save_json(path,gradient_audit(model,[batch],device))
    del model;torch.cuda.empty_cache()
    summaries={}
    for arm in plan['arms']:
        name=arm['name'];branch=root/name
        assert arm['weights']==arm_weights(name)
        if(branch/'arm-result.json').exists():
            summaries[name]=json.loads((branch/'arm-result.json').read_text(encoding='utf-8'));continue
        model=fresh_model();parameters=list(model.parameters())
        optimizer=torch.optim.AdamW(parameters,lr=plan['learningRate'],weight_decay=0)
        assert not optimizer.state
        start=0;history=[];previous=0.
        last=branch/'checkpoint-last.pt'
        if last.exists():
            state=torch.load(last,map_location='cpu',weights_only=False)
            assert state['planSha256']==sha(plan_path)and state['arm']==name
            model.load_state_dict(state['state']);optimizer.load_state_dict(state['optimizer'])
            torch.set_rng_state(state['torchRng']);torch.cuda.set_rng_state_all(state['cudaRng'])
            start,history,previous=state['step'],state['history'],state['elapsedSeconds']
            if start==plan['optimizerSteps']and not(branch/'checkpoint-200.pt').exists():
                checkpoint(branch/'checkpoint-200.pt',state)
        started=time.perf_counter()
        for step in range(start+1,plan['optimizerSteps']+1):
            model.train();optimizer.zero_grad(set_to_none=True);value=0.
            for batch in packs:
                prediction=context_prediction(model,batch,device,context=dict(kind='zero',samples=48000))
                terms=recipe_terms(prediction)
                loss=arm_loss(terms,name,prediction);assert torch.isfinite(loss)
                (loss/len(packs)).backward();value+=float(loss.detach())/len(packs)
            assert all(p.grad is not None and torch.isfinite(p.grad).all()for p in parameters)
            norm=torch.nn.utils.clip_grad_norm_(parameters,plan['gradientClip'])
            assert torch.isfinite(norm)
            optimizer.step()
            if step==1 or step%20==0:
                status.update(stage='training',arm=name,optimizerStep=step,targetOptimizerSteps=plan['optimizerSteps'])
                row=dict(step=step,loss=value,gradientNorm=float(norm),seconds=previous+time.perf_counter()-started)
                history.append(row);save_json(root/'study-status.json',status)
                print(json.dumps(dict(arm=name,**row)),flush=True)
            if step in plan['snapshots']:
                part=evaluate_hard(model,packs,hard,device)
                save_json(branch/f'hard-{step}.json',part)
                print(json.dumps(dict(arm=name,step=step,hardGains=[r['eventErrorGainVsRawDb']for r in part['rows']])),flush=True)
            if step in plan['retentionSnapshots']:
                full,_=evaluate_full(model,batches,scenes,device);save_json(branch/f'full-{step}.json',full)
            if step%50==0:
                state=dict(state=model.state_dict(),optimizer=optimizer.state_dict(),step=step,arm=name,
                    history=history,elapsedSeconds=previous+time.perf_counter()-started,
                    planSha256=sha(plan_path),torchRng=torch.get_rng_state(),cudaRng=torch.cuda.get_rng_state_all())
                checkpoint(branch/'checkpoint-last.pt',state)
                if step==plan['optimizerSteps']:checkpoint(branch/'checkpoint-200.pt',state)
        final,waves=evaluate_full(model,batches,scenes,device)
        hard_result=evaluate_hard(model,packs,hard,device)
        retention=retention_summary(initial,final,plan['hardIds'])
        np.savez_compressed(branch/'final-waves.npz',**{f'pack{i}':w for i,w in enumerate(waves)})
        summary=dict(hard=hard_result,full=final,retention=retention,optimizerSteps=plan['optimizerSteps'],
            checkpointSha256=sha(branch/'checkpoint-200.pt'),weights=arm['weights'],
            acceptedImprovement=False,productChanged=False)
        save_json(branch/'arm-result.json',summary);summaries[name]=summary
        print(json.dumps(dict(arm=name,complete=True,hardGains=[r['eventErrorGainVsRawDb']for r in hard_result['rows']],retention=retention)),flush=True)
        del model,optimizer;torch.cuda.empty_cache()
    status.update(stage='final-report');save_json(root/'study-status.json',status)
    states=[torch.load(root/a['name']/'checkpoint-200.pt',map_location='cpu',weights_only=False)for a in plan['arms']]
    assert all(tensor_tree_equal(states[0]['torchRng'],s['torchRng'])and tensor_tree_equal(states[0]['cudaRng'],s['cudaRng'])for s in states[1:])
    del states
    listen=root/'listening-trained-examples';listen.mkdir(exist_ok=True);examples=[]
    selected=hard+[scenes[1],scenes[3]]
    with np.load(root/'initial-waves.npz')as arrays:before=[arrays[f'pack{i}'].copy()for i in range(8)]
    final_waves={}
    for name in summaries:
        with np.load(root/name/'final-waves.npz')as arrays:final_waves[name]=[arrays[f'pack{i}'].copy()for i in range(8)]
    for scene in selected:
        pack,slot=scene['pack'],scene['slot']
        waves=dict(raw=batches[pack][0][slot],initial=before[pack][slot],
            **{name:w[pack][slot]for name,w in final_waves.items()},reference=batches[pack][1][slot])
        gain=min(.06/max(float(np.sqrt(np.mean(waves['reference'].astype('float64')**2))),1e-9),
            .95/max(max(float(np.max(np.abs(v)))for v in waves.values()),1e-9))
        files={}
        for key,wave in waves.items():
            path=listen/(scene['id']+'-'+key+'.wav');desired=(wave*gain).astype('float32')
            if path.exists():assert np.array_equal(sf.read(path,dtype='float32')[0],desired)
            else:sf.write(path,desired,48000,subtype='FLOAT')
            files[key]=str(path)
        examples.append(dict(id=scene['id'],sharedGain=gain,files=files))
    for key in ['parentCheckpoint','fixture','scenes','productModel']:assert sha(plan[key])==plan[key+'Sha256'],key
    result=dict(arms=summaries,initial=initial,examples=examples,rngExactlyEqual=True,
        acceptedImprovement=False,productChanged=False,boundary=plan['boundary'])
    save_json(root/'hard-probe-results.json',result)
    lines=['# Короткие пробы loss на двух трудных щелчках', '',
        f"Все {len(plan['arms'])} ветки стартовали с одной модели,после1000шагового опыта на32смесях. "
        'Каждая дополнительно обучалась200обновлений на двух выбранных трудных примерах. '
        'Каждый пример дублирован4раза в пакете с парной чистой/шумовой дорожкой. '
        'Номинально12дорожек,но только2уникальные смеси на обновление. Это диагностические '
        'вмешательства на уже обученных примерах,не обобщение и не качество звонка.', '',
        '| Ветка | fixed-06-0 | fixed-02-0 | Медиана изменения остальных30 | P10 остальных30 | Чистая речь |',
        '|---|---:|---:|---:|---:|---|']
    for name,s in summaries.items():
        gains=[r['eventErrorGainVsRawDb']for r in s['hard']['rows']];ret=s['retention']
        lines.append(f"| {name} | {gains[0]:.3f} | {gains[1]:.3f} | {ret['pairedOtherEventMedianChangeDb']:.3f} | {ret['pairedOtherEventP10ChangeDb']:.3f} | {ret['cleanPreservationPassed']} |")
    lines+=['','Все числовые значения в дБ полной ошибки речи и остаточного шума,не отдельного подавления кликов. '
        'Стартовые выигрыши двух трудных примеров около0,030и0,128дБ. '+plan.get('reportInterventionNote',
        'no-asym отличается от контроля только коэффициентом асимметричной спектральной потери1→0. '
        'event-only убирает пять других членов и является исключительно диагностикой. ')+
        'Другие30примеров ранее уже оптимизировались; '
        'это проверка забывания,не независимая валидация. Чистые критерии из32-примерного теста '
        'не заменяют исходные строгие критерии приложения.', '',
        'Градиенты на старте сохранены отдельно для каждого трудного примера. Косинусы локальны, '
        'не равны шагу Adam и не доказывают единственную причину общего провала. '
        'Веса старта,исходные данные и модель приложения не менялись. NativeTorch с304sample '
        'выравниванием;браузер/устройство не проверялись. Аудио использует одно усиление на набор.']
    for e in examples:lines.append('- '+e['id']+': '+' | '.join(f'[{k}]({v})'for k,v in e['files'].items()))
    (root/'report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    status.update(stage='complete',complete=True,finishedUnix=time.time());save_json(root/'study-status.json',status)
    print(json.dumps(dict(complete=True,report=str(root/'report.md'))),flush=True)


if __name__=='__main__':
    try:main()
    except Exception as error:
        import sys
        if len(sys.argv)>1 and Path(sys.argv[1]).is_dir():
            root=Path(sys.argv[1]);path=root/'study-status.json'
            status=json.loads(path.read_text(encoding='utf-8'))if path.exists()else{}
            status.update(stage='failed',complete=False,error=repr(error),failedUnix=time.time());save_json(path,status)
        raise
