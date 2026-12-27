const assert = require('node:assert/strict');
const {test} = require('node:test');
const {overlayFrames, ownsFocusedWindow, requiredUpdateButton} = require('../service/agent/android-autostart');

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
  assert.deepEqual(requiredUpdateButton(title + button, 'com.autoclash.app'), {x: 1082.5, y: 578});
  assert.equal(requiredUpdateButton(button, 'com.autoclash.app'), null);
  assert.equal(requiredUpdateButton(title + button.replace('enabled="true"', 'enabled="false"'), 'com.autoclash.app'), null);
  assert.equal(requiredUpdateButton(title + button.replace('com.autoclash.app', 'com.other.app'), 'com.autoclash.app'), null);
});
