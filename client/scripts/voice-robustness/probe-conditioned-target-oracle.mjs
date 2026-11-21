// Diagnostic ceiling only: paired clean speech is unavailable in a call.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
const base='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',root=resolve(base,'voice-conditioned-target-oracle-20261023')
const manifestBytes=await readFile(resolve(base,'voice-conditioned-residual-v2-20261023/screen/cases.json')),manifest=JSON.parse(manifestBytes)
const modelBytes=await readFile(resolve(base,'voice-production-ab-20261023/production-assets/smartnet-v54-psa.onnx'))
await mkdir(root)
await atomicWrite(resolve(root,'plan-before-replay.json'),JSON.stringify({modelSha256:digest(modelBytes),corpusSha256:digest(manifestBytes),
 correctionStrength:.5,configurations:['paired-neural-average-before-mixed-quiet-guard','paired-final-average-after-quiet-guard'],
 runnerSha256:digest(await readFile(new URL(import.meta.url))),
 scope:'Oracle diagnostic only. True paired clean primary output, unavailable in a call. Not a trained model or deployable audio example. Tests target placement rather than attainable model quality.'},null,2))
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const session=await ort.InferenceSession.create(modelBytes),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
const clean=new Map(),rows=[]
const neuralFeed=(spectrum,fine,hidden,previous)=>({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])})
try{for(const scene of manifest.cases){
 const bytes=await readFile(scene.input),{samples:raw,sampleRate}=readWav(bytes)
 if(sampleRate!==48000||digest(bytes)!==scene.originalInputSha256)throw Error('Changed source')
 const reference=await readFile(scene.baselineFile)
 if(digest(reference)!==scene.baselineRecord.sha256)throw Error('Changed baseline')
 const expected=readWav(reference).samples,framer=new SmartNetMultiresStft(),baseSynth=new SmartNetMultiresStft(),preSynth=new SmartNetMultiresStft(),postSynth=new SmartNetMultiresStft()
 const baseGuard=new SmartNetQuietProtection('protect12-bounded-v1'),preGuard=new SmartNetQuietProtection('protect12-bounded-v1')
 const spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),hop=new Float32Array(480)
 const length=raw.length+48000,basePcm=new Float32Array(length),prePcm=new Float32Array(length),postPcm=new Float32Array(length),cache=scene.kind==='control'?{neural:new Float32Array(length/480*1028),guarded:new Float32Array(length/480*1028)}:null
 const paired=scene.kind==='mixture'?clean.get('clean-'+scene.speaker+'-a'+scene.attenuationDb):null
 if(scene.kind==='mixture'&&!paired)throw Error('Clean cache missing')
 let hidden=new Float32Array(width),previous=new Float32Array(513)
 const beforeEnergy=new Float64Array(length/240),afterEnergy=new Float64Array(length/240)
 for(let at=0;at<length;at+=480){
  block.fill(0);if(at<raw.length)block.set(raw.subarray(at,at+480));framer.analyze(block,spectrum,fine)
  const r=await session.run(neuralFeed(spectrum,fine,hidden,previous),['enhanced','hidden_out','log_magnitude_out'])
  hidden=r.hidden_out.data;previous=r.log_magnitude_out.data
  const y=r.enhanced.data,offset=at/480*1028
  if(cache){cache.neural.set(y,offset);baseGuard.apply(fine,y);cache.guarded.set(y,offset);baseSynth.synthesize(y,hop);basePcm.set(hop,at);continue}
  const candidate=y.slice()
  for(let i=0;i<1028;i++){
   candidate[i]=.5*(y[i]+paired.neural[offset+i])
   beforeEnergy[at/240+Math.floor(i/514)]+=(y[i]-candidate[i])**2
  }
  baseGuard.apply(fine,y);preGuard.apply(fine,candidate)
  const post=y.slice()
  for(let i=0;i<1028;i++){
   afterEnergy[at/240+Math.floor(i/514)]+=(y[i]-candidate[i])**2
   post[i]=.5*(y[i]+paired.guarded[offset+i])
  }
  baseSynth.synthesize(y,hop);basePcm.set(hop,at);preSynth.synthesize(candidate,hop);prePcm.set(hop,at);postSynth.synthesize(post,hop);postPcm.set(hop,at)
 }
 const actual=basePcm.subarray(304,304+raw.length);let maximum=0
 for(let i=0;i<actual.length;i++)maximum=Math.max(maximum,Math.abs(actual[i]-expected[i]))
 if(maximum>1e-7)throw Error('Baseline mismatch '+maximum)
 if(cache){clean.set(scene.id,cache);console.log(JSON.stringify({id:scene.id,baselineMaximum:maximum,cached:true}));continue}
 const row={id:scene.id,baselineMaximum:maximum,variants:{}}
 for(const [name,pcm] of [['pre-guard',prePcm],['post-guard',postPcm]]){
  const wav=writeWav(pcm.subarray(304,304+raw.length),48000),file=scene.id+'-'+name+'.wav';await atomicWrite(resolve(root,file),wav);row.variants[name]={file,sha256:digest(wav)}
 }
 const diagnostic=JSON.stringify({beforeEnergy:[...beforeEnergy],afterEnergy:[...afterEnergy]})
 await atomicWrite(resolve(root,scene.id+'-guard-energy.json'),diagnostic)
 rows.push(row);console.log(JSON.stringify(row))
}}finally{await session.release()}
await atomicWrite(resolve(root,'run.json'),JSON.stringify({complete:true,rows,corpusSha256:digest(manifestBytes),modelSha256:digest(modelBytes)},null,2))
