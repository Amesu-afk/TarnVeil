// Component ablation; clean targets are used only in the reporting loop.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav} from '../wav.mjs'
import {digest,atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho}=await import('./stable-return-echo.ts')
const [rootArg,outputArg,conditionFilter='']=process.argv.slice(2),root=resolve(rootArg),folder=resolve(outputArg);await mkdir(folder,{recursive:true})
const variants={all:{},noPresence:{disablePresence:true},noGrowth:{disableGrowth:true},noCoherent:{disableCoherentLearning:true},noDelay:{disableDelayValidation:true},delayOnly:{disablePresence:true,disableGrowth:true,disableCoherentLearning:true},delayGrowth:{disablePresence:true,disableCoherentLearning:true},delayPresence:{disableGrowth:true,disableCoherentLearning:true}}
const ids=new Set(['p238-from-p240-opus-weak-0.1','p240-from-p241-weak-0.1','p240-from-p241-opus-weak-0.1','p236-from-p237-double-talk-start','p240-from-p241-room-240ms','p238-from-p240-room-240ms','p237-from-p234-dense-room','p236-from-p237-gain-change','p234-from-p236-echo-disappears'])
ids.add('p238-from-p240-nonlinear-drift-900ms');ids.add('p241-from-p238-nonlinear-drift-900ms')
ids.add('p238-from-p240-opus-direct');ids.add('p238-from-p240-opus-disappears')
const rows=[]
for(const sub of ['weak','stress','final-validation','final-codec']){
  const base=resolve(root,sub,'echo'),manifest=JSON.parse(await readFile(resolve(base,'cases.json'))),scores=JSON.parse(await readFile(resolve(base,'linear-reference-v3-results.json')))
  for(const c of manifest.cases.filter(c=>ids.has(c.id)&&(!conditionFilter||c.condition.includes(conditionFilter)))){
    const load=async field=>readWav(await readFile(resolve(base,c[field]))).samples
    const [reference,input,target]=await Promise.all([load('reference'),load('input'),load('target')])
    for(const [name,options]of Object.entries(variants)){
      const p=new LinearReturnEcho(options),out=new Float32Array(input.length)
      for(let at=0;at<input.length;at+=480)p.process(reference.subarray(at,at+480),input.subarray(at,at+480),out.subarray(at,at+480))
      const windows=[]
      for(const [start,end]of [[6.5,13.5],[10.5,13.5],[17.5,19.5]]){
        let error=0,raw=0,voice=0;for(let i=start*48000;i<end*48000;i++){error+=(out[i]-target[i])**2;raw+=(input[i]-target[i])**2;voice+=target[i]**2}
        windows.push({start,end,errorRms:Math.sqrt(error/((end-start)*48000)),errorSnrDb:10*Math.log10(Math.max(voice,1e-24)/Math.max(error,1e-24)),improvementDb:raw>1e-20?10*Math.log10(raw/Math.max(error,1e-24)):null})
      }
      const baseline=scores.rows.find(r=>r.id===c.id);rows.push({id:c.id,variant:name,options,deltaDb:windows[0].errorSnrDb-baseline.doubleTalk.errorSnrDb,absenceBlocks:p.absenceBlocks,rejectedDelayMoves:p.rejectedDelayMoves,coherentUpdates:p.coherentUpdates,residualFloor:p.residualFloor,windows})
    }
    console.log(JSON.stringify({id:c.id,variants:rows.filter(r=>r.id===c.id).map(r=>({name:r.variant,deltaDb:r.deltaDb,absent:r.absenceBlocks,updates:r.coherentUpdates}))}))
  }
}
await atomicWrite(resolve(folder,'results.json'),JSON.stringify({sourceSha256:digest(await readFile(new URL('./stable-return-echo.ts',import.meta.url))),presenceSha256:digest(await readFile(new URL('./return-presence.ts',import.meta.url))),runnerSha256:digest(await readFile(new URL('./ablate-stable.mjs',import.meta.url))),rows},null,2))
