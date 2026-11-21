// Reuse frozen current-model spectra;no new inference,training or source fitting.
import {mkdir,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
import {sharpenEstimatedNoise} from './smartnet-postfilter.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const root=resolve(process.argv[2]),source=resolve(process.argv[3])
const plan=JSON.parse(await readFile(resolve(source,'plan-before-render.json')))
const cache=JSON.parse(await readFile(resolve(source,'cache-run.json')))
const verification=JSON.parse(await readFile(resolve(source,'verification.json')))
if(!cache.complete||verification.mainModelSha256Unchanged!==digest(await readFile('client/smartnet-assets/smartnet-v54-clicks-v1.onnx')))throw Error('Changed model/cache')
if(cache.dspSha256!==digest(await readFile('client/src/lib/audio/smartnetDsp.ts'))||cache.guardSha256!==digest(await readFile('client/src/lib/audio/smartnetQuietProtection.ts')))throw Error('Changed DSP/guard')
await mkdir(root)
const variants=[{name:'current',beta:0,guard:true},{name:'model-only-diagnostic',beta:0,guard:false},
 {name:'postfilter002',beta:.02,guard:true},{name:'postfilter010',beta:.1,guard:true}]
await atomicWrite(resolve(root,'plan-before-probe.json'),JSON.stringify({variants,cases:plan.cases,
 sourceCacheSha256:digest(await readFile(resolve(source,'cache-run.json'))),
 sourcePlanSha256:digest(await readFile(resolve(source,'plan-before-render.json'))),
 runnerSha256:digest(await readFile(new URL(import.meta.url))),filterSha256:digest(await readFile(new URL('./smartnet-postfilter.mjs',import.meta.url))),
 screen:{eventRmsMedianGainMinDb:.5,eventPeakMedianGainMinDb:1,cleanWholeRegressionMaxDb:.2,clean100msRegressionMaxDb:1},
 boundary:'All cached cases are reused development. Identical original NN spectra,actual source clock304samples. Model-only is diagnostic,not a candidate. Extra attenuation curve acts before unchanged quiet guard. Original qualification gates remain separate;no app change/training.'},null,2))
for(const v of variants)await mkdir(resolve(root,v.name))
const rows=[]
for(const scene of plan.cases){
 const record=cache.rows.find(r=>r.id===scene.id),inputBytes=await readFile(scene.input)
 if(!record||digest(inputBytes)!==scene.inputSha256)throw Error('Changed source/case')
 const {samples,sampleRate}=readWav(inputBytes);if(sampleRate!==48000||samples.length!==480000)throw Error('Wrong source clock')
 const bytes=await readFile(resolve(source,'cache',scene.id,'enhanced.f32'))
 if(digest(bytes)!==record.hashes.enhanced)throw Error('Changed frozen NN spectrum')
 const enhanced=new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length))
 if(enhanced.length!==record.frames.length*1028)throw Error('Wrong cache shape')
 const offsets=new Map(record.frames.map((f,i)=>[f,i*1028]))
 const states=variants.map(v=>({...v,framer:new SmartNetMultiresStft(),
  protection:v.guard?new SmartNetQuietProtection('protect12-bounded-v1'):null,pcm:new Float32Array(528000),hop:new Float32Array(480)}))
 const analysis=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1026),fine=new Float32Array(1028)
 for(let at=0;at<528000;at+=480){
  block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));analysis.analyze(block,long,fine)
  const offset=offsets.get(at/480)
  if(offset===undefined&&fine.some(v=>v!==0))throw Error('Cache omitted a nonzero source frame')
  const y=offset===undefined?new Float32Array(1028):enhanced.subarray(offset,offset+1028)
  for(const s of states){
   const output=Float32Array.from(y);sharpenEstimatedNoise(fine,output,s.beta)
   s.protection?.apply(fine,output);s.framer.synthesize(output,s.hop);s.pcm.set(s.hop,at)
  }
 }
 const outputs={}
 for(const s of states){
  const bytes=writeWav(s.pcm.subarray(304,480304),48000)
  if(s.name==='current'&&digest(bytes)!==record.baselineSha256)throw Error('Control did not reproduce frozen baseline exactly:'+scene.id)
  const path=resolve(root,s.name,scene.id+'.wav');await atomicWrite(path,bytes);outputs[s.name]={path,sha256:digest(bytes)}
 }
 rows.push({id:scene.id,outputs,controlReproducedExactly:true})
 await atomicWrite(resolve(root,'progress.json'),JSON.stringify({done:rows.length,total:plan.cases.length},null,2))
 if(rows.length%12===0)console.log(JSON.stringify({done:rows.length,total:plan.cases.length}))
}
await atomicWrite(resolve(root,'render-run.json'),JSON.stringify({complete:true,rows},null,2))
console.log(JSON.stringify({complete:true,cases:rows.length,controlExact:true,training:false}))
