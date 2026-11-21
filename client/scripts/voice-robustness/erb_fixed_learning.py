"""Train-only fixed-mixture diagnostics; no application imports or promotion."""
import numpy as np
import torch

from erb_expanded_training import context_prediction, event_waveform_loss
from erb_recipe_losses import asymmetric_spectral, si_sdr_loss, speech_level, zero_energy


WEIGHTS = dict(siSdr=1., asym5=1., noiseEnergy=.5, level=.1,
               absoluteWave=.25, eventWave=.25)


def recipe_terms(prediction):
    wave, output, truth, raw, tensors = prediction
    x, target, noise, event = tensors
    assert len(x) == 6 and len(noise) == 4
    error = wave - target
    return dict(siSdr=si_sdr_loss(wave[:5], target[:5]),
        asym5=asymmetric_spectral(output[:5], truth[:5], raw[:5], 5.),
        noiseEnergy=zero_energy(wave[5:], x[5:]),
        level=speech_level(wave[:5], target[:5]),
        absoluteWave=torch.log1p(error[:5].square().sum(-1) /
            target[:5].square().sum(-1).clamp_min(1e-10)).mean(),
        eventWave=event_waveform_loss(error[:4], noise, target[:4], event, 'noise-normalized'))


def weighted_loss(terms):
    assert terms.keys() == WEIGHTS.keys()
    return sum(WEIGHTS[k] * value for k, value in terms.items())


def make_batch(speech, noise, control):
    assert speech.shape == noise.shape and len(speech) == 4
    assert speech.shape[-1] >= 1440 and speech.shape[-1] % 480 == 0
    assert 0 <= control < 4
    inputs = np.concatenate([speech + noise, speech[control:control+1], noise[control:control+1]])
    targets = np.concatenate([speech, speech[control:control+1], np.zeros_like(noise[:1])])
    event = np.zeros_like(noise)
    for i, row in enumerate(noise):
        blocks = np.max(np.abs(row.reshape(-1, 480)), axis=1)
        selected = blocks > max(float(blocks.max()) * .15, 1e-9)
        selected = np.convolve(selected.astype('float32'), np.ones(3), mode='same') > 0
        event[i] = np.repeat(selected, 480)
    return inputs.astype('float32'), targets.astype('float32'), noise.astype('float32'), event


def db_ratio(top, bottom):
    return float(10 * np.log10(max(float(top), 1e-30) / max(float(bottom), 1e-30)))


def measure_pack(wave, batch, scenes):
    inputs, target, noise, event = [np.asarray(v, dtype='float64') for v in batch]
    wave = np.asarray(wave, dtype='float64')
    assert wave.shape == target.shape and len(scenes) == 4
    error = wave - target
    rows = []
    for i, scene in enumerate(scenes):
        selected = event[i] > 0
        assert np.any(selected) and np.sum(noise[i, selected] ** 2) > 0
        correction = wave[i] - inputs[i]
        rows.append(dict(**scene,
            eventErrorGainVsRawDb=db_ratio(np.sum(noise[i, selected] ** 2), np.sum(error[i, selected] ** 2)),
            eventPeakErrorGainVsRawDb=db_ratio(np.max(noise[i, selected] ** 2), np.max(error[i, selected] ** 2)),
            correctionToNoiseEnergyDb=db_ratio(np.sum(correction[selected] ** 2), np.sum(noise[i, selected] ** 2)),
            wholeErrorNmseDb=db_ratio(np.sum(error[i] ** 2), np.sum(target[i] ** 2)),
            outputPeak=float(np.max(np.abs(wave[i])))))
    clean_power = float(np.dot(target[4], target[4]))
    assert clean_power > 0
    projection = float(np.dot(wave[4], target[4]) / clean_power)
    width = min(4800, len(target[4]))
    n = len(target[4]) // width * width
    block_power = np.sum(target[4, :n].reshape(-1,width) ** 2, axis=1)
    block_error = np.sum(error[4, :n].reshape(-1,width) ** 2, axis=1)
    active = block_power >= max(float(block_power.max())*.01,1e-20)
    controls = dict(cleanNmseDb=db_ratio(np.sum(error[4] ** 2), clean_power),
        cleanProjectionDb=db_ratio(projection ** 2, 1),
        cleanProjectionPositive=projection > 0,
        worstActive100msNmseDb=max(db_ratio(e,p) for e,p in zip(block_error[active],block_power[active])),
        noiseOnlyPeakGainDb=db_ratio(np.max(inputs[5] ** 2), np.max(wave[5] ** 2)),
        outputPeak=float(np.max(np.abs(wave))))
    return rows, controls


def summarize(rows, controls):
    gains = [v['eventErrorGainVsRawDb'] for v in rows]
    family = {name: float(np.median([v['eventErrorGainVsRawDb'] for v in rows if v['family'] == name]))
              for name in ['mouse', 'keyboard']}
    level = {name: float(np.median([v['eventErrorGainVsRawDb'] for v in rows if v['level'] == name]))
             for name in ['normal', 'quiet']}
    learn = float(np.median(gains)) >= 3 and float(np.percentile(gains, 10)) >= 0 and min(family.values()) >= 3
    preserve = (max(v['cleanNmseDb'] for v in controls) <= -35
        and max(v['worstActive100msNmseDb'] for v in controls) <= -25
        and all(v['cleanProjectionPositive'] for v in controls)
        and max(abs(v['cleanProjectionDb']) for v in controls) <= .25)
    return dict(mixtures=len(rows), eventErrorMedianDb=float(np.median(gains)),
        eventErrorP10Db=float(np.percentile(gains, 10)), familyMedianDb=family, levelMedianDb=level,
        worstCleanNmseDb=max(v['cleanNmseDb'] for v in controls),
        worstCleanActive100msNmseDb=max(v['worstActive100msNmseDb'] for v in controls),
        worstAbsoluteCleanProjectionDb=max(abs(v['cleanProjectionDb']) for v in controls),
        worstNoiseOnlyPeakGainDb=min(v['noiseOnlyPeakGainDb'] for v in controls),
        mixtureMemorizationPassed=bool(learn), cleanPreservationPassed=bool(preserve),
        diagnosticBothPassed=bool(learn and preserve),
        boundary='Full error includes speech changes and noise. Fixed optimized TRAIN examples only; '
            'absolute clean thresholds are diagnostic,not the production acceptance gates.')


def alignment(vectors):
    names = list(vectors)
    norms = {name: float(np.linalg.norm(np.asarray(v, dtype='float64'))) for name, v in vectors.items()}
    cosines = {}
    for a in names:
        cosines[a] = {}
        for b in names:
            denom = norms[a] * norms[b]
            cosines[a][b] = None if denom < 1e-30 else float(np.clip(
                np.dot(vectors[a].astype('float64'), vectors[b].astype('float64')) / denom, -1, 1))
    return dict(weightedGradientNorms=norms, cosine=cosines,
        meaning='Positive cosine means aligned descent directions at this point;negative means conflict. '
            'Local first-order diagnostic,not an Adam update or causal proof of a generalization failure.')


def gradient_audit(model, batches, device):
    parameters = [p for p in model.parameters() if p.requires_grad]
    vectors = {k: np.zeros(sum(p.numel() for p in parameters), dtype='float32') for k in WEIGHTS}
    values = {k: 0. for k in WEIGHTS}
    model.train()
    for batch in batches:
        terms = recipe_terms(context_prediction(model, batch, device,
            context=dict(samples=48000, kind='zero')))
        for i, (name, term) in enumerate(terms.items()):
            gradients = torch.autograd.grad(WEIGHTS[name] * term, parameters,
                retain_graph=i < len(terms)-1, allow_unused=True)
            flat = torch.cat([(torch.zeros(p.numel()) if g is None else g.detach().flatten().cpu())
                              for p, g in zip(parameters, gradients)]).numpy()
            assert np.isfinite(flat).all()
            vectors[name] += flat / len(batches)
            values[name] += float(term.detach()) / len(batches)
    vectors['total'] = sum(vectors.values())
    result = alignment(vectors)
    result.update(unweightedLossTerms=values, weights=WEIGHTS, packs=len(batches),
        eventGradientCosines={k: result['cosine'][k]['eventWave'] for k in vectors})
    return result
