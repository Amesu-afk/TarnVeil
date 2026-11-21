"""Small optimizer interventions on two already-exposed hard training examples."""
import numpy as np
import torch

from erb_expanded_training import context_prediction
from erb_fixed_learning import WEIGHTS, make_batch, measure_pack, recipe_terms, summarize
from erb_recipe_losses import si_sdr_loss


def arm_weights(name):
    weights=dict(WEIGHTS)
    if name=='no-asym':weights['asym5']=0.
    elif name=='no-si':weights['siSdr']=0.
    elif name=='event-only':weights={k:(v if k=='eventWave' else 0.)for k,v in weights.items()}
    else:assert name in ['control','clean-si-off']
    return weights


def mixture_only_si(prediction):
    wave,_,_,_,tensors=prediction
    target=tensors[1]
    assert len(wave)==6 and torch.all(target[:5].square().sum(-1)>1e-12)
    # Keep the original1/5weight per mixture track;do not renormalize to1/4.
    return .8*si_sdr_loss(wave[:4],target[:4])


def arm_loss(terms,name,prediction=None):
    weights=arm_weights(name)
    assert weights.keys()==terms.keys()
    if name=='clean-si-off':
        assert prediction is not None
        terms=dict(terms,siSdr=mixture_only_si(prediction))
    return sum(weights[k]*v for k,v in terms.items())


def hard_pack(batch,slot):
    speech=np.repeat(batch[1][slot:slot+1],4,axis=0)
    noise=np.repeat(batch[2][slot:slot+1],4,axis=0)
    return make_batch(speech,noise,0)


def evaluate_full(model,batches,scenes,device):
    rows=[];controls=[];waves=[];model.eval()
    with torch.no_grad():
        for i,batch in enumerate(batches):
            wave=context_prediction(model,batch,device,context=dict(kind='zero',samples=48000))[0].cpu().numpy()
            part,clean=measure_pack(wave,batch,scenes[4*i:4*i+4])
            rows.extend(part);controls.append(clean);waves.append(wave)
    return dict(summary=summarize(rows,controls),rows=rows,controls=controls),waves


def evaluate_hard(model,packs,hard_scenes,device):
    rows=[];controls=[];model.eval()
    with torch.no_grad():
        for batch,scene in zip(packs,hard_scenes):
            wave=context_prediction(model,batch,device,context=dict(kind='zero',samples=48000))[0].cpu().numpy()
            part,control=measure_pack(wave,batch,[dict(scene)for _ in range(4)])
            rows.append(part[0]);controls.append(control)
    return dict(rows=rows,controls=controls,
        hardCaseMinimumEventGainDb=min(r['eventErrorGainVsRawDb']for r in rows),
        bothHardCasesAbove3Db=all(r['eventErrorGainVsRawDb']>=3 for r in rows))


def retention_summary(initial,final,hard_ids):
    before={r['id']:r for r in initial['rows']}
    others=[r for r in final['rows']if r['id']not in hard_ids]
    delta=[r['eventErrorGainVsRawDb']-before[r['id']]['eventErrorGainVsRawDb']for r in others]
    return dict(otherMixtures=len(others),pairedOtherEventMedianChangeDb=float(np.median(delta)),
        pairedOtherEventP10ChangeDb=float(np.percentile(delta,10)),
        worstOtherEventChangeDb=float(min(delta)),
        cleanPreservationPassed=final['summary']['cleanPreservationPassed'],
        boundary='The other30mixtures were optimized in the earlier memorization run. '
            'They are a forgetting check,not unseen development or heldout.')
