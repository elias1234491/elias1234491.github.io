# Zweites Netz: Welche Figur ist das? Vergleicht alle Figuren eines Bretts miteinander (höher, schlanker als die anderen).
import torch,torch.nn as nn,torch.nn.functional as F,numpy as np,glob,sys,time
S=64*96*3; GW=torch.tensor([.3,.59,.11]).view(1,3,1,1)
def load(k):
    X=[];Y=[];A=[]
    for f in sorted(glob.glob(f'pat2/{k}_*.y')):
        b=f[:-2]; X.append(np.fromfile(b+'.x',np.uint8).reshape(-1,96,64,3)); Y.append(np.fromfile(f,np.int8)); A.append(np.fromfile(b+'.a',np.float32).reshape(-1,4))
    X=torch.from_numpy(np.concatenate(X)); Y=torch.from_numpy(np.concatenate(Y)).long(); A=torch.from_numpy(np.concatenate(A)); g=A[:,3].long(); o=torch.argsort(g,stable=True); X,Y,A,g=X[o],Y[o],A[o],g[o]; _,c=torch.unique_consecutive(g,return_counts=True); return X,Y,A,torch.cumsum(c,0)-c,c
def norm(x,A): # x: 0..255. Drei Kanäle im Verhältnis zum Brett, einer im Verhältnis zur Figur selbst: So sind auch schwarze Figuren nicht nur schwarze Flecken
    a=((x-A[:,0,None,None,None])/A[:,1,None,None,None]).clamp(-3.5,3.5)/1.5; y=torch.log((x*GW.to(x)).sum(1,keepdim=True).clamp(min=0)+6); c=y[:,:,30:84,18:46]; m=c.mean((2,3),keepdim=True); s=c.std((2,3),keepdim=True); return torch.cat([a,((y-m)/(s+.08)).clamp(-3,3)/1.5],1)
def cb(a,b,k): return nn.Sequential(nn.Conv2d(a,b,3,k,1,bias=False),nn.BatchNorm2d(b),nn.ReLU(True))
class Kind(nn.Module):
    def __init__(s,c=(16,24,32,48,64,64,80),d=96):
        super().__init__(); s.f=nn.Sequential(cb(4,c[0],2),cb(c[0],c[1],1),cb(c[1],c[2],2),cb(c[2],c[3],1),cb(c[3],c[4],2),cb(c[4],c[5],1),cb(c[5],c[6],2)); s.a=nn.Linear(c[6]*24+2,d); s.n=nn.BatchNorm1d(d); s.h=nn.Linear(d,6); s.b=nn.Linear(d*3,96); s.c=nn.Linear(96,6); s.dr=nn.Dropout(.3)
    def feat(s,x,t,w): return F.relu(s.n(s.a(torch.cat([s.f(x).flatten(1),t[:,None],w[:,None]],1))))
    def rest(s,h,b,nb): # Mittel und Größtwert über alle Figuren desselben Bretts
        n=torch.zeros(nb).index_add_(0,b,torch.ones(len(b))).clamp(min=1); m=torch.zeros(nb,h.shape[1]).index_add_(0,b,h)/n[:,None]; q=torch.zeros(nb,h.shape[1]).scatter_reduce_(0,b[:,None].expand_as(h),h,'amax'); return s.c(F.relu(s.b(s.dr(torch.cat([h,m[b],q[b]],1)))))
    def forward(s,x,t,w,b,nb,both=False): h=s.feat(x,t,w); o=s.rest(h,b,nb); return (o,s.h(s.dr(h))) if both else o
    def warm(s,f): # mit dem Wissen des schnellen Netzes anfangen
        sd=torch.load(f); me=s.state_dict(); 
        for k,v in sd.items():
            if k.startswith('f.'): me[k]=torch.cat([v,torch.zeros_like(v[:,:1])],1) if k=='f.0.0.weight' else v
        s.load_state_dict(me)
def aug(X,A,b,nb):
    x=X.permute(0,3,1,2).float(); n=len(x); r=lambda *s:torch.rand(*s); B=A.clone(); v=lambda lo,hi:(lo+(hi-lo)*r(nb))[b]
    f=r(n)<.5; sc=v(.9,1.12)*(1+(r(n)-.5)*.05); an=(r(n)-.5)*.14; th=torch.zeros(n,2,3); th[:,0,0]=sc*torch.where(f,-1.,1.); th[:,1,1]=sc; th[:,0,1]=an*1.5; th[:,1,0]=-an/1.5; th[:,0,2]=(r(n)-.5)*.14; th[:,1,2]=(r(n)-.5)*.07+.6*(1-sc)*.6
    x=F.grid_sample(x,F.affine_grid(th,x.shape,align_corners=False),align_corners=False,padding_mode='border')
    y=lambda z:(z*GW).sum(1)
    e0=y(x).mean((1,2)); d0=y(x).std((1,2)); x=(x/255).clamp(0,1)**torch.exp((v(0,1)-.5)*.9)[:,None,None,None]; g=torch.exp((r(nb,3)[b]-.5)*.36); x=x*g[:,:,None,None]*torch.exp((v(0,1)-.5)*.5)[:,None,None,None]; l=y(x)[:,None]; x=l+(x-l)*(v(.1,1.2))[:,None,None,None]
    K=torch.tensor([.25,.5,.25]); K=(K[:,None]*K[None]).expand(3,1,3,3); u=r(nb)[b]
    for lim in (.62,.38,.2,.08):
        q=u<lim
        if q.any(): x[q]=F.conv2d(F.pad(x[q],(1,1,1,1),'replicate'),K,groups=3)
    x=x+torch.randn_like(x)*(v(0,1)**2*.07)[:,None,None,None]
    for i in torch.where(r(n)<.15)[0].tolist():
        h=int(10+r(1)*30); w=int(8+r(1)*22); a=int(r(1)*(96-h)); c=int(r(1)*(64-w)); x[i,:,a:a+h,c:c+w]=r(3,1,1)
    x=(x*255).clamp(0,255); e=y(x).mean((1,2)); d=y(x).std((1,2)); k=(d/(d0+4)).clamp(.2,3); B[:,0]=e+(A[:,0]-e0)*k+(torch.randn(nb)*5)[b]; B[:,1]=(A[:,1]*k*torch.exp((torch.randn(nb)*.12)[b])).clamp(8,120); return norm(x,B)
def idx(st,c,bs): return torch.cat([torch.arange(st[i],st[i]+c[i]) for i in bs]),torch.cat([torch.full((int(c[i]),),j) for j,i in enumerate(bs)])
white=lambda y:(y<7).float()
def score(net,X,Y,A,st,c,det=False):
    net.eval(); P=[]
    with torch.no_grad():
        for i in range(0,len(st),12):
            bs=list(range(i,min(len(st),i+12))); j,b=idx(st,c,bs); P.append(net(norm(X[j].permute(0,3,1,2).float(),A[j]),A[j,2],white(Y[j]),b,len(bs)))
    P=torch.cat(P); y=(Y-1)%6; p=P.argmax(1); ok=(p==y).float(); g=torch.repeat_interleave(torch.arange(len(c)),c); bad=torch.zeros(len(c)).index_add_(0,g,1-ok)
    if det: C=torch.zeros(6,6,dtype=int); C.index_put_((y,p),torch.ones(len(y),dtype=int),accumulate=True); print('     P    N    B    R    Q    K'); [print('PNBRQK'[i],C[i].tolist()) for i in range(6)]
    return f'Figur {ok.mean()*100:.2f}  falsch je Brett {bad.mean():.2f}  ganz richtig {(bad==0).float().mean()*100:.0f}%',P
if __name__=='__main__':
    EP=int(sys.argv[1]); out=sys.argv[2]; torch.set_num_threads(int(sys.argv[3])); N=int(sys.argv[4]); torch.manual_seed(2); D=[load('syn'),load('dop')]; T=load('red'); print('synthetisch',len(D[0][1]),'echt',len(D[1][1]),'Test',len(T[1]),flush=True)
    net=Kind(); print('Gewichte',sum(p.numel() for p in net.parameters())); 
    net.warm(sys.argv[5])
    BB=12; opt=torch.optim.AdamW(net.parameters(),2e-3,weight_decay=.03); sch=torch.optim.lr_scheduler.OneCycleLR(opt,3.5e-3,total_steps=EP*(N//BB)+1,pct_start=.12); ema={k:v.clone() for k,v in net.state_dict().items()}; step=0
    wk=torch.tensor([.55,1,1.15,1,1.25,1.1])
    for ep in range(EP):
        t=time.time(); net.train(); L=0; n=0
        for _ in range(N//BB):
            k=torch.rand(BB)<.45; xs=[];ys=[];As=[];bs=[];o=0
            for z in (0,1):
                m=int((k==bool(z)).sum()); 
                if not m: continue
                X,Y,A,st,c=D[z]; j,b=idx(st,c,torch.randint(len(st),(m,)).tolist()); xs.append(X[j]);ys.append(Y[j]);As.append(A[j]);bs.append(b+o);o+=m
            X=torch.cat(xs);Y=torch.cat(ys);A=torch.cat(As);b=torch.cat(bs)
            keep=torch.rand(len(b))<(.45+.55*torch.rand(BB))[b]; X,Y,A,b=X[keep],Y[keep],A[keep],b[keep]
            p,p1=net(aug(X,A,b,BB),A[:,2]+torch.randn(len(b))*.03,white(Y),b,BB,True); ce=lambda q:F.cross_entropy(q,(Y-1)%6,weight=wk,label_smoothing=.04); l=ce(p)+.4*ce(p1); opt.zero_grad(); l.backward(); nn.utils.clip_grad_norm_(net.parameters(),2); opt.step(); sch.step(); L+=l.item(); n+=1; step+=1; q=min(.996,step/(step+20))
            for a,v in net.state_dict().items(): ema[a]=v.clone() if not v.is_floating_point() else ema[a]*q+v*(1-q)
        e=Kind(); e.load_state_dict(ema); r,_=score(e,*T,ep==EP-1); print(ep,f'{L/n:.3f}',r,f'{time.time()-t:.0f}s',flush=True); torch.save(ema,out)
