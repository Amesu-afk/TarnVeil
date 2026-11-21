import {captureCode,encodeCapture} from '/chain-probe-runtime.mjs'
import {createVoiceLeveler} from '/voiceLeveler.js'
import {createComfortNoise} from '/comfortNoise.js'
const button=document.querySelector('#start'),status=document.querySelector('#status'),sleep=ms=>new Promise(r=>setTimeout(r,ms))
function seededComfort(ctx,node,seed){const previous=Math.random;let state=seed>>>0;try{Math.random=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);return createComfortNoise(ctx,node)}finally{Math.random=previous}}
button.onclick=async()=>{button.disabled=true;window.auditResults=[]
 try{const config=await(await fetch('/config')).json()
  for(const scene of config.cases){let ctx,noise,leveler,timer;const failures=[]
   try{status.textContent='Replay '+scene.id;ctx=new AudioContext({sampleRate:48000});await ctx.resume();const input=await ctx.decodeAudioData(await(await fetch('/fixture/'+scene.input)).arrayBuffer());await ctx.suspend()
    const url=URL.createObjectURL(new Blob([captureCode],{type:'text/javascript'}));await ctx.audioWorklet.addModule(url);URL.revokeObjectURL(url);await ctx.audioWorklet.addModule('/public-audit-source-worklet.mjs')
    const source=new AudioWorkletNode(ctx,'saved-public-audit-source',{numberOfInputs:0,numberOfOutputs:2,outputChannelCount:[1,1]}),tap=new AudioWorkletNode(ctx,'chain-capture',{numberOfInputs:5,numberOfOutputs:1,outputChannelCount:[1]}),mute=ctx.createGain();mute.gain.value=0;tap.connect(mute).connect(ctx.destination)
    const A=ctx.createGain(),B=ctx.createGain(),comfort=ctx.createGain(),reduced=ctx.createGain(),analyser=ctx.createAnalyser();analyser.fftSize=512;const buffer=new Float32Array(512);reduced.gain.value=config.gainFactor;leveler=createVoiceLeveler(ctx,'balanced');noise=seededComfort(ctx,comfort,config.comfortSeed);if(!noise)throw Error('Comfort unavailable')
    source.connect(tap,0,0);source.connect(analyser,0,0);source.connect(leveler.node,0,0);leveler.node.connect(tap,0,1);leveler.node.connect(A);leveler.node.connect(B);comfort.connect(A);comfort.connect(reduced).connect(B);A.connect(tap,0,2);B.connect(tap,0,3);comfort.connect(tap,0,4)
    const updates=[];timer=setInterval(()=>{analyser.getFloatTimeDomainData(buffer);const rms=Math.sqrt(buffer.reduce((s,v)=>s+v*v,0)/buffer.length),now=performance.now();leveler.update(rms,100,now,rms);noise.update(rms,now);updates.push({time:ctx.currentTime,rms,voiceGain:leveler.node.gain.value,comfortGain:noise.gain.gain.value})},25)
    let ready;const captureReady=new Promise(r=>ready=r),chunks=[],finished=new Promise(r=>tap.port.onmessage=e=>{if(e.data.done)r(e.data);else{chunks.push(e.data.channels);ready()}});let sourceStartFrame=null;const ended=new Promise((r,reject)=>source.port.onmessage=e=>{if(e.data.type==='started')sourceStartFrame=e.data.frame;if(e.data.type==='ended')r();if(e.data.type==='error')reject(Error(e.data.message))});source.port.postMessage({type:'load',input:input.getChannelData(0).slice(),target:new Float32Array(input.length)})
    await ctx.resume();tap.port.postMessage('start');await captureReady;source.port.postMessage({type:'start',frame:Math.ceil((ctx.currentTime*48000+48000)/128)*128});await ended;await sleep(300);clearInterval(timer);tap.port.postMessage('finish');const timing=await finished,encoded=encodeCapture(chunks,5);if(!Number.isInteger(sourceStartFrame))throw Error('Missing source clock')
    const metadata={case:scene,sourceStartFrame,captureStartFrame:timing.firstFrame,gainFactor:config.gainFactor,updates,failures,sampleRate:ctx.sampleRate,browser:navigator.userAgent,scope:config.scope}
    for(const[kind,body,type]of [['audio',encoded.payload,'application/octet-stream'],['metadata',JSON.stringify(metadata),'application/json']]){const response=await fetch('/capture/'+scene.id+'/'+kind,{method:'POST',headers:{'Content-Type':type},body});if(!response.ok)throw Error(await response.text())}
    window.auditResults.push({id:scene.id,failures});status.textContent='Saved '+scene.id
   }finally{clearInterval(timer);noise?.stop();leveler?.disconnect();await ctx?.close()}
  }window.auditDone=true;status.textContent='DONE'
 }catch(error){window.auditError=String(error);status.textContent='ERROR '+error}
}
