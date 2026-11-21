import json
import numpy as np
from attack_metrics import event_attack, spectral_profile

rng = np.random.default_rng(44)
wave = rng.normal(0, .001, 24000)
wave[12000] += .1
before = event_attack(wave, [12000])[0]
quiet = event_attack(wave*.0316227766, [12000])[0]
assert all(abs(before[k]-quiet[k]) < 1e-9 for k in ['prominenceDB', 'crestDB', 'onsetSlew'])
assert before['prominenceDB'] > 35 and before['crestDB'] > 25
zero = event_attack(wave*0, [12000])[0]
assert zero['prominenceDB'] == zero['crestDB'] == zero['onsetSlew'] == 0
profile = spectral_profile(wave)
assert abs(sum(profile['bandShare'].values())-1) < 1e-9
assert len(event_attack(wave, [1,23999])) == 2
print(json.dumps({'passed': True, 'quietScaleInvariant': True, 'zeroSafe': True, 'boundarySafe': True,
                  'limitation': 'Speech attacks and clicks can have the same metrics'}))
