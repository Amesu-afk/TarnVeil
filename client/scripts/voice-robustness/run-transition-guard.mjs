// One frozen model inference; v12 and transition alternatives have separate state.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Fast}=await import('./fast-return-echo.ts'),{SmartNetMultiresStft}=await import('../../src/lib/audio/smartnetDsp.ts'),{SmartNetQuietProtection}=await import('../../src/lib/audio/smartnetQuietProtection.ts'),{ResidualSpeechProtection}=await import('./residual-speech-protection.ts'),{TransitionSpeechProtection}=await import('./transition-speech-protection.ts')
const [corpusArg,outArg]=process.argv.slice(2),corpus=resolve(corpusArg),out=resolve(outArg);await mkdir(out,{recursive:true});const manifestBytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(manifestBytes)
const hash=async name=>digest(await readFile(new URL(name,import.meta.url))),model=await readFile(new URL('../../smartnet-assets/smartnet-v54-psa.onnx',import.meta.url))
const profiles={v12:null,low60:{transitionFrames:12,transitionFloor:.65,lowVoiceBin:true},both60:{transitionFrames:12,transitionFloor:.65,harmonicAnchor:true,lowVoiceBin:true}}
const names=['transition-speech-protection.ts','residual-speech-protection.ts','fast-return-echo.ts','fast-spectral-return-presence.ts','stable-return-echo.ts','return-presence.ts','reference-evidence.ts','checkpoint.mjs','run-transition-guard.mjs'],identity={sources:Object.fromEntries(await Promise.all(names.map(async n=>[n,await hash(n)]))),profiles,modelSha256:digest(model),corpusSha256:digest(manifestBytes),synthesisAlignmentSamples:304,profile:'protect12-bounded-v1'}
for(const n of ['smartnetDsp.ts','smartnetQuietProtection.ts','gtcrnDsp.ts'])identity.sources[n]=await hash('../../src/lib/audio/'+n)
const rows=await loadProgress(out,identity),done=new Map(rows.map(r=>[r.sceneId,r])),ort=await import(new URL('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs',import.meta.url));ort.env.wasm.wasmPaths=new URL('../../node_modules/onnxruntime-web/dist/',import.meta.url).href;ort.env.wasm.numThreads=1;ort.env.logLevel='error'
const session=await ort.InferenceSession.create(model),width=session.inputMetadata[session.inputNames.indexOf('hidden')].shape.at(-1)
try{for(const scene of manifest.cases){
 const xb=await readFile(resolve(corpus,scene.input)),rb=await readFile(resolve(corpus,scene.reference)),x=readWav(xb),r=readWav(rb),hashes={inputSha256:digest(xb),referenceSha256:digest(rb)}
 const prior=done.get(scene.id);if(prior){if(Object.entries(hashes).some(([k,v])=>prior[k]!==v))throw Error('Changed corpus');for(const [file,sha]of Object.entries(prior.files))if(digest(await readFile(resolve(out,file)))!==sha)throw Error('Changed output');continue}
 if(x.sampleRate!==48000||r.sampleRate!==48000||x.samples.length!==r.samples.length||x.samples.length%480)throw Error('Invalid source')
 const fast=new Float32Array(x.samples.length),removed=new Float32Array(fast.length),echo=new Fast();for(let at=0;at<fast.length;at+=480)echo.process(r.samples.subarray(at,at+480),x.samples.subarray(at,at+480),fast.subarray(at,at+480));for(let i=0;i<fast.length;i++)removed[i]=x.samples[i]-fast[i]
 const total=fast.length+48000,analyzer=new SmartNetMultiresStft(),refAnalyzer=new SmartNetMultiresStft(),branches=Object.entries(profiles).map(([name,options])=>({name,guard:options?new TransitionSpeechProtection(options):new ResidualSpeechProtection(),synth:new SmartNetMultiresStft(),y:new Float32Array(total)})),baseGuard=new SmartNetQuietProtection('protect12-bounded-v1'),spectrum=new Float32Array(1026),fine=new Float32Array(1028),refSpectrum=new Float32Array(1026),refFine=new Float32Array(1028),block=new Float32Array(480),refBlock=new Float32Array(480),produced=new Float32Array(480)
 let hidden=new Float32Array(width),previous=new Float32Array(513)
 for(let at=0;at<total;at+=480){block.fill(0);refBlock.fill(0);if(at<fast.length){block.set(fast.subarray(at,at+480));refBlock.set(removed.subarray(at,at+480))}analyzer.analyze(block,spectrum,fine);refAnalyzer.analyze(refBlock,refSpectrum,refFine)
  const result=await session.run({spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,width]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])},['enhanced','hidden_out','log_magnitude_out']);hidden=result.hidden_out.data;previous=result.log_magnitude_out.data;baseGuard.apply(fine,result.enhanced.data)
  for(const branch of branches){const s=result.enhanced.data.slice();branch.guard.observe(spectrum);branch.guard.apply(fine,refFine,s);branch.synth.synthesize(s,produced);branch.y.set(produced,at)}
 }
 const files={},stats={};for(const branch of branches){const y=branch.y.subarray(304,304+fast.length);if(!y.every(Number.isFinite))throw Error('Nonfinite');const bytes=writeWav(y,48000),file=scene.id+'--'+branch.name+'.wav';await atomicWrite(resolve(out,file),bytes);files[file]=digest(bytes);stats[branch.name]={protectedBins:branch.guard.protectedBins,transitionSubframes:branch.guard.transitionSubframes??0}}
 rows.push({id:scene.id+'--v12',sceneId:scene.id,...hashes,files,stats,sha256:files[scene.id+'--v12.wav']});await saveProgress(out,identity,rows);console.log(JSON.stringify(rows.at(-1)))
}}finally{await session.release()}
await atomicWrite(resolve(out,'run.json'),JSON.stringify({...identity,rows,boundary:'Shared original neural inference, three separately stateful protections/syntheses. No clean target loaded by runner. Frozen304sample synthesis alignment, no browser or physical quality claim.'},null,2))
