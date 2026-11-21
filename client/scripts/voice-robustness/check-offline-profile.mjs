// Integration checks against independent frozen outputs, not a duplicated implementation.
import {readFile,writeFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
const out=resolve('output/voice-pipeline-followup-20261021'),corpus=resolve('output/voice-robustness-20261018/click-holdout/click'),runner=resolve('client/scripts/smartnet-offline.mjs'),rows=[]
const exact=(a,b)=>a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]))
const legacyBefore=await readFile(resolve(out,'legacy-before.wav')),legacyAfter=await readFile(resolve(out,'legacy-after.wav'))
if(!legacyBefore.equals(legacyAfter))throw Error('Historical output changed')
function render(input,output){const text=execFileSync(process.execPath,[runner,input,output,'--profile','production'],{encoding:'utf8',maxBuffer:1024*1024});return JSON.parse(text)}
for(const id of ['p231-mouse1-a0','p231-mouse1-a18']){
 const path=resolve(out,id+'--production.wav'),metadata=render(resolve(corpus,id+'-input.wav'),path),actual=readWav(await readFile(path)).samples,expectedBytes=await readFile(resolve(corpus,'smartnet-v54-psa',id+'.wav')),expected=readWav(expectedBytes).samples
 if(!exact(actual,expected))throw Error('Current neural profile differs from frozen production baseline: '+id)
 if(metadata.quietProtection!=='protect12-bounded-v1'||!metadata.outputAligned||!metadata.tailFlushed)throw Error('Wrong profile metadata')
 rows.push({id,exact:true,outputSha256:digest(await readFile(path)),referenceSha256:digest(expectedBytes),metadata})
}
const clean=readWav(await readFile(resolve(corpus,'clean-p231-a18.wav'))).samples;let peak=144000
for(let i=144000;i<336000;i++)if(Math.abs(clean[i])>Math.abs(clean[peak]))peak=i
const odd=clean.slice(peak+1-12347,peak+1),extended=new Float32Array(odd.length+4800);extended.set(odd)
await writeFile(resolve(out,'odd-input.wav'),writeWav(odd,48000));await writeFile(resolve(out,'odd-extended-input.wav'),writeWav(extended,48000))
const oddMeta=render(resolve(out,'odd-input.wav'),resolve(out,'odd-output.wav')),extendedMeta=render(resolve(out,'odd-extended-input.wav'),resolve(out,'odd-extended-output.wav')),y=readWav(await readFile(resolve(out,'odd-output.wav'))).samples,long=readWav(await readFile(resolve(out,'odd-extended-output.wav'))).samples
if(y.length!==odd.length||!exact(y,long.subarray(0,odd.length))||!y.subarray(y.length-128).some(v=>Math.abs(v)>1e-8))throw Error('Partial final hop/voice tail not preserved')
const capture=resolve('output/playwright/public-voice-audit-v3-20261021/p231-mouse1-a0--protect12-bounded-v1'),m=JSON.parse(await readFile(resolve(capture,'metadata.json'))),raw=readWav(await readFile(resolve(capture,'raw.wav'))).samples,prefix=m.captureStartFrame-m.stats.sourceOriginFrame,complete=new Float32Array(prefix+raw.length);complete.set(raw,prefix)
await writeFile(resolve(out,'public-input-with-prefix.wav'),writeWav(complete,48000));const publicMeta=render(resolve(out,'public-input-with-prefix.wav'),resolve(out,'public-output.wav')),publicOutput=readWav(await readFile(resolve(out,'public-output.wav'))).samples.subarray(prefix),modelTap=readWav(await readFile(resolve(capture,'model.wav'))).samples
const delay=m.stats.playbackDelaySamples,n=Math.min(publicOutput.length,modelTap.length-delay);let max=0,ss=0
for(let i=0;i<n;i++){const d=publicOutput[i]-modelTap[i+delay];max=Math.max(max,Math.abs(d));ss+=d*d}
if(max>1e-8)throw Error('Published model tap parity failed: '+max)
const result={legacyByteExact:true,legacySha256:digest(legacyAfter),frozenProductionCases:rows,oddFinalHop:{inputSamples:odd.length,outputSamples:y.length,last128ContainSpeech:true,extendedPrefixExact:true,metadata:oddMeta,extendedMetadata:extendedMeta},publishedNormalTap:{maxDifference:max,rmsDifference:Math.sqrt(ss/n),samplesCompared:n,knownZeroPrefixSamples:prefix,metadata:publicMeta},runnerSha256:digest(await readFile(runner)),boundary:'File tool fix only. Current neural profile and file alignment verified. No removal of generated comfort noise, live-call change, model promotion, device or auditory acceptance.'}
await atomicWrite(resolve(out,'profile-checks.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({legacyByteExact:true,frozenCases:rows.length,oddLength:y.length,tailPreserved:true,publicTapMaxDifference:max},null,2))
