const {test} = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate: nextTurn} = require('node:timers/promises');
const {createAndroidDashboard} = require('../service/android-dashboard.cjs');
const {pollApkObservation} = require('../service/agent/android-apk-monitor');

function fixture(options = {}, dependencies = {}) {
  const apk = {id: 'android-1', label: 'Android one', device: 'emulator-5554', packageName: 'com.autoclash.app'};
  const env = {AUTOCONTROL_ADB_PATH: process.execPath, ANDROID_APK_INSTANCES: JSON.stringify([apk])};
  const engine = {configFromEnv: () => ({}), envFromConfig: () => env, ...options};
  return {dashboard: createAndroidDashboard(engine, dependencies), apk};
}

test('APK dashboard reads the chosen device without Discord and reports only observed activity', async () => {
  let now = 1_800_000_000_000;
  let lines = '1800000000.000 123 123 I python.stdout: ATTACK FINISHED';
  const calls = [];
  const run = async (_adb, args) => {
    calls.push(args);
    assert.equal(args[1], 'emulator-5554');
    const commands = {
      'get-state': 'device', 'shell pidof': '123', 'shell date': '1800000000', logcat: lines,
    };
    return {code: 0, stdout: commands[args[2] === 'shell' ? args.slice(2, 4).join(' ') : args[2]], stderr: ''};
  };
  const {dashboard} = fixture({}, {now: () => now, poll: (s, c) => pollApkObservation(s, c, run, () => now)});
  const first = await dashboard.status();
  assert.deepEqual(first.instances,[{id:'android-1', label:'Android one'}]);
  assert.equal(first.selected.connected,true);
  assert.deepEqual(first.selected.counts, {attacks: 0, donations: 0, stars: null});
  const total = calls.length;
  await dashboard.status();
  assert.equal(calls.length, total);

  now += 6000;
  lines += '\n1800000006.000 123 123 I python.stdout: ATTACK COMPLETED';
  lines += '\n1800000006.001 123 123 I python.stdout: Request found. Donating now';
  lines += '\n1800000006.002 123 123 I python.stdout: Battle stars: 2';
  lines += '\n1800000006.003 123 123 I python.stdout: license key secret-value';
  const {selected} = await dashboard.status();
  assert.deepEqual(selected.counts, {attacks: 1, donations: 1, stars: 2});
  assert.ok(!JSON.stringify(selected.logs).includes('secret-value'));
});

test('APK actions use configured targets and closing waits until startup is cancelled', async () => {
  const calls = [];
  let rejectStart;
  const {dashboard,apk} = fixture({
    runAndroidAutostart(instance) {
      calls.push(['start', instance.device]);
      return new Promise((_, reject) => { rejectStart = reject; });
    },
    cancelAndroidAutostart(device) { calls.push(['cancel', device]); rejectStart(Error('Cancelled')); },
    async stopAndroidApk(instance) { calls.push(['stop', instance.packageName]); },
  }, {poll: async () => 'working'});
  assert.throws(() => dashboard.action('other', 'stop'), {status: 404});
  assert.equal(dashboard.media(apk.id).id, 'apk:' + apk.id);
  assert.equal(dashboard.action(apk.id, 'start').job.state, 'running');
  assert.throws(() => dashboard.action(apk.id, 'stop'), {status: 409});
  dashboard.action(apk.id, 'cancel');
  await nextTurn();
  assert.equal((await dashboard.status(apk.id)).selected.job.state, 'cancelled');
  dashboard.action(apk.id, 'stop');
  await nextTurn();
  assert.equal((await dashboard.status(apk.id)).selected.job.state, 'completed');
  assert.deepEqual(calls, [['start', apk.device], ['cancel', apk.device], ['stop', apk.packageName]]);
});
