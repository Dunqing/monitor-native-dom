import json,glob,re,os,csv,sys
num={'50182638714':30,'50330051985':31,'50410007931':32,'50550099518':34,'50692845547':36,'50741761490':37,'50949580435':38}
w=csv.writer(open('d/rounds.csv','w')); w.writerow('run project part cpu side round wall ok pss'.split())
for a in glob.glob('d/art/*/*'):
    r=num[a.split('/')[2]]; n=a.split('/')[-1]
    part=0
    m=re.match(r'part-(.*)-(\d+)$',n)
    if m: ent,part=m[1],int(m[2])
    else: ent=n[len('benchmark-'):]
    pl=json.load(open(f'{a}/{ent}-plan.json'))
    if not m and pl.get('shards'): continue
    for f in glob.glob(f'{a}/{ent}-*.json'):
        q=re.match(re.escape(ent)+r'-([a-z-]+)-(\d+)\.json$',os.path.basename(f))
        if not q: continue
        j=json.load(open(f)); x=(j.get('results') or j.get('runs') or [{}])[0]
        w.writerow([r,ent,part,pl['machine']['cpu'],q[1],q[2],x.get('wallMs'),x.get('exitCode'),x.get('peakPssMB')])
