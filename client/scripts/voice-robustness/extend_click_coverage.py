"""Choose distinct recorded CC0 train groups, respecting known/test/reserved aliases."""
import hashlib,json,re,random
from pathlib import Path
from voice_source_contract import canonical_family
def extend_sources(repo,sources,reserve):
 manifest=repo/'smartnet/datasets/curated48/extracted/mouse_click_cc0/manifest.jsonl';records=[json.loads(s)for s in manifest.read_text(encoding='utf-8').splitlines()]
 sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
 def aliases(value):
  value=str(value);found=set()
  for match in re.finditer(r'(?:freesound(?:_validated)?[_/]|esc50_\d+-)(\d+)',value,re.I):found.add('fs'+match[1])
  for match in re.finditer(r'/sounds/(\d+)',value):found.add('fs'+match[1])
  for match in re.finditer(r'bigsoundbank_(\d+)',value):found.add('bb'+match[1])
  return found
 forbidden=set();names=set(reserve['freshNoiseNames']);hashes={r['sha256']for r in reserve['freshNoiseHashes']}
 for folder in ['output/voice-robustness-20261018/click','output/voice-robustness-20261018/click-holdout/click','output/voice-quiet-click-validation-20261021/click']:
  data=json.loads((repo/folder/'cases.json').read_text(encoding='utf-8'));names.update(c['noiseSource']for c in data['cases']if 'noiseSource'in c)
 forbidden_families={canonical_family(name)for name in names}
 for name in names:forbidden.update(aliases(name))
 groups=set()
 for row in records:
  if Path(row['prepared_path']).name in names:forbidden.update(aliases(row['source_url']));groups.add(row['group'])
 forbidden.update(alias for row in sources['noise']for alias in aliases(row['path']))
 eligible=[]
 for row in records:
  path=Path(row['prepared_path']);tags=aliases(path.name)|aliases(row['source_url'])
  if row['split']!='train'or path.parent.name!='train'or row['kind']not in ['real_mouse','real_trackpad']or row['group']in groups or tags&forbidden:continue
  # A legacy 'group' may name a representative *other* recording. It is
  # checked above as a family; only filename/URL identify this recording.
  if canonical_family({'path':row['prepared_path'],'sourceUrl':row['source_url']})in forbidden_families:continue
  if 'creativecommons.org/publicdomain/zero/1.0'not in row['license_url']:continue
  eligible.append(row)
 random.Random(2026102133).shuffle(eligible);picked=[];seen=set()
 for row in [r for r in eligible if r['kind']=='real_trackpad']+[r for r in eligible if r['kind']=='real_mouse']:
  if row['kind']=='real_mouse'and row['group']in seen:continue
  if row['kind']=='real_mouse'and sum(r['kind']=='real_mouse'for r in picked)>=64:continue
  path=Path(row['prepared_path']);digest=sha(path)
  if digest!=row['prepared_sha256']or digest in hashes:continue
  picked.append(row);seen.add(row['group'])
 if sum(r['kind']=='real_trackpad'for r in picked)!=3 or sum(r['kind']=='real_mouse'for r in picked)!=64:
  raise ValueError('Independent source coverage insufficient after canonical family exclusion: trackpad='+str(sum(r['kind']=='real_trackpad'for r in picked))+', mouse='+str(sum(r['kind']=='real_mouse'for r in picked))+'. Historical extension requires3/64; acquire independent recordings before rebuilding it.')
 extra=[{'path':r['prepared_path'],'sha256':r['prepared_sha256'],'kind':r['kind'],'sourceId':r['group'],'sourceUrl':r['source_url'],'licenseUrl':r['license_url'],'split':r['split'],'domain':'curated-mouse'}for r in picked]
 result={**sources,'noise':sources['noise']+extra,'coverageExtension':{'manifestSha256':sha(manifest),'files':len(extra),'recordedSourceGroups':len(seen),'trackpadFiles':3,'trackpadGroups':len({r['group']for r in picked if r['kind']=='real_trackpad'}),'mouseFiles':64,'excludedAliases':sorted(forbidden),'excludedGroups':sorted(groups),'boundary':'Declared CC0 train records, current hashes verified. Exclude known test and reserved names plus Freesound URL/ESC aliases. Recorded groups are not proven distinct devices. Original v54 exposure unknown.'}}
 return result
