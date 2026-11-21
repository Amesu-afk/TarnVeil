import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:Old}=await import('./stable-return-echo.ts'),{LinearReturnEcho:New}=await import('./reliable-delay-echo.ts'),{LinearReturnEcho:Wrapper}=await import('./reliable-delay-return.ts')
function data(mode='near'){const n=12*48000,r=new Float32Array(n),x=new Float32Array(n);for(let i=0;i<n;i++){const t=i/48000;r[i]=.1*(Math.sin(2*Math.PI*(151*t+.6*Math.sin(3*t)))+.4*Math.sin(2*Math.PI*421*t)+.15*Math.sin(2*Math.PI*937*t));if(mode==='none')x[i]=.003*Math.sin(i*.033);else{const delay=mode==='move'&&i>=6*48000?7680:3840;if(i>=delay)x[i]=r[i-delay]*.3;if(mode==='near'&&i>=6*48000)x[i]+=.003*Math.sin(i*.033)}}return{r,x}}
function run(f,d){const y=new Float32Array(d.x.length);for(let at=0;at<y.length;at+=480)f.process(d.r.subarray(at,at+480),d.x.subarray(at,at+480),y.subarray(at,at+480));return y}
const exact=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i])
test('disabled earlier validation reproduces original stable output exactly',()=>{for(const mode of ['near','none','move']){const d=data(mode);assert.ok(exact(run(new New(),d),run(new Old(),d)),mode)}})
test('actual delay move still reacquires the physical delay',()=>{const f=new New({guardReliableDelay:true}),d=data('move');run(f,d);assert.ok(Math.abs(f.delaySamples-(7680-16))<=24,JSON.stringify({delay:f.delaySamples}));assert.ok(f.updates>0)})
test('unmatched voice stays exact dry through the full candidate',()=>{const d=data('none');assert.ok(exact(run(new Wrapper(),d),d.x))})
test('reset drops previous delay candidates and learned coefficients',()=>{const a=new New({guardReliableDelay:true}),b=new New({guardReliableDelay:true});run(a,data());a.reset();assert.equal(a.delaySamples,null);assert.equal(a.rejectedDelayMoves,0);assert.ok(exact(run(a,data('move')),run(b,data('move'))))})
