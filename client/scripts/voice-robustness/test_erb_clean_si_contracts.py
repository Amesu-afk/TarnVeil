import copy
import unittest
from erb_clean_si_contracts import validate_clean_si_pair


class CleanSiPairContracts(unittest.TestCase):
    def setUp(self):
        self.a=dict(siCleanWeight=1,constantLearningRate=2e-5,eventLossKind='noise-normalized',
            contextTraining=True,phaseAdapterOnly=False,seed=42)
        self.b=dict(self.a,siCleanWeight=0)

    def test_only_clean_si_weight_changes(self):validate_clean_si_pair(self.a,self.b)

    def test_changed_sampling_loss_or_optimizer_setting_is_rejected(self):
        for key,value in [('seed',43),('constantLearningRate',1e-4),('eventLossKind','speech-scaled')]:
            with self.subTest(key=key),self.assertRaises(AssertionError):
                validate_clean_si_pair(self.a,dict(self.b,**{key:value}))

    def test_frozen_architecture_or_context_change_is_rejected(self):
        for key in ['contextTraining','phaseAdapterOnly']:
            value=not self.b[key]
            with self.subTest(key=key),self.assertRaises(AssertionError):
                validate_clean_si_pair(self.a,dict(self.b,**{key:value}))


if __name__=='__main__':unittest.main()
