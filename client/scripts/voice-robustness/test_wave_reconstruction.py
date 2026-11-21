import unittest
import numpy as np
import torch
from wave_reconstruction_model import WaveReconstruction,waveform_features,feature_window,HOP,FUTURE,WINDOW,TARGET_START,MAX_LOOKAHEAD

class WaveContract(unittest.TestCase):
    def setUp(self):torch.set_num_threads(2);torch.manual_seed(2026102335)
    def test_initial_correction_is_exact_identity(self):
        model=WaveReconstruction().eval();x=torch.randn(2,3,WINDOW);s=torch.rand(2,HOP)
        with torch.no_grad():self.assertFalse(model(x,s).count_nonzero())
    def test_zero_stays_zero_even_with_nonzero_trained_head(self):
        model=WaveReconstruction().eval()
        with torch.no_grad():
            model.head.weight.normal_(0,.1)
            self.assertFalse(model(torch.zeros(1,3,WINDOW),torch.ones(1,HOP)).count_nonzero())
        self.assertFalse(any(p is not None for name,p in model.named_parameters()if name.endswith('bias')))
    def test_declared_future_bound(self):
        model=WaveReconstruction().eval();x=torch.randn(1,3,WINDOW);later=x.clone();later[:,:,TARGET_START+MAX_LOOKAHEAD+1:]*=-5
        with torch.no_grad():
            model.head.weight.normal_(0,.1)
            torch.testing.assert_close(model.normalized_correction(x)[:,:PACK],model.normalized_correction(later)[:,:PACK],rtol=0,atol=0)
    def test_window_matches_full_finite_context(self):
        model=WaveReconstruction().eval();x=torch.randn(1,3,9600);at=4800
        with torch.no_grad():
            model.head.weight.normal_(0,.1);full=model.core(x)[:,at+FUTURE:at+FUTURE+HOP]
            window=x[:,:,at-TARGET_START:at-TARGET_START+WINDOW]
            torch.testing.assert_close(full,model.normalized_correction(window),rtol=1e-5,atol=2e-6)
    def test_features_are_causal_and_zero_preserving(self):
        rng=np.random.default_rng(42);x=rng.normal(0,.02,10000).astype('float32');y=x*.5;a,scale=waveform_features(x,y)
        x[5000:]*=3;y[5000:]*=-2;b,_=waveform_features(x,y);np.testing.assert_array_equal(a[:,:5000],b[:,:5000])
        z,s=waveform_features(np.zeros(10000,dtype='float32'),np.zeros(10000,dtype='float32'));self.assertFalse(z.any());self.assertTrue(np.isfinite(s).all())
        w=feature_window(a,0);np.testing.assert_array_equal(w[:,:TARGET_START],0)

PACK=8
if __name__=='__main__':unittest.main()
