const fs = require('node:fs');
const path = require('node:path');
const {enableUpgradeTimerExport} = require('./agent/profile-config');
const {createUpgradeProgress} = require('./upgrade-progress.cjs');

const categories = ['builder', 'research', 'pet'];
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const validTime = seconds => Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8.64e12;

function parseTimers(exported) {
  if (!isRecord(exported)) throw new Error('Invalid ACBot upgrade timers.');
  const snapshots = [];
  for (const [profile, record] of Object.entries(exported)) {
    if (!profile.trim() || !validTime(record?.updated) || !Array.isArray(record.upgrades)) continue;
    const observedAt = record.updated * 1000;
    const counts = {};
    for (const kind of categories) {
      const {free, total} = record.counts?.[kind] ?? {};
      if (Number.isSafeInteger(total) && Number.isSafeInteger(free) && free >= 0 && free <= total) {
        counts[kind] = {free, total};
      }
    }
    const rows = [];
    for (const upgrade of record.upgrades) {
      if (typeof upgrade?.name !== 'string' || !upgrade.name.trim()) continue;
      const name = upgrade.name.trim();
      const relativeEnd = Number.isSafeInteger(upgrade.seconds_left) && upgrade.seconds_left >= 0
        ? record.updated + upgrade.seconds_left : null;
      const end = validTime(upgrade.finishes_at) ? upgrade.finishes_at : relativeEnd;
      rows.push({
        name,
        kind: categories.includes(upgrade.kind) ? upgrade.kind : 'other',
        endsAt: validTime(end) ? end * 1000 : null,
        precision: 1,
      });
    }
    snapshots.push({profile, observedAt, counts, rows});
  }
  if (!snapshots.length && Object.keys(exported).length) throw new Error('No valid ACBot upgrade profiles.');
  return snapshots;
}

function missingFileStatus(folder) {
  if (!fs.existsSync(folder)) return 'no-folder';
  try {
    return readJson(path.join(folder, 'config.json')).SAVE_UPGRADE_TIMERS === true ? 'waiting-file' : 'setup-pending';
  } catch {
    return 'waiting-file';
  }
}

function createUpgradeTimers({engine, dataDir, now = Date.now}) {
  const lastRead = new Map();
  const progress = createUpgradeProgress(dataDir ? path.join(dataDir, 'upgrade-progress.db') : undefined);
  let failedRoots = new Set();
  let activationTimer;
  let closed = false;

  function resolveRoot(instance) {
    try { return engine.resolveAutoClashRootPath(instance); }
    catch { return null; }
  }

  function enableExports() {
    if (closed) return;
    let instances;
    try { instances = engine.mobileConfig().instances; }
    catch { return; }
    const roots = new Set(instances.map(resolveRoot).filter(Boolean));
    const failures = new Set();
    for (const root of roots) {
      try {
        enableUpgradeTimerExport(root);
      } catch (error) {
        if (error.code !== 'ENOENT') failures.add(root);
      }
    }
    failedRoots = failures;
  }

  function readInstance(folder) {
    const file = path.join(folder, 'upgrade_timers.json');
    try {
      const snapshots = parseTimers(readJson(file)).map(snapshot => progress.observe(folder, snapshot));
      lastRead.set(folder, snapshots);
      return {snapshots, state: snapshots.length ? 'available' : 'waiting-data'};
    } catch (error) {
      if (error.code === 'ENOENT') {
        lastRead.delete(folder);
        return {snapshots: [], state: missingFileStatus(folder)};
      }
      // ACBot may be writing the JSON when the monitor polls it.
      return {snapshots: lastRead.get(folder) ?? [], state: 'read-error'};
    }
  }

  function poll() {
    enableExports();
    try { status(); } catch {}
  }

  function status({instance, profile} = {}) {
    const captures = [];
    const folders = new Map();
    const instances = engine.mobileConfig().instances.map(item => {
      const {id, label} = item;
      const root = resolveRoot(item);
      if (!root) return {id, label, state: 'no-folder'};
      const folder = path.join(root, 'profiles');
      if (!folders.has(folder)) folders.set(folder, readInstance(folder));
      const {state, snapshots} = folders.get(folder);
      if (!instance || instance === id) {
        for (const snapshot of snapshots) {
          if (!profile || profile === snapshot.profile) captures.push({...snapshot, instance: id});
        }
      }
      return {id, label, state: failedRoots.has(root) && !snapshots.length ? 'config-error' : state};
    });
    for (const folder of lastRead.keys()) {
      if (!folders.has(folder)) lastRead.delete(folder);
    }
    captures.sort((a, b) => b.observedAt - a.observedAt);
    return {source: 'acbot', captures, instances, sampledAt: now()};
  }

  return {
    status,
    enableExports,
    start() {
      if (closed || activationTimer) return;
      poll();
      activationTimer = setInterval(poll, 30000);
      activationTimer.unref?.();
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(activationTimer);
      progress.close();
    },
  };
}

module.exports = {createUpgradeTimers};
