import unittest

from erb_evaluation_contracts import select_listening_examples, validate_final_only_holdout


class EvaluationContracts(unittest.TestCase):
    def test_holdout_rejects_intermediate_or_unfinished_candidates(self):
        plan = dict(optimizerSteps=2000, heldoutFinalTrainingMarkers=['a','b'])
        result = dict(complete=True, optimizerSteps=2000, checkpoint='weights', checkpointSha256='ok')
        with self.assertRaises(AssertionError):
            validate_final_only_holdout(plan, 1000, lambda p:result, lambda p:'ok')
        with self.assertRaises(AssertionError):
            validate_final_only_holdout(plan, 2000, lambda p:dict(result,complete=p=='a'), lambda p:'ok')
        validate_final_only_holdout(plan, 2000, lambda p:result, lambda p:'ok')
        with self.assertRaises(AssertionError):
            validate_final_only_holdout(plan, 2000, lambda p:result, lambda p:'changed')

    def test_listening_selection_covers_both_noise_families_and_levels(self):
        rows = [dict(id=f'{family}/{level}/{i}',kind='mixture',family=family,voiceDbfs=level,
                     eventErrorGainVsRawDb=i) for family in ['mouse','keyboard'] for level in [-24,-42]
                for i in [-1,1]]
        selected = select_listening_examples(rows,['mouse','keyboard'])
        self.assertEqual(len(selected),8)
        self.assertEqual(len({name for name,ident in selected}),8)
        self.assertEqual(len(select_listening_examples(rows,['keyboard'])),4)
        with self.assertRaises(ValueError):
            select_listening_examples([],['keyboard'])


if __name__ == '__main__':
    unittest.main()
