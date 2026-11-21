import unittest
import numpy as np
from real_audio_metrics import describe_output


class RealAudioMetricContracts(unittest.TestCase):
    def test_identity_and_attenuation_are_described_without_a_quality_claim(self):
        x=np.random.default_rng(4).normal(0,.02,9600)
        same=describe_output(x,x);half=describe_output(x,x*.5)
        self.assertAlmostEqual(same['levelChangeVsRawDb'],0)
        self.assertAlmostEqual(same['projectionOnRawDb'],0)
        self.assertAlmostEqual(half['levelChangeVsRawDb'],-6.020599913)
        self.assertAlmostEqual(half['projectionOnRawDb'],-6.020599913)

    def test_zero_reference_is_explicitly_undefined(self):
        r=describe_output(np.zeros(9600),np.zeros(9600))
        self.assertTrue(r['exactZero'])
        self.assertIsNone(r['levelChangeVsRawDb'])
        self.assertIsNone(r['waveformDifferenceNmseDb'])
        self.assertIsNone(r['worstActive100msProjection'])

    def test_no_target_fitted_delay_or_polarity_hiding(self):
        x=np.random.default_rng(2).normal(0,.02,9600)
        shifted=describe_output(x,np.roll(x,100))
        flipped=describe_output(x,-x)
        self.assertGreater(shifted['waveformDifferenceNmseDb'],1)
        self.assertFalse(flipped['projectionPositive'])


if __name__=='__main__':unittest.main()
