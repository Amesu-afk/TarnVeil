import { mkdir, readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readWav, writeWav } from '../wav.mjs'
import { atomicWrite, digest } from './checkpoint.mjs'
import { attenuationOracle } from './continuous-logit-target.mjs'
registerHooks({ resolve(s,c,next) { try { return next(s,c) } catch(e) { if(!s.startsWith('.')) throw e; return next(s+'.ts',c) } } })
const root = resolve(process.argv[2]), plan = JSON.parse(await readFile(resolve(root, 'plan-before-render.json')))
const { SmartNetMultiresStft } = await import('../../src/lib/audio/smartnetDsp.ts')
const { SmartNetQuietProtection } = await import('../../src/lib/audio/smartnetQuietProtection.ts')
const ort = await import('../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')
ort.env.wasm.wasmPaths = pathToFileURL(resolve('client/node_modules/onnxruntime-web/dist')+'/').href
ort.env.wasm.numThreads=1; ort.env.logLevel='error'
const bytes = await readFile(resolve(root,'current-with-head-outputs.onnx'))
if(digest(bytes)!==plan.debugModelSha256) throw Error('Changed debug graph')
const session = await ort.InferenceSession.create(bytes,{executionProviders:['wasm']})
const original = await ort.InferenceSession.create(await readFile('client/smartnet-assets/smartnet-v54-clicks-v1.onnx'),{executionProviders:['wasm']})
const rows = []
try { for (const scene of plan.cases) {
  const rawBytes=await readFile(scene.input), targetBytes=await readFile(scene.target)
  if(digest(rawBytes)!==scene.inputSha256 || digest(targetBytes)!==scene.targetSha256) throw Error('Changed scene')
  const {samples,sampleRate}=readWav(rawBytes), clean=readWav(targetBytes).samples
  if(sampleRate!==48000 || samples.length!==480000 || clean.length!==samples.length) throw Error('Wrong scene')
  const folder=resolve(root,'cache',scene.id);await mkdir(folder,{recursive:true})
  const framer=new SmartNetMultiresStft(), truth=new SmartNetMultiresStft(), oracleFramer=new SmartNetMultiresStft()
  const guard=new SmartNetQuietProtection('protect12-bounded-v1'), oracleGuard=new SmartNetQuietProtection('protect12-bounded-v1')
  const spectrum=new Float32Array(1026), fine=new Float32Array(1028), sl=new Float32Array(1026), sf=new Float32Array(1028)
  const block=new Float32Array(480), cb=new Float32Array(480), hop=new Float32Array(480), oh=new Float32Array(480)
  const pcm=new Float32Array(528000), opcm=new Float32Array(528000)
  let hidden=new Float32Array(512), previous=new Float32Array(513), oldHidden=new Float32Array(512),oldPrevious=new Float32Array(513), parity=0
  const frames=[], chunks={features:[],logits:[],fine:[],clean:[],enhanced:[],targets:[],weights:[]}, nn=[]
  // Conservative source-frame support comes from the known separate noise track
  // only when building labels. Whole-history model input remains raw audio.
  const noise=readWav(await readFile(scene.noise)).samples
  let noisePeak=0; for(const x of noise) noisePeak=Math.max(noisePeak,Math.abs(x))
  let last=-1; for(let i=0;i<samples.length;i++) if(samples[i]!==0) last=i
  const inferThrough=Math.min(pcm.length,Math.ceil((last+1920)/480)*480)
  const compareOriginal=rows.length<2
  for(let at=0;at<pcm.length;at+=480) {
    block.fill(0);cb.fill(0)
    if(at<samples.length){block.set(samples.subarray(at,at+480));cb.set(clean.subarray(at,at+480))}
    framer.analyze(block,spectrum,fine);truth.analyze(cb,sl,sf)
    let enhanced=new Float32Array(1028), rawLogits, decoded
    if(at<inferThrough){
      const feeds={spectrum:new ort.Tensor('float32',spectrum,[1,1,513,2]),fine_spectrum:new ort.Tensor('float32',fine,[1,1,2,257,2]),hidden:new ort.Tensor('float32',hidden,[1,1,512]),previous_log_magnitude:new ort.Tensor('float32',previous,[1,513])}
      const r=await session.run(feeds)
      hidden=r.hidden_out.data;previous=r.log_magnitude_out.data;enhanced=Float32Array.from(r.enhanced.data);decoded=r[plan.decodedName].data;rawLogits=r[plan.logitsName].data
      nn.push(1/(1+Math.exp(-r.auxiliary_logits.data[0])))
      if(compareOriginal){
        const o=await original.run({...feeds,hidden:new ort.Tensor('float32',oldHidden,[1,1,512]),previous_log_magnitude:new ort.Tensor('float32',oldPrevious,[1,513])},['enhanced','hidden_out','log_magnitude_out'])
        oldHidden=o.hidden_out.data;oldPrevious=o.log_magnitude_out.data
        for(let i=0;i<enhanced.length;i++) parity=Math.max(parity,Math.abs(enhanced[i]-o.enhanced.data[i]))
      }
    } else if(fine.some(v=>v!==0)) throw Error('Skipped a nonzero fine frame')
    let support=false
    if(noisePeak)for(let i=Math.max(0,at-304);i<Math.min(noise.length,at+480);i++)if(Math.abs(noise[i])>noisePeak*.03){support=true;break}
    const labels=rawLogits ? attenuationOracle(fine,sf,rawLogits,support) : null
    const oracle=Float32Array.from(enhanced)
    if(labels)for(let i=0;i<oracle.length;i++) oracle[i]+=labels.enhancedDelta[i]
    if(fine.some(v=>v!==0)){
      frames.push(at/480)
      for(const [key,data]of Object.entries({features:decoded,logits:rawLogits,fine,clean:sf,enhanced,targets:labels.target,weights:labels.weights}))chunks[key].push(Buffer.from(new Float32Array(data).buffer))
    }
    guard.apply(fine,enhanced);oracleGuard.apply(fine,oracle)
    framer.synthesize(enhanced,hop);oracleFramer.synthesize(oracle,oh);pcm.set(hop,at);opcm.set(oh,at)
  }
  if(parity>plan.wasmOriginalDebugMaximumPcmDifference)throw Error('Debug graph changed original output: '+parity)
  const hashes={}
  for(const [key,parts]of Object.entries(chunks)){const data=Buffer.concat(parts);await atomicWrite(resolve(folder,key+'.f32'),data);hashes[key]=digest(data)}
  const base=writeWav(pcm.subarray(304,480304),48000), oracle=writeWav(opcm.subarray(304,480304),48000)
  await atomicWrite(resolve(root,scene.id+'.wav'),base);await atomicWrite(resolve(root,scene.id+'-oracle.wav'),oracle)
  const row={id:scene.id,frames,hashes,baselineSha256:digest(base),oracleSha256:digest(oracle),originalDebugMaximumSpectrumDifference:parity,nnProbabilities:nn,inferredFrames:inferThrough/480}
  rows.push(row);await atomicWrite(resolve(root,'progress.json'),JSON.stringify({rows},null,2))
  console.log(JSON.stringify({id:scene.id,done:rows.length,total:plan.cases.length,activeFrames:frames.length,parity}))
} }finally{await session.release();await original.release()}
await atomicWrite(resolve(root,'cache-run.json'),JSON.stringify({complete:rows.length===plan.cases.length,planSha256:digest(await readFile(resolve(root,'plan-before-render.json'))),runnerSha256:digest(await readFile(new URL(import.meta.url))),dspSha256:digest(await readFile('client/src/lib/audio/smartnetDsp.ts')),guardSha256:digest(await readFile('client/src/lib/audio/smartnetQuietProtection.ts')),rows},null,2))
