import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {spawnSync} from 'node:child_process'
import {readWav,writeWav} from '../wav.mjs'
import {digest,atomicWrite,loadProgress,saveProgress} from './checkpoint.mjs'
const [corpusArg,binaryArg,transparent='hmm',profile='sonora']=process.argv.slice(2)
if(!binaryArg||!['hmm','legacy'].includes(transparent)||!['sonora','sonora-linear'].includes(profile))throw Error('Usage: run-sonora.mjs corpus/echo probe.exe hmm|legacy sonora|sonora-linear')
const corpus=resolve(corpusArg),binary=resolve(binaryArg),mode=profile+'-'+transparent,folder=resolve(corpus,mode),bytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(bytes)
const hashSource=async path=>digest(await readFile(new URL(path,import.meta.url)))
const identity={engine:profile+'-0.2.0',mode,dryDelaySamples:null,binarySha256:digest(await readFile(binary)),corpusSha256:digest(bytes),adapterSha256:await hashSource('./sonora-probe/src/main.rs'),cargoLockSha256:await hashSource(profile==='sonora-linear'?'./sonora-linear-probe/Cargo.lock':'./sonora-probe/Cargo.lock'),patchSha256:profile==='sonora-linear'?digest(await readFile(resolve(dirname(binary),'../../sonora-linear-source/research-provenance.json'))):null,runnerSha256:await hashSource('./run-sonora.mjs')}
await mkdir(folder,{recursive:true});const rows=await loadProgress(folder,identity),done=new Map(rows.map(r=>[r.id,r]))
for(const scene of manifest.cases){
  const inputBytes=await readFile(resolve(corpus,scene.input)),referenceBytes=await readFile(resolve(corpus,scene.reference)),old=done.get(scene.id)
  if(old){if(old.inputSha256!==digest(inputBytes)||old.referenceSha256!==digest(referenceBytes))throw Error('Changed source');continue}
  const input=readWav(inputBytes),reference=readWav(referenceBytes)
  if(input.sampleRate!==48000||reference.sampleRate!==48000||input.samples.length!==reference.samples.length||input.samples.length%480)throw Error('Invalid scene')
  const refPath=resolve(folder,'render.f32'),inPath=resolve(folder,'capture.f32'),outPath=resolve(folder,'output.f32')
  await writeFile(refPath,Buffer.from(reference.samples.buffer,reference.samples.byteOffset,reference.samples.byteLength))
  await writeFile(inPath,Buffer.from(input.samples.buffer,input.samples.byteOffset,input.samples.byteLength))
  const result=spawnSync(binary,[refPath,inPath,outPath,transparent],{encoding:'utf8',windowsHide:true})
  if(result.status!==0)throw Error(result.stderr||'Native AEC failure')
  const pcm=await readFile(outPath)
  if(pcm.length!==input.samples.byteLength)throw Error('Unexpected output length')
  const out=new Float32Array(input.samples.length)
  for(let i=0;i<out.length;i++)out[i]=pcm.readFloatLE(i*4)
  if(!out.every(Number.isFinite))throw Error('Nonfinite AEC')
  const wav=writeWav(out,48000);await atomicWrite(resolve(folder,scene.id+'.wav'),wav)
  rows.push({id:scene.id,condition:scene.condition,inputSha256:digest(inputBytes),referenceSha256:digest(referenceBytes),...JSON.parse(result.stdout),sha256:digest(wav)});await saveProgress(folder,identity,rows);console.log(JSON.stringify(rows.at(-1)))
}
await atomicWrite(resolve(folder,'run.json'),JSON.stringify({...identity,boundary:'Isolated native Sonora AEC3, 48kHz, no NS/AGC/HPF. Synthetic offline inputs; no browser, Worklet, hardware or live call certification.',rows},null,2))
