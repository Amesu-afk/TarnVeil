import unittest
import torch
from wave_reconstruction_model import HOP,FUTURE,WINDOW,TARGET_START,MAX_LOOKAHEAD
from wave_reconstruction_current_model import CurrentBasisReconstruction

class CurrentBasisContract(unittest.TestCase):
    def setUp(self):torch.set_num_threads(2);torch.manual_seed(2026102338)
    def test_exact_target_aligned_copy_is_directly_representable(self):
        model=CurrentBasisReconstruction().eval();x=torch.randn(1,3,WINDOW);scale=torch.rand(1,HOP)
        with torch.no_grad():
            model.head.bias[8:]=torch.atanh(torch.tensor(.5))
            torch.testing.assert_close(model(x,scale),x[:,1,TARGET_START:TARGET_START+HOP]*scale,rtol=1e-6,atol=1e-6)
    def test_identity_and_zero_current_basis(self):
        model=CurrentBasisReconstruction().eval();x=torch.randn(1,3,WINDOW);scale=torch.ones(1,HOP)
        with torch.no_grad():
            self.assertFalse(model(x,scale).count_nonzero());model.head.weight.normal_(0,.1);model.head.bias.fill_(.2)
            self.assertFalse(model(torch.zeros_like(x),scale).count_nonzero())
            x[:,:,TARGET_START:TARGET_START+HOP]=0
            self.assertFalse(model(x,scale).count_nonzero())
    def test_future_and_window_contract(self):
        model=CurrentBasisReconstruction().eval();x=torch.randn(1,3,9600);at=4800
        with torch.no_grad():
            model.head.weight.normal_(0,.1);full=model.core(x)[:,at+FUTURE:at+FUTURE+HOP];window=x[:,:,at-TARGET_START:at-TARGET_START+WINDOW]
            torch.testing.assert_close(full,model.normalized_correction(window),rtol=1e-5,atol=2e-6)
            changed=window.clone();changed[:,:,TARGET_START+MAX_LOOKAHEAD+1:]*=-5
            torch.testing.assert_close(model.normalized_correction(window)[:,:8],model.normalized_correction(changed)[:,:8],rtol=0,atol=0)

if __name__=='__main__':unittest.main()
