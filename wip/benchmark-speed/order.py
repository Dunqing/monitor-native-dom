import json,glob,re
for run in(50949580435,50741761490,50182638714):
    J={j['id']:j for f in glob.glob(f'd/jobs-{run}-*.json') for j in json.load(open(f))['jobs'] if j.get('started_at') and 'Measure' in j['name']}
    print(run,' '.join(re.sub(r'(suite|browser) |/ Measure ?(part )?','',j['name']).replace(' ','')+'@'+j['started_at'][11:16] for j in sorted(J.values(),key=lambda j:j['started_at'])))
