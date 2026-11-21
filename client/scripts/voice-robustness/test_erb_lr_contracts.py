import copy
import unittest
from erb_lr_contracts import validate_lr_pair


class LearningRateContracts(unittest.TestCase):
    def setUp(self):
        self.low=dict(constantLearningRate=2e-5,optimizer=dict(learningRate=2e-5),
            seed=42,eventLossKind='noise-normalized',phaseAdapterOnly=False,contextTraining=True)
        self.high=copy.deepcopy(self.low)
        self.high['constantLearningRate']=self.high['optimizer']['learningRate']=1e-4

    def test_only_learning_rate_changes(self):
        validate_lr_pair(self.low,self.high)

    def test_hidden_training_changes_are_rejected(self):
        for key,value in [('seed',43),('eventLossKind','speech-scaled'),('contextTraining',False)]:
            with self.subTest(key=key),self.assertRaises(AssertionError):
                validate_lr_pair(self.low,dict(self.high,**{key:value}))

    def test_optimizer_rate_must_match_the_actual_training_rate(self):
        bad=copy.deepcopy(self.high);bad['optimizer']['learningRate']=2e-5
        with self.assertRaises(AssertionError):validate_lr_pair(self.low,bad)


if __name__=='__main__':unittest.main()
