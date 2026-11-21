import unittest
import torch

from erb_expanded_training import event_waveform_loss


class EventNormalizationContracts(unittest.TestCase):
    def test_noise_normalization_scores_same_residual_fraction_at_different_levels(self):
        torch.manual_seed(2455)
        speech = torch.randn(2, 4800) * .03
        noise = torch.zeros_like(speech)
        noise[:, 2000:2048] = torch.randn(2, 48) * .01
        event = torch.zeros_like(speech)
        event[:, 1800:2400] = 1
        loud = event_waveform_loss(noise, noise, speech, event, 'noise-normalized')
        quiet = event_waveform_loss(noise * .01, noise * .01, speech, event, 'noise-normalized')
        torch.testing.assert_close(loud, quiet, atol=1e-6, rtol=0)
        self.assertAlmostEqual(float(loud), float(torch.log(torch.tensor(2.))), places=6)
        old_loud = event_waveform_loss(noise, noise, speech, event)
        old_quiet = event_waveform_loss(noise * .01, noise * .01, speech, event)
        self.assertGreater(float(old_loud), 1000 * float(old_quiet))

    def test_empty_event_and_silent_reference_have_finite_zero_gradient(self):
        zero = torch.zeros(2, 4800, requires_grad=True)
        loss = event_waveform_loss(zero, torch.zeros_like(zero), torch.zeros_like(zero),
                                   torch.zeros_like(zero), 'noise-normalized')
        loss.backward()
        self.assertEqual(float(loss.detach()), 0)
        self.assertTrue(torch.isfinite(zero.grad).all())

    def test_voice_deletion_is_penalized_for_a_weak_click(self):
        speech = torch.ones(1, 4800) * .03
        noise = torch.zeros_like(speech)
        noise[:, 2200:2210] = .001
        event = torch.zeros_like(speech)
        event[:, 2000:2400] = 1
        passthrough = event_waveform_loss(noise, noise, speech, event, 'noise-normalized')
        deleted_speech = event_waveform_loss(-speech, noise, speech, event, 'noise-normalized')
        self.assertGreater(float(deleted_speech), float(passthrough))


if __name__ == '__main__':
    unittest.main()
