import os,pathlib,json,sqlite3,urllib.request,urllib.error,hashlib,uuid,datetime,concurrent.futures
root=pathlib.Path(__file__).resolve().parents[1]
dbfile=next(p for p in (root/'.wrangler/manual-qa/v3/d1/miniflare-D1DatabaseObject').glob('*.sqlite') if p.name!='metadata.sqlite')
secret=os.environ['YELP_AGENT_SECRET']
base='http://127.0.0.1:8788'; business='0-r19KGUxshc2l7Z2_8alw'; lead='B52nzYD7y32zFGBgrN5S2g'; checks=[]
def now():return datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
def h(s):return hashlib.sha256(s.encode()).hexdigest()
def sql(query,args=()):
 with sqlite3.connect(dbfile) as c:
  result=c.execute(query,args);return result.fetchall()
def get(k):
 r=sql('SELECT value FROM cache WHERE key=?',(k,));return json.loads(r[0][0]) if r else None
def put(k,v):sql('INSERT INTO cache(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',(k,json.dumps(v)))
def post(path,data,token):
 for attempt in range(3):
  req=urllib.request.Request(base+path,data=json.dumps(data).encode(),headers={'Content-Type':'application/json','Authorization':'Bearer '+token},method='POST')
  try:
   r=urllib.request.urlopen(req,timeout=30);return r.status,json.loads(r.read())
  except urllib.error.HTTPError as e:
   body=e.read().decode()
   # Wrangler restarts while lazily loading worker modules. Retry only its
   # explicit local restart response; application errors are never retried.
   if e.code==503 and body.startswith('Your worker restarted mid-request.') and attempt<2:continue
   return e.code,json.loads(body)
def check(name,condition):
 assert condition,name
 checks.append(name)
msg={'businessId':business,'leadId':lead,'eventId':'qa:'+str(uuid.uuid4()),'role':'user','text':'LOCAL FIXTURE: side and rear tint for a sedan?','at':now(),'customerName':'Local test only'}
check('Inbound event requires authentication',post('/api/yelp-inbound',msg,'wrong')[0]==401)
a=post('/api/yelp-inbound',msg,secret);check('Inbound customer event recorded',a[0]==200)
b=post('/api/yelp-inbound',msg,secret);check('Repeated inbound event is idempotent',b[1].get('duplicate') is True)
c=get('yelp-thread:'+lead);check('Only one copy of customer event',sum(m.get('eventId')==msg['eventId'] for m in c['messages'])==1)
missing_time={**msg,'eventId':'qa:'+str(uuid.uuid4())};missing_time.pop('at')
check('Yelp messages without a source timestamp are accepted',post('/api/yelp-inbound',missing_time,secret)[0]==200)
c=get('yelp-thread:'+lead);received=next(m for m in c['messages'] if m.get('eventId')==missing_time['eventId'])
check('Missing source time is recorded as received time without inventing message time','receivedAt' in received and 'at' not in received)
check('An invalid supplied timestamp is rejected',post('/api/yelp-inbound',{**msg,'eventId':'qa:'+str(uuid.uuid4()),'at':'https://example.com'},secret)[0]==400)
historical={**msg,'eventId':'historical:'+str(uuid.uuid4())};c['messages'].append({'role':'user','content':historical['text'],'eventId':historical['eventId']});put('yelp-thread:'+lead,c)
post('/api/yelp-inbound',historical,secret)
check('Replayed event already in a saved transcript is not duplicated',sum(m.get('eventId')==historical['eventId'] for m in get('yelp-thread:'+lead)['messages'])==1)
def stage(updated):
 jid='manual-reply:'+str(uuid.uuid4()); token=str(uuid.uuid4()); t=now();text='LOCAL TEST ONLY: sample reply, never sent to Yelp.'
 j={'id':jid,'conversationId':'yelp:'+lead,'leadId':lead,'contactId':'','text':text,'replyHash':h(text),'status':'queued','created':t,'updated':t,'author':'local-test','expectedUpdated':updated,'claimHash':h(token)};put(jid,j);return j,token
j,t=stage('stale');s,r=post('/api/yelp-relay',{'op':'claim','jobId':j['id']},t);check('Changed thread cancels stale reply',s==409 and get(j['id'])['status']=='cancelled')
j,t=stage(c['updated']);s,r=post('/api/yelp-relay',{'op':'claim','jobId':j['id']},t);check('One-time claim returns exact authorized reply',s==200 and r['reply']==j['text'])
check('Second claim cannot send the same job again',post('/api/yelp-relay',{'op':'claim','jobId':j['id']},t)[0]==409)
receipt={'op':'receipt','jobId':j['id'],'businessId':business,'leadId':lead,'replyHash':j['replyHash'],'yelpSuccess':True}
check('Mismatched receipt rejected',post('/api/yelp-relay',{**receipt,'leadId':'wrong'},r['receiptToken'])[0]==409)
check('Hook acknowledgement is not a sent receipt',post('/api/yelp-relay',{**receipt,'yelpSuccess':'accepted'},r['receiptToken'])[0]==409)
with concurrent.futures.ThreadPoolExecutor(2) as ex:
 responses=list(ex.map(lambda _:post('/api/yelp-relay',receipt,r['receiptToken']),range(2)))
check('Concurrent receipt retries append once',sum(m.get('eventId')=='manual:'+j['id'] for m in get('yelp-thread:'+lead)['messages'])==1)
check('Receipt recorded after matching success',get(j['id'])['status']=='sent')
check('Late receipt retry remains idempotent',post('/api/yelp-relay',receipt,r['receiptToken'])[1].get('duplicate') is True)
# Business event and delivery receipt may arrive in either order.
def race_case(order):
 current=get('yelp-thread:'+lead);job,claim=stage(current['updated']);job['text']='LOCAL echo '+str(uuid.uuid4());job['replyHash']=h(job['text']);put(job['id'],job)
 status,claimed=post('/api/yelp-relay',{'op':'claim','jobId':job['id']},claim);assert status==200
 event={**msg,'eventId':'business:'+str(uuid.uuid4()),'role':'assistant','text':job['text']};event.pop('at')
 receipt={'op':'receipt','jobId':job['id'],'businessId':business,'leadId':lead,'replyHash':job['replyHash'],'yelpSuccess':True}
 actions=[lambda:post('/api/yelp-inbound',event,secret),lambda:post('/api/yelp-relay',receipt,claimed['receiptToken'])]
 if order=='receipt-first':actions.reverse()
 if order=='concurrent':
  with concurrent.futures.ThreadPoolExecutor(2) as ex: results=list(ex.map(lambda f:f(),actions))
 else:results=[f() for f in actions]
 check('Business echo '+order+' records both successful deliveries',all(x[0]==200 for x in results))
 check('Business echo '+order+' appears only once',sum(m.get('content')==job['text'] for m in get('yelp-thread:'+lead)['messages'])==1)
for order in ['event-first','receipt-first','concurrent']:race_case(order)
(root/'work').mkdir(exist_ok=True)
result={'mode':'LOCAL endpoint tests with synthetic delivery receipts; no real Yelp send','passed':len(checks),'checks':checks,'at':now()}
(root/'work/manual-relay-local-results.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result,indent=2))
