const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { randomUUID } = require('node:crypto');

// ADB screenshots and bundled templates are ordinary 8-bit RGB/RGBA PNGs.
function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw Error('Invalid Android screenshot.');
  let width, height, channels; const parts = [];
  for (let at = 8; at + 12 <= buffer.length;) {
    const size = buffer.readUInt32BE(at), type = buffer.toString('ascii', at + 4, at + 8);
    if (at + size + 12 > buffer.length) throw Error('Incomplete PNG.');
    const data = buffer.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (data[8] !== 8 || !channels || data[12] !== 0 || width * height > 12000000) throw Error('Unsupported screenshot format.');
    } else if (type === 'IDAT') parts.push(data);
    at += size + 12;
  }
  if (!width || !height || !channels) throw Error('Missing screenshot header.');
  const stride = width * channels, raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw Error('Invalid screenshot size.');
  const pixels = Buffer.alloc(stride * height);
  const paeth = (a,b,c) => { const p = a+b-c, x = Math.abs(p-a), y = Math.abs(p-b), z = Math.abs(p-c); return x <= y && x <= z ? a : y <= z ? b : c; };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw Error('Invalid PNG filter.');
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x, a = x >= channels ? pixels[i-channels] : 0, b = y ? pixels[i-stride] : 0, c = y && x >= channels ? pixels[i-stride-channels] : 0;
      pixels[i] = raw[y*(stride+1)+1+x] + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a+b)/2) : filter === 4 ? paeth(a,b,c) : 0);
    }
  }
  return { width, height, channels, pixels };
}
function findTemplate(image, template, region, scales = [1]) {
  const r = region || { left: 0, top: 0, right: image.width, bottom: image.height };
  let best = null;
  for (const scale of [...new Set(scales)]) {
    const width = Math.round(template.width * scale), height = Math.round(template.height * scale);
    if (width < 12 || height < 10) continue;
    const points = [];
    // Sample text/shape edges as well as background so plain purple/green areas cannot match a button.
    for (let y = 2; y < template.height-2; y += 3) for (let x = 2; x < template.width-2; x += 3) {
      const i = (y*template.width+x)*template.channels, j = i+template.channels*2;
      let contrast = 0; for (let c=0;c<3;c++) contrast += Math.abs(template.pixels[i+c]-template.pixels[j+c]);
      if (contrast > 65 || (x % 12 === 2 && y % 12 === 2)) points.push({ x: Math.round(x*scale), y: Math.round(y*scale), i });
    }
    if (points.length < 10) continue;
    const score = (x,y, threshold = 0.045) => {
      let total = 0;
      const limit = threshold * points.length * 3 * 255;
      for (const p of points) {
        const k = ((y+p.y)*image.width+x+p.x)*image.channels;
        for (let c=0;c<3;c++) total += Math.abs(image.pixels[k+c]-template.pixels[p.i+c]);
        if (total > limit) return 1;
      }
      return total / (points.length*3*255);
    };
    const left = Math.max(0, Math.floor(r.left)), top = Math.max(0, Math.floor(r.top));
    const right = Math.min(image.width, r.right)-width, bottom = Math.min(image.height,r.bottom)-height;
    for (let y=top;y<=bottom;y+=3) for (let x=left;x<=right;x+=3) {
      const value = score(x,y,0.20);
      if (value >= 0.20) continue;
      for (let yy=Math.max(top,y-2);yy<=Math.min(bottom,y+2);yy++) for (let xx=Math.max(left,x-2);xx<=Math.min(right,x+2);xx++) {
        const fine = score(xx,yy);
        if (fine < 0.045 && (!best || fine < best.score)) best = { x: xx+width/2, y: yy+height/2, score: fine, width, height };
        if (best?.score < 0.002) return best;
      }
    }
  }
  return best;
}
function overlayFrames(text, packageName) {
  return text.split(/(?=^\s*Window #\d+\s+Window\{)/m).filter(block => {
    const owner = block.match(/\bpackage=([^\s,}]+)/)?.[1];
    return owner === packageName && /\bty=APPLICATION_OVERLAY\b/.test(block)
      && /\bisOnScreen=true\b/.test(block);
  }).flatMap(block => {
    const m = block.match(/\b(?:mFrame|frame)=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    return m ? [{ left:+m[1],top:+m[2],right:+m[3],bottom:+m[4] }] : [];
  });
}

function ownsFocusedWindow(text, packageName) {
  const focus = /^\s*mCurrentFocus=(.+)$/m.exec(text)?.[1];
  if (focus) return focus.includes(' ' + packageName + '/');
  const activity = /^\s*mFocusedApp=(.+)$/m.exec(text)?.[1];
  return Boolean(activity?.includes(' ' + packageName + '/'));
}

function apkLaunchControls(xml, packageName) {
  const nodes = [...xml.matchAll(/<node\b[^>]*>/g)]
    .map(([node]) => Object.fromEntries([...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])))
    .filter(node => node.package === packageName);
  function findButton(label) {
    const button = nodes.find(node => (label.test(node.text?.trim()) || label.test(node['content-desc']?.trim()))
      && node.clickable === 'true' && node.enabled === 'true');
    const bounds = button?.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
    if (!bounds) return null;
    const [, left, top, right, bottom] = bounds.map(Number);
    return right > left && bottom > top ? {x: (left + right) / 2, y: (top + bottom) / 2} : null;
  }
  const updateRequired = nodes.some(node => /^update required$/i.test(node.text?.trim()));
  return {
    authenticate: findButton(/^(authenticate|autenticar)$/i),
    launch: findButton(/^(launch the bot|launch bot|lanzar el bot|iniciar el bot)$/i),
    update: updateRequired ? findButton(/^update now$/i) : null,
  };
}
function runFile(executable, args, binary = false) {
  return new Promise((resolve,reject) => execFile(executable,args,{ windowsHide:true, timeout:15000, encoding:binary?null:'utf8',maxBuffer:16*1024*1024 },(error,stdout,stderr) => error ? reject(Error(binary ? 'Android screenshot failed.' : String(stderr || stdout || error.message).slice(0,300))) : resolve(stdout)));
}
function createAndroidAutostart({ adbPath, templateDir = path.join(__dirname,'app/assets/android-autostart'), run = runFile, now = Date.now, sleep = ms => new Promise(resolve=>setTimeout(resolve,ms)), onProgress = () => {} }) {
  const active = new Set(), templates = {};
  const report = (instance, message) => onProgress(instance.id, message);
  async function start(instance, { signal } = {}) {
    const key = instance.device;
    if (active.has(key)) throw Error('Android Autostart is already running for this device.');
    if (!/^[a-zA-Z0-9_.:[\]-]{1,150}$/.test(key || '') || !/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/.test(instance.packageName || '')) throw Error('Set a valid ADB device and Android package first.');
    active.add(key);
    const check = () => { if (signal?.aborted) throw Error('Android Autostart cancelled.'); };
    const adb = async (args,binary) => { check(); return run(adbPath,['-s',key,...args],binary); };
    const tap = async p => { check(); await adb(['shell','input','tap',String(Math.round(p.x)),String(Math.round(p.y))]); };
    const versionCode = async () => (await adb(['shell','dumpsys','package',instance.packageName])).match(/^\s*versionCode=(\d+)/m)?.[1];
    async function focusedWindow(windowDump = '') {
      const displays = await adb(['shell','dumpsys','window','displays']).catch(() => '');
      const hasFocus = text => /^\s*m(?:CurrentFocus|FocusedApp)=/m.test(text);
      if (hasFocus(displays)) return displays;
      if (hasFocus(windowDump)) return windowDump;
      return adb(['shell','dumpsys','window']);
    }
    async function readLaunchControls() {
      const file = '/data/local/tmp/acbot-startup-' + randomUUID() + '.xml';
      try {
        await adb(['shell', 'uiautomator', 'dump', file]);
        return apkLaunchControls(await adb(['exec-out', 'cat', file]), instance.packageName);
      } catch {
        check();
        return null;
      } finally {
        await run(adbPath, ['-s', key, 'shell', 'rm', '-f', file]).catch(() => {});
      }
    }
    const connected = async () => {
      if (key.includes(':')) await run(adbPath,['connect',key]).catch(()=>{});
      return (await adb(['shell','getprop','sys.boot_completed']).catch(()=>'' )).trim() === '1';
    };
    try {
      check(); report(instance,'Waiting for Android');
      const readyAtStart = await connected();
      check();
      if (!readyAtStart) {
        const launcher = String(instance.emulatorPath || '');
        if (!launcher || !fs.existsSync(launcher)) throw Error('Android is offline. Choose the MuMu CLI or LDPlayer console executable for this instance.');
        if (!/^\d{1,3}$/.test(String(instance.emulatorIndex ?? ''))) throw Error('Set the emulator instance index.');
        const name = path.basename(launcher).toLowerCase();
        const args = /^(mumu-cli|mumumanager)\.exe$/.test(name) ? ['control','-v',String(instance.emulatorIndex),'launch'] : /^(ldconsole|dnconsole)\.exe$/.test(name) ? ['launch','--index',String(instance.emulatorIndex)] : null;
        if (!args) throw Error('Select mumu-cli.exe, MuMuManager.exe, ldconsole.exe or dnconsole.exe.');
        report(instance,'Opening emulator'); await run(launcher,args);
        const deadline = now()+180000; let ready=false;
        while (now()<deadline) { check(); if (await connected()) {ready=true;break;} await sleep(2000); }
        if (!ready) throw Error('Android did not finish booting within 3 minutes.');
      }
      for (const name of ['authenticate','launch','start','running']) templates[name] ||= decodePng(fs.readFileSync(path.join(templateDir,name+'.png')));
      let opened=false, authenticated=false, launched=false, started=false, bubbleClicks=0, lastBubble=0;
      let observedOverlay=false, openedMenu=false;
      let nextDialogCheck=0, updateFrom=null, updated=false;
      let deadline = now()+150000;
      while (now()<deadline) {
        check();
        if (updateFrom) {
          const current = await versionCode();
          if (!current || current === updateFrom) {
            await sleep(2000);
            continue;
          }
          report(instance,'Update installed. Reopening ACBot');
          updateFrom = null;
          updated = true;
          opened = authenticated = launched = false;
          deadline = now()+150000;
        }
        const windows = await adb(['shell','dumpsys','window','windows']);
        const frames = overlayFrames(windows,instance.packageName);
        observedOverlay ||= frames.length > 0;
        const screenshot = decodePng(await adb(['exec-out','screencap','-p'],true));
        const scales = [1, screenshot.width/1600, 2/3,0.8,1.25,1.5,2];
        const menus = frames.filter(f=>f.right-f.left > 160 && Math.abs((f.right-f.left)-(f.bottom-f.top))<15);
        openedMenu ||= menus.length > 0;
        for (const frame of menus) {
          if (findTemplate(screenshot,templates.running,frame,scales)) {
            report(instance,started?'Bot started successfully':'Bot is already running');
            return { ok:true, alreadyRunning:!started };
          }
          const button = findTemplate(screenshot,templates.start,frame,scales);
          if (button && !started) { report(instance,'Pressing Start'); await tap(button); started=true; break; }
        }
        const bubble = frames.find(f=>f.right-f.left>=35 && f.right-f.left<=180 && Math.abs((f.right-f.left)-(f.bottom-f.top))<12);
        if (bubble) {
          if (!menus.length && now()-lastBubble>4000 && bubbleClicks<4) {
            const left=Math.max(0,bubble.left), top=Math.max(0,bubble.top), right=Math.min(screenshot.width,bubble.right),bottom=Math.min(screenshot.height,bubble.bottom);
            if (right>left && bottom>top) { report(instance,'Opening floating bot menu'); await tap({x:(left+right)/2,y:(top+bottom)/2}); lastBubble=now();bubbleClicks++; }
          }
          await sleep(1200); continue;
        }
        if (started) { report(instance,'Verifying Running state'); await sleep(1200); continue; }
        if (!opened) {
          report(instance,'Opening ACBot');
          const resolved = await adb(['shell','cmd','package','resolve-activity','--brief',instance.packageName]);
          const component = resolved.split(/\r?\n/).map(v=>v.trim()).find(v=>v.startsWith(instance.packageName+'/'));
          if (!component || !/^[\w.$]+\/[\w.$]+$/.test(component)) throw Error('The configured ACBot APK is not installed or has no launcher activity.');
          await adb(['shell','am','start','-n',component]); opened=true; await sleep(1500);continue;
        }
        // Match only while ACBot owns the main window. Never click permission dialogs or other apps.
        const focus = await focusedWindow(windows);
        if (ownsFocusedWindow(focus, instance.packageName)) {
          let launch = !launched && findTemplate(screenshot,templates.launch,null,scales);
          let auth = !authenticated && findTemplate(screenshot,templates.authenticate,null,scales);
          if (!launch && !auth && now() >= nextDialogCheck) {
            nextDialogCheck = now()+6000;
            const controls = await readLaunchControls();
            const onScreen = button => Boolean(button && button.x < screenshot.width && button.y < screenshot.height);
            const update = controls?.update;
            launch = !launched && onScreen(controls?.launch) && controls.launch;
            auth = !authenticated && onScreen(controls?.authenticate) && controls.authenticate;
            if (onScreen(update) || launch || auth) {
              const currentFocus = await focusedWindow();
              if (!ownsFocusedWindow(currentFocus, instance.packageName)) continue;
            }
            if (onScreen(update)) {
              if (updated) throw Error('ACBot is still asking for an update after installing a new version.');
              const current = await versionCode();
              if (!current) throw Error('ACBot requires an update, but the installed version could not be checked.');
              report(instance,'Waiting for the required ACBot update');
              await tap(update);
              updateFrom = current;
              deadline = now()+180000;
              continue;
            }
          }
          if (launch) { report(instance,'Launching game + bot');await tap(launch);launched=true;await sleep(2000);continue; }
          if (auth) {
            await tap(auth);
            authenticated = true;
            report(instance,'Authenticate pressed · waiting for Launch');
            await sleep(2000);
            continue;
          }
        }
        await sleep(1500);
      }
      const error = updateFrom ? 'ACBot did not finish updating within 3 minutes. Check the updater on the emulator.'
        : started ? 'Start was pressed, but Running could not be confirmed. Check the APK.'
        : openedMenu ? 'The floating ACBot menu opened, but Start was not recognised.'
          : observedOverlay ? 'The floating ACBot button appeared, but its menu could not be opened.'
            : authenticated && !launched ? 'Authenticate was pressed, but ACBot did not show Launch. Check the authentication message on the APK screen.'
            : 'The ACBot overlay did not appear. Check the APK screen, activation and overlay permission.';
      throw Error(error);
    } finally { active.delete(key); }
  }
  return { start, isRunning: device=>active.has(device) };
}
module.exports = { decodePng, findTemplate, overlayFrames, ownsFocusedWindow, apkLaunchControls, createAndroidAutostart };
