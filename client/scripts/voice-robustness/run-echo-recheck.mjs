import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho}=await import('./shared-selected-delay-return.ts')
const root='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-echo-recheck-20261023',plan=JSON.parse(await readFile(resolve(root,'plan.json'))),manifest=JSON.parse(await readFile(resolve(root,'cases.json'))),out=resolve(root,'raw-reference-output');await mkdir(out)
for(const[name,sha]of Object.entries(plan.sourceSha256))if(digest(await readFile(new URL(name,import.meta.url)))!==sha)throw Error('Echo source changed '+name)
const rms=x=>Math.sqrt(x.reduce((s,v)=>s+v*v,0)/x.length),peak=x=>x.reduce((a,v)=>Math.max(a,Math.abs(v)),0),db=x=>20*Math.log10(Math.max(x,1e-20)),rows=[]
for(const scene of manifest.cases){
 const inputBytes=await readFile(scene.input),referenceBytes=await readFile(scene.reference)
 if(digest(inputBytes)!==scene.sourceHashes.input||digest(referenceBytes)!==scene.sourceHashes.reference)throw Error('Scene changed')
 const x=readWav(inputBytes).samples,r=readWav(referenceBytes).samples,y=new Float32Array(x.length),filter=new LinearReturnEcho(),times=[]
 for(let at=0;at<x.length;at+=480){const start=performance.now();filter.process(r.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480));times.push(performance.now()-start)}
 if(filter.state!=='active'||!y.every(Number.isFinite))throw Error('Filter failed')
 // Desired source is used here only after processing, never passed to the filter.
 const targetBytes=await readFile(scene.target);if(digest(targetBytes)!==scene.sourceHashes.target)throw Error('Target changed');const target=readWav(targetBytes).samples,windows=[]
 for(const[label,start,end]of [['echo',3,5.5],['overlap-early',6.5,9.5],['overlap-middle',10.5,13.5],['echo-late',14.5,16.5],['overlap-late',17.5,19.5]]){
  const lo=Math.round(start*48000),hi=Math.round(end*48000);if(hi>x.length)continue
  const a=x.subarray(lo,hi),b=y.subarray(lo,hi),s=target.subarray(lo,hi),before=Float32Array.from(a,(v,i)=>v-s[i]),after=Float32Array.from(b,(v,i)=>v-s[i]);let ss=0,sy=0;for(let i=0;i<s.length;i++){ss+=s[i]*s[i];sy+=s[i]*b[i]}
  windows.push({label,start,end,targetRmsDbfs:db(rms(s)),targetExactlyZero:s.every(v=>v===0),inputErrorRmsDbfs:db(rms(before)),outputErrorRmsDbfs:db(rms(after)),errorGainDb:db(rms(before))-db(rms(after)),outputPeakChangeDb:db(peak(b))-db(peak(a)),projectedVoiceGainDb:ss>1e-20?db(Math.abs(sy/ss)):null})
 }
 const wav=writeWav(y,48000);await atomicWrite(resolve(out,scene.id+'.wav'),wav)
 const exact=x.every((v,i)=>Object.is(v,y[i]));times.sort((a,b)=>a-b)
 const row={id:scene.id,condition:scene.condition,sha256:digest(wav),inputSha256:scene.sourceHashes.input,referenceSha256:scene.sourceHashes.reference,rawIdentityExact:exact,delaySamples:filter.delaySamples,updates:filter.updates,p95RawFilterMs:times[Math.floor(times.length*.95)],windows};rows.push(row);await saveProgress(out,{planSha256:digest(await readFile(resolve(root,'plan.json')))},rows);console.log(JSON.stringify({id:scene.id,exact,delaySamples:row.delaySamples}))
}
const noEcho=rows.filter(r=>r.condition?.startsWith('no-echo')),speech=rows.flatMap(r=>r.windows.filter(w=>!w.targetExactlyZero).map(w=>({id:r.id,...w}))),noise=rows.flatMap(r=>r.windows.filter(w=>w.targetExactlyZero).map(w=>({id:r.id,...w})))
await atomicWrite(resolve(root,'results.json'),JSON.stringify({rows,summary:{scenes:rows.length,noEchoControls:noEcho.length,noEchoExact:noEcho.every(r=>r.rawIdentityExact),speechWindows:speech.length,worstSpeechErrorGainDb:Math.min(...speech.map(w=>w.errorGainDb)),speechRegressions:speech.filter(w=>w.errorGainDb<-.2),silentInputOutputGrowth:noise.filter(w=>w.errorGainDb<-.2||w.outputPeakChangeDb>.2)},scope:plan.scope},null,2));console.log('ECHO RECHECK COMPLETE')
