import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { registerHooks } from 'node:module'
import { readWav } from '../wav.mjs'
import { atomicWrite, digest } from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const root=resolve(process.argv[2]),plan=JSON.parse(await readFile(resolve(root,'plan-before-render.json')))
const rows=[]
for(const scene of plan.cases){
 const bytes=await readFile(scene.input);if(digest(bytes)!==scene.inputSha256)throw Error('Changed source')
 const {samples}=readWav(bytes),framer=new SmartNetMultiresStft(),block=new Float32Array(480),long=new Float32Array(1100*1026),fine=new Float32Array(1100*1028)
 for(let frame=0;frame<1100;frame++){
  const at=frame*480;block.fill(0);if(at<samples.length)block.set(samples.subarray(at,at+480))
  framer.analyze(block,long.subarray(frame*1026,(frame+1)*1026),fine.subarray(frame*1028,(frame+1)*1028))
 }
 const hashes={}
 for(const[name,data]of Object.entries({long,fine})){const bytes=Buffer.from(data.buffer);await atomicWrite(resolve(root,'cache',scene.id,'full-'+name+'.f32'),bytes);hashes[name]=digest(bytes)}
 rows.push({id:scene.id,hashes})
}
await atomicWrite(resolve(root,'training-grid.json'),JSON.stringify({complete:true,dspSha256:digest(await readFile('client/src/lib/audio/smartnetDsp.ts')),rows},null,2))
console.log(JSON.stringify({cases:rows.length,complete:true}))
