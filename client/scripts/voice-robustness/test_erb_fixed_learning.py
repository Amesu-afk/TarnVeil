import unittest

import numpy as np

from erb_fixed_learning import alignment, make_batch, measure_pack


class FixedLearningContracts(unittest.TestCase):
    def test_passthrough_perfect_target_and_voice_deletion_are_distinguished(self):
        speech = np.ones((4,4800), dtype='float32')*.03
        noise = np.zeros_like(speech); noise[:,2200:2210]=.001
        batch = make_batch(speech,noise,0)
        scenes = [dict(id=str(i),family='mouse' if i<2 else 'keyboard',level='normal') for i in range(4)]
        raw, _ = measure_pack(batch[0],batch,scenes)
        perfect, _ = measure_pack(batch[1],batch,scenes)
        deleted, controls = measure_pack(np.zeros_like(batch[0]),batch,scenes)
        self.assertAlmostEqual(raw[0]['eventErrorGainVsRawDb'],0,places=4)
        self.assertGreater(perfect[0]['eventErrorGainVsRawDb'],100)
        self.assertLess(deleted[0]['eventErrorGainVsRawDb'],-20)
        self.assertAlmostEqual(controls['cleanNmseDb'],0)

    def test_controls_use_the_same_clean_and_noise_tracks(self):
        speech = np.arange(4*4800,dtype='float32').reshape(4,4800)/100000
        noise = np.ones_like(speech)*.001
        batch=make_batch(speech,noise,3)
        np.testing.assert_array_equal(batch[0][:4],speech+noise)
        np.testing.assert_array_equal(batch[0][4],speech[3])
        np.testing.assert_array_equal(batch[0][5],noise[3])
        np.testing.assert_array_equal(batch[1][5],np.zeros(4800))

    def test_gradient_conflict_zero_and_total_have_explicit_meanings(self):
        a=np.array([1.,2.]); b=-a
        result=alignment(dict(eventWave=a,opposed=b,zero=np.zeros(2),total=a+b))
        self.assertAlmostEqual(result['cosine']['eventWave']['opposed'],-1)
        self.assertIsNone(result['cosine']['zero']['eventWave'])
        self.assertIsNone(result['cosine']['total']['eventWave'])


if __name__ == '__main__':
    unittest.main()
