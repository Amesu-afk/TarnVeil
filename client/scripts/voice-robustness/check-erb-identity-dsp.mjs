import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {registerHooks} from 'node:module'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const root=resolve(process.argv[2]),out=resolve(root,'identity-check');await mkdir(out)
const corpus=JSON.parse(await readFile(resolve(root,'corpus.json'))),rows=[]
for(const s of corpus.cases.slice(0,2)){
 const bytes=await readFile(s.input);if(digest(bytes)!==s.inputSha256)throw Error('Changed source')
 const {samples}=readWav(bytes),framer=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1026),fine=new Float32Array(1028),hop=new Float32Array(480),result=new Float32Array(528000)
 for(let at=0;at<result.length;at+=480){block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480));framer.analyze(block,long,fine);framer.synthesize(fine,hop);result.set(hop,at)}
 const aligned=result.subarray(304,480304);let maximumSourceDifference=0
 for(let i=0;i<samples.length;i++)maximumSourceDifference=Math.max(maximumSourceDifference,Math.abs(samples[i]-aligned[i]))
 const path=resolve(out,s.id+'.wav'),output=writeWav(aligned,48000);await atomicWrite(path,output);rows.push({id:s.id,path,sha256:digest(output),maximumSourceDifference})
}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({rows,sourceSha256:digest(await readFile(new URL(import.meta.url)))},null,2));console.log(JSON.stringify({rows},null,2))
