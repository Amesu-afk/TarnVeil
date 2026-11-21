// No microphone request, enumeration or capture occurs before an explicit click.
import {captureCode,encodeCapture} from '/chain-probe-runtime.mjs'
const button=document.querySelector('#start'),status=document.querySelector('#status'),signal=document.querySelector('#signal'),sleep=ms=>new Promise(r=>setTimeout(r,ms))
function waitMessage(target,type,timeout=30000){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{target.removeEventListener('message',listener);reject(Error('Timeout '+type))},timeout);function listener(e){if(e.data?.type===type){clearTimeout(timer);target.removeEventListener('message',listener);resolve(e.data)}else if(e.data?.type==='error'){clearTimeout(timer);target.removeEventListener('message',listener);reject(Error(e.data.message))}}target.addEventListener('message',listener)})}
const phases=[{start:0,end:2,task:'Тишина'},{start:2,end:6,task:'Тихо прочитай фразу, без кликов'},{start:6,end:10,task:'Только клики мыши, без речи'},{start:10,end:14,task:'Та же тихая фраза и клики мыши'},{start:14,end:16,task:'Тишина'}]
button.onclick=async()=>{button.disabled=true;let stream,ctx,worker,vad,node,tap,source,timer
 try{
  const config=await(await fetch('/config')).json()
  if(config.captureConsentRequired!==true||config.frames!==768000)throw Error('Неверный план записи')
  const devices=await navigator.mediaDevices.enumerateDevices(),input=devices.find(d=>d.kind==='audioinput'&&/Razer USB Sound Card/i.test(d.label)&&!['default','communications'].includes(d.deviceId))
  if(!input||/fake/i.test(input.label))throw Error('Точный вход Razer не найден; другой микрофон не включён')
  status.textContent='Подготовка фильтра, микрофон пока выключен'
  ctx=new AudioContext({sampleRate:48000});await ctx.suspend()
  const url=URL.createObjectURL(new Blob([captureCode],{type:'text/javascript'}));await ctx.audioWorklet.addModule(url);URL.revokeObjectURL(url);await ctx.audioWorklet.addModule('/smartnetWorklet.js')
  worker=new Worker('/smartnetWorker.js',{type:'module'});vad=new Worker('/fused-vad-worker.mjs',{type:'module'});const metrics=[],vadMetrics=[],failures=[],history=[];let stats={}
  worker.addEventListener('message',e=>{if(e.data.type==='metrics')metrics.push(e.data);if(['runtime-failure','error'].includes(e.data.type))failures.push({from:'smartnet',...e.data})});vad.addEventListener('message',e=>{if(e.data.type==='metrics')vadMetrics.push(e.data);if(['failure','error'].includes(e.data.type))failures.push({from:'vad',...e.data})})
  const ready=waitMessage(worker,'ready'),vadReady=waitMessage(vad,'ready');worker.postMessage({type:'init',modelUrl:location.origin+'/model/repair.onnx',ortBase:location.origin+'/ort/',quietProtection:'protect12-bounded-v1'});vad.postMessage({type:'initialize',modelUrl:location.origin+'/model/vad.onnx',ortBase:location.origin+'/ort/'});await Promise.all([ready,vadReady])
  node=new AudioWorkletNode(ctx,'tarnveil-smartnet',{numberOfInputs:1,numberOfOutputs:4,outputChannelCount:[1,1,1,1]});node.port.start();node.port.addEventListener('message',e=>{if(e.data.type==='stats'){stats=e.data;history.push(e.data)}if(e.data.type==='runtime-failure')failures.push({from:'worklet',...e.data})})
  const a=new MessageChannel(),b=new MessageChannel(),a1=waitMessage(worker,'channel-ready'),a2=waitMessage(node.port,'channel-ready'),b1=waitMessage(vad,'channel-ready'),b2=waitMessage(node.port,'vad-channel-ready');worker.postMessage({type:'connect',port:a.port1,quietProtection:'protect12-bounded-v1'},[a.port1]);node.port.postMessage({type:'connect',port:a.port2},[a.port2]);vad.postMessage({type:'connect',port:b.port1},[b.port1]);node.port.postMessage({type:'vad-connect',port:b.port2},[b.port2]);await Promise.all([a1,a2,b1,b2]);node.port.postMessage({type:'RESET'})
  tap=new AudioWorkletNode(ctx,'chain-capture',{numberOfInputs:5,numberOfOutputs:1,outputChannelCount:[1]});const mute=ctx.createGain();mute.gain.value=0;tap.connect(mute).connect(ctx.destination);for(let c=0;c<4;c++)node.connect(tap,c,c+1)
  for(let i=3;i>0;i--){signal.textContent='Начало через '+i;await sleep(1000)}
  const constraints={deviceId:{exact:input.deviceId},echoCancellation:{exact:true},noiseSuppression:{exact:false},autoGainControl:{exact:false},channelCount:{exact:1},sampleRate:{ideal:48000}}
  stream=await navigator.mediaDevices.getUserMedia({audio:constraints,video:false});const track=stream.getAudioTracks()[0],settings=track.getSettings();if(settings.deviceId!==input.deviceId||settings.echoCancellation!==true||settings.noiseSuppression!==false||settings.autoGainControl!==false||settings.channelCount!==1||/fake/i.test(track.label))throw Error('Настройки реального захвата отличаются; запись отменена')
  const chunks=[];let frames=0,firstFrame=null,finish
  const done=new Promise(r=>finish=r)
  tap.port.onmessage=e=>{
   if(e.data.done){firstFrame=e.data.firstFrame;finish();return}
   const part=e.data.channels,keep=Math.min(part[0].length,config.frames-frames)
   if(keep<=0)return
   if(part.length!==5)throw Error('Wrong capture channel count')
   chunks.push(part.map(x=>x.slice(0,keep)));frames+=keep
   const t=frames/48000,p=phases.find(p=>t<p.end)??phases.at(-1);signal.textContent=p.task+' · '+t.toFixed(1)+' / 16 с'
   if(frames===config.frames){tap.port.postMessage('finish');for(const t of stream.getTracks())t.stop()}
  }
  source=ctx.createMediaStreamSource(stream);source.connect(node);source.connect(tap,0,0)
  tap.port.postMessage('start');await ctx.resume();status.textContent='Микрофон включён. Запись сохраняется только на этом ПК.'
  await Promise.race([done,sleep(22000).then(()=>{throw Error('Истекло время записи')})]);await sleep(100)
  const fresh=waitMessage(node.port,'stats',2000);node.port.postMessage({type:'fused-stats'});await fresh
  if(!Number.isSafeInteger(firstFrame)||!Number.isSafeInteger(stats.sourceOriginFrame)||ctx.sampleRate!==48000)throw Error('Не подтверждены часы источника; запись отмечена ошибкой')
  const encoded=encodeCapture(chunks,5);if(encoded.count!==768000)throw Error('Неверная длина записи')
  const metadata={frames:encoded.count,sampleRate:48000,captureStartFrame:firstFrame,sourceOriginFrame:stats.sourceOriginFrame,inputLabel:input.label,constraints,settings,phases,stats,history,metrics,vadMetrics,failures,runtimeIdentity:config.runtimeIdentity,browser:navigator.userAgent,hardwareConcurrency:navigator.hardwareConcurrency,visibilityState:document.visibilityState,scope:'One explicitly consented16s Razer mono capture through research repair1600 and generic speech-protected pauses. Browser AEC true,NS/AGC false, no far-end playback. Raw/model/gated/gain/missing-evidence recorded on same clock, before leveler/comfort. Private local evaluation only, never training. No live call or acoustic AEC efficacy proof.'}
  for(const[kind,body,type]of [['audio',encoded.payload,'application/octet-stream'],['metadata',JSON.stringify(metadata),'application/json']]){const r=await fetch('/capture/'+kind,{method:'POST',headers:{'Content-Type':type},body});if(!r.ok)throw Error(await r.text())}
  window.captureDone=true;signal.textContent='Готово — микрофон выключен';status.textContent='16 секунд сохранены локально, в обучение запись не попадает.'
 }catch(e){window.captureError=String(e);signal.textContent='Остановлено';status.textContent=String(e)}finally{clearInterval(timer);for(const t of stream?.getTracks()??[])t.stop();node?.port.postMessage({type:'DISCONNECT'});worker?.terminate();vad?.terminate();source?.disconnect();tap?.disconnect();await ctx?.close()}
}
