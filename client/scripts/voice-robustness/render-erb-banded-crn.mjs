// Actual application DSP/quiet-guard, using fixed native network spectra.
import {mkdir,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const root=resolve(process.argv[2]),plan=JSON.parse(await readFile(resolve(root,'plan-before-training.json'))),run=JSON.parse(await readFile(resolve(root,'prediction-run.json'))),corpus=JSON.parse(await readFile(resolve(root,'corpus.json')))
if(!run.complete||run.rows.length!==72)throw Error('Incomplete predictions')
if(digest(await readFile('client/src/lib/audio/smartnetDsp.ts'))!==plan.dspSha256||digest(await readFile('client/src/lib/audio/smartnetQuietProtection.ts'))!==plan.guardSha256)throw Error('Changed production DSP')
const rows=[]
for(const name of ['plain','guarded','oracle-guarded'])await mkdir(resolve(root,name))
for(const scene of corpus.cases){
 const r=run.rows.find(r=>r.id===scene.id),reg=corpus.registry[scene.registry.input],rawBytes=await readFile(reg.wave)
 if(digest(rawBytes)!==reg.waveSha256)throw Error('Changed source')
 const {samples,sampleRate}=readWav(rawBytes);if(sampleRate!==48000)throw Error('Wrong clock')
 const load=async record=>{const b=await readFile(record.path);if(digest(b)!==record.sha256)throw Error('Changed spectrum');return new Float32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length))}
 const candidate=await load(r.files.candidate),oracle=await load(r.files.oracle),inputBytes=await readFile(reg.fine)
 if(digest(inputBytes)!==reg.hashes.fine)throw Error('Changed fine input')
 const exactInput=new Float32Array(inputBytes.buffer.slice(inputBytes.byteOffset,inputBytes.byteOffset+inputBytes.length))
 const inputFramer=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1026),fine=new Float32Array(1028)
 const profiles=Object.fromEntries(['plain','guarded','oracle-guarded'].map(name=>[name,{framer:new SmartNetMultiresStft(),guard:name==='plain'?null:new SmartNetQuietProtection('protect12-bounded-v1'),pcm:new Float32Array(528000),hop:new Float32Array(480)}]))
 let maximumInputDifference=0
 for(let at=0;at<528000;at+=480){
  block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));inputFramer.analyze(block,long,fine);const offset=at/480*1028
  for(let i=0;i<fine.length;i++)maximumInputDifference=Math.max(maximumInputDifference,Math.abs(fine[i]-exactInput[offset+i]))
  for(const[name,p]of Object.entries(profiles)){
   const values=Float32Array.from((name==='oracle-guarded'?oracle:candidate).subarray(offset,offset+1028));p.guard?.apply(fine,values);p.framer.synthesize(values,p.hop);p.pcm.set(p.hop,at)
  }
 }
 if(maximumInputDifference!==0)throw Error('DSP source-clock/input mismatch')
 const outputs={}
 for(const[name,p]of Object.entries(profiles)){const bytes=writeWav(p.pcm.subarray(304,480304),48000);const path=resolve(root,name,scene.id+'.wav');await atomicWrite(path,bytes);outputs[name]={path,sha256:digest(bytes)}}
 rows.push({id:scene.id,maximumInputDifference,outputs})
}
await atomicWrite(resolve(root,'render-run.json'),JSON.stringify({complete:rows.length===72,rows,sourceSha256:digest(await readFile(new URL(import.meta.url))),dspSha256:plan.dspSha256,guardSha256:plan.guardSha256,boundary:'Exact current synthesis/quiet guard around native network predictions; network itself has not been certified in streaming WASM or a browser.'},null,2))
console.log(JSON.stringify({complete:true,cases:rows.length,inputParityExact:true}))
