"""Native prediction, actual JS synthesis/guard, and frozen development metrics."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time

import numpy as np
import soundfile as sf
import torch

from erb_core_model import ErbCoreCRN
from erb_banded_crn import complex_mask, oracle_mask
from erb_expanded_training import save_json, sha, make_model, compact_history
from erb_evaluation_contracts import select_listening_examples, validate_final_only_holdout


def main():
    p = argparse.ArgumentParser()
    p.add_argument('output', type=Path)
    p.add_argument('checkpoint', type=Path)
    p.add_argument('--corpus', type=Path)
    p.add_argument('--label', choices=['heldout','heldout-long-pause'])
    args = p.parse_args()
    root = args.output
    plan = json.loads((root / 'plan-before-training.json').read_text())
    assert sha(Path(plan['metricSource'])) == plan['metricSourceSha256']
    assert sha(Path(plan['renderSource'])) == plan['renderSourceSha256']
    assert sha(root / 'validation-before-training.json') == plan['frozenValidationSha256']
    corpus_path = args.corpus or root / 'corpus.json'
    if args.corpus:
        assert args.label and sha(args.corpus) == plan['heldoutCorpusSha256']
    elif plan.get('evaluationCorpusSha256'):
        assert sha(corpus_path) == plan['evaluationCorpusSha256']
    corpus = json.loads(corpus_path.read_text())
    state = torch.load(args.checkpoint, map_location='cpu', weights_only=False)
    assert state['planSha256'] == sha(root / 'plan-before-training.json')
    if args.label:
        validate_final_only_holdout(plan, state['step'],
            lambda path: json.loads(Path(path).read_text()), sha)
    folder = root / (f"evaluation-{args.label}-{state['step']}" if args.label else f"evaluation-{state['step']}")
    folder.mkdir()
    save_json(folder / 'plan-before-training.json', plan)
    save_json(folder / 'corpus.json', corpus)
    save_json(folder / 'training-result.json', dict(step=state['step'],
        checkpointSha256=sha(args.checkpoint), boundary=plan['boundary']))
    torch.set_num_threads(2)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    model = make_model(plan).cuda().eval()
    model.load_state_dict(state['state'])
    if plan.get('phaseAdapterOnly'):
        assert sha(plan['baseCheckpoint']) == plan['baseCheckpointSha256']
        parent = torch.load(plan['baseCheckpoint'], map_location='cpu', weights_only=False)
        for name, value in parent['state'].items():
            target = 'fine_head.base.' + name[len('fine_head.'):] if name.startswith('fine_head.') else name
            assert torch.equal(value, state['state'][target].cpu()), 'Frozen base changed: ' + name
        save_json(folder / 'frozen-base-verification.json', dict(exactlyUnchanged=True,
            baseCheckpointSha256=plan['baseCheckpointSha256'], trainedParameters=146))
    elif plan.get('warmStartCheckpoint'):
        parent = torch.load(plan['warmStartCheckpoint'], map_location='cpu', weights_only=False)
        changed = [name for name, value in parent['state'].items()
                   if not torch.equal(value, state['state'][name].cpu())]
        assert any(name.startswith('encoder.') for name in changed), 'Encoder did not update'
        assert any(name.startswith('memory.') for name in changed), 'GRU did not update'
        save_json(folder / 'full-training-verification.json', dict(
            encoderUpdated=True, recurrentBlockUpdated=True, changedTensors=changed,
            trainableParameters=sum(p.numel() for p in model.parameters() if p.requires_grad)))
    spectra = folder / 'spectra'
    spectra.mkdir()
    rows = []
    with torch.no_grad():
        initial_state = None
        if args.label == 'heldout-long-pause':
            seconds = plan['neuralStateStressSeconds']
            assert seconds == 30
            discarded, initial_state = model(torch.zeros(1, round(seconds*200), 257, 2, device='cuda'))
            initial_state = compact_history(initial_state)
            del discarded
        for scene in corpus['cases']:
            source = corpus['registry'][scene['registry']['input']]
            target = corpus['registry'][scene['registry']['target']]
            assert sha(source['fine']) == source['hashes']['fine']
            assert sha(target['fine']) == target['hashes']['fine']
            raw = np.fromfile(source['fine'], dtype='float32').reshape(2200, 257, 2)
            clean = np.fromfile(target['fine'], dtype='float32').reshape(2200, 257, 2)
            active = np.flatnonzero(np.any(raw != 0, axis=(1, 2)))
            last = int(active[-1]) + 1 if len(active) else 0
            count = min(2200, max(40, 2 * int(np.ceil((last + 20) / 2))))
            x = torch.tensor(raw[None, :count], device='cuda')
            truth = torch.tensor(clean[None, :count], device='cuda')
            candidate = np.zeros_like(raw)
            candidate[:count] = model(x, compact_history(initial_state))[0][0].cpu().numpy()
            oracle = np.zeros_like(raw)
            oracle[:count] = complex_mask(x, oracle_mask(x, truth))[0].cpu().numpy()
            if scene['kind'] in ['control', 'silence']:
                oracle[:count] = raw[:count]
            files = {}
            for name, value in [('candidate', candidate), ('oracle', oracle)]:
                assert np.isfinite(value).all()
                path = spectra / f"{scene['id']}-{name}.f32"
                value.tofile(path)
                files[name] = dict(path=str(path), sha256=sha(path))
            rows.append(dict(id=scene['id'], inferredFineFrames=count, files=files))
    save_json(folder / 'prediction-run.json', dict(complete=len(rows) == len(corpus['cases']),
        rows=rows, checkpointSha256=sha(args.checkpoint), sourceSha256=sha(Path(__file__))))
    subprocess.run(['node', '--experimental-transform-types', '--no-warnings',
        plan['renderSource'], str(folder)], check=True)
    metric_log = folder / 'metric-process.log'
    with metric_log.open('w', encoding='utf-8') as stream:
        subprocess.run([sys.executable, plan['metricSource'], str(folder)],
            stdout=stream, stderr=subprocess.STDOUT, check=True)
    results = json.loads((folder / 'evaluation-results.json').read_text())
    results['boundary'] = plan['boundary'] + ' Full error includes speech distortion and residual noise. '
    results['acceptedImprovement'] = False
    save_json(folder / 'evaluation-results.json', results)
    case_map = {s['id']: s for s in corpus['cases']}
    groups = {}
    for name in sorted({s['evaluationGroup'] for s in corpus['cases']}):
        part = [r for r in results['rows']['guarded'] if case_map[r['id']]['evaluationGroup'] == name]
        mix = [r for r in part if r['kind'] == 'mixture']
        clean_rows = [r for r in part if r['kind'] == 'control']
        noise = [r for r in part if r['kind'] == 'noise-only']
        raw_gains = [r['eventErrorGainVsRawDb'] for r in mix]
        peak_gains = [r['eventPeakGainVsCurrentDb'] for r in mix]
        gates = dict(rawEventMedian=float(np.median(raw_gains)) >= 3,
            eventMedian=float(np.median([r['eventErrorGainVsCurrentDb'] for r in mix])) >= 1,
            eventP10=float(np.percentile([r['eventErrorGainVsCurrentDb'] for r in mix], 10)) >= -.2,
            peakMedian=float(np.median(peak_gains)) >= 1,
            peakP10=float(np.percentile(peak_gains, 10)) >= -.2,
            cleanWhole=all(r['wholeErrorGainVsCurrentDb'] >= -.2 for r in clean_rows),
            clean100ms=all(r['worstActive100ms']['errorGainVsCurrentDb'] >= -1 for r in clean_rows),
            quietMixture=all(r['wholeErrorGainVsCurrentDb'] >= -.2 for r in mix if r['voiceDbfs'] == -42),
            noiseOnlyPeak=all(r['noisePeakGainVsCurrentDb'] >= -.2 for r in noise),
            exactZero=all(r['exactZero'] for r in part if r['kind'] == 'silence'),
            peakSafety=all(r['outputPeak'] < 1 for r in part))
        groups[name] = dict(cases=len(part), mixtureCount=len(mix),
            eventErrorGainVsRawMedianDb=float(np.median(raw_gains)),
            eventErrorGainVsCurrentMedianDb=float(np.median([r['eventErrorGainVsCurrentDb'] for r in mix])),
            eventPeakGainVsCurrentMedianDb=float(np.median(peak_gains)),
            eventPeakGainVsCurrentP10Db=float(np.percentile(peak_gains, 10)),
            worstClean100msGainVsCurrentDb=min(r['worstActive100ms']['errorGainVsCurrentDb'] for r in clean_rows),
            gates=gates, allGatesPassed=all(gates.values()))
    # Explicit fresh-source examples: identical source/time and one gain per set.
    listening_group = 'hifitts-heldout24' if args.label else 'fresh-keyboard24'
    fresh = [r for r in results['rows']['guarded'] if case_map[r['id']]['evaluationGroup'] == listening_group]
    selected = select_listening_examples(fresh, ['mouse','keyboard'] if args.label else ['keyboard'])
    examples = []
    listen = folder / ('listening-heldout' if args.label else 'listening-fresh-keyboard')
    listen.mkdir()
    for name, ident in selected:
        scene = case_map[ident]
        start = max(0, round(scene['activeStartSeconds'] * 48000) - 12000)
        end = min(480000, start + 216000)
        paths = dict(raw=scene['input'], current=scene['baselineFile'],
            candidate=str(folder / 'guarded' / (ident + '.wav')), reference=scene['target'])
        waves = {k: sf.read(v, dtype='float64')[0][start:end] for k, v in paths.items()}
        gain = min(.06 / max(float(np.sqrt(np.mean(waves['reference'] ** 2))), 1e-8),
            .95 / max(float(np.max(np.abs(v))) for v in waves.values()))
        files = {}
        for key, wave in waves.items():
            path = listen / (name + '-' + key + '.wav')
            sf.write(path, (wave * gain).astype('float32'), 48000, subtype='FLOAT')
            files[key] = str(path)
        examples.append(dict(name=name, id=ident, sharedGain=gain, files=files))
    summary = dict(step=state['step'], groups=groups, examples=examples,
        checkpointSha256=sha(args.checkpoint), corpusSha256=sha(corpus_path),
        result=str(folder / 'evaluation-results.json'), acceptedImprovement=False,
        productChanged=False, boundary=plan['boundary'])
    comparison_path = plan.get('comparisonEvaluation') or (plan.get('baseEvaluation') if plan.get('phaseAdapterOnly') else None)
    if comparison_path and args.label != 'heldout-long-pause':
        expected = plan['comparisonEvaluationSha256'] if plan.get('comparisonEvaluation') else plan['baseEvaluationSha256']
        assert sha(comparison_path) == expected
        baseline = json.loads(Path(comparison_path).read_text())
        previous = {r['id']: r for r in baseline['rows']['guarded']}
        comparison = {}
        for name in groups:
            part = [r for r in results['rows']['guarded'] if case_map[r['id']]['evaluationGroup'] == name
                    and r['id'] in previous]
            if not part:
                comparison[name] = dict(available=False, reason='New speaker has no starting-model evaluation')
                continue
            mixture = [r for r in part if r['kind'] == 'mixture']
            paired = [r['eventErrorGainVsRawDb'] - previous[r['id']]['eventErrorGainVsRawDb'] for r in mixture]
            clean_changes = [r['wholeErrorGainVsCurrentDb'] - previous[r['id']]['wholeErrorGainVsCurrentDb']
                             for r in part if r['kind'] == 'control']
            comparison[name] = dict(pairedEventErrorGainVsFrozenBaseMedianDb=float(np.median(paired)),
                pairedEventErrorGainVsFrozenBaseP10Db=float(np.percentile(paired, 10)),
                worstCleanWholeErrorChangeVsFrozenBaseDb=float(min(clean_changes)))
        summary['frozenBaseComparison' if plan.get('phaseAdapterOnly') else 'startingModelComparison'] = comparison
        summary['trainedParameters'] = sum(p.numel() for p in model.parameters() if p.requires_grad)
        save_json(folder / 'base-comparison.json', comparison)
    if args.label == 'heldout-long-pause':
        summary['neuralStateStressSeconds'] = 30
        summary['stressScope'] = 'Neural state only;guard/DSP and shipping baseline remain nominal'
    save_json(folder / 'grouped-results.json', summary)
    save_json(root / 'latest-evaluation.json', summary)
    text = [f"# Expanded ERB research: optimizer step {state['step']}", '',
        'Experimental weights only. No accepted audible improvement or product change.', '',
        '| Development group | Cases | Event error gain vs raw, dB | Peak gain vs current, dB | All gates |',
        '|---|---:|---:|---:|---|']
    for name, row in groups.items():
        text.append(f"| {name} | {row['cases']} | {row['eventErrorGainVsRawMedianDb']:.3f} | {row['eventPeakGainVsCurrentMedianDb']:.3f} | {row['allGatesPassed']} |")
    text += ['', 'Full error combines speech changes and residual noise; it is not isolated noise attenuation.',
        plan.get('evaluationHistoryNote', ('120reused development cases plus24new-speaker cases evaluated after both final candidates were fixed. '
         'One new published speaker identity,not24voices or physical-device certification.' if args.label else
         'All groups are reused development. New keyboard source does not mean new speaker/device certification.')), '',
        'Training data: ' + json.dumps(plan['corpusSummary']), '', 'Matched examples:']
    if plan.get('phaseAdapterOnly'):
        text += ['', 'Only146new phase-adapter parameters were trained. Original base tensors are verified exactly unchanged.',
            'Paired full-error changes versus frozen22000base: ' + json.dumps(comparison), '']
    if args.label == 'heldout-long-pause':
        text += ['', 'Extra30s warms neural state only;DSP/guard and shipping comparator remain nominal. '
            'Primary stress assessment is raw/reference fidelity and the SAME candidate0s/30s comparison, '
            'not a matched30s shipping-model or whole-call comparison.']
    for example in examples:
        text.append('- ' + example['name'] + ': ' + ' | '.join(f'[{k}]({v})' for k, v in example['files'].items()))
    (folder / 'report.md').write_text('\n'.join(text) + '\n', encoding='utf-8')
    (root / 'report.md').write_text('\n'.join(text) + '\n', encoding='utf-8')
    print(json.dumps(dict(step=state['step'], groups=groups)), flush=True)


if __name__ == '__main__':
    main()
