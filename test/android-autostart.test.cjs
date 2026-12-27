const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {overlayFrames, ownsFocusedWindow, apkLaunchControls, createAndroidAutostart} = require('../service/agent/android-autostart');

test('the MuMu window dump identifies a partly hidden floating ACBot button', () => {
  const dump = [
    '  Window #7 Window{4422 u0 com.autoclash.app}:',
    '    mAttrs={ty=APPLICATION_OVERLAY fmt=TRANSLUCENT}',
    '    mOwnerUid=10055 showForAllUsers=false package=com.autoclash.app appop=SYSTEM_ALERT_WINDOW',
    '    Frames: parent=[0,0][1600,900] display=[-100000,-100000][100000,100000] frame=[-50,225][40,315] last=[-50,225][40,315]',
    '    isOnScreen=true',
    '  Window #8 Window{aabb u0 com.other.app}:',
    '    mAttrs={ty=APPLICATION_OVERLAY} package=com.other.app isOnScreen=true',
    '    Frames: frame=[10,10][100,100]',
  ].join('\n');
  assert.deepEqual(overlayFrames(dump, 'com.autoclash.app'), [{left: -50, top: 225, right: 40, bottom: 315}]);
});

test('legacy frames and the focused Android window are distinguished from background apps', () => {
  const dump = [
    '  Window #1 Window{4567 u0 com.autoclash.app}:',
    '    package=com.autoclash.app ty=APPLICATION_OVERLAY isOnScreen=true',
    '    mFrame=[10,20][90,100]',
    '  Window #2 Window{9988 u0 com.autoclash.app}:',
    '    package=com.autoclash.app ty=APPLICATION_OVERLAY isOnScreen=false',
    '    mFrame=[8,15][90,100]',
  ].join('\n');
  assert.equal(overlayFrames(dump, 'com.autoclash.app').length, 1);
  const focus = '  mFocusedApp=ActivityRecord{abc u0 com.autoclash.app/.MainActivity t1}';
  assert.equal(ownsFocusedWindow(focus, 'com.autoclash.app'), true);
  assert.equal(ownsFocusedWindow('  mCurrentFocus=Window{xyz u0 android/PermissionDialog}\n' + focus, 'com.autoclash.app'), false);
});

test('an APK update requires both the ACBot dialog and its enabled Update now button', () => {
  const title = '<node text="Update required" package="com.autoclash.app" />';
  const button = '<node text="UPDATE NOW" clickable="true" enabled="true" package="com.autoclash.app" bounds="[979,533][1186,623]" />';
  assert.deepEqual(apkLaunchControls(title + button, 'com.autoclash.app').update, {x: 1082.5, y: 578});
  assert.equal(apkLaunchControls(button, 'com.autoclash.app').update, null);
  assert.equal(apkLaunchControls(title + button.replace('enabled="true"', 'enabled="false"'), 'com.autoclash.app').update, null);
  assert.equal(apkLaunchControls(title + button.replace('com.autoclash.app', 'com.other.app'), 'com.autoclash.app').update, null);
});

test('APK authentication and launch use enabled controls from the configured package only', () => {
  const xml = [
    '<node text="Authenticate" clickable="true" enabled="true" package="com.android.permissioncontroller" bounds="[0,0][100,100]" />',
    '<node text="Authenticate" clickable="true" enabled="true" package="com.autoclash.app" bounds="[420,540][890,625]" />',
    '<node text="" content-desc="LAUNCH THE BOT" clickable="true" enabled="true" package="com.autoclash.app" bounds="[320,670][950,766]" />',
    '<node text="Authenticate account permissions" clickable="true" enabled="true" package="com.autoclash.app" bounds="[0,0][100,100]" />',
  ].join('\n');
  assert.deepEqual(apkLaunchControls(xml, 'com.autoclash.app'), {
    authenticate: {x: 655, y: 582.5},
    launch: {x: 635, y: 718},
    update: null,
  });
  assert.equal(apkLaunchControls(xml.replaceAll('enabled="true"', 'enabled="false"'), 'com.autoclash.app').authenticate, null);
});

test('Android startup uses labelled buttons when graphics and display focus differ', async () => {
  const assets = path.join(__dirname, '..', 'service', 'agent', 'app', 'assets', 'android-autostart');
  const focus = '  mCurrentFocus=Window{123 u0 com.autoclash.app/.MainActivity}';
  let stage = 0;
  let time = 0;
  const taps = [];
  const runner = createAndroidAutostart({
    adbPath: 'adb',
    now: () => time,
    sleep: async ms => { time += ms; },
    async run(_exe, args, binary) {
      if (args[0] === 'connect') return '';
      const command = args.slice(2).join(' ');
      if (command === 'shell getprop sys.boot_completed') return '1\n';
      if (command === 'shell dumpsys window displays') return '';
      if (command === 'shell dumpsys window') return focus;
      if (command === 'shell dumpsys window windows') {
        return stage < 2 ? focus : [
          '  Window #4 Window{123 u0 com.autoclash.app}:',
          '    package=com.autoclash.app ty=APPLICATION_OVERLAY isOnScreen=true',
          '    mFrame=[0,0][300,300]',
        ].join('\n');
      }
      if (binary) return fs.readFileSync(path.join(assets, stage < 2 ? 'start.png' : 'running.png'));
      if (command.startsWith('shell cmd package resolve-activity')) return 'com.autoclash.app/.MainActivity\n';
      if (command.startsWith('exec-out cat ')) {
        const label = stage === 0 ? 'Authenticate' : 'Launch the Bot';
        return '<node text="' + label + '" clickable="true" enabled="true" package="com.autoclash.app" bounds="[2,2][14,14]" />';
      }
      if (command.startsWith('shell input tap ')) {
        taps.push(command);
        stage++;
      }
      return '';
    },
  });
  const result = await runner.start({id: 'apk', device: '127.0.0.1:5557', packageName: 'com.autoclash.app'});
  assert.deepEqual(taps, ['shell input tap 8 8', 'shell input tap 8 8']);
  assert.equal(result.ok, true);
});
