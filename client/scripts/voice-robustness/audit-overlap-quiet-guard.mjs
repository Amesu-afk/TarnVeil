// Same original model, two independent synthesis states; guard bypass is diagnostic.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const{SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),{SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts'),ort=await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
const base='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10',root=resolve(base,'voice-overlap-guard-audit-20261022');await mkdir(root)
ort.env.wasm.wasmPaths=pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const manifest=JSON.parse(await readFile(resolve(base,'voice-overlap-decoder-20261022/screen/cases.json'))),ids=['clean-p268-a18','p268-mouse0-a18','clean-p269-a18','p269-mouse1-a18','clean-p275-a18','p275-mouse2-a18'],cases=ids.map(id=>manifest.cases.find(c=>c.id===id))
const model=await readFile('output/voice-quiet-click-repair-v2-20261021/encoder-1600.onnx');if(digest(model)!=='622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13')throw Error('Frozen model changed')
await atomicWrite(resolve(root,'plan.json'),JSON.stringify({cases,modelSha256:digest(model),scriptSha256:digest(await readFile(new URL(import.meta.url))),scope:'Diagnostic ablation of original quiet guard on same public waveform, model,DSP and304 alignment. No runtime change, no new candidate, no private voice. Must assess quiet speech damage as well as click changes.'},null,2))
const nn=await ort.InferenceSession.create(model),width=nn.inputMetadata[nn.inputNames.indexOf('hidden')].shape.at(-1),rows=[]
try{for(const scene of cases){
 const inputBytes=await readFile(scene.input),raw=readWav(inputBytes).samples,analysis=new SmartNetMultiresStft(),synthA=new SmartNetMultiresStft(),synthB=new SmartNetMultiresStft(),guard=new SmartNetQuietProtection('protect12-bounded-v1'),spectrum=new Float32Array(1026),fine=new Float32Array(1028),block=new Float32Array(480),pcmA=new Float32Array(480),pcmB=new Float32Array(480),a=new Float32Array(raw.length+48000),b=new Float32Array(raw.length+48000)
 let hidden=new Float32Array(width),previous=new Float32Array(513)
 for(let at=0;at<a.length;at+=480){block.fill(0);if(at<raw.length)block.set(raw.subarray(at,at+480));analysis.analyze(block,spectrum,fine);const r=await nn.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out']);hidden=r.hidden_out.data;previous=r.log_magnitude_out.data;const frame=r.enhanced.data;synthA.synthesize(frame,pcmA);guard.apply(fine,frame);synthB.synthesize(frame,pcmB);a.set(pcmA,at);b.set(pcmB,at)}
 const before=a.subarray(304,304+raw.length),after=b.subarray(304,304+raw.length),baselineBytes=await readFile(scene.baselineFile),baseline=readWav(baselineBytes).samples
 if(digest(baselineBytes)!==scene.baselineRecord.sha256||!baseline.every((v,i)=>Object.is(v,after[i])))throw Error('Existing guarded reference not reproduced exactly')
 await atomicWrite(resolve(root,scene.id+'--without-guard.wav'),writeWav(before,48000));await atomicWrite(resolve(root,scene.id+'--with-guard.wav'),writeWav(after,48000));rows.push({id:scene.id,guardedReferenceSampleExact:true,inputSha256:digest(inputBytes),existingReferenceSha256:digest(baselineBytes)});console.log(JSON.stringify(rows.at(-1)))
}}finally{await nn.release()}
await atomicWrite(resolve(root,'run.json'),JSON.stringify({rows,allGuardedReferencesExact:true},null,2))
