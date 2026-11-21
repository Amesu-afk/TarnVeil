// Build isolated, explicitly patched snapshots. Application sources stay untouched.
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import ts from '../../node_modules/typescript/lib/typescript.js'
import {digest} from './checkpoint.mjs'
const scripts=dirname(fileURLToPath(import.meta.url)),repo=resolve(scripts,'../../..'),root=resolve(process.argv[2]),out=resolve(root,'runtime'),plan=JSON.parse(await readFile(resolve(root,'plan.json'))),records=[]
await mkdir(out)
function once(text,from,to){if(text.split(from).length!==2)throw Error('Patch anchor must occur once: '+from.slice(0,100));return text.replace(from,to)}
for(const name of ['smartnetWorker','smartnetWorklet','smartnetDsp','smartnetPlayout','gtcrnDsp','smartnetQuietProtection','smartnetDiagnostics','smartnetNativeRuntime','voiceLeveler','comfortNoise','streaming-speech-protection']){
 const source=name==='streaming-speech-protection'?resolve(scripts,name+'.ts'):resolve(repo,'client/src/lib/audio',name+'.ts'),bytes=await readFile(source);let text=bytes.toString().replaceAll('\r\n','\n');const patches=[]
 if(name==='smartnetWorker'){
  if(plan.injectNeuralStall){text=once(text,"  if (data?.type === 'init') {",`  if (data?.type === 'research-stall') {
    const deadline = performance.now() + Math.max(0, Math.min(500, Number((event.data as {durationMs?:number}).durationMs ?? 0)))
    while (performance.now() < deadline) { /* explicit bounded test injection */ }
    self.postMessage({type:'research-stall-completed'})
    return
  }
  if (data?.type === 'init') {`);patches.push('Explicit bounded research Worker stall notification, inactive unless test harness sends it.')}
  if(plan.neuralThreads&&plan.neuralThreads!==1){if(![2,4].includes(plan.neuralThreads))throw Error('Unsupported research thread count');text=once(text,'  ort.env.wasm.numThreads = 1','  ort.env.wasm.numThreads = '+plan.neuralThreads);patches.push('Explicit NN-only WASM thread count '+plan.neuralThreads+'; VAD stays single-thread.')}
  text=once(text,"const AUDIO_OUTPUT_NAMES = ['enhanced', 'hidden_out', 'log_magnitude_out']","let researchSpeechProbability = 0\nconst AUDIO_OUTPUT_NAMES = ['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits']")
  text=once(text,'  quietProtection?.reset()','  quietProtection?.reset()\n  researchSpeechProbability = 0')
  text=once(text,'  const enhanced = validatedOutput(outputs.enhanced, grid ? FINE_LENGTH : SMARTNET_BINS * 2)','  const enhanced = validatedOutput(outputs.enhanced, grid ? FINE_LENGTH : SMARTNET_BINS * 2)\n  researchSpeechProbability = 1 / (1 + Math.exp(-validatedOutput(outputs.auxiliary_logits, 3)[0]))')
  text=once(text,'          generation: block.generation, startSample }, [output.buffer])','          generation: block.generation, startSample, speechProbability: researchSpeechProbability }, [output.buffer])');patches.push('Expose existing auxiliary speech probability; no change to audio NN/guard/synthesis.')
 }
 if(name==='smartnetWorklet'){
  text="import { StreamingSpeechProtection } from './streaming-speech-protection'\n"+text
  text=once(text,'  private diagnostic: DiagnosticCapture | null = null',`  private diagnostic: DiagnosticCapture | null = null
  private readonly fused = new StreamingSpeechProtection(${plan.vadThreshold}, ${!!plan.traceDeadlines}, ${!!plan.knownNegativeLookahead}, ${!!plan.invariantDecisions})
  private vadPort: MessagePort | null = null
  private vadPending = new Float32Array(1536)
  private vadFill = 0
  private vadSequence = 0
  private fusedVadLog: number[] = []
  private fusedNnLog: number[] = []`)
  text=once(text,"      if (data?.type === 'connect' && data.port) {",`      if (data?.type === 'vad-connect' && data.port) {
        this.vadPort?.close(); this.vadPort = data.port
        this.vadPort.onmessage = event => {
          const d = event.data
          if (d.generation !== this.generation) return
          if (d.type === 'vad-result') {
            this.fused.observeVad(d.probability, d.sequence)
            if (d.sequence < 8192) this.fusedVadLog[d.sequence] = d.probability
          } else if (d.type === 'vad-failure') this.fused.fail(d.reason)
        }
        this.vadPort.start(); this.port.postMessage({type:'vad-channel-ready'})
      } else if (data?.type === 'fused-stats') this.reportStats(true)
      else if (data?.type === 'connect' && data.port) {`)
  text=once(text,'      sequence?: number; generation?: number; startSample?: number }','      sequence?: number; generation?: number; startSample?: number; speechProbability?: number }')
  text=once(text,'      this.receivedBlocks++','      this.receivedBlocks++\n      this.fused.observeSmartNet(data.speechProbability!, sequence!)\n      if (sequence! < 8192) this.fusedNnLog[sequence!] = data.speechProbability!')
  text=once(text,'    this.generation++',`    this.generation++
    this.fused.reset(); this.vadFill = 0; this.vadSequence = 0
    this.fusedVadLog = []; this.fusedNnLog = []
    this.vadPort?.postMessage({type:'reset',generation:this.generation})`)
  text=once(text,'    this.playout.appendInput(this.mono)',`    this.playout.appendInput(this.mono)
    if (this.vadPort && !this.fused.failed) for (let i = 0; i < this.mono.length; i++) {
      this.vadPending[this.vadFill++] = this.mono[i]
      if (this.vadFill === 1536) {
        const samples = this.vadPending
        this.vadPort.postMessage({type:'vad-block',generation:this.generation,sequence:this.vadSequence++,samples},[samples.buffer])
        this.vadPending = new Float32Array(1536); this.vadFill = 0
      }
    }`)
  text=once(text,'    this.playout.render(output, this.bypass)',`    const previousMissing = this.playout.underrunSamples
    this.playout.render(output, this.bypass)
    const secondary = outputs[1]?.[0]
    if (secondary) this.fused.render(output, secondary, (this.playout.sourcePosition ?? 0) - output.length,
      this.bypass || this.playout.underrunSamples > previousMissing, outputs[2]?.[0], outputs[3]?.[0])`)
  text=once(text,'      hopBuffersCreated: this.hopBuffersCreated, hopBuffersReused: this.hopBuffersReused })','      hopBuffersCreated: this.hopBuffersCreated, hopBuffersReused: this.hopBuffersReused,\n      fusedGate: this.fused.stats(), fusedVadLog: this.fusedVadLog, fusedNnLog: this.fusedNnLog })');patches.push('Dedicated raw1536-frame VAD channel; source-clock protection after existing playout; pass-through on late/invalid evidence; four research tap outputs.')
 }
 if(name==='smartnetPlayout'&&plan.extraDelaySamples){text=once(text,'const minimumDelay = SMARTNET_HOP * 3 + synthesisDelay + output.length','const minimumDelay = SMARTNET_HOP * 3 + synthesisDelay + output.length + '+plan.extraDelaySamples);patches.push('Explicit extra playout reserve '+plan.extraDelaySamples+' samples.')}
 text=text.replaceAll('import.meta.env.DEV','false').replaceAll("'onnxruntime-web/wasm'","'/ort/ort.wasm.min.mjs'")
 let js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText
 js=js.replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g,(_,a,b,c)=>a+b+'.js'+c)
 await writeFile(resolve(out,name+'.original.ts'),bytes);await writeFile(resolve(out,name+'.patched.ts'),text);await writeFile(resolve(out,name+'.js'),js);records.push({name,source,originalSha256:digest(bytes),patchedSha256:digest(Buffer.from(text)),javascriptSha256:digest(Buffer.from(js)),patches})
}
for(const name of [...new Set(['fused-vad-worker.mjs','fused-browser-audit.mjs','public-audit-source-worklet.mjs','chain-probe-runtime.mjs',...(plan.browserEntry?[plan.browserEntry]:[])])]){
 const original=await readFile(resolve(scripts,name));let bytes=original
 if(name==='fused-vad-worker.mjs'&&plan.vadResultDelayMs){
  if(!Number.isInteger(plan.vadResultDelayMs)||plan.vadResultDelayMs<1||plan.vadResultDelayMs>100)throw Error('Invalid research VAD result delay')
  const text=once(original.toString().replaceAll('\r\n','\n'),"  port?.postMessage({type:'vad-result',generation,sequence:item.sequence,probability})",`  const destination=port,stamp=generation
  setTimeout(()=>{if(token===epoch&&destination===port&&stamp===generation)destination?.postMessage({type:'vad-result',generation:stamp,sequence:item.sequence,probability})},${plan.vadResultDelayMs})`)
  bytes=Buffer.from(text)
 }
 await writeFile(resolve(out,name),bytes);records.push({name,javascriptSha256:digest(bytes),source:resolve(scripts,name),...(digest(bytes)!==digest(original)?{sourceSha256:digest(original),researchPatch:'Explicit bounded delay of VAD result delivery only; inference and probabilities unchanged.'}:{})})
}
await writeFile(resolve(root,'runtime-manifest.json'),JSON.stringify({records,extraDelaySamples:plan.extraDelaySamples,boundary:'Explicit isolated research patches, same application DSP/NN/quiet guard. App files unchanged. Not a deployed production bundle.'},null,2));console.log(JSON.stringify({runtimeModules:records.length,extraDelaySamples:plan.extraDelaySamples}))
