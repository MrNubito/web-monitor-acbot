const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const host=require('./runtime-host'),{createAuth}=require('./auth.cjs'),{readStats}=require('./stats.cjs');
const engine=require('./agent/app/main'),editor=require('./agent/profile-config');
const instanceSettings=require('./instance-settings.cjs');
const runtimeTools=import('../web/runtime.js');
const {describeProfile,validateChange,readonly}=require('./profile-fields.cjs');
const {lanHosts}=require('./network.cjs');
const {createVideoService}=require('./video.cjs');
const {createLogIssueReader,consoleIssues}=require('./log-issues.cjs');
const {redact}=require('./agent/android-apk-monitor');
const {logSeverity}=require('../web/log-severity.js');
const {createAccountHistory}=require('./account-history.cjs');
const {createUpdater}=require('./updates.cjs');
const {createTelemetryReader}=require('./telemetry.cjs');
const {createMonitorLifecycle}=require('./monitor-lifecycle.cjs');
const {createInstanceAutostart}=require('./instance-autostart.cjs');
const {createAndroidDashboard}=require('./android-dashboard.cjs');
const {createUpgradeTimers}=require('./upgrade-timers.cjs');
const {readNativeAccounts,accountView}=require('./native-account-stats.cjs');
const webDir=path.resolve(__dirname,'../web');
const defaults='DISCORD_TOKEN=\nLOG_FILES=\nAUTOCONTROL_INSTANCES=\nANDROID_APK_INSTANCES=[]\nANDROID_APK_ENABLED=false\nAPP_AUTOSTART_BOT=false\nAUTOCONTROL_ENABLED=false\nMOBILE_CONTROL_ENABLED=false\nMOBILE_CONTROL_HOST=127.0.0.1\nMOBILE_CONTROL_PORT=17942\n';
if(!fs.existsSync(path.join(host.dataDir,'.env')))fs.writeFileSync(path.join(host.dataDir,'.env'),defaults,{mode:0o600});
engine.ensureRuntimeFiles();
const secretKey=key=>/token|password|secret|apiKey/i.test(key);
function createServer({auth=createAuth(host.dataDir),autostart=createInstanceAutostart({engine})}={}){
  const profileSessions=new Map();
  const readLogIssues=createLogIssueReader(engine.listMobileLogFiles);
  const upgrades=createUpgradeTimers({engine,dataDir:host.dataDir});upgrades.start();
  const lifecycle=createMonitorLifecycle({file:path.join(host.dataDir,'monitor-state.json'),engine,log:text=>host.recordLog('info',text)});lifecycle.begin();
  const configRevision=()=>crypto.createHash('sha256').update(fs.readFileSync(path.join(host.dataDir,'.env'))).digest('hex');
  async function launcherRequest(route,payload){let state;try{state=JSON.parse(fs.readFileSync(path.join(host.dataDir,'launcher-state.json'),'utf8'));}catch{throw Error('Open ACBot Web Monitor.exe to enable Windows recovery controls.');}const response=await fetch('http://127.0.0.1:'+state.controlPort+route,{method:payload?'POST':'GET',headers:{'X-Setup-Token':state.token,'Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(15000)});const result=await response.json();if(!response.ok)throw Error(result.error||'Launcher request failed.');return result;}

  const ownerFile=path.join(host.dataDir,'agent-owner.key');if(!fs.existsSync(ownerFile))try{fs.writeFileSync(ownerFile,crypto.randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});}catch{}
  const ownerKey=fs.readFileSync(ownerFile,'utf8').trim();
  const updater=createUpdater({root:path.resolve(__dirname,'..'),dataDir:host.dataDir});
  const video=createVideoService({engine});
  const android=createAndroidDashboard(engine);
  const accountHistory=createAccountHistory({file:path.join(host.dataDir,'account-history.db'),engine,readStats});accountHistory.start();
  let telemetryReader;
  async function telemetry(){const helpers=await runtimeTools;telemetryReader||=createTelemetryReader({engine,readStats,runtimeFromStats:helpers.runtimeFromStats});return telemetryReader();}
  const network=()=>{try{return JSON.parse(fs.readFileSync(path.join(host.dataDir,'network.json'),'utf8'));}catch{return {};}};
  const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
  async function body(req){let text='';for await(const chunk of req){text+=chunk;if(Buffer.byteLength(text)>1024*1024)throw Object.assign(Error('Request too large.'),{status:413});}try{return text?JSON.parse(text):{};}catch{throw Object.assign(Error('Invalid JSON.'),{status:400});}}
  const publicConfig=()=>({...Object.fromEntries(Object.entries(engine.configFromEnv()).map(([k,v])=>[k,secretKey(k)?'':v])),_revision:configRevision(),_tokenConfigured:!!engine.configFromEnv().discordToken});
  function instance(id){const found=engine.findMobileInstance(engine.mobileConfig(),decodeURIComponent(id));if(!found)throw Object.assign(Error('Instance not found.'),{status:404});return found;}
  function profileView(id,profile,token){
    for(const [key,value]of profileSessions)if(value.expires<Date.now())profileSessions.delete(key);
    if(profileSessions.size>=100)profileSessions.delete(profileSessions.keys().next().value);
    const root=engine.resolveAutoClashRootPath(instance(id));
    const snapshot=editor.readProfile(root,decodeURIComponent(profile));
    const sid=crypto.randomBytes(20).toString('hex');
    profileSessions.set(sid,{...snapshot,root,profile:decodeURIComponent(profile),instanceId:id,owner:token,expires:Date.now()+30*60000});
    const view=describeProfile(snapshot.config),recorded=readNativeAccounts(root,{range:'all'}).info[decodeURIComponent(profile)];if(recorded?.townHall)view.metadata.townHall=recorded.townHall;
    return {session:sid,profile:decodeURIComponent(profile),...view};
  }
  const server=http.createServer(async(req,res)=>{
    try{
      res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
      const cfg=network();
      const allowedOrigins=new Set([...(cfg.allowedOrigins||[]),...(process.env.WEB_ALLOWED_ORIGINS||'').split(',').filter(Boolean)]);
      const publicUrl=process.env.WEB_PUBLIC_URL||cfg.publicUrl;
      const trustedHosts=new Set(['127.0.0.1','localhost','[::1]',...lanHosts()]);if(publicUrl)trustedHosts.add(new URL(publicUrl).hostname);
      const url=new URL(req.url,'http://'+(req.headers.host||'localhost'));
      if(!trustedHosts.has(url.hostname))return json(res,403,{error:'Host is not configured. Set publicUrl in data/network.json.'});
      const origin=req.headers.origin;
      if(origin&&origin!==url.origin&&!allowedOrigins.has(origin))return json(res,403,{error:'This website origin is not allowed.'});
      if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');}
      if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Methods':'GET, POST, OPTIONS'});return res.end();}
      if(url.pathname==='/api/local-agent'){const key=String(req.headers['x-agent-owner']||'');const local=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);if(!local||key.length!==ownerKey.length||!crypto.timingSafeEqual(Buffer.from(key),Buffer.from(ownerKey)))return json(res,401,{error:'Unknown agent owner.'});if(req.method==='GET')return json(res,200,{app:'ACBotAgent',root:fs.realpathSync(path.resolve(__dirname,'..'))});if(req.method==='POST'&&server.stopGracefully){json(res,200,{ok:true});setImmediate(server.stopGracefully);return;}}
      if(url.pathname==='/api/update-health'&&req.method==='GET'){const result=updater.health(url.searchParams.get('job'));return json(res,result?200:401,result||{error:'Unknown update job.'});}
      if(url.pathname==='/api/login'&&req.method==='POST'){const {password}=await body(req);return json(res,200,auth.login(password,req.socket.remoteAddress));}
      if(url.pathname.startsWith('/api/')){
        const token=auth.authorized(req);if(!token)return json(res,401,{error:'Sign in to your PC agent.'});
        if(url.pathname==='/api/updates'&&req.method==='GET')return json(res,200,updater.status());
        if(url.pathname==='/api/updates/check'&&req.method==='POST'){const input=await body(req);return json(res,200,await updater.check({includePreview:input.includePreview===true,force:input.force===true}));}
        if(url.pathname==='/api/updates/install'&&req.method==='POST'){const input=await body(req);return json(res,200,await updater.prepare('install',{expectedVersion:input.version}));}
        if(url.pathname==='/api/updates/rollback'&&req.method==='POST'){const input=await body(req);return json(res,200,await updater.prepare('rollback',{expectedVersion:input.version}));}
        if(url.pathname==='/api/password'&&req.method==='POST'){const {currentPassword,newPassword}=await body(req);if(typeof newPassword!=='string'||newPassword.length<12||newPassword.length>256)throw Error('Use a password or phrase with 12 to 256 characters.');auth.login(currentPassword,req.socket.remoteAddress);auth.setPassword(newPassword);return json(res,200,auth.login(newPassword,req.socket.remoteAddress));}
        if(url.pathname==='/api/logout'&&req.method==='POST'){auth.logout(token);return json(res,200,{ok:true});}
        if(url.pathname==='/api/accounts'&&req.method==='GET')return json(res,200,accountView({engine,history:accountHistory,instance:url.searchParams.get('instance')||undefined,range:['today','week','all'].includes(url.searchParams.get('range'))?url.searchParams.get('range'):'today',profile:url.searchParams.get('profile')||undefined,source:url.searchParams.get('source')==='legacy'?'legacy':'auto'}));
        if(url.pathname==='/api/upgrade-observations'&&req.method==='GET')return json(res,200,upgrades.status({instance:url.searchParams.get('instance'),profile:url.searchParams.get('profile')}));
        if(url.pathname==='/api/telemetry'&&req.method==='GET')return json(res,200,await telemetry());
        if(url.pathname==='/api/status'&&req.method==='GET'){
          const config=engine.mobileConfig();
          const instances=await engine.getMobileInstancesStatus(config);
          const samples=await telemetry();
          for(const current of instances){
            const sample=samples.instances.find(item=>item.id===current.id);
            current.runtime=sample?.runtime||{available:false,seconds:null,label:'—'};current.runtimeSource=sample?.snapshot.source||null;
          }
          return json(res,200,{app:'ACBot Web Monitor',botRunning:engine.botRunning(),adbConnected:instances.some(i=>i.adbConnected),ldPlayerRunning:instances.some(i=>i.ldPlayerRunning),instances,logs:engine.mobileLogsConfig().map(engine.mobileLogSummary)});
        }
        if(url.pathname==='/api/system'&&req.method==='GET'){let launcher;try{launcher=await launcherRequest('/api/health');}catch(error){launcher={error:error.message};}return json(res,200,{monitor:lifecycle.state(),launcher});}
        if(url.pathname==='/api/system/recovery'&&req.method==='POST'){const input=await body(req);if(typeof input.enabled!=='boolean')throw Error('Choose whether recovery is enabled.');return json(res,200,await launcherRequest('/api/recovery',{enabled:input.enabled}));}
        if(url.pathname==='/api/bot/start'&&req.method==='POST')return json(res,200,lifecycle.start());
        if(url.pathname==='/api/bot/restart'&&req.method==='POST')return json(res,200,await lifecycle.restart());
        if(url.pathname==='/api/bot/stop'&&req.method==='POST')return json(res,200,lifecycle.stop());
        if(url.pathname==='/api/autostart'&&req.method==='GET')return json(res,200,autostart.status());
        if(url.pathname==='/api/autostart'&&req.method==='POST'){
          const input=await body(req);return json(res,202,autostart.start(input?.instances));
        }
        if(url.pathname==='/api/autostart/cancel'&&req.method==='POST'){
          const input=await body(req);return json(res,200,autostart.cancel(input?.id));
        }
        const settingsMatch=url.pathname.match(/^\/api\/instances\/([^/]+)\/settings$/);
        if(settingsMatch){const id=decodeURIComponent(settingsMatch[1]);
          if(req.method==='GET')return json(res,200,instanceSettings.view(engine.configFromEnv().autoControlInstances,id));
          if(req.method==='POST'){const input=await body(req),config=engine.configFromEnv(),updated=instanceSettings.update(config.autoControlInstances,id,input);engine.writeEnv({...config,autoControlInstances:updated});upgrades.enableExports();return json(res,200,{...instanceSettings.view(updated,id),restartRequired:engine.botRunning()});}
        }
        if(url.pathname==='/api/config'){
          if(req.method==='GET')return json(res,200,publicConfig());
          if(req.method==='POST'){
            const next=await body(req),previous=engine.configFromEnv();
            if(next._revision&&next._revision!==configRevision())return json(res,409,{error:'Settings changed in another window. Reload saved settings before saving again. Your edits have been kept.'});
            for(const [key,value]of Object.entries(next))if(typeof value==='string'&&/[\r\n]/.test(value))throw Error('Settings must not contain line breaks: '+key);
            if(next.logs&&!Array.isArray(next.logs))throw Error('Logs must be a list.');
            for(const item of next.logs||[])for(const value of Object.values(item))if(/[\r\n]/.test(String(value)))throw Error('Log settings must not contain line breaks.');
            for(const key of Object.keys(previous))if(secretKey(key)&&!next[key])next[key]=previous[key];
            engine.writeEnv({...previous,...next});upgrades.enableExports();return json(res,200,{...publicConfig(),...lifecycle.changed()});
          }
        }
        if(url.pathname==='/api/log-issues'&&req.method==='GET'){
          const source=url.searchParams.get('source')||'console';
          if(source==='console')return json(res,200,consoleIssues(host.logs));
          const log=engine.mobileLogsConfig().find(item=>item.name===source);
          if(!log)return json(res,404,{error:'Log source not found.'});
          return json(res,200,await readLogIssues(log.path));
        }
        if(url.pathname==='/api/console'&&req.method==='GET')return json(res,200,{logs:host.logs,botRunning:engine.botRunning()});
        if(url.pathname==='/api/android/workspace'&&req.method==='GET'){
          return json(res,200,await android.status(url.searchParams.get('instance')));
        }
        const apk=url.pathname.match(/^\/api\/android\/instances\/([^/]+)\/(screen|video|start|stop|cancel)$/);
        if(apk){
          const id=decodeURIComponent(apk[1]), action=apk[2];
          if(req.method==='POST'&&['start','stop','cancel'].includes(action))return json(res,202,android.action(id,action));
          if(req.method==='GET'&&action==='video')return await video.stream(android.media(id),req,res);
          if(req.method==='GET'&&action==='screen'){
            const image=await engine.captureMobileAdbScreen(engine.mobileConfig(),android.media(id));
            res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store'});
            return res.end(image);
          }
        }
        if(url.pathname==='/api/android/devices'&&req.method==='GET')return json(res,200,{devices:await host.handlers.get('android:devices')()});
        if(url.pathname==='/api/android/start'&&req.method==='POST'){const data=await body(req);return json(res,200,await host.handlers.get('android:autostart')(null,data.settings||engine.configFromEnv(),data.id));}
        if(url.pathname==='/api/android/cancel'&&req.method==='POST'){const data=await body(req);return json(res,200,await host.handlers.get('android:autostart-cancel')(null,data.device));}
        const videoMatch=url.pathname.match(/^\/api\/instances\/([^/]+)\/video$/);
        if(videoMatch&&req.method==='GET')return await video.stream(instance(videoMatch[1]),req,res);
        const instanceLog=url.pathname.match(/^\/api\/instances\/([^/]+)\/log$/);
        if(instanceLog&&req.method==='GET'){
          const selected=instance(instanceLog[1]);
          const root=engine.resolveAutoClashRootPath(selected);
          const log=root&&engine.resolveMobileLogFile(path.join(root,'logs'));
          const lines=log?engine.timestampMobileLogLines(log.filePath,100).split('\n').filter(Boolean):[];
          const rows=lines.map(text=>({text:redact(text),severity:logSeverity(text)}));
          return json(res,200,{name:selected.label,available:!!log,rows});
        }
        const stats=url.pathname.match(/^\/api\/instances\/([^/]+)\/stats$/);
        if(stats&&req.method==='GET'){const root=engine.resolveAutoClashRootPath(instance(stats[1]));if(!root)return json(res,200,{available:false,message:'Configure the ACBot folder first.'});return json(res,200,readStats(root,url.searchParams.get('period')==='daily'?'daily':'session'));}
        const profileList=url.pathname.match(/^\/api\/instances\/([^/]+)\/profiles$/);
        if(profileList&&req.method==='GET'){
          const selected=instance(profileList[1]),root=engine.resolveAutoClashRootPath(selected);
          const profileInfo=readNativeAccounts(root,{range:'all'}).info;
          const profiles=engine.listMobileProfiles(selected).map(item=>{
            let metadata={townHall:null,builderHall:null};
            if(item.available)try{metadata=describeProfile(editor.readProfile(root,item.id).config).metadata;}catch{}
            if(profileInfo[item.id]?.townHall)metadata.townHall=profileInfo[item.id].townHall;
            return {...item,metadata,label:item.name+(metadata.townHall?' · TH '+metadata.townHall:'')};
          });return json(res,200,{profiles});
        }
        const profile=url.pathname.match(/^\/api\/instances\/([^/]+)\/profiles\/([^/]+)\/config$/);
        if(profile){
          if(req.method==='GET')return json(res,200,profileView(profile[1],profile[2],token));
          if(req.method==='POST'){
            const data=await body(req),session=profileSessions.get(data.session);
            if(!session||session.expires<Date.now()||session.owner!==token||session.instanceId!==profile[1]||session.profile!==decodeURIComponent(profile[2]))return json(res,409,{error:'The editor session expired. Reload the profile.'});
            if(!data.changes||Array.isArray(data.changes)||typeof data.changes!=='object')throw Error('Invalid changes.');
            const changes=new Map();for(const [key,value]of Object.entries(data.changes)){
              if(!Object.hasOwn(session.config,key)||!editor.editable(key)||readonly.has(key))throw Error('Invalid option.');
              validateChange(describeProfile(session.config).fields.find(f=>f.key===key),value);
              const previous=session.config[key];
              if(typeof previous==='boolean'){if(typeof value!=='boolean')throw Error('Expected Enabled or Disabled.');changes.set(key,value);}
              else changes.set(key,editor.parseValue(previous,typeof value==='string'?value:JSON.stringify(value)));
            }
            try{const backup=changes.size?editor.saveProfile({...session,changes}):null;profileSessions.delete(data.session);return json(res,200,{ok:true,backup:backup?path.basename(backup):null,...profileView(profile[1],profile[2],token)});}
            catch(error){return json(res,409,{error:error.message});}
          }
        }
        const restart=url.pathname.match(/^\/api\/instances\/([^/]+)\/restart$/);
        if(restart&&req.method==='POST'){const selected=instance(restart[1]),config=engine.mobileConfig();await engine.runMobileAction(config,selected,'closeexe');await engine.runMobileAction(config,selected,'openexe');await engine.runMobileAction(config,selected,'start');return json(res,200,{ok:true,output:'ACBot restarted and Start pressed.'});}
        // The legacy agent remains behind authentication. It never opens a second HTTP listener.
        const allowed=/^\/api\/(status|logs(?:\/[^/]+\/tail)?|notifications|bot\/(start|stop)|instances\/[^/]+\/(actions|profiles|screen|live-view|live-h264)|fullscreen)$/;
        if(allowed.test(url.pathname))return await engine.handleMobileRequest(req,res);
        return json(res,404,{error:'Endpoint not found.'});
      }
      if(!['GET','HEAD'].includes(req.method))return json(res,405,{error:'Method not allowed.'});
      const decoded=decodeURIComponent(url.pathname),requested=decoded.endsWith('/')?decoded+'index.html':decoded;
      const file=path.resolve(webDir,'.'+requested);
      if(!file.startsWith(webDir+path.sep))return json(res,403,{error:'Invalid path.'});
      const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.webp':'image/webp','.svg':'image/svg+xml','.ico':'image/x-icon','.json':'application/json'};
      if(!fs.existsSync(file)||!fs.statSync(file).isFile()||!types[path.extname(file)])return json(res,404,{error:'Not found.'});
      res.writeHead(200,{'Content-Type':types[path.extname(file)],'Cache-Control':'no-cache'});if(req.method==='HEAD')return res.end();fs.createReadStream(file).pipe(res);
    }catch(error){if(!res.headersSent)json(res,error.status||400,{error:error.message});else res.end();}
  });
  server.on('close',()=>{upgrades.close();lifecycle.close();autostart.close();video.stopAll();accountHistory.close();});
  server.stopVideo=()=>video.stopAll();
  server.stopLifecycle=()=>{upgrades.close();lifecycle.close();autostart.close();};
  return server;
}
if(require.main===module){
  const port=Number(process.env.PORT||17942),server=createServer();
  const lan=process.argv.includes('--lan');
  server.listen(port,lan?'0.0.0.0':'127.0.0.1',()=>{console.log('Web Monitor ACBot: http://127.0.0.1:'+port);if(lan)for(const address of lanHosts())console.log('Local network: http://'+address+':'+port);});
  let stopping=false;const stop=()=>{if(stopping)return;stopping=true;server.stopLifecycle();server.stopVideo();engine.stopAll();server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),5000).unref();};
  server.stopGracefully=stop;
  process.on('message',message=>{if(message?.type==='shutdown')stop();});
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
module.exports={createServer};
