"""One-variable paired-clean SI comparison;all other training settings match."""
import copy


def validate_clean_si_pair(control,changed):
    a,b=copy.deepcopy(control),copy.deepcopy(changed)
    assert a.pop('siCleanWeight')==1
    assert b.pop('siCleanWeight')==0
    assert a==b,'Another setting differs besides paired-clean SI weight'
    assert control['constantLearningRate']==2e-5
    assert control['eventLossKind']=='noise-normalized'
    assert control['contextTraining']and not control['phaseAdapterOnly']
