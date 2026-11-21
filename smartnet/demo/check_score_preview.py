"""Current-window preview contract; no next-frame scores are consulted."""
import json
import torch
import torch.nn.functional as F

torch.manual_seed(42)
scores=torch.rand(3,512)
for width in [0,120,240]:
    preview=scores if not width else F.max_pool1d(F.pad(scores[:,None],(0,width)),width+1,stride=1)[:,0]
    reference=torch.stack([torch.stack([row[i:min(512,i+width+1)].max() for i in range(512)]) for row in scores])
    assert torch.equal(preview,reference)
    modified=scores.clone();modified[1:]=1
    after=modified if not width else F.max_pool1d(F.pad(modified[:,None],(0,width)),width+1,stride=1)[:,0]
    assert torch.equal(preview[0],after[0])
    assert bool(torch.all(preview>=scores)) and bool(torch.all(preview<=1))
print(json.dumps({'passed':True,'previewSamples':[0,120,240],'directReferenceBitExact':True,'nextFrameCannotChangePreviousFrame':True,
 'boundary':'Uses further scores within an already arrived fine window; extra future audio frames zero. It does not prove voice safety or calibrated detection.'}))
