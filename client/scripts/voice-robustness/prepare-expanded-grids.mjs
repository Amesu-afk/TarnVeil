import {mkdir, readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav} from '../wav.mjs'
import {atomicWrite, digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const root=resolve(process.argv[2]),before=JSON.parse(await readFile(resolve(root,'validation-before-training.json')))
const baseline=JSON.parse(await readFile(resolve(root,'fresh-keyboard-validation/current-reference/run.json')))
const manifest=await readFile(resolve(root,'fresh-keyboard-validation/cases.json'))
if(!baseline.complete||baseline.rows.length!==24||baseline.corpusSha256!==digest(manifest))throw Error('Incomplete fresh baseline')
if(baseline.modelSha256!==digest(await readFile('client/smartnet-assets/smartnet-v54-clicks-v1.onnx')))throw Error('Changed baseline model')
if(baseline.dspSha256!==digest(await readFile('client/src/lib/audio/smartnetDsp.ts'))||baseline.guardSha256!==digest(await readFile('client/src/lib/audio/smartnetQuietProtection.ts')))throw Error('Changed baseline DSP')
const registry={...before.registry},cases=[]
for(const original of before.cases){
 const scene={...original},keys={}
 if(scene.evaluationGroup==='fresh-keyboard24'){
  const row=baseline.rows.find(r=>r.id===scene.id)
  if(!row||row.inputSha256!==scene.inputSha256)throw Error('Wrong baseline input')
  scene.baselineSha256=row.sha256
 }
 if(digest(await readFile(scene.baselineFile))!==scene.baselineSha256)throw Error('Changed baseline wave')
 for(const field of ['input','target','noise']){
  const bytes=await readFile(scene[field]),sha=digest(bytes)
  if(sha!==scene[field+'Sha256'])throw Error('Changed source')
  keys[field]=sha
  if(!registry[sha]){
   const {samples,sampleRate}=readWav(bytes)
   if(sampleRate!==48000||samples.length!==480000)throw Error('Invalid source clock')
   const directory=resolve(root,'evaluation-grids',sha);await mkdir(directory,{recursive:true})
   const framer=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1026),fine=new Float32Array(2200*514)
   for(let i=0;i<1100;i++){
    block.fill(0);const at=i*480;if(at<samples.length)block.set(samples.subarray(at,at+480))
    framer.analyze(block,long,fine.subarray(i*1028,(i+1)*1028))
   }
   const buffer=Buffer.from(fine.buffer),path=resolve(directory,'fine.f32');await atomicWrite(path,buffer)
   registry[sha]={wave:scene[field],waveSha256:sha,fine:path,hashes:{fine:digest(buffer)}}
  }
 }
 scene.registry=keys;cases.push(scene)
}
await atomicWrite(resolve(root,'corpus.json'),JSON.stringify({cases,registry,
 frozenCasesSha256:digest(await readFile(resolve(root,'validation-before-training.json'))),
 baselineRunSha256:digest(await readFile(resolve(root,'fresh-keyboard-validation/current-reference/run.json'))),
 boundary:before.boundary},null,2))
console.log(JSON.stringify({cases:cases.length,uniqueWaveforms:Object.keys(registry).length,baselineVerified:true}))
