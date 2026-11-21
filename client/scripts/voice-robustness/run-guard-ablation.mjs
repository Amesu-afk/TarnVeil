// Isolate quiet-protection changes; never alter the selected production profile.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {dirname,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const [corpusArg,baseModel,modelArg]=process.argv.slice(2)
if(!corpusArg||!baseModel||!/^[\w-]+$/.test(baseModel))throw Error('Usage: run-guard-ablation.mjs corpus/click frozen-base-model [model.onnx]')
const client=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),corpus=resolve(corpusArg),modelName=baseModel+'-guard-off',folder=resolve(corpus,modelName)
const {SmartNetMultiresStft,SMARTNET_SUBFRAME_DELAY}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const ort=await import(pathToFileURL(resolve(client,'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')))
ort.env.wasm.wasmPaths=pathToFileURL(resolve(client,'node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const modelBytes=await readFile(modelArg?resolve(modelArg):resolve(client,'smartnet-assets',baseModel+'.onnx')),manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes),baselineBytes=await readFile(resolve(corpus,baseModel,'run.json')),baseline=JSON.parse(baselineBytes)
if(digest(modelBytes)!==baseline.modelSha256||digest(manifestBytes)!==baseline.corpusSha256||baseline.profile!=='protect12-bounded-v1')throw Error('Baseline mismatch')
const hashFile=async name=>digest(await readFile(new URL(name,import.meta.url)))
const identity={model:modelName,modelSha256:digest(modelBytes),profile:'none-research-ablation',corpusSha256:digest(manifestBytes),baselineRunSha256:digest(baselineBytes),dspSha256:await hashFile('../../src/lib/audio/smartnetDsp.ts'),guardSha256:await hashFile('../../src/lib/audio/smartnetQuietProtection.ts'),runnerSha256:await hashFile('./run-guard-ablation.mjs'),checkpointSha256:await hashFile('./checkpoint.mjs')}
if(identity.dspSha256!==baseline.dspSha256||identity.guardSha256!==baseline.guardSha256)throw Error('Changed DSP since baseline')
await mkdir(folder,{recursive:true});const rows=await loadProgress(folder,identity),done=new Map(rows.map(r=>[r.id,r]))
const session=await ort.InferenceSession.create(modelBytes,{executionProviders:['wasm'],graphOptimizationLevel:'all'}),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
try{for(const scene of manifest.cases){
  const inputBytes=await readFile(resolve(corpus,scene.input)),old=done.get(scene.id)
  if(old){if(old.inputSha256!==digest(inputBytes))throw Error('Changed source');continue}
  const input=readWav(inputBytes),framer=new SmartNetMultiresStft(),rawFramer=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection('protect12-bounded-v1')
  if(input.sampleRate!==48000||!input.samples.every(Number.isFinite))throw Error('Invalid input')
  const spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),wetBlock=new Float32Array(480),rawBlock=new Float32Array(480),wet=new Float32Array(input.samples.length+48000),raw=new Float32Array(wet.length)
  let hidden=new Float32Array(width),previous=new Float32Array(513),changedBlocks=0
  for(let at=0;at<wet.length;at+=480){
    block.fill(0);if(at<input.samples.length)block.set(input.samples.subarray(at,at+480));framer.analyze(block,spectrum,fine)
    const r=await session.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out'])
    hidden=r.hidden_out.data;previous=r.log_magnitude_out.data
    const unguarded=r.enhanced.data.slice();rawFramer.synthesize(unguarded,rawBlock);raw.set(rawBlock,at)
    guard.apply(fine,r.enhanced.data);if(unguarded.some((v,i)=>v!==r.enhanced.data[i]))changedBlocks++
    framer.synthesize(r.enhanced.data,wetBlock);wet.set(wetBlock,at)
  }
  const aligned=x=>x.subarray(SMARTNET_SUBFRAME_DELAY,SMARTNET_SUBFRAME_DELAY+input.samples.length),protectedBytes=writeWav(aligned(wet),48000),expected=baseline.rows.find(r=>r.id===scene.id)
  if(!expected||digest(protectedBytes)!==expected.sha256||digest(await readFile(resolve(corpus,baseModel,scene.id+'.wav')))!==expected.sha256)throw Error('Protected reproduction differs: '+scene.id)
  if(!raw.every(Number.isFinite))throw Error('Invalid raw output')
  const output=writeWav(aligned(raw),48000);await atomicWrite(resolve(folder,scene.id+'.wav'),output)
  rows.push({id:scene.id,kind:scene.kind,attenuationDb:scene.attenuationDb,inputSha256:digest(inputBytes),protectedMatchesFrozen:true,changedBlocks,sha256:digest(output)});await saveProgress(folder,identity,rows);console.log(JSON.stringify(rows.at(-1)))
}}finally{await session.release()}
await atomicWrite(resolve(folder,'run.json'),JSON.stringify({...identity,boundary:'Quiet guard removed only in research runner. Model inference shared between raw and protected synthesis. Every protected output must match the frozen baseline byte for byte. No application changes or promotion.',rows},null,2))
