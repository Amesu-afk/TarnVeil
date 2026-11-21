// Invoke with --experimental-transform-types to run the current production DSP.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {dirname,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const [corpusArg,modelArg='smartnet-v54-psa',modelPathArg,idsArg,captureArg]=process.argv.slice(2)
if(!corpusArg||!/^[\w-]+$/.test(modelArg))throw Error('Usage: node --experimental-transform-types run-click.mjs corpus/click model-name')
const client=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),corpus=resolve(corpusArg),outputDir=resolve(corpus,modelArg)
const {SmartNetMultiresStft,SMARTNET_SUBFRAME_DELAY}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const ort=await import(pathToFileURL(resolve(client,'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')))
ort.env.wasm.wasmPaths=pathToFileURL(resolve(client,'node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const model=await readFile(modelPathArg?resolve(modelPathArg):resolve(client,'smartnet-assets',modelArg+'.onnx')),manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes)
const captureSpeech=idsArg==='--speech-probabilities'||captureArg==='--speech-probabilities'
const selected=idsArg&&idsArg!=='--speech-probabilities'?new Set(idsArg.split(',')):null
if(selected&&[...selected].some(id=>!manifest.cases.some(scene=>scene.id===id)))throw Error('Unknown selected scene')
const session=await ort.InferenceSession.create(model,{executionProviders:['wasm'],graphOptimizationLevel:'all'}),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
const hashSource=async path=>digest(await readFile(path))
const identity={model:modelArg,modelSha256:digest(model),corpusSha256:digest(manifestBytes),profile:'protect12-bounded-v1',dspSha256:await hashSource(resolve(client,'src/lib/audio/smartnetDsp.ts')),guardSha256:await hashSource(resolve(client,'src/lib/audio/smartnetQuietProtection.ts')),runnerSha256:await hashSource(fileURLToPath(import.meta.url)),checkpointSha256:digest(await readFile(new URL('./checkpoint.mjs',import.meta.url))),...(captureSpeech?{captureSpeechProbabilities:true}:{})}
await mkdir(outputDir,{recursive:true});const rows=await loadProgress(outputDir,identity),done=new Map(rows.map(r=>[r.id,r]))
try{for(const scene of manifest.cases){
  if(selected&&!selected.has(scene.id))continue
  const inputBytes=await readFile(resolve(corpus,scene.input)),previousRow=done.get(scene.id)
  if(previousRow){if(previousRow.inputSha256!==digest(inputBytes))throw Error('Changed source');console.log(JSON.stringify({id:scene.id,resumed:true}));continue}
  const {samples,sampleRate}=readWav(inputBytes)
  if(sampleRate!==48000||!samples.every(Number.isFinite))throw Error('Invalid input')
  const framer=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection('protect12-bounded-v1'),spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),produced=new Float32Array(480),result=new Float32Array(samples.length+48000)
  let hidden=new Float32Array(width),previous=new Float32Array(513);const started=performance.now(),probabilities=[]
  for(let at=0;at<result.length;at+=480){
    block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));framer.analyze(block,spectrum,fine)
    const r=await session.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},captureSpeech?['enhanced','hidden_out','log_magnitude_out','auxiliary_logits']:['enhanced','hidden_out','log_magnitude_out'])
    if(captureSpeech){const value=1/(1+Math.exp(-r.auxiliary_logits.data[0]));if(!Number.isFinite(value))throw Error('Invalid speech probability');probabilities.push(value)}
    hidden=r.hidden_out.data;previous=r.log_magnitude_out.data;guard.apply(fine,r.enhanced.data);framer.synthesize(r.enhanced.data,produced);result.set(produced,at)
  }
  if(!result.every(Number.isFinite))throw Error('Invalid model output')
  const output=writeWav(result.subarray(SMARTNET_SUBFRAME_DELAY,SMARTNET_SUBFRAME_DELAY+samples.length),48000)
  await atomicWrite(resolve(outputDir,scene.id+'.wav'),output)
  let speech={}
  if(captureSpeech){const file=scene.id+'-speech.json',bytes=Buffer.from(JSON.stringify(probabilities));await atomicWrite(resolve(outputDir,file),bytes);speech={speechFile:file,speechSha256:digest(bytes)}}
  rows.push({id:scene.id,inputSha256:digest(inputBytes),kind:scene.kind,speaker:scene.speaker,attenuationDb:scene.attenuationDb,ms:performance.now()-started,sha256:digest(output),...speech})
  await saveProgress(outputDir,identity,rows)
  console.log(JSON.stringify(rows.at(-1)))
}}finally{await session.release()}
await atomicWrite(resolve(outputDir,'run.json'),JSON.stringify({...identity,boundary:manifest.boundary,requestedSceneIds:selected?[...selected]:null,complete:rows.length===manifest.cases.length,rows},null,2))
