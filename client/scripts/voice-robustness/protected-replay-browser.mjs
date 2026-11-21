import {createSmartNetNode as createProtected} from './protected-smartnet.ts'
import {createSmartNetNode,smartNetOptionsForAudioProcessing} from '/src/lib/audio/smartnet.ts'
import {captureCode,encodeCapture} from './chain-probe-runtime.mjs'
const button=document.querySelector('#start'),status=document.querySelector('#status')
const options=smartNetOptionsForAudioProcessing({echoCancellation:true,noiseSuppression:'smartnet',autoGainControl:false,ownVoiceOnly:false,clickSuppression:false})
button.onclick=async()=>{button.disabled=true;let ctx;const models=[],sources=[]
 try{
  ctx=new AudioContext({sampleRate:48000});await ctx.resume();status.textContent='Loading baseline and protected Workers…'
  const config=await(await fetch('/replay-config.json')).json(),buffers=await Promise.all(['near','removed','target'].map(async n=>ctx.decodeAudioData(await(await fetch('/replay-'+n+'.wav')).arrayBuffer())))
  for(const create of [createSmartNetNode,createProtected]){const node=await create(ctx,options);if(!node)throw Error('Model failed to start');const m={node,stats:{},history:[],failures:[]};node.onStats(v=>{Object.assign(m.stats,v);m.history.push({...v,time:ctx.currentTime})});node.onFailure(v=>m.failures.push(v));models.push(m)}
  const blob=URL.createObjectURL(new Blob([captureCode],{type:'text/javascript'}));await ctx.audioWorklet.addModule(blob);URL.revokeObjectURL(blob);const tap=new AudioWorkletNode(ctx,'chain-capture',{numberOfInputs:5,numberOfOutputs:1,outputChannelCount:[1]}),mute=ctx.createGain();mute.gain.value=0;tap.connect(mute).connect(ctx.destination)
  models[0].node.node.connect(tap,0,2);models[1].node.node.connect(tap,0,3)
  const chunks=[],done=new Promise(resolve=>tap.port.onmessage=e=>{if(e.data.done)resolve(e.data);else chunks.push(e.data.channels)});tap.port.postMessage('start')
  const zero=ctx.createConstantSource();zero.offset.value=0;zero.connect(models[0].node.node);zero.connect(models[1].node.node,0,0);zero.start();sources.push(zero)
  const deadline=Date.now()+5000;while(models.some(m=>m.stats.sourceOriginFrame==null)){if(Date.now()>deadline)throw Error('Missing source clock');await new Promise(r=>setTimeout(r,5))}
  const origins=models.map(m=>m.stats.sourceOriginFrame);if(origins[0]!==origins[1])throw Error('Different branch source origins')
  const startFrame=origins[0]+config.prefix;if(startFrame/48000<ctx.currentTime+.05)throw Error('Warmup deadline missed')
  for(let i=0;i<3;i++){const s=ctx.createBufferSource();s.buffer=buffers[i];sources.push(s);s.connect(tap,0,i===2?4:i);if(i===0){s.connect(models[0].node.node);s.connect(models[1].node.node,0,0)}else if(i===1)s.connect(models[1].node.node,0,1);s.start(startFrame/48000)}
  const timer=setInterval(()=>status.textContent='Replaying exact recorded input: '+Math.max(0,ctx.currentTime-startFrame/48000).toFixed(1)+' s',1000)
  await new Promise(r=>setTimeout(r,Math.ceil((startFrame/48000+buffers[0].duration+1-ctx.currentTime)*1000)));clearInterval(timer);tap.port.postMessage('finish');const timing=await done,encoded=encodeCapture(chunks,5)
  const summary={captureStartFrame:timing.firstFrame,sourceStartFrame:startFrame,sourceOrigins:origins,config,frames:encoded.count,sampleRate:48000,levels:encoded.levels,baseline:{stats:models[0].stats,history:models[0].history,failures:models[0].failures},chain:{stats:models[1].stats,history:models[1].history,failures:models[1].failures},browser:navigator.userAgent,boundary:'Actual shipping baseline factory and separately derived research protected factory/Worker/Worklet, same model and profile. Exact saved Fast-output and removed-echo sidechain with original model warmup prefix; no physical microphone or new RTP encoding.'}
  for(const [name,body,type]of [['replay-capture',encoded.payload,'application/octet-stream'],['replay-metadata',JSON.stringify(summary),'application/json']]){const response=await fetch('/__voice-probe/'+name,{method:'POST',headers:{'Content-Type':type},body});if(!response.ok)throw Error(await response.text())}
  window.replaySummary=summary;status.textContent='DONE\n'+JSON.stringify(summary,null,2)
 }catch(e){window.replayError=String(e);status.textContent='ERROR '+e}finally{for(const s of sources){try{s.stop()}catch{}}for(const m of models)m.node.dispose();await ctx?.close()}
}
