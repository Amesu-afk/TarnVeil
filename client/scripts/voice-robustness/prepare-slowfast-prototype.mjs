import {mkdir,readFile,copyFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const [labArg,rootArg]=process.argv.slice(2),lab=resolve(labArg),root=resolve(rootArg)
const old=resolve(lab,'voice-continuous-logit-20261024')
const previous=JSON.parse(await readFile(resolve(old,'plan-before-render.json')))
const grid=JSON.parse(await readFile(resolve(old,'training-grid.json')))
const baseline=JSON.parse(await readFile(resolve(old,'cache-run.json')))
if(!grid.complete||!baseline.complete||previous.cases.length!==72)throw Error('Incomplete source study')
const dspHash=digest(await readFile('client/src/lib/audio/smartnetDsp.ts'))
if(grid.dspSha256!==dspHash||baseline.dspSha256!==dspHash)throw Error('Changed DSP')
await mkdir(root)
const sourceNames=['slowfast_waveform_model.py','test_slowfast_waveform_model.py','prepare-slowfast-prototype.mjs','train-slowfast-prototype.py']
const sourceSha256={}
for(const name of sourceNames){const bytes=await readFile(new URL(name,import.meta.url));sourceSha256[name]=digest(bytes);await copyFile(new URL(name,import.meta.url),resolve(root,name))}
const plan={seed:2026102404,steps:1600,snapshots:[400,1600],finalSnapshot:1600,
 architecture:'Existing SmartNet encoder/GRU supplies512D slow context. Trainable192-channel4ms DCT-initialized waveform analysis/synthesis at1ms stride;64D slow projection fused before7 causal dilated temporal blocks and shared waveform decoder. Signed latent carrier correction plus additive latent reconstruction, raw identity skip.',
 distinction:'Learns an analysis/synthesis basis and fuses internal pretrained speech context before waveform decoding. Does not receive the finished SmartNet audio as a postfilter. Initial400steps freeze slow backbone;1200joint steps update encoder/GRU and fast bank/decoder.',
 sampleRate:48000,bankSamples:192,strideSamples:48,conservativeMaximumFutureSamples:191,
 timing:'Fast frame sees only slow hops completed by the end of its raw analysis window. OLA analysis/synthesis gives max191samples future support. Runtime buffering, branch synchronization and compute have not been ported or certified.',
 training:'48 fixed public train scenes,24 already exposed development. Each training example uses raw/paired clean/physical noise triplet, full11s including original source prefix and1sflush. No state truncation or reset at a click. Six task strata: normal/quiet mouse,normal/quiet keyboard,clean control,noise only.',
 loss:'Known-noise-support waveform reconstruction,10ms error tail,off-event preservation,paired-clean whole/100ms preservation,noise-only output-to-zero,multiresolution speech magnitude,bank perfect-reconstruction regularizer. Separate clean/noise are labels and controls only.',
 optimizer:{kind:'AdamW',fastLearningRate:.0003,slowJointLearningRate:.00001,weightDecay:0,gradientClip:3},
 gates:{trainMedianEventErrorGainVsRawMinDb:3,cleanWholeRegressionVsCurrentMaxDb:.2,cleanWorst100msRegressionVsCurrentMaxDb:1,quietMixtureRegressionVsCurrentMaxDb:.2,eventMedianGainVsCurrentMinDb:1,eventP10RegressionVsCurrentMaxDb:.2},
 sourceSha256,sourceManifestSha256:digest(await readFile(resolve(old,'plan-before-render.json'))),dspSha256:dspHash,
 baselineModelSha256:previous.modelSha256,baselineGuardSha256:baseline.guardSha256,
 boundary:'Architecture learnability experiment only. No reserved p295/p300/p302,personal audio,new microphone,app changes,publication or production update. Current baseline is neural+quiet guard, not full pause/leveler/captureAEC/codec/call. Passing tests/learning metrics is not listening or device acceptance.'}
await atomicWrite(resolve(root,'plan-before-preparation.json'),JSON.stringify(plan,null,2))
const registry=new Map(),gridMap=new Map(grid.rows.map(r=>[r.id,r])),baseMap=new Map(baseline.rows.map(r=>[r.id,r]))
for(const scene of previous.cases){
 const r=gridMap.get(scene.id),folder=resolve(old,'cache',scene.id)
 if(!registry.has(scene.inputSha256)){
  for(const field of ['long','fine'])if(digest(await readFile(resolve(folder,'full-'+field+'.f32')))!==r.hashes[field])throw Error('Changed original grid')
  registry.set(scene.inputSha256,{wave:scene.input,waveSha256:scene.inputSha256,long:resolve(folder,'full-long.f32'),fine:resolve(folder,'full-fine.f32'),hashes:r.hashes})
 }
}
const cases=[]
for(const scene of previous.cases){
 const keys={}
 for(const field of ['input','target','noise']){
  const bytes=await readFile(scene[field]),sha=digest(bytes);if(sha!==scene[field+'Sha256'])throw Error('Changed public source')
  const {samples,sampleRate}=readWav(bytes);if(sampleRate!==48000||samples.length!==480000||!samples.every(Number.isFinite))throw Error('Invalid wave')
  keys[field]=sha
  if(!registry.has(sha)){
   const folder=resolve(root,'grids',sha);await mkdir(folder,{recursive:true})
   const framer=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1100*1026),fine=new Float32Array(1100*1028)
   for(let frame=0;frame<1100;frame++){const at=frame*480;block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));framer.analyze(block,long.subarray(frame*1026,(frame+1)*1026),fine.subarray(frame*1028,(frame+1)*1028))}
   const hashes={}
   for(const[name,data]of Object.entries({long,fine})){const bytes=Buffer.from(data.buffer);await atomicWrite(resolve(folder,name+'.f32'),bytes);hashes[name]=digest(bytes)}
   registry.set(sha,{wave:scene[field],waveSha256:sha,long:resolve(folder,'long.f32'),fine:resolve(folder,'fine.f32'),hashes})
  }
 }
 const base=baseMap.get(scene.id),baselineFile=resolve(old,scene.id+'.wav')
 if(digest(await readFile(baselineFile))!==base.baselineSha256)throw Error('Changed current output')
 cases.push({...scene,registry:keys,baselineFile,baselineSha256:base.baselineSha256})
}
await atomicWrite(resolve(root,'corpus.json'),JSON.stringify({cases,registry:Object.fromEntries(registry),planSha256:digest(await readFile(resolve(root,'plan-before-preparation.json')))},null,2))
console.log(JSON.stringify({cases:cases.length,uniqueWaveforms:registry.size,root}))
