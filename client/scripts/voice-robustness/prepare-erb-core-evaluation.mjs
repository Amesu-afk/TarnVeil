import {mkdir,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const root=resolve(process.argv[2]),before=JSON.parse(await readFile(resolve(root,'cases-before-training.json'))),plan=JSON.parse(await readFile(resolve(root,'plan-before-training.json')))
const baseline=JSON.parse(await readFile(resolve(root,'new-validation/current-reference/run.json')))
if(!baseline.complete||baseline.rows.length!==24||baseline.modelSha256!==plan.baselineModelSha256||baseline.dspSha256!==plan.dspSha256||baseline.guardSha256!==plan.guardSha256)throw Error('Invalid current-model validation baseline')
if(baseline.corpusSha256!==digest(await readFile(resolve(root,'new-validation/cases.json'))))throw Error('Changed frozen validation')
const registry={...before.registry},cases=[]
for(const original of before.cases){
 const scene={...original},keys={}
 if(scene.evaluationGroup==='new24'){
  const r=baseline.rows.find(r=>r.id===scene.id);if(!r||r.inputSha256!==scene.inputSha256)throw Error('Wrong baseline input')
  scene.baselineSha256=r.sha256
 }
 if(digest(await readFile(scene.baselineFile))!==scene.baselineSha256)throw Error('Changed baseline WAV')
 for(const field of ['input','target','noise']){
  const bytes=await readFile(scene[field]),sha=digest(bytes);if(sha!==scene[field+'Sha256'])throw Error('Changed source')
  keys[field]=sha
  if(!registry[sha]){
   const {samples,sampleRate}=readWav(bytes);if(sampleRate!==48000||samples.length!==480000)throw Error('Wrong source clock')
   const dir=resolve(root,'evaluation-grids',sha);await mkdir(dir,{recursive:true})
   const framer=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1026),fine=new Float32Array(2200*514)
   for(let i=0;i<1100;i++){const at=i*480;block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));framer.analyze(block,long,fine.subarray(i*1028,(i+1)*1028))}
   const b=Buffer.from(fine.buffer),path=resolve(dir,'fine.f32');await atomicWrite(path,b);registry[sha]={wave:scene[field],waveSha256:sha,fine:path,hashes:{fine:digest(b)}}
  }
 }
 scene.registry=keys;cases.push(scene)
}
await atomicWrite(resolve(root,'corpus.json'),JSON.stringify({cases,registry,frozenCasesSha256:digest(await readFile(resolve(root,'cases-before-training.json'))),baselineRunSha256:digest(await readFile(resolve(root,'new-validation/current-reference/run.json')))},null,2))
console.log(JSON.stringify({cases:cases.length,uniqueSources:Object.keys(registry).length,baselineVerified:true}))
