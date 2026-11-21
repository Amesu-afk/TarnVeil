import {readdir,readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {digest} from './checkpoint.mjs'
const root=resolve(process.argv[2]??'output/voice-robustness-20261018'),registry=resolve(root,'cargo/registry/src')
const index=(await readdir(registry)).find(n=>n.startsWith('index.crates.io-'))
if(!index)throw Error('Build the pinned native probe first')
const destination=resolve(root,'sonora-linear-source'),archive=resolve(root,'cargo/registry/cache',index,'sonora-0.2.0.crate')
const lock=await readFile(new URL('./sonora-probe/Cargo.lock',import.meta.url),'utf8')
const block=lock.split('[[package]]').find(b=>b.includes('name = "sonora"')&&b.includes('version = "0.2.0"'))
const expected=block?.match(/checksum = "([a-f0-9]+)"/)?.[1]
if(!expected||digest(await readFile(archive))!==expected)throw Error('Pinned crate checksum mismatch')
const listing=spawnSync('tar',['-tzf',archive],{encoding:'utf8',windowsHide:true})
if(listing.status!==0||listing.stdout.trim().split(/\r?\n/).some(n=>!n.startsWith('sonora-0.2.0/')||n.split('/').includes('..')))throw Error('Unexpected archive paths')
await mkdir(destination)
const extracted=spawnSync('tar',['-xzf',archive,'-C',destination,'--strip-components','1'],{encoding:'utf8',windowsHide:true})
if(extracted.status!==0)throw Error(extracted.stderr)
const path=resolve(destination,'src/audio_processing_impl.rs'),original=await readFile(path,'utf8')
const anchor='config.echo_removal_control.transparent_mode = ec.transparent_mode;'
if(original.split(anchor).length!==2)throw Error('Unexpected pinned source structure')
const added=`${anchor}
        // Local research profile: keep the adaptive canceller, disable the
        // nonlinear residual mask to isolate near-end speech preservation.
        for tuning in [&mut config.suppressor.normal_tuning, &mut config.suppressor.nearend_tuning] {
            tuning.mask_lf.enr_transparent = 1_000_000.0;
            tuning.mask_lf.enr_suppress = 10_000_000.0;
            tuning.mask_lf.emr_transparent = 1_000_000.0;
            tuning.mask_hf.enr_transparent = 1_000_000.0;
            tuning.mask_hf.enr_suppress = 10_000_000.0;
            tuning.mask_hf.emr_transparent = 1_000_000.0;
        }`
const patched=original.replace(anchor,added);await writeFile(path,patched)
await writeFile(resolve(destination,'research-provenance.json'),JSON.stringify({crate:'sonora@0.2.0',originalCrateSha256:expected,originalFileSha256:digest(Buffer.from(original)),patchedFileSha256:digest(Buffer.from(patched)),patchScriptSha256:digest(await readFile(new URL('./prepare-sonora-linear.mjs',import.meta.url))),patch:'Disable nonlinear residual-mask thresholds only. Adaptive filter, delay estimation and transparent-mode algorithm unchanged.',boundary:'Local fork under output, never modifies Cargo registry cache or application dependencies; not an upstream quality claim'},null,2))
console.log('Verified pinned source copied and research residual-mask profile applied')
