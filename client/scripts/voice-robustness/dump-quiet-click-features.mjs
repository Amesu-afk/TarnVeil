import {readFile,writeFile} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {readWav} from '../wav.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),[input,out]=process.argv.slice(2),x=readWav(await readFile(input)).samples,dsp=new SmartNetMultiresStft(),long=new Float32Array(x.length/480*1026),fine=new Float32Array(x.length/480*1028),l=new Float32Array(1026),f=new Float32Array(1028)
for(let at=0;at<x.length;at+=480){dsp.analyze(x.subarray(at,at+480),l,f);long.set(l,at/480*1026);fine.set(f,at/480*1028)}
await writeFile(out+'-long.f32',Buffer.from(long.buffer));await writeFile(out+'-fine.f32',Buffer.from(fine.buffer))
