import pathlib,tarfile,io,json,urllib.request,hashlib,gzip,re,shutil
root=pathlib.Path(__file__).parent/'arm-charts';up=root/'upstream';up.mkdir(exist_ok=True)
for p in (root/'charts').glob('*.tgz'):
 if not (up/p.name).exists():shutil.copyfile(p,up/p.name)
name='kafka-1.0.1.tgz'
if not (up/name).exists():
 with urllib.request.urlopen('https://api.github.com/repos/apecloud/helm-charts/releases/tags/kafka-1.0.1',timeout=20) as r:rel=json.load(r)
 asset=next(a for a in rel['assets'] if a['name']==name)
 with urllib.request.urlopen(asset['browser_download_url'],timeout=50) as r:(up/name).write_bytes(r.read())
registry='apecloud-registry.cn-zhangjiakou.cr.aliyuncs.com';rows=[]
for p in sorted(up.glob('*.tgz')):
 changes=[];data=io.BytesIO()
 with tarfile.open(p) as src,tarfile.open(fileobj=data,mode='w') as dst:
  for m in src.getmembers():
   if not m.isfile():continue
   if m.name=='elasticsearch/templates/cmpd-es-6.yaml':
    changes.append('Omitted unsupported Elasticsearch 6 template that incorrectly duplicates the Elasticsearch 8 resource');continue
   b=src.extractfile(m).read()
   if m.name.endswith('/values.yaml') and m.name.count('/')==1:
    old=b;b=b.replace(b'registry: docker.io',('registry: '+registry).encode())
    if old!=b:changes.append('Selected matching ApeCloud domestic image registry in chart defaults')
   if p.name.startswith('elasticsearch-') and m.name in ['elasticsearch/dataprotection/backup.sh','elasticsearch/dataprotection/restore.sh']:
    text=b.decode();updated=re.sub(r'(?m)^([ \t]*)set -x[ \t]*$',r'\1set +x',text)
    updated=re.sub(r'(?m)^[ \t]*cat /etc/datasafed/datasafed\.conf[ \t]*\n','',updated)
    if updated!=text:changes.append('Disabled backup shell tracing and credential configuration output');b=updated.encode()
   if p.name.startswith('minio-') and '/templates/' in m.name and m.name.endswith('.yaml'):
    text=b.decode();new='\n'.join(line.rstrip('\t') for line in text.split('\n'))
    if text!=new:changes.append('Removed trailing tab characters from YAML lines');b=new.encode()
   m.size=len(b);m.mtime=0;m.uid=m.gid=0;m.uname=m.gname='';dst.addfile(m,io.BytesIO(b))
 out=root/'charts'/p.name
 with out.open('wb') as stream:
  with gzip.GzipFile(filename='',mode='wb',fileobj=stream,mtime=0) as z:z.write(data.getvalue())
 rows.append({'name':p.name,'source':'https://github.com/apecloud/helm-charts/releases/download/'+p.stem+'/'+p.name,'upstream_sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'packaged_sha256':hashlib.sha256(out.read_bytes()).hexdigest(),'changes':sorted(set(changes))})
(root/'provenance.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2));print(json.dumps(rows,ensure_ascii=False))
