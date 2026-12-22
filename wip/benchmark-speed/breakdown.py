import json,re,sys,glob,collections as C
from datetime import datetime as D
d=sys.argv[1]; run=sys.argv[2]
P=lambda s:D.fromisoformat(s[:19])
jobs={}
for f in glob.glob(f'{d}/jobs-{run}-*.json'):
    for j in json.load(open(f))['jobs']:
        if j.get('started_at') and j['conclusion']!='skipped': jobs[j['id']]=j
mins=lambda a,b:(P(b)-P(a)).total_seconds()/60
other=C.Counter(); steps=C.Counter(); phase=C.Counter(); side=C.Counter(); proj=C.Counter(); pd=C.defaultdict(C.Counter); rows=[]
tot=0
for i,j in jobs.items():
    m=mins(j['started_at'],j['completed_at']); tot+=m
    if 'Measure' not in j['name']:
        other[re.sub(r'.* / ','',j['name']).split(' (')[0]]+=m; continue
    name=re.match(r'(\w+ \S+)',j['name'])[1]; proj[name]+=m
    bench=0; bend=None
    for s in j['steps']:
        if s.get('started_at') and s.get('completed_at'):
            x=mins(s['started_at'],s['completed_at'])
            if s['name']=='Benchmark': bench=x; bend=s['completed_at']
            else: steps[s['name']]+=x
    L=[]
    cpu=''
    for l in open(f'{d}/logs/{i}.log',errors='replace'):
        c=re.search(r'benchmark: \S+ on (.*?) ×',l)
        if c: cpu=c[1]
        q=re.match(r'\S*?(20\S+)Z \d\d:\d\d:\d\d (suite|browser)-\S+ (\S+) (warmup|round (\d+)/\d+)( profile)?\s*$',l)
        if q: L.append((q[1],q[3],'profile' if q[6] else 'warmup' if q[4]=='warmup' else 'timed'))
    L2=[x[0] for x in L[1:]]+[bend]
    acc=0
    for (t,sd,ph),e in zip(L,L2):
        x=max(0,mins(t,e)); acc+=x; phase[ph]+=x; side[sd,ph]+=x; pd[name][sd,ph]+=x
    rows.append((m,j['name'],bench,mins(jobs[min(jobs)]['started_at'],j['started_at']),cpu,j['started_at'][11:16],j['completed_at'][11:16]))
print('jobs',len(jobs),'total',round(tot)); print('non-measure',{k:round(v) for k,v in other.items()})
print('phase',{k:round(v) for k,v in phase.items()})
print('steps',[(k,round(v)) for k,v in steps.most_common(14)])
S=C.defaultdict(dict)
for (s,p),v in side.items(): S[s][p]=round(v)
for s,v in sorted(S.items(),key=lambda x:-sum(x[1].values())): print(s,v,sum(v.values()))
print('--proj');
for n,v in proj.most_common(): 
    q=C.Counter()
    for (s,p),x in pd[n].items(): q[p]+=x; q[s]+=x
    print(n,round(v),{k:round(x) for k,x in q.items()})
print('--jobs')
for r in sorted(rows,reverse=True)[:22]: print(*[round(x) if isinstance(x,float) else x for x in r])
json.dump({n:{f'{s}|{p}':x for (s,p),x in v.items()} for n,v in pd.items()},open(f'{d}/pd-{run}.json','w'))
