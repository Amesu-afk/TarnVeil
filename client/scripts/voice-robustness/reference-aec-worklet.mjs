import {LinearReturnEcho as SilenceSafeReturnEcho} from '/linear.js'

class SenderAec extends AudioWorkletProcessor {
  constructor(){
    super();this.filter=new SilenceSafeReturnEcho();this.ref=new Float32Array(480);this.mic=new Float32Array(480);this.result=new Float32Array(480);this.queue=new Float32Array(960);this.referenceQueue=new Float32Array(960);this.count=0;this.read=0;this.write=0;this.available=0;this.blocks=0
    this.failure=null;this.firstProcessFrame=null
    this.port.onmessage=e=>{if(e.data==='reset'){this.filter.reset();this.ref.fill(0);this.mic.fill(0);this.result.fill(0);this.queue.fill(0);this.referenceQueue.fill(0);this.count=this.read=this.write=this.available=this.blocks=0;this.failure=null;this.firstProcessFrame=null}if(e.data==='stats')this.port.postMessage({state:this.failure?'failed':this.filter.state,delaySamples:this.filter.delaySamples,adaptationUpdates:this.filter.updates,processedBlocks:this.blocks,queuedSamples:this.available,declaredDelaySamples:480,failure:this.failure,firstProcessFrame:this.firstProcessFrame,shadowBlocks:this.filter.selectedAcceptedBlocks,switches:this.filter.switches,absenceBlocks:this.filter.absenceBlocks,spectralReleaseBlocks:this.filter.spectralReleaseBlocks})}
  }
  process(inputs,outputs){
    if(this.firstProcessFrame===null)this.firstProcessFrame=currentFrame
    const out=outputs[0][0],aux=outputs[1][0],ref=inputs[0]?.[0],mic=inputs[1]?.[0]
    for(let i=0;i<out.length;i++){
      out[i]=this.available?this.queue[this.read]:0;aux[i]=this.available?this.referenceQueue[this.read]:0
      if(this.available){this.read=(this.read+1)%960;this.available--}
      this.ref[this.count]=ref?.[i]??0;this.mic[this.count]=mic?.[i]??0
      if(++this.count===480){
        if(this.failure)this.result.set(this.mic)
        else try{this.filter.process(this.ref,this.mic,this.result)}catch(error){this.failure=String(error);this.result.set(this.mic);this.port.postMessage({failure:this.failure})}
        this.count=0;this.blocks++
        for(let j=0;j<480;j++){this.queue[this.write]=this.result[j];this.referenceQueue[this.write]=this.mic[j]-this.result[j];this.write=(this.write+1)%960;this.available++}
      }
    }
    return true
  }
}
registerProcessor('sender-aec-reference',SenderAec)
