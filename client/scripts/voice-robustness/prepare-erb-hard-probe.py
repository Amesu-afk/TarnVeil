"""Freeze three200-update probes;no validation targets or adaptive label choice."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json,sha
from erb_hard_probe import arm_weights


def main():
    p=argparse.ArgumentParser();p.add_argument('parent',type=Path);p.add_argument('output',type=Path)
    args=p.parse_args();parent,root=args.parent,args.output
    assert root.is_dir()and not any(root.iterdir())
    assert json.loads((parent/'study-status.json').read_text(encoding='utf-8'))['complete']
    original=json.loads((parent/'plan-before-training.json').read_text(encoding='utf-8'))
    checkpoint=parent/'checkpoint-1000.pt'
    assert sha(checkpoint)=='cf366d365c5409c2ad8a9bba3a7a179fe1a109695a94b3cd841641c4587a932e'
    scripts=Path(__file__).parent
    deps=['erb_expanded_training.py','erb_fixed_learning.py','erb_recipe_losses.py','erb_core_model.py',
          'erb_banded_crn.py','erb_phase_context_model.py','click_peak_loss.py']
    for name in deps:assert sha(scripts/name)==original['sourceSha256'][name],name
    code=root/'source';code.mkdir()
    names=deps+['erb_hard_probe.py','prepare-erb-hard-probe.py','run-erb-hard-probe.py',
        'test_erb_hard_probe.py','erb_lr_contracts.py']
    for name in names:shutil.copyfile(scripts/name,code/name)
    plan=dict(seed=2026102504,optimizerSteps=200,learningRate=.0001,gradientClip=3,
        modelKind='erb-phase-context',phaseAdapterOnly=False,trainableParameters=1784358,
        parentCheckpoint=str(checkpoint),parentCheckpointSha256=sha(checkpoint),
        fixture=str(parent/'fixed-batches.npz'),fixtureSha256=sha(parent/'fixed-batches.npz'),
        scenes=str(parent/'fixed-scenes.json'),scenesSha256=sha(parent/'fixed-scenes.json'),
        hardIds=['fixed-06-0','fixed-02-0'],
        arms=[dict(name=name,weights=arm_weights(name))for name in ['control','no-asym','event-only']],
        snapshots=[10,50,100,200],retentionSnapshots=[100,200],
        schedule='Each update averages the2hard packs. Each6-track pack duplicates one mixture4times '
            'and adds paired clean/noise controls:12tracks,but only2unique mixtures per update.',
        prefixSeconds=1,segmentSeconds=4,minimumFreeDiskBytes=3*1024**3,
        sourceSha256={name:sha(code/name)for name in names},
        productModel=original['productModel'],productModelSha256=original['productModelSha256'],
        primaryDiagnostic='Both selected hard TRAIN examples reach>=3dB full-event error gain versus raw.',
        boundary='Posthoc-selected hard examples from the earlier32-mixture memorization run. '
            'All32have already been optimized;other30measure forgetting,not generalization. '
            'No-asym changes one coefficient. Event-only removes five terms and is a mechanism probe, '
            'not a quality candidate. Fresh optimizers,identical start/inputs/context/LR/order. '
            'No microphone,new heldout,architecture change,app change or automatic promotion.')
    save_json(root/'plan-before-training.json',plan)
    for arm in plan['arms']:(root/arm['name']).mkdir()
    print(json.dumps(dict(prepared=True,hardIds=plan['hardIds'],updatesEach=200,arms=[a['name']for a in plan['arms']])),flush=True)


if __name__=='__main__':main()
