// Generic pretrained RNNoise speech evidence only. Denoised samples are ignored.
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {readWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
import factory from '../../gtcrn-assets/rnnoise.mjs'
const [corpusArg,outArg,source='enhanced']=process.argv.slice(2),corpus=resolve(corpusArg),out=resolve(outArg)
if(!['enhanced','raw'].includes(source))throw Error('Unknown speech evidence source')
await mkdir(out,{recursive:true})
const manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes),binary=await readFile(new URL('../../gtcrn-assets/rnnoise.wasm',import.meta.url)),rn=await factory({wasmBinary:binary}),ip=rn._malloc(1920),op=rn._malloc(1920),rows=[]
if(rn._rnnoise_get_frame_size()!==480)throw Error('Unexpected speech-evidence clock')
for(const scene of manifest.cases){
 const enhanced=await readFile(resolve(corpus,'smartnet-v54-psa',scene.id+'.wav')),bytes=source==='raw'?await readFile(resolve(corpus,scene.input)):enhanced,wave=readWav(bytes);if(wave.sampleRate!==48000)throw Error('Not48k')
 const state=rn._rnnoise_create(0),probabilities=[]
 try{for(let at=0;at<wave.samples.length;at+=480){let power=0,peak=0;for(let i=0;i<480;i++){const x=wave.samples[at+i]??0;power+=x*x;peak=Math.max(peak,Math.abs(x))}
  const gain=Math.max(1,Math.min(128,.03/Math.max(Math.sqrt(power/480),1e-12),.5/Math.max(peak,1e-12)))
  for(let i=0;i<480;i++)rn.HEAPF32[(ip>>2)+i]=(wave.samples[at+i]??0)*gain*32768
  const probability=rn._rnnoise_process_frame(state,op,ip);if(!Number.isFinite(probability)||probability<0||probability>1)throw Error('Invalid speech evidence');probabilities.push(probability)
 }}finally{rn._rnnoise_destroy(state)}
 const file=scene.id+'.json',json=JSON.stringify(probabilities);await atomicWrite(resolve(out,file),json);rows.push({id:scene.id,inputSha256:digest(bytes),enhancedSha256:digest(enhanced),file,sha256:digest(Buffer.from(json))});console.log(scene.id)
}
rn._free(ip);rn._free(op)
await atomicWrite(resolve(out,'run.json'),JSON.stringify({source,manifestSha256:digest(manifestBytes),wasmSha256:digest(binary),runnerSha256:digest(await readFile(new URL('./cache-click-vad.mjs',import.meta.url))),rows,boundary:'Generic normalized RNNoise speech evidence from saved audio only. No clean targets, event positions, personal recordings or speaker identity. No denoised RNNoise audio used.'},null,2))
