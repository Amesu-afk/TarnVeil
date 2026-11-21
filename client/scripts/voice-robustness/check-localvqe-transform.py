"""Identity-tone checks for the downloaded transform, independently of AEC."""
import argparse,hashlib,json,sys
from pathlib import Path
import torch
from localvqe_synthesis import decode_checkpoint
p=argparse.ArgumentParser();p.add_argument('--vendor',required=True);p.add_argument('--output',required=True);a=p.parse_args();vendor=Path(a.vendor).resolve()
sys.path.insert(0,str(vendor/'pytorch'));from localvqe.model import LocalVQE
torch.set_num_threads(2);checkpoint=torch.load(vendor/'localvqe-v1.2-1.3M.pt',map_location='cpu',weights_only=True)
assert checkpoint['model_config']['transform']=='stft256'
model=LocalVQE(arch_version=3,dmax=64).eval();model.load_state_dict(checkpoint['model_state_dict'],strict=True)
t=torch.arange(32000)/16000.;rows=[]
with torch.inference_mode():
    for frequency in [200,900,3200,7000]:
        x=(.05*torch.sin(2*torch.pi*frequency*t))[None];encoded=model.encoder(x)
        old=model.decoder(encoded,length=x.shape[-1]);fixed=decode_checkpoint(model,encoded,x.shape[-1]);sl=slice(1024,-1024)
        gain=lambda y:float(20*torch.log10((y[:,sl]*x[:,sl]).sum()/x[:,sl].square().sum()))
        snr=float(10*torch.log10(x[:,sl].square().sum()/(fixed[:,sl]-x[:,sl]).square().sum()))
        assert abs(gain(fixed))<.02 and snr>50,(frequency,snr)
        assert -6.1<gain(old)<-5.9
        rows.append({'frequencyHz':frequency,'genericDecoderGainDb':gain(old),'calibratedGainDb':gain(fixed),'identitySnrDb':snr})
    z=torch.zeros(1,32000);assert torch.equal(decode_checkpoint(model,model.encoder(z),32000),z)
result={'passed':True,'zeroExact':True,'tones':rows,'checkpointSha256':hashlib.sha256((vendor/'localvqe-v1.2-1.3M.pt').read_bytes()).hexdigest(),'synthesisSha256':hashlib.sha256((Path(__file__).parent/'localvqe_synthesis.py').read_bytes()).hexdigest(),'boundary':'Transform identity only, no model suppression, speech fitting, real-time latency or perceptual acceptance.'}
Path(a.output).write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(result,indent=2))
