import unittest
import numpy as np
import torch
from voice_source_contract import canonical_family,reject_overlap
from voice_training_cases import compose,RATE
from safe_projection_loss import balanced_mask_loss,feasible_target,applied_gain,objectives

class SourceContract(unittest.TestCase):
    def test_trackpad_pro_alias_cannot_cross_split(self):
        a=dict(sourceId='bigsoundbank_macbook_pro_trackpad',path='train/bigsoundbank_1741_macbook_pro_trackpad_double_click.wav')
        b=dict(sourceId='bigsoundbank_1740_macbook_trackpad_simple_click',path='test/bigsoundbank_1740_macbook_trackpad_simple_click.wav')
        self.assertEqual(canonical_family(a),canonical_family(b))
        with self.assertRaises(ValueError):reject_overlap([a],[b])
    def test_esc_and_freesound_alias(self):
        self.assertEqual(canonical_family('esc50_3-170312-A-31.wav'),canonical_family('https://freesound.org/people/a/sounds/170312/'))
        self.assertEqual(canonical_family('esc50_fs170312'),canonical_family('freesound_170312'))
    def test_conflicting_metadata_fails_closed(self):
        with self.assertRaises(ValueError):canonical_family(dict(path='freesound_123.wav',sourceUrl='https://freesound.org/people/a/sounds/456/'))
    def test_different_sources_and_unknown(self):
        reject_overlap(['freesound_123'],['freesound_456'])
        with self.assertRaises(ValueError):canonical_family('untracked-mouse.wav')
    def test_audioset_namespace_preserves_case_and_checks_path(self):
        row=dict(kind='computer_keyboard',sourceId='QVZjG24OHHE',path='train/QVZjG24OHHE.wav')
        self.assertEqual(canonical_family(row),'audioset:QVZjG24OHHE')
        other=dict(kind='computer_keyboard',sourceId='qvzjg24ohhe',path='train/qvzjg24ohhe.wav')
        self.assertNotEqual(canonical_family(row),canonical_family(other))
        with self.assertRaises(ValueError):canonical_family({**row,'path':'train/wVoGBdh8f1Y.wav'})

class MixtureContract(unittest.TestCase):
    def test_voice_changes_without_moving_mouse(self):
        s=np.sin(np.arange(RATE)*.07).astype('float32')*.1;n=np.zeros(RATE,dtype='float32');n[12000:12020]=np.hanning(20)
        a,sa,na=compose(s,n,-24,-34,1);b,sb,nb=compose(s,n,-42,-34,1)
        np.testing.assert_array_equal(na,nb)
        np.testing.assert_allclose(sb,sa*10**(-18/20),atol=1e-8)
        np.testing.assert_allclose(a,sa+na,atol=0)
        self.assertFalse(a[:RATE].any());self.assertFalse(a[-RATE//2:].any())
    def test_mouse_changes_without_moving_voice(self):
        s=np.ones(RATE,dtype='float32')*.1;n=np.ones(RATE,dtype='float32')*.01
        _,sa,na=compose(s,n,-42,-26,.1);_,sb,nb=compose(s,n,-42,-50,.1)
        np.testing.assert_array_equal(sa,sb)
        np.testing.assert_allclose(nb,na*10**(-24/20),atol=1e-9)

class SilenceContract(unittest.TestCase):
    def test_wrong_mask_on_exact_zero_has_a_training_gradient(self):
        logits=torch.full((1,2,257),4.,requires_grad=True);zero=torch.zeros(1,2,257,2)
        target,oracle=feasible_target(zero,zero,zero,torch.tensor([True]))
        loss=balanced_mask_loss(logits,target,zero).mean();loss.backward()
        self.assertGreater(float(loss.detach()),1)
        self.assertTrue(torch.all(logits.grad>0));self.assertFalse(oracle.count_nonzero())
    def test_identity_and_bounded_gain(self):
        torch.manual_seed(2);y=torch.randn(2,4,257,2)
        p,o=feasible_target(y,y,y,torch.tensor([True,True]));self.assertFalse(p.count_nonzero());self.assertTrue(torch.equal(o,y))
        g=applied_gain(torch.tensor([-100.,-4.,0.,100.]));self.assertEqual(float(g[1]),1);self.assertGreaterEqual(float(g.min()),.5);self.assertLessEqual(float(g.max()),1)
    def test_projection_target_matches_the_applied_dead_zone(self):
        y=torch.zeros(1,2,257,2);y[...,0]=1;goal=y*.75
        p,oracle=feasible_target(y,goal,y,torch.tensor([False]))
        logits=torch.logit(p);actual=y*applied_gain(logits)[...,None]
        torch.testing.assert_close(actual,oracle);torch.testing.assert_close(oracle,goal)
    def test_full_objective_still_trains_a_wrong_mask_on_zero(self):
        logits=torch.full((1,2,257),4.,requires_grad=True);zero=torch.zeros(1,2,257,2)
        loss,_,_,_=objectives(logits,zero,zero,zero,torch.tensor([True]));loss.mean().backward()
        self.assertTrue(torch.isfinite(loss).all());self.assertTrue(torch.all(logits.grad>0))

if __name__=='__main__':unittest.main()
