import unittest
import torch
from slowfast_waveform_model import SlowFastWaveform

class SlowFastWindowContract(unittest.TestCase):
    def test_finite_history_window_matches_whole_fast_branch(self):
        torch.set_num_threads(2);torch.manual_seed(2026102405)
        model=SlowFastWaveform(width=32).eval()
        raw=torch.randn(1,48000)*.02;slow=torch.randn(1,100,512)
        with torch.no_grad():
            model.head.weight.normal_(0,.02)
            model.analysis.weight.add_(torch.randn_like(model.analysis.weight)*.0001)
            model.synthesis.weight.add_(torch.randn_like(model.synthesis.weight)*.0001)
            whole=model(raw,slow)
            #2*(1+2+4+8+16+32+64)=254ms, plus analysis/context boundaries.
            start,at,end=10560,24000,24960
            window=model(raw[:,start:end],slow[:,start//480:end//480])
        torch.testing.assert_close(whole[:,at:at+480],window[:,at-start:at-start+480],rtol=1e-5,atol=2e-7)

if __name__=='__main__':unittest.main()
