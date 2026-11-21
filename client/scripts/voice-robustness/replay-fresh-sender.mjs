// A fixed reference shift reproduces the Worklet bridge. No target in DSP.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const root=resolve(process.argv[2]),play=resolve(process.argv[3]),out=resolve(root,'fresh-sender-replay');await mkdir(out,{recursive:true})
const selection=JSON.parse(await readFile(resolve(root,'iteration5-selection.json')))
for(const name of ['paired-return-echo.ts','stable-return-echo.ts','return-presence.ts','spectral-return-presence.ts','sender-return-echo.ts','reference-evidence.ts'])if(digest(await readFile(new URL(name,import.meta.url)))!==selection.sources[name])throw Error('Changed frozen source: '+name)
const {LinearReturnEcho:Accepted}=await import('./sender-return-echo.ts'),{LinearReturnEcho:Candidate}=await import('./paired-return-echo.ts')
const identity={selectionSha256:digest(await readFile(resolve(root,'iteration5-selection.json'))),runnerSha256:digest(await readFile(new URL('./replay-fresh-sender.mjs',import.meta.url))),checkpointSha256:digest(await readFile(new URL('./checkpoint.mjs',import.meta.url))),referenceShiftSamples:480}
const rows=await loadProgress(out,identity),done=new Map(rows.map(r=>[r.id,r])),comparisons=[]
for(const profile of ['direct','room','disappears','no-echo']){
 const folder=resolve(play,'sender-paired-20261019-'+profile),read=async name=>{const bytes=await readFile(resolve(folder,name+'.wav'));return {samples:readWav(bytes).samples,sha256:digest(bytes)}}
 const [ref,input,target,live]=await Promise.all(['friend-reference','friend-raw','friend-target','friend-processed'].map(read)),length=960000,r=new Float32Array(length);r.set(ref.samples.subarray(0,length-480),480)
 const outputs={}
 for(const [version,Type]of [['accepted',Accepted],['candidate',Candidate]]){
  const id=profile+'--'+version,hashes={referenceSha256:ref.sha256,inputSha256:input.sha256,targetSha256:target.sha256}
  if(done.has(id)){const row=done.get(id);if(Object.entries(hashes).some(([k,v])=>row[k]!==v))throw Error('Changed capture');outputs[version]=readWav(await readFile(resolve(out,id+'.wav'))).samples;continue}
  const filter=new Type(),y=new Float32Array(length)
  for(let at=0;at<length;at+=480)filter.process(r.subarray(at,at+480),input.samples.subarray(at,at+480),y.subarray(at,at+480))
  if(filter.state!=='active')throw Error('Failed filter')
  const bytes=writeWav(y,48000);await atomicWrite(resolve(out,id+'.wav'),bytes);rows.push({id,...hashes,sha256:digest(bytes)});await saveProgress(out,identity,rows);outputs[version]=y
 }
 const windows=[]
 for(const [start,end]of [[6.5,9.5],[10.5,13.5],[17.5,19.5]]){
  let a=0,b=0,c=0,liveDifference=0,ss=0,sy=0
  for(let i=start*48000;i<end*48000;i++){const s=target.samples[i];a+=(outputs.accepted[i]-s)**2;b+=(outputs.candidate[i]-s)**2;c+=(live.samples[i]-s)**2;liveDifference+=(live.samples[i]-outputs.candidate[i])**2;ss+=s*s;sy+=s*live.samples[i]}
  const n=(end-start)*48000;windows.push({start,end,acceptedErrorRms:Math.sqrt(a/n),candidateReplayErrorRms:Math.sqrt(b/n),liveCandidateErrorRms:Math.sqrt(c/n),liveVsReplayRms:Math.sqrt(liveDifference/n),liveErrorImprovementOverAcceptedDb:10*Math.log10(Math.max(a,1e-24)/Math.max(c,1e-24)),liveProjectedVoiceGainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null})
 }
 comparisons.push({profile,liveSha256:live.sha256,windows})
}
await atomicWrite(resolve(out,'results.json'),JSON.stringify({...identity,rows,comparisons,boundary:'Accepted-v2 is replayed offline on the identical new sender input/reference with known480sample reference shift. Candidate replay checks synchronization against live Worklet. No target is passed to either engine. This comparison does not prove end-to-end alignment of separate RTP decoders.'},null,2));console.log(JSON.stringify(comparisons))
