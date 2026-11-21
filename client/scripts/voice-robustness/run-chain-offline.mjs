// Same frozen SmartNet DSP/model/profile as the app, before async playout.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Fast}=await import('./fast-return-echo.ts')
const {SmartNetMultiresStft,SMARTNET_SUBFRAME_DELAY}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const [corpusArg,outArg]=process.argv.slice(2),corpus=resolve(corpusArg),out=resolve(outArg);await mkdir(out,{recursive:true})
const manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes),model=await readFile(new URL('../../smartnet-assets/smartnet-v54-psa.onnx',import.meta.url))
const sources={};for(const name of ['fast-return-echo.ts','fast-spectral-return-presence.ts','stable-return-echo.ts','return-presence.ts','reference-evidence.ts','checkpoint.mjs','run-chain-offline.mjs'])sources[name]=digest(await readFile(new URL(name,import.meta.url)))
for(const name of ['smartnetDsp.ts','smartnetQuietProtection.ts','gtcrnDsp.ts'])sources[name]=digest(await readFile(new URL('../../src/lib/audio/'+name,import.meta.url)))
const identity={sources,modelSha256:digest(model),corpusSha256:digest(manifestBytes),quietProtection:'protect12-bounded-v1',fixedModelAlignmentSamples:SMARTNET_SUBFRAME_DELAY,fastSourceWaveformDelaySamples:0}
if(identity.modelSha256!=='37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce')throw Error('Unexpected production model')
const ort=await import(new URL('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs',import.meta.url));ort.env.wasm.wasmPaths=new URL('../../node_modules/onnxruntime-web/dist/',import.meta.url).href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const session=await ort.InferenceSession.create(model,{executionProviders:['wasm'],graphOptimizationLevel:'all'}),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
const rows=await loadProgress(out,identity),done=new Map(rows.map(r=>[r.id,r]))
async function denoise(samples){
 const framer=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection('protect12-bounded-v1'),spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),produced=new Float32Array(480),result=new Float32Array(samples.length+48000)
 let hidden=new Float32Array(width),previous=new Float32Array(513)
 for(let at=0;at<result.length;at+=480){block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));framer.analyze(block,spectrum,fine);const r=await session.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out']);hidden=r.hidden_out.data;previous=r.log_magnitude_out.data;guard.apply(fine,r.enhanced.data);framer.synthesize(r.enhanced.data,produced);result.set(produced,at)}
 return result.slice(SMARTNET_SUBFRAME_DELAY,SMARTNET_SUBFRAME_DELAY+samples.length)
}
try{for(const scene of manifest.cases){
 const inputBytes=await readFile(resolve(corpus,scene.input)),referenceBytes=await readFile(resolve(corpus,scene.reference)),x=readWav(inputBytes).samples,r=readWav(referenceBytes).samples,fast=new Float32Array(x.length),p=new Fast()
 for(let at=0;at<x.length;at+=480)p.process(r.subarray(at,at+480),x.subarray(at,at+480),fast.subarray(at,at+480))
 if(p.state!=='active')throw Error('Echo filter failed')
 for(const [variant,data]of [['fast',fast],['baseline',x],['chain',fast]]){
  const id=scene.id+'--'+variant,hashes={inputSha256:digest(inputBytes),referenceSha256:digest(referenceBytes)}
  if(done.has(id)){if(Object.entries(hashes).some(([k,v])=>done.get(id)[k]!==v))throw Error('Changed source');continue}
  const started=performance.now(),y=variant==='fast'?data:await denoise(data);if(!y.every(Number.isFinite))throw Error('Nonfinite')
  const bytes=writeWav(y,48000);await atomicWrite(resolve(out,id+'.wav'),bytes);rows.push({id,sceneId:scene.id,variant,...hashes,sha256:digest(bytes),ms:performance.now()-started});await saveProgress(out,identity,rows);console.log(JSON.stringify(rows.at(-1)))
 }
}}finally{await session.release()}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({...identity,rows,boundary:'Offline deterministic model/DSP comparison. One fixed304sample SmartNet synthesis alignment, no browser playout, native AEC, RTP or device timing. Same unmodified production model and quiet guard. No target is supplied to filters.'},null,2))
