import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Candidate}=await import('./reliable-delay-return.ts')
const [corpusArg,previousArg,outArg]=process.argv.slice(2),corpus=resolve(corpusArg),previous=resolve(previousArg),out=resolve(outArg);await mkdir(out,{recursive:true});const manifest=JSON.parse(await readFile(resolve(corpus,'cases.json'))),rows=[]
for(const scene of manifest.cases){const x=readWav(await readFile(resolve(corpus,scene.input))),r=readWav(await readFile(resolve(corpus,scene.reference))),baseline=readWav(await readFile(resolve(previous,scene.id+'--fast.wav'))).samples,candidate=new Candidate(),y=new Float32Array(x.samples.length)
 for(let at=0;at<y.length;at+=480)candidate.process(r.samples.subarray(at,at+480),x.samples.subarray(at,at+480),y.subarray(at,at+480))
 const target=readWav(await readFile(resolve(corpus,scene.target))).samples,windows=[]
 for(const [start,end]of [[3,5.5],[6.5,9.5],[10.5,11.5],[10.5,13.5],[14.5,16.5],[17.5,19.5]]){let a=0,b=0,ss=0,sa=0,sy=0;for(let i=Math.round(start*48000);i<Math.round(end*48000);i++){const s=target[i];a+=(baseline[i]-s)**2;b+=(y[i]-s)**2;ss+=s*s;sa+=s*baseline[i];sy+=s*y[i]}windows.push({start,end,targetRms:Math.sqrt(ss/((end-start)*48000)),errorGainDb:10*Math.log10(Math.max(a,1e-24)/Math.max(b,1e-24)),baselineGainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sa/ss),1e-12)):null,gainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null})}
 const bytes=writeWav(y,48000);await atomicWrite(resolve(out,scene.id+'.wav'),bytes);rows.push({id:scene.id,sha256:digest(bytes),guardedBlocks:candidate.rejectedDelayMoves,bitExact:baseline.every((v,i)=>v===y[i]),windows});console.log(JSON.stringify(rows.at(-1)))
}
await atomicWrite(resolve(out,'results.json'),JSON.stringify({candidateSha256:digest(await readFile(new URL('./reliable-delay-return.ts',import.meta.url))),coreSha256:digest(await readFile(new URL('./reliable-delay-echo.ts',import.meta.url))),rows,boundary:'Raw pre-model Fast output comparison. No target in inference. Saved public mixtures, no browser/physical claim.'},null,2))

