import {mountLogViewer} from './log-viewer.js';
import {mountAndroidApk} from './android-apk.js';
import {mountDiagnostics} from './diagnostics.js';
import {mountAutostart} from './autostart.js?v=3';
import {mountAccountUpgrades} from './account-upgrades.js?v=16';
import {mountInstanceEditor} from './instance-editor.js?v=1';
import {createUpdateNotice} from './update-notice.js?v=1';
import {updatesMarkup} from './updates.js';
import {renderAccountStatistics} from './account-statistics.js?v=3';
import {updateAccountDom,syncAccountOptions} from './account-dom.js';
import {createAccountRefresh} from './account-refresh.js';
import { statisticsSummary } from './statistics-summary.js?v=2';
import { structuredControl, structuredValue } from './profile-controls.js';
import { runtimeFromStats, runtimeAt } from './runtime.js?v=2';
import { createPerformanceHistory, performanceSvg } from './performance-chart.js?v=2';
import { createVideoLiveView } from './video-live.js';
import { icon, hydrateIcons } from './icons.js';
const $=id=>document.getElementById(id);
const localHost=h=>['localhost','127.0.0.1','[::1]'].includes(h)||/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
const localAgentOrigin=(localHost(location.hostname)||location.hostname.endsWith('.ts.net')||location.hostname.endsWith('.trycloudflare.com'))?location.origin:'';
let base=localAgentOrigin||localStorage.getItem('acbot.agent')||sessionStorage.getItem('acbot.agent')||'',token=sessionStorage.getItem('acbot.token')||'',status=null,period='session',page='overview',stats=null,profile=null,category='',screenshotUrl=null;
let updateMonitoring=false;
const changes=new Map();
const performanceHistory=createPerformanceHistory();
const metrics=[['Runtime','runtime_seconds','clock','runtime'],['Gold','gold_gained','coin','gold'],['Elixir','elixir_gained','drop','elixir'],['Dark elixir','dark_gained','dark','dark'],['Attacks','total_attacks','swords','attacks']];
const resourceImages={gold:'assets/resource-gold.webp',elixir:'assets/resource-elixir.webp',dark:'assets/resource-dark-elixir.webp',attacks:'assets/resource-attacks.png',donations:'assets/resource-donations.png',walls:'assets/resource-walls.png'};
const compact=v=>v==null?'—':new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(v);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let telemetry=null,telemetryReceived=0,telemetryBusy=false;
function currentRuntime(id){const sample=telemetry?.instances.find(i=>i.id===id);return runtimeAt(sample?.runtime,performance.now()-telemetryReceived);}
function tickRuntimes(){document.querySelectorAll('[data-runtime-id]').forEach(el=>{const value=currentRuntime(el.dataset.runtimeId);el.textContent=value.label;el.title=value.estimated?'Live estimate · synchronized with ACBot':'Reported by ACBot';});}
async function refreshTelemetry(){if(!token||telemetryBusy||updateMonitoring)return;telemetryBusy=true;try{telemetry=await data('/api/telemetry');telemetryReceived=performance.now();connected(true);if(period==='session'){stats=telemetry.instances.find(i=>i.id===selected()?.id)?.snapshot||null;drawMetrics();}tickRuntimes();}catch{}finally{telemetryBusy=false;}}
let toastTimer;
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,6000);}
function connected(on){if(!on){stopScreen('Agent disconnected');diagnostics.disconnect();androidApk.reset();}$('connectionBadge').textContent=on?'Agent online':'Offline';$('connectionBadge').classList.toggle('on',on);$('sideDot').classList.toggle('on',on);$('agentState').replaceChildren(document.createTextNode(on?'PC agent connected':'Agent disconnected'));const small=document.createElement('small');small.textContent='Your PC is the control center';$('agentState').append(small);$('changePassword').disabled=!on;$('connectionButton').textContent=on?'Connection settings':'Connect agent';}
async function api(route,options={}){
  if(!base)throw Error('Connect your PC agent to use this feature.');
  const res=await fetch(base+route,{...options,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...options.headers}});
  if(!res.ok){const error=await res.json().catch(()=>({error:res.statusText}));if(res.status===401&&!updateMonitoring){connected(false);$('agentUrl').value=base;if(!$('connectDialog').open)$('connectDialog').showModal();}throw Error(error.error||'Request failed.');}return res;
}
const data=async(route,options)=> (await api(route,options)).json();
const post=(route,payload={})=>data(route,{method:'POST',body:JSON.stringify(payload)});
let frameBlob=null,snapshotAbort=null,mediaGeneration=0;
function showFrame(blob){
  if(!blob.size||!blob.type.startsWith('image/'))throw Error('The agent did not return an emulator image.');
  const previous=screenshotUrl;screenshotUrl=URL.createObjectURL(blob);frameBlob=blob;
  $('screenshot').src=screenshotUrl;$('screenshot').hidden=false;$('screenStage').querySelector('.empty').hidden=true;
  $('downloadCapture').disabled=false;if(previous)URL.revokeObjectURL(previous);
}
const openLiveVideo=(id,quality,signal)=>api('/api/instances/'+encodeURIComponent(id)+'/video?quality='+encodeURIComponent(quality),{signal});
const logViewer=mountLogViewer({root:$('logsPage'),get:data,icon,signedIn:()=>Boolean(token)});
const diagnostics=mountDiagnostics({root:$('diagnosticsPage'),get:data,open:openLiveVideo,icon,signedIn:()=>Boolean(token)});
const androidApk=mountAndroidApk({root:$('androidPage'),get:data,post,open:api,signedIn:()=>Boolean(token)});
const autostart=mountAutostart({root:$('autostartPage'),get:data,post,signedIn:()=>Boolean(token)});
const liveView=createVideoLiveView({
  video:$('liveVideo'),
  open:openLiveVideo,
  quality:()=>$('liveInterval').value,
  onState:(state,message)=>{
    const running=state==='live'||state==='connecting';
    const liveLabel=icon(running?'stop':'live')+(running?' Stop live':' Live view');$('liveToggle').innerHTML=liveLabel;$('liveQuick').innerHTML=liveLabel;
    $('liveToggle').classList.toggle('is-live',running);$('previewBadge').classList.toggle('on',running);
    $('previewBadge').textContent=state==='live'?'● LIVE':state==='connecting'?'Connecting…':state==='error'?'Unavailable':'Snapshot';
    $('captureTime').textContent=message;$('previewMode').textContent=running?'Live H.264 video · authenticated':'Authenticated · private';
    if(running){$('screenshot').hidden=true;$('screenStage').querySelector('.empty').hidden=true;}else{$('screenshot').hidden=!screenshotUrl;$('screenStage').querySelector('.empty').hidden=!!screenshotUrl;}
    if(state==='error')toast(message);
  }
});
function stopScreen(message){mediaGeneration++;snapshotAbort?.abort();snapshotAbort=null;liveView.stop(message);}
function toggleLive(){
  if(liveView.active){stopScreen('Live view stopped');return;}
  const instance=selected();if(!instance){toast('Select an emulator instance first.');return;}
  mediaGeneration++;snapshotAbort?.abort();snapshotAbort=null;liveView.start(instance.id);
}
async function takeScreenshot(){
  const instance=selected();if(!instance)return;stopScreen('Capturing screenshot…');
  const generation=mediaGeneration,controller=new AbortController();snapshotAbort=controller;
  $('capture').disabled=true;$('captureQuick').disabled=true;
  try{const response=await api('/api/instances/'+encodeURIComponent(instance.id)+'/screen',{signal:controller.signal});const blob=await response.blob();if(generation!==mediaGeneration)return;showFrame(blob);$('captureTime').textContent='Captured '+new Date().toLocaleTimeString();}
  catch(error){if(!controller.signal.aborted){$('captureTime').textContent='Screenshot unavailable';toast(error.message);}}
  finally{if(snapshotAbort===controller)snapshotAbort=null;renderInstance();}
}
function selected(){return status?.instances.find(i=>i.id===$('instanceSelect').value);}
function drawMetrics(){const values=stats?.available?stats.stats:{};$('statisticsDetails').innerHTML=statisticsSummary(values);$('metrics').innerHTML=metrics.map(([label,key,symbol,variant])=>{const runtime=variant==='runtime'?(period==='session'?currentRuntime(selected()?.id):runtimeFromStats(values)):null;return `<div class="metric ${variant}"><div class="metric-label"><span class="metric-symbol ${resourceImages[variant]?'resource-image':''}">${resourceImages[variant]?`<img src="${resourceImages[variant]}" alt="" width="28" height="28">`:icon(symbol)}</span>${label}</div><div class="metric-value" ${runtime&&period==='session'?`data-runtime-id="${esc(selected()?.id)}"`:""} title="${runtime?'Working time reported by ACBot':values[key]==null?'No data':esc(new Intl.NumberFormat('en-US').format(values[key]))}">${runtime?runtime.label:compact(values[key])}</div><small>${(runtime?!runtime.available:values[key]==null)?'Waiting for ACBot data':runtime?.estimated?'Live estimate · synced with ACBot':period==='daily'?'Latest recorded day':'This session'}</small></div>`;}).join('');$('statsSource').textContent=stats?.available?`${stats.source} · ${stats.date||'Latest recorded session'} · Updated from ACBot`:(stats?.message||'Statistics are read directly from ACBot.');
  if(stats?.available&&selected()){
    const key=selected().id+':'+period+':'+(period==='daily'?(stats.date||stats.stats.day_key||''):(stats.stats.session_key||''));
    $('performancePlot').innerHTML=performanceSvg(performanceHistory.record(key,stats.stats),{compact:matchMedia('(max-width:900px)').matches});
  }else $('performancePlot').innerHTML='<div class="empty compact">Waiting for performance data.</div>';
  $('chartPeriodLabel').textContent=period==='daily'?'(daily totals)':'(current session)';
}
function fillSelect(select,items,placeholder){const previous=select.value;select.innerHTML=items.length?items.map(i=>`<option value="${esc(i.id)}">${esc(i.label||i.name)}</option>`).join(''):`<option value="">${placeholder}</option>`;if(items.some(i=>i.id===previous))select.value=previous;}
function renderInstance(){
  const instance=selected(),instances=status?.instances||[];
  $('instanceName').textContent=instance?.label||'No instance selected';$('instanceBadge').textContent=instance?.adbConnected?'Online':'Offline';$('instanceBadge').classList.toggle('on',!!instance?.adbConnected);
  $('instanceDescription').textContent=instance?`${instance.version==='basic'?'ACBot Basic':'ACBot Pro'} · ${instance.device||'ADB device not configured'}`:'Choose an instance to manage your bot.';
  $('screenInstance').textContent=instance?instance.label+' · '+(instance.adbConnected?'Emulator connected':'Waiting for emulator'):'Select an instance to get a closer look';
  $('fleetCount').textContent=instances.length?instances.filter(i=>i.adbConnected).length+' / '+instances.length+' ONLINE':'NO INSTANCES CONFIGURED';
  $('instanceFleet').innerHTML=instances.length?instances.map(i=>`<button class="instance-chip ${i.id===instance?.id?'selected':''}" data-instance="${esc(i.id)}" aria-pressed="${i.id===instance?.id}"><span class="chip-icon">${icon('monitor')}</span><span class="chip-copy"><strong>${esc(i.label)}</strong><small><i class="${i.adbConnected?'on':''}"></i>${i.adbConnected?'Emulator online':'Emulator offline'}</small></span><span class="chip-arrow">${icon('chevron')}</span></button>`).join(''):'<div class="fleet-empty">Connect your PC agent to load your instances.</div>';
  $('instancesGrid').innerHTML=instances.length?instances.map(i=>`<section class="instance-card"><div class="instance-card-icon">${icon('monitor')}</div><h2>${esc(i.label)}</h2><span class="badge ${i.adbConnected?'on':''}">${i.adbConnected?'Emulator online':'Emulator offline'}</span><p>${i.version==='basic'?'ACBot Basic':'ACBot Pro'}<br>${esc(i.device||'ADB device not configured')}</p><p class="instance-runtime">${icon('clock')}<span>Runtime</span><strong data-runtime-id="${esc(i.id)}">${esc(currentRuntime(i.id).label)}</strong><small>Latest session</small></p><div class="instance-card-actions"><button class="primary" data-open-instance="${esc(i.id)}">Open controls ${icon('arrow')}</button><button data-edit-instance="${esc(i.id)}">${icon('settings')} Edit instance</button></div></section>`).join(''):'<div class="empty">Connect your PC agent to load your instances.</div>';
  document.querySelectorAll('[data-action]').forEach(b=>b.disabled=!instance);$('capture').disabled=!instance||!!snapshotAbort;$('captureQuick').disabled=!instance||!!snapshotAbort;$('liveQuick').disabled=!instance;$('liveToggle').disabled=!instance;
}
let refreshBusy=false;
async function refresh(){if(!token||refreshBusy||updateMonitoring)return;void refreshTelemetry();refreshBusy=true;try{status=await data('/api/status');connected(true);fillSelect($('instanceSelect'),status.instances,'No instances configured');fillSelect($('profileInstance'),status.instances,'Configure an instance first');diagnostics.setInstances(status.instances,selected()?.id);const previousLog=$('logSelect').value;syncAccountOptions($('logSelect'),[{id:'console',label:'Monitor console'},...status.logs.map(l=>({id:l.name,label:l.name}))]);if(previousLog!==$('logSelect').value)logViewer.refresh();$('botState').textContent=status.botRunning?'Discord monitor running':'Discord monitor stopped';$('botDot').classList.toggle('on',status.botRunning);$('lastUpdated').textContent='Last checked '+new Date().toLocaleTimeString();renderInstance();void refreshStats();void consoleActivity();void updateNotice.poll();}catch(error){connected(false);toast(error.message);}finally{refreshBusy=false;}}
async function refreshStats(){if(period==='session'){if(telemetry){stats=telemetry.instances.find(i=>i.id===selected()?.id)?.snapshot||null;drawMetrics();}return refreshTelemetry();}const instance=selected();const result=instance?await data(`/api/instances/${encodeURIComponent(instance.id)}/stats?period=${period}`).catch(error=>({message:error.message})):null;if(selected()?.id!==instance?.id)return;stats=result;drawMetrics();}
async function consoleActivity(){const result=await data('/api/console');const events=result.logs.slice(-4).reverse();$('activityList').className=events.length?'':'empty compact';$('activityList').innerHTML=events.length?events.map(event=>`<div class="activity-line"><time>${esc(new Date(event.time).toLocaleTimeString())}</time><span>${esc(event.text)}</span></div>`).join(''):icon('logs')+'<strong>A quiet moment.</strong><p>New monitor events will appear here.</p>';}
async function loadProfiles(){if(changes.size&&!confirm('Discard the unsaved profile changes?'))return;changes.clear();profile=null;updateSave();const id=$('profileInstance').value;if(!id)return;try{const result=await data(`/api/instances/${encodeURIComponent(id)}/profiles`);fillSelect($('profileSelect'),result.profiles.filter(p=>p.available),'No profiles available');await loadProfile();}catch(error){$('profileFields').textContent=error.message;}}
async function loadProfile(){if(changes.size&&!confirm('Discard the unsaved profile changes?'))return;const id=$('profileInstance').value,name=$('profileSelect').value;if(!id||!name)return;try{profile=await data(`/api/instances/${encodeURIComponent(id)}/profiles/${encodeURIComponent(name)}/config`);changes.clear();category=profile.fields[0]?.category||'';$('profileNotice').hidden=true;$('restartInstance').hidden=true;drawProfile();updateSave();}catch(error){toast(error.message);}}
function drawProfile(){if(!profile)return;const metadata=profile.metadata||{};$('profileMetadata').textContent=(metadata.townHall?'Town Hall '+metadata.townHall:'Town Hall not recorded')+(metadata.builderHall?' · Builder Hall '+metadata.builderHall:'')+' · Read from ACBot';const categories=[...new Set(profile.fields.map(f=>f.category))];$('profileCategories').innerHTML=categories.map(c=>`<button class="${c===category?'active':''}" data-category="${esc(c)}">${esc(c)}<span class="category-count">${profile.fields.filter(f=>f.category===c).length}</span></button>`).join('');const search=$('profileSearch').value.toLowerCase();const fields=profile.fields.filter(f=>(search?f.label.toLowerCase().includes(search)||f.key.toLowerCase().includes(search):f.category===category));const rows=fields.map((f,index)=>{
  const value=changes.has(f.key)?changes.get(f.key):f.value;let input;
  const structured=structuredControl(f,value);
  if(structured)input=structured;
  else if(typeof f.value==='boolean'){input=`<label class="boolean-control"><span>${value?'Enabled':'Disabled'}</span><input type="checkbox" role="switch" data-field="${esc(f.key)}" aria-label="${esc(f.label)}" ${value?'checked':''}></label>`;}
  else if(f.choices){input=`<select data-field="${esc(f.key)}" aria-label="${esc(f.label)}">${f.choices.map(v=>`<option value="${esc(JSON.stringify(v))}" ${JSON.stringify(v)===JSON.stringify(value)?'selected':''}>${esc(v||'None')}</option>`).join('')}</select>`;}
  else if(value!==null&&typeof value==='object')input=`<textarea data-field="${esc(f.key)}" spellcheck="false" aria-label="${esc(f.label)}">${esc(JSON.stringify(value,null,2))}</textarea>`;
  else input=`<input data-field="${esc(f.key)}" type="${typeof value==='number'?'number':'text'}" value="${esc(value)}" aria-label="${esc(f.label)}">`;
  return `<div class="profile-field ${changes.has(f.key)?'dirty':''}"><label>${esc(f.label)}<small>${esc(f.display)}</small></label>${input}</div>`;
}).join('')||'<div class="empty">No matching options.</div>';$('profileFields').innerHTML=`<div class="profile-section-heading"><h2>${esc(search?'Search results':category)}</h2><small>${fields.length} options</small></div>`+rows;}
function updateSave(){$('saveProfile').disabled=!changes.size;$('changeCount').textContent=changes.size?'('+changes.size+')':'';}
const accountQuery=()=>({instance:$('accountInstance').value,range:$('accountRange').value,source:$('accountSource').value,profile:$('accountProfile').value});
const accountUpgrades=mountAccountUpgrades({root:$('upgradesPage'),configuredInstances:()=>status?.instances||[],get:data,signedIn:()=>Boolean(token)});
const accountLoader=createAccountRefresh({
 request:(query,signal)=>data('/api/accounts?'+new URLSearchParams({instance:query.instance,range:query.range,source:query.source}),{signal}),
 render:result=>{
  syncAccountOptions($('accountInstance'),[{id:'',label:'All instances'},...(status?.instances?.length?status.instances:result.instances)]);
  const profiles=[...new Set([...result.accounts.map(a=>a.profile),...result.turns.map(t=>t.profile)])].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
  syncAccountOptions($('accountProfile'),[{id:'',label:'All accounts'},...profiles.map(p=>({id:p,label:p}))]);
  const filter=$('accountProfile').value;updateAccountDom($('accountStatistics'),renderAccountStatistics({...result,accounts:result.accounts.filter(a=>!filter||a.profile===filter),turns:result.turns.filter(t=>!filter||t.profile===filter)}));
 },
 onState:(state,value)=>{
  if(state==='loading')$('accountsUpdateStatus').textContent='Refreshing…';
  else if(state==='error')$('accountsUpdateStatus').textContent='Could not refresh · showing previous data';
  else if(state==='updated')$('accountsUpdateStatus').textContent='Updated '+new Date(value).toLocaleTimeString()+(accountLoader.paused?' · paused':' · every 15s');
  else $('accountsUpdateStatus').textContent=state==='paused'?'Updates paused · read at your own pace':'Updates every 15s';
 }
});
function refreshAccounts(options){if(!token||updateMonitoring)return;return accountLoader.load(accountQuery(),options);}
function accountFilterChanged(){void refreshAccounts({force:true});}
$('accountInstance').onchange=()=>{$('accountProfile').value='';accountFilterChanged();};$('accountRange').onchange=accountFilterChanged;$('accountSource').onchange=accountFilterChanged;$('accountProfile').onchange=accountFilterChanged;
$('accountsRefresh').onclick=()=>void refreshAccounts({force:true});
function accountPause(paused){accountLoader.pause(paused);sessionStorage.setItem('acbot.accountsPaused',String(paused));$('accountsPause').textContent=paused?'Resume updates':'Pause updates';$('accountsPause').setAttribute('aria-pressed',String(paused));}
$('accountsPause').onclick=()=>{const paused=!accountLoader.paused;accountPause(paused);if(!paused)void refreshAccounts({force:true});};
if(sessionStorage.getItem('acbot.accountsPaused')==='true')accountPause(true);
function setPage(next){const previousPage=page;if(next!=='overview')stopScreen('Live view paused — return to Overview to resume');page=next;$('mobileMore').classList.toggle('active',['logs','diagnostics','autostart','android','upgrades','profiles','updates','settings'].includes(next));if(previousPage!==next&&matchMedia('(max-width:900px)').matches)window.scrollTo({top:0,behavior:'instant'});document.querySelectorAll('.page').forEach(el=>el.classList.toggle('active',el.id===next+'Page'));document.querySelectorAll('[data-page]').forEach(el=>el.classList.toggle('active',el.dataset.page===next));$('pageName').textContent={overview:'Overview',updates:'Updates',accounts:'Account statistics',upgrades:'Upgrades',logs:'Live logs',diagnostics:'Diagnostics',autostart:'AutoStart',android:'Android APK',profiles:'Profiles',settings:'Settings',instances:'Instances'}[next];if(next==='settings'&&!$('settingsFrame').getAttribute('src'))$('settingsFrame').src='settings/';if(next==='profiles'&&token&&!profile)loadProfiles();if(next==='logs')logViewer.show();else logViewer.hide();if(next==='diagnostics')diagnostics.show();else diagnostics.hide();if(next==='autostart')autostart.show();else autostart.hide();if(next==='android')androidApk.show();else androidApk.hide();if(next==='accounts')void refreshAccounts({force:true});else accountLoader.stop();if(next==='upgrades')accountUpgrades.show();else accountUpgrades.hide();if(next==='updates')void showUpdates();else setTimeout(()=>updateNotice.present(),0);}
document.querySelectorAll('[data-page]').forEach(el=>el.onclick=()=>setPage(el.dataset.page));document.querySelectorAll('[data-go]').forEach(el=>el.onclick=()=>{if($('mobileMenu').open)$('mobileMenu').close();if(el.dataset.configSection){const frame=$('settingsFrame');const section=el.dataset.configSection;if(!frame.getAttribute('src')||frame.contentWindow.location.href==='about:blank')frame.src='settings/#'+section;else if(frame.contentWindow.location.hash==='#'+section)frame.contentDocument.querySelector('[data-config-tab='+section+']')?.click();else frame.contentWindow.location.hash=section;}setPage(el.dataset.go);});
document.querySelectorAll('.brand[href="#overview"]').forEach(el=>el.onclick=event=>{event.preventDefault();setPage('overview');});
document.querySelectorAll('[data-period]').forEach(el=>el.onclick=()=>{period=el.dataset.period;document.querySelectorAll('[data-period]').forEach(b=>b.classList.toggle('active',b===el));refreshStats();});
function clearScreenshot(){stopScreen('Live view stopped');frameBlob=null;$('downloadCapture').disabled=true;if(screenshotUrl)URL.revokeObjectURL(screenshotUrl);screenshotUrl=null;$('screenshot').removeAttribute('src');$('screenshot').hidden=true;$('screenStage').querySelector('.empty').hidden=false;$('captureTime').textContent='No screenshot captured';}
$('instanceSelect').onchange=()=>{clearScreenshot();renderInstance();refreshStats();};$('refresh').onclick=refresh;
$('instancesGrid').onclick=event=>{const edit=event.target.closest('[data-edit-instance]');if(edit){void instanceEditor.open(edit.dataset.editInstance);return;}const button=event.target.closest('[data-open-instance]');if(button){$('instanceSelect').value=button.dataset.openInstance;$('instanceSelect').dispatchEvent(new Event('change'));setPage('overview');}};
$('instanceFleet').onclick=event=>{const button=event.target.closest('[data-instance]');if(button){$('instanceSelect').value=button.dataset.instance;$('instanceSelect').dispatchEvent(new Event('change'));}};
$('startMonitor').onclick=async()=>{try{await post('/api/bot/start');toast('Monitor started.');await refresh();}catch(e){toast(e.message);}};
$('stopMonitor').onclick=async()=>{try{await post('/api/bot/stop');toast('Monitor stopped.');await refresh();}catch(e){toast(e.message);}};
document.querySelectorAll('[data-action]').forEach(button=>button.onclick=async()=>{const instance=selected();if(!instance)return;button.disabled=true;try{if(button.dataset.action==='start'){await post('/api/autostart',{instances:[instance.id]});setPage('autostart');return;}const result=await post(`/api/instances/${encodeURIComponent(instance.id)}/actions`,{action:button.dataset.action});toast(result.output||'Action completed.');}catch(e){toast(e.message);}finally{renderInstance();}});
$('liveInterval').onchange=()=>{if(liveView.active&&selected())liveView.start(selected().id);};
$('capture').onclick=takeScreenshot;$('captureQuick').onclick=takeScreenshot;$('liveToggle').onclick=toggleLive;$('liveQuick').onclick=toggleLive;
$('downloadCapture').onclick=()=>{if(!frameBlob)return;const link=document.createElement('a');const url=URL.createObjectURL(frameBlob);link.href=url;link.download='acbot-'+(selected()?.id||'emulator')+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.png';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('fullscreenPreview').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.querySelector('.screen-panel').requestFullscreen();}catch(error){toast('Fullscreen is not available in this browser.');}};
$('connectionButton').onclick=()=>{$('agentUrl').value=base;$('connectDialog').showModal();};$('closeConnect').onclick=()=>$('connectDialog').close();$('userMenu').onclick=()=>$('connectionButton').click();
$('connectForm').onsubmit=async event=>{event.preventDefault();$('loginError').textContent='';const button=event.submitter;button.disabled=true;try{const endpoint=new URL($('agentUrl').value);if(!['https:','http:'].includes(endpoint.protocol)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw Error('Enter a valid HTTP or HTTPS agent address.');if(endpoint.protocol!=='https:'&&!localHost(endpoint.hostname))throw Error('Use HTTPS for a remote PC agent.');const response=await fetch(endpoint.origin+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:$('agentPassword').value})});const result=await response.json();if(!response.ok)throw Error(result.error);clearScreenshot();diagnostics.reset();base=endpoint.origin;token=result.token;localStorage.setItem('acbot.agent',base);sessionStorage.setItem('acbot.agent',base);sessionStorage.setItem('acbot.token',token);$('agentPassword').value='';$('settingsFrame').removeAttribute('src');$('connectDialog').close();logViewer.reset();autostart.reset();androidApk.reset();if(page==='android')androidApk.show();accountUpgrades.reset();accountUpgrades.tick(true);await refresh();logViewer.refresh();}catch(e){$('loginError').textContent=e.message;}finally{button.disabled=false;}};
$('disconnect').onclick=async()=>{instanceEditor.reset();updateNotice.reset();$('updateNoticeDialog').close();accountLoader.stop();$('accountStatistics').textContent='Connect your PC agent to load account statistics.';try{await post('/api/logout');}catch{}token='';telemetry=null;status=null;stats=null;profile=null;changes.clear();sessionStorage.removeItem('acbot.token');connected(false);drawMetrics();renderInstance();clearScreenshot();logViewer.reset();diagnostics.reset();autostart.reset();accountUpgrades.reset();updateSave();$('settingsFrame').removeAttribute('src');$('activityList').textContent='Your monitor events will appear here.';$('botState').textContent='Monitor offline';$('botDot').classList.remove('on');$('connectDialog').close();toast('Disconnected.');};
$('profileInstance').onchange=loadProfiles;$('profileSelect').onchange=loadProfile;$('profileSearch').oninput=drawProfile;$('profileCategories').onclick=event=>{const button=event.target.closest('[data-category]');if(button){category=button.dataset.category;drawProfile();}};
$('profileFields').addEventListener('change',event=>{if(event.target.dataset.structured){const key=event.target.dataset.key,field=profile.fields.find(f=>f.key===key);try{const next=structuredValue(field,changes.has(key)?changes.get(key):field.value,Number(event.target.dataset.index),event.target.value,event.target.checked);if(JSON.stringify(next)===JSON.stringify(field.value))changes.delete(key);else changes.set(key,next);event.target.closest('.profile-field').classList.toggle('dirty',changes.has(key));updateSave();}catch(error){toast(error.message);}return;}const key=event.target.dataset.field;if(!key)return;const field=profile.fields.find(f=>f.key===key);try{let value;if(typeof field.value==='boolean'){value=event.target.checked;event.target.closest('.boolean-control').querySelector('span').textContent=value?'Enabled':'Disabled';}else if(field.choices)value=JSON.parse(event.target.value);else if(field.value!==null&&typeof field.value==='object')value=JSON.parse(event.target.value);else if(typeof field.value==='number'){if(!event.target.value.trim())throw Error('Enter a number.');value=Number(event.target.value);if(!Number.isFinite(value))throw Error('Enter a valid number.');}else value=event.target.value;if(JSON.stringify(value)===JSON.stringify(field.value))changes.delete(key);else changes.set(key,value);event.target.closest('.profile-field').classList.toggle('dirty',changes.has(key));updateSave();}catch(error){toast(error.message);}});
$('saveProfile').onclick=async()=>{const button=$('saveProfile');button.disabled=true;try{const result=await post(`/api/instances/${encodeURIComponent($('profileInstance').value)}/profiles/${encodeURIComponent($('profileSelect').value)}/config`,{session:profile.session,changes:Object.fromEntries(changes)});profile=result;changes.clear();drawProfile();$('profileNotice').hidden=false;$('profileNotice').textContent='Changes saved. A backup was created. Restart ACBot below when you are ready to apply them.';$('restartInstance').hidden=false;toast('Profile saved.');}catch(e){toast(e.message);}finally{updateSave();}};
$('restartInstance').onclick=async()=>{const b=$('restartInstance');b.disabled=true;try{await post(`/api/instances/${encodeURIComponent($('profileInstance').value)}/restart`);toast('ACBot restarted.');}catch(e){toast(e.message);}finally{b.disabled=false;}};
document.addEventListener('visibilitychange',()=>{if(document.hidden){stopScreen('Live view paused while this tab is hidden');diagnostics.suspend();androidApk.suspend();}});
window.addEventListener('pagehide',()=>{stopScreen('Live view stopped');diagnostics.suspend();androidApk.suspend();});
window.addEventListener('beforeunload',event=>{if(changes.size){event.preventDefault();event.returnValue='';}});
hydrateIcons();drawMetrics();renderInstance();$('agentUrl').placeholder=localAgentOrigin?'http://127.0.0.1:17942':'https://your-pc-agent-address';$('agentUrl').value=base;$('agentAddressLabel').hidden=!!base;if(token&&base)refresh();else $('connectDialog').showModal();
function updateClock(){$('localClock').textContent=new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});}updateClock();setInterval(updateClock,30000);
setInterval(()=>{if(token&&!document.hidden){if(page==='overview'||page==='instances'){void refreshTelemetry();if(period==='daily')void refreshStats();}if(page==='logs')logViewer.tick();if(page==='diagnostics')diagnostics.tick();if(page==='android')androidApk.tick();if(page==='autostart')autostart.tick();if(page==='upgrades')accountUpgrades.tick();}},2000);

setInterval(()=>{if(token&&!document.hidden)void refresh();},15000);
setInterval(()=>{if(token&&!document.hidden){tickRuntimes();accountUpgrades.tickClock();}},1000);

$('changePassword').disabled=!token;
$('changePassword').onclick=()=>{$('passwordForm').reset();$('passwordError').textContent='';$('passwordDialog').showModal();};
$('closePassword').onclick=()=>$('passwordDialog').close();
$('passwordForm').onsubmit=async event=>{event.preventDefault();const button=event.submitter;$('passwordError').textContent='';if($('newPassword').value!==$('confirmPassword').value){$('passwordError').textContent='The passwords do not match.';return;}button.disabled=true;try{const result=await post('/api/password',{currentPassword:$('currentPassword').value,newPassword:$('newPassword').value});token=result.token;sessionStorage.setItem('acbot.token',token);$('passwordForm').reset();$('passwordDialog').close();$('connectDialog').close();toast('Password updated. Other sessions have been signed out.');}catch(error){$('passwordError').textContent=error.message;}finally{button.disabled=false;}};

$('changeAgent').onclick=()=>{$('agentAddressLabel').hidden=!$('agentAddressLabel').hidden;};

let updateBusy=false;
async function showUpdates(check=false,includePreview=false){if(!token||updateBusy)return;updateBusy=true;try{const state=check?await post('/api/updates/check',{includePreview,force:true}):await data('/api/updates');$('updatesContent').innerHTML=updatesMarkup(state);$('updateCount').hidden=!state.release;if(state.release)updateNotice.acknowledge(state.release.version);$('checkUpdates').onclick=()=>showUpdates(true,$('includePreview').checked);$('installUpdate')?.addEventListener('click',()=>beginUpdate(false,state.release.version));$('rollbackUpdate')?.addEventListener('click',()=>beginUpdate(true,state.rollback.version));}catch(error){$('updatesContent').textContent=error.message;}finally{updateBusy=false;}}
async function beginUpdate(rollback,version){if(!confirm((rollback?'Restore ':'Install ')+version+'? The agent will restart. Your settings and statistics will be preserved.'))return;updateMonitoring=true;document.querySelectorAll('#updatesContent button').forEach(button=>button.disabled=true);$('updateProgress').textContent=rollback?'Preparing the previous version…':'Downloading and verifying the release…';const progressTimer=setInterval(()=>{void data('/api/updates').then(state=>{if($('updateProgress'))$('updateProgress').textContent=state.operation?.message||'Preparing update…';}).catch(()=>{});},1000);try{const result=await post(rollback?'/api/updates/rollback':'/api/updates/install',{version});clearInterval(progressTimer);stopScreen('Agent update in progress');$('updateProgress').textContent='Restarting the agent. Keep this page open…';const until=Date.now()+5*60000;async function poll(){try{const response=await fetch(base+'/api/update-health?job='+encodeURIComponent(result.job));if(response.ok){const progress=await response.json();$('updateProgress').textContent=progress.message;if(['completed','rolled-back'].includes(progress.phase)){updateMonitoring=false;toast(progress.message);setTimeout(()=>location.reload(),1600);return;}if(progress.phase==='error'){updateMonitoring=false;toast(progress.message);return;}}}catch{}if(Date.now()<until)setTimeout(poll,1000);else{updateMonitoring=false;$('updateProgress').textContent='The update is taking longer than expected. Reopen ACBot Web Monitor.exe to check or recover the installation.';}}void poll();}catch(error){clearInterval(progressTimer);updateMonitoring=false;toast(error.message);await showUpdates();}}
setTimeout(()=>{if(token&&base)void updateNotice.poll();},3000);

setInterval(()=>{if(token&&!document.hidden&&page==='accounts'&&!document.activeElement?.closest('#accountsPage .toolbar'))void refreshAccounts();},15000);

window.addEventListener('message',event=>{const frame=$('settingsFrame');if(event.origin!==location.origin||event.source!==frame.contentWindow||event.data?.type!=='acbot-settings-size')return;const height=Number(event.data.height);if(Number.isFinite(height)&&height>0&&height<50000)frame.style.height=Math.max(700,height)+'px';});

const updateNotice=createUpdateNotice({context:()=>({agent:base,session:token}),request:()=>post('/api/updates/check',{}),storage:localStorage,onStatus:state=>{$('updateCount').hidden=!state.release;},canShow:()=>!document.hidden&&!updateMonitoring&&page!=='updates'&&!changes.size&&!document.querySelector('dialog[open]')&&!document.activeElement?.matches('input,textarea,select')&&!(page==='settings'&&$('settingsFrame').contentDocument?.querySelector('#saveStatus[data-state="dirty"],#saveStatus[data-state="error"]')),show:state=>{$('updateNoticeVersion').textContent='Version '+state.release.version+' is ready';$('updateNoticeInstalled').textContent='You are using '+state.version;const notes=state.release.notes||'New improvements are ready for your monitor.';$('updateNoticeNotes').textContent=notes.slice(0,1600);$('updateNoticeDialog').showModal();}});
$('updateNoticeLater').onclick=()=>$('updateNoticeDialog').close();
$('updateNoticeOpen').onclick=()=>{$('updateNoticeDialog').close();setPage('updates');};
$('updateNoticeDialog').addEventListener('close',()=>updateNotice.dismiss());
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&token)void updateNotice.poll();});
setInterval(()=>{if(token&&!document.hidden&&!updateMonitoring)void updateNotice.poll();},30000);

$('mobileMore').onclick=()=>$('mobileMenu').showModal();$('closeMobileMenu').onclick=()=>$('mobileMenu').close();

const instanceEditor=mountInstanceEditor({request:data,post,onSaved:async result=>{const frame=$('settingsFrame');frame.contentWindow?.postMessage({type:'acbot-instance-saved'},location.origin);await refresh();toast(result.restartRequired?'Instance saved. Restart the Discord monitor in Settings to apply its new configuration.':'Instance saved.');}});
