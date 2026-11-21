"""Fixed local Jacobian diagnostic for a weak target-time input path."""
import hashlib,json,shutil
from pathlib import Path
import torch
from wave_reconstruction_model import WaveReconstruction,WINDOW,TARGET_START,FUTURE
from wave_reconstruction_current_model import CurrentBasisReconstruction
root=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-wave-reconstruction-v2-20261023');root.mkdir(exist_ok=True);assert not(root/'current-path-diagnostic.json').exists()
torch.set_num_threads(2);rows=[]
for kind,constructor in [('free-delayed-waveform',WaveReconstruction),('target-aligned-current-basis',CurrentBasisReconstruction)]:
    torch.manual_seed(2026102338);model=constructor().eval()
    with torch.no_grad():model.head.weight.normal_(0,.02)
    x=torch.randn(1,3,WINDOW,requires_grad=True);value=model.normalized_correction(x)[0,0];grad=torch.autograd.grad(value,x)[0]
    current=float(grad[0,1,TARGET_START].abs());future=float(grad[0,1,TARGET_START+FUTURE].abs())
    rows.append(dict(architecture=kind,currentProcessedSampleDerivative=current,futureProcessedSampleDerivative=future,currentToFutureDerivativeRatio=current/max(future,1e-30)))
result=dict(rows=rows,sourceSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),scope='One fixed local Jacobian with a small nonzero output head. Diagnostic of initialization/gradient access, not proof of sole failure cause or audio benefit. Current-basis copy/causality tested separately. No optimizer updates.')
(root/'current-path-diagnostic.json').write_text(json.dumps(result,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(result,indent=2))
