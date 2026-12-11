const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const botFile = path.resolve(__dirname, "../service/agent/bot.js");
const source = fs.readFileSync(botFile, "utf8").split("\nmain().catch(")[0];
const detected = "09:04:19 | [STARTUP]Maintenance break detected, waiting";
const sleeping = "09:04:30 | [MAINTENANCE] Estimated time 6m, sleeping 7m";

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "acbot-maintenance-"));
  const file = path.join(directory, "bot.txt");
  fs.writeFileSync(file, "");
  t.after(() => {
    for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name));
    fs.rmdirSync(directory);
  });

  let now = Date.UTC(2026, 11, 11, 9, 4, 19);
  const alerts = [], restarts = [], statuses = [];
  const { checkLog, initializeLog, parseLogFiles } = vm.runInNewContext(source + "\n" + [
    "handleAutoClashUpdate = async () => {};",
    "handleRestartCandidate = onRestart;",
    "({checkLog, initializeLog, parseLogFiles});",
  ].join("\n"), {
    require: createRequire(botFile),
    Buffer,
    process: { env: {}, cwd: () => directory },
    WebSocket: class {},
    Date: class extends Date { static now() { return now; } },
    onRestart: async (_log, _config, reason) => restarts.push(reason),
  });
  const log = parseLogFiles("th16 - 3=" + file)[0];
  log.statusMessageId = "status";
  const config = {
    stalledAfterSeconds: 120,
    maxLinesPerCheck: 35,
    maxStoredLines: 100,
    state: {},
    renameChannel: async () => {},
    editPayload: async (_channel, _id, payload) => statuses.push(payload.embeds[0].fields[0].value),
    send: async (_channel, message) => {
      alerts.push(message);
      return { id: "alert" };
    },
  };
  initializeLog(log, file);

  return {
    log, alerts, restarts, statuses,
    append(line) {
      fs.appendFileSync(file, line + "\n");
      fs.utimesSync(file, now / 1000, now / 1000);
    },
    advance(seconds) { now += seconds * 1000; },
    poll: () => checkLog(log, config),
    reload() {
      const freshLog = parseLogFiles("th16 - 3=" + file)[0];
      initializeLog(freshLog, file);
      return freshLog;
    },
  };
}

test("maintenance uses the announced sleep and resumes inactivity recovery after the usual grace period", async (t) => {
  const monitor = fixture(t);
  monitor.append(detected);
  await monitor.poll();
  assert.equal(monitor.statuses.at(-1), "Waiting / game maintenance");
  monitor.advance(11);
  monitor.append(sleeping);
  await monitor.poll();

  monitor.advance(7 * 60 - 1);
  await monitor.poll();
  assert.equal(monitor.log.status, "paused");
  assert.deepEqual(monitor.alerts, []);
  assert.deepEqual(monitor.restarts, []);

  monitor.advance(120);
  await monitor.poll();
  assert.deepEqual(monitor.restarts, []);
  monitor.advance(1);
  await monitor.poll();
  assert.equal(monitor.log.status, "stalled");
  assert.equal(monitor.alerts.length, 1);
  assert.deepEqual(monitor.restarts, ["no new log lines"]);
});

test("maintenance survives a monitor reload and normal log activity clears it", async (t) => {
  const monitor = fixture(t);
  monitor.append(sleeping);
  await monitor.poll();
  monitor.advance(3 * 60);
  assert.equal(monitor.reload().maintenanceUntil, monitor.log.maintenanceUntil);

  monitor.append("09:07:19 | [STARTUP] Home Village confirmed");
  await monitor.poll();
  assert.equal(monitor.log.maintenanceUntil, 0);
  assert.equal(monitor.statuses.at(-1), "Working");
  assert.equal(monitor.reload().maintenanceUntil, 0);
});

test("maintenance without an announced sleep times out", async (t) => {
  const monitor = fixture(t);
  monitor.append(detected);
  await monitor.poll();
  monitor.advance(10 * 60 + 120);
  await monitor.poll();
  assert.deepEqual(monitor.restarts, ["no new log lines"]);
  assert.equal(monitor.reload().maintenanceUntil, 0);
});
