// Shared cached neural output, identical v12 states, optional coherent cleanup.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {CoherentResidualEcho}=await import('./coherent-residual-echo.ts'),{ResidualSpeechProtection}=await import('./residual-speech-protection.ts'),{SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts')
const [cacheArg,captureArg,outArg]=process.argv.slice(2),cache=resolve(cacheArg),capture=resolve(captureArg),out=resolve(outArg);await mkdir(out,{recursive:true});const meta=JSON.parse(await readFile(resolve(cache,'cache.json'))),arrays={}
for(const [key,value]of Object.entries(meta.files)){const bytes=await readFile(resolve(cache,key+'.f32'));if(digest(bytes)!==value.sha256)throw Error('Changed cache');arrays[key]=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4)}
const profiles={v12:null,gentle:[.5,.8],default:[.8,.7],strong:[.95,.6]},results=[];let baseline
for(const [name,options]of Object.entries(profiles)){
 const guard=new ResidualSpeechProtection(),residual=options?new CoherentResidualEcho(...options):null,synth=new SmartNetMultiresStft(),full=new Float32Array(meta.total),produced=new Float32Array(480)
 for(let frame=0;frame<meta.total/480;frame++){const spec=arrays.baseline.slice(frame*1028,(frame+1)*1028),ref=arrays.reference.subarray(frame*1028,(frame+1)*1028),raw=arrays.fine.subarray(frame*1028,(frame+1)*1028);guard.observe(arrays.long.subarray(frame*1026,(frame+1)*1026));guard.apply(raw,ref,spec);residual?.apply(ref,spec,raw);synth.synthesize(spec,produced);full.set(produced,frame*480)}
 const y=full.slice(meta.prefix+304+480,meta.prefix+304+480+meta.length);if(name==='v12')baseline=y;if(!y.every(Number.isFinite))throw Error('Nonfinite');const bytes=writeWav(y,48000);await atomicWrite(resolve(out,name+'.wav'),bytes)
 const target=readWav(await readFile(resolve(capture,'desired-target.wav'))).samples,windows=[]
 for(const [start,end]of [[3,5.5],[6.5,9.5],[10.5,13.5],[14.5,16.5],[17.5,19.5]]){let a=0,b=0,ss=0,sy=0,sa=0;for(let i=Math.round(start*48000);i<Math.round(end*48000);i++){const s=target[i];a+=(baseline[i]-s)**2;b+=(y[i]-s)**2;ss+=s*s;sy+=s*y[i];sa+=s*baseline[i]}windows.push({start,end,targetRms:Math.sqrt(ss/((end-start)*48000)),baselineGainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sa/ss),1e-12)):null,gainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null,errorGainDb:10*Math.log10(Math.max(a,1e-24)/Math.max(b,1e-24))})}
 results.push({name,options,sha256:digest(bytes),correctedBins:residual?.correctedBins??0,correctedSubframes:residual?.correctedSubframes??0,independentSubframes:residual?.independentSubframes??0,windows});console.log(JSON.stringify(results.at(-1)))
}
const original=readWav(await readFile(resolve('output/voice-quiet-20261019/ablation-final/default.wav'))).samples;if(!baseline.every((v,i)=>v===original[i]))throw Error('Nonreproducible v12 baseline')
const sources={};for(const n of ['coherent-residual-echo.ts','residual-speech-protection.ts','probe-coherent-residual.mjs'])sources[n]=digest(await readFile(new URL(n,import.meta.url)));await atomicWrite(resolve(out,'results.json'),JSON.stringify({sources,cacheSha256:digest(await readFile(resolve(cache,'cache.json'))),baselineReproducedExactly:true,results,boundary:'Post-model complex reference-coherent cancellation, on frozen cached public model output. No model changes or extra synthesis buffer. Original warmup and304+480 alignment retained. Development reuse; no physical or independent-call proof.'},null,2))
