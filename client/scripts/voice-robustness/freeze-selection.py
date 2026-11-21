"""Record the selected research baseline before the final added-speaker check."""
import argparse,hashlib,json,datetime
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--output',required=True);a=p.parse_args();out=Path(a.output).resolve();root=Path(__file__).resolve().parents[3]
path=out/'selected-profile.json'
if path.exists():raise RuntimeError('Selection is already frozen')
digest=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
value={'createdUtc':datetime.datetime.now(datetime.timezone.utc).isoformat(),'status':'research-only-not-promoted','selectedEcho':'linear-reference-v3','echoSourceSha256':digest(root/'client/scripts/voice-robustness/linear-return-echo.ts'),'gateSha256':digest(root/'client/scripts/voice-robustness/reference-evidence.ts'),'smartnetCandidate':'V5, not promoted','smartnetCandidateSha256':digest(root/'output/playwright/smart-release-prep-2026-10-05/candidate.onnx'),'finalValidationSpeakers':['p238','p240','p241'],'checks':{'noEcho':'bit-exact at zero added sample delay','linearDoubleTalk':'at least 10 dB total-error improvement in each direct/room case','generalPromotion':'no known material regressions; codec, echo disappearance, click peaks and physical-call listening remain required'},'selectionBoundary':'Earlier added-speaker codec scenes were examined during variant selection; they are development evidence now. Final-validation speakers and outputs have not been evaluated for this selection.'}
path.write_text(json.dumps(value,indent=2),encoding='utf-8');print(json.dumps(value,indent=2))
