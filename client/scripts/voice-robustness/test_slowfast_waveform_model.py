import unittest
import torch
from slowfast_waveform_model import SlowFastWaveform,STRIDE,BANK,PAD,MAX_FUTURE

class SlowFastContracts(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(2);torch.manual_seed(2026102404)
        self.model=SlowFastWaveform(width=32).eval()
    def test_initial_output_is_exact_raw_identity(self):
        x=torch.randn(2,4800)*.02;c=torch.randn(2,10,512)
        with torch.no_grad():self.assertTrue(torch.equal(x,self.model(x,c)))
    def test_zero_stays_zero_with_nonzero_head_and_old_context(self):
        with torch.no_grad():
            self.model.head.weight.normal_(0,.1);self.model.head.bias.normal_(0,.1)
            y=self.model(torch.zeros(1,4800),torch.randn(1,10,512))
            self.assertFalse(y.count_nonzero())
    def test_filterbank_represents_arbitrary_waveform(self):
        x=torch.randn(1,4800)*.02
        with torch.no_grad():
            coefficients,_=self.model.encode(x);y=self.model.synthesize(coefficients,len(x[0]))
            torch.testing.assert_close(y,x,rtol=1e-5,atol=1e-7)
    def test_slow_context_never_uses_unfinished_hop(self):
        a=torch.zeros(1,10,512);b=a.clone();b[:,3:]=5
        with torch.no_grad():
            x=self.model.aligned_context(a,103);y=self.model.aligned_context(b,103)
            self.assertTrue(torch.equal(x[:,:,:39],y[:,:,:39]))
            self.assertFalse(torch.equal(x[:,:,39:],y[:,:,39:]))
    def test_declared_future_bound_includes_analysis_and_synthesis(self):
        x=torch.randn(1,9600)*.02;c=torch.randn(1,20,512);at=4800
        changed=x.clone();changed[:,at+MAX_FUTURE+1:]*=-3
        # Completed slow contexts available after that boundary may change too.
        other=c.clone();other[:,(at+MAX_FUTURE+1)//480:]*=-2
        with torch.no_grad():
            self.model.head.weight.normal_(0,.01)
            a=self.model(x,c);b=self.model(changed,other)
            torch.testing.assert_close(a[:,:at+1],b[:,:at+1],rtol=0,atol=0)
    def test_context_and_learned_bank_receive_gradients_after_neutral_start(self):
        with torch.no_grad():self.model.head.weight.normal_(0,.01)
        x=torch.randn(1,4800)*.02;c=torch.randn(1,10,512,requires_grad=True)
        self.model(x,c).square().mean().backward()
        for tensor in [c.grad,self.model.analysis.weight.grad,self.model.synthesis.weight.grad]:
            self.assertTrue(torch.isfinite(tensor).all());self.assertGreater(float(tensor.abs().sum()),0)
        self.assertLess(float(self.model.bank_regularizer().detach()),1e-8)
    def test_backward_through_exact_silence_prefix_is_finite(self):
        x=torch.randn(1,4800)*.02;x[:,:2400]=0
        with torch.no_grad():self.model.head.weight.normal_(0,.01)
        self.model(x,torch.zeros(1,10,512)).square().mean().backward()
        self.assertTrue(all(torch.isfinite(p.grad).all()for p in self.model.parameters()if p.grad is not None))

if __name__=='__main__':unittest.main()
