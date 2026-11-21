// Controlled delivery stall, using unchanged production playout, not a CPU benchmark.
import {readFile,mkdir} from 'node:fs/promises'
import {registerHooks} from 'node:module'
import {writeWav} from '../wav.mjs'
import {atomicWrite,digest} from './checkpoint.mjs'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {SmartNetPlayout}=await import('../../src/lib/audio/smartnetPlayout.ts'),root='output/voice-pipeline-audit-20261021',n=16000,input=new Float32Array(n)
for(let i=4800;i<4848;i++)input[i]=.05*Math.sin((i-4800)*.7)
await mkdir(root,{recursive:true})
function run(stall){const p=new SmartNetPlayout(),out=new Float32Array(n),quantum=new Float32Array(128),tasks=[]
 for(let seq=0;seq<Math.ceil((n+304)/480)+1;seq++){const due=(seq+1)*480+256,arrival=stall&&seq>=10&&seq<=14?Math.max(due,7600):due;tasks.push({seq,arrival,start:seq*480-304})}tasks.sort((a,b)=>a.arrival-b.arrival||a.seq-b.seq)
 for(let at=0;at<n+3072;at+=128){const x=new Float32Array(128);if(at<n)x.set(input.subarray(at,at+128));p.appendInput(x);while(tasks.length&&tasks[0].arrival<=at+128){const task=tasks.shift();p.push(task.start,new Float32Array(480))}p.render(quantum,false);const end=p.sourcePosition;if(end!==null){const start=end-128;for(let i=0;i<128;i++)if(start+i>=0&&start+i<n)out[start+i]=quantum[i];if(end>=n)break}}
 return{out,stats:{underrunSamples:p.underrunSamples,bypassSamples:p.bypassSamples,lateBlocks:p.lateBlocks,delaySamples:p.delaySamples},peak:Math.max(...out.subarray(4600,5100).map(Math.abs))}}
const timely=run(false),stalled=run(true),inputPeak=Math.max(...input.subarray(4600,5100).map(Math.abs));if(timely.peak>1e-8||stalled.peak<inputPeak*.99)throw Error('Mechanism not reproduced')
await atomicWrite(root+'/fallback-raw.wav',writeWav(input,48000));for(const[label,r]of [['timely',timely],['stalled',stalled]])await atomicWrite(root+'/fallback-'+label+'.wav',writeWav(r.out,48000))
const result={sourceSha256:digest(await readFile(new URL('../../src/lib/audio/smartnetPlayout.ts',import.meta.url))),runnerSha256:digest(await readFile(new URL('./audit-raw-fallback.mjs',import.meta.url))),inputClickPeak:inputPeak,timely:{peak:timely.peak,...timely.stats},stalled:{peak:stalled.peak,...stalled.stats},boundary:'Artificial delivery stall with ideal zero model output, exercising actual playout. Proves raw-click leakage is possible when results miss deadlines; does not establish that it occurred in the friend call. No new production behavior or inference policy.'};await atomicWrite(root+'/fallback-mechanism.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2))
