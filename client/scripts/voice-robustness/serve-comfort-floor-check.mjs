// Real OfflineAudioContext check: generated tone and additive noise, no capture.
import {createServer} from 'node:http'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {digest} from './checkpoint.mjs'
const root='E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10/voice-production-prep-20261023/browser-check'
await mkdir(root)
const source=await readFile('client/src/lib/audio/comfortNoise.ts'),javascript=ts.transpileModule(source.toString(),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText
await writeFile(resolve(root,'comfortNoise.js'),javascript)
const script=`import {createComfortNoise} from './comfortNoise.js';
document.querySelector('button').onclick=async()=>{
 const button=document.querySelector('button'),pre=document.querySelector('pre');button.disabled=true;
 try{
  const rate=48000,n=72000,ctx=new OfflineAudioContext(3,n,rate),merge=ctx.createChannelMerger(3);merge.connect(ctx.destination);
  const voice=new Float32Array(n);for(let i=24000;i<36000;i++)voice[i]=Math.fround(.0001*Math.sin(2*Math.PI*440*i/rate));
  const vb=ctx.createBuffer(1,n,rate);vb.copyToChannel(voice,0);const vs=ctx.createBufferSource();vs.buffer=vb;
  const da=ctx.createGain(),db=ctx.createGain();da.connect(merge,0,0);db.connect(merge,0,1);vs.connect(da);vs.connect(db);vs.connect(merge,0,2);
  const originalRandom=Math.random;let seed=2026102309;const seeded=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/4294967296};
  let a,b;try{Math.random=seeded;a=createComfortNoise(ctx,da);seed=2026102309;b=createComfortNoise(ctx,db,'smartnet')}finally{Math.random=originalRandom}
  if(!a||!b)throw Error('Comfort graph failed');const clock=performance.now()+1000;a.update(0,clock);b.update(0,clock);
  const pending=[];for(let k=1;k<60;k++){const t=k*.025;pending.push(ctx.suspend(t).then(async()=>{
    const end=Math.min(n,Math.round(ctx.currentTime*rate));let sum=0;for(let i=Math.max(0,end-512);i<end;i++)sum+=voice[i]*voice[i];const level=Math.sqrt(sum/512);
    a.update(level,clock+ctx.currentTime*1000);b.update(level,clock+ctx.currentTime*1000);await ctx.resume();
  }))}
  vs.start(0);const rendered=await ctx.startRendering();await Promise.all(pending);const x=rendered.getChannelData(0),y=rendered.getChannelData(1),reference=rendered.getChannelData(2);
  let aa=0,bb=0,referenceMax=0,closedVoiceDifference=0;
  for(let i=9600;i<19200;i++){aa+=x[i]*x[i];bb+=y[i]*y[i]}
  for(let i=0;i<n;i++)referenceMax=Math.max(referenceMax,Math.abs(reference[i]-voice[i]));
  for(let i=31200;i<34560;i++)closedVoiceDifference=Math.max(closedVoiceDifference,Math.abs(x[i]-y[i]));
  const floorDifferenceDb=10*Math.log10(bb/aa),result={floorDifferenceDb,voiceReferenceMaxDifference:referenceMax,closedQuietVoiceBranchDifference:closedVoiceDifference,
    microphoneUsed:false,actualOfflineAudioContext:true,passed:Math.abs(floorDifferenceDb+12)<.00001&&referenceMax===0&&closedVoiceDifference<1e-6};
  a.stop();b.stop();window.result=result;pre.textContent=JSON.stringify(result,null,2);await fetch('/result',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(result)});
 }catch(error){const result={passed:false,error:String(error)};window.result=result;pre.textContent=JSON.stringify(result);await fetch('/result',{method:'POST',body:JSON.stringify(result)})}
};`
await writeFile(resolve(root,'check.mjs'),script)
const html='<!doctype html><html lang="ru"><meta charset="utf-8"><title>Проверка комфортного фона</title><body><h1>Проверка Web Audio без микрофона</h1><button>Проверить фон и тихий сигнал</button><pre>Готово к запуску</pre><script type="module" src="/check.mjs"></script></body></html>'
await writeFile(resolve(root,'index.html'),html)
const server=createServer(async(req,res)=>{
 try{
  if(req.url==='/result'&&req.method==='POST'){
   const parts=[];let size=0;for await(const part of req){size+=part.length;if(size>65536)throw Error('Oversized result');parts.push(part)}
   const result=JSON.parse(Buffer.concat(parts).toString());await writeFile(resolve(root,'result.json'),JSON.stringify({...result,sourceSha256:digest(source),javascriptSha256:digest(Buffer.from(javascript)),scope:'Real browser OfflineAudioContext, seeded equal noise buffers,512sample/25ms observation, no microphone, speaker rendering or live call.'},null,2));
   res.writeHead(200,{'Content-Type':'application/json'});res.end('{"saved":true}');console.log(JSON.stringify(result));return
  }
  const names={'/':'index.html','/check.mjs':'check.mjs','/comfortNoise.js':'comfortNoise.js'};const name=names[req.url];if(!name){res.writeHead(404);res.end();return}
  res.writeHead(200,{'Content-Type':name.endsWith('.html')?'text/html;charset=utf-8':'text/javascript;charset=utf-8','Cache-Control':'no-store'});res.end(await readFile(resolve(root,name)))
 }catch(error){res.writeHead(500);res.end(String(error))}
})
server.listen(0,'127.0.0.1',async()=>{const {port}=server.address();const info={url:'http://127.0.0.1:'+port+'/',pid:process.pid};await writeFile(resolve(root,'server.json'),JSON.stringify(info));console.log(JSON.stringify(info))})
