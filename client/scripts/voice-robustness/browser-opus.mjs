const status=document.querySelector('#status'),button=document.querySelector('#start')
const worklet=`class Capture extends AudioWorkletProcessor {
  constructor(){super();this.ref=[];this.rec=[];this.enabled=false;this.port.onmessage=e=>{if(e.data==='start')this.enabled=true;if(e.data==='finish'){this.enabled=false;this.port.postMessage({done:true})}}}
  process(inputs,outputs){for(const ch of outputs[0]??[])ch.fill(0);if(this.enabled){const r=inputs[0]?.[0],x=inputs[1]?.[0];this.port.postMessage({r:r?.slice()??new Float32Array(128),x:x?.slice()??new Float32Array(128)})}return true}
}registerProcessor('public-corpus-capture',Capture)`
function opus(sdp){
  const pt=sdp.match(/a=rtpmap:(\d+)\s+opus\/48000/i)?.[1]
  if(!pt)return sdp
  const re=new RegExp('a=fmtp:'+pt+' ([^\\r\\n]*)')
  if(re.test(sdp))return sdp.replace(re,(_,v)=>'a=fmtp:'+pt+' '+v.split(';').filter(v=>! /^(maxaveragebitrate|stereo|useinbandfec)=/.test(v)).concat(['maxaveragebitrate=64000','stereo=0','useinbandfec=1']).join(';'))
  return sdp
}
async function compactStats(pc){
  const rows=[]
  for(const r of (await pc.getStats()).values())if(['codec','inbound-rtp','outbound-rtp'].includes(r.type)){
    const row={};for(const k of ['type','kind','mimeType','clockRate','channels','packetsReceived','packetsSent','packetsLost','jitter','concealedSamples','totalSamplesReceived','bytesReceived','bytesSent'])if(r[k]!==undefined)row[k]=r[k];rows.push(row)
  }
  return rows
}
button.onclick=async()=>{
  button.disabled=true;const a=new RTCPeerConnection({iceServers:[]}),b=new RTCPeerConnection({iceServers:[]});let ctx,source,timer
  const chunks=[],players=[]
  try{
    ctx=new AudioContext({sampleRate:48000});await ctx.resume()
    const moduleUrl=URL.createObjectURL(new Blob([worklet],{type:'text/javascript'}));await ctx.audioWorklet.addModule(moduleUrl);URL.revokeObjectURL(moduleUrl)
    const capture=new AudioWorkletNode(ctx,'public-corpus-capture',{numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1]})
    const silent=ctx.createGain();silent.gain.value=0;capture.connect(silent).connect(ctx.destination)
    const far=ctx.createMediaStreamDestination(),returned=ctx.createMediaStreamDestination();far.channelCount=returned.channelCount=1;far.channelCountMode=returned.channelCountMode='explicit'
    ctx.createMediaStreamSource(far.stream).connect(capture,0,0)
    let readyA,readyB;const trackA=new Promise(r=>readyA=r),trackB=new Promise(r=>readyB=r)
    // Chromium must actively render the remote MediaStream to pull its decoder.
    // Zero-volume elements enable that lifecycle without audible speaker output.
    const receive=async e=>{const stream=new MediaStream([e.track]),player=document.createElement('audio');player.srcObject=stream;player.volume=0;player.autoplay=true;players.push(player);document.body.append(player);await player.play();return ctx.createMediaStreamSource(stream)}
    a.ontrack=async e=>{try{(await receive(e)).connect(capture,0,1);readyA()}catch(error){readyA(Promise.reject(error))}}
    b.ontrack=async e=>{try{const gain=ctx.createGain(),delay=ctx.createDelay(.2);gain.gain.value=.3;delay.delayTime.value=.08;(await receive(e)).connect(gain).connect(delay).connect(returned);readyB()}catch(error){readyB(Promise.reject(error))}}
    const pendingA=[],pendingB=[]
    a.onicecandidate=e=>{if(e.candidate){if(b.remoteDescription)void b.addIceCandidate(e.candidate);else pendingB.push(e.candidate)}}
    b.onicecandidate=e=>{if(e.candidate){if(a.remoteDescription)void a.addIceCandidate(e.candidate);else pendingA.push(e.candidate)}}
    a.addTrack(far.stream.getAudioTracks()[0],far.stream);b.addTrack(returned.stream.getAudioTracks()[0],returned.stream)
    const offer=await a.createOffer();offer.sdp=opus(offer.sdp);await a.setLocalDescription(offer);await b.setRemoteDescription(offer)
    for(const c of pendingB)await b.addIceCandidate(c)
    const answer=await b.createAnswer();answer.sdp=opus(answer.sdp);await b.setLocalDescription(answer);await a.setRemoteDescription(answer)
    for(const c of pendingA)await a.addIceCandidate(c)
    await Promise.all([trackA,trackB])
    await Promise.all([a,b].map(pc=>pc.connectionState==='connected'?Promise.resolve():new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Local ICE connection timed out')),10000);pc.addEventListener('connectionstatechange',()=>{if(pc.connectionState==='connected'){clearTimeout(timeout);resolve()}if(pc.connectionState==='failed'){clearTimeout(timeout);reject(Error('Local ICE failed'))}})})))
    for(const pc of [a,b])for(const sender of pc.getSenders())if(sender.track?.kind==='audio'){
      const params=sender.getParameters();if(params.encodings?.length){params.encodings[0].maxBitrate=64000;await sender.setParameters(params)}
    }
    const wave=await ctx.decodeAudioData(await (await fetch('/reference.wav')).arrayBuffer())
    const done=new Promise(resolve=>capture.port.onmessage=e=>{if(e.data.done)resolve();else chunks.push(e.data)})
    source=ctx.createBufferSource();source.buffer=wave;source.connect(far)
    capture.port.postMessage('start');const started=ctx.currentTime
    timer=setInterval(()=>status.textContent='Capturing synthetic round trip: '+(ctx.currentTime-started).toFixed(1)+' s',1000)
    await new Promise(resolve=>{source.onended=resolve;source.start(ctx.currentTime+.1)})
    await new Promise(r=>setTimeout(r,1000));capture.port.postMessage('finish');await done
    const frames=chunks.reduce((n,c)=>n+c.r.length,0),payload=new ArrayBuffer(8+frames*8),head=new DataView(payload)
    head.setUint32(0,frames,true);head.setUint32(4,ctx.sampleRate,true)
    const refs=new Float32Array(payload,8,frames),incoming=new Float32Array(payload,8+frames*4,frames)
    let at=0;for(const c of chunks){refs.set(c.r,at);incoming.set(c.x,at);at+=c.r.length}
    const rms=x=>Math.sqrt(x.reduce((s,v)=>s+v*v,0)/x.length),referenceRms=rms(refs),returnRms=rms(incoming)
    if(referenceRms<1e-5||returnRms<1e-5)throw Error('Silent source or return: RTP connection alone does not validate audio')
    const summary={sampleRate:ctx.sampleRate,frames,seconds:frames/ctx.sampleRate,sourceSeconds:wave.duration,sourceChannels:wave.numberOfChannels,referenceRms,returnRms,source:'public corpus file, no getUserMedia',echoDelaySeconds:.08,echoGain:.3,browser:navigator.userAgent,aConnection:a.connectionState,bConnection:b.connectionState,caller:await compactStats(a),friend:await compactStats(b),boundary:'Real local WebRTC Opus round trip and AudioWorklet capture of aligned local reference/returned audio. No physical microphone, no audible speaker, no actual friend, no Internet path.'}
    const saved=await fetch('/capture',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:payload});if(!saved.ok)throw Error('Capture save failed '+saved.status)
    const stats=await fetch('/metadata',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(summary)});if(!stats.ok)throw Error('Metadata save failed')
    window.probeSummary=summary;status.textContent='DONE\n'+JSON.stringify(summary,null,2)
  }catch(error){window.probeError=String(error);status.textContent='ERROR '+String(error)}
  finally{clearInterval(timer);a.close();b.close();for(const player of players){player.pause();player.srcObject=null;player.remove()}await ctx?.close()}
}
