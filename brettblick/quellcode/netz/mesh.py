import numpy as np, struct, json, os, glob, base64
def stl(p):
    b=open(p,'rb').read(); n=struct.unpack('<I',b[80:84])[0]
    if 84+50*n==len(b): return np.frombuffer(b,dtype=np.dtype([('n','<3f4'),('v','<9f4'),('a','<u2')]),offset=84,count=n)['v'].reshape(-1,3).copy()
    import re; return np.array([list(map(float,l.split()[1:4])) for l in b.decode('latin1').splitlines() if l.strip().startswith('vertex')],np.float32)
def gltf(p,names=None):
    b=open(p,'rb').read()
    if p.endswith('.glb'):
        l,=struct.unpack('<I',b[12:16]); j=json.loads(b[20:20+l]); bin0=b[20+l+8:]
    else: j=json.loads(b); bin0=open(os.path.join(os.path.dirname(p),j['buffers'][0]['uri']),'rb').read()
    def acc(i):
        a=j['accessors'][i]; v=j['bufferViews'][a['bufferView']]; t={5126:'<f4',5123:'<u2',5125:'<u4',5121:'u1'}[a['componentType']]; k={'SCALAR':1,'VEC3':3,'VEC2':2,'VEC4':4}[a['type']]; o=v.get('byteOffset',0)+a.get('byteOffset',0); st=v.get('byteStride',0); sz=np.dtype(t).itemsize*k
        if st and st!=sz: return np.stack([np.frombuffer(bin0,t,k,o+q*st) for q in range(a['count'])])
        return np.frombuffer(bin0,t,a['count']*k,o).reshape(-1,k)
    def mat(n):
        if 'matrix' in n: return np.array(n['matrix']).reshape(4,4).T
        m=np.eye(4); s=np.diag(n.get('scale',[1,1,1])); x,y,z,w=n.get('rotation',[0,0,0,1]); R=np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],[2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],[2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]]); m[:3,:3]=R@s; m[:3,3]=n.get('translation',[0,0,0]); return m
    out={}
    def walk(i,M,name):
        n=j['nodes'][i]; M=M@mat(n); nm=n.get('name','')
        if 'mesh' in n:
            tris=[]
            for pr in j['meshes'][n['mesh']]['primitives']:
                v=acc(pr['attributes']['POSITION']).astype(np.float64); ix=acc(pr['indices']).reshape(-1) if 'indices' in pr else np.arange(len(v)); w=(M[:3,:3]@v.T).T+M[:3,3]; tris.append(w[ix])
            out[nm]=np.concatenate(tris)
        for c in n.get('children',[]): walk(c,M,nm)
    for r in j['scenes'][j.get('scene',0)]['nodes']: walk(r,np.eye(4),'')
    return out
def tj(p):
    d=json.load(open(p)); 
    if 'vertices' in d and 'faces' in d:
        V=np.array(d['vertices'],float).reshape(-1,3); F=d['faces']; i=0; t=[]; nuv=len([u for u in d.get('uvs',[]) if len(u)])
        while i<len(F):
            m=F[i]; i+=1; q=m&1; k=4 if q else 3; f=F[i:i+k]; i+=k
            if m&2:i+=1
            if m&4:i+=nuv
            if m&8:i+=nuv*k
            if m&16:i+=1
            if m&32:i+=k
            if m&64:i+=1
            if m&128:i+=k
            t+= [f[0],f[1],f[3],f[1],f[2],f[3]] if q else f
        return V[t]
    g=d['data']['attributes']['position']['array'] if 'data' in d else d['geometries'][0]['data']['attributes']['position']['array']; V=np.array(g,float).reshape(-1,3); ix=(d.get('data') or d['geometries'][0]['data']).get('index'); return V[ix['array']] if ix else V
def norm(T,res=90,up=None):
    T=np.asarray(T,float); 
    # Standachse: die Seite, an der der Fuß am breitesten ist
    best=None
    for ax in range(3):
        for sg in (1,-1):
            z=T[:,ax]*sg; lo,hi=z.min(),z.max(); base=T[z<lo+.04*(hi-lo)]; o=[a for a in range(3) if a!=ax]; 
            r=[np.ptp(base[:,a]) for a in o]; roundness=min(r)/max(max(r),1e-9); sc=min(r)*roundness/ max(np.ptp(T[:,o[0]]),np.ptp(T[:,o[1]]))*(hi-lo)**.5
            if up is not None and (ax,sg)!=up: continue
            if best is None or sc>best[0]: best=(sc,ax,sg)
    _,ax,sg=best; o=[a for a in range(3) if a!=ax]; P=np.stack([T[:,o[0]],T[:,ax]*sg,T[:,o[1]]*(1 if (ax==1)==(sg>0) else -1)],1)
    lo=P[:,1].min(); H=np.ptp(P[:,1]); base=P[P[:,1]<lo+.05*H]; c=[(base[:,0].min()+base[:,0].max())/2,(base[:,2].min()+base[:,2].max())/2]; R=max(np.ptp(base[:,0]),np.ptp(base[:,2]))/2
    P=(P-[c[0],lo,c[1]]); 
    k=np.round(P/H*res).astype(np.int64); key=(k[:,0]+500)*1000003+(k[:,1]+500)*1009+(k[:,2]+500); u,inv=np.unique(key,return_inverse=True); n=np.bincount(inv); V=np.stack([np.bincount(inv,P[:,a])/n for a in range(3)],1); F=inv.reshape(-1,3); F=F[(F[:,0]!=F[:,1])&(F[:,1]!=F[:,2])&(F[:,0]!=F[:,2])]; F=np.unique(np.sort(F,1),axis=0,return_index=True)[1] if False else F
    return V,F,H,R
sets={}
def add(name,parts,up=None,res=90):
    d={}
    for k,T in parts.items():
        V,F,H,R=norm(T,res,up); d[k]=(V,F,H,R)
    kh=d['k'][2]; sets[name]={k:dict(v=np.round(V/kh,4).ravel().tolist(),f=F.ravel().tolist(),h=H/kh,r=R/kh) for k,(V,F,H,R) in d.items()}
    print(name,{k:(len(F),round(H/kh,2),round(R/kh,2)) for k,(V,F,H,R) in d.items()})
g=gltf('sets/poly/chess_set.gltf'); add('poly',{k:g[f'piece_{n}_white'+('' if k in 'kq' else '_01')] for k,n in dict(p='pawn',n='knight',b='bishop',r='rook',q='queen',k='king').items()},up=(1,1))
N=dict(p='Pawn',n='Knight',b='Bishop',r='Rook',q='Queen',k='King')
add('clarke',{k:stl(f'sets/clarke/Source/Staunton/{n}/{n}.STL') for k,n in N.items()},res=55)
add('term',{k:np.concatenate(list(gltf(f'sets/terminats/src/assets/{n}/{n}.glb').values())) for k,n in N.items()},up=(1,1))
add('heath',{k:stl(f'sets/scad1/sets/heath/{n.lower()}.stl') for k,n in N.items()},res=48)
for s in ('classic','iconic'):
    fs=os.listdir('sets/ibra/assets/models/'+s); add(s,{k:tj('sets/ibra/assets/models/'+s+'/'+[f for f in fs if f.lower().startswith(c) or f.lower().startswith(n.lower())][0]) for k,n,c in [(k,n,k.lower()+'.') for k,n in N.items()]},up=(1,1))
json.dump(sets,open('sets.json','w'),separators=(',',':')); print(os.path.getsize('sets.json')/1e6,'MB')
