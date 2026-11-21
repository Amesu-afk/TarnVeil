import unittest
import torch
from erb_core_model import ErbCoreCRN
from erb_recipe_losses import si_sdr_loss,asymmetric_spectral,zero_energy,speech_level

class CoreContracts(unittest.TestCase):
    def setUp(self):torch.set_num_threads(2);torch.manual_seed(2026102411);self.model=ErbCoreCRN().eval()
    def activate(self):
        with torch.no_grad():self.model.band_head.weight[:2].normal_(0,.01);self.model.fine_head[-1].weight.normal_(0,.01)
    def test_heavy_core_never_processes_more_than64bands(self):
        seen=[];hooks=[layer.register_forward_pre_hook(lambda _m,args:seen.append(args[0].shape[2]))for layer in list(self.model.encoder)+list(self.model.decoder)]
        with torch.no_grad():self.model(torch.randn(1,20,257,2)*.02)
        for hook in hooks:hook.remove()
        self.assertLessEqual(max(seen),64)
        self.assertTrue(all(layer.kernel_size==(1,1)for layer in self.model.fine_head if isinstance(layer,torch.nn.Conv2d)))
    def test_initial_identity_and_zero_with_old_state(self):
        x=torch.randn(1,20,257,2)*.02
        with torch.no_grad():self.assertTrue(torch.equal(self.model(x)[0],x))
        self.activate()
        with torch.no_grad():
            _,state=self.model(x);self.assertFalse(self.model(torch.zeros_like(x),state)[0].count_nonzero())
    def test_streaming_and_causality(self):
        self.activate();x=torch.randn(1,30,257,2)*.02;future=x.clone();future[:,15:]*=-3
        with torch.no_grad():
            whole=self.model(x)[0];torch.testing.assert_close(whole[:,:15],self.model(future)[0][:,:15],rtol=0,atol=0)
            parts=[];state=None
            for i in range(30):y,state=self.model(x[:,i:i+1],state);parts.append(y)
            torch.testing.assert_close(whole,torch.cat(parts,1),rtol=1e-5,atol=1e-7)
    def test_asymmetry_is_five_not_twentyfive(self):
        target=torch.ones(1,2,3,2);power=target.square().sum(-1);reference=(power+1e-12).pow(.15)
        low=(reference-.1).pow(1/.3)/2**.5;high=(reference+.1).pow(1/.3)/2**.5
        lower=torch.stack([low,low],-1);higher=torch.stack([high,high],-1)
        ratio=asymmetric_spectral(lower,target,target)/asymmetric_spectral(higher,target,target)
        self.assertAlmostEqual(float(ratio),5,places=4)
    def test_si_sdr_silence_is_finite_and_level_control_sees_gain(self):
        x=torch.randn(2,4800)*.02
        self.assertAlmostEqual(float(si_sdr_loss(x,x)),float(si_sdr_loss(x*.25,x)),places=4)
        self.assertGreater(float(speech_level(x*.25,x)),0)
        z=torch.zeros_like(x,requires_grad=True);loss=si_sdr_loss(z,torch.zeros_like(z))+zero_energy(z,torch.zeros_like(z));loss.backward();self.assertTrue(torch.isfinite(loss));self.assertTrue(torch.isfinite(z.grad).all())
    def test_backward_on_silent_prefix(self):
        self.activate();x=torch.randn(1,30,257,2)*.02;x[:,:15]=0;self.model(x)[0].square().mean().backward()
        self.assertTrue(all(torch.isfinite(p.grad).all()for p in self.model.parameters()if p.grad is not None))

if __name__=='__main__':unittest.main()
