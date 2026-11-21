// Measure the selected filter on captured local RTP, with explicit limitations.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const [captureArg,desiredArg,implementation='selected']=process.argv.slice(2)
if(!['selected','bounded','silence-safe'].includes(implementation))throw Error('Invalid implementation')
const adapterPath=implementation==='bounded'?'./energy-bounded-return-echo.ts':implementation==='silence-safe'?'./silence-safe-return-echo.ts':'./linear-return-echo.ts',adapter=await import(adapterPath),LinearReturnEcho=implementation==='bounded'?adapter.EnergyBoundedReturnEcho:implementation==='silence-safe'?adapter.SilenceSafeReturnEcho:adapter.LinearReturnEcho
if(!desiredArg)throw Error('Usage: score-browser-echo.mjs capture-folder public-desired.wav')
const folder=resolve(captureArg),referenceBytes=await readFile(resolve(folder,'browser-reference.wav')),inputBytes=await readFile(resolve(folder,'browser-return.wav')),desiredBytes=await readFile(resolve(desiredArg)),metadataBytes=await readFile(resolve(folder,'browser-metadata.json'))
const reference=readWav(referenceBytes),incoming=readWav(inputBytes),desired=readWav(desiredBytes)
if([reference,incoming,desired].some(w=>w.sampleRate!==48000))throw Error('Expected 48kHz')
const length=Math.floor(Math.min(reference.samples.length,incoming.samples.length,desired.samples.length)/480)*480
const rms=x=>Math.sqrt(x.reduce((s,v)=>s+v*v,0)/x.length),db=x=>20*Math.log10(Math.max(x,1e-12))
if(rms(incoming.samples)<1e-5)throw Error('Silent browser capture')
const output=resolve(folder,implementation+'-analysis');await mkdir(output,{recursive:true});const rows=[]
for(const condition of ['echo-only','receiver-mixed-double-talk','no-echo-control','echo-disappears']){
  const filter=new LinearReturnEcho(),x=new Float32Array(length),target=new Float32Array(length),y=new Float32Array(length)
  if(condition==='no-echo-control'){x.set(desired.samples.subarray(0,length));target.set(x)}
  else {
    x.set(incoming.samples.subarray(0,length))
    if(condition==='echo-disappears')x.fill(0,14*48000)
    if(condition==='receiver-mixed-double-talk')for(let i=6*48000;i<Math.min(length,14*48000);i++){target[i]=desired.samples[i];x[i]+=target[i]}
  }
  for(let at=0;at<length;at+=480)filter.process(reference.samples.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480))
  if(filter.state!=='active')throw Error('Filter failed')
  const windows=[]
  for(const [start,end]of [[0,3],[3,6],[6,10],[10,14],[14,18],[18,20]]){
    if(end*48000>length)continue
    let before=0,after=0,tx=0,ty=0,tt=0
    for(let i=start*48000;i<end*48000;i++){before+=(x[i]-target[i])**2;after+=(y[i]-target[i])**2;tx+=x[i]*target[i];ty+=y[i]*target[i];tt+=target[i]**2}
    windows.push({start,end,inputErrorRms:Math.sqrt(before/((end-start)*48000)),outputErrorRms:Math.sqrt(after/((end-start)*48000)),totalErrorImprovementDb:before>1e-20?10*Math.log10(before/Math.max(after,1e-24)):null,projectedVoiceGainDb:tt>1e-20?db(Math.abs(ty/tt)):null})
  }
  const wav=writeWav(y,48000);await atomicWrite(resolve(output,condition+'.wav'),wav)
  rows.push({condition,bitExact:condition==='no-echo-control'?x.every((v,i)=>v===y[i]):null,estimatedDelaySamples:filter.delaySamples,adaptationUpdates:filter.updates,boundedBlocks:filter.boundedBlocks??0,silentBlocks:filter.silentBlocks??0,sha256:digest(wav),windows})
}
const summary={implementation,referenceSha256:digest(referenceBytes),captureSha256:digest(inputBytes),desiredSha256:digest(desiredBytes),metadataSha256:digest(metadataBytes),adapterSha256:digest(await readFile(new URL(adapterPath,import.meta.url))),baseAdapterSha256:digest(await readFile(new URL('./linear-return-echo.ts',import.meta.url))),runnerSha256:digest(await readFile(new URL('./score-browser-echo.mjs',import.meta.url))),browserMetadata:JSON.parse(metadataBytes),rows,boundary:'One real local two-pass WebRTC/Opus captured return. Additional desired voice is mixed AFTER decoding at the receiver for a bounded filter stress test; it did not pass through RTP. No physical microphone, device AEC, external network or production app integration. Positive total error reduction includes residual echo and voice changes, not perceptual acceptance.'}
await atomicWrite(resolve(output,'results.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify({rows,boundary:summary.boundary},null,2))
