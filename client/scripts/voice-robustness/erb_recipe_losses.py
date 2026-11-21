"""Explicit SI-SDR/asymmetric5 recipe with defined silence and level controls."""
import torch

def si_sdr_loss(estimate,target,maximum_db=60):
    estimate=estimate-estimate.mean(-1,keepdim=True);target=target-target.mean(-1,keepdim=True)
    power=target.square().sum(-1);valid=power>1e-12
    alpha=(estimate*target).sum(-1)/power.clamp_min(1e-12)
    projection=alpha[...,None]*target;residual=estimate-projection
    value=10*torch.log10((projection.square().sum(-1)+1e-12)/(residual.square().sum(-1)+1e-12))
    # Silence is handled by explicit output-energy loss, never by fake SI-SDR.
    return torch.where(valid,-value.clamp(-30,maximum_db)/20,torch.zeros_like(value)).sum()/valid.sum().clamp_min(1)


def speech_si_loss(estimate,target,mix_count,clean_weight=1.):
    """Optional paired-clean weighting,retaining the original valid-track denominator."""
    assert 0<=clean_weight<=1 and 0<mix_count<=len(target)
    if clean_weight==1:
        # Preserve the historical function and its exact reduction in controls.
        return si_sdr_loss(estimate,target)
    def count_valid(wave):
        centered=wave-wave.mean(-1,keepdim=True)
        return(centered.square().sum(-1)>1e-12).sum()
    mix_valid=count_valid(target[:mix_count]);clean_valid=count_valid(target[mix_count:])
    mixture=si_sdr_loss(estimate[:mix_count],target[:mix_count])
    clean=si_sdr_loss(estimate[mix_count:],target[mix_count:])
    return(mixture*mix_valid+clean_weight*clean*clean_valid)/(mix_valid+clean_valid).clamp_min(1)

def asymmetric_spectral(estimate,target,input_spectrum,weight=5.):
    predicted=(estimate.square().sum(-1)+1e-12).pow(.15);reference=(target.square().sum(-1)+1e-12).pow(.15)
    penalties=torch.where(predicted<reference,weight,1.)
    # Multiplier5 applies to the loss, not to the residual before squaring.
    error=(penalties*(predicted-reference).square()).mean((-1,-2))
    scale=(reference.square().mean((-1,-2))+.01*(input_spectrum.square().sum(-1)+1e-12).pow(.3).mean((-1,-2))).clamp_min(1e-12)
    return(error/scale).mean()

def zero_energy(estimate,input_wave):
    return torch.log1p(estimate.square().sum(-1)/(input_wave.square().sum(-1)+1e-12)).mean()

def speech_level(estimate,target):
    target_power=target.square().mean(-1);valid=target_power>1e-12
    ratio=(estimate.square().mean(-1)+1e-12)/(target_power+1e-12)
    return torch.where(valid,torch.log(ratio).square(),torch.zeros_like(ratio)).sum()/valid.sum().clamp_min(1)
