import unittest
import numpy as np
import torch

from erb_core_model import ErbCoreCRN
from erb_expanded_training import compact_history, context_prediction, objective, spectrum
from click_peak_loss import fine_synthesize


class ContextContracts(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(2)
        torch.manual_seed(2026102452)
        self.model = ErbCoreCRN().eval()
        rng = np.random.default_rng(2026102452)
        speech = rng.normal(0, .02, (4, 4800)).astype('float32')
        noise = rng.normal(0, .005, (4, 4800)).astype('float32')
        self.batch = (np.concatenate([speech + noise, speech[:1], noise[:1]]),
            np.concatenate([speech, speech[:1], np.zeros_like(noise[:1])]), noise, np.ones_like(noise))

    def test_zero_context_preserves_the_existing_objective(self):
        a, p = objective(self.model, self.batch, torch.device('cpu'))
        b, q = objective(self.model, self.batch, torch.device('cpu'),
            context=dict(samples=0, kind='zero'))
        self.assertTrue(torch.equal(a, b))
        self.assertTrue(torch.equal(p, q))

    def test_identity_matches_source_with_silence_and_noise_history(self):
        for kind in ['zero', 'noise']:
            wave = context_prediction(self.model, self.batch, torch.device('cpu'),
                context=dict(samples=2400, kind=kind, noisePeakDbfs=-45))[0]
            torch.testing.assert_close(wave, torch.from_numpy(self.batch[0]), atol=1e-7, rtol=0)

    def test_split_history_matches_whole_sequence(self):
        with torch.no_grad():
            self.model.band_head.weight[:2].normal_(0, .002)
        x = torch.from_numpy(self.batch[0])
        preceding = torch.zeros(6, 2400)
        raw = spectrum(torch.cat([preceding, x], -1), torch.hann_window(480))
        with torch.no_grad():
            whole = fine_synthesize(self.model(raw)[0])[:, 2704:2704 + x.shape[-1]]
            split = context_prediction(self.model, self.batch, torch.device('cpu'),
                context=dict(samples=2400, kind='zero'))[0]
        torch.testing.assert_close(split, whole, atol=1e-6, rtol=1e-5)

    def test_speech_history_is_real_input_and_has_finite_gradients(self):
        with torch.no_grad():
            self.model.band_head.weight[:2].normal_(0, .002)
        context = dict(samples=7200, kind='speech', previousBatch=self.batch)
        loss, _ = objective(self.model, self.batch, torch.device('cpu'), context=context)
        loss.backward()
        self.assertTrue(torch.isfinite(loss))
        self.assertTrue(all(torch.isfinite(p.grad).all() for p in self.model.parameters() if p.grad is not None))
        self.assertGreater(float(self.model.memory.weight_ih_l0.grad.abs().sum()), 0)

    def test_speech_history_matches_whole_stream_across_the_boundary(self):
        with torch.no_grad():
            self.model.band_head.weight[:2].normal_(0, .002)
        x = torch.from_numpy(self.batch[0])
        previous = torch.nn.functional.pad(x, (2400, 0))
        raw = spectrum(torch.cat([previous, x], -1), torch.hann_window(480))
        with torch.no_grad():
            expected = fine_synthesize(self.model(raw)[0])[:, 7504:7504 + x.shape[-1]]
            actual = context_prediction(self.model, self.batch, torch.device('cpu'),
                context=dict(samples=7200, kind='speech', previousBatch=self.batch))[0]
        torch.testing.assert_close(actual, expected, atol=1e-6, rtol=1e-5)

    def test_compact_history_keeps_values_without_retaining_the_full_prefix(self):
        full = torch.randn(2, 8, 1000)
        history = {'conv': {'first': full[..., -2:]}}
        compact = compact_history(history)
        self.assertTrue(torch.equal(history['conv']['first'], compact['conv']['first']))
        item = compact['conv']['first']
        self.assertEqual(item.untyped_storage().nbytes(), item.numel()*item.element_size())
        self.assertLess(item.untyped_storage().nbytes(), full.untyped_storage().nbytes())

    def test_suffix_only_synthesis_preserves_detached_history_gradients(self):
        with torch.no_grad():
            self.model.band_head.weight[:2].normal_(0, .002)
        x = torch.from_numpy(self.batch[0])
        full = spectrum(torch.nn.functional.pad(x, (2400,0)), torch.hann_window(480))
        with torch.no_grad():
            preceding, state = self.model(full[:, :10])
        current = self.model(full[:, 10:], state)[0]
        original = fine_synthesize(torch.cat([preceding,current],1))[:,2704:2704+x.shape[-1]]
        original_grads = torch.autograd.grad(original.square().mean(), list(self.model.parameters()))
        optimized = context_prediction(self.model,self.batch,torch.device('cpu'),
            context=dict(samples=2400,kind='zero'))[0]
        optimized_grads = torch.autograd.grad(optimized.square().mean(), list(self.model.parameters()))
        for first, second in zip(original_grads,optimized_grads):
            torch.testing.assert_close(first,second,rtol=1e-5,atol=1e-7)


if __name__ == '__main__':
    unittest.main()
