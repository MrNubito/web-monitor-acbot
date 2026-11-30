const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setImmediate: nextTurn} = require('node:timers/promises');
const {createInstanceAutostart, observeStartupLog} = require('../service/instance-autostart.cjs');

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

test('the next instance waits for confirmation and the queue stops on failure', async t => {
  const started = [];
  let confirm;
  const queue = queueFixture(t, async (_engine, _config, item, _root, _signal, progress) => {
    started.push(item.id);
    progress('waiting', 'Waiting for log');
    if (item.id === 'two') throw new Error('No startup confirmation');
    return new Promise(resolve => { confirm = resolve; });
  });
  const job = queue.start(['one', 'two', 'three']);
  assert.throws(() => queue.start(['three']), {status: 409});
  await nextTurn();
  assert.deepEqual(started, ['one']);
  assert.deepEqual(queue.status().queue.instances.map(item => item.state), ['waiting', 'queued', 'queued']);
  confirm('Main loop confirmed');
  await nextTurn();
  assert.deepEqual(started, ['one', 'two']);
  const result = queue.status().queue;
  assert.equal(result.id, job.id);
  assert.equal(result.state, 'failed');
  assert.deepEqual(result.instances.map(item => item.state), ['confirmed', 'failed', 'skipped']);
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
