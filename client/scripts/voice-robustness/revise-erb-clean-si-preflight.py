"""Preserve the failed preflight assumption and refreeze before training starts."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json,sha
from erb_clean_si_contracts import validate_clean_si_pair


def main():
    p=argparse.ArgumentParser();p.add_argument('output',type=Path);args=p.parse_args();root=args.output
    assert not(root/'clean-si-ab-status.json').exists()and not(root/'clean-si-preflight.json').exists()
    protocol_path=root/'clean-si-ab-plan-before-training.json'
    protocol=json.loads(protocol_path.read_text(encoding='utf-8'))
    archive=root/'preflight-revision-1';archive.mkdir()
    shutil.copyfile(protocol_path,archive/protocol_path.name)
    old_hashes={};plans=[]
    for entry in protocol['branches']:
        branch=Path(entry['root']);plan_path=branch/'plan-before-training.json'
        assert not(branch/'checkpoint-last.pt').exists()and not(branch/'training-progress.json').exists()
        dest=archive/entry['name'];dest.mkdir()
        shutil.copyfile(plan_path,dest/'plan-before-training.json');shutil.copytree(branch/'source',dest/'source')
        old_hashes[entry['name']]=sha(plan_path)
        checker=branch/'source/check-erb-clean-si-ab.py'
        shutil.copyfile(Path(__file__).parent/checker.name,checker)
        plan=json.loads(plan_path.read_text(encoding='utf-8'))
        plan['sourceSha256'][checker.name]=sha(checker);plan['preflightRevision']=2
        save_json(plan_path,plan);entry['planSha256']=sha(plan_path);plans.append(plan)
    validate_clean_si_pair(*plans)
    protocol['preflightRevision']=2;save_json(protocol_path,protocol)
    save_json(root/'preflight-revision.json',dict(optimizerUpdatesBeforeRevision=0,
        oldBranchPlanHashes=old_hashes,oldCodeAndPlansPreserved=True,
        failedExpectation='Old paired-clean SI gradient was required to be nonzero on an arbitrary real clip. It was correctly zero at the existing60dB cap.',
        observedActualOldCleanGradientNorm=0.,observedActualNewCleanGradientNonzero=0,
        observedActualMixtureGradientMaxDifference=0.,
        repair='Keep strict zero-new-clean and unchanged-mixture checks. Add a separate controlled50dB perturbation to exercise nonzero old gradient. No objective,quality gates or training data changed.'))
    print(json.dumps(dict(revised=True,optimizerUpdates=0,originalFailurePreserved=True)),flush=True)


if __name__=='__main__':main()
