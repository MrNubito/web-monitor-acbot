import {syncAccountOptions} from './account-dom.js';
import {createAccountRefresh} from './account-refresh.js';
import {createVideoLiveView} from './video-live.js';

const states = {
  working: 'Recent bot activity', idle: 'App open · no recent activity',
  closed: 'APK closed', disconnected: 'Device offline', paused: 'Bot paused or stopped',
  unknown: 'Waiting for app activity', error: 'Monitoring unavailable',
  'not-configured': 'ADB setup required',
};
const clock = new Intl.DateTimeFormat(undefined, {timeStyle: 'medium'});
const timestamp = value => value ? clock.format(value) : '—';

export function mountAndroidApk({root, get, post, open, signedIn}) {
  const element = name => root.querySelector('#apk' + name);
  const picker = element('Instance'), refresh = element('Refresh'), notice = element('Notice');
  const content = element('Content'), state = element('State'), job = element('Job');
  const start = element('Start'), stop = element('Stop'), cancel = element('Cancel');
  const logs = element('Logs'), logFilter = element('LogFilter'), count = element('LogCount');
  const shot = element('Shot'), toggle = element('Live'), quality = element('Quality');
  const preview = element('Preview'), placeholder = element('Placeholder'), mediaStatus = element('MediaStatus');
  let showing = false, inventory, selected, actionPending = false, objectUrl, request, nextPoll = 0;

  const setText = (target, text) => { if (target.textContent !== text) target.textContent = text; };
  const route = (id, action) => '/api/android/instances/' + encodeURIComponent(id) + '/' + action;
  const live = createVideoLiveView({
    video: element('Video'),
    open: (id, level, signal) => open(route(id, 'video') + '?quality=' + encodeURIComponent(level), {signal}),
    quality: () => quality.value,
    onState(stage, message) {
      toggle.textContent = live.active ? 'Stop live' : 'Live view';
      placeholder.hidden = stage === 'live' || !preview.hidden;
      setText(mediaStatus, message);
    },
  });
  function clearPreview() {
    request?.abort();
    request = null;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    preview.removeAttribute('src');
    preview.hidden = true;
    placeholder.hidden = false;
  }

  function renderLogs() {
    const query = logFilter.value.trim().toLowerCase();
    const all = selected?.logs || [];
    const visible = all.filter(item => item.text.toLowerCase().includes(query));
    const text = visible.length ? visible.map(item => timestamp(item.at) + '  ' + item.text).join('\n')
      : query ? 'No matching messages.' : 'Waiting for activity from the APK.';
    if (logs.textContent !== text) {
      const atBottom = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 28;
      const scroll = logs.scrollTop;
      logs.textContent = text;
      logs.scrollTop = atBottom ? logs.scrollHeight : scroll;
    }
    setText(count, visible.length + (query ? ' / ' + all.length : '') + ' lines');
  }

  function render() {
    const instances = inventory?.instances || [];
    syncAccountOptions(picker, instances.length ? instances : [{id: '', label: 'No APK instances configured'}]);
    if (selected) picker.value = selected.id;
    const available = signedIn() && inventory?.adbReady && selected;
    picker.disabled = !instances.length || !signedIn();
    refresh.disabled = !signedIn();
    content.hidden = !selected;
    notice.hidden = Boolean(available);
    setText(notice, !signedIn() ? 'Connect your PC agent to view Android APK instances.'
      : !inventory ? 'Loading Android APK instances…'
        : !instances.length ? 'Add an instance in Settings → Android APK.'
          : 'Set an ADB executable in Settings → AutoClash.');
    start.disabled = !available || actionPending || selected.busy;
    stop.disabled = !available || actionPending || selected.busy || !selected.appOpen;
    cancel.hidden = selected?.job?.type !== 'start' || !['running', 'cancelling'].includes(selected.job.state);
    cancel.disabled = actionPending || selected?.job?.state === 'cancelling';
    shot.disabled = !available || !selected.connected || Boolean(request);
    toggle.disabled = !available || !selected.connected;
    if (!selected) return;
    const runningJob = selected.job?.state === 'running' || selected.job?.state === 'cancelling';
    setText(state, runningJob ? 'Action in progress' : states[selected.status] || states.unknown);
    state.dataset.state = selected.status;
    setText(element('Package'), selected.packageName);
    setText(job, selected.job?.message || selected.error || '');
    job.hidden = !job.textContent;
    job.dataset.state = selected.job?.state || '';
    setText(element('Attacks'), String(selected.counts?.attacks ?? '—'));
    setText(element('Donations'), String(selected.counts?.donations ?? '—'));
    setText(element('Stars'), String(selected.counts?.stars ?? '—'));
    setText(element('Activity'), timestamp(selected.lastActivityAt));
    setText(element('Checked'), timestamp(selected.lastCheckAt));
    renderLogs();
  }

  const loader = createAccountRefresh({
    request: (id, signal) => get('/api/android/workspace?instance=' + encodeURIComponent(id), {signal}),
    render(result) {
      if (result.selected?.id !== selected?.id) {
        clearPreview();
        live.stop('Ready to capture the emulator.');
      }
      inventory = result;
      selected = result.selected;
      render();
    },
    onState(status, error) {
      if (status !== 'error') return;
      notice.hidden = false;
      setText(notice, error === 'Endpoint not found.' ? 'Update the PC agent to use the Android APK page.' : error);
    },
  });

  function tick(force = false) {
    if (!showing || !signedIn() || (!force && Date.now() < nextPoll)) return;
    nextPoll = Date.now() + 5000;
    void loader.load(picker.value, {force});
  }

  async function action(type) {
    const id = selected?.id;
    if (!id || actionPending) return;
    if (type === 'stop' && !window.confirm('Close ACBot on this Android instance?')) return;
    actionPending = true;
    render();
    try {
      const result = await post(route(id, type));
      if (id === selected?.id && result.job) Object.assign(selected, {job: result.job, busy: true});
      tick(true);
    } catch (error) {
      if (id === selected?.id) {
        selected.job = {state: 'failed', message: error.message};
      }
    } finally {
      actionPending = false;
      render();
    }
  }

  picker.onchange = () => {
    clearPreview();
    live.stop('Choose a preview for this instance.');
    content.hidden = true;
    tick(true);
  };
  refresh.onclick = () => tick(true);
  start.onclick = () => void action('start');
  stop.onclick = () => void action('stop');
  cancel.onclick = () => void action('cancel');
  logFilter.oninput = renderLogs;
  toggle.onclick = () => {
    if (live.active) live.stop();
    else if (selected) {
      clearPreview();
      live.start(selected.id);
    }
  };
  quality.onchange = () => { if (live.active && selected) live.start(selected.id); };
  shot.onclick = async () => {
    if (!selected || request) return;
    const id = selected.id;
    live.stop('Capturing screenshot…');
    clearPreview();
    const capture = new AbortController();
    request = capture;
    render();
    try {
      const response = await open(route(id, 'screen'), {signal: capture.signal});
      const image = await response.blob();
      if (capture.signal.aborted) return;
      if (!image.size || image.type !== 'image/png') throw Error('No Android screenshot was returned.');
      objectUrl = URL.createObjectURL(image);
      preview.src = objectUrl;
      preview.hidden = false;
      placeholder.hidden = true;
      setText(mediaStatus, 'Screenshot · ' + timestamp(Date.now()));
    } catch (error) {
      if (!capture.signal.aborted) setText(mediaStatus, error.message);
    } finally {
      if (request === capture) {
        request = null;
        render();
      }
    }
  };

  function suspend() {
    if (live.active) live.stop();
    if (request) clearPreview();
  }
  function reset() {
    loader.stop();
    clearPreview();
    live.stop();
    inventory = selected = null;
    render();
  }
  return {
    show() { showing = true; render(); tick(true); },
    hide() { showing = false; loader.stop(); suspend(); },
    tick, suspend, reset,
  };
}
