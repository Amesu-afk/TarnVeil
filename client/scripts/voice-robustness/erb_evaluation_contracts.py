"""Pure checks for final-only speaker holdout and matched listening selection."""


def validate_final_only_holdout(plan, step, read_json, hash_file):
    assert step == plan['optimizerSteps'], 'Holdout requires the final candidate'
    markers = plan['heldoutFinalTrainingMarkers']
    assert len(markers) == 2
    for path in markers:
        result = read_json(path)
        assert result['complete'] and result['optimizerSteps'] == plan['optimizerSteps']
        assert hash_file(result['checkpoint']) == result['checkpointSha256'], 'Final candidate changed'


def select_listening_examples(rows, families):
    selected = []
    for family in families:
        for level in [-24, -42]:
            part = sorted([r for r in rows if r['kind'] == 'mixture' and r['voiceDbfs'] == level
                           and r['family'] == family], key=lambda r: r['eventErrorGainVsRawDb'])
            if not part:
                raise ValueError(f'No listening cases for {family}/{level}')
            selected += [(f'{family}-{level}-median', part[len(part)//2]['id']),
                         (f'{family}-{level}-worst', part[0]['id'])]
    return selected
