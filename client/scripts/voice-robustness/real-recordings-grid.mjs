// Actual client STFT/quiet guard/synthesis on complete local recordings.
import {mkdir,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const {SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const [mode,rootArg]=process.argv.slice(2),root=resolve(rootArg)
const plan=JSON.parse(await readFile(resolve(root,'plan-before-evaluation.json')))
if(digest(await readFile('client/src/lib/audio/smartnetDsp.ts'))!==plan.dspSha256||
 digest(await readFile('client/src/lib/audio/smartnetQuietProtection.ts'))!==plan.guardSha256)throw Error('Client DSP changed')
if(!['frames','render'].includes(mode))throw Error('Use frames/render')
const rows=[]
if(mode==='frames'){
 await mkdir(resolve(root,'grids'),{recursive:true})
 for(const scene of plan.recordings){
  const bytes=await readFile(scene.path);if(digest(bytes)!==scene.sha256)throw Error('Recording changed')
  const {samples,sampleRate}=readWav(bytes);if(sampleRate!==48000||!samples.every(Number.isFinite))throw Error('Invalid source')
  const hops=Math.ceil((samples.length+304)/480),fine=new Float32Array(hops*1028)
  const framer=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1026)
  for(let step=0;step<hops;step++){
   const at=step*480;block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480))
   framer.analyze(block,long,fine.subarray(step*1028,(step+1)*1028))
  }
  const path=resolve(root,'grids',scene.id+'.f32'),buffer=Buffer.from(fine.buffer);await atomicWrite(path,buffer)
  rows.push({id:scene.id,path,sha256:digest(buffer),samples:samples.length,hops,frames:hops*2})
 }
 await atomicWrite(resolve(root,'frame-run.json'),JSON.stringify({complete:true,rows,dspSha256:plan.dspSha256},null,2))
}else{
 const frames=JSON.parse(await readFile(resolve(root,'frame-run.json')))
 const predictions=JSON.parse(await readFile(resolve(root,'candidate-prediction-run.json')))
 if(!frames.complete||!predictions.complete)throw Error('Incomplete predictions')
 await mkdir(resolve(root,'candidate'),{recursive:true})
 for(const scene of plan.recordings){
  const cached=frames.rows.find(r=>r.id===scene.id),pred=predictions.rows.find(r=>r.id===scene.id)
  const source=await readFile(scene.path),rawBytes=await readFile(cached.path),outputBytes=await readFile(pred.path)
  if(digest(source)!==scene.sha256||digest(rawBytes)!==cached.sha256||digest(outputBytes)!==pred.sha256)throw Error('Changed source/grid')
  const {samples}=readWav(source),raw=new Float32Array(rawBytes.buffer.slice(rawBytes.byteOffset,rawBytes.byteOffset+rawBytes.length))
  const enhanced=new Float32Array(outputBytes.buffer.slice(outputBytes.byteOffset,outputBytes.byteOffset+outputBytes.length))
  if(raw.length!==enhanced.length)throw Error('Wrong prediction length')
  const analysis=new SmartNetMultiresStft(),synthesis=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection(plan.quietProfile)
  const pcm=new Float32Array(cached.hops*480),block=new Float32Array(480),long=new Float32Array(1026),fine=new Float32Array(1028),hop=new Float32Array(480)
  let maximumDifference=0
  for(let step=0;step<cached.hops;step++){
   const at=step*480,offset=step*1028;block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480))
   analysis.analyze(block,long,fine)
   for(let i=0;i<1028;i++)maximumDifference=Math.max(maximumDifference,Math.abs(fine[i]-raw[offset+i]))
   const y=Float32Array.from(enhanced.subarray(offset,offset+1028));guard.apply(fine,y);synthesis.synthesize(y,hop);pcm.set(hop,at)
  }
  if(maximumDifference!==0)throw Error('Source STFT clock differs')
  const y=pcm.subarray(304,304+samples.length)
  if(y.length!==samples.length||!y.every(Number.isFinite))throw Error('Invalid rendered PCM')
  const path=resolve(root,'candidate',scene.id+'.wav'),bytes=writeWav(y,48000);await atomicWrite(path,bytes)
  rows.push({id:scene.id,path,sha256:digest(bytes),samples:y.length,maximumInputDifference:maximumDifference})
 }
 await atomicWrite(resolve(root,'candidate-render-run.json'),JSON.stringify({complete:true,rows,quietProfile:plan.quietProfile},null,2))
}
console.log(JSON.stringify({mode,complete:true,files:rows.length}))
