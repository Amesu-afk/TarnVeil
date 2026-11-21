import {readFile} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav} from '../wav.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho}=await import('./linear-return-echo.ts')
const [folder,id]=process.argv.slice(2),root=resolve(folder)
const read=async suffix=>readWav(await readFile(resolve(root,id+suffix+'.wav'))).samples
const x=await read('-reference'),y=await read('-input'),e=await read('-echo'),s=await read('-target'),p=new LinearReturnEcho(),out=new Float32Array(y.length)
for(let at=0;at<y.length;at+=480){
  p.process(x.subarray(at,at+480),y.subarray(at,at+480),out.subarray(at,at+480))
  if(at%48000===47520){
    let error=0,before=0
    for(let i=at-47520;i<at+480;i++){error+=(out[i]-s[i])**2;before+=e[i]**2}
    console.log(JSON.stringify({second:(at+480)/48000,improvementDb:10*Math.log10(Math.max(before,1e-24)/Math.max(error,1e-24)),trust:p.trust,updates:p.updates,delay:p.delaySamples,evidence:p.evidence.correlation}))
  }
}
