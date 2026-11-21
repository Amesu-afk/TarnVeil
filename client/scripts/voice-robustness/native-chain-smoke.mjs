import {createSmartNetNode,smartNetOptionsForAudioProcessing} from '/src/lib/audio/smartnet.ts'
import {mediaConstraints} from '/src/lib/audio/audioTuning.ts'
import {captureCode,encodeCapture} from './chain-probe-runtime.mjs'
const button=document.querySelector('#start'),status=document.querySelector('#status'),processing={echoCancellation:true,noiseSuppression:'smartnet',autoGainControl:false,ownVoiceOnly:false,clickSuppression:false}
button.onclick=async()=>{
 button.disabled=true;let ctx,stream,smart,reference
 try{
  const config=await(await fetch('/__voice-probe/config.json')).json();if(!config.nativeSmokeEnabled)throw Error('Fake check disabled')
  const devices=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput');if(!devices.length||devices.some(d=>!/fake/i.test(d.label)))throw Error('Non-fake devices refused')
  ctx=new AudioContext({sampleRate:48000});await ctx.resume();smart=await createSmartNetNode(ctx,smartNetOptionsForAudioProcessing(processing));if(!smart)throw Error('SmartNet unavailable')
  const stats={},failures=[];smart.onStats(v=>Object.assign(stats,v));smart.onFailure(v=>failures.push(v))
  await ctx.audioWorklet.addModule('/sender-worklet.mjs');const aec=new AudioWorkletNode(ctx,'sender-aec-research',{numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1]})
  const blob=URL.createObjectURL(new Blob([captureCode],{type:'text/javascript'}));await ctx.audioWorklet.addModule(blob);URL.revokeObjectURL(blob);const tap=new AudioWorkletNode(ctx,'chain-capture',{numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1]}),mute=ctx.createGain();mute.gain.value=0;tap.connect(mute).connect(ctx.destination)
  const constraints=mediaConstraints(undefined,processing,false,true);stream=await navigator.mediaDevices.getUserMedia({video:false,audio:constraints});const track=stream.getAudioTracks()[0];if(!/fake/i.test(track.label))throw Error('Non-fake capture refused')
  const source=ctx.createMediaStreamSource(stream);source.connect(tap,0,0);source.connect(aec,0,1);aec.connect(smart.node);smart.node.connect(tap,0,1)
  reference=ctx.createBufferSource();reference.buffer=await ctx.decodeAudioData(await(await fetch('/reference.wav')).arrayBuffer());reference.loop=true;reference.connect(aec,0,0);reference.start()
  const chunks=[],done=new Promise(resolve=>tap.port.onmessage=e=>{if(e.data.done)resolve(e.data);else chunks.push(e.data.channels)});tap.port.postMessage('start');status.textContent='Capturing fake full stack…';await new Promise(resolve=>setTimeout(resolve,8000));tap.port.postMessage('finish');const timing=await done,encoded=encodeCapture(chunks,2)
  const filterStats=await new Promise(resolve=>{aec.port.onmessage=e=>resolve(e.data);aec.port.postMessage('stats')})
  const summary={captureStartFrame:timing.firstFrame,sampleRate:48000,frames:encoded.count,levels:encoded.levels,constraints,settings:track.getSettings(),label:track.label,smartnet:{stats,failures},filterStats,cascade:'Fake getUserMedia(AEC requested)->FastAEC->production SmartNet',declaredTotalDelaySamples:480+stats.playbackDelaySamples,boundary:'The fake mic contains only public desired speech; an unrelated digital render is supplied to FastAEC. This checks the complete API graph and no-echo safety after capture AEC. No physical mic or matching non-muted native render; acoustic native AEC performance is NOT tested.'}
  for(const [path,body,type]of [['smoke-capture',encoded.payload,'application/octet-stream'],['smoke-metadata',JSON.stringify(summary),'application/json']]){const r=await fetch('/__voice-probe/'+path,{method:'POST',headers:{'Content-Type':type},body});if(!r.ok)throw Error(path+' '+await r.text())}
  window.nativeFullSummary=summary;status.textContent='DONE\n'+JSON.stringify(summary,null,2)
 }catch(e){window.nativeFullError=String(e);status.textContent='ERROR '+String(e)}finally{reference?.stop();for(const t of stream?.getTracks()??[])t.stop();smart?.dispose();await ctx?.close()}
}
