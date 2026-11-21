"""Offline pinned LocalVQE comparison, without training or installing packages."""
import argparse,hashlib,json,struct,sys,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from localvqe_synthesis import decode_checkpoint
p=argparse.ArgumentParser();p.add_argument('--corpus',required=True);p.add_argument('--vendor',required=True);p.add_argument('--mode',default='localvqe-v12-lowband-v2');a=p.parse_args()
if not a.mode.replace('-','').isalnum():raise ValueError('Invalid mode')
base=Path(a.corpus).resolve();vendor=Path(a.vendor).resolve();folder=base/a.mode;folder.mkdir(parents=True,exist_ok=True)
sha=lambda path:hashlib.sha256(path.read_bytes()).hexdigest()
provenance=json.loads((vendor/'research-provenance.json').read_text('utf-8'))
for row in provenance['files']:assert sha(vendor/row['path'])==row['sha256'],'Changed vendor file'
assert sha(vendor/'localvqe-v1.2-1.3M.pt')=='ff6885e7c8d7d29a8ce963303dcd668ae0f2a7bdafae28631292fe6f06f7cd77'
sys.path.insert(0,str(vendor/'pytorch'))
from localvqe.model import LocalVQE
torch.set_num_threads(2);torch.set_num_interop_threads(1)
checkpoint=torch.load(vendor/'localvqe-v1.2-1.3M.pt',map_location='cpu',weights_only=True)
config=checkpoint['model_config'];assert config['mic_channels']==[2,32,40,40,40,40] and config['far_channels']==[2,32,40]
assert config['transform']=='stft256'
model=LocalVQE(arch_version=3,dmax=64,mic_channels=config['mic_channels'],far_channels=config['far_channels'],n_freqs=256,bottleneck_hidden=162,kernel_size=(4,4)).cpu().eval()
model.load_state_dict(checkpoint['model_state_dict'],strict=True);model.align.fold_temperature();del checkpoint
manifest=json.loads((base/'cases.json').read_text('utf-8'))
identity={'engine':'localvqe-v1.2-pytorch-lowband-correction-research','mode':a.mode,'dryDelaySamples':0,'corpusSha256':sha(base/'cases.json'),'modelSha256':sha(vendor/'localvqe-v1.2-1.3M.pt'),'vendorProvenanceSha256':sha(vendor/'research-provenance.json'),'runnerSha256':sha(Path(__file__)),'synthesisSha256':sha(Path(__file__).parent/'localvqe_synthesis.py'),'torchVersion':torch.__version__,'sampleRateModel':16000,'correction':'Only the model low-band difference is reconstructed at 48kHz; original high frequencies remain. Synthesis normalization derived from fixed checkpoint transform pair, not generic DCT overlap count. Symmetric FIR and full-clip centered model analysis are offline. No stream/call latency certification.'}
def atomic(path,data):
    tmp=path.with_suffix(path.suffix+'.tmp');tmp.write_bytes(data);tmp.replace(path)
progress=folder/'progress.json';rows=[]
if progress.exists():
    old=json.loads(progress.read_text('utf-8'));assert old['identity']==identity,'Changed identity; use a fresh mode';rows=old['rows']
    for row in rows:assert sha(folder/(row['id']+'.wav'))==row['sha256']
done={row['id']:row for row in rows}
# Fixed anti-alias/reconstruction filter, never fit on a voice or echo scene.
grid=np.arange(-96,97,dtype=np.float64);kernel=2*(.94/6)*np.sinc(2*(.94/6)*grid)*np.hanning(len(grid));kernel/=sum(kernel)
def down(x):return np.convolve(x,kernel,mode='same')[::3].astype('float32')
def up(x,n):
    z=np.zeros(n,dtype=np.float64);z[::3]=x[:len(z[::3])];return np.convolve(z,3*kernel,mode='same')
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==48000 and x.ndim==1 and np.isfinite(x).all();return x
def wave(x):
    body=np.asarray(x,dtype='<f4').tobytes();return struct.pack('<4sI4s4sIHHIIHH4sI',b'RIFF',36+len(body),b'WAVE',b'fmt ',16,3,1,48000,192000,4,32,b'data',len(body))+body
for c in manifest['cases']:
    input_path=base/c['input'];reference_path=base/c['reference'];hashes={'inputSha256':sha(input_path),'referenceSha256':sha(reference_path)}
    if c['id'] in done:
        assert all(done[c['id']][key]==value for key,value in hashes.items());continue
    x=read(input_path);r=read(reference_path);assert len(x)==len(r)
    x16=down(x);r16=down(r);started=time.perf_counter()
    with torch.inference_mode():
        enhanced=model(torch.from_numpy(x16)[None],torch.from_numpy(r16)[None]);y16=decode_checkpoint(model,enhanced,len(x16))[0].numpy().copy()
    elapsed=(time.perf_counter()-started)*1000
    y=x.astype('float64')+up(y16-x16,len(x));assert np.isfinite(y).all() and abs(y).max()<1,'Invalid output'
    data=wave(y);atomic(folder/(c['id']+'.wav'),data)
    row={'id':c['id'],'condition':c['condition'],**hashes,'processingMs':elapsed,'sha256':hashlib.sha256(data).hexdigest()};rows.append(row)
    atomic(progress,json.dumps({'identity':identity,'rows':rows},indent=2).encode());print(json.dumps(row),flush=True)
atomic(folder/'run.json',json.dumps({**identity,'boundary':'Offline CPU inference on constructed public audio. No personal training, live stream, production integration or listening acceptance. Model has joint AEC/NS/dereverberation, not echo-only behavior.','rows':rows},indent=2).encode())
