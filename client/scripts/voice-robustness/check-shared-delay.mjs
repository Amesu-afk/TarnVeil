import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho}=await import('./shared-selected-delay-return.ts'),[group]=process.argv.slice(2),root=resolve('output/voice-residual-reference-20261021'),sets=group==='fresh'?['p261','p262','p263']:['negative','p259','p260'],rows=[]
for(const name of sets){const corpus=group==='fresh'?resolve(root,'subsets',name):name==='negative'?resolve('output/voice-quiet-20261019/negative'):resolve('output/voice-quiet-20261019/subsets',name),folder=resolve(root,group==='fresh'?'fresh-results':'selected-development',name),manifest=JSON.parse(await readFile(resolve(corpus,'cases.json')))
 for(const scene of manifest.cases){const x=readWav(await readFile(resolve(corpus,scene.input))).samples,r=readWav(await readFile(resolve(corpus,scene.reference))).samples,expected=readWav(await readFile(resolve(folder,scene.id+'--fast-selectedDelay.wav'))).samples,filter=new LinearReturnEcho(),y=new Float32Array(x.length)
  for(let at=0;at<y.length;at+=480)filter.process(r.subarray(at,at+480),x.subarray(at,at+480),y.subarray(at,at+480))
  const exact=y.every((v,i)=>Object.is(v,expected[i]));if(!exact){const first=y.findIndex((v,i)=>!Object.is(v,expected[i]));throw Error('Parity mismatch '+scene.id+' at '+first)}rows.push({id:scene.id,exact:true});console.log(scene.id)
 }
}
const out=resolve(root,'shared-parity');await mkdir(out,{recursive:true});const sources={};for(const name of ['shared-selected-delay-return.ts','shared-echo-core.ts','selected-delay-return.ts','check-shared-delay.mjs'])sources[name]=digest(await readFile(new URL(name,import.meta.url)));await atomicWrite(resolve(out,group+'.json'),JSON.stringify({sources,rows,boundary:'Every raw output sample including signed zero matches the frozen selected-delay implementation. Same NN inputs permit reuse of its inference-quality measurements. This is not standalone realtime/device certification.'},null,2))
