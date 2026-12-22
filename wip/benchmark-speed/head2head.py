import json,pandas as pd,numpy as np
j=json.load(open('d/results.json')); e=[x for x in j['experiments'] if x['number']==35][0]
d=pd.read_csv('d/rounds.csv'); m=d[d['round']>0].groupby(['run','project','side']).wall.median().unstack(); cpu=d.groupby(['run','project']).cpu.first()
print('commits',e['base']['commit'][:8],e['head']['commit'][:8]); R=[]
for r in e['rows']:
    if r['pool']!='project': continue
    p='suite-'+r['project']; a,b=m.loc[(32,p)],m.loc[(34,p)]
    pr=np.log(r['wall']['ratio']['median']); raw=np.log(b['main']/a['main']); q=np.nanmean([raw-np.log(b[x]/a[x]) for x in('happy-dom','jsdom')if x in a and a[x]>0])
    R.append((r['project'],pr,raw,q,cpu[32,p]==cpu[34,p]))
t=pd.DataFrame(R,columns='project paired raw ratio samecpu'.split()); print((t.set_index('project')).assign(paired=lambda x:x.paired*100,raw=lambda x:x.raw*100,ratio=lambda x:x.ratio*100).round(1).to_string())
print('median |error vs paired| raw %.1f%% ratio %.1f%%; max raw %.1f%% ratio %.1f%%'%tuple(100*v for v in((t.raw-t.paired).abs().median(),(t.ratio-t.paired).abs().median(),(t.raw-t.paired).abs().max(),(t.ratio-t.paired).abs().max())))
