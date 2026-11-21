// Independent original production PCM plus a component residual, aligned304.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const{SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),{SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts'),ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
const base='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',root=resolve(base,process.argv.includes('--tail')?'voice-noise-component-tail-post-20261023':'voice-noise-component-post-20261023'),corpus=resolve(root,'screen'),out=resolve(corpus,'component-post'),plan=JSON.parse(await readFile(resolve(root,'training-result.json'))),model=await readFile(resolve(base,'voice-production-ab-20261023/production-assets/smartnet-v54-psa.onnx')),manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes)
if(digest(model)!==plan.runtimeMainModelSha256)throw Error('Primary model identity changed')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const f32=b=>new Float32Array(b.buffer,b.byteOffset,b.byteLength/4),rows=[]
const identity={model:'component-post',modelSha256:digest(model),corpusSha256:digest(manifestBytes),profile:'protect12-bounded-v1',runnerSha256:digest(await readFile(new URL(import.meta.url))),complete:false}
await mkdir(out);const session=await ort.InferenceSession.create(model),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
try{for(const scene of manifest.cases){
 const bytes=await readFile(scene.input),raw=readWav(bytes).samples,maskBytes=await readFile(scene.componentMaskFile),gateBytes=await readFile(scene.gateFile)
 if(digest(maskBytes)!==scene.componentMaskSha256||digest(gateBytes)!==scene.gateSha256)throw Error('Component cache changed')
 const masks=f32(maskBytes),gate=f32(gateBytes),analysis=new SmartNetMultiresStft(),synthesis=new SmartNetMultiresStft(),noiseSynthesis=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection('protect12-bounded-v1')
 const spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),basePcm=new Float32Array(raw.length+48000),noisePcm=new Float32Array(basePcm.length),baseHop=new Float32Array(480),noiseHop=new Float32Array(480),component=new Float32Array(1028),probabilities=[]
 let hidden=new Float32Array(width),previous=new Float32Array(513)
 for(let at=0;at<basePcm.length;at+=480){
  block.fill(0);if(at<raw.length)block.set(raw.subarray(at,at+480));analysis.analyze(block,spectrum,fine)
  const r=await session.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out','auxiliary_logits'])
  hidden=r.hidden_out.data;previous=r.log_magnitude_out.data;guard.apply(fine,r.enhanced.data);component.fill(0)
  const offset=at/480*1028
  if(offset<masks.length)for(let i=0;i<1028;i+=2){const mr=masks[offset+i],mi=masks[offset+i+1],yr=r.enhanced.data[i],yi=r.enhanced.data[i+1];component[i]=yr*mr-yi*mi;component[i+1]=yr*mi+yi*mr}
  synthesis.synthesize(r.enhanced.data,baseHop);noiseSynthesis.synthesize(component,noiseHop);basePcm.set(baseHop,at);noisePcm.set(noiseHop,at);probabilities.push(1/(1+Math.exp(-r.auxiliary_logits.data[0])))
 }
 const reference=await readFile(scene.baselineFile);if(digest(reference)!==scene.baselineRecord.sha256)throw Error('Baseline changed');const expected=readWav(reference).samples,actual=basePcm.subarray(304,304+raw.length),delta=noisePcm.subarray(304,304+raw.length),output=new Float32Array(raw.length);let max=0,changed=0
 for(let i=0;i<raw.length;i++){max=Math.max(max,Math.abs(expected[i]-actual[i]));const lower=Math.min(actual[i],actual[i]*.25),upper=Math.max(actual[i],actual[i]*.25);output[i]=Math.max(lower,Math.min(upper,actual[i]-delta[i]*gate[i]));if(Math.abs(output[i])>Math.abs(actual[i]))throw Error('PCM amplification');if(output[i]!==actual[i])changed++}
 if(max>1e-7)throw Error('Primary PCM differs '+max)
 const wav=writeWav(output,48000),speechFile=scene.id+'-speech.json',speechBytes=Buffer.from(JSON.stringify(probabilities));await atomicWrite(resolve(out,scene.id+'.wav'),wav);await atomicWrite(resolve(out,speechFile),speechBytes)
 rows.push({id:scene.id,inputSha256:digest(bytes),sha256:digest(wav),frozenPrimaryPcmMaxDifference:max,changedSamples:changed,speechFile,speechSha256:digest(speechBytes)});await saveProgress(out,identity,rows);console.log(JSON.stringify(rows.at(-1)))
}}finally{await session.release()}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({...identity,complete:true,rows},null,2))
