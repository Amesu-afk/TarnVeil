"""Train-only native GPU smoke checks for the two pre-registered rates."""
import argparse
import json
from pathlib import Path

import numpy as np
import torch

from erb_expanded_training import Sampler,make_model,objective,save_json,sha
from erb_lr_contracts import validate_lr_pair,tensor_tree_equal


def main():
    p=argparse.ArgumentParser();p.add_argument('output',type=Path);args=p.parse_args();root=args.output
    protocol=json.loads((root/'lr-ab-plan-before-training.json').read_text(encoding='utf-8'))
    plans=[json.loads((Path(e['root'])/'plan-before-training.json').read_text(encoding='utf-8'))for e in protocol['branches']]
    validate_lr_pair(*plans)
    assert not(root/'lr-preflight.json').exists()
    torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
    sources=json.loads((root/'training-sources.json').read_text(encoding='utf-8'))
    sampler=Sampler(sources,2026102503,4,speaker_sampling='sqrt-duration',noise_peak_db_range=(-54,-18))
    batch=sampler.batch(1)
    parent=torch.load(plans[0]['warmStartCheckpoint'],map_location='cpu',weights_only=False)
    rows=[]
    for plan in plans:
        torch.manual_seed(plan['seed'])
        model=make_model(plan).cuda().train();model.load_state_dict(parent['state'])
        assert all(torch.equal(v,model.state_dict()[k].cpu())for k,v in parent['state'].items())
        optimizer=torch.optim.AdamW(model.parameters(),lr=plan['constantLearningRate'],weight_decay=0)
        assert not optimizer.state
        torch.cuda.reset_peak_memory_stats()
        loss,parts=objective(model,batch,torch.device('cuda'),
            context=dict(kind='zero',samples=288000),event_loss_kind='noise-normalized')
        loss.backward()
        assert torch.isfinite(loss)and all(p.grad is not None and torch.isfinite(p.grad).all()for p in model.parameters())
        encoder=float(model.encoder[0].conv.weight.grad.norm());recurrent=float(model.memory.weight_ih_l0.grad.norm())
        assert encoder>0 and recurrent>0
        norm=torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
        assert all(torch.isfinite(p).all()for p in model.parameters())
        delta=float((model.fine_head.base[2].weight.detach().cpu()-parent['state']['fine_head.base.2.weight']).norm())
        rows.append(dict(learningRate=plan['constantLearningRate'],loss=float(loss.detach()),
            encoderGradientNorm=encoder,recurrentGradientNorm=recurrent,gradientNorm=float(norm),
            finalHeadUpdateNorm=delta,peakAllocatedBytes=torch.cuda.max_memory_allocated(),
            initialWeightsExactlyEqual=True,freshOptimizer=True,allFinite=True))
        del model,optimizer,loss,parts;torch.cuda.empty_cache()
    assert np.isclose(rows[0]['loss'],rows[1]['loss'],rtol=1e-5,atol=1e-6)
    assert rows[1]['finalHeadUpdateNorm']>rows[0]['finalHeadUpdateNorm']>0
    save_json(root/'lr-preflight.json',dict(passed=True,rows=rows,onlyLearningRateDiffers=True,
        sourceSha256=sha(Path(__file__)),parentSha256=sha(plans[0]['warmStartCheckpoint']),
        discardedSmokeUpdates=1,boundary='Identical train-only fixture and initial tensors. '
            'Each fresh optimizer performed one discarded update;no validation targets or saved model changes.'))
    print(json.dumps(dict(passed=True,rows=rows)),flush=True)


if __name__=='__main__':main()
