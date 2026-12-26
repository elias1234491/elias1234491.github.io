import torch,torch.nn as nn,torch.nn.functional as F,numpy as np,glob,sys,time,json
torch.set_num_threads(int(sys.argv[3]) if len(sys.argv)>3 else 4); torch.manual_seed(1); S=48*64*3
def load(k,part=None):
    X=[];Y=[];A=[]
    for f in sorted(glob.glob(f'pat/{k}_*.y')):
        b=f[:-2]; X.append(np.fromfile(b+'.x',np.uint8).reshape(-1,64,48,3)); Y.append(np.fromfile(f,np.int8)); A.append(np.fromfile(b+'.a',np.float32).reshape(-1,4))
    return torch.from_numpy(np.concatenate(X)),torch.from_numpy(np.concatenate(Y)).long(),torch.from_numpy(np.concatenate(A))
class Net(nn.Module):
    def __init__(s,c=(16,24,32,48,64,80),d=96):
        super().__init__(); cb=lambda a,b,k:nn.Sequential(nn.Conv2d(a,b,3,k,1,bias=False),nn.BatchNorm2d(b),nn.ReLU(True)); a,b,e,f,g,h=c
        s.f=nn.Sequential(cb(3,a,2),cb(a,b,1),cb(b,e,2),cb(e,f,1),cb(f,g,2),cb(g,g,1),cb(g,h,2)); s.a=nn.Linear(h*12+1,d); s.b=nn.Linear(d,14); s.dr=nn.Dropout(.3)
    def forward(s,x,t): x=s.f(x).flatten(1); return s.b(s.dr(F.relu(s.a(torch.cat([x,t[:,None]],1)))))
def prep(X,A): # Brett-Helligkeit herausrechnen
    return (((X.permute(0,3,1,2).float()-A[:,0,None,None,None])/A[:,1,None,None,None]).clamp(-3.5,3.5))/1.5
def aug(X,A):
    n=len(X); x=X.permute(0,3,1,2).float(); r=lambda *s:torch.rand(*s)
    m=r(n)<.5; x[m]=x[m].flip(3)
    # Licht: Farbe, Helligkeit, Kontrast, Gamma, Verlauf, Unschärfe, Rauschen, Kompression
    x=x/255; x=x.clamp(0,1)**torch.exp((r(n,1,1,1)-.5)*.9); g=torch.exp((r(n,3,1,1)-.5)*.36); x=x*g*torch.exp((r(n,1,1,1)-.5)*.5)
    s=r(n,1,1,1)*1.1; y=(x*torch.tensor([.3,.59,.11]).view(1,3,1,1)).sum(1,keepdim=True); x=y+(x-y)*(s+.15)
    k=r(n)<.45; 
    if k.any():
        w=torch.tensor([.25,.5,.25]); K=(w[:,None]*w[None]).expand(3,1,3,3); x[k]=F.conv2d(F.pad(x[k],(1,1,1,1),'replicate'),K,groups=3)
        q=r(n)<.18; q&=k; 
        if q.any(): x[q]=F.conv2d(F.pad(x[q],(1,1,1,1),'replicate'),K,groups=3)
    x=x+torch.randn_like(x)*(r(n,1,1,1)**2*.075)
    if True: # Teile abdecken
        for i in torch.where(r(n)<.12)[0].tolist():
            h=int(8+r(1)*18); w=int(6+r(1)*14); a=int(r(1)*(64-h)); b=int(r(1)*(48-w)); x[i,:,a:a+h,b:b+w]=r(3,1,1)
    x=x*255; 
    # Helligkeit des Bretts nach derselben Änderung ungefähr neu bestimmen: Mittel aus dem Ausschnitt gemischt mit dem Wert vom ganzen Brett
    y=(x*torch.tensor([.3,.59,.11]).view(1,3,1,1)).sum(1); y0=(X.float()*torch.tensor([.3,.59,.11])).sum(3); e=y.mean((1,2)); e0=y0.mean((1,2)); d=y.std((1,2)); d0=y0.std((1,2)); B=A.clone(); B[:,0]=e+(A[:,0]-e0)*(d/(d0+4)).clamp(.2,3)+torch.randn(n)*5; B[:,1]=(A[:,1]*(d/(d0+4)).clamp(.2,3)*torch.exp(torch.randn(n)*.12)).clamp(8,120)
    return (((x-B[:,0,None,None,None])/B[:,1,None,None,None]).clamp(-3.5,3.5))/1.5
def score(net,X,Y,A,det=False):
    net.eval(); P=[]
    with torch.no_grad():
        for i in range(0,len(X),1024): P.append(net(prep(X[i:i+1024],A[i:i+1024]),A[i:i+1024,2]))
    P=torch.cat(P); p=P[:,:13].argmax(1); ok=(p==Y)|(Y==13); occ=((p>0)==(Y>0)); colr=((p>0)==(Y>0))&(((p-1)//6==(Y-1)//6)|(Y==0)); m=Y>0
    r=f'alles {ok.float().mean()*100:.2f} besetzt {occ.float().mean()*100:.2f} Farbe {colr.float().mean()*100:.2f} Figur {ok[m].float().mean()*100:.2f}'
    if det:
        C=torch.zeros(14,14,dtype=int); C.index_put_((Y,p),torch.ones(len(Y),dtype=int),accumulate=True); print('     '+'  '.join('.PNBRQKpnbrqk')); [print(' .PNBRQKpnbrqk'[i+1],C[i,:13].tolist()) for i in range(13)]
    return r,P
if __name__=='__main__':
    EP=int(sys.argv[1]); out=sys.argv[2]; X1,Y1,A1=load('syn'); X2,Y2,A2=load('dop'); XT,YT,AT=load('red'); print('synthetisch',len(X1),'echt',len(X2),'Test',len(XT),flush=True)
    X=torch.cat([X1,X2]); Y=torch.cat([Y1,Y2]); A=torch.cat([A1,A2]); real=torch.cat([torch.zeros(len(X1)),torch.ones(len(X2))]).bool()
    # Leere Felder gibt es viel zu viele: seltener ziehen. Echte Fotos öfter.
    c=torch.bincount(Y,minlength=14).float(); w=(1/c.clamp(min=1)**.6)[Y]; w[real]*=w[~real].sum()/w[real].sum()*.65
    net=Net(); print('Gewichte',sum(p.numel() for p in net.parameters())); N=int(sys.argv[4]) if len(sys.argv)>4 else 60000; B=256; opt=torch.optim.AdamW(net.parameters(),2e-3,weight_decay=.02); sch=torch.optim.lr_scheduler.OneCycleLR(opt,4e-3,total_steps=EP*(N//B)+1,pct_start=.15); ema={k:v.clone() for k,v in net.state_dict().items()}; best=0
    for ep in range(EP):
        t=time.time(); net.train(); ix=torch.multinomial(w,N,True); L=0
        for i in range(0,N-B+1,B):
            j=ix[i:i+B]; l=F.cross_entropy(net(aug(X[j],A[j]),A[j,2]+torch.randn(B)*.03),Y[j],label_smoothing=.04); opt.zero_grad(); l.backward(); opt.step(); sch.step(); L+=l.item()
            for k,v in net.state_dict().items(): ema[k]=v.clone() if not v.is_floating_point() else ema[k]*.996+v*.004
        e=Net(); e.load_state_dict(ema); r,_=score(e,XT,YT,AT,ep==EP-1); print(ep,f'{L/(N//B):.3f}',r,f'{time.time()-t:.0f}s',flush=True); torch.save(ema,out)
