import {createSmartNetNode as createProtectedSmartNetNode} from './protected-smartnet.ts'
import {createSmartNetNode,smartNetOptionsForAudioProcessing,SMARTNET_MODEL} from '/src/lib/audio/smartnet.ts'
import {mediaConstraints} from '/src/lib/audio/audioTuning.ts'
import {captureCode,encodeCapture,opusSdp,rtpStats} from './chain-probe-runtime.mjs'
const button=document.querySelector('#start'),nativeButton=document.querySelector('#native'),status=document.querySelector('#status')
const processing={echoCancellation:true,noiseSuppression:'smartnet',autoGainControl:false,ownVoiceOnly:false,clickSuppression:false}
async function tapNode(ctx,channels){const url=URL.createObjectURL(new Blob([captureCode],{type:'text/javascript'}));await ctx.audioWorklet.addModule(url);URL.revokeObjectURL(url);const node=new AudioWorkletNode(ctx,'chain-capture',{numberOfInputs:channels,numberOfOutputs:1,outputChannelCount:[1]});const silent=ctx.createGain();silent.gain.value=0;node.connect(silent).connect(ctx.destination);return node}
function recordTap(tap){const chunks=[];const done=new Promise(resolve=>tap.port.onmessage=e=>{if(e.data.done)resolve(e.data);else chunks.push(e.data.channels)});tap.port.postMessage('start');return{chunks,done}}
async function upload(path,body,type){const r=await fetch('/__voice-probe/'+path,{method:'POST',headers:{'Content-Type':type},body});if(!r.ok)throw Error(path+' '+await r.text())}
async function smart(ctx,label){const node=await (label==='chain'?createProtectedSmartNetNode:createSmartNetNode)(ctx,smartNetOptionsForAudioProcessing(processing));if(!node)throw Error('SmartNet did not start: '+label);const history=[],failures=[],latest={};node.onStats(v=>{Object.assign(latest,v);history.push({time:ctx.currentTime,...v})});node.onFailure(reason=>failures.push({time:ctx.currentTime,reason}));return{node,history,failures,latest}}
button.onclick=async()=>{
 button.disabled=nativeButton.disabled=true;let ctx,timer,models=[];const a=new RTCPeerConnection({iceServers:[]}),b=new RTCPeerConnection({iceServers:[]}),players=[]
 try{
  const config=await(await fetch('/__voice-probe/config.json')).json();ctx=new AudioContext({sampleRate:48000});await ctx.resume();status.textContent='Loading two actual production SmartNet nodes…'
  const baseline=await smart(ctx,'baseline'),chain=await smart(ctx,'chain');models=[baseline,chain]
  await ctx.audioWorklet.addModule('/sender-worklet.mjs');const aec=new AudioWorkletNode(ctx,'sender-aec-reference',{numberOfInputs:2,numberOfOutputs:2,outputChannelCount:[1,1]}),tap=await tapNode(ctx,9)
  const makeDest=()=>{const n=ctx.createMediaStreamDestination();n.channelCount=1;n.channelCountMode='explicit';return n}
  const far=makeDest(),oldOut=makeDest(),newOut=makeDest(),target=makeDest(),mix=ctx.createGain();mix.gain.value=1
  mix.connect(tap,0,1);mix.connect(aec,0,1);aec.connect(baseline.node.node,0,0);aec.connect(tap,0,2);aec.connect(chain.node.node,0,0);aec.connect(chain.node.node,1,1)
  baseline.node.node.connect(tap,0,3);chain.node.node.connect(tap,0,4);baseline.node.node.connect(oldOut);chain.node.node.connect(newOut)
  const roles=new Map([[oldOut.stream.id,6],[newOut.stream.id,7],[target.stream.id,8]])
  const player=async e=>{const stream=new MediaStream([e.track]),el=document.createElement('audio');el.srcObject=stream;el.volume=0;el.autoplay=true;document.body.append(el);players.push(el);await el.play();return ctx.createMediaStreamSource(stream)}
  let resolveFriend,resolveCaller,received=0;const friendReady=new Promise(r=>resolveFriend=r),callerReady=new Promise(r=>resolveCaller=r),echoGains=[]
  b.ontrack=async e=>{try{const decoded=await player(e);decoded.connect(tap,0,0);decoded.connect(aec,0,0);const paths=config.echoProfile==='room'?[[.08,.24],[.105,.09],[.14,.04]]:[[.08,config.echoProfile==='no-echo'?0:.3]];for(const [seconds,amount]of paths){const gain=ctx.createGain(),delay=ctx.createDelay(.3);gain.gain.value=amount;delay.delayTime.value=seconds;decoded.connect(gain).connect(delay).connect(mix);echoGains.push(gain)}resolveFriend()}catch(e){resolveFriend(Promise.reject(e))}}
  a.ontrack=async e=>{try{const port=roles.get(e.streams[0]?.id);if(port===undefined)throw Error('Unknown return');(await player(e)).connect(tap,0,port);if(++received===3)resolveCaller()}catch(e){resolveCaller(Promise.reject(e))}}
  const pa=[],pb=[];a.onicecandidate=e=>{if(e.candidate){if(b.remoteDescription)void b.addIceCandidate(e.candidate);else pb.push(e.candidate)}};b.onicecandidate=e=>{if(e.candidate){if(a.remoteDescription)void a.addIceCandidate(e.candidate);else pa.push(e.candidate)}}
  a.addTrack(far.stream.getAudioTracks()[0],far.stream);a.addTransceiver('audio',{direction:'recvonly'});a.addTransceiver('audio',{direction:'recvonly'});for(const d of [oldOut,newOut,target])b.addTrack(d.stream.getAudioTracks()[0],d.stream)
  const offer=await a.createOffer();offer.sdp=opusSdp(offer.sdp);await a.setLocalDescription(offer);await b.setRemoteDescription(offer);for(const c of pb)await b.addIceCandidate(c)
  const answer=await b.createAnswer();answer.sdp=opusSdp(answer.sdp);await b.setLocalDescription(answer);await a.setRemoteDescription(answer);for(const c of pa)await a.addIceCandidate(c)
  await Promise.race([Promise.all([friendReady,callerReady]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Track timeout')),15000))])
  await Promise.all([a,b].map(pc=>pc.connectionState==='connected'?Promise.resolve():new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('ICE timeout')),10000);pc.addEventListener('connectionstatechange',()=>{if(pc.connectionState==='connected'){clearTimeout(timeout);resolve()}})})))
  for(const pc of [a,b])for(const sender of pc.getSenders())if(sender.track?.kind==='audio'){const p=sender.getParameters();if(p.encodings?.length){p.encodings[0].maxBitrate=64000;await sender.setParameters(p)}}
  const ref=await ctx.decodeAudioData(await(await fetch('/reference.wav')).arrayBuffer()),desired=await ctx.decodeAudioData(await(await fetch('/desired.wav')).arrayBuffer()),r=ctx.createBufferSource(),s=ctx.createBufferSource();r.buffer=ref;s.buffer=desired;r.connect(far);s.connect(mix);s.connect(tap,0,5);s.connect(target)
  await new Promise(resolve=>setTimeout(resolve,500));const capture=recordTap(tap),started=ctx.currentTime;timer=setInterval(()=>status.textContent='Capturing actual SmartNet chain: '+(ctx.currentTime-started).toFixed(1)+' s',1000)
  await new Promise(resolve=>{r.onended=resolve;const start=ctx.currentTime+.1;if(config.echoProfile==='disappears')for(const gain of echoGains)gain.gain.setValueAtTime(0,start+10);r.start(start);s.start(start)})
  await new Promise(resolve=>setTimeout(resolve,1000));tap.port.postMessage('finish');const timing=await capture.done,encoded=encodeCapture(capture.chunks,9)
  if(encoded.levels.some(v=>v<1e-6))throw Error('Silent capture port')
  const filterStats=await Promise.race([new Promise(resolve=>{aec.port.onmessage=e=>resolve(e.data);aec.port.postMessage('stats')}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Filter stats timeout')),2000))])
  const summary={captureStartFrame:timing.firstFrame,sampleRate:48000,frames:encoded.count,levels:encoded.levels,config,browser:navigator.userAgent,model:SMARTNET_MODEL,quietProtection:smartNetOptionsForAudioProcessing(processing),filterStats,baseline:{stats:baseline.latest,history:baseline.history,failures:baseline.failures},chain:{stats:chain.latest,history:chain.history,failures:chain.failures},caller:await rtpStats(a),friend:await rtpStats(b),boundary:'Actual application SmartNet factory/Worker/AudioWorklet, WASM model and quiet profile. Same synthetic decoded-render microphone drives baseline FastAEC->SmartNet and FastAEC->protected SmartNet. This RTP comparison does NOT pass its mixture through native capture AEC. Separate fake-capture compatibility check cannot prove acoustic cancellation. No physical microphone, audible playback, external SFU or production integration.'}
  await upload('capture',encoded.payload,'application/octet-stream');await upload('metadata',JSON.stringify(summary),'application/json');window.chainSummary=summary;status.textContent='DONE\n'+JSON.stringify(summary,null,2)
 }catch(e){window.chainError=String(e);status.textContent='ERROR '+String(e)}finally{clearInterval(timer);a.close();b.close();for(const m of models)m.node.dispose();for(const p of players){p.pause();p.srcObject=null;p.remove()}await ctx?.close();nativeButton.disabled=false}
}
nativeButton.onclick=async()=>{
 nativeButton.disabled=true;let ctx,stream,model
 try{
  const config=await(await fetch('/__voice-probe/config.json')).json();if(!config.nativeSmokeEnabled)throw Error('Fake capture check not enabled')
  const devices=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput');if(!devices.length||devices.some(d=>!/fake/i.test(d.label)))throw Error('Refusing capture: only explicitly fake devices are allowed')
  ctx=new AudioContext({sampleRate:48000});await ctx.resume();model=await smart(ctx,'fake-native-capture');const constraints=mediaConstraints(undefined,processing,false,true)
  stream=await navigator.mediaDevices.getUserMedia({video:false,audio:constraints});const track=stream.getAudioTracks()[0];if(!/fake/i.test(track.label))throw Error('Non-fake device refused')
  const tap=await tapNode(ctx,2),source=ctx.createMediaStreamSource(stream);source.connect(tap,0,0);source.connect(model.node.node);model.node.node.connect(tap,0,1);const capture=recordTap(tap);status.textContent='Checking fake getUserMedia plus SmartNet…'
  await new Promise(resolve=>setTimeout(resolve,8000));tap.port.postMessage('finish');const timing=await capture.done,encoded=encodeCapture(capture.chunks,2)
  const summary={captureStartFrame:timing.firstFrame,sampleRate:48000,frames:encoded.count,levels:encoded.levels,constraints,settings:track.getSettings(),label:track.label,smartnet:{stats:model.latest,history:model.history,failures:model.failures},boundary:'Fake audio file input only. Checks accepted capture settings and actual SmartNet graph. No matching non-muted native AEC render, so this is NOT native echo cancellation quality evidence.'}
  await upload('smoke-capture',encoded.payload,'application/octet-stream');await upload('smoke-metadata',JSON.stringify(summary),'application/json');window.nativeSmokeSummary=summary;status.textContent='SMOKE DONE\n'+JSON.stringify(summary,null,2)
 }catch(e){window.nativeSmokeError=String(e);status.textContent='SMOKE ERROR '+String(e)}finally{for(const t of stream?.getTracks()??[])t.stop();model?.node.dispose();await ctx?.close()}
}
