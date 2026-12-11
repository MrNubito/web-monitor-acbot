const {DatabaseSync} = require('node:sqlite');

function deadlinePrecision(endsAt, observedAt) {
  const seconds = (endsAt - observedAt) / 1000;
  // ACBot exports some countdowns rounded to minutes or hours.
  if (seconds >= 86400 && seconds % 3600 === 0) return 3600000;
  return seconds % 60 === 0 ? 60000 : 1000;
}

function updateRows(previous, snapshot) {
  const {observedAt} = snapshot;
  const rows = snapshot.rows.map(row => ({
    ...row, trackedFrom: row.endsAt > observedAt ? observedAt : null,
  }));
  if (!previous || previous.observed_at > observedAt) return rows;

  const before = JSON.parse(previous.rows);
  const matches = [];
  for (const [currentIndex, row] of rows.entries()) {
    if (row.trackedFrom === null) continue;
    for (const [previousIndex, upgrade] of before.entries()) {
      if (upgrade.name !== row.name || upgrade.kind !== row.kind || upgrade.endsAt <= observedAt ||
          !Number.isFinite(upgrade.trackedFrom)) continue;
      const difference = Math.abs(row.endsAt - upgrade.endsAt);
      const tolerance = Math.max(deadlinePrecision(row.endsAt, observedAt),
        deadlinePrecision(upgrade.endsAt, previous.observed_at));
      if (difference <= tolerance) matches.push({difference, currentIndex, previousIndex});
    }
  }
  matches.sort((a, b) => a.difference - b.difference);
  const currentSeen = new Set(), previousSeen = new Set();
  for (const {currentIndex, previousIndex} of matches) {
    if (currentSeen.has(currentIndex) || previousSeen.has(previousIndex)) continue;
    currentSeen.add(currentIndex);
    previousSeen.add(previousIndex);
    rows[currentIndex].trackedFrom = before[previousIndex].trackedFrom;
  }
  return rows;
}

function createUpgradeProgress(file = ':memory:') {
  let db, select, save;
  function observe(folder, snapshot) {
    try {
      if (!db) {
        db = new DatabaseSync(file);
        db.exec(`CREATE TABLE IF NOT EXISTS upgrade_progress (
          folder TEXT NOT NULL, profile TEXT NOT NULL, observed_at INTEGER NOT NULL,
          rows TEXT NOT NULL, PRIMARY KEY (folder, profile)
        )`);
        select = db.prepare('SELECT observed_at, rows FROM upgrade_progress WHERE folder = ? AND profile = ?');
        save = db.prepare(`INSERT INTO upgrade_progress VALUES (?, ?, ?, ?)
          ON CONFLICT (folder, profile) DO UPDATE SET observed_at = excluded.observed_at, rows = excluded.rows
          WHERE excluded.observed_at >= upgrade_progress.observed_at`);
      }
      const previous = select.get(folder, snapshot.profile);
      const rows = updateRows(previous, snapshot);
      const serialized = JSON.stringify(rows);
      if (previous?.observed_at !== snapshot.observedAt || previous?.rows !== serialized) {
        save.run(folder, snapshot.profile, snapshot.observedAt, serialized);
      }
      return {...snapshot, rows};
    } catch {
      return {...snapshot, rows: updateRows(null, snapshot)};
    }
  }

  return {observe, close() { db?.close(); }};
}

module.exports = {createUpgradeProgress};
