# Packt beide Netze in eine Datei: Gewichte als 8-Bit-Zahlen je Ausgang mit eigenem Maßstab. Aufruf: export.py <schnell.pt> <scharf.pt> <ziel.js>
import torch,numpy as np,sys,json,base64
ARG=sys.argv; sys.argv=[ARG[0]]; import train,kind; sys.argv=ARG
def put(L,out,W,b,**meta):
    W=W.reshape(W.shape[0],-1).numpy(); s=np.maximum(np.abs(W).max(1),1e-9)/127; q=np.round(W/s[:,None]).astype(np.int8); L.append(meta); out.append(s.astype('<f4').tobytes()+b.numpy().astype('<f4').tobytes()+q.tobytes())
def convs(L,out,f):
    for m in f:
        c,b=m[0],m[1]; k=b.weight/torch.sqrt(b.running_var+b.eps); W=c.weight*k[:,None,None,None]; put(L,out,W.permute(0,2,3,1).contiguous(),b.bias-b.running_mean*k,k='c',i=c.in_channels,o=c.out_channels,s=c.stride[0])
def full(L,out,W,b): put(L,out,W,b,k='d',i=W.shape[1],o=W.shape[0])
def first(l,ch,rows,extra): a=l.weight; f=a[:,:-extra].reshape(a.shape[0],ch,rows,-1).permute(0,2,3,1).reshape(a.shape[0],-1); return torch.cat([f,a[:,-extra:]],1)
pack=lambda L,o:dict(layers=L,weights=base64.b64encode(b''.join(o)).decode())
with torch.no_grad():
    n=train.Net(); n.load_state_dict(torch.load(sys.argv[1])); n.eval(); L=[];o=[]; convs(L,o,n.f); full(L,o,first(n.a,n.f[-1][0].out_channels,4,1),n.a.bias); full(L,o,n.b.weight,n.b.bias); quick=pack(L,o)
    m=kind.Kind(); m.load_state_dict(torch.load(sys.argv[2])); m.eval(); L=[];o=[]; convs(L,o,m.f); k=m.n.weight/torch.sqrt(m.n.running_var+m.n.eps); full(L,o,first(m.a,m.f[-1][0].out_channels,6,2)*k[:,None],(m.a.bias-m.n.running_mean)*k+m.n.bias); full(L,o,m.b.weight,m.b.bias); full(L,o,m.c.weight,m.c.bias); sharp=pack(L,o)
    open(sys.argv[3],'w').write('// Erzeugt aus eigenen und frei lizenzierten Bildern, siehe README. Nicht von Hand ändern.\nexport const NET = '+json.dumps(dict(wasm=base64.b64encode(open('net.wasm','rb').read()).decode(),quick=quick,sharp=sharp),separators=(',',':'))+';\n')
    X,Y,A=train.load('red'); i=torch.arange(0,len(X),97)[:40]; P=torch.log_softmax(n(train.prep(X[i],A[i]),A[i,2]),1); d=dict(x=X[i].reshape(len(i),-1).tolist(),a=A[i].tolist(),p=P.tolist())
    X,Y,A,st,c=kind.load('red'); j=torch.arange(st[5],st[5]+c[5]); w=kind.white(Y[j]); K=torch.log_softmax(m(kind.norm(X[j].permute(0,3,1,2).float(),A[j]),A[j,2],w,torch.zeros(len(j),dtype=int),1),1); d.update(kx=X[j].reshape(len(j),-1).tolist(),ka=A[j].tolist(),kw=w.tolist(),kp=K.tolist()); json.dump(d,open('probe.json','w'))
