const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createUpgradeProgress} = require('../service/upgrade-progress.cjs');

test('observed progress survives a restart and preserves separate upgrades with the same name', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'acbot-progress-test-'));
  const file = path.join(directory, 'progress.db');
  const first = 1800000000000;
  const second = first + 120000;
  const tower = endsAt => ({name: 'Archer Tower', kind: 'builder', endsAt});
  const snapshot = (observedAt, deadlines) => ({profile: 'village', observedAt, rows: deadlines.map(tower)});
  let tracker = createUpgradeProgress(file);
  try {
    tracker.observe('instance', snapshot(first, [first + 600000, first + 900000]));
    tracker.close();
    tracker = createUpgradeProgress(file);

    // A later export rounds two deadlines differently and puts the rows in a different order.
    const current = tracker.observe('instance',
      snapshot(second, [first + 890000, first + 620000, first + 1800000, null]));
    assert.deepEqual(current.rows.map(row => row.trackedFrom), [first, first, second, null]);
    const other = tracker.observe('another instance', snapshot(second, [first + 620000]));
    assert.equal(other.rows[0].trackedFrom, second);

    tracker.observe('instance', snapshot(second + 60000, []));
    const next = tracker.observe('instance', snapshot(second + 120000, [first + 620000]));
    assert.equal(next.rows[0].trackedFrom, second + 120000);
  } finally {
    tracker.close();
    fs.unlinkSync(file);
    fs.rmdirSync(directory);
  }
});
