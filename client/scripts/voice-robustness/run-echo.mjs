import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {createRequire,registerHooks} from 'node:module'
import {resolve,dirname} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {ReturnEchoPrototype} from './return-echo.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const [corpusArg,vendorArg,mode='aec3']=process.argv.slice(2)
if(!['aec3','aec3-evidence'].includes(mode))throw Error('Invalid echo mode')
const {ReferenceEvidence}=mode==='aec3-evidence'?await import('./reference-evidence.ts'):{ReferenceEvidence:null}
const evidenceSourceHash=ReferenceEvidence?createHash('sha256').update(await readFile(new URL('./reference-evidence.ts',import.meta.url))).digest('hex'):null
if(!vendorArg)throw Error('Usage: node run-echo.mjs corpus/echo output/vendor')
const corpus=resolve(corpusArg),vendor=resolve(vendorArg)
const library=resolve(vendor,'package/dist/webrtcaec3-0.3.0.js')
const wasm=await readFile(resolve(vendor,'package/dist/webrtcaec3-0.3.0.wasm'))
const factory=createRequire(import.meta.url)(library),module=await factory({wasmBinary:wasm})
const bytes=await readFile(resolve(corpus,'cases.json')),manifest=JSON.parse(bytes)
await mkdir(resolve(corpus,mode),{recursive:true})
const rows=[]
for(const scene of manifest.cases){
  const incoming=readWav(await readFile(resolve(corpus,scene.input))),reference=readWav(await readFile(resolve(corpus,scene.reference)))
  if(incoming.sampleRate!==48000||reference.sampleRate!==48000||incoming.samples.length!==reference.samples.length||incoming.samples.length%480)throw Error('Invalid pair')
  const processor=new ReturnEchoPrototype(module),result=new Float32Array(incoming.samples.length),times=[]
  const evidence=ReferenceEvidence?new ReferenceEvidence():null
  // Calibrated once on all six no-echo baseline controls, not on a voice identity.
  const dryDelay=431, dryRing=new Float32Array(dryDelay), logs=[]
  let dryCursor=0, wet=0, activeFrames=0
  try{
    for(let at=0;at<result.length;at+=480){
      const started=performance.now(),r=reference.samples.subarray(at,at+480),x=incoming.samples.subarray(at,at+480),y=result.subarray(at,at+480)
      processor.process(r,x,y)
      if(evidence){
        const active=evidence.update(r,x);if(active)activeFrames++
        for(let i=0;i<480;i++){
          const dry=dryRing[dryCursor];dryRing[dryCursor]=x[i];dryCursor=(dryCursor+1)%dryDelay
          wet+=((active?1:0)-wet)*.002
          y[i]=dry*(1-wet)+y[i]*wet
        }
        if(at%4800===0)logs.push({t:at/48000,active,correlation:evidence.correlation,delayMs:evidence.delayMs})
      }
      times.push(performance.now()-started)
    }
    if(processor.state!=='active')throw Error(processor.failure)
  }finally{processor.dispose()}
  const output=writeWav(result,48000);await writeFile(resolve(corpus,mode,scene.id+'.wav'),output)
  if(evidence)await writeFile(resolve(corpus,mode,scene.id+'-evidence.json'),JSON.stringify(logs))
  times.sort((a,b)=>a-b);rows.push({id:scene.id,condition:scene.condition,referenceSpeaker:scene.referenceSpeaker,desiredSpeaker:scene.desiredSpeaker,activeFrames:evidence?activeFrames:null,p50Ms:times[Math.floor(times.length*.5)],p95Ms:times[Math.floor(times.length*.95)],peak:result.reduce((m,x)=>Math.max(m,Math.abs(x)),0),sha256:createHash('sha256').update(output).digest('hex')})
  console.log(JSON.stringify(rows.at(-1)))
}
await writeFile(resolve(corpus,mode,'run.json'),JSON.stringify({engine:'@ennuicastr/webrtcaec3.js@0.3.0',mode,evidenceSha256:evidenceSourceHash,dryDelaySamples:mode==='aec3-evidence'?431:null,librarySha256:createHash('sha256').update(await readFile(library)).digest('hex'),wasmSha256:createHash('sha256').update(wasm).digest('hex'),corpusSha256:createHash('sha256').update(bytes).digest('hex'),adapterSha256:createHash('sha256').update(await readFile(new URL('./return-echo.mjs',import.meta.url))).digest('hex'),boundary:manifest.boundary,rows},null,2))
