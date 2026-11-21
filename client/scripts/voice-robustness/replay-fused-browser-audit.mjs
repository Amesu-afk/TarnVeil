// Independent NN/DSP/VAD replay of captured source clocks, including full zero prefix.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const{SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),{SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts'),ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const root=resolve(process.argv[2]),plan=JSON.parse(await readFile(resolve(root,'plan.json'))),out=resolve(root,'independent-replay');await mkdir(out,{recursive:true});let complete=false;try{await readFile(resolve(out,'results.json'));complete=true}catch{}if(complete)throw Error('Never overwrite completed replay');const model=await readFile(plan.smartnetModel),vadModel=await readFile(plan.vadModel);if(digest(model)!==plan.smartnetSha256||digest(vadModel)!==plan.vadSha256)throw Error('Model changed')
ort.env.wasm.numThreads=plan.neuralThreads??1
const nn=await ort.InferenceSession.create(model,{executionProviders:['wasm'],graphOptimizationLevel:'all'}),vad=await ort.InferenceSession.create(vadModel,{executionProviders:['wasm'],graphOptimizationLevel:'all'}),width=nn.inputMetadata[nn.inputNames.indexOf('hidden')].shape.at(-1),rows=[]
const peakDifference=(a,b)=>{if(a.length!==b.length)throw Error('Different lengths');let max=0;for(let i=0;i<a.length;i++)max=Math.max(max,Math.abs(a[i]-b[i]));return max}
try{for(const scene of plan.cases){
 const folder=resolve(root,'captures',scene.id),metaBytes=await readFile(resolve(folder,'metadata.json')),m=JSON.parse(metaBytes),rawBytes=await readFile(resolve(folder,'raw.wav')),raw=readWav(rawBytes).samples,prefix=m.captureStartFrame-m.stats.sourceOriginFrame;if(prefix<0||!Number.isInteger(prefix))throw Error('Invalid prefix')
 const n=Math.ceil(Math.max(prefix+raw.length+48000,m.stats.fusedNnLog.length*480,m.stats.fusedVadLog.length*1536)/480)*480,x=new Float32Array(n);x.set(raw,prefix);const grid=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection('protect12-bounded-v1'),spectrum=new Float32Array(1026),fine=new Float32Array(1028),pcm=new Float32Array(480),full=new Float32Array(n),probabilities=[];let hidden=new Float32Array(width),previous=new Float32Array(513)
 for(let at=0;at<n;at+=480){grid.analyze(x.subarray(at,at+480),spectrum,fine);const r=await nn.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out','auxiliary_logits']);hidden=r.hidden_out.data;previous=r.log_magnitude_out.data;probabilities.push(1/(1+Math.exp(-r.auxiliary_logits.data[0])));guard.apply(fine,r.enhanced.data);grid.synthesize(r.enhanced.data,pcm);full.set(pcm,at)}
 // JS Math.exp can differ at ~1e-16 across Node/Chromium; NN PCM below remains exact.
 const nnProbabilityDifference=peakDifference(probabilities.slice(0,m.stats.fusedNnLog.length),m.stats.fusedNnLog);if(nnProbabilityDifference>1e-12)throw Error('NN probability replay mismatch: '+nnProbabilityDifference)
 const sourceOffset=m.sourceStartFrame-m.stats.sourceOriginFrame,alignedExpected=new Float32Array(scene.samples)
 // Healthy playout writes raw + (processed - raw), not processed directly.
 // Include the same IEEE754 arithmetic; differences otherwise appear near zero.
 for(let i=0;i<scene.samples;i++){const rawSample=x[sourceOffset+i];alignedExpected[i]=rawSample+(full[sourceOffset+304+i]-rawSample)}
 const offset=m.sourceStartFrame-m.captureStartFrame+m.stats.playbackDelaySamples,baseline=readWav(await readFile(resolve(folder,'model.wav'))).samples.subarray(offset,offset+scene.samples),modelDifference=peakDifference(baseline,alignedExpected);if(modelDifference!==0)throw Error('NN PCM replay mismatch '+scene.id+' '+modelDifference)
 let state=new Float32Array(256),context=new Float32Array(64);const vadProbabilities=[]
 for(let frame=0;frame<m.stats.fusedVadLog.length;frame++){const input=new Float32Array(576);input.set(context);for(let i=0;i<512;i++)input[64+i]=Math.max(-1,Math.min(1,x[frame*1536+i*3]*8));const r=await vad.run({input:new ort.Tensor('float32',input,[1,576]),state:new ort.Tensor('float32',state,[2,1,128]),sr:new ort.Tensor('int64',new BigInt64Array([16000n]),[])});vadProbabilities.push(Number(r[vad.outputNames[0]].data[0]));state=new Float32Array(r[vad.outputNames[1]].data);context=input.slice(-64)}
 const vadDifference=peakDifference(vadProbabilities,m.stats.fusedVadLog);if(vadDifference!==0)throw Error('VAD probability replay mismatch '+vadDifference)
 const bytes=writeWav(alignedExpected,48000),file=scene.id+'.wav';await atomicWrite(resolve(out,file),bytes);rows.push({id:scene.id,modelMaxDifference:modelDifference,nnProbabilityMaxDifference:nnProbabilityDifference,vadProbabilityMaxDifference:vadDifference,fullPrefixSamples:m.sourceStartFrame-m.stats.sourceOriginFrame,unrecordedPrefixSamples:prefix,rawCaptureSha256:digest(rawBytes),metadataSha256:digest(metaBytes),expectedFile:file,expectedSha256:digest(bytes)});console.log(JSON.stringify(rows.at(-1)))
}}finally{await nn.release();await vad.release()}
await atomicWrite(resolve(out,'results.json'),JSON.stringify({modelSha256:digest(model),vadSha256:digest(vadModel),scriptSha256:digest(await readFile(new URL('./replay-fused-browser-audit.mjs',import.meta.url))),rows,scope:'Independent single-thread WASM NN/guard/synthesis and generic VAD states, fixed source clocks and full warmup. No target-based alignment, private training, call/device certification or deployment.'},null,2))
