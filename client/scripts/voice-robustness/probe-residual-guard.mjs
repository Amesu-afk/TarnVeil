// One inference, two guarded syntheses. The target is scoring data only.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetMultiresStft,SMARTNET_SUBFRAME_DELAY}=await import('../../src/lib/audio/smartnetDsp.ts'),{SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts'),{ResidualSpeechProtection}=await import('./residual-speech-protection.ts')
const [captureArg,outArg,cacheArg]=process.argv.slice(2),folder=resolve(captureArg),out=resolve(outArg);await mkdir(out,{recursive:true})
const read=async name=>{const bytes=await readFile(resolve(folder,name+'.wav'));return{...readWav(bytes),sha256:digest(bytes)}}
const [x,raw,target,live]=await Promise.all(['echo-filter','microphone-mix','desired-target','smartnet-chain'].map(read)),metadata=JSON.parse(await readFile(resolve(folder,'chain-metadata.json'))),prefix=metadata.captureStartFrame-metadata.chain.stats.sourceOriginFrame
if(!Number.isSafeInteger(prefix)||prefix<0)throw Error('Missing source warmup')
const length=960000,total=Math.ceil((prefix+length+48000)/480)*480,input=new Float32Array(total),reference=new Float32Array(total);input.set(x.samples.subarray(0,length),prefix)
for(let i=0;i<length;i++)reference[prefix+i]=(i>=480?raw.samples[i-480]:0)-x.samples[i]
const ort=await import(new URL('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs',import.meta.url));ort.env.wasm.wasmPaths=new URL('../../node_modules/onnxruntime-web/dist/',import.meta.url).href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const model=await readFile(new URL('../../smartnet-assets/smartnet-v54-psa.onnx',import.meta.url)),session=await ort.InferenceSession.create(model),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
const analyzer=new SmartNetMultiresStft(),refAnalyzer=new SmartNetMultiresStft(),synth=[new SmartNetMultiresStft(),new SmartNetMultiresStft()],quiet=new SmartNetQuietProtection('protect12-bounded-v1'),guard=new ResidualSpeechProtection(),spectrum=new Float32Array(1026),fine=new Float32Array(1028),refSpectrum=new Float32Array(1026),refFine=new Float32Array(1028),produced=new Float32Array(480),ys=[new Float32Array(total),new Float32Array(total)],trace=[],cached={long:[],fine:[],reference:[],baseline:[]}
let hidden=new Float32Array(width),previous=new Float32Array(513)
try{for(let at=0;at<total;at+=480){
 analyzer.analyze(input.subarray(at,at+480),spectrum,fine);refAnalyzer.analyze(reference.subarray(at,at+480),refSpectrum,refFine)
 const r=await session.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out']);hidden=r.hidden_out.data;previous=r.log_magnitude_out.data
 quiet.apply(fine,r.enhanced.data);if(cacheArg==='cache'){cached.long.push(spectrum.slice());cached.fine.push(fine.slice());cached.reference.push(refFine.slice());cached.baseline.push(r.enhanced.data.slice())}guard.observe(spectrum);const protectedSpectrum=r.enhanced.data.slice();guard.apply(fine,refFine,protectedSpectrum)
 for(const [index,data]of [[0,r.enhanced.data],[1,protectedSpectrum]]){synth[index].synthesize(data,produced);ys[index].set(produced,at)}
 if(at%4800===0)trace.push({seconds:(at-prefix)/48000,pitch:guard.lastPitch,peaks:guard.lastPeaks,coarsePeaks:guard.coarsePeaks,amount:guard.lastAmount,protectedSubframes:guard.protectedSubframes,protectedBins:guard.protectedBins})
}}finally{await session.release()}
const aligned=ys.map(y=>y.slice(prefix+SMARTNET_SUBFRAME_DELAY+480,prefix+SMARTNET_SUBFRAME_DELAY+480+length)),windows=[]
for(const [start,end]of [[3,5.5],[6.5,9.5],[10.5,13.5],[17.5,19.5]]){
 let a=0,b=0,l=0,ss=0,sy=0
 for(let i=start*48000;i<end*48000;i++){const s=target.samples[i];a+=(aligned[0][i]-s)**2;b+=(aligned[1][i]-s)**2;l+=(aligned[0][i]-live.samples[i+metadata.chain.stats.playbackDelaySamples+480])**2;ss+=s*s;sy+=s*aligned[1][i]}
 const n=(end-start)*48000;windows.push({start,end,baselineErrorRms:Math.sqrt(a/n),protectedErrorRms:Math.sqrt(b/n),gainDb:ss>1e-20?20*Math.log10(Math.max(Math.abs(sy/ss),1e-12)):null,errorGainDb:10*Math.log10(Math.max(a,1e-24)/Math.max(b,1e-24)),baselineVsLiveRms:Math.sqrt(l/n)})
}
if(cacheArg==='cache'){
 const files={};for(const [name,blocks]of Object.entries(cached)){const data=new Float32Array(blocks.length*blocks[0].length);for(let i=0;i<blocks.length;i++)data.set(blocks[i],i*blocks[i].length);const bytes=Buffer.from(data.buffer);await atomicWrite(resolve(out,name+'.f32'),bytes);files[name]={stride:blocks[0].length,sha256:digest(bytes)}}
 await atomicWrite(resolve(out,'cache.json'),JSON.stringify({prefix,length,total,files,inputSha256:x.sha256,targetSha256:target.sha256,modelSha256:digest(model),dspSha256:digest(await readFile(new URL('../../src/lib/audio/smartnetDsp.ts',import.meta.url))),productionGuardSha256:digest(await readFile(new URL('../../src/lib/audio/smartnetQuietProtection.ts',import.meta.url))),baselineReproducesLive:windows.every(w=>w.baselineVsLiveRms===0),boundary:'Cached raw analysis and AFTER-production-guard model output, before any research protection. Cache never contains a clean target as inference input.'},null,2))
}
for(const [i,name]of ['baseline','protected'].entries())await atomicWrite(resolve(out,name+'.wav'),writeWav(aligned[i],48000))
const result={sources:{guardSha256:digest(await readFile(new URL('./residual-speech-protection.ts',import.meta.url))),runnerSha256:digest(await readFile(new URL('./probe-residual-guard.mjs',import.meta.url)))},inputSha256:x.sha256,microphoneSha256:raw.sha256,targetSha256:target.sha256,prefix,modelSha256:digest(model),windows,trace,protectedSubframes:guard.protectedSubframes,protectedBins:guard.protectedBins,boundary:'Development replay, actual frozen model with parallel postprocessing. Guard sees only Fast output and actually removed echo sidechain, never clean target. Known captured warmup and304+480 source alignment; no optimized target lag.'}
await atomicWrite(resolve(out,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({windows,protectedSubframes:guard.protectedSubframes,protectedBins:guard.protectedBins}))
