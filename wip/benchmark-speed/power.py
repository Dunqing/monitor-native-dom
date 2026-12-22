import pandas as pd,numpy as np,itertools as I
d=pd.read_csv('d/rounds.csv'); d=d[(d.wall>0)&(d['round']>0)]; d['u']=d.project+'#'+d.part.astype(str)
l=np.log(d.groupby(['run','u','side']).wall.median().unstack()); cpu=d.groupby(['run','u']).cpu.first(); R=sorted(d.run.unique())
def pw(n,x):
    x=np.array([v for v in x if np.isfinite(v)]); x=np.r_[x,-x]; o=[]
    for t in(5,10):
        T=np.log(1+t/100); o.append(f'flag at {t}%: false {100*(abs(x)>T).mean():.0f}%, catches +5% {100*(x+np.log(1.05)>T).mean():.0f}%, +10% {100*(x+np.log(1.1)>T).mean():.0f}%')
    print(f'{n:34s} n={len(x)//2}',' | '.join(o))
P=[(a,b,u) for a,b in I.combinations(R,2) for u in l.index.get_level_values(1).unique() if (a,u) in l.index and (b,u) in l.index]
S=[p for p in P if cpu[p[0],p[2]]==cpu[p[1],p[2]]]
raw=lambda p,s:l.at[(p[1],p[2]),s]-l.at[(p[0],p[2]),s]
pw('raw seconds, any CPU',[raw(p,'happy-dom') for p in P]+[raw(p,'jsdom') for p in P]); pw('raw seconds, same CPU model',[raw(p,'happy-dom') for p in S]+[raw(p,'jsdom') for p in S])
pw('ratio, across runs (jsdom/happy)',[raw(p,'jsdom')-raw(p,'happy-dom') for p in P])
pw('ratio, native/ref #34 v #36',[raw(p,'main')-raw(p,r) for p in P if p[:2]==(34,36) for r in('happy-dom','jsdom')])
w=np.log(d.pivot_table(index=['run','u','round'],columns='side',values='wall')); g=(w['main']-w['aa']).groupby(['run','u']).median(); pw('paired, one runner (main/aa)',g)
