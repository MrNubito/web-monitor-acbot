const fs = require('node:fs');
const {ApkObservation, configFromEnv, pollApkObservation} = require('./agent/android-apk-monitor');

function createAndroidDashboard(engine, {poll = pollApkObservation, now = Date.now} = {}) {
  const observations = new Map();
  const jobs = new Map();

  function config() {
    return configFromEnv(engine.envFromConfig(engine.configFromEnv()), {requireDiscord: false});
  }

  function find(settings, id) {
    const instance = settings.instances.find(item => item.id === id);
    if (!instance) throw Object.assign(Error('Android APK instance not found.'), {status: 404});
    return instance;
  }

  function requireAdb(settings) {
    if (!settings.adbPath || !fs.existsSync(settings.adbPath)) {
      throw Error('Set an ADB executable in Settings → AutoClash.');
    }
  }

  function record(instance, adbPath) {
    const key = JSON.stringify([instance.device, instance.packageName, adbPath]);
    let entry = observations.get(instance.id);
    if (entry?.key !== key) {
      const observation = new ApkObservation({...instance, liveLogChannelId: ''}, now());
      entry = {key, observation, inFlight: null};
      observations.set(instance.id, entry);
    }
    return entry;
  }

  async function status(id) {
    const settings = config();
    const adbReady = Boolean(settings.adbPath && fs.existsSync(settings.adbPath));
    const instances = settings.instances.map(({id, label}) => ({id, label}));
    const selected = settings.instances.find(item => item.id === id) || settings.instances[0];
    const reply = {instances, adbReady, selected: null};
    for (const key of observations.keys()) {
      if (!instances.some(item => item.id === key)) observations.delete(key);
    }
    if (!selected) return reply;

    const entry = record(selected, settings.adbPath);
    const {observation} = entry;
    if (adbReady && !entry.inFlight && (!observation.lastCheckAt || now() - observation.lastCheckAt >= 5000)) {
      entry.inFlight = (async () => {
        try { observation.status = await poll(observation, settings, undefined, now); }
        catch {
          observation.connected = false;
          observation.status = 'error';
          observation.error = 'Unable to read APK status. Check ADB settings.';
        } finally {
          observation.lastCheckAt = now();
          entry.inFlight = null;
        }
      })();
    }
    await entry.inFlight;
    const activeJob = jobs.get(selected.device);
    const job = activeJob?.id === selected.id ? {...activeJob} : null;
    reply.selected = {
      id: selected.id,
      packageName: selected.packageName,
      status: adbReady ? observation.status : 'not-configured',
      connected: adbReady && Boolean(observation.connected),
      appOpen: Boolean(observation.pid) && Boolean(observation.connected),
      lastActivityAt: observation.lastActivityAt,
      lastCheckAt: observation.lastCheckAt,
      error: observation.error,
      counts: observation.primed || observation.lastActivityAt
        ? {attacks: observation.attacks, donations: observation.donations, stars: observation.latestStars}
        : null,
      logs: observation.recent,
      job,
      busy: activeJob?.state === 'running' || activeJob?.state === 'cancelling',
    };
    return reply;
  }

  function action(id, type) {
    const settings = config();
    const instance = find(settings, id);
    const previous = jobs.get(instance.device);
    if (type === 'cancel') {
      if (previous?.id === id && previous.type === 'start' && previous.state === 'running') {
        previous.state = 'cancelling';
        previous.message = 'Cancelling startup…';
        engine.cancelAndroidAutostart(instance.device);
      }
      return {ok: true};
    }
    requireAdb(settings);
    if (previous?.state === 'running' || previous?.state === 'cancelling') {
      throw Object.assign(Error('An Android action is already running for this device.'), {status: 409});
    }
    const job = {id, type, state: 'running', message: type === 'start' ? 'Starting ACBot…' : 'Closing ACBot…'};
    jobs.set(instance.device, job);
    async function run() {
      try {
        if (type === 'start') {
          const result = await engine.runAndroidAutostart(instance, settings.adbPath, message => {
            if (job.state === 'running') job.message = message;
          });
          job.message = result.alreadyRunning ? 'ACBot is already running.' : 'ACBot is running.';
        } else {
          await engine.stopAndroidApk(instance, settings.adbPath);
          job.message = 'ACBot APK closed.';
        }
        job.state = 'completed';
      } catch (error) {
        const cancelled = job.state === 'cancelling';
        job.state = cancelled ? 'cancelled' : 'failed';
        job.message = cancelled ? 'Startup cancelled.' : String(error.message || error).split(/\r?\n/)[0].slice(0, 280);
      }
      const entry = observations.get(id);
      if (entry) entry.observation.lastCheckAt = null;
    }
    void run();
    return {ok: true, job: {...job}};
  }

  function media(id) {
    const settings = config();
    const instance = find(settings, id);
    requireAdb(settings);
    return {...instance, id: 'apk:' + instance.id};
  }

  return {status, action, media};
}

module.exports = {createAndroidDashboard};
