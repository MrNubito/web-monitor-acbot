const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setImmediate: nextTurn} = require('node:timers/promises');
const {createInstanceAutostart, observeStartupLog, startInstance} = require('../service/instance-autostart.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acbot-start-test-'));
  const files = [];
  t.after(() => {
    for (const file of files) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  return name => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, '');
    files.push(file);
    return file;
  };
}

test('startup log requires fresh complete lines and a main loop signal', t => {
  const file = fixture(t)('log-one.txt');
  fs.writeFileSync(file, '20:00:00 | [BOT]Main loop started\n');
  const inspect = () => {
    const stat = fs.statSync(file);
    return {filePath: file, size: stat.size, mtimeMs: stat.mtimeMs};
  };
  const poll = observeStartupLog(inspect);
  assert.deepEqual(poll(), {activity: false, running: false});
  fs.appendFileSync(file, '20:01:00 | [STARTUP]App ready\n20:01:02 | [BOT]Main loo');
  assert.deepEqual(poll(), {activity: true, running: false});
  fs.appendFileSync(file, 'p started\n');
  assert.deepEqual(poll(), {activity: true, running: true});
  fs.appendFileSync(file, '20:01:03 | [LOG]Session log ended\n');
  assert.deepEqual(poll(), {activity: true, running: false});
});

test('rotated files confirm fresh startup and an open instance needs new activity', async t => {
  const makeFile = fixture(t);
  let file = makeFile('log-old.txt');
  fs.writeFileSync(file, '[LOG]Session log started\n[BOT]Main loop started\n');
  const inspect = () => {
    const stat = fs.statSync(file);
    return {filePath: file, size: stat.size, mtimeMs: stat.mtimeMs};
  };
  const existing = observeStartupLog(inspect, {existingProcessStartedAt: Date.now() - 60000});
  assert.deepEqual(existing(), {activity: false, running: true});
  fs.appendFileSync(file, '[HOME]Home Village confirmed\n');
  assert.deepEqual(existing(), {activity: true, running: true});
  const poll = observeStartupLog(inspect);
  assert.deepEqual(poll(), {activity: false, running: false});
  await new Promise(resolve => setTimeout(resolve, 25));
  file = makeFile('log-new.txt');
  fs.writeFileSync(file, '[LOG]Session log started\n[STARTUP]App ready\n');
  assert.deepEqual(poll(), {activity: true, running: false});
  fs.appendFileSync(file, '[BOT]Main loop started\n');
  assert.deepEqual(poll(), {activity: true, running: true});
});

function simulateStart(t, readProcesses, performAction = () => {}) {
  const file = fixture(t)('log.txt');
  const root = path.dirname(file);
  const origin = Date.now();
  let elapsed = 0;
  const actions = [], states = [];
  const engine = {
    async inspectMobileAutoClash(folder) {
      assert.equal(folder, root);
      return readProcesses(elapsed);
    },
    resolveMobileLogFile: () => ({filePath: file, ...fs.statSync(file)}),
    async runMobileAction(_config, instance, name, options) {
      actions.push({name, exePath: instance.exePath, pid: options.targetProcessId});
      performAction(name, options.targetProcessId, file);
    },
    async acceptMobileAutoClashUpdate() { actions.push({name: 'update'}); },
    async activateMobileAutoClash(exePath) { actions.push({name: 'activate', exePath}); },
  };
  const run = () => startInstance(engine, {}, {exePath: root}, root, new AbortController().signal,
    (state, message) => states.push({state, message}), {
      now: () => origin + elapsed,
      wait: async ms => { elapsed += ms; },
    });
  return {run, actions, states, time: offset => new Date(origin + offset).toISOString()};
}

test('AutoStart waits for the updater and activates and starts the replacement executable', async t => {
  const old = {pid: 1, exePath: 'old/ACBot.exe', hasWindow: true, title: 'Update Available'};
  const next = {pid: 3, exePath: 'new/ACBot.exe', hasWindow: true, title: 'ACBot Pro'};
  let activated = false;
  const fixture = simulateStart(t, elapsed => {
    if (elapsed < 1500) return {running: [{...old, startedAt: fixture.time(-500)}], updaters: []};
    if (elapsed < 70_000) return {running: [], updaters: [{startedAt: fixture.time(1000)}]};
    activated ||= fixture.actions.some(action => action.name === 'activate');
    return {running: [{...next, startedAt: fixture.time(69_500),
      title: activated ? next.title : 'ACBot Activation'}], updaters: []};
  }, (name, _pid, file) => {
    if (name === 'start') fs.appendFileSync(file, '[BOT]Main loop started\n');
  });
  assert.match(await fixture.run(), /main loop confirmed/);
  assert.deepEqual(fixture.actions, [
    {name: 'update'}, {name: 'activate', exePath: next.exePath},
    {name: 'start', exePath: next.exePath, pid: next.pid},
  ]);
  assert.ok(fixture.states.some(row => row.state === 'updating'));
});

test('AutoStart reports a MediaFire timeout without trying to open or start an instance', async t => {
  const fixture = simulateStart(t, () => ({
    running: [],
    updaters: [{text: "Update Failed | HTTPSConnectionPool(host='www.mediafire.com', port=443): Read timed out. (read timeout=60)"}],
  }));
  await assert.rejects(fixture.run(), /ACBot could not finish downloading its update from MediaFire/);
  assert.deepEqual(fixture.actions, []);
});

test('a Start click interrupted by a self-update is retried only on the replacement process', async t => {
  const original = {pid: 1, exePath: 'old/ACBot.exe', hasWindow: true, title: 'ACBot Pro'};
  const replacement = {pid: 2, exePath: 'new/ACBot.exe', hasWindow: true, title: 'ACBot Pro'};
  const fixture = simulateStart(t, elapsed => {
    if (elapsed < 4500) return {running: [{...original, startedAt: fixture.time(-1000)}], updaters: []};
    if (elapsed < 12_000) return {running: [], updaters: [{startedAt: fixture.time(4200)}]};
    if (elapsed < 15_000) return {running: [{...original, startedAt: fixture.time(-1000)}], updaters: []};
    return {running: [{...replacement, startedAt: fixture.time(14_000)}], updaters: []};
  }, (name, pid, file) => {
    if (name !== 'start') return;
    if (pid === original.pid) throw new Error('The first ACBot window closed');
    fs.appendFileSync(file, '[BOT]Main loop started\n');
  });
  assert.match(await fixture.run(), /main loop confirmed/);
  assert.deepEqual(fixture.actions.map(action => action.pid), [original.pid, replacement.pid]);
});

function queueFixture(t, launch) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'acbot-queue-test-'));
  const instances = ['one', 'two', 'three'].map(id => ({id, label: id, active: id !== 'two', exePath: path.join(dir, id)}));
  for (const item of instances) fs.mkdirSync(item.exePath);
  const engine = {mobileConfig: () => ({instances}), resolveAutoClashRootPath: item => item.exePath};
  const queue = createInstanceAutostart({engine, launch});
  t.after(() => {
    queue.close();
    for (const item of instances) fs.rmdirSync(item.exePath);
    fs.rmdirSync(dir);
  });
  return queue;
}

test('AutoStart stays sequential and continues after a failed update', async t => {
  const started = [];
  let confirm;
  const queue = queueFixture(t, async (_engine, _config, item, _root, _signal, progress) => {
    started.push(item.id);
    progress('waiting', 'Waiting for log');
    if (item.id === 'two') throw new Error('The update download timed out.');
    return new Promise(resolve => { confirm = resolve; });
  });
  const job = queue.start(['one', 'two', 'three']);
  assert.throws(() => queue.start(['three']), {status: 409});
  await nextTurn();
  assert.deepEqual(started, ['one']);
  assert.deepEqual(queue.status().queue.instances.map(item => item.state), ['waiting', 'queued', 'queued']);
  confirm('Main loop confirmed');
  await nextTurn();
  assert.deepEqual(started, ['one', 'two', 'three']);
  assert.equal(queue.status().queue.state, 'running');
  assert.deepEqual(queue.status().queue.instances.map(item => item.state), ['confirmed', 'failed', 'waiting']);
  confirm('Main loop confirmed');
  await nextTurn();
  const result = queue.status().queue;
  assert.equal(result.id, job.id);
  assert.equal(result.state, 'partial');
  assert.deepEqual(result.instances.map(item => item.state), ['confirmed', 'failed', 'confirmed']);
  assert.equal(result.instances[1].message, 'The update download timed out.');
});

test('the queue reports failure after every selected instance has been attempted', async t => {
  const queue = queueFixture(t, async () => { throw new Error('Could not start.'); });
  queue.start(['one', 'two']);
  await nextTurn();
  const result = queue.status().queue;
  assert.equal(result.state, 'failed');
  assert.deepEqual(result.instances.map(item => item.state), ['failed', 'failed']);
});

test('cancelling a running queue leaves later instances unstarted', async t => {
  const started = [];
  const queue = queueFixture(t, async (_engine, _config, item, _root, signal) => {
    started.push(item.id);
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  });
  assert.throws(() => queue.start([]), /Select one/);
  assert.throws(() => queue.start(['one', 'one']), /different instances/);
  assert.throws(() => queue.start(['missing']), /missing/);
  const job = queue.start(['two', 'one']);
  await nextTurn();
  assert.throws(() => queue.cancel('old'), {status: 409});
  assert.equal(queue.cancel(job.id).state, 'cancelling');
  await nextTurn();
  assert.deepEqual(started, ['two']);
  assert.deepEqual(queue.status().queue.instances.map(item => item.state), ['cancelled', 'skipped']);
});
