import {createSmartNetNode} from './protected-smartnet.ts'
import {smartNetOptionsForAudioProcessing} from '/src/lib/audio/smartnet.ts'
import {captureCode,encodeCapture} from './chain-probe-runtime.mjs'
const button=document.querySelector('#start'),status=document.querySelector('#status'),sleep=ms=>new Promise(r=>setTimeout(r,ms))
button.onclick=async()=>{button.disabled=true;let ctx,timer;const models=[],sources=[]
 try{
  const config=await(await fetch('/__delay-probe/config')).json();ctx=new AudioContext({sampleRate:48000});await ctx.resume();const buffers=await Promise.all(['mic','reference','target'].map(async n=>ctx.decodeAudioData(await(await fetch('/'+n+'.wav')).arrayBuffer())))
  status.textContent='Loading two identical SmartNet runtimes…';const options=smartNetOptionsForAudioProcessing({echoCancellation:true,noiseSuppression:'smartnet',autoGainControl:false,ownVoiceOnly:false,clickSuppression:false})
  for(let i=0;i<2;i++){const node=await createSmartNetNode(ctx,options);if(!node)throw Error('SmartNet failed');const m={node,stats:{},history:[],failures:[]};node.onStats(v=>{Object.assign(m.stats,v);m.history.push({...v,time:ctx.currentTime})});node.onFailure(v=>m.failures.push(v));models.push(m)}
  await ctx.suspend();await ctx.audioWorklet.addModule('/baseline-worklet.mjs');await ctx.audioWorklet.addModule('/selected-worklet.mjs')
  const aecs=['sender-aec-reference','sender-aec-selected'].map(n=>new AudioWorkletNode(ctx,n,{numberOfInputs:2,numberOfOutputs:2,outputChannelCount:[1,1]}))
  const code=captureCode.replace('this.enabled=false;this.firstFrame=null','this.enabled=true;this.firstFrame=null'),blob=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));await ctx.audioWorklet.addModule(blob);URL.revokeObjectURL(blob);const tap=new AudioWorkletNode(ctx,'chain-capture',{numberOfInputs:9,numberOfOutputs:1,outputChannelCount:[1]}),mute=ctx.createGain();mute.gain.value=0;tap.connect(mute).connect(ctx.destination)
  for(let i=0;i<2;i++){aecs[i].connect(tap,0,i);aecs[i].connect(tap,1,7+i);aecs[i].connect(models[i].node.node,0,0);aecs[i].connect(models[i].node.node,1,1);models[i].node.node.connect(tap,0,2+i)}
  const chunks=[],done=new Promise(resolve=>tap.port.onmessage=e=>{if(e.data.done)resolve(e.data);else chunks.push(e.data.channels)}),ended=[]
  for(let i=0;i<3;i++){const s=ctx.createBufferSource();s.buffer=buffers[i];sources.push(s);s.connect(tap,0,4+i);if(i<2)for(const aec of aecs)s.connect(aec,0,i===0?1:0);ended.push(new Promise(r=>s.onended=r))}
  const start=ctx.currentTime,sourceStartFrame=Math.round(start*48000);for(const s of sources)s.start(start);await ctx.resume();timer=setInterval(()=>status.textContent='Capturing paired Fast+SmartNet: '+(ctx.currentTime-start).toFixed(1)+' s',1000)
  await Promise.all(ended);await sleep(1000);clearInterval(timer);tap.port.postMessage('finish');const timing=await done,encoded=encodeCapture(chunks,9)
  const filterStats=await Promise.all(aecs.map(aec=>Promise.race([new Promise(r=>{aec.port.onmessage=e=>r(e.data);aec.port.postMessage('stats')}),sleep(2000).then(()=>{throw Error('Missing AEC clock')})])))
  if(filterStats.some(s=>s.firstProcessFrame!==sourceStartFrame))throw Error('Source/AEC phase mismatch: '+JSON.stringify({sourceStartFrame,filterStats}))
  const origins=models.map(m=>m.stats.sourceOriginFrame);if(origins.some(v=>v!==sourceStartFrame))throw Error('Model source origin mismatch')
  const summary={config,sampleRate:48000,captureStartFrame:timing.firstFrame,sourceStartFrame,sourceOrigins:origins,frames:encoded.count,levels:encoded.levels,filterStats,baseline:{stats:models[0].stats,history:models[0].history,failures:models[0].failures},candidate:{stats:models[1].stats,history:models[1].history,failures:models[1].failures},browser:navigator.userAgent,boundary:'Actual two paired reference-input SmartNet Worker/Worklet runtimes, same v54/profile/v12. Old Fast versus uncertainty-selected reliable delay validation. Exact constructed public mic/render at matched480sample phase; muted playback. No getUserMedia, physical native AEC, RTP or external call.'}
  for(const [name,body,type]of [['capture',encoded.payload,'application/octet-stream'],['metadata',JSON.stringify(summary),'application/json']]){const r=await fetch('/__delay-probe/'+name,{method:'POST',headers:{'Content-Type':type},body});if(!r.ok)throw Error(await r.text())}
  window.delaySummary=summary;status.textContent='DONE\n'+JSON.stringify(summary,null,2)
 }catch(e){window.delayError=String(e);status.textContent='ERROR '+e}finally{clearInterval(timer);for(const s of sources){try{s.stop()}catch{}}for(const m of models)m.node.dispose();await ctx?.close()}
}
