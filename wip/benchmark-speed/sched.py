import json,re,glob,heapq
from datetime import datetime as D
P=lambda s:D.fromisoformat(s[:19])
def load(run):
    J={}
    for f in glob.glob(f'd/jobs-{run}-*.json'):
        for j in json.load(open(f))['jobs']:
            if j.get('started_at') and 'Measure' in j['name']: J[j['id']]=j
    return list(J.values())
def sim(ms,slots=20):
    h=[0]*slots; 
    for m in ms: t=heapq.heappop(h); heapq.heappush(h,t+m)
    return max(h)
for run,n in((50949580435,38),(50741761490,37),(50692845547,36),(50550099518,34),(50410007931,32),(50330051985,31),(50182638714,30)):
    js=load(run); m=[((P(j['completed_at'])-P(j['started_at'])).total_seconds()/60,j) for j in js]
    s=min(P(j['started_at']) for j in js); e=max(P(j['completed_at']) for j in js)
    order=[a for a,_ in sorted(m,key=lambda x:x[1]['started_at'])]
    ev=sorted([(P(j['started_at']),1) for j in js]+[(P(j['completed_at']),-1) for j in js]); c=pk=0
    for _,x in ev: c+=x; pk=max(pk,c)
    tot=sum(order); n8=sum(a for a,j in m if 'n8n' in j['name'])
    # split n8n 24 ways: halve each part, +3 min setup
    sp=[x for a,j in m for x in ([a/2+1.5]*2 if 'n8n' in j['name'] else [a])]
    print(n,'actual %.0f'%((e-s).total_seconds()/60),'peak',pk,'total %.0f n8n %.0f longest %.0f'%(tot,n8,max(order)),'| floor %.0f; same start order %.0f; longest first %.0f; +n8n in 24, longest first %.0f'%(tot/20,sim(order),sim(sorted(order,reverse=True)),sim(sorted(sp,reverse=True))))
# options from run 38's per-side minutes
pd=json.load(open('d/pd-50949580435.json')); js=load(50949580435)
wall={}
for j in js:
    k=re.match(r'(\w+ \S+)',j['name'])[1]; wall.setdefault(k,[]).append((P(j['completed_at'])-P(j['started_at'])).total_seconds()/60)
plan=json.load(open('/home/user/monitor-native-dom/benchmarks/benchmark-plan.json'))
def rounds(k):
    kind,name=k.split(); return plan['browser']['rounds'] if kind=='browser' else plan['suites'].get(name,{}).get('rounds',plan['defaults']['rounds'])
nat={'main','aa','realm','realm-aa'}
def option(f,skip=()):
    tot=0; jobs=[]
    for k,parts in wall.items():
        if k in skip: continue
        old=sum(pd[k].values()); new=sum(v*f(k,*sp.split('|')) for sp,v in pd[k].items())
        for w in parts:
            x=w-(old-new)/len(parts)*(w*len(parts)/sum(parts)); jobs.append(x); tot+=x
    return tot,sim(sorted(jobs,reverse=True))
def rr(k,cap,p): 
    r=rounds(k); return min(r,cap)/r if p!='warmup' else 1
N='suite n8n'
O={'now':lambda k,s,p:1,
'no realm-aa':lambda k,s,p:s!='realm-aa',
'n8n 3 rounds':lambda k,s,p:rr(k,3,p) if k==N else 1,
'n8n 2 rounds':lambda k,s,p:rr(k,2,p) if k==N else 1,
'n8n no warmup':lambda k,s,p:not(k==N and p=='warmup'),
'all max 3 rounds':lambda k,s,p:rr(k,3,p),
'no profiles':lambda k,s,p:p!='profile',
'native only, no A/A (main+realm)':lambda k,s,p:s in('main','realm'),
'native only + A/A':lambda k,s,p:s in nat,
'paired old/new both pools, +AA both, no refs':lambda k,s,p:0 if s not in nat else (2 if s in('main','realm') and p!='profile' else 1),
'paired old/new both pools, no AA, no refs':lambda k,s,p:0 if s not in('main','realm') else (2 if p!='profile' else 1),
'n8n: 3 rounds, no realm-aa; rest same':lambda k,s,p:(rr(k,3,p)*(s!='realm-aa')) if k==N else 1,
'n8n: 2 rounds, no realm-aa; rest same':lambda k,s,p:(rr(k,2,p)*(s!='realm-aa')) if k==N else 1,
}
for n,f in O.items(): t,w=option(f); print(f'{n:48s} total {t:5.0f} ({t/option(O["now"])[0]*100-100:+.0f}%) wall longest-first {w:4.0f}')
t,w=option(O['now'],(N,)); print('without n8n',round(t),round(w))
print('--- combos')
w3=lambda k,s,p:0.5 if k==N else 1   # n8n: 3 executions instead of 6 (no separate warmup, 3 rounds)
two=lambda k,s,p:(1/3) if k==N else 1
def times(f,g): return lambda k,s,p:f(k,s,p)*g(k,s,p)
old=O['paired old/new both pools, no AA, no refs']; oldaa=O['paired old/new both pools, +AA both, no refs']
C={'A: n8n 3 executions':w3,'A + no realm-aa':times(w3,O['no realm-aa']),'A + native only no AA':times(w3,O['native only, no A/A (main+realm)']),'A + paired no AA no refs':times(w3,old),'A + paired +AA no refs':times(w3,oldaa),'A + paired AND refs (one job)':times(w3,lambda k,s,p:2 if s in('main','realm') and p!='profile' else 1),'n8n 2 executions':two}
for n,f in C.items():
    t,w=option(f); print(f'{n:40s} {t:5.0f} {w:4.0f}')
# real start order, not longest first
print('--- random start order')
import random; random.seed(1)
def jobsof(f,split=1,gate=False):
    long=[];short=[]
    for k,parts in wall.items():
        old=sum(pd[k].values()); new=sum(v*f(k,*x.split('|')) for x,v in pd[k].items())
        for w in parts:
            x=w-(old-new)/len(parts)*(w*len(parts)/sum(parts))
            n=split if k in('suite reka-ui-core','browser base-ui-solid','suite chatwoot') and split>1 and k.startswith('suite') else 1
            for _ in range(n): (long if x/n>45 else short).append(x/n+(2 if n>1 else 0))
    return long,short
def rnd(f,split=1,gate=False,N_=2000):
    l,s=jobsof(f,split); r=[]
    for _ in range(N_):
        random.shuffle(l);random.shuffle(s); z=l+s
        if not gate: random.shuffle(z)
        r.append(sim(z))
    r.sort(); return '%4.0f median, %4.0f p90 (total %.0f)'%(r[N_//2],r[int(N_*.9)],sum(l+s))
A=C['A: n8n 3 executions']
for n,f,sp,g in(('now',O['now'],1,0),('now, long jobs first',O['now'],1,1),('A',A,1,0),('A, long first',A,1,1),('A + reka,chatwoot in 2',A,2,0),('A + reka,chatwoot in 2, long first',A,2,1),('native only main+realm',O['native only, no A/A (main+realm)'],1,0),('native+AA',O['native only + A/A'],1,0),('paired+AA no refs',oldaa,1,0),('paired noAA no refs',old,1,0),('A+paired noAA no refs',C['A + paired no AA no refs'],1,0),('A+paired+refs',C['A + paired AND refs (one job)'],1,0),('all max 3 rounds',O['all max 3 rounds'],1,0),('no realm-aa',O['no realm-aa'],1,0),('no profiles',O['no profiles'],1,0)):
    print(f'{n:40s}',rnd(f,sp,g))
k=[x for x in wall if x!=N]; sv=dict(wall); nn=wall.pop(N); print('without n8n',rnd(O['now'])); wall[N]=nn[:3]; pd3=pd[N]; pd[N]={a:b/4 for a,b in pd3.items()}; print('n8n 3 of 12 parts, as now',rnd(O['now']))
