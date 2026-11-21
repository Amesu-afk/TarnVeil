import unittest
import torch
from erb_recipe_losses import si_sdr_loss,speech_si_loss


class CleanSiContracts(unittest.TestCase):
    def fixture(self):
        t=torch.linspace(0,30,4800,dtype=torch.float64)
        target=t.sin()[None].repeat(6,1)
        target[[2,3,5]]=0
        wave=target+.03*t.cos()[None]
        return wave.detach().requires_grad_(),target

    def test_default_preserves_the_legacy_value_and_gradient_exactly(self):
        a,target=self.fixture();b=a.detach().clone().requires_grad_()
        old=si_sdr_loss(a,target);new=speech_si_loss(b,target,4,1)
        old.backward();new.backward()
        torch.testing.assert_close(old,new,rtol=0,atol=0)
        torch.testing.assert_close(a.grad,b.grad,rtol=0,atol=0)

    def test_removing_clean_si_keeps_each_mixture_gradient_and_valid_denominator(self):
        a,target=self.fixture();b=a.detach().clone().requires_grad_()
        old=si_sdr_loss(a,target);new=speech_si_loss(b,target,4,0)
        old.backward();new.backward()
        torch.testing.assert_close(a.grad[:4],b.grad[:4],rtol=1e-12,atol=1e-12)
        self.assertGreater(float(b.grad[:4].abs().sum()),0)
        self.assertEqual(float(b.grad[4:].abs().sum()),0)
        # Two valid mixture targets and one valid paired-clean target.
        torch.testing.assert_close(new,si_sdr_loss(b[:4],target[:4])*2/3,rtol=1e-12,atol=1e-12)

    def test_silent_or_constant_targets_have_finite_zero_loss_and_gradient(self):
        for value in [0.,.1]:
            wave=torch.randn(6,4800,dtype=torch.float64,requires_grad=True)
            target=torch.full_like(wave,value)
            loss=speech_si_loss(wave,target,4,0);loss.backward()
            self.assertEqual(float(loss.detach()),0)
            self.assertTrue(torch.isfinite(wave.grad).all())
            self.assertEqual(float(wave.grad.abs().sum()),0)


if __name__=='__main__':unittest.main()
