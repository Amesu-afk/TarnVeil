import unittest
import torch
from erb_banded_crn import ErbBandedCRN,FrameNorm,oracle_mask,complex_mask,erb_filters

class SpectralContracts(unittest.TestCase):
    def setUp(self):torch.set_num_threads(2);torch.manual_seed(2026102408);self.model=ErbBandedCRN().eval()
    def activate(self):
        with torch.no_grad():self.model.head.weight.normal_(0,.01);self.model.head.bias.normal_(0,.01)
    def test_erb_has_no_empty_bands_and_preserves_dc_nyquist(self):
        bank,centers=erb_filters();self.assertTrue((bank.sum(1)>0).all());self.assertEqual(int(centers[0]),0);self.assertEqual(int(centers[-1]),256);self.assertTrue((centers[1:]>centers[:-1]).all())
    def test_identity_at_initialization(self):
        x=torch.randn(1,20,257,2)*.02
        with torch.no_grad():self.assertTrue(torch.equal(self.model(x)[0],x))
    def test_exact_zero_with_old_recurrent_state(self):
        self.activate()
        with torch.no_grad():
            _,state=self.model(torch.randn(1,20,257,2)*.02)
            output,_=self.model(torch.zeros(1,10,257,2),state)
            self.assertFalse(output.count_nonzero())
    def test_future_frames_do_not_change_past(self):
        self.activate();x=torch.randn(1,30,257,2)*.02;y=x.clone();y[:,15:]*=-3
        with torch.no_grad():torch.testing.assert_close(self.model(x)[0][:,:15],self.model(y)[0][:,:15],rtol=0,atol=0)
    def test_one_frame_streaming_matches_whole_sequence(self):
        self.activate();x=torch.randn(1,30,257,2)*.02
        with torch.no_grad():
            whole=self.model(x)[0];state=None;parts=[]
            for at in range(30):y,state=self.model(x[:,at:at+1],state);parts.append(y)
            torch.testing.assert_close(whole,torch.cat(parts,1),rtol=1e-5,atol=1e-7)
    def test_frame_norm_never_reads_future(self):
        norm=FrameNorm(48);x=torch.randn(2,48,17,10);other=x.clone();other[:,:,:,5:]*=4
        torch.testing.assert_close(norm(x)[...,:5],norm(other)[...,:5],rtol=0,atol=0)
    def test_gradient_on_silent_prefix_is_finite(self):
        self.activate();x=torch.randn(1,30,257,2)*.02;x[:,:15]=0
        self.model(x)[0].square().mean().backward()
        self.assertTrue(all(torch.isfinite(p.grad).all()for p in self.model.parameters()if p.grad is not None))
    def test_complex_oracle_keeps_clean_and_reduces_mixed_error(self):
        x=torch.randn(1,20,257,2)*.02;s=x*.4
        target=oracle_mask(x,s);y=complex_mask(x,target)
        self.assertLess(float((y-s).square().mean()),float((x-s).square().mean())*.001)
        torch.testing.assert_close(complex_mask(x,oracle_mask(x,x)),x,rtol=1e-5,atol=1e-8)
        self.assertTrue(torch.isfinite(oracle_mask(torch.zeros_like(x),torch.zeros_like(x))).all())

if __name__=='__main__':unittest.main()
