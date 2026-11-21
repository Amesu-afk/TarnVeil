import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav} from '../wav.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),[inputArg,outArg]=process.argv.slice(2),out=resolve(outArg),x=readWav(await readFile(resolve(inputArg))).samples,n=Math.ceil((x.length+960)/480)*480,framer=new SmartNetMultiresStft(),spectrum=new Float32Array(1026),fine=new Float32Array(1028),hop=new Float32Array(480),pcm=new Float32Array(480),masked=new Float32Array(n/240*514),output=new Float32Array(n)
for(let at=0;at<n;at+=480){hop.fill(0);if(at<x.length)hop.set(x.subarray(at,at+480));framer.analyze(hop,spectrum,fine);for(let s=0;s<2;s++)for(let b=0;b<257;b++){const i=s*514+b*2,g=.3+.7*Math.sin(b*.017+(at/240+s)*.09)**2,a=.03*Math.cos(b*.05),re=fine[i],im=fine[i+1];fine[i]=g*(re*Math.cos(a)-im*Math.sin(a));fine[i+1]=g*(re*Math.sin(a)+im*Math.cos(a))}masked.set(fine,at/240*514);framer.synthesize(fine,pcm);output.set(pcm,at)}
await mkdir(out,{recursive:true});for(const[name,v]of [['masked',masked],['output',output]])await writeFile(resolve(out,name+'.f32'),new Uint8Array(v.buffer));console.log(JSON.stringify({frames:n/240,emittedSamples:n}))
