import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {resolve} from 'node:path'
import {readWav,writeWav} from '../wav.mjs'
import {atomicWrite} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Paired}=await import('./paired-return-echo.ts')
const {ReturnPresence}=await import('./return-presence.ts')
const [captureArg,outputArg]=process.argv.slice(2),folder=resolve(captureArg),output=resolve(outputArg);await mkdir(output,{recursive:true})
const read=async name=>readWav(await readFile(resolve(folder,name+'.wav'))).samples
const [ref,x]=await Promise.all([read('friend-reference'),read('friend-raw')]),r=new Float32Array(960000);r.set(ref.subarray(0,960000-480),480)
const p=new Paired(),out=new Float32Array(480),prediction=new Float32Array(960000),aHigh=new ReturnPresence(),bHigh=new ReturnPresence(),rows=[];let previousX=0,previousA=0,previousB=0
for(let at=0;at<960000;at+=480){
  p.process(r.subarray(at,at+480),x.subarray(at,at+480),out)
  prediction.set(p.accepted.prediction,at)
  let ac=0,ap=0,bc=0,bp=0,xp=0
  for(let i=0;i<480;i++){const dx=x[at+i]-previousX,da=p.accepted.prediction[i]-previousA,db=p.stable.prediction[i]-previousB;previousX=x[at+i];previousA=p.accepted.prediction[i];previousB=p.stable.prediction[i];ac+=da*dx;ap+=da*da;bc+=db*dx;bp+=db*db;xp+=dx*dx}
  aHigh.update(ac,ap,xp);bHigh.update(bc,bp,xp)
  if(at%1920===0)rows.push({seconds:at/48000,precise:p.stable.preciseReturn,floor:p.stable.residualFloor,spectral:{absent:p.spectral.absent,peaks:p.spectral.peaks,q25:p.spectral.quartile25,median:p.spectral.median,q75:p.spectral.quartile75,weight:p.releaseWeight},aAbsent:p.acceptedPresence.absent,bAbsent:p.stable.returnAbsent,aGain:p.acceptedPresence.gain,aUpper:p.acceptedPresence.upper,aLong:p.acceptedPresence.evidence(128,32,16),bGain:p.stable.presence.gain,bLong:p.stable.presence.evidence(128,32,16),aHighAbsent:aHigh.absent,bHighAbsent:bHigh.absent,aHigh:aHigh.evidence(128,32,16),bHigh:bHigh.evidence(128,32,16),weight:p.weight,wanted:p.wanted})
}
await atomicWrite(resolve(output,'presence.json'),JSON.stringify(rows,null,2))
await atomicWrite(resolve(output,'prediction.wav'),writeWav(prediction,48000))
console.log(JSON.stringify(rows.filter(r=>r.seconds>=10&&r.seconds<=14&&Math.round(r.seconds*10)%5===0),null,2))
