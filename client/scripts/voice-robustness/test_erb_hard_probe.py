import unittest
import numpy as np
import torch
from erb_fixed_learning import WEIGHTS
from erb_hard_probe import arm_weights,arm_loss,hard_pack,retention_summary,mixture_only_si
from erb_recipe_losses import si_sdr_loss


class HardProbeContracts(unittest.TestCase):
    def test_no_asym_changes_exactly_one_weight_and_event_only_is_explicit(self):
        a=arm_weights('control');b=arm_weights('no-asym');c=arm_weights('event-only')
        self.assertEqual(a,WEIGHTS)
        self.assertEqual([k for k in a if a[k]!=b[k]],['asym5'])
        self.assertEqual(b['asym5'],0)
        self.assertEqual([k for k,v in c.items()if v!=0],['eventWave'])
        values={k:torch.tensor(float(i+1),requires_grad=True)for i,k in enumerate(a)}
        arm_loss(values,'no-asym').backward()
        self.assertEqual(float(values['asym5'].grad),0)
        self.assertEqual(float(values['eventWave'].grad),.25)

    def test_duplicate_tracks_have_the_exact_same_target_and_real_noise(self):
        x=np.zeros((6,4800),dtype='float32');s=x.copy();n=np.zeros((4,4800),dtype='float32')
        s[2]=.02;n[2,2000:2010]=.03;x[:4]=s[:4]+n
        batch=hard_pack((x,s,n,n),2)
        for slot in range(4):
            np.testing.assert_array_equal(batch[0][slot],x[2])
            np.testing.assert_array_equal(batch[1][slot],s[2])
        np.testing.assert_array_equal(batch[0][4],s[2])
        np.testing.assert_array_equal(batch[0][5],n[2])

    def test_no_si_changes_only_the_si_coefficient(self):
        a=arm_weights('control');b=arm_weights('no-si')
        self.assertEqual([k for k in a if a[k]!=b[k]],['siSdr'])
        self.assertEqual(b['siSdr'],0)
        self.assertEqual(b['asym5'],1)

    def test_clean_si_removal_preserves_original_mixture_normalization(self):
        t=torch.linspace(0,30,4800)
        target=t.sin()[None].repeat(6,1)
        wave=(target+.03*t.cos()[None]).detach().requires_grad_()
        prediction=(wave,None,None,None,(wave.detach(),target,None,None))
        value=mixture_only_si(prediction)
        torch.testing.assert_close(value,.8*si_sdr_loss(wave[:4],target[:4]))
        value.backward()
        self.assertGreater(float(wave.grad[:4].abs().sum()),0)
        self.assertEqual(float(wave.grad[4:].abs().sum()),0)

    def test_forgetting_check_excludes_the_explicitly_optimized_ids(self):
        old=dict(rows=[dict(id=str(i),eventErrorGainVsRawDb=float(i))for i in range(4)])
        new=dict(rows=[dict(id='0',eventErrorGainVsRawDb=50),dict(id='1',eventErrorGainVsRawDb=50),
                      dict(id='2',eventErrorGainVsRawDb=1),dict(id='3',eventErrorGainVsRawDb=1)],
                 summary=dict(cleanPreservationPassed=False))
        r=retention_summary(old,new,['0','1'])
        self.assertEqual(r['otherMixtures'],2)
        self.assertAlmostEqual(r['pairedOtherEventMedianChangeDb'],-1.5)
        self.assertFalse(r['cleanPreservationPassed'])


if __name__=='__main__':unittest.main()
