"""Past-only spectral context plus sample-local mechanical event scores."""
import torch
import torch.nn.functional as F


class CausalSpectralDetector(torch.nn.Module):
    def __init__(self,feature_channels,auxiliary_outputs,bands=32,hidden_size=48,local_channels=16,temporal_context=True):
        super().__init__()
        if any(type(x) is not int for x in [bands,hidden_size,local_channels]) or not 8<=bands<=64 or not 8<=hidden_size<=128 or not 4<=local_channels<=32 or type(temporal_context) is not bool:
            raise ValueError('Invalid spectral detector configuration')
        self.config={'bands':bands,'hidden_size':hidden_size,'local_channels':local_channels,'temporal_context':temporal_context}
        self.hidden_size=hidden_size;self.temporal_context=temporal_context
        edges=torch.linspace(0,257,bands+1).long();basis=torch.zeros(bands,257)
        for i in range(bands):basis[i,edges[i]:edges[i+1]]=1./int(edges[i+1]-edges[i])
        self.register_buffer('band_basis',basis)
        self.recurrent=torch.nn.GRU(bands*3+auxiliary_outputs,hidden_size,batch_first=True)
        self.context_projection=torch.nn.Linear(hidden_size,local_channels)
        self.local=torch.nn.Sequential(torch.nn.Conv1d(feature_channels,local_channels,9,padding=4),torch.nn.SiLU(),
            torch.nn.Conv1d(local_channels,local_channels,17,padding=128,dilation=16),torch.nn.SiLU())
        self.head=torch.nn.Conv1d(local_channels*2,1,5,padding=2)

    def forward(self,raw,base,gain,auxiliary,features,hidden):
        # All spectra and fine windows have already arrived for this hop.
        raw_power=raw.square().sum(-1)*gain.square()
        base_power=base.square().sum(-1)*gain.square()
        before=F.linear(raw_power,self.band_basis);after=F.linear(base_power,self.band_basis)
        log_before=torch.log(before+1e-7)/8.;log_after=torch.log(after+1e-7)/8.
        difference=(log_before-log_after).clamp(-4,4)
        probabilities=torch.sigmoid(auxiliary).repeat_interleave(2,dim=1)
        spectral=torch.cat((log_before,log_after,difference,probabilities),dim=-1)
        batch,frames=spectral.shape[:2]
        if self.temporal_context:
            sequence,carried=self.recurrent(spectral,hidden)
        else:
            # Same network/parameters; remove only cross-frame memory.
            sequence,state=self.recurrent(spectral.reshape(batch*frames,1,-1),torch.zeros(1,batch*frames,self.hidden_size,device=spectral.device,dtype=spectral.dtype))
            sequence=sequence.reshape(batch,frames,self.hidden_size)
            carried=state.reshape(1,batch,frames,self.hidden_size)[:,:,-1]
        context=torch.tanh(self.context_projection(sequence)).reshape(batch*frames,-1,1).expand(-1,-1,512)
        local=self.local(features.reshape(batch*frames,features.shape[2],512))
        logits=self.head(torch.cat((local,context),dim=1)).reshape(batch,frames,512)
        return logits,carried
