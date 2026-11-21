// Frozen neural spectra rendered through the unmodified production guard/DSP.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),{SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts')
const root='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-wave-reconstruction-v1-20261023',out=resolve(root,'wave-cache')
const bytes=await readFile(resolve(root,'target-sources.json')),sources=JSON.parse(bytes),plan=JSON.parse(await readFile(resolve(root,'target-plan-before-render.json')))
const dsp=digest(await readFile('client/src/lib/audio/smartnetDsp.ts')),guardHash=digest(await readFile('client/src/lib/audio/smartnetQuietProtection.ts'))
if(dsp!==plan.dspSha256||guardHash!==plan.guardSha256)throw Error('Changed production processing')
const identity={model:'frozen-primary-plus-quiet-guard',modelSha256:plan.primaryOnnxSha256,sourcesSha256:digest(bytes),profile:'protect12-bounded-v1',dspSha256:dsp,guardSha256:guardHash,runnerSha256:digest(await readFile(new URL(import.meta.url)))}
await mkdir(out,{recursive:true});const rows=await loadProgress(out,identity),done=new Set(rows.map(r=>r.id))
for(const record of sources.registry){
 if(done.has(record.id))continue
 const input=await readFile(record.input),cache=await readFile(record.fineFile)
 if(digest(input)!==record.inputSha256||digest(cache)!==record.fineSha256)throw Error('Changed target source')
 const {samples,sampleRate}=readWav(input),count=samples.length+48000,neural=new Float32Array(cache.buffer.slice(cache.byteOffset,cache.byteOffset+cache.length))
 if(sampleRate!==48000||neural.length!==count/480*1028)throw Error('Wrong target shape')
 const framer=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection('protect12-bounded-v1'),block=new Float32Array(480),spectrum=new Float32Array(1026),fine=new Float32Array(1028),enhanced=new Float32Array(1028),hop=new Float32Array(480),pcm=new Float32Array(count)
 for(let at=0;at<count;at+=480){
  block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));framer.analyze(block,spectrum,fine)
  const offset=at/480*1028;enhanced.set(neural.subarray(offset,offset+1028));guard.apply(fine,enhanced);framer.synthesize(enhanced,hop);pcm.set(hop,at)
 }
 if(!pcm.every(Number.isFinite))throw Error('Non-finite target PCM')
 const wav=writeWav(pcm.subarray(304,304+samples.length),48000);await atomicWrite(resolve(out,record.id+'.wav'),wav)
 rows.push({id:record.id,sha256:digest(wav),inputSha256:record.inputSha256,sourceFineSha256:record.fineSha256});await saveProgress(out,identity,rows)
 if(rows.length%8===0)console.log(JSON.stringify({rendered:rows.length,total:sources.registry.length}))
}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({...identity,complete:rows.length===sources.registry.length,rows},null,2));console.log(JSON.stringify({complete:true,rendered:rows.length}))
