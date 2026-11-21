// Offline replay of the head only. Inputs are raw and already processed aligned PCM.
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest,loadProgress,saveProgress} from './checkpoint.mjs'
import {WaveReconstructionFeatures} from './wave-reconstruction-features.mjs'
const root=resolve('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',process.argv.includes('--curriculum')?'voice-wave-reconstruction-v4-20261023':process.argv.includes('--balanced-tasks')?'voice-wave-reconstruction-v3-20261023':process.argv.includes('--current-basis')?'voice-wave-reconstruction-v2-20261023':'voice-wave-reconstruction-v1-20261023'),name=process.argv[2]??'wasm-fixed-two',ids=process.argv[3]??'train-mixture-00,train-control-00'
if(!/^[\w-]+$/.test(name))throw Error('Invalid output name')
const selected=ids==='all'?null:new Set(ids.split(',')),dataBytes=await readFile(resolve(root,'training-cases.json')),data=JSON.parse(dataBytes),out=resolve(root,name)
if(selected&&[...selected].some(id=>!data.cases.some(c=>c.id===id)))throw Error('Unknown replay case')
const model=await readFile(resolve(root,'wave-4000.onnx')),training=JSON.parse(await readFile(resolve(root,'training-result.json')));if(digest(model)!==training.onnxSha256)throw Error('Changed waveform model')
const ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const identity={modelSha256:digest(model),casesSha256:digest(dataBytes),runnerSha256:digest(await readFile(new URL(import.meta.url))),featureSha256:digest(await readFile(new URL('./wave-reconstruction-features.mjs',import.meta.url))),correctionStrength:.5,maximumFutureSamples:487}
await mkdir(out,{recursive:true});const rows=await loadProgress(out,identity),done=new Map(rows.map(r=>[r.id,r])),session=await ort.InferenceSession.create(model)
try{for(const c of data.cases){
 if(selected&&!selected.has(c.id))continue
 const rawBytes=await readFile(c.input),baseBytes=await readFile(c.baselineFile)
 if(digest(rawBytes)!==c.inputSha256||digest(baseBytes)!==c.baselineSha256)throw Error('Changed public replay input')
 if(done.has(c.id))continue
 const raw=readWav(rawBytes),base=readWav(baseBytes);if(raw.sampleRate!==48000||base.sampleRate!==48000||raw.samples.length!==base.samples.length)throw Error('Unaligned PCM')
 const n=raw.samples.length,features=new Float32Array(3*n),scale=new Float32Array(n),builder=new WaveReconstructionFeatures()
 for(let at=0;at<n;at+=128){const end=Math.min(n,at+128),r=builder.build(raw.samples.subarray(at,end),base.samples.subarray(at,end));scale.set(r.scale,at);for(let ch=0;ch<3;ch++)features.set(r.features.subarray(ch*(end-at),(ch+1)*(end-at)),ch*n+at)}
 const output=new Float32Array(n),window=new Float32Array(3*4608),times=[]
 for(let at=0;at<n;at+=480){
  window.fill(0);const begin=at-3648,lo=Math.max(0,begin),hi=Math.min(n,begin+4608)
  for(let ch=0;ch<3;ch++)window.set(features.subarray(ch*n+lo,ch*n+hi),ch*4608+lo-begin)
  const started=performance.now(),r=await session.run({features:new ort.Tensor('float32',window,[1,3,4608]),scale:new ort.Tensor('float32',scale.slice(at,at+480),[1,480])});times.push(performance.now()-started)
  if(r.correction.data.length!==480||!r.correction.data.every(Number.isFinite))throw Error('Invalid waveform correction')
  for(let i=0;i<480;i++)output[at+i]=base.samples[at+i]-.5*r.correction.data[i]
 }
 if(!output.every(Number.isFinite))throw Error('Invalid output waveform')
 const wav=writeWav(output,48000);await atomicWrite(resolve(out,c.id+'.wav'),wav);times.sort((a,b)=>a-b)
 const row={id:c.id,inputSha256:c.inputSha256,baselineSha256:c.baselineSha256,sha256:digest(wav),hops:times.length,headOnlyInferenceMs:{median:times[Math.floor(times.length*.5)],p95:times[Math.floor(times.length*.95)],p99:times[Math.floor(times.length*.99)],maximum:times.at(-1)}}
 rows.push(row);await saveProgress(out,identity,rows);console.log(JSON.stringify(row))
}}finally{await session.release()}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({...identity,complete:rows.length===(selected?selected.size:data.cases.length),rows,scope:'Offline head replay using exact original-primary WASM PCM. No microphone, actual browser playout, AEC or total-deadline certification. Extra future487 samples and compute cost must be budgeted before product use.'},null,2))
