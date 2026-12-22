import pandas as pd,numpy as np,itertools as I,warnings; warnings.filterwarnings('ignore')
d=pd.read_csv('d/rounds.csv'); d=d[d.wall>0]
print('nonzero exits by side',d[d.ok!=0].groupby('side').size().to_dict())
d['u']=d.project+'#'+d.part.astype(str)
t=d[d['round']>0]
med=t.groupby(['run','u','side']).wall.median().unstack()
cpu=d.groupby(['run','u']).cpu.first()
print(cpu.value_counts().to_dict())
lm=np.log(med); runs=sorted(d.run.unique()); units=sorted(d.u.unique())
def desc(n,x):
    x=np.array([v for v in x if np.isfinite(v)]); a=np.abs(x)
    if not len(x): return
    print(f'{n:58s} n={len(x):4d} med={np.median(a)*100:5.1f}% p90={np.quantile(a,.9)*100:5.1f}% p95={np.quantile(a,.95)*100:5.1f}% max={a.max()*100:5.1f}% | >5%:{(a>np.log(1.05)).mean()*100:4.0f}% >10%:{(a>np.log(1.1)).mean()*100:4.0f}%')
def pairs(f,same=None,P=None):
    o=[]
    for a,b in (P or I.combinations(runs,2)):
        for u in units:
            if (a,u) not in lm.index or (b,u) not in lm.index: continue
            s=cpu[a,u]==cpu[b,u]
            if same is None or s==same: o.append(f(a,b,u))
    return o
raw=lambda s:(lambda a,b,u:lm.at[(b,u),s]-lm.at[(a,u),s])
rat=lambda s,r:(lambda a,b,u:(lm.at[(b,u),s]-lm.at[(b,u),r])-(lm.at[(a,u),s]-lm.at[(a,u),r]))
for lab,same in(('any CPU',None),('same CPU',True),('diff CPU',False)):
    print('==',lab)
    desc('RAW happy-dom, all run pairs',pairs(raw('happy-dom'),same)); desc('RAW jsdom, all run pairs',pairs(raw('jsdom'),same))
    desc('RAW chromium, all run pairs',pairs(raw('chromium'),same))
    desc('RAW native main, same commit 34/36',pairs(raw('main'),same,[(34,36)]))
    desc('RATIO jsdom/happy-dom, all run pairs',pairs(rat('jsdom','happy-dom'),same))
    for r in('happy-dom','jsdom','chromium'): desc(f'RATIO native/{r} same commit 34/36',pairs(rat('main',r),same,[(34,36)]))
    desc('RATIO realm/jsdom same commit 34/36',pairs(rat('realm','jsdom'),same,[(34,36)]))
# CPU-model normalisation: reference stored per (unit,cpu), leave the target run out
def stored(a_side,ref):
    o=[]
    for b in runs:
        for u in units:
            if (b,u) not in lm.index: continue
            prev=[a for a in runs if a!=b and (a,u) in lm.index and cpu[a,u]==cpu[b,u]]
            if prev: o.append(lm.at[(b,u),ref]-np.nanmean([lm.at[(a,u),ref] for a in prev]))
    return o
print('== stored reference by CPU model vs measured beside'); 
for r in('happy-dom','jsdom'): desc('stored '+r+' vs actual',stored(None,r))
# factor per CPU pooled over units
print('== paired on one runner (main vs aa, true change 0)')
w=t.pivot_table(index=['run','u','round'],columns='side',values='wall')
lw=np.log(w)
for k in(1,2,3,5):
    for x,y,n in(('main','aa','project pool'),('realm','realm-aa','realmPool')):
        g=(lw[x]-lw[y]).reset_index(); g=g[g['round']<=k]
        c=t.groupby(['run','u'])['round'].max(); 
        m=g.groupby(['run','u'])[0].median(); m=m[[c[i]>=k for i in m.index]]
        desc(f'PAIRED {n} rounds<={k}',m.values)
print('== RATIO change jsdom/happy-dom & native same commit by rounds used (units with 5 rounds)')
five=[u for u in units if t[t.u==u]['round'].max()==5]
for k in(1,2,3,5):
    mk=np.log(t[t['round']<=k].groupby(['run','u','side']).wall.median().unstack())
    f=lambda s,r,P:[(mk.at[(b,u),s]-mk.at[(b,u),r])-(mk.at[(a,u),s]-mk.at[(a,u),r]) for a,b in P for u in five if (a,u) in mk.index and (b,u) in mk.index]
    desc(f'k={k} jsdom/happy all pairs',f('jsdom','happy-dom',list(I.combinations(runs,2))))
    desc(f'k={k} native/happy 34/36',f('main','happy-dom',[(34,36)]))
# speed factor by cpu
z=lm['happy-dom'].fillna(lm['chromium']); z=z.unstack(0); z=z.sub(z.mean(axis=1),axis=0).stack()
z=z.reset_index(); z.columns=['u','run','v']; z['cpu']=[cpu[r,u] for r,u in zip(z.run,z.u)]
print(np.exp(z.groupby('cpu').v.mean()).round(2).to_dict())
f=np.exp(z.groupby('cpu').v.mean())
n=med[[u.startswith('suite-n8n') for u in med.index.get_level_values(1)]].sum(axis=1).copy()
n=pd.Series([v/f[cpu[i]] for i,v in n.items()],index=n.index).unstack(0)
print('n8n parts, CPU-normalised median round minutes'); print((n/6e4).round(1).assign(mean=lambda x:x.mean(axis=1).round(1)).to_string())
