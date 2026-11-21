"""Enforce one changed experimental variable;artifact paths live outside plans."""
import copy


def validate_lr_pair(low, high):
    a,b=copy.deepcopy(low),copy.deepcopy(high)
    assert a.pop('constantLearningRate') == 2e-5
    assert b.pop('constantLearningRate') == 1e-4
    assert a['optimizer'].pop('learningRate') == 2e-5
    assert b['optimizer'].pop('learningRate') == 1e-4
    assert a == b, 'Learning-rate plans differ in another field'
    assert low['eventLossKind'] == 'noise-normalized'
    assert not low['phaseAdapterOnly'] and low['contextTraining']


def tensor_tree_equal(a,b):
    import torch
    if isinstance(a,torch.Tensor):
        return isinstance(b,torch.Tensor) and torch.equal(a,b)
    if isinstance(a,dict):
        return a.keys()==b.keys() and all(tensor_tree_equal(a[k],b[k])for k in a)
    if isinstance(a,(list,tuple)):
        return len(a)==len(b)and all(tensor_tree_equal(x,y)for x,y in zip(a,b))
    return a==b
