// Fixed frequency-local real attenuation, with no event-wide confidence gate.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest,saveProgress} from './checkpoint.mjs'
import {ConditionedResidualFeatures} from './conditioned-residual-features.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft,SMARTNET_SUBFRAME_DELAY}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
const onsetCheck=process.argv.includes('--learnability-onsets')
const base='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',root=resolve(base,onsetCheck?'voice-learnability-v1-20261023':'voice-projective-residual-20261023'),corpus=resolve(root,onsetCheck?'onset-screen':'screen'),out=resolve(corpus,'component-post')
const training=JSON.parse(await readFile(resolve(root,'training-result.json'))),plan=JSON.parse(await readFile(resolve(root,'plan-before-training.json')))
const primaryBytes=await readFile(resolve(base,'voice-production-ab-20261023/production-assets/smartnet-v54-psa.onnx')),residualBytes=await readFile(resolve(root,onsetCheck?'projection-3000.onnx':'projection-4000.onnx'))
const manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes)
if(digest(primaryBytes)!==training.runtimeMainModelSha256||digest(residualBytes)!==training.onnxSha256||SMARTNET_SUBFRAME_DELAY!==304)throw Error('Changed model or alignment')
const identity={model:onsetCheck?'learnability-v1-onset-diagnostic':'projective-residual',modelSha256:digest(primaryBytes),residualModelSha256:digest(residualBytes),corpusSha256:digest(manifestBytes),profile:'protect12-bounded-v1',inference:plan.inference,
 dspSha256:digest(await readFile('client/src/lib/audio/smartnetDsp.ts')),guardSha256:digest(await readFile('client/src/lib/audio/smartnetQuietProtection.ts')),
 featureSha256:digest(await readFile(new URL('./conditioned-residual-features.mjs',import.meta.url))),runnerSha256:digest(await readFile(new URL(import.meta.url))),complete:false}
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
await mkdir(out)
const primary=await ort.InferenceSession.create(primaryBytes),residual=await ort.InferenceSession.create(residualBytes),width=primary.inputMetadata[primary.inputNames.indexOf('hidden')].shape.at(-1),rows=[]
try{for(const scene of manifest.cases){
 const inputBytes=await readFile(scene.input),{samples:raw,sampleRate}=readWav(inputBytes)
 if(sampleRate!==48000||!raw.every(Number.isFinite)||digest(inputBytes)!==scene.originalInputSha256)throw Error('Changed source')
 const analysis=new SmartNetMultiresStft(),baseSynth=new SmartNetMultiresStft(),candidateSynth=new SmartNetMultiresStft()
 const baseGuard=new SmartNetQuietProtection(identity.profile),candidateGuard=new SmartNetQuietProtection(identity.profile),features=new ConditionedResidualFeatures()
 const spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),baseHop=new Float32Array(480),candidateHop=new Float32Array(480),candidateSpectrum=new Float32Array(1028)
 const basePcm=new Float32Array(raw.length+48000),candidatePcm=new Float32Array(basePcm.length),probabilities=[]
 let hidden=new Float32Array(width),previous=new Float32Array(513),headHidden=new Float32Array(96),appliedBins=0,headMs=0,primaryMs=0,maximumRemoval=0,minimumGain=1
 for(let at=0;at<basePcm.length;at+=480){
  block.fill(0);if(at<raw.length)block.set(raw.subarray(at,at+480));analysis.analyze(block,spectrum,fine)
  let started=performance.now()
  const r=await primary.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'])
  primaryMs+=performance.now()-started;hidden=r.hidden_out.data;previous=r.log_magnitude_out.data
  const neural=r.enhanced.data,featureData=features.build(fine,neural)
  started=performance.now()
  const h=await residual.run({features:new ort.Tensor('float32',featureData,[1,8,257,2]),hidden:new ort.Tensor('float32',headHidden,[1,1,96])})
  headMs+=performance.now()-started;headHidden=h.hidden_out.data
  const logits=h.removal_logits.data
  if(logits.length!==514||!logits.every(Number.isFinite))throw Error('Invalid removal logits')
  for(let i=0;i<514;i++){
   const p=1/(1+Math.exp(-logits[i])),removal=Math.max(0,(p-identity.inference.removalDeadZone)/(1-identity.inference.removalDeadZone)),gain=1-identity.inference.correctionStrength*removal
   if(gain<.5||gain>1)throw Error('Unbounded spectral gain')
   if(removal>0)appliedBins++;maximumRemoval=Math.max(maximumRemoval,removal);minimumGain=Math.min(minimumGain,gain)
   candidateSpectrum[i*2]=neural[i*2]*gain;candidateSpectrum[i*2+1]=neural[i*2+1]*gain
  }
  baseGuard.apply(fine,neural);candidateGuard.apply(fine,candidateSpectrum)
  baseSynth.synthesize(neural,baseHop);candidateSynth.synthesize(candidateSpectrum,candidateHop);basePcm.set(baseHop,at);candidatePcm.set(candidateHop,at)
  probabilities.push(1/(1+Math.exp(-r.auxiliary_logits.data[0])))
 }
 const referenceBytes=await readFile(scene.baselineFile)
 if(digest(referenceBytes)!==scene.baselineRecord.sha256)throw Error('Changed baseline')
 const expected=readWav(referenceBytes).samples,actual=basePcm.subarray(304,304+raw.length),output=candidatePcm.subarray(304,304+raw.length)
 if(expected.length!==actual.length||!output.every(Number.isFinite))throw Error('Invalid output')
 let max=0,changed=0
 for(let i=0;i<actual.length;i++){max=Math.max(max,Math.abs(expected[i]-actual[i]));if(output[i]!==actual[i])changed++}
 if(max>1e-7)throw Error('Baseline PCM mismatch '+max)
 const wav=writeWav(output,48000),speechFile=scene.id+'-speech.json',speechBytes=Buffer.from(JSON.stringify(probabilities))
 await atomicWrite(resolve(out,scene.id+'.wav'),wav);await atomicWrite(resolve(out,speechFile),speechBytes)
 const row={id:scene.id,inputSha256:digest(inputBytes),sha256:digest(wav),frozenPrimaryPcmMaxDifference:max,changedSamples:changed,appliedBins,totalBins:basePcm.length/480*514,maximumRemoval,minimumGain,primaryMs,headMs,speechFile,speechSha256:digest(speechBytes)}
 rows.push(row);await saveProgress(out,identity,rows);console.log(JSON.stringify(row))
}}finally{await primary.release();await residual.release()}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({...identity,complete:true,rows,boundary:'Known public development, same primary/guard/DSP. Real attenuation bounded per frequency before synthesis; PCM peaks and speech quality must still be evaluated. No live microphone or browser deadline proof.'},null,2))
