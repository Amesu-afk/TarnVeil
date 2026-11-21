import unittest
import torch
from wave_task_balance import balanced_task_gradients

class BalanceContract(unittest.TestCase):
    def test_loss_scale_cannot_dominate_other_direction(self):
        p=torch.zeros(2,dtype=torch.float64,requires_grad=True)
        norms=balanced_task_gradients([(p[0]-1).square(),10000*(p[1]-1).square()],[p])
        torch.testing.assert_close(p.grad,torch.tensor([-.5,-.5],dtype=torch.float64))
        self.assertEqual(float(norms[0]),2);self.assertEqual(float(norms[1]),20000)
        torch.testing.assert_close(p,torch.zeros_like(p))
    def test_zero_gradient_has_no_nan_or_artificial_update(self):
        p=torch.zeros(2,requires_grad=True)
        balanced_task_gradients([(p*0).sum(),p[0]],[p])
        torch.testing.assert_close(p.grad,torch.tensor([.5,0.]));self.assertTrue(torch.isfinite(p.grad).all())

if __name__=='__main__':unittest.main()
