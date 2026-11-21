import {mkdir,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const root=resolve(process.argv[2]),parent=resolve(process.argv[3])
const old=JSON.parse(await readFile(resolve(parent,'corpus.json'))),plan=JSON.parse(await readFile(resolve(parent,'plan-before-training.json')))
const before=JSON.parse(await readFile(resolve(root,'heldout-scenes-before-training.json')))
const baseline=JSON.parse(await readFile(resolve(root,'heldout-speaker-validation/current-reference/run.json')))
if(!baseline.complete||baseline.rows.length!==24||baseline.modelSha256!==plan.baselineModelSha256||baseline.dspSha256!==plan.dspSha256||baseline.guardSha256!==plan.guardSha256)throw Error('Invalid neural-stage baseline')
if(baseline.corpusSha256!==digest(await readFile(resolve(root,'heldout-speaker-validation/cases.json'))))throw Error('Changed frozen cases')
const registry={...old.registry},cases=[]
for(const original of before.cases){
 const scene={...original},row=baseline.rows.find(r=>r.id===scene.id),keys={}
 if(!row||row.inputSha256!==scene.inputSha256)throw Error('Wrong baseline scene')
 scene.baselineSha256=row.sha256
 if(digest(await readFile(scene.baselineFile))!==row.sha256)throw Error('Changed baseline WAV')
 for(const field of ['input','target','noise']){
  const bytes=await readFile(scene[field]),sha=digest(bytes)
  if(sha!==scene[field+'Sha256'])throw Error('Changed source waveform')
  keys[field]=sha
  if(!registry[sha]){
   const {samples,sampleRate}=readWav(bytes)
   if(sampleRate!==48000||samples.length!==480000)throw Error('Invalid clock')
   const directory=resolve(root,'heldout-grids',sha);await mkdir(directory,{recursive:true})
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
await atomicWrite(resolve(root,'heldout-corpus.json'),JSON.stringify({cases:[...old.cases,...cases],registry,
 heldoutScenesSha256:digest(await readFile(resolve(root,'heldout-scenes-before-training.json'))),
 baselineRunSha256:digest(await readFile(resolve(root,'heldout-speaker-validation/current-reference/run.json'))),
 scope:before.boundary},null,2))
console.log(JSON.stringify({reusedDevelopment:old.cases.length,newSpeakerCases:cases.length,uniquePublishedNewSpeakers:1,baselineVerified:true}))
