const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const os=require('node:os');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'acbot-web-test-'));
process.env.ACBOT_WEB_DATA=path.join(temp,'data');
const {createAuth}=require('../service/auth.cjs');
const {createServer}=require('../service/server.cjs');
const engine=require('../service/agent/app/main');
const {readStats}=require('../service/stats.cjs');
const {createUpgradeTimers}=require('../service/upgrade-timers.cjs');
let server;
after(async()=>{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}engine.stopAll();const target=path.resolve(temp);assert.ok(target.startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(target,{recursive:true,force:true});});
test('password hashes, rate limits, expiry and logout',()=>{
  let time=1000;const dir=path.join(temp,'auth');fs.mkdirSync(dir);const auth=createAuth(dir,{now:()=>time});
  assert.throws(()=>auth.setPassword('short'),/12 to 256/);auth.setPassword('a-strong-test-password');
  assert.ok(!fs.readFileSync(path.join(dir,'access.json'),'utf8').includes('a-strong-test-password'));
  for(let i=0;i<5;i++)assert.throws(()=>auth.login('wrong','blocked'),/Incorrect/);
  assert.throws(()=>auth.login('a-strong-test-password','blocked'),/Too many/);
  const session=auth.login('a-strong-test-password','good');const req={headers:{authorization:'Bearer '+session.token}};assert.ok(auth.authorized(req));time+=8*3600000;assert.equal(auth.authorized(req),false);
  const next=auth.login('a-strong-test-password','next');auth.logout(next.token);assert.equal(auth.authorized({headers:{authorization:'Bearer '+next.token}}),false);
});
test('the agent enables exports on startup and retries temporarily unavailable configurations',()=>{
  const venue=path.join(temp,'upgrade-export-startup');
  const first={id:'first',root:path.join(venue,'first')};
  const second={id:'second',root:path.join(venue,'second')};
  const configPath=item=>path.join(item.root,'profiles','config.json');
  for(const item of [first,second])fs.mkdirSync(path.dirname(configPath(item)),{recursive:true});
  const previous='\uFEFF{\r\n  "SAVE_UPGRADE_TIMERS": false,\r\n  "UNRELATED": {"level": 14}\r\n}\r\n';
  fs.writeFileSync(configPath(first),previous);
  fs.writeFileSync(configPath(second),'{');
  const timers=createUpgradeTimers({engine:{mobileConfig:()=>({instances:[first,second]}),resolveAutoClashRootPath:item=>item.root}});
  try{
    timers.start();
    const updated=fs.readFileSync(configPath(first),'utf8');
    assert(updated.startsWith('\uFEFF'));
    assert(updated.endsWith('\r\n'));
    assert.deepEqual(JSON.parse(updated.slice(1)),{SAVE_UPGRADE_TIMERS:true,UNRELATED:{level:14}});
    assert.deepEqual(timers.status().instances.map(item=>item.state),['waiting-file','config-error']);
    assert.equal(fs.readFileSync(configPath(second),'utf8'),'{');
    fs.writeFileSync(configPath(second),'{}');
    timers.enableExports();
    assert.equal(JSON.parse(fs.readFileSync(configPath(second),'utf8')).SAVE_UPGRADE_TIMERS,true);
    const backups=fs.readdirSync(path.dirname(configPath(first))).filter(name=>name.startsWith('config.json.bak-upgrade-timers-'));
    assert.equal(backups.length,1);
    assert.equal(fs.readFileSync(path.join(path.dirname(configPath(first)),backups[0]),'utf8'),previous);
  }finally{timers.close();}
});
test('authenticated API, secrets, profiles, conflicts and static-only serving',async()=>{
  const auth=createAuth(process.env.ACBOT_WEB_DATA);auth.setPassword('another-strong-test-password');server=createServer({auth});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const request=(url,options={})=>fetch(base+url,options);
  assert.equal((await request('/api/status')).status,401);assert.equal((await request('/api/accounts')).status,401);assert.equal((await request('/api/updates')).status,401);assert.equal((await request('/api/update-health?job=unknown')).status,401);
  assert.equal((await request('/api/instances/main/log')).status,401);
  assert.equal((await request('/api/autostart')).status,401);
  assert.equal((await request('/api/autostart',{method:'POST'})).status,401);
  assert.equal((await request('/api/android/workspace')).status,401);
  assert.equal((await request('/api/android/instances/test/stop',{method:'POST'})).status,401);
  assert.equal((await request('/api/upgrade-observations')).status,401);
  assert.equal((await request('/api/upgrade-observations',{method:'POST'})).status,401);
  assert.equal((await request('/api/bot/start',{method:'POST'})).status,401);
  assert.equal((await request('/api/login',{method:'POST',headers:{Origin:'https://evil.example','Content-Type':'application/json'},body:JSON.stringify({password:'another-strong-test-password'})})).status,403);
  const hostileHost=await new Promise((resolve,reject)=>require('node:http').get(base+'/api/status',{headers:{Host:'evil.example'}},res=>{res.resume();resolve(res.statusCode);}).on('error',reject));
  assert.equal(hostileHost,403);
  const login=await request('/api/login',{method:'POST',body:JSON.stringify({password:'another-strong-test-password'})});assert.equal(login.status,200);const {token}=await login.json();
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const api=async(url,body)=>{const res=await request(url,{headers,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
  const initial=await api('/api/status');assert.equal(initial.status,200);assert.deepEqual(initial.data.instances,[]);assert.equal(initial.data.botRunning,false);const updates=await api('/api/updates');assert.equal(updates.data.portable,false);assert.equal((await api('/api/updates/install',{})).status,400);const accountView=await api('/api/accounts');assert.equal(accountView.status,200);assert.deepEqual(accountView.data.accounts,[]);
  assert.deepEqual((await api('/api/autostart')).data,{instances:[],queue:null});
  assert.deepEqual((await api('/api/android/workspace')).data,{instances:[],adbReady:false,selected:null});
  assert.equal((await api('/api/android/instances/unknown/start',{})).status,404);
  assert.equal((await api('/api/autostart',{instances:['unknown']})).status,400);
  const upgrades=await api('/api/upgrade-observations');
  assert.equal(upgrades.status,200);
  assert.equal(upgrades.data.source,'acbot');
  assert.deepEqual(upgrades.data.captures,[]);
  assert.deepEqual(upgrades.data.instances,[]);
  assert.equal((await api('/api/upgrade-observations',{instance:null})).status,404);
  assert.equal((await request('/service/server.cjs')).status,404);assert.equal((await request('/data/.env')).status,404);
  const index=await request('/');assert.equal(index.status,200);assert.match(await index.text(),/<title>ACBot/);
  const settings=await request('/settings/');assert.match(await settings.text(),/bridge.js/);
  const acbot=path.join(temp,'acbot'),profilePath=path.join(acbot,'profiles','config.json');fs.mkdirSync(path.dirname(profilePath),{recursive:true});fs.writeFileSync(profilePath,JSON.stringify({FARMING_ENABLED:true,UPGRADE_WALLS:false,ATTACK_MIN_GOLD:100,TH_LEVEL:14,HOME_UPGRADE_SLOTS:['','','']}));
  const config=(await api('/api/config')).data;config.discordToken='test-secret-never-return-this';config.autoControlInstances=['main','Main',acbot,'','pro','false','auto',''].join('|');config.logs=[];
  assert.equal((await api('/api/config',config)).status,200);
  assert.equal(JSON.parse(fs.readFileSync(profilePath,'utf8')).SAVE_UPGRADE_TIMERS,true);
  assert.equal((await api('/api/upgrade-observations')).data.instances[0].state,'waiting-file');
  const timerPath=path.join(acbot,'profiles','upgrade_timers.json');
  const recordedAt=1796509018;
  fs.writeFileSync(timerPath,JSON.stringify({village:{
    updated:recordedAt,
    counts:{builder:{free:0,total:2},research:{free:0,total:1},pet:{free:1,total:1}},
    upgrades:[
      {kind:'builder',name:'Archer Tower',finishes_at:recordedAt+3151},
      {kind:'builder',name:'Archer Tower',finishes_at:recordedAt+4980},
      {kind:'research',name:'Electro Dragon',seconds_left:172800},
    ],
  }}));
  const native=(await api('/api/upgrade-observations?instance=main&profile=village')).data;
  assert.equal(native.instances[0].state,'available');
  assert(native.captures[0].rows.every(row=>row.trackedFrom===recordedAt*1000));
  assert.deepEqual(native.captures[0].counts.pet,{free:1,total:1});
  assert.deepEqual(native.captures[0].rows.map(item=>[item.kind,item.name,item.endsAt]),[
    ['builder','Archer Tower',(recordedAt+3151)*1000],
    ['builder','Archer Tower',(recordedAt+4980)*1000],
    ['research','Electro Dragon',(recordedAt+172800)*1000],
  ]);
  assert.deepEqual((await api('/api/upgrade-observations?profile=other')).data.captures,[]);
  fs.writeFileSync(timerPath,'{"village":');
  const rewriting=(await api('/api/upgrade-observations')).data;
  assert.equal(rewriting.instances[0].state,'read-error');
  assert.deepEqual(rewriting.captures,native.captures);
  fs.writeFileSync(timerPath,JSON.stringify({village:{updated:recordedAt+600,upgrades:[]}}));
  const refreshed=(await api('/api/upgrade-observations')).data;
  assert.equal(refreshed.captures[0].observedAt,(recordedAt+600)*1000);
  assert.deepEqual(refreshed.captures[0].rows,[]);
  const statsDir=path.join(acbot,'logs','stats');fs.mkdirSync(statsDir,{recursive:true});
  fs.writeFileSync(path.join(statsDir,'session-1.json'),JSON.stringify({runtime_seconds:44954,runtime:'12:29:14'}));
  const logRoute='/api/instances/main/log';
  assert.deepEqual((await api(logRoute)).data,{name:'Main',available:false,rows:[]});
  const otherRoot=path.join(temp,'other-acbot');
  fs.mkdirSync(path.join(otherRoot,'logs'),{recursive:true});
  const mainLog=path.join(acbot,'logs','log-2026-11-25_20-00.txt');
  fs.writeFileSync(mainLog,'20:00:01 | [UPGRADES] Suggested upgrade not found\n20:00:02 | [LICENSE] ❌ password private-value\n');
  fs.writeFileSync(path.join(otherRoot,'logs','log-2026-11-25_20-00.txt'),'20:00:07 | [ADB ERROR] tap timed out after 5s\n');
  const logConfig=(await api('/api/config')).data;
  const mainInstance=logConfig.autoControlInstances;
  logConfig.autoControlInstances+=';'+['other','Main',otherRoot,'','pro','false','auto',''].join('|');
  assert.equal((await api('/api/config',logConfig)).status,200);
  const mainLogResult=(await api(logRoute)).data;
  assert.deepEqual(mainLogResult.rows,[
    {text:'20:00:01 | [UPGRADES] Suggested upgrade not found',severity:'warning'},
    {text:'[Sensitive app log omitted]',severity:'error'},
  ]);
  const otherLogResult=(await api('/api/instances/other/log')).data;
  assert.deepEqual(otherLogResult.rows,[{text:'20:00:07 | [ADB ERROR] tap timed out after 5s',severity:'error'}]);
  assert.equal((await api('/api/instances/unknown/log')).status,404);
  assert.equal((await api('/api/config',{...(await api('/api/config')).data,autoControlInstances:mainInstance})).status,200);
  const runtimeStatus=await api('/api/status');assert.equal(runtimeStatus.data.instances[0].runtime.label,'12:29:14');assert.equal(runtimeStatus.data.instances[0].runtime.seconds,44954);
  const readConfig=await api('/api/config');assert.equal(readConfig.data.discordToken,'');assert.ok(!JSON.stringify(readConfig.data).includes('test-secret-never-return-this'));
  await api('/api/config',{...readConfig.data,discordToken:''});assert.equal(engine.configFromEnv().discordToken,'test-secret-never-return-this');
  const beforeSave=(await api('/api/config')).data;assert.equal((await api('/api/config',{...beforeSave,checkIntervalSeconds:'7'})).status,200);const conflictSave=await api('/api/config',{...beforeSave,checkIntervalSeconds:'9'});assert.equal(conflictSave.status,409);assert.equal(engine.configFromEnv().checkIntervalSeconds,'7');assert.ok(fs.existsSync(path.join(process.env.ACBOT_WEB_DATA,'.env.previous')));assert.equal((await api('/api/config',{fallbackChannelId:'bad\nDISCORD_TOKEN=injected'})).status,400);assert.equal(engine.configFromEnv().discordToken,'test-secret-never-return-this');assert.equal((await api('/api/system')).data.monitor.desiredRunning,false);
  const invalidStart=await api('/api/bot/start',{});assert.equal(invalidStart.status,400);assert.match(invalidStart.data.error,/Fallback channel/);assert.equal(engine.botRunning(),false);const runtimeBot=path.join(process.env.ACBOT_WEB_DATA,'bot.js'),runtimeStamp=fs.statSync(runtimeBot).mtimeMs;engine.ensureRuntimeFiles();engine.configFromEnv();assert.equal(fs.statSync(runtimeBot).mtimeMs,runtimeStamp);
  assert.equal((await request('/api/instances/main/settings')).status,401);const editInstance=(await api('/api/instances/main/settings')).data;assert.equal(editInstance.id,'main');const instanceInput=Object.fromEntries(Object.entries(editInstance).filter(([key])=>key!=='id'));const savedInstance=await api('/api/instances/main/settings',{...instanceInput,label:'Main renamed',device:'emulator-5554'});assert.equal(savedInstance.status,200);assert.equal(savedInstance.data.label,'Main renamed');assert.equal(savedInstance.data.id,'main');assert.equal(engine.configFromEnv().discordToken,'test-secret-never-return-this');assert.equal((await api('/api/instances/main/settings',instanceInput)).status,409);
  const route='/api/instances/main/profiles/__global__/config';let view=await api(route);assert.equal(view.status,200);assert.ok(view.data.fields.some(f=>f.label==='Upgrade Walls'));assert.equal(view.data.metadata.townHall,14);assert.ok(!view.data.fields.some(f=>f.key==='TH_LEVEL'));const profiles=await api('/api/instances/main/profiles');assert.equal(profiles.data.profiles[0].metadata.townHall,14);const forbidden=await api(route,{session:view.data.session,changes:{TH_LEVEL:15}});assert.equal(forbidden.status,400);
  fs.writeFileSync(profilePath,JSON.stringify({FARMING_ENABLED:true,UPGRADE_WALLS:false,ATTACK_MIN_GOLD:250}));
  const saved=await api(route,{session:view.data.session,changes:{UPGRADE_WALLS:true}});assert.equal(saved.status,200);assert.ok(saved.data.backup);assert.equal(JSON.parse(fs.readFileSync(profilePath)).ATTACK_MIN_GOLD,250);
  view=await api(route);const outside=JSON.parse(fs.readFileSync(profilePath));outside.ATTACK_MIN_GOLD=500;fs.writeFileSync(profilePath,JSON.stringify(outside));
  const conflict=await api(route,{session:view.data.session,changes:{ATTACK_MIN_GOLD:300}});assert.equal(conflict.status,409);assert.equal(JSON.parse(fs.readFileSync(profilePath)).ATTACK_MIN_GOLD,500);
  const wrongType=await api(route,{session:view.data.session,changes:{UPGRADE_WALLS:'yes'}});assert.equal(wrongType.status,400);
  const namedProfile=path.join(acbot,'profiles','demo');fs.mkdirSync(namedProfile);fs.writeFileSync(path.join(namedProfile,'config.json'),JSON.stringify({TH_LEVEL:10,FARMING_ENABLED:true}));const nativeDb=new (require('node:sqlite').DatabaseSync)(path.join(statsDir,'stats.db'));nativeDb.exec("CREATE TABLE session_stats(timestamp INTEGER);CREATE TABLE profile_daily(profile TEXT,day_key TEXT,total_attacks INTEGER,potions_used INTEGER,last_seen INTEGER);CREATE TABLE profile_info(profile TEXT PRIMARY KEY,town_hall INTEGER,last_seen INTEGER);INSERT INTO profile_daily VALUES('demo','2026-11-14',19,2,1794636378);INSERT INTO profile_info VALUES('demo',18,1794636378)");nativeDb.close();const nativeView=await api('/api/accounts?range=all');assert.equal(nativeView.data.mode,'acbot');assert.equal(nativeView.data.accounts[0].counters.total_attacks,19);assert.equal(nativeView.data.accounts[0].townHall,18);const nativeProfile=await api('/api/instances/main/profiles/demo/config');assert.equal(nativeProfile.data.metadata.townHall,18);
  assert.equal((await api('/api/password',{currentPassword:'wrong',newPassword:'a-new-test-passphrase'})).status,401);assert.equal((await api('/api/config')).status,200);assert.equal((await api('/api/password',{currentPassword:'another-strong-test-password',newPassword:'short'})).status,400);const changed=await api('/api/password',{currentPassword:'another-strong-test-password',newPassword:'a-new-test-passphrase'});assert.equal(changed.status,200);assert.ok(changed.data.token);assert.equal((await api('/api/config')).status,401);const newHeaders={Authorization:'Bearer '+changed.data.token};assert.equal((await request('/api/config',{headers:newHeaders})).status,200);assert.equal((await request('/api/logout',{method:'POST',headers:newHeaders})).status,200);
});
test('statistics read JSON and SQLite including the latest recorded day',()=>{
  const root=path.join(temp,'stats-fixture'),dir=path.join(root,'logs','stats');fs.mkdirSync(dir,{recursive:true});
  assert.equal(readStats(root).available,false);
  fs.writeFileSync(path.join(dir,'session-1.json'),JSON.stringify({total_attacks:3,gold_gained:1000}));assert.equal(readStats(root).stats.total_attacks,3);
  fs.writeFileSync(path.join(dir,'daily_totals.json'),JSON.stringify({'2026-11-08':{total_attacks:9}}));assert.equal(readStats(root,'daily').stats.total_attacks,9);
  const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(path.join(dir,'stats.db'));db.exec('CREATE TABLE session_stats (day_key TEXT, timestamp INTEGER, total_attacks INTEGER, gold_gained INTEGER)');
  const insert=db.prepare('INSERT INTO session_stats VALUES (?, ?, ?, ?)');insert.run('2026-11-08',1,3,100);insert.run('2026-11-09',2,5,200);insert.run('2026-11-09',3,7,300);db.close();
  assert.equal(readStats(root).stats.total_attacks,7);assert.equal(readStats(root,'daily').stats.total_attacks,12);assert.equal(readStats(root,'daily').stats.gold_gained,500);
});
