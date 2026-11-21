// Exact original WASM/DSP/guard clocks plus the new past-fine-spectrum residual.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest,loadProgress,saveProgress} from './checkpoint.mjs'
import {CausalFineFilter} from './causal-fine-filter.ts'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const{SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),{SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts'),ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
const root=resolve(process.argv[2]),stem=process.argv[3]??'filter-800',candidate=process.argv[4]??'finefilter800';if(!/^[\w-]+$/.test(stem)||!/^[\w-]+$/.test(candidate))throw Error('Invalid model name');const corpus=resolve(root,'screen'),out=resolve(corpus,candidate),plan=JSON.parse(await readFile(resolve(root,'training-result.json'))),model=await readFile(resolve(root,stem+'.onnx')),manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes)
if(digest(model)!==plan.onnxSha256)throw Error('Frozen model mismatch')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const identity={model:candidate,modelSha256:digest(model),corpusSha256:digest(manifestBytes),profile:'protect12-bounded-v1',captureSpeechProbabilities:true,runnerSha256:digest(await readFile(new URL(import.meta.url))),filterDspSha256:digest(await readFile(new URL('./causal-fine-filter.ts',import.meta.url)))}
await mkdir(out);const rows=[],session=await ort.InferenceSession.create(model),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
try{for(const scene of manifest.cases){
 const inputBytes=await readFile(scene.input),raw=readWav(inputBytes).samples,analysis=new SmartNetMultiresStft(),baseSynth=new SmartNetMultiresStft(),filteredSynth=new SmartNetMultiresStft(),guardA=new SmartNetQuietProtection('protect12-bounded-v1'),guardB=new SmartNetQuietProtection('protect12-bounded-v1'),filter=new CausalFineFilter(),spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),aPcm=new Float32Array(480),bPcm=new Float32Array(480),basePcm=new Float32Array(raw.length+48000),filteredPcm=new Float32Array(raw.length+48000),probabilities=[]
 let hidden=new Float32Array(width),previous=new Float32Array(513),coefficientPeak=0
 for(let at=0;at<basePcm.length;at+=480){
  block.fill(0);if(at<raw.length)block.set(raw.subarray(at,at+480));analysis.analyze(block,spectrum,fine)
  const r=await session.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out','auxiliary_logits','fine_filter_coefficients'])
  hidden=r.hidden_out.data;previous=r.log_magnitude_out.data;const baseSpectrum=r.enhanced.data,filtered=baseSpectrum.slice(),coefficients=r.fine_filter_coefficients.data
  for(const v of coefficients)coefficientPeak=Math.max(coefficientPeak,Math.abs(v))
  filter.apply(fine,filtered,coefficients);guardA.apply(fine,baseSpectrum);guardB.apply(fine,filtered);baseSynth.synthesize(baseSpectrum,aPcm);filteredSynth.synthesize(filtered,bPcm);basePcm.set(aPcm,at);filteredPcm.set(bPcm,at);probabilities.push(1/(1+Math.exp(-r.auxiliary_logits.data[0])))
 }
 const referenceBytes=await readFile(scene.baselineFile);if(digest(referenceBytes)!==scene.baselineRecord.sha256)throw Error('Baseline changed');const expected=readWav(referenceBytes).samples,actual=basePcm.subarray(304,304+raw.length);let difference=0;for(let i=0;i<actual.length;i++)difference=Math.max(difference,Math.abs(actual[i]-expected[i]));if(difference>1e-7)throw Error('Frozen base PCM changed '+difference)
 const bytes=writeWav(filteredPcm.subarray(304,304+raw.length),48000),speechFile=scene.id+'-speech.json',speechBytes=Buffer.from(JSON.stringify(probabilities));await atomicWrite(resolve(out,scene.id+'.wav'),bytes);await atomicWrite(resolve(out,speechFile),speechBytes)
 rows.push({id:scene.id,inputSha256:digest(inputBytes),kind:scene.kind,speaker:scene.speaker,attenuationDb:scene.attenuationDb,sha256:digest(bytes),speechFile,speechSha256:digest(speechBytes),frozenBasePcmMaxDifference:difference,maxFilterCoefficient:coefficientPeak})
 await saveProgress(out,identity,rows);console.log(JSON.stringify(rows.at(-1)))
}}finally{await session.release()}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({...identity,complete:rows.length===manifest.cases.length,rows,boundary:'Current original model output independently compared inside the same graph; causal raw-fine history correction before unchanged guard/synthesis. Fixed304 alignment, no additional input buffering. Offline WASM only, not browser deadline/device/AEC proof.'},null,2))
