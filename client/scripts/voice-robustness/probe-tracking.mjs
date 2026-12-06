// Separate development probe; does not overwrite frozen browser comparisons.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {TrackingReturnEcho}=await import('./tracking-return-echo.ts')
const [captureArg,targetArg,name]=process.argv.slice(2)
if(!name||!/^tracking-[\w-]+$/.test(name))throw Error('Usage: probe-tracking.mjs capture-folder desired.wav tracking-name')
const folder=resolve(captureArg),output=resolve(folder,name);await mkdir(output,{recursive:true})
const refBytes=await readFile(resolve(folder,'browser-reference.wav')),inBytes=await readFile(resolve(folder,'browser-return.wav')),targetBytes=await readFile(resolve(targetArg))
const ref=readWav(refBytes),input=readWav(inBytes),target=readWav(targetBytes)
if([ref,input,target].some(w=>w.sampleRate!==48000))throw Error('Expected 48kHz')
const length=Math.floor(Math.min(ref.samples.length,input.samples.length,target.samples.length)/480)*480,rows=[]
for(const condition of ['echo-only','receiver-mixed-double-talk','no-echo-control','echo-disappears']){
  const p=new TrackingReturnEcho(),x=new Float32Array(length),s=new Float32Array(length),y=new Float32Array(length),timing=[]
  if(condition==='no-echo-control'){x.set(target.samples.subarray(0,length));s.set(x)}else{x.set(input.samples.subarray(0,length));if(condition==='echo-disappears')x.fill(0,14*48000);if(condition==='receiver-mixed-double-talk')for(let i=6*48000;i<14*48000;i++){s[i]=target.samples[i];x[i]+=s[i]}}
  for(let at=0;at<length;at+=480){p.process(ref.samples.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480));if(at%4800===0)timing.push({second:at/48000,delay:p.delaySamples,correlation:p.timingCorrelation,coarseCorrelation:p.evidence.correlation,updates:p.updates,trust:p.trust})}
  const windows=[]
  for(const [start,end]of [[0,3],[3,6],[6,10],[10,14],[14,18],[18,20]]){
    let before=0,after=0,sy=0,ss=0
    for(let i=start*48000;i<end*48000;i++){before+=(x[i]-s[i])**2;after+=(y[i]-s[i])**2;sy+=s[i]*y[i];ss+=s[i]*s[i]}
    windows.push({start,end,totalErrorImprovementDb:before>1e-20?10*Math.log10(before/Math.max(after,1e-24)):null,outputErrorRms:Math.sqrt(after/((end-start)*48000)),projectedVoiceGainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null})
  }
  const wav=writeWav(y,48000);await atomicWrite(resolve(output,condition+'.wav'),wav);rows.push({condition,state:p.state,bitExact:condition==='no-echo-control'?x.every((v,i)=>v===y[i]):null,sha256:digest(wav),timingUpdates:p.timingUpdates,windows,timing})
}
const summary={sourceSha256:digest(await readFile(new URL('./tracking-return-echo.ts',import.meta.url))),gateSha256:digest(await readFile(new URL('./reference-evidence.ts',import.meta.url))),runnerSha256:digest(await readFile(new URL('./probe-tracking.mjs',import.meta.url))),referenceSha256:digest(refBytes),inputSha256:digest(inBytes),targetSha256:digest(targetBytes),boundary:'Development on one existing local RTP capture. Desired voice mixed after decoding. No oracle delays, voice enrollment, production integration or listening acceptance.',rows}
await atomicWrite(resolve(output,'results.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(rows.map(({timing:_timing,...r})=>r),null,2))
