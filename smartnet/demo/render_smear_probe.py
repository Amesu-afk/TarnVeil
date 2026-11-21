"""Oracle perceptual probe on known separate recorded voice and mouse tracks.

Literal waveform convolution and FFT phase diffusion are OFFLINE targets here,
not a one-channel denoiser. The latter is explicitly not a causal implementation.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import numpy as np
import soundfile as sf
from event_ratio_augmentation import event_regions
from attack_metrics import event_attack, median_attack, spectral_profile

parser = argparse.ArgumentParser()
parser.add_argument('--output', required=True)
args = parser.parse_args()
out = Path(args.output).resolve()
if (out/'results.json').exists():
    raise RuntimeError('Refusing to overwrite completed probe')
out.mkdir(parents=True, exist_ok=True)
source = Path(__file__).resolve().parents[2]/'output/playwright/smart-mouse-finish-2026-10-05/user-paired'
inputs = json.loads((source/'cases.json').read_text())['cases']
all_rows, audio_entries = [], []
for case in inputs:
    if not case['id'].endswith('mouse4'):
        continue
    mixed, rate = sf.read(case['input'], dtype='float64')
    voice, _ = sf.read(case['target'], dtype='float64')
    assert rate == 48000
    noise = mixed-voice
    regions = event_regions(noise)
    centers = [start+int(np.argmax(abs(noise[start:end]))) for start,end in regions]
    # Keep the recorded low-level bed, replacing only known separate events.
    versions = {'original': noise.copy(), 'hann25': noise.copy(), 'phase25-offline': noise.copy()}
    raw_spectra, phase_spectra, hann_spectra, pre_echo = [], [], [], []
    for start,end in regions:
        pulse = noise[start:end]
        # Enough two-sided zero padding to display diffusion and pre-echo honestly.
        n = 8192
        padding = 2048
        if len(pulse)+padding+1200 >= n:
            continue
        padded = np.zeros(n); padded[padding:padding+len(pulse)] = pulse
        kernel = np.hanning(1201); kernel /= kernel.sum()
        hann = np.convolve(padded, kernel, mode='full')[:n]
        hann *= np.sqrt(np.dot(padded,padded)/max(float(np.dot(hann,hann)),1e-30))
        freq = np.fft.rfftfreq(n, 1/48000)
        # Quadratic phase: ideal positive-frequency group delay 0..25 ms.
        phase = np.exp(-1j*np.pi*.025*freq**2/24000)
        phase[0] = phase[-1] = 1
        diffuse = np.fft.irfft(np.fft.rfft(padded)*phase, n=n)
        raw_spectra.append(spectral_profile(padded)); phase_spectra.append(spectral_profile(diffuse)); hann_spectra.append(spectral_profile(hann))
        pre_echo.append(float(np.dot(diffuse[:padding],diffuse[:padding])/max(float(np.dot(padded,padded)),1e-30)))
        for name,event in [('hann25',hann),('phase25-offline',diffuse)]:
            # Replace the known event, add the whole tail, including pre-echo.
            versions[name][start:end] -= pulse
            first, last = max(0, start-padding), min(len(noise), start-padding+n)
            versions[name][first:last] += event[first-(start-padding):last-(start-padding)]
    for name, track in versions.items():
        audio = voice+track
        if abs(audio).max() >= 1:
            raise RuntimeError('Probe clipping; use a shared input gain')
        path = out/f"{case['id']}-{name}.wav"
        sf.write(path, audio, 48000, subtype='FLOAT')
        solo = out/f"{case['id']}-{name}-mouse-only.wav"
        sf.write(solo, track, 48000, subtype='FLOAT')
        usable = [at for at in centers if 48000 <= at < len(audio)-2400]
        row = {'case': case['id'], 'variant': name, 'events': len(usable), 'peak': float(abs(audio).max()),
               'mixtureAttack': median_attack(event_attack(audio,usable)), 'mouseTrackAttack': median_attack(event_attack(track,usable)),
               'cleanVoiceControlAttack': median_attack(event_attack(voice,usable)), 'wholeNoiseTrack': spectral_profile(track),
               'voiceUnchangedByConstruction': bool(np.allclose(audio-track,voice,atol=1e-15)),
               'noiseTrackEnergyRatio': float(np.dot(track,track)/max(float(np.dot(noise,noise)),1e-30))}
        if name != 'original':
            profiles = hann_spectra if name=='hann25' else phase_spectra
            row['perEventEnergyRatioMedian'] = float(np.median([p['energy']/r['energy'] for p,r in zip(profiles,raw_spectra)]))
            row['perEvent6To12kShareMedian'] = float(np.median([p['bandShare']['6000-12000'] for p in profiles]))
            row['originalPerEvent6To12kShareMedian'] = float(np.median([p['bandShare']['6000-12000'] for p in raw_spectra]))
            if name == 'phase25-offline':
                row['preEchoEnergyShareMedian'] = float(np.median(pre_echo))
        all_rows.append(row)
        audio_entries.append({'case': case['id'], 'name': name, 'path': path.name,
                              'url': 'data:audio/wav;base64,'+base64.b64encode(path.read_bytes()).decode('ascii')})
report = {'scope': 'Oracle targets from older recorded voice plus separately recorded mouse. Current mixed voice recording cannot be separated by construction.',
          'productionCandidate': False, 'runtimeChanges': False, 'noAudiblePreferenceMeasured': True,
          'literalHannConvolutionPreservesGlobalSpectrum': False, 'phaseDiffusionIsOfflineAndMayPreEcho': True,
          'specSHA256': hashlib.sha256((Path(__file__).resolve().parents[2]/'output/playwright/smart-next-2026-10-06/attack-metric-spec.json').read_bytes()).hexdigest(), 'rows': all_rows}
(out/'results.json').write_text(json.dumps(report,indent=2),encoding='utf8')
data = json.dumps(audio_entries)
html = '''<!doctype html><meta charset="utf-8"><title>Слепое сравнение формы щелчка</title>
<style>body{background:#15191e;color:#e6e6e6;font:16px system-ui;max-width:850px;margin:32px auto;padding:0 18px}select,button{font:inherit;padding:8px;margin:8px}audio{display:block;width:100%;margin:12px 0}#names{white-space:pre-line}p{line-height:1.5}</style>
<h1>Форма щелчка поверх речи</h1><p>Тест цели обучения: старые отдельные записи голоса и мыши. Голос сохранён по построению. Это ещё не работающий шумодав. У всех вариантов одинаковая громкость голоса; события имеют одинаковую энергию до смешивания.</p>
<p>Порядок A/B/C перемешивается. Сравните резкость мыши, шумовой хвост, разборчивость речи. Сначала выберите лучший на слух, затем откройте названия.</p><select id="scene"></select><button id="shuffle">Перемешать</button><div id="players"></div><button id="reveal">Показать варианты</button><p id="names"></p>
<script>const entries=DATA;const scene=document.querySelector('#scene');for(const name of [...new Set(entries.map(e=>e.case))])scene.add(new Option(name,name));let picked=[];function render(){picked=entries.filter(e=>e.case===scene.value);for(let i=picked.length-1;i>0;i--){let a=new Uint32Array(1);crypto.getRandomValues(a);let j=a[0]%(i+1);[picked[i],picked[j]]=[picked[j],picked[i]]}document.querySelector('#names').textContent='';const players=document.querySelector('#players');players.replaceChildren();picked.forEach((e,i)=>{let label=document.createElement('p');label.textContent=String.fromCharCode(65+i);let audio=document.createElement('audio');audio.controls=true;audio.src=e.url;players.append(label,audio)})}scene.onchange=render;document.querySelector('#shuffle').onclick=render;document.querySelector('#reveal').onclick=()=>document.querySelector('#names').textContent=picked.map((e,i)=>String.fromCharCode(65+i)+' = '+e.name).join('\\n');render();</script>'''.replace('DATA',data)
(out/'AB.html').write_text(html,encoding='utf8')
print(json.dumps({'cases': len(all_rows), 'path': str(out/'AB.html'), 'rows': [{k:r[k] for k in ['case','variant','mixtureAttack','noiseTrackEnergyRatio']} for r in all_rows]},ensure_ascii=False))
