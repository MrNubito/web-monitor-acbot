const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {setTimeout: sleep} = require('node:timers/promises');

const maxLogBytes = 128 * 1024;
const logTimeoutMs = 180_000;

function runningAfter(lines, running = false) {
  for (const line of lines) {
    const message = line.replace(/\x1b\[[0-9;]*m/g, '').replace(/^\s*\d{2}:\d{2}:\d{2}\s*\|\s*/, '').trim();
    if (/^(?:\[BOT\]\s*)?(?:Main loop started|Bot (?:is )?running)[.!]?$/i.test(message)) running = true;
    if (/^(?:\[LOG\]\s*)?Session log (?:started|ended)\b|^(?:\[BOT\]\s*)?Bot (?:is )?(?:stopped|paused)\b|^\[STARTUP\]\s*Launching bot\b|^\[CRASH\]/i.test(message)) running = false;
  }
  return running;
}

function readBytes(file, offset, length) {
  const buffer = Buffer.alloc(length);
  return buffer.subarray(0, fs.readSync(file, buffer, 0, length, offset));
}

const logIdentity = (file, stat) => file + '|' + stat.ino + '|' + stat.birthtimeMs;

function observeStartupLog(newestLog, {existingProcessStartedAt = null, now = Date.now} = {}) {
  const initial = newestLog();
  const initialStat = initial && fs.statSync(initial.filePath, {throwIfNoEntry: false});
  const initialKey = initialStat && logIdentity(initial.filePath, initialStat);
  const beganAt = now();
  const offsets = new Map();
  let current = null;

  function poll() {
    const candidate = newestLog();
    if (!candidate || (!offsets.size && !initial && candidate.mtimeMs < beganAt)) return {activity: false, running: false};
    let handle;
    try {
      handle = fs.openSync(candidate.filePath, 'r');
      const stat = fs.fstatSync(handle);
      const key = logIdentity(candidate.filePath, stat);
      let cursor = offsets.get(key);
      if (!cursor) {
        const isInitial = key === initialKey;
        const offset = isInitial ? initialStat.size : stat.birthtimeMs >= beganAt ? 0 : stat.size;
        let running = false;
        if (offset && isInitial && existingProcessStartedAt !== null && stat.mtimeMs >= existingProcessStartedAt) {
          const end = Math.min(offset, stat.size);
          const head = readBytes(handle, 0, Math.min(maxLogBytes, end));
          const tailStart = Math.max(head.length, end - maxLogBytes);
          const tail = tailStart < end ? readBytes(handle, tailStart, end - tailStart).toString('utf8') : '';
          running = runningAfter((head.toString('utf8') + '\n' + tail).split(/\r?\n/));
        }
        cursor = {offset, pending: Buffer.alloc(0), running, activity: false, skipFirst: offset > 0 && readBytes(handle, offset - 1, 1)[0] !== 10};
        offsets.set(key, cursor);
      }
      if (key !== current) {
        current = key;
        cursor.activity = false;
      }
      if (stat.size < cursor.offset) Object.assign(cursor, {offset: 0, pending: Buffer.alloc(0), running: false, activity: false, skipFirst: false});
      const remaining = stat.size - cursor.offset;
      if (remaining > 0) {
        const start = Math.max(cursor.offset, stat.size - maxLogBytes);
        const chunk = readBytes(handle, start, stat.size - start);
        if (start !== cursor.offset) {
          cursor.pending = Buffer.alloc(0);
          cursor.running = false;
          cursor.skipFirst = true;
        }
        cursor.offset = start + chunk.length;
        const bytes = Buffer.concat([cursor.pending, chunk]);
        const boundary = bytes.lastIndexOf(10);
        cursor.pending = bytes.subarray(boundary + 1);
        if (cursor.pending.length > maxLogBytes) {
          cursor.pending = Buffer.alloc(0);
          cursor.skipFirst = true;
        }
        if (boundary !== -1) {
          const lines = bytes.subarray(0, boundary).toString('utf8').split(/\r?\n/);
          if (cursor.skipFirst) lines.shift();
          cursor.skipFirst = false;
          cursor.activity ||= lines.some(line => line.trim());
          cursor.running = runningAfter(lines, cursor.running);
        }
      }
      return {activity: cursor.activity, running: cursor.running};
    } catch (error) {
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error;
      return {activity: false, running: false};
    } finally {
      if (handle !== undefined) fs.closeSync(handle);
    }
  }
  return poll;
}

const activationWindow = item => item.hasWindow && /activation/i.test(item.title);
const mainWindow = item => item.hasWindow && !/activation|^Updating (?:AutoClash|ACBot)|^Update Available/i.test(item.title);

async function startInstance(engine, config, instance, root, signal, progress) {
  progress('opening', 'Checking the ACBot window');
  let processes = await engine.inspectMobileAutoClash(instance);
  signal.throwIfAborted();
  const existing = processes.find(mainWindow);
  const directory = path.join(root, 'logs');
  const newestLog = () => engine.resolveMobileLogFile(path.join(directory, 'log-*.txt')) || engine.resolveMobileLogFile(directory);
  const observe = observeStartupLog(newestLog, {existingProcessStartedAt: existing ? Date.parse(existing.startedAt) : null});

  if (!processes.length) {
    progress('opening', 'Opening ACBot');
    await engine.runMobileAction(config, instance, 'openexe');
  } else if (!existing && processes.some(activationWindow)) {
    progress('opening', 'Waiting for ACBot activation');
    await engine.activateMobileAutoClash(processes.find(activationWindow).exePath);
  }
  signal.throwIfAborted();

  const windowDeadline = Date.now() + 45_000;
  while (!processes.some(mainWindow) && Date.now() < windowDeadline) {
    processes = await engine.inspectMobileAutoClash(instance);
    signal.throwIfAborted();
    if (!processes.some(mainWindow)) await sleep(1800, undefined, {signal});
  }
  if (!processes.some(mainWindow)) throw new Error('The ACBot window did not become ready. Check whether it is open on the PC.');

  // A running window and fresh writes can confirm a session that started earlier.
  if (existing) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const sample = observe();
      if (sample.activity && sample.running) return 'Already running · fresh log lines confirmed';
      if (attempt < 2) await sleep(1500, undefined, {signal});
    }
  } else {
    const sample = observe();
    if (sample.activity && sample.running) return 'Running · main loop confirmed in the log';
  }
  progress('starting', 'Pressing Start in ACBot');
  await engine.runMobileAction(config, instance, 'start');
  signal.throwIfAborted();

  progress('waiting', 'Waiting for fresh ACBot log lines');
  let sawActivity = false;
  const deadline = Date.now() + logTimeoutMs;
  while (Date.now() < deadline) {
    const sample = observe();
    if (sample.activity && sample.running) return 'Running · main loop confirmed in the log';
    if (sample.activity && !sawActivity) {
      sawActivity = true;
      progress('waiting', 'Log is updating · waiting for the bot’s main loop');
    }
    await sleep(1500, undefined, {signal});
  }
  throw new Error(sawActivity ? 'The log updated, but ACBot did not confirm its main loop within 3 minutes.'
    : 'No new ACBot log lines were detected within 3 minutes.');
}

function createInstanceAutostart({engine, launch = startInstance}) {
  let queue = null;
  let controller = null;
  let closed = false;
  const view = () => queue && structuredClone(queue);

  function conflict(message) {
    throw Object.assign(new Error(message), {status: 409});
  }

  async function run(selected, signal) {
    try {
      for (const [position, target] of selected.entries()) {
        const row = queue.instances[position];
        if (signal.aborted) break;
        const progress = (state, message) => Object.assign(row, {state, message});
        try {
          const config = engine.mobileConfig();
          const current = config.instances.find(item => item.id === target.instance.id);
          if (!current || current.exePath !== target.instance.exePath || current.device !== target.instance.device ||
              fs.realpathSync(engine.resolveAutoClashRootPath(current)) !== target.root) {
            throw new Error('Instance settings changed. Start a new queue to use the current settings.');
          }
          const message = await launch(engine, config, current, target.root, signal, progress);
          progress('confirmed', message);
        } catch (error) {
          if (signal.aborted) progress('cancelled', 'Confirmation cancelled');
          else {
            progress('failed', String(error.message || error).split(/\r?\n/)[0].slice(0, 240));
            queue.state = 'failed';
          }
          break;
        }
      }
    } finally {
      if (signal.aborted) queue.state = 'cancelled';
      if (queue.state === 'running') queue.state = 'completed';
      for (const row of queue.instances) {
        if (row.state === 'queued') Object.assign(row, {state: 'skipped', message: 'Not started'});
      }
      controller = null;
    }
  }

  return {
    status() {
      return {instances: engine.mobileConfig().instances.map(({id, label, active}) => ({id, label, active})), queue: view()};
    },
    start(ids) {
      if (closed) conflict('The PC agent is shutting down.');
      if (controller) conflict('An AutoStart queue is already running.');
      if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length ||
          ids.some(id => typeof id !== 'string' || !id)) throw new Error('Select one or more different instances.');

      const configured = engine.mobileConfig().instances;
      const roots = configured.map(instance => {
        try {
          const directory = engine.resolveAutoClashRootPath(instance);
          return {instance, root: directory ? fs.realpathSync(directory) : ''};
        } catch { return {instance, root: ''}; }
      });
      const selected = ids.map(id => {
        const matches = roots.filter(item => item.instance.id === id);
        if (matches.length !== 1) throw new Error('One of the selected instances is missing or has a duplicate ID.');
        const target = matches[0];
        if (!target.root) throw new Error('Check the ACBot folder for ' + target.instance.label + '.');
        if (roots.some(item => item !== target && item.root.toLowerCase() === target.root.toLowerCase())) {
          throw new Error(target.instance.label + ' shares its ACBot folder with another instance. The queue needs separate ACBot folders to verify each log.');
        }
        return target;
      });
      queue = {
        id: randomUUID(), state: 'running',
        instances: selected.map(({instance}) => ({id: instance.id, label: instance.label, state: 'queued', message: 'Waiting in queue'})),
      };
      controller = new AbortController();
      const {signal} = controller;
      setImmediate(() => void run(selected, signal));
      return view();
    },
    cancel(id) {
      if (!queue || queue.id !== id) conflict('This queue has changed. Refresh its status.');
      if (controller) {
        queue.state = 'cancelling';
        controller.abort();
      }
      return view();
    },
    close() {
      closed = true;
      controller?.abort();
    },
  };
}

module.exports = {createInstanceAutostart, observeStartupLog};
