import copy
import unittest
from voice_eval_policy import validate_final_sources,expose_final_pack


class EvaluationPolicyContracts(unittest.TestCase):
    def speech(self,sha,speaker):return dict(kind='speech',sha256=sha*64,speakerGroup=speaker,provenanceReviewed=True)
    def noise(self,sha,families,device=None):return dict(kind='noise',sha256=sha*64,familyTokens=families,deviceGroup=device,provenanceReviewed=True)

    def test_different_crops_of_same_speaker_are_not_independent(self):
        with self.assertRaises(AssertionError):
            validate_final_sources([self.speech('a','vctk:p295')],[self.speech('b','vctk:p295')],True)

    def test_speaker_namespace_and_family_case_aliases_cannot_bypass_the_guard(self):
        with self.assertRaises(AssertionError):
            validate_final_sources([self.speech('a','vctk:p295')],[self.speech('b',' P295 ')],True)
        with self.assertRaises(AssertionError):
            validate_final_sources([self.noise('a',['freesound:1'])],[self.noise('b',['FREESOUND:1'])],True)

    def test_recording_aliases_and_duplicate_content_are_rejected(self):
        with self.assertRaises(AssertionError):
            validate_final_sources([self.noise('a',['freesound:123'])],[self.noise('b',['other-id','freesound:123'])],True)
        with self.assertRaises(AssertionError):
            validate_final_sources([self.speech('a','vctk:p225')],[self.speech('a','vctk:p295')],True)

    def test_unreviewed_history_or_devices_cannot_be_called_independent(self):
        with self.assertRaises(AssertionError):validate_final_sources([], [self.speech('a','p295')])
        with self.assertRaises(AssertionError):validate_final_sources([], [self.noise('a',['freesound:1'])],True,True)
        self.assertTrue(validate_final_sources([], [self.noise('a',['freesound:1'])],True))

    def test_renamed_private_or_previous_recording_is_still_blocked_by_content(self):
        with self.assertRaises(AssertionError):
            validate_final_sources([], [self.speech('a','new-name')],True,blocked_content_hashes=['a'*64])

    def state(self):
        return dict(status='sealed',sourcesVerified=True,historyReviewed=True,candidateSha256='a'*64,
            baselineSha256s=['b'*64],protocolSha256='c'*64,sourceManifestSha256='d'*64)

    def test_qualification_is_one_time_and_bound_to_frozen_models_and_protocol(self):
        state=self.state();opened=expose_final_pack(state,'a'*64,['b'*64],'c'*64)
        self.assertEqual(state['status'],'sealed')
        self.assertEqual(opened['status'],'exposed')
        with self.assertRaises(AssertionError):expose_final_pack(opened,'a'*64,['b'*64],'c'*64)
        with self.assertRaises(AssertionError):expose_final_pack(state,'e'*64,['b'*64],'c'*64)
        with self.assertRaises(AssertionError):expose_final_pack(state,'a'*64,['b'*64],'e'*64)

    def test_a_not_prepared_pack_is_blocked(self):
        with self.assertRaises(AssertionError):
            expose_final_pack(dict(status='not_prepared'),'a'*64,['b'*64],'c'*64)


if __name__=='__main__':unittest.main()
