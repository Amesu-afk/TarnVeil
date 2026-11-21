"""Source separation and one-time qualification bookkeeping;no model inference."""
import copy
import re


def digest(value):
    assert isinstance(value,str)and re.fullmatch('[0-9a-f]{64}',value),'Missing or invalid SHA256'
    return value


def identities(row,require_device=False):
    tokens={'content:'+digest(row['sha256'])}
    if row['kind']=='speech':
        assert row.get('speakerGroup'),'Speech requires a reviewed speaker identity'
        person=row['speakerGroup'].strip().lower()
        if re.fullmatch(r'p\d{3}',person):person='vctk:'+person
        tokens.add('speaker:'+person)
    else:
        assert row['kind']=='noise'and row.get('familyTokens'),'Noise requires recording-family aliases'
        tokens.update('noise-family:'+v.strip().lower()for v in row['familyTokens'])
        if require_device:
            assert row.get('deviceGroup'),'Unknown device identity cannot certify device-disjoint noise'
            tokens.add('device:'+row['deviceGroup'].strip().lower())
    return tokens


def validate_final_sources(known_sources,final_sources,history_reviewed=False,require_device=False,blocked_content_hashes=()):
    assert history_reviewed is True,'Historical exposure audit is not complete'
    assert final_sources,'Final source pack has not been prepared'
    blocked={'content:'+digest(v)for v in blocked_content_hashes}
    for row in known_sources:blocked.update(identities(row,require_device))
    for row in final_sources:
        assert row.get('provenanceReviewed')is True,'Unreviewed source provenance'
        overlap=identities(row,require_device)&blocked
        assert not overlap,'Final source overlaps training/development: '+str(sorted(overlap))
    return True


def expose_final_pack(state,candidate_sha,baseline_shas,protocol_sha):
    """Caller must persist the returned state BEFORE starting any inference."""
    assert state['status']=='sealed','Pack is absent or already exposed'
    assert state.get('sourcesVerified')is True and state.get('historyReviewed')is True
    assert digest(candidate_sha)==state['candidateSha256'],'Candidate was not frozen before opening'
    assert digest(protocol_sha)==state['protocolSha256'],'Evaluation protocol changed'
    assert sorted(digest(v)for v in baseline_shas)==sorted(state['baselineSha256s'])
    digest(state['sourceManifestSha256'])
    updated=copy.deepcopy(state)
    updated.update(status='exposed',qualificationOpenings=1,
        subsequentUse='development_or_regression_only',
        boundary='Exposure is marked before inference,including failed/interrupted evaluations. '
            'Reusing the pack for tuning invalidates any later claim of fresh qualification.')
    return updated
