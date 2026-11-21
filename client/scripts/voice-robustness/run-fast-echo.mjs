import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const [corpusArg,mode='linear-reference-selected',implementation='selected']=process.argv.slice(2)
if(!corpusArg)throw Error('Usage: node --experimental-transform-types run-linear-echo.mjs corpus/echo')
if(!['selected','experimental','bounded','silence-safe','sender-growth','stable','paired','fast'].includes(implementation))throw Error('Invalid implementation')
const source=implementation==='selected'?'./linear-return-echo.ts':implementation==='bounded'?'./energy-bounded-return-echo.ts':implementation==='silence-safe'?'./silence-safe-return-echo.ts':implementation==='sender-growth'?'./sender-return-echo.ts':implementation==='stable'?'./stable-return-echo.ts':implementation==='fast'?'./fast-return-echo.ts':implementation==='paired'?'./paired-return-echo.ts':'./linear-return-echo-experiment.ts'
const adapter=await import(source),LinearReturnEcho=implementation==='bounded'?adapter.EnergyBoundedReturnEcho:implementation==='silence-safe'?adapter.SilenceSafeReturnEcho:adapter.LinearReturnEcho
if(!/^linear-reference[\w-]*$/.test(mode))throw Error('Invalid output mode')
const corpus=resolve(corpusArg),bytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(bytes),folder=resolve(corpus,mode)
const hashFile=async name=>digest(await readFile(new URL(name,import.meta.url)))
const identity={engine:'partitioned-linear-reference-nlms-prototype',mode,dryDelaySamples:0,corpusSha256:digest(bytes),adapterSha256:await hashFile(source),presenceSha256:['stable','paired','fast'].includes(implementation)?await hashFile('./return-presence.ts'):null,spectralSha256:['paired','fast'].includes(implementation)?await hashFile(implementation==='fast'?'./fast-spectral-return-presence.ts':'./spectral-return-presence.ts'):null,stableSha256:['paired','fast'].includes(implementation)?await hashFile('./stable-return-echo.ts'):null,acceptedSha256:['paired','fast'].includes(implementation)?await hashFile('./sender-return-echo.ts'):null,baseAdapterSha256:await hashFile('./linear-return-echo.ts'),evidenceSha256:await hashFile('./reference-evidence.ts'),runnerSha256:await hashFile('./run-fast-echo.mjs'),checkpointSha256:await hashFile('./checkpoint.mjs')}
await mkdir(folder,{recursive:true});const rows=await loadProgress(folder,identity),done=new Map(rows.map(r=>[r.id,r]))
for(const scene of manifest.cases){
  const inputBytes=await readFile(resolve(corpus,scene.input)),referenceBytes=await readFile(resolve(corpus,scene.reference))
  const previous=done.get(scene.id)
  if(previous){if(previous.inputSha256!==digest(inputBytes)||previous.referenceSha256!==digest(referenceBytes))throw Error('Changed source');console.log(JSON.stringify({id:scene.id,resumed:true}));continue}
  const input=readWav(inputBytes),reference=readWav(referenceBytes)
  if(input.sampleRate!==48000||reference.sampleRate!==48000||input.samples.length!==reference.samples.length||input.samples.length%480)throw Error('Invalid scene')
  const processor=new LinearReturnEcho(),result=new Float32Array(input.samples.length),times=[]
  for(let at=0;at<result.length;at+=480){
    const started=performance.now();processor.process(reference.samples.subarray(at,at+480),input.samples.subarray(at,at+480),result.subarray(at,at+480));times.push(performance.now()-started)
  }
  if(processor.state!=='active')throw Error(`Filter failed: ${scene.id}`)
  const wav=writeWav(result,48000);await atomicWrite(resolve(folder,scene.id+'.wav'),wav)
  times.sort((a,b)=>a-b);rows.push({id:scene.id,condition:scene.condition,inputSha256:digest(inputBytes),referenceSha256:digest(referenceBytes),delaySamples:processor.delaySamples,updates:processor.updates,boundedBlocks:processor.boundedBlocks??0,silentBlocks:processor.silentBlocks??0,growthFreezes:processor.growthFreezes??0,p50Ms:times[Math.floor(times.length*.5)],p95Ms:times[Math.floor(times.length*.95)],sha256:digest(wav)})
  await saveProgress(folder,identity,rows)
  console.log(JSON.stringify(rows.at(-1)))
}
await atomicWrite(resolve(folder,'run.json'),JSON.stringify({...identity,boundary:manifest.boundary,rows},null,2))
