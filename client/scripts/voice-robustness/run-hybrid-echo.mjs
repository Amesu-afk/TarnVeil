import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks,createRequire} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
import {HybridReturnEcho} from './hybrid-return-echo.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho}=await import('./linear-return-echo.ts'),{ReferenceEvidence}=await import('./reference-evidence.ts')
const [corpusArg,vendorArg,mode='hybrid-v1']=process.argv.slice(2)
if(!vendorArg||!/^hybrid-[\w-]+$/.test(mode))throw Error('Usage: run-hybrid-echo.mjs corpus/echo output/vendor hybrid-version')
const corpus=resolve(corpusArg),vendor=resolve(vendorArg),folder=resolve(corpus,mode),bytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(bytes)
const library=resolve(vendor,'package/dist/webrtcaec3-0.3.0.js'),wasm=await readFile(resolve(vendor,'package/dist/webrtcaec3-0.3.0.wasm'))
const factory=createRequire(import.meta.url)(library),module=await factory({wasmBinary:wasm})
const hashSource=async n=>digest(await readFile(new URL(n,import.meta.url)))
const identity={engine:'hybrid-linear-and-reference-confirmed-aec3',mode,dryDelaySamples:431,corpusSha256:digest(bytes),adapterSha256:await hashSource('./hybrid-return-echo.mjs'),linearSha256:await hashSource('./linear-return-echo.ts'),evidenceSha256:await hashSource('./reference-evidence.ts'),librarySha256:digest(await readFile(library)),wasmSha256:digest(wasm),runnerSha256:await hashSource('./run-hybrid-echo.mjs')}
await mkdir(folder,{recursive:true});const rows=await loadProgress(folder,identity),done=new Map(rows.map(r=>[r.id,r]))
for(const scene of manifest.cases){
  const ib=await readFile(resolve(corpus,scene.input)),rb=await readFile(resolve(corpus,scene.reference)),old=done.get(scene.id)
  if(old){if(old.inputSha256!==digest(ib)||old.referenceSha256!==digest(rb))throw Error('Changed source');continue}
  const input=readWav(ib),reference=readWav(rb)
  if(input.sampleRate!==48000||reference.sampleRate!==48000||input.samples.length!==reference.samples.length)throw Error('Invalid scene')
  const p=new HybridReturnEcho(module,LinearReturnEcho,ReferenceEvidence),out=new Float32Array(input.samples.length)
  try{for(let at=0;at<out.length;at+=480)p.process(reference.samples.subarray(at,at+480),input.samples.subarray(at,at+480),out.subarray(at,at+480));if(p.state!=='active')throw Error('Hybrid failed')}finally{p.dispose()}
  const wav=writeWav(out,48000);await atomicWrite(resolve(folder,scene.id+'.wav'),wav)
  rows.push({id:scene.id,condition:scene.condition,inputSha256:digest(ib),referenceSha256:digest(rb),suppressedFrames:p.suppressedFrames,sha256:digest(wav)});await saveProgress(folder,identity,rows);console.log(JSON.stringify(rows.at(-1)))
}
await atomicWrite(resolve(folder,'run.json'),JSON.stringify({...identity,boundary:manifest.boundary,rows},null,2))
