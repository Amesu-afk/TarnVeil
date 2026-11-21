// Re-run identical recorded sender taps, with the known bridge delay only.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Accepted}=await import('./sender-return-echo.ts')
const [rootArg,outArg,variant='stable']=process.argv.slice(2),root=resolve(rootArg),out=resolve(outArg);await mkdir(out,{recursive:true})
if(!['stable','paired'].includes(variant))throw Error('Invalid variant')
const {LinearReturnEcho:Stable}=await import(variant==='paired'?'./paired-return-echo.ts':'./stable-return-echo.ts')
const names=['sender-aec-20261018-v1','sender-aec-20261018-direct','sender-aec-20261018-room','sender-aec-20261018-no-echo','sender-aec-20261018-disappears','sender-growth-20261018-direct','sender-growth-20261018-room','sender-growth-20261018-no-echo']
const hash=async path=>digest(await readFile(new URL(path,import.meta.url)))
const identity={variant,pairedSha256:variant==='paired'?await hash('./paired-return-echo.ts'):null,spectralSha256:variant==='paired'?await hash('./spectral-return-presence.ts'):null,stableSha256:await hash('./stable-return-echo.ts'),acceptedSha256:await hash('./sender-return-echo.ts'),presenceSha256:await hash('./return-presence.ts'),evidenceSha256:await hash('./reference-evidence.ts'),dspSha256:await hash('../../src/lib/audio/gtcrnDsp.ts'),runnerSha256:await hash('./replay-sender.mjs'),referenceShiftSamples:480,names}
const rows=await loadProgress(out,identity),done=new Map(rows.map(r=>[r.id,r])),comparisons=[]
for(const name of names){
  const folder=resolve(root,name),read=async file=>{const bytes=await readFile(resolve(folder,file+'.wav')),wave=readWav(bytes);if(wave.sampleRate!==48000)throw Error('Expected48k');return{...wave,sha256:digest(bytes)}}
  const [reference,input,target]=await Promise.all([read('friend-reference'),read('friend-raw'),read('friend-target')]),length=20*48000
  if(Math.min(reference.samples.length,input.samples.length,target.samples.length)<length)throw Error('Short capture')
  const r=new Float32Array(length);r.set(reference.samples.subarray(0,length-480),480)
  const outputs={}
  for(const [version,Type]of [['accepted',Accepted],['stable',Stable]]){
    const id=name+'--'+version,old=done.get(id),hashes={referenceSha256:reference.sha256,inputSha256:input.sha256,targetSha256:target.sha256}
    if(old){if(Object.entries(hashes).some(([key,v])=>old[key]!==v))throw Error('Changed capture');outputs[version]=readWav(await readFile(resolve(out,id+'.wav'))).samples;continue}
    const p=new Type(),y=new Float32Array(length)
    for(let at=0;at<length;at+=480)p.process(r.subarray(at,at+480),input.samples.subarray(at,at+480),y.subarray(at,at+480))
    if(p.state!=='active')throw Error('Failed filter')
    const bytes=writeWav(y,48000);await atomicWrite(resolve(out,id+'.wav'),bytes)
    rows.push({id,...hashes,sha256:digest(bytes),delay:p.delaySamples,updates:p.updates,absenceBlocks:p.absenceBlocks??null});await saveProgress(out,identity,rows);outputs[version]=y
  }
  const windows=[]
  for(const [start,end]of [[3,5.5],[6.5,9.5],[10.5,13.5],[17.5,19.5]]){
    let before=0,after=0,raw=0,sx=0,sy=0,ss=0
    for(let i=start*48000;i<end*48000;i++){const s=target.samples[i];before+=(outputs.accepted[i]-s)**2;after+=(outputs.stable[i]-s)**2;raw+=(input.samples[i]-s)**2;sx+=s*outputs.accepted[i];sy+=s*outputs.stable[i];ss+=s*s}
    windows.push({start,end,acceptedErrorRms:Math.sqrt(before/((end-start)*48000)),stableErrorRms:Math.sqrt(after/((end-start)*48000)),deltaErrorSnrDb:before>1e-20?10*Math.log10(before/Math.max(after,1e-24)):null,stableImprovementOverRawDb:raw>1e-20?10*Math.log10(raw/Math.max(after,1e-24)):null,projectedVoiceGainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null})
  }
  const item={capture:name,stableBitExactToInput:outputs.stable.every((v,i)=>v===input.samples[i]),windows};comparisons.push(item);console.log(JSON.stringify(item))
}
await atomicWrite(resolve(out,'results.json'),JSON.stringify({...identity,rows,comparisons,boundary:'Offline replay of previously captured actual browser sender taps. The known fixed480sample delay is applied to the reference to match the recorded delayed microphone/target taps; no optimized target alignment or oracle delays. Both engines start fresh on the identical waveform. This is not a new live browser/call recording or an independent holdout.'},null,2))
