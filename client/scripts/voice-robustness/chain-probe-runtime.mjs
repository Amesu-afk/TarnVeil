// Capture timing is declared by processors; no target-based alignment.
export const captureCode=`class Tap extends AudioWorkletProcessor{
 constructor(){super();this.enabled=false;this.firstFrame=null;this.port.onmessage=e=>{if(e.data==='start'){this.enabled=true;this.firstFrame=null}if(e.data==='finish'){this.enabled=false;this.port.postMessage({done:true,firstFrame:this.firstFrame})}}}
 process(inputs,outputs){outputs[0][0].fill(0);if(this.enabled){if(this.firstFrame===null)this.firstFrame=currentFrame;this.port.postMessage({channels:inputs.map(x=>x[0]?.slice()??new Float32Array(128))})}return true}
}registerProcessor('chain-capture',Tap)`
export function encodeCapture(chunks,channels){
 const count=chunks.reduce((n,c)=>n+c[0].length,0),payload=new ArrayBuffer(12+count*channels*4),header=new DataView(payload);header.setUint32(0,count,true);header.setUint32(4,48000,true);header.setUint32(8,channels,true)
 const levels=[]
 for(let c=0;c<channels;c++){const x=new Float32Array(payload,12+c*count*4,count);let at=0;for(const part of chunks){if(part.length!==channels)throw Error('Wrong channels');x.set(part[c],at);at+=part[c].length}levels.push(Math.sqrt(x.reduce((s,v)=>s+v*v,0)/x.length))}
 return{payload,count,levels}
}
export function opusSdp(sdp){const pt=sdp.match(/a=rtpmap:(\d+)\s+opus\/48000/i)?.[1];return pt?sdp.replace(new RegExp('a=fmtp:'+pt+' ([^\r\n]*)'),(_,v)=>'a=fmtp:'+pt+' '+v.split(';').filter(x=>!/^(maxaveragebitrate|stereo|useinbandfec)=/.test(x)).concat(['maxaveragebitrate=64000','stereo=0','useinbandfec=1']).join(';')):sdp}
export async function rtpStats(pc){return [...(await pc.getStats()).values()].filter(v=>['inbound-rtp','outbound-rtp','codec'].includes(v.type)).map(v=>Object.fromEntries(['type','kind','mimeType','packetsReceived','packetsSent','packetsLost','concealedSamples'].filter(k=>v[k]!==undefined).map(k=>[k,v[k]])))}
