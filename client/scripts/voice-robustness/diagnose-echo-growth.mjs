import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav} from '../wav.mjs'
import {atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Fast}=await import('./fast-return-echo.ts'),corpus=resolve('output/voice-quiet-20261019/negative'),manifest=JSON.parse(await readFile(resolve(corpus,'cases.json'))),runs=[]
for(const id of ['echo-only','colored-noise']){const scene=manifest.cases.find(c=>c.id===id),x=readWav(await readFile(resolve(corpus,scene.input))).samples,r=readWav(await readFile(resolve(corpus,scene.reference))).samples,f=new Fast(),out=new Float32Array(480),rows=[];for(let at=0;at<x.length;at+=480){f.process(r.subarray(at,at+480),x.subarray(at,at+480),out);const time=(at+480)/48000;if([3,5.5,6,6.5,9.5,10.5,11.5,13.5,17.5,19.5].includes(time))rows.push({time,stable:{floor:f.stable.residualFloor,trust:f.stable.trust,updates:f.stable.updates,freezes:f.stable.growthFreezes,correlation:f.stable.evidence.correlation},accepted:{floor:f.accepted.residualFloor,trust:f.accepted.trust,updates:f.accepted.updates,freezes:f.accepted.growthFreezes},mix:f.weight})}runs.push({id,rows})}
const folder=resolve('output/voice-residual-reference-20261021');await mkdir(folder,{recursive:true});await atomicWrite(resolve(folder,'growth-diagnostic.json'),JSON.stringify({runs,boundary:'Internal read-only state diagnostics on frozen Fast, public constructed matched controls. No inference target or source edits.'},null,2));console.log(JSON.stringify(runs))
