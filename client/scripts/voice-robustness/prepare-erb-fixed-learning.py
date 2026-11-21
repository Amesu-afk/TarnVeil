"""Freeze32 exact training mixtures for the current ERB,never validation audio."""
import argparse
import json
from pathlib import Path
import shutil

import numpy as np

from erb_expanded_training import Sampler, save_json, sha
from erb_fixed_learning import make_batch


def main():
    p = argparse.ArgumentParser()
    p.add_argument('parent', type=Path)
    p.add_argument('output', type=Path)
    args = p.parse_args()
    root, parent = args.output, args.parent
    assert not root.exists(), 'Never overwrite an existing experiment'
    result = json.loads((parent/'training-result.json').read_text())
    assert result['complete'] and result['optimizerSteps'] == 2000
    checkpoint = parent/'checkpoint-2000.pt'
    assert sha(checkpoint) == result['checkpointSha256']
    source_path = parent/'training-sources.json'
    parent_plan = json.loads((parent/'plan-before-training.json').read_text())
    assert sha(source_path) == parent_plan['trainingSourcesSha256']
    sources = json.loads(source_path.read_text())
    assert all(r['speaker'] != 'hifitts:9017' for r in sources['speech'])
    seed = 2026102501

    class TraceSampler(Sampler):
        def waveform(self, row):
            self.trace.append({k: row[k] for k in ['path', 'sha256', 'sampleRate', 'seconds',
                'dataset', 'speaker', 'kind', 'family'] if k in row})
            return super().waveform(row)

    sampler = TraceSampler(sources, seed, 4, speaker_sampling='sqrt-duration', noise_peak_db_range=(-54, -18))
    packs, scenes, rejected, attempts = [], [], 0, 0
    kinds = ['mouse', 'keyboard', 'keyboard', 'mouse']
    for pack in range(8):
        speech, noise = [], []
        for j, kind in enumerate(kinds):
            quiet = j % 2 == 1
            for _ in range(500):
                sampler.trace = []
                s, n, got_kind = sampler.pair(quiet)
                attempts += 1
                peak_frame = int(np.argmax(np.abs(n))) // 480
                energy = np.mean(s.reshape(-1, 480).astype('float64') ** 2, axis=1)
                if got_kind == kind and energy[peak_frame] >= .1 * energy.max():
                    break
                rejected += 1
            else:
                raise RuntimeError('Could not create a peak-over-active-speech pair')
            speech.append(s); noise.append(n)
            scenes.append(dict(id=f'fixed-{pack:02d}-{j}', pack=pack, slot=j,
                family=kind, level='quiet' if quiet else 'normal',
                speechRmsDbfs=float(20*np.log10(np.sqrt(np.mean(s.astype('float64')**2)))),
                noisePeakDbfs=float(20*np.log10(np.max(np.abs(n)))), sourceReads=sampler.trace))
        packs.append(make_batch(np.stack(speech), np.stack(noise), pack % 4))
    root.mkdir()
    np.savez_compressed(root/'fixed-batches.npz',
        **{name: np.stack([batch[i] for batch in packs])
           for i, name in enumerate(['inputs', 'targets', 'noise', 'event'])})
    manifest = dict(scenes=scenes, controls=[dict(pack=i, cleanAndNoiseSlot=i % 4) for i in range(8)],
        attempts=attempts, rejected=rejected,
        boundary='Exactly32 retained pairs plus8paired-clean and8noise-only controls. '
            'Selected for peak overlap with active speech;selection-biased intentional memorization test. '
            'Only the audited TRAIN source pool,no development or heldout targets.')
    save_json(root/'fixed-scenes.json', manifest)
    code = root/'source'; code.mkdir()
    scripts = Path(__file__).parent
    dependencies = ['prepare-erb-fixed-learning.py', 'run-erb-fixed-learning.py',
        'erb_fixed_learning.py', 'erb_expanded_training.py', 'erb_core_model.py',
        'erb_banded_crn.py', 'erb_phase_context_model.py', 'erb_recipe_losses.py',
        'click_peak_loss.py', 'test_erb_fixed_learning.py']
    for name in dependencies:
        shutil.copyfile(scripts/name, code/name)
    app_model = Path('D:/RuDiscord_test/client/smartnet-assets/smartnet-v54-clicks-v1.onnx')
    plan = dict(seed=seed, optimizerSteps=1000, snapshots=[0,100,250,500,750,1000],
        warmStartCheckpoint=str(checkpoint), warmStartCheckpointSha256=sha(checkpoint),
        sourceManifest=str(source_path), sourceManifestSha256=sha(source_path),
        fixedBatchesSha256=sha(root/'fixed-batches.npz'), fixedScenesSha256=sha(root/'fixed-scenes.json'),
        modelKind='erb-phase-context', phaseAdapterOnly=False, trainableParameters=1784358,
        optimizer=dict(kind='fresh AdamW', learningRate=.0001, weightDecay=0, gradientClip=3),
        accumulation=4, physicalTracks=6, effectiveTracks=24, independentMixturesPerUpdate=16,
        schedule='Fixed8packs;4consecutive packs per update,alternating halves. No new mixtures.',
        segmentSeconds=4, fixedZeroPrefixSeconds=1, finalPrefixChecksSeconds=[0,6],
        objective='Unchanged expanded recipe with noise-normalized event term;all weights unchanged.',
        primaryDiagnostic=dict(mixtureMedianMinDb=3, eachFamilyMedianMinDb=3, mixtureP10MinDb=0),
        preservationDiagnostic=dict(worstCleanNmseMaxDb=-35, worstCleanActive100msNmseMaxDb=-25,
            worstAbsoluteProjectionMaxDb=.25, positiveProjectionRequired=True),
        sourceSha256={name: sha(code/name) for name in dependencies},
        productModel=str(app_model), productModelSha256=sha(app_model),
        acceptedImprovement=False, productChanged=False,
        boundary='Intentional train-set memorization at a fixed LR and update budget. '
            'Failure does not prove architectural impossibility. Same model/loss as the last full branch; '
            'fresh optimizer and LR1e-4 instead of2e-5. Torch reconstruction uses fixed304alignment; '
            'not browser/physical-call or audible acceptance. No validation targets consumed.')
    save_json(root/'plan-before-training.json', plan)
    print(json.dumps(dict(prepared=True, root=str(root), pairs=32, controls=16,
        parentCheckpointSha256=plan['warmStartCheckpointSha256'], rejected=rejected)), flush=True)


if __name__ == '__main__':
    main()
