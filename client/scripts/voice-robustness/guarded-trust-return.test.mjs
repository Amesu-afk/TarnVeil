import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}})
const {LinearReturnEcho:OldStable}=await import('./stable-return-echo.ts'),{LinearReturnEcho:Stable}=await import('./guarded-trust-echo.ts'),{LinearReturnEcho:_Baseline}=await import('./fast-return-echo.ts'),{LinearReturnEcho:Candidate}=await import('./guarded-trust-return.ts')
function samples(mode='near'){const n=14*48000,r=new Float32Array(n),x=new Float32Array(n),s=new Float32Array(n);let seed=237;for(let i=0;i<n;i++){const t=i/48000;r[i]=.1*(Math.sin(2*Math.PI*(151*t+.6*Math.sin(3*t)))+.4*Math.sin(2*Math.PI*421*t)+.15*Math.sin(2*Math.PI*937*t));seed=(Math.imul(seed,1664525)+1013904223)>>>0;if(i>=8*48000&&mode==='near')s[i]=.003*Math.sin(i*.033)+(seed/2**32-.5)*.001;if(mode==='no-echo')s[i]=.003*Math.sin(i*.033);if(i>=3840&&mode!=='no-echo'&&!(mode==='disappear'&&i>=8*48000))x[i]=r[i-3840]*(mode==='gain-step'&&i>=8*48000?.21:.3);x[i]+=s[i]}return{r,x,s}}
function run(g,data){const y=new Float32Array(data.x.length);for(let at=0;at<y.length;at+=480)g.process(data.r.subarray(at,at+480),data.x.subarray(at,at+480),y.subarray(at,at+480));return y}
const exact=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i])
test('disabled scalar guard reproduces the frozen stable filter byte for byte',()=>{for(const mode of ['near','gain-step','no-echo']){const data=samples(mode);assert.ok(exact(run(new Stable(),data),run(new OldStable(),data)),mode)}})
test('independent foreground cannot move a precise scalar echo gain',()=>{const data=samples(),g=new Stable({guardTrust:true});run(g,data);assert.ok(g.guardedTrustBlocks>20)})
test('unknown echo path remains exact dry',()=>{const data=samples('no-echo'),g=new Candidate();assert.ok(exact(run(g,data),data.x));assert.equal(g.guardedTrustBlocks,0)})
test('a coherent gain change retains cancellation within0.2dB of frozen stable',()=>{const data=samples('gain-step'),a=run(new Stable({guardTrust:true}),data),b=run(new OldStable(),data);for(const [start,end]of [[8,9],[9,11],[12,14]]){let x=0,y=0;for(let i=start*48000;i<end*48000;i++){x+=a[i]**2;y+=b[i]**2}const delta=10*Math.log10(Math.max(y,1e-20)/Math.max(x,1e-20));assert.ok(delta>=-.2,JSON.stringify({start,end,delta}))}})
test('reference disappearance with exact silence cannot create a residual',()=>{const data=samples('disappear'),g=new Candidate(),y=run(g,data);assert.ok(y.subarray(8*48000).every(v=>v===0))})
