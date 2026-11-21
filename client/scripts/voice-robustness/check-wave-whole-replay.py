"""Compare full native finite-context output with overlapping-window WASM output."""
import hashlib,json,sys,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from wave_reconstruction_model import waveform_features,FUTURE
from wave_reconstruction_current_model import CurrentBasisReconstruction
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/('voice-wave-reconstruction-v4-20261023'if '--curriculum'in sys.argv else'voice-wave-reconstruction-v3-20261023')
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'whole-replay-parity.json').exists()
plan=load(root/'plan-before-training.json');training=load(root/'training-result.json');run=load(root/'wasm-fixed-two/run.json');assert run['complete']and run['modelSha256']==training['onnxSha256']
model=CurrentBasisReconstruction().cuda().eval();model.load_state_dict(torch.load(root/'wave-4000.pt',map_location='cuda',weights_only=True));torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
cases={c['id']:c for c in load(root/'training-cases.json')['cases']};rows=[]
with torch.no_grad():
    for row in run['rows']:
        scene=cases[row['id']];assert sha(Path(scene['input']))==scene['inputSha256']and sha(Path(scene['baselineFile']))==scene['baselineSha256']
        raw,sr=sf.read(scene['input'],dtype='float32');original,osr=sf.read(scene['baselineFile'],dtype='float32');assert sr==osr==48000
        features,scale=waveform_features(raw,original);features=np.pad(features,((0,0),(0,FUTURE)))
        correction=model.core(torch.tensor(features[None],device='cuda'))[0,FUTURE:FUTURE+len(raw)].cpu().numpy()*scale
        expected=(original.astype('float64')-.5*correction.astype('float64')).astype('float32');p=root/'wasm-fixed-two'/(row['id']+'.wav');assert sha(p)==row['sha256'];actual,asr=sf.read(p,dtype='float32');assert asr==48000
        rows.append(dict(id=row['id'],maximumDifference=float(np.max(abs(expected-actual))),outputSha256=row['sha256']))
passed=all(r['maximumDifference']<=plan['exportGates']['nativeWasmCorrectionMaximumDifference']for r in rows)
(root/'whole-replay-parity.json').write_text(json.dumps(dict(rows=rows,passed=passed,scope='Two fixed complete public waveforms; GPU full finite context versus exported WASM sliding windows. Not audible quality or actual browser/capture certification.'),indent=2),encoding='utf-8');assert passed
shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(dict(rows=rows,passed=passed),indent=2))
