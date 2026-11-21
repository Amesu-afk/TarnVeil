import unittest
import numpy as np

from erb_expanded_training import Sampler


class SpeakerSamplingContracts(unittest.TestCase):
    def sources(self):
        return dict(speech=[dict(speaker=k, seconds=n * 3600, sha256=k)
            for k, n in [('a', 1), ('b', 4), ('c', 9)]],
            noise=[dict(kind=k, family=k, sha256=k) for k in ['mouse', 'keyboard', 'general']])

    def test_square_root_duration_weights(self):
        sampler = Sampler(self.sources(), 1, speaker_sampling='sqrt-duration')
        np.testing.assert_allclose(sampler.speaker_probabilities, [1/6, 2/6, 3/6], rtol=0, atol=1e-15)

    def test_uniform_mode_keeps_old_choice_path_and_disabled_speakers_are_removed(self):
        sources = self.sources()
        sources['disabledSha256'] = ['b']
        sampler = Sampler(sources, 1)
        self.assertIsNone(sampler.speaker_probabilities)
        self.assertEqual(sampler.speaker_keys, ['a', 'c'])


if __name__ == '__main__':
    unittest.main()
