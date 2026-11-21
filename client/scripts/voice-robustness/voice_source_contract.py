"""Conservative recording/family keys shared by new public-data experiments."""
import re
from pathlib import PureWindowsPath

def source_text(row):
    if isinstance(row,str):return row
    return ' '.join(str(row.get(k,''))for k in ['path','sourceId','sourceUrl','prepared_path','source_url','group'])

def recording_aliases(row):
    text=source_text(row).lower();found=set()
    for pattern in [r'freesound(?:_validated)?[_/](\d+)',r'/sounds/(\d+)',r'(?:esc50_)?[1-5]-(\d+)-[a-z]-\d+',r'(?:esc50_)?fs(\d+)']:
        found.update('freesound:'+m[1]for m in re.finditer(pattern,text))
    for pattern in [r'bigsoundbank_(\d+)',r'-s(\d+)\.html',r'\bbb(\d+)\b']:
        found.update('bigsoundbank:'+m[1]for m in re.finditer(pattern,text))
    return found

def canonical_family(row):
    if isinstance(row,dict)and row.get('kind')in ['computer_keyboard','typing']and re.fullmatch(r'[A-Za-z0-9_-]{11}',row.get('sourceId','')):
        identity=row['sourceId']
        if PureWindowsPath(row['path']).stem!=identity:raise ValueError('AudioSet path/source ID conflict')
        return 'audioset:'+identity
    text=source_text(row).lower()
    # The named family must survive 'Pro', click type, URL and split differences.
    if 'bigsoundbank' in text and 'macbook' in text and ('trackpad'in text or'touchpad'in text):
        return 'bigsoundbank:macbook-trackpad'
    aliases=recording_aliases(row)
    if len(aliases)>1:raise ValueError('Conflicting recording identities: '+str(sorted(aliases)))
    if aliases:return next(iter(aliases))
    raise ValueError('Unrecognized recording identity: '+text)

def reject_overlap(training,evaluation):
    overlap={canonical_family(r)for r in training}&{canonical_family(r)for r in evaluation}
    if overlap:raise ValueError('Source-family overlap: '+str(sorted(overlap)))

