"""Native checks for clean-SI1/0,legacy equivalence and untouched mixture gradients."""
import argparse
import json
from pathlib import Path

import numpy as np
import torch

from erb_expanded_training import Sampler,make_model,objective,save_json,sha,context_prediction
from erb_clean_si_contracts import validate_clean_si_pair
from erb_fixed_learning import recipe_terms,weighted_loss
from erb_recipe_losses import si_sdr_loss,speech_si_loss


def main():
    p=argparse.ArgumentParser();p.add_argument('output',type=Path);args=p.parse_args();root=args.output
    protocol=json.loads((root/'clean-si-ab-plan-before-training.json').read_text(encoding='utf-8'))
    plans=[json.loads((Path(e['root'])/'plan-before-training.json').read_text(encoding='utf-8'))for e in protocol['branches']]
    validate_clean_si_pair(*plans)
    assert not(root/'clean-si-preflight.json').exists()
    torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
    sources=json.loads((root/'training-sources.json').read_text(encoding='utf-8'))
    sampler=Sampler(sources,2026102506,4,speaker_sampling='sqrt-duration',noise_peak_db_range=(-54,-18))
    batch=sampler.batch(1)
    parent=torch.load(plans[0]['warmStartCheckpoint'],map_location='cpu',weights_only=False)
    rows=[];native_si_audit={}
    for plan in plans:
        torch.manual_seed(plan['seed'])
        model=make_model(plan).cuda().train();model.load_state_dict(parent['state'])
        assert all(torch.equal(v,model.state_dict()[k].cpu())for k,v in parent['state'].items())
        optimizer=torch.optim.AdamW(model.parameters(),lr=plan['constantLearningRate'],weight_decay=0)
        assert not optimizer.state
        torch.cuda.reset_peak_memory_stats()
        loss,parts=objective(model,batch,torch.device('cuda'),
            context=dict(kind='zero',samples=288000),event_loss_kind='noise-normalized',
            si_clean_weight=plan['siCleanWeight'])
        if plan['siCleanWeight']==1:
            with torch.no_grad():
                prediction=context_prediction(model,batch,torch.device('cuda'),context=dict(kind='zero',samples=288000))
                legacy=weighted_loss(recipe_terms(prediction))
                torch.testing.assert_close(loss.detach(),legacy,rtol=1e-5,atol=1e-6)
                wave=prediction[0][:5].detach();target=prediction[4][1][:5].detach()
            probe=wave.clone().requires_grad_()
            old_si=si_sdr_loss(probe,target);new_si=speech_si_loss(probe,target,4,0)
            old_grad=torch.autograd.grad(old_si,probe,retain_graph=True)[0]
            new_grad=torch.autograd.grad(new_si,probe)[0]
            torch.testing.assert_close(old_grad[:4],new_grad[:4],rtol=1e-5,atol=1e-6)
            assert torch.count_nonzero(new_grad[4:])==0
            native_si_audit.update(actualCleanGradientNorm=float(old_grad[4:].norm()),
                actualCleanSiDbCapped60=float(-20*si_sdr_loss(wave[4:],target[4:])))
            del prediction,wave,target,probe,old_si,new_si,old_grad,new_grad,legacy
            # A real clean example may already be at the60dB cap. Use a separate
            # orthogonal50dB perturbation to exercise a nonzero old SI gradient.
            with torch.no_grad():
                pred=context_prediction(model,batch,torch.device('cuda'),context=dict(kind='zero',samples=288000))
                target=pred[4][1][:5].detach();controlled=pred[0][:5].detach().clone()
                t=torch.arange(controlled.shape[-1],device='cuda',dtype=controlled.dtype)
                basis=(t*.017).sin()+(t*.031).cos();basis-=basis.mean()
                clean=target[4]-target[4].mean()
                basis-=torch.dot(basis,clean)/clean.square().sum().clamp_min(1e-12)*clean
                basis*=torch.sqrt(clean.square().sum()/basis.square().sum())*10**(-50/20)
                controlled[4]=target[4]+basis
            probe=controlled.requires_grad_()
            old_si=si_sdr_loss(probe,target);new_si=speech_si_loss(probe,target,4,0)
            old_grad=torch.autograd.grad(old_si,probe,retain_graph=True)[0]
            new_grad=torch.autograd.grad(new_si,probe)[0]
            assert old_grad[4:].norm()>0 and torch.count_nonzero(new_grad[4:])==0
            torch.testing.assert_close(old_grad[:4],new_grad[:4],rtol=1e-5,atol=1e-6)
            native_si_audit.update(controlledCleanSiDb=float(-20*si_sdr_loss(probe[4:],target[4:]).detach()),
                controlledOldCleanGradientNorm=float(old_grad[4:].norm()),controlledNewCleanGradientNorm=float(new_grad[4:].norm()))
            del pred,target,controlled,t,basis,clean,probe,old_si,new_si,old_grad,new_grad
        loss.backward()
        assert torch.isfinite(loss)and all(p.grad is not None and torch.isfinite(p.grad).all()for p in model.parameters())
        encoder=float(model.encoder[0].conv.weight.grad.norm());recurrent=float(model.memory.weight_ih_l0.grad.norm())
        assert encoder>0 and recurrent>0
        norm=torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
        assert all(torch.isfinite(p).all()for p in model.parameters())
        delta=float((model.fine_head.base[2].weight.detach().cpu()-parent['state']['fine_head.base.2.weight']).norm())
        rows.append(dict(siCleanWeight=plan['siCleanWeight'],learningRate=plan['constantLearningRate'],loss=float(loss.detach()),
            lossTerms=parts.detach().cpu().tolist(),
            encoderGradientNorm=encoder,recurrentGradientNorm=recurrent,gradientNorm=float(norm),
            finalHeadUpdateNorm=delta,peakAllocatedBytes=torch.cuda.max_memory_allocated(),
            initialWeightsExactlyEqual=True,freshOptimizer=True,allFinite=True))
        del model,optimizer,loss,parts;torch.cuda.empty_cache()
    assert np.allclose(rows[0]['lossTerms'][1:],rows[1]['lossTerms'][1:],rtol=1e-5,atol=1e-6)
    assert all(r['finalHeadUpdateNorm']>0 for r in rows)
    save_json(root/'clean-si-preflight.json',dict(passed=True,rows=rows,onlyPairedCleanSiWeightDiffers=True,
        controlMatchesLegacy=True,mixtureSiGradientsUnchanged=True,pairedCleanSiGradientExactlyZero=True,
        nativeSiAudit=native_si_audit,
        sourceSha256=sha(Path(__file__)),parentSha256=sha(plans[0]['warmStartCheckpoint']),
        discardedSmokeUpdates=1,boundary='Identical train-only fixture and initial tensors. '
            'Each fresh optimizer performed one discarded update;no validation targets or saved model changes.'))
    print(json.dumps(dict(passed=True,rows=rows)),flush=True)


if __name__=='__main__':main()
