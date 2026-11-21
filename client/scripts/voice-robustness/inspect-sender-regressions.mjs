// Offline trace only. Clean components are never available to either filter.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Base}=await import('./linear-return-echo.ts')
const {LinearReturnEcho:Sender}=await import('./sender-return-echo.ts')
const {LinearReturnEcho:Stable}=await import('./stable-return-echo.ts')
const [rootArg,outArg]=process.argv.slice(2),root=resolve(rootArg),folder=resolve(outArg);await mkdir(folder,{recursive:true})
const cases=[['weak','p238-from-p240-opus-weak-0.1'],['weak','p240-from-p241-weak-0.1'],['weak','p240-from-p241-opus-weak-0.1'],['stress','p236-from-p237-double-talk-start'],['final-validation','p240-from-p241-room-240ms'],['stress','p234-from-p236-echo-disappears'],['final-validation','p240-from-p241-direct-80ms'],['stress','p237-from-p234-dense-room'],['stress','p236-from-p237-gain-change']]
for(const [sub,id]of cases){
  const base=resolve(root,sub,'echo'),manifest=JSON.parse(await readFile(resolve(base,'cases.json'))),c=manifest.cases.find(c=>c.id===id)
  if(!c)throw Error('Missing scene '+id)
  const load=async field=>readWav(await readFile(resolve(base,c[field]))).samples
  const [reference,input,target]=await Promise.all([load('reference'),load('input'),load('target')]);const traces=[]
  for(const [name,Type]of [['v3',Base],['sender-v2',Sender],['stable',Stable]]){
    const p=new Type(),out=new Float32Array(480);let window=[]
    for(let at=0;at<input.length;at+=480){
      const oldDelay=p.delaySamples,oldUpdates=p.updates
      p.process(reference.subarray(at,at+480),input.subarray(at,at+480),out)
      let error=0,raw=0,pred=0,cross=0,residual=0,power=0
      for(let i=0;i<480;i++){const x=input[at+i],y=out[i],s=target[at+i],estimate=p.trust?((x-y)/p.trust):0;error+=(y-s)**2;raw+=(x-s)**2;pred+=estimate**2;cross+=estimate*x;residual+=(x-estimate)**2;power+=x*x}
      window.push({name,seconds:at/48000,delay:p.delaySamples,delayChanged:oldDelay!==p.delaySamples,updates:p.updates,updated:p.updates>oldUpdates,coarse:p.evidence.correlation,supported:p.evidence.active,trust:p.trust,floor:p.residualFloor??null,growthFreezes:p.growthFreezes??0,absent:p.presence?.absent??false,presenceGain:p.presence?.gain??null,presenceUpper:p.presence?.upper??null,residualCorrelation:p.residualEvidence?.correlation??null,ratio:residual/Math.max(power,1e-24),projection:cross/Math.max(pred,1e-24),inputPower:power,predictedPower:pred,error,raw})
    }
    traces.push(...window)
  }
  await atomicWrite(resolve(folder,id+'.json'),JSON.stringify({id,sourceSha256:digest(await readFile(new URL('./sender-return-echo.ts',import.meta.url))),rows:traces},null,2))
  console.log(id)
}
