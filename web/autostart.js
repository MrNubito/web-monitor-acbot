import {createAccountRefresh} from './account-refresh.js';

export function mountAutostart({root, get, post, signedIn}) {
  const element = name => root.querySelector('#autostart' + name);
  const fields = element('Instances'), queueList = element('Queue');
  const start = element('Start'), selectActive = element('SelectActive');
  const clear = element('Clear'), cancel = element('Cancel');
  const count = element('Count'), notice = element('Notice'), summary = element('Summary');
  const progress = element('Progress');
  const selected = new Set();
  let instances = [], queue = null, showing = false, sending = false, generation = 0;
  let inventoryKey = '', queueKey = '';
  const locked = () => sending || ['running', 'cancelling'].includes(queue?.state);
  const stateLabels = {
    queued: 'Queued', opening: 'Opening', updating: 'Updating', starting: 'Starting', waiting: 'Verifying',
    confirmed: 'Confirmed', failed: 'Failed', cancelled: 'Cancelled', skipped: 'Not started',
  };
  const summaries = {
    running: 'Starting one instance at a time.',
    cancelling: 'Cancelling the queue. A start already sent may still finish.',
    cancelled: 'Queue cancelled.',
    failed: 'Startup attempts failed.',
    partial: 'Queue finished with errors.',
    completed: 'All selected instances confirmed.',
  };

  function node(tag, className, text) {
    const result = root.ownerDocument.createElement(tag);
    result.className = className;
    result.textContent = text;
    return result;
  }

  function render() {
    const nextInventory = JSON.stringify(instances);
    if (nextInventory !== inventoryKey) {
      inventoryKey = nextInventory;
      fields.replaceChildren(...instances.map(instance => {
        const label = node('label', 'autostart-choice', '');
        const input = node('input', '', '');
        input.type = 'checkbox';
        input.value = instance.id;
        const flag = node('small', 'autostart-flag', instance.active ? 'Active' : 'Manual');
        flag.dataset.active = String(instance.active);
        label.append(input, node('span', 'autostart-name', instance.label), flag);
        return label;
      }));
    }
    for (const input of fields.querySelectorAll('input')) input.checked = selected.has(input.value);
    fields.disabled = locked() || !signedIn();
    selectActive.disabled = fields.disabled || !instances.some(item => item.active);
    clear.disabled = fields.disabled || !selected.size;
    start.disabled = fields.disabled || !selected.size;
    count.textContent = selected.size + ' selected';
    cancel.hidden = !['running', 'cancelling'].includes(queue?.state);
    cancel.disabled = sending || queue?.state === 'cancelling';

    const nextQueue = JSON.stringify(queue);
    if (nextQueue === queueKey) return;
    queueKey = nextQueue;
    queueList.replaceChildren(...(queue?.instances || []).map(item => {
      const row = node('li', '', '');
      const state = node('span', 'autostart-state', stateLabels[item.state]);
      state.dataset.state = item.state;
      row.append(node('strong', 'autostart-name', item.label), state, node('p', 'muted', item.message));
      return row;
    }));
    progress.hidden = !queue;
    const confirmed = queue?.instances.filter(item => item.state === 'confirmed').length || 0;
    const failed = queue?.instances.filter(item => item.state === 'failed').length || 0;
    progress.max = queue?.instances.length || 1;
    progress.value = confirmed;
    summary.textContent = queue
      ? summaries[queue.state] + ' ' + confirmed + ' of ' + queue.instances.length + ' confirmed.' +
        (failed ? ' ' + failed + ' failed.' : '')
      : 'Instances start one at a time. Each result appears here before the next attempt.';
  }

  const loader = createAccountRefresh({
    request: (_query, signal) => get('/api/autostart', {signal}),
    render(result) {
      instances = result.instances;
      for (const id of selected) if (!instances.some(item => item.id === id)) selected.delete(id);
      queue = result.queue;
      notice.textContent = instances.length ? '' : 'Add an ACBot instance in Settings.';
      render();
    },
    onState(state, error) {
      if (state === 'error') notice.textContent = error === 'Endpoint not found.'
        ? 'Update the PC agent to use AutoStart.' : 'Could not load AutoStart. ' + error;
    },
  });

  function tick() {
    if (showing && signedIn() && !sending) void loader.load('autostart');
  }

  async function send(route, payload) {
    if (sending || !signedIn()) return;
    const request = generation;
    sending = true;
    loader.stop();
    notice.textContent = '';
    render();
    try {
      const result = await post(route, payload);
      if (request === generation) queue = result;
    } catch (error) {
      if (request === generation) notice.textContent = error.message;
    } finally {
      if (request === generation) {
        sending = false;
        render();
      }
    }
  }

  fields.onchange = event => {
    const input = event.target;
    if (input.checked) selected.add(input.value);
    else selected.delete(input.value);
    render();
  };
  selectActive.onclick = () => {
    selected.clear();
    for (const instance of instances) if (instance.active) selected.add(instance.id);
    render();
  };
  clear.onclick = () => { selected.clear(); render(); };
  start.onclick = () => {
    if (locked() || !selected.size) return;
    void send('/api/autostart', {instances: instances.filter(item => selected.has(item.id)).map(item => item.id)});
  };
  cancel.onclick = () => {
    if (queue?.state === 'running') void send('/api/autostart/cancel', {id: queue.id});
  };

  return {
    show() { showing = true; tick(); },
    hide() { showing = false; loader.stop(); },
    tick,
    reset() {
      generation++;
      loader.stop();
      sending = false;
      instances = [];
      queue = null;
      selected.clear();
      notice.textContent = signedIn() ? 'Loading instances…' : 'Sign in to load instances.';
      render();
      tick();
    },
  };
}
