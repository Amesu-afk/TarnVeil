// Compare frozen-v5 and faster release on identical recorded sender PCM.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Previous}=await import('./paired-return-echo.ts'),{LinearReturnEcho:Fast}=await import('./fast-return-echo.ts')
const [manifestArg,outArg]=process.argv.slice(2),manifestBytes=await readFile(resolve(manifestArg)),manifest=JSON.parse(manifestBytes),out=resolve(outArg);await mkdir(out,{recursive:true})
const hash=async name=>digest(await readFile(new URL(name,import.meta.url)))
const names=['fast-return-echo.ts','fast-spectral-return-presence.ts','paired-return-echo.ts','spectral-return-presence.ts','stable-return-echo.ts','return-presence.ts','reference-evidence.ts','checkpoint.mjs','replay-fast-sender.mjs','replay-phase-sender.mjs']
const identity={sources:Object.fromEntries(await Promise.all(names.map(async n=>[n,await hash(n)]))),dspSha256:await hash('../../src/lib/audio/gtcrnDsp.ts'),manifestSha256:digest(manifestBytes),referenceShiftSamples:480}
const rows=await loadProgress(out,identity),done=new Map(rows.map(r=>[r.id,r])),comparisons=[]
for(const capture of manifest.captures){
 const folder=resolve(capture.folder),read=async name=>{const bytes=await readFile(resolve(folder,name+'.wav')),wave=readWav(bytes);if(wave.sampleRate!==48000)throw Error('Expected48k');return{...wave,sha256:digest(bytes)}}
 const [ref,input,target]=await Promise.all(['friend-reference','friend-raw','friend-target'].map(read)),length=960000,r=new Float32Array(length);r.set(ref.samples.subarray(0,length-480),480)
 if(Math.min(ref.samples.length,input.samples.length,target.samples.length)<length)throw Error('Short capture')
 const captureMetadataBytes=await readFile(resolve(folder,'sender-metadata.json')),captureMetadata=JSON.parse(captureMetadataBytes),start=captureMetadata.captureStartFrame,origin=captureMetadata.filterStats.firstProcessFrame
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(origin)||start<origin)throw Error('Missing declared block phase')
 const phase=start-origin-480;if(phase<0)throw Error('Capture starts before bridge warmup');const totalLength=Math.ceil((length+phase)/480)*480,phaseReference=new Float32Array(totalLength),phaseInput=new Float32Array(totalLength);phaseReference.set(r,phase);phaseInput.set(input.samples.subarray(0,length),phase)
 const outputs={},metadata={}
 for(const [version,Type]of [['previous',Previous],['fast',Fast]]){
  const id=capture.id+'--'+version,hashes={referenceSha256:ref.sha256,inputSha256:input.sha256,targetSha256:target.sha256,captureMetadataSha256:digest(captureMetadataBytes),warmupPrefixSamples:phase,capturePhaseSamples:phase%480}
  if(done.has(id)){const row=done.get(id);if(Object.entries(hashes).some(([k,v])=>row[k]!==v))throw Error('Changed capture');outputs[version]=readWav(await readFile(resolve(out,id+'.wav'))).samples;metadata[version]=row;continue}
  const p=new Type(),fullOutput=new Float32Array(totalLength),y=fullOutput.subarray(phase,phase+length),releases=[];let released=false
  for(let at=0;at<totalLength;at+=480){p.process(phaseReference.subarray(at,at+480),phaseInput.subarray(at,at+480),fullOutput.subarray(at,at+480));const active=p.spectral.absent;if(active&&!released)releases.push((at-phase)/48000);released=active}
  if(p.state!=='active')throw Error('Failed filter')
  const bytes=writeWav(y,48000);await atomicWrite(resolve(out,id+'.wav'),bytes);const row={id,...hashes,sha256:digest(bytes),releases,spectralReleaseBlocks:p.spectralReleaseBlocks};rows.push(row);await saveProgress(out,identity,rows);outputs[version]=y;metadata[version]=row
 }
 const windows=[]
 for(const [start,end]of [[3,5.5],[6.5,9.5],[10.5,13.5],[17.5,19.5],...Array.from({length:16},(_,i)=>[10+i*.25,10+(i+1)*.25])]){
  let a=0,b=0,raw=0,ss=0,sy=0
  for(let i=start*48000;i<end*48000;i++){const s=target.samples[i];a+=(outputs.previous[i]-s)**2;b+=(outputs.fast[i]-s)**2;raw+=(input.samples[i]-s)**2;ss+=s*s;sy+=s*outputs.fast[i]}
  const n=(end-start)*48000;windows.push({start,end,previousErrorRms:Math.sqrt(a/n),fastErrorRms:Math.sqrt(b/n),rawErrorRms:Math.sqrt(raw/n),deltaErrorSnrDb:a>1e-24?10*Math.log10(a/Math.max(b,1e-24)):null,projectedVoiceGainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null})
 }
 const item={id:capture.id,folder:capture.folder,previous:metadata.previous,fast:metadata.fast,noEchoBitExact:outputs.fast.every((v,i)=>v===input.samples[i]),windows};comparisons.push(item)
 console.log(JSON.stringify({id:capture.id,releases:metadata.fast.releases,post:windows.find(w=>w.start===10.5&&w.end===13.5)}))
}
await atomicWrite(resolve(out,'results.json'),JSON.stringify({...identity,rows,comparisons,boundary:'Offline causal replay of actual recorded synchronous browser sender taps. Fixed480sample bridge shift, no optimized/oracle target alignment. Both filters receive only render reference and mic input. Clean target used solely for scoring. Not a fresh browser or physical call.'},null,2))
