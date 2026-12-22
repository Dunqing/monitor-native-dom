import pandas as pd,numpy as np,itertools as I,warnings; warnings.filterwarnings('ignore')
d=pd.read_csv('d/rounds.csv'); d=d[d.wall>0]
# warmup vs timed
p=d.groupby(['run','project','part','side','round']).wall.first().unstack()
r=np.log(p[0]/p[[1,2,3,4,5]].median(axis=1)).reset_index(name='x')
print('warmup / timed median, by project'); print(np.exp(r.groupby('project').x.median()).round(3).to_dict())
r2=np.log(p[0]/p[[1,2,3,4,5]].median(axis=1)).unstack('side')
for a,b in(('main','happy-dom'),('main','jsdom'),('main','aa')):
    z=(r2[a]-r2[b]).dropna(); z=z[z.index.get_level_values('project')=='suite-n8n']; print('n8n warmup bias',a,b,'median %.2f%% p90 %.2f%%'%(z.median()*100,z.abs().quantile(.9)*100))
# whole suites: sum the parts per round
proj=d.groupby(['run','project','side','round']).wall.sum().reset_index()
def est(q,rounds): return np.log(q[q['round'].isin(rounds)].groupby(['run','project','side']).wall.median().unstack())
def stat(n,x):
    a=np.abs(np.array([v for v in x if np.isfinite(v)])); print(f'{n:52s} n={len(a):4d} med {np.median(a)*100:4.1f}% p90 {np.quantile(a,.9)*100:4.1f}% max {a.max()*100:4.1f}% >5% {(a>np.log(1.05)).mean()*100:3.0f}% >10% {(a>np.log(1.1)).mean()*100:3.0f}%')
runs=sorted(d.run.unique())
def ch(e,s,r,P,pr): return [(e.at[(b,p),s]-e.at[(b,p),r])-(e.at[(a,p),s]-e.at[(a,p),r]) for a,b in P for p in pr if (a,p) in e.index and (b,p) in e.index]
A=list(I.combinations(runs,2)); n8=['suite-n8n']
full=est(proj,[1,2,3,4,5])
print('n8n native/happy, native/jsdom ratio by run'); print(np.exp(-(full.xs('suite-n8n',level=1)[['main']].values-full.xs('suite-n8n',level=1)[['happy-dom','jsdom']])).round(3).T.to_string())
for k in([1],[1,2],[1,2,3],[1,2,3,4,5],[0,1,2]):
    e=est(proj,k); stat(f'n8n whole jsdom/happy all pairs rounds {k}',ch(e,'jsdom','happy-dom',A,n8))
    stat(f'   n8n native/happy 34v36',ch(e,'main','happy-dom',[(34,36)],n8)); stat('   n8n native/jsdom 34v36',ch(e,'main','jsdom',[(34,36)],n8))
    x=(e['main']-e['happy-dom'])-(full['main']-full['happy-dom']); stat('   n8n native/happy vs 5-round estimate, same run',x.xs('suite-n8n',level=1))
    x=(e['main']-e['aa']); stat('   n8n main/aa',x.xs('suite-n8n',level=1))
# n8n subsets: change of subset ratio between runs against the whole's
q=d[(d.project=='suite-n8n')&(d['round']>0)].groupby(['run','part','side']).wall.median().unstack()
def sub(parts,s='main',r='happy-dom'):
    z=q[q.index.get_level_values(1).isin(parts)].groupby('run').sum(); return np.log(z[s]/z[r])
W=sub(range(1,13)); 
for k in(2,3,4,6):
    e=[];lv=[]
    for c in I.combinations(range(1,13),k):
        z=sub(c); e+=[(z[b]-z[a])-(W[b]-W[a]) for a,b in A]; lv.append((z-W).mean())
    stat(f'n8n {k}/12 parts: change error vs whole',e); print('   level bias sd %.1f%%'%(np.std(lv)*100))
# ratio measured for all projects whole
for r in('happy-dom','jsdom','chromium'): stat('ALL projects native/'+r+' 34v36',ch(full,'main',r,[(34,36)],sorted(proj.project.unique())))
v=0;tot=0;v10=0
rel=[p for p in proj.project.unique()]
for p in rel:
    c=[ch(full,'main',r,[(34,36)],[p]) for r in('happy-dom','jsdom','chromium')]; c=[x[0] for x in c if x and np.isfinite(x[0])]
    if c: tot+=1; v+=all(x>np.log(1.05) for x in c) or all(x<-np.log(1.05) for x in c); v10+=all(x>np.log(1.1) for x in c) or all(x<-np.log(1.1) for x in c)
print('same-commit false alarms, all refs agree: >5%%: %d >10%%: %d of %d'%(v,v10,tot))
