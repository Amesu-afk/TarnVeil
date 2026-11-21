const button=document.querySelector('#start'),status=document.querySelector('#status')
const captureCode=`class Tap extends AudioWorkletProcessor{constructor(){super();this.enabled=false;this.firstFrame=null;this.port.onmessage=e=>{if(e.data==='start'){this.enabled=true;this.firstFrame=null};if(e.data==='finish'){this.enabled=false;this.port.postMessage({done:true,firstFrame:this.firstFrame})}}}process(inputs,outputs){outputs[0][0].fill(0);if(this.enabled){if(this.firstFrame===null)this.firstFrame=currentFrame;this.port.postMessage({channels:inputs.map(x=>x[0]?.slice()??new Float32Array(128))})};return true}}registerProcessor('sender-capture',Tap)`
function opus(sdp){const pt=sdp.match(/a=rtpmap:(\d+)\s+opus\/48000/i)?.[1];return pt?sdp.replace(new RegExp('a=fmtp:'+pt+' ([^\r\n]*)'),(_,v)=>'a=fmtp:'+pt+' '+v.split(';').filter(x=>!/^(maxaveragebitrate|stereo|useinbandfec)=/.test(x)).concat(['maxaveragebitrate=64000','stereo=0','useinbandfec=1']).join(';')):sdp}
async function stats(pc){return [...(await pc.getStats()).values()].filter(x=>['inbound-rtp','outbound-rtp','codec'].includes(x.type)).map(x=>Object.fromEntries(['type','kind','mimeType','packetsReceived','packetsSent','packetsLost','bytesReceived','bytesSent','concealedSamples'].filter(k=>x[k]!==undefined).map(k=>[k,x[k]])))}
button.onclick=async()=>{
  button.disabled=true;let ctx,timer;const a=new RTCPeerConnection({iceServers:[]}),b=new RTCPeerConnection({iceServers:[]}),players=[],chunks=[]
  try{
    ctx=new AudioContext({sampleRate:48000});await ctx.resume();const config=await(await fetch('/config.json')).json();await ctx.audioWorklet.addModule('/sender-worklet.mjs')
    const blob=URL.createObjectURL(new Blob([captureCode],{type:'text/javascript'}));await ctx.audioWorklet.addModule(blob);URL.revokeObjectURL(blob)
    const tap=new AudioWorkletNode(ctx,'sender-capture',{numberOfInputs:7,numberOfOutputs:1,outputChannelCount:[1]});const silent=ctx.createGain();silent.gain.value=0;tap.connect(silent).connect(ctx.destination)
    const aec=new AudioWorkletNode(ctx,'sender-aec-research',{numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1]})
    const makeDest=()=>{const d=ctx.createMediaStreamDestination();d.channelCount=1;d.channelCountMode='explicit';return d}
    const far=makeDest(),dry=makeDest(),wet=makeDest(),target=makeDest(),mix=ctx.createGain();mix.gain.value=1
    const dryDelay=ctx.createDelay(.1),targetDelay=ctx.createDelay(.1);dryDelay.delayTime.value=targetDelay.delayTime.value=.01
    mix.connect(aec,0,1);mix.connect(dryDelay);dryDelay.connect(dry);dryDelay.connect(tap,0,1);aec.connect(wet);aec.connect(tap,0,2)
    const roles=new Map([[dry.stream.id,4],[wet.stream.id,5],[target.stream.id,6]])
    const player=async e=>{const stream=new MediaStream([e.track]),el=document.createElement('audio');el.srcObject=stream;el.volume=0;el.autoplay=true;document.body.append(el);players.push(el);await el.play();return ctx.createMediaStreamSource(stream)}
    let readyFriend,readyCaller,received=0;const friendReady=new Promise(r=>readyFriend=r),callerReady=new Promise(r=>readyCaller=r)
    const echoGains=[]
    b.ontrack=async e=>{try{const decoded=await player(e);decoded.connect(tap,0,0);decoded.connect(aec,0,0);const paths=config.echoProfile==='room'?[[.08,.24],[.105,.09],[.14,.04]]:[[.08,config.echoProfile==='no-echo'?0:.3]];for(const [seconds,amount]of paths){const gain=ctx.createGain(),delay=ctx.createDelay(.3);gain.gain.value=amount;delay.delayTime.value=seconds;decoded.connect(gain).connect(delay).connect(mix);echoGains.push(gain)}readyFriend()}catch(error){readyFriend(Promise.reject(error))}}
    a.ontrack=async e=>{try{const port=roles.get(e.streams[0]?.id);if(port===undefined)throw Error('Unknown return role');(await player(e)).connect(tap,0,port);if(++received===3)readyCaller()}catch(error){readyCaller(Promise.reject(error))}}
    const pa=[],pb=[];a.onicecandidate=e=>{if(e.candidate){if(b.remoteDescription)void b.addIceCandidate(e.candidate);else pb.push(e.candidate)}};b.onicecandidate=e=>{if(e.candidate){if(a.remoteDescription)void a.addIceCandidate(e.candidate);else pa.push(e.candidate)}}
    a.addTrack(far.stream.getAudioTracks()[0],far.stream);a.addTransceiver('audio',{direction:'recvonly'});a.addTransceiver('audio',{direction:'recvonly'})
    for(const d of [dry,wet,target])b.addTrack(d.stream.getAudioTracks()[0],d.stream)
    const offer=await a.createOffer();offer.sdp=opus(offer.sdp);await a.setLocalDescription(offer);await b.setRemoteDescription(offer);for(const c of pb)await b.addIceCandidate(c)
    const answer=await b.createAnswer();answer.sdp=opus(answer.sdp);await b.setLocalDescription(answer);await a.setRemoteDescription(answer);for(const c of pa)await a.addIceCandidate(c)
    await Promise.race([Promise.all([friendReady,callerReady]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Track setup timeout')),12000))])
    await Promise.all([a,b].map(pc=>pc.connectionState==='connected'?Promise.resolve():new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('ICE timeout')),10000);pc.addEventListener('connectionstatechange',()=>{if(pc.connectionState==='connected'){clearTimeout(timeout);resolve()}})})))
    for(const pc of [a,b])for(const sender of pc.getSenders())if(sender.track?.kind==='audio'){const p=sender.getParameters();if(p.encodings?.length){p.encodings[0].maxBitrate=64000;await sender.setParameters(p)}}
    const reference=await ctx.decodeAudioData(await(await fetch('/reference.wav')).arrayBuffer()),desired=await ctx.decodeAudioData(await(await fetch('/desired.wav')).arrayBuffer())
    const r=ctx.createBufferSource(),s=ctx.createBufferSource();r.buffer=reference;s.buffer=desired;r.connect(far);s.connect(mix);s.connect(targetDelay);targetDelay.connect(target);targetDelay.connect(tap,0,3)
    const done=new Promise(resolve=>tap.port.onmessage=e=>{if(e.data.done)resolve(e.data);else chunks.push(e.data.channels)})
    const started=ctx.currentTime;tap.port.postMessage('start');timer=setInterval(()=>status.textContent='Capturing sender AEC: '+(ctx.currentTime-started).toFixed(1)+' s',1000)
    await new Promise(resolve=>{r.onended=resolve;const start=ctx.currentTime+.1;if(config.echoProfile==='disappears')for(const gain of echoGains)gain.gain.setValueAtTime(0,start+10);r.start(start);s.start(start)})
    await new Promise(resolve=>setTimeout(resolve,1000));tap.port.postMessage('finish');const captureTiming=await done
    const frames=chunks.reduce((n,c)=>n+c[0].length,0),payload=new ArrayBuffer(12+frames*7*4),header=new DataView(payload);header.setUint32(0,frames,true);header.setUint32(4,48000,true);header.setUint32(8,7,true)
    const levels=[];for(let port=0;port<7;port++){const x=new Float32Array(payload,12+port*frames*4,frames);let at=0;for(const c of chunks){x.set(c[port],at);at+=c[port].length}levels.push(Math.sqrt(x.reduce((s,v)=>s+v*v,0)/x.length))}
    if([0,1,2,3,4,5,6].some(i=>levels[i]<1e-6))throw Error('Silent capture port: '+levels.join(','))
    const filterStats=await Promise.race([new Promise(resolve=>{aec.port.onmessage=e=>resolve(e.data);aec.port.postMessage('stats')}),new Promise((_,reject)=>setTimeout(()=>reject(Error('No AEC stats')),2000))])
    const summary={captureStartFrame:captureTiming.firstFrame,sampleRate:48000,frames,seconds:frames/48000,levels,...config,browser:navigator.userAgent,filterStats,caller:await stats(a),friend:await stats(b),boundary:'Actual local browser RTP render feeds sender-side AEC before the return Opus encoder. Synthetic microphone is decoded render through the declared digital echo path plus separate public desired voice. Worklet output and dry/target taps aligned by fixed480samples. No physical microphone, acoustic path, SmartNet, app integration, external network or listening acceptance. Caller tracks have independent codec/playout timing; do not subtract them as aligned clean targets.'}
    for(const [path,body,type]of [['/capture',payload,'application/octet-stream'],['/metadata',JSON.stringify(summary),'application/json']]){const res=await fetch(path,{method:'POST',headers:{'Content-Type':type},body});if(!res.ok)throw Error(path+' '+res.status+' '+await res.text())}
    window.senderSummary=summary;status.textContent='DONE\n'+JSON.stringify(summary,null,2)
  }catch(error){window.senderError=String(error);status.textContent='ERROR '+String(error)}finally{clearInterval(timer);a.close();b.close();for(const el of players){el.pause();el.srcObject=null;el.remove()}await ctx?.close()}
}
