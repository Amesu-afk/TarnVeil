import unittest
import torch

from erb_core_model import ErbCoreCRN
from erb_phase_context_model import ErbPhaseContextCRN


class PhaseContracts(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(2)
        torch.manual_seed(2026102453)
        self.base = ErbCoreCRN().eval()
        with torch.no_grad():
            self.base.band_head.weight[:2].normal_(0, .01)
            self.base.fine_head[-1].weight.normal_(0, .01)
        self.model = ErbPhaseContextCRN().eval()
        self.model.load_base_state(self.base.state_dict())

    def test_initial_transfer_preserves_function_exactly(self):
        x = torch.randn(1, 60, 257, 2) * .02
        with torch.no_grad():
            self.assertTrue(torch.equal(self.base(x)[0], self.model(x)[0]))
        self.assertEqual(sum(p.numel() for p in self.model.parameters()) -
                         sum(p.numel() for p in self.base.parameters()), 146)

    def test_phase_context_is_causal_and_streaming(self):
        with torch.no_grad():
            self.model.fine_head.phase[-1].weight.normal_(0, .005)
        x = torch.randn(1, 40, 257, 2) * .02
        altered = x.clone()
        altered[:, 20:] *= -3
        with torch.no_grad():
            whole = self.model(x)[0]
            self.assertTrue(torch.equal(whole[:, :20], self.model(altered)[0][:, :20]))
            pieces, state = [], None
            for i in range(40):
                output, state = self.model(x[:, i:i + 1], state)
                pieces.append(output)
            torch.testing.assert_close(torch.cat(pieces, 1), whole, atol=1e-7, rtol=1e-5)

    def test_zero_output_after_voice_and_finite_new_head_gradients(self):
        x = torch.randn(1, 40, 257, 2) * .02
        self.model(x)[0].square().mean().backward()
        self.assertTrue(torch.isfinite(self.model.fine_head.phase[-1].weight.grad).all())
        self.assertGreater(float(self.model.fine_head.phase[-1].weight.grad.abs().sum()), 0)
        with torch.no_grad():
            self.model.fine_head.phase[-1].weight.normal_(0, .005)
            _, state = self.model(x)
            self.assertFalse(self.model(torch.zeros_like(x), state)[0].count_nonzero())


if __name__ == '__main__':
    unittest.main()
