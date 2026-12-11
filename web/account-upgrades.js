import {updateAccountDom} from './account-dom.js';
import {createAccountRefresh} from './account-refresh.js';
import {icon} from './icons.js';
import {townHallWikiImage, upgradeWikiMedia} from './upgrade-wiki.js?v=4';
import {mountUpgradeAccountPicker} from './upgrade-account-picker.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, item => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[item]);

export function formatUpgradeEstimate(endsAt, precision, now) {
  if (!Number.isFinite(endsAt) || !(precision > 0)) return 'Time unreadable';
  if (endsAt <= now) return 'Due · awaiting confirmation';
  let remaining = Math.ceil((endsAt - now) / (1000 * precision)) * precision;
  const parts = [];
  for (const [unit, suffix] of [[86400, 'd'], [3600, 'h'], [60, 'm'], [1, 's']]) {
    if (unit < precision) break;
    const count = Math.floor(remaining / unit);
    if (count) parts.push(count + suffix);
    remaining %= unit;
  }
  return '≈ ' + parts.slice(0, 2).join(' ');
}

const accountKey = ({instance, profile}) => JSON.stringify([instance, profile]);
const dateTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const heroes = new Set(['archer queen', 'barbarian king', 'dragon duke', 'grand warden', 'minion prince', 'royal champion']);
const groups = [
  {kind: 'builder', label: 'Buildings & heroes'},
  {kind: 'research', label: 'Laboratory'},
  {kind: 'pet', label: 'Pets'},
  {kind: 'other', label: 'Other upgrades'},
];
const attentionStates = new Set(['read-error', 'no-folder', 'config-error']);

function phase(endsAt, now) {
  if (!Number.isFinite(endsAt)) return 'unreadable';
  return endsAt <= now ? 'due' : 'running';
}

function observedPercent(from, end, now) {
  return Math.floor(Math.max(0, Math.min(1, (now - from) / (end - from))) * 1000) / 10;
}

function renderUpgradeRow(row, index, now, failedThumbnails) {
  const name = row.name || 'Name unreadable';
  const isHero = heroes.has(name.toLowerCase());
  const timing = Number.isFinite(row.endsAt)
    ? ' data-ends-at="' + esc(row.endsAt) + '" data-precision="' + esc(row.precision) + '"' : '';
  const progress = Number.isFinite(row.trackedFrom) && row.endsAt > row.trackedFrom
    ? '<span class="upgrade-progress-track"><progress class="upgrade-progress" max="100" value="' + observedPercent(row.trackedFrom, row.endsAt, now) +
      '" data-tracked-from="' + esc(row.trackedFrom) + '" data-end="' + esc(row.endsAt) +
      '" aria-label="Progress since first recorded for ' + esc(name) + '"></progress></span>'
    : '';
  const media = upgradeWikiMedia(row.name, row.kind);
  const image = media && !failedThumbnails.has(media.thumbnail)
    ? '<img src="' + esc(media.thumbnail) + '" alt="" width="96" height="96" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '';
  const badge = 'upgrade-entry-icon' + (isHero ? ' is-hero' : '');
  const emblem = image + icon(row.kind === 'research' ? 'flask' : isHero || row.kind === 'pet' ? 'shield' : 'hammer');
  const picture = media
    ? '<a class="' + badge + '" href="' + esc(media.gallery) + '" target="_blank" rel="noopener noreferrer" aria-label="View the ' +
      esc(name) + ' gallery on the Clash of Clans Wiki">' + emblem + '</a>'
    : '<span class="' + badge + '">' + emblem + '</span>';
  return '<li class="upgrade-entry" data-key="' + index + '">' + progress +
    '<div class="upgrade-entry-reference">' + picture + '<span class="upgrade-entry-name"><strong>' +
    esc(name) + '</strong></span></div>' +
    '<span class="upgrade-countdown" data-upgrade-phase="' + phase(row.endsAt, now) + '">' + icon('clock') +
    '<span' + timing + '>' + esc(formatUpgradeEstimate(row.endsAt, row.precision, now)) + '</span></span></li>';
}

function renderUpgradeGroups(snapshot, now, failedThumbnails) {
  if (!snapshot) return '<section class="upgrade-list"><p class="upgrade-empty-message">Waiting for upgrade data from ACBot.</p></section>';
  return groups.map(({kind, label}) => {
    const rows = snapshot.rows.filter(row => (row.kind ?? 'builder') === kind);
    const count = snapshot.counts?.[kind];
    if (!rows.length && !count && kind !== 'builder') return '';
    const summary = count ? (count.total - count.free) + '/' + count.total + ' busy'
      : rows.length ? rows.length + ' recorded' : '';
    const body = rows.length ? '<ul class="upgrade-entries">' +
      rows.map((row, index) => renderUpgradeRow(row, index, now, failedThumbnails)).join('') + '</ul>'
      : '<p class="upgrade-empty-message">No timers recorded.</p>';
    return '<section class="upgrade-list" data-key="' + kind + '"><div class="upgrade-list-head"><h3>' +
      esc(label) + '</h3>' + (summary ? '<span>' + esc(summary) + '</span>' : '') + '</div>' + body + '</section>';
  }).join('');
}

export function mountAccountUpgrades({root, configuredInstances, get, signedIn}) {
  const picker = mountUpgradeAccountPicker(root, renderAccount);
  const refresh = root.querySelector('#upgradeRefresh');
  const status = root.querySelector('#upgradeScanStatus');
  const scanList = root.querySelector('#upgradeScanInstances');
  const list = root.querySelector('#upgradeCaptureList');
  const failedImages = new Set();
  list.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    if (image.hasAttribute('data-town-hall-art')) {
      failedImages.add(image.getAttribute('src'));
      renderAccount();
    } else if (image.closest('.upgrade-entry-icon')) {
      failedImages.add(image.getAttribute('src'));
      image.remove();
    }
  }, true);
  const states = {
    available: 'Upgrade timers available',
    'waiting-file': 'Waiting for ACBot to write the export',
    'waiting-data': 'Export is empty',
    'setup-pending': 'Enabling upgrade export',
    'config-error': 'Could not enable export yet · retrying',
    'no-folder': 'ACBot folder unavailable',
    'read-error': 'Export temporarily unreadable · retrying',
  };
  let showing = false, last = null, sampledAt = 0, receivedAt = 0;
  let profiles = [], inventoryKey = null, loadingProfiles = false, profileError = false;

  function tickClock() {
    if (!showing || !sampledAt) return;
    const now = sampledAt + performance.now() - receivedAt;
    for (const timer of list.querySelectorAll('[data-ends-at]')) {
      const text = formatUpgradeEstimate(Number(timer.dataset.endsAt), Number(timer.dataset.precision), now);
      if (timer.textContent !== text) timer.textContent = text;
      const nextPhase = phase(Number(timer.dataset.endsAt), now);
      if (timer.parentElement.dataset.upgradePhase !== nextPhase) timer.parentElement.dataset.upgradePhase = nextPhase;
    }
    for (const bar of list.querySelectorAll('.upgrade-progress')) {
      const next = observedPercent(Number(bar.dataset.trackedFrom), Number(bar.dataset.end), now);
      if (bar.value !== next) bar.value = next;
    }
  }

  function renderAccount() {
    if (!last) return;
    const labels = new Map([...last.instances, ...configuredInstances()].map(item => [item.id, item.label]));
    const accounts = new Map();
    for (const item of [...last.captures, ...profiles]) {
      const id = accountKey(item);
      const name = item.name || item.profile;
      const instanceLabel = labels.get(item.instance) || item.instance;
      accounts.set(id, {id, name, instance: item.instance, instanceLabel, townHall: item.townHall});
    }
    picker.update(accounts, {
      preferred: last.captures.length ? accountKey(last.captures[0]) : '',
      emptyLabel: loadingProfiles ? 'Loading accounts…' : 'No accounts available',
    });
    const village = accounts.get(picker.value);
    const snapshot = last.captures.find(item => accountKey(item) === picker.value);
    if (!village) {
      const message = loadingProfiles ? 'Loading accounts…'
        : profileError ? 'Some account profiles could not be loaded. Reopen Upgrades to try again.'
        : 'Add an ACBot account to view upgrades.';
      updateAccountDom(list, '<div class="upgrade-empty" data-key="empty">' + icon('hammer') +
        '<p>' + esc(message) + '</p></div>');
      return;
    }
    const hall = village.townHall ? '<span class="upgrade-town-hall">TH ' + esc(village.townHall) + '</span>' : '';
    const hallImage = townHallWikiImage(village.townHall);
    const art = hallImage && !failedImages.has(hallImage)
      ? '<img class="upgrade-village-art" data-town-hall-art src="' + esc(hallImage) + '" alt="" referrerpolicy="no-referrer">'
      : '<img class="upgrade-village-art" src="assets/resource-upgrades.png" alt="" width="1312" height="1199">';
    const updated = snapshot ? icon('clock') + '<time datetime="' + new Date(snapshot.observedAt).toISOString() +
      '">Updated ' + esc(dateTime.format(snapshot.observedAt)) + '</time>' : 'Waiting for the first export';
    const progressNote = snapshot?.rows.some(row => Number.isFinite(row.trackedFrom) && row.endsAt > row.trackedFrom)
      ? '<p class="upgrade-progress-note">Progress since first recorded</p>' : '';
    updateAccountDom(list, '<article class="upgrade-capture" data-key="' + esc(village.id) + '">' +
      '<header class="upgrade-village">' + art +
      '<div class="upgrade-village-copy"><p class="upgrade-emulator">' + icon('monitor') + esc(village.instanceLabel) + '</p>' +
      '<div class="upgrade-village-title"><h2>' + esc(village.name) + '</h2>' + hall + '</div>' +
      '<p class="upgrade-captured">' + updated + '</p>' + progressNote + '</div></header>' +
      renderUpgradeGroups(snapshot, last.sampledAt, failedImages) + '</article>');
    tickClock();
  }

  const profileLoader = createAccountRefresh({
    async request(instances, signal) {
      const batches = await Promise.allSettled(instances.map(async id => {
        const result = await get('/api/instances/' + encodeURIComponent(id) + '/profiles', {signal});
        return result.profiles.filter(item => item.available && item.id !== '__global__')
          .map(item => ({
            instance: id, profile: item.id, name: item.name,
            townHall: Number.isInteger(item.metadata?.townHall) && item.metadata.townHall > 0 ? item.metadata.townHall : null,
          }));
      }));
      return {
        profiles: batches.flatMap(batch => batch.status === 'fulfilled' ? batch.value : []),
        failed: batches.some(batch => batch.status === 'rejected'),
      };
    },
    render(result) {
      profiles = result.profiles;
      profileError = result.failed;
      loadingProfiles = false;
      renderAccount();
    },
  });

  const loader = createAccountRefresh({
    request: (_query, signal) => get('/api/upgrade-observations', {signal}),
    render(result) {
      last = result;
      sampledAt = result.sampledAt;
      receivedAt = performance.now();
      const available = result.instances.filter(item => item.state === 'available').length;
      const message = result.instances.length ? available + ' / ' + result.instances.length + ' instances with data' : 'No instances configured.';
      if (status.textContent !== message) status.textContent = message;
      updateAccountDom(scanList, result.instances.map(item => {
        const tone = item.state === 'available' ? 'ready' : attentionStates.has(item.state) ? 'attention' : 'waiting';
        return '<li data-key="' + esc(item.id) + '" data-scan-tone="' + tone + '"><span class="upgrade-scan-dot"></span>' +
          '<div><strong>' + esc(item.label) + '</strong><small>' + esc(states[item.state] || 'Waiting for status') + '</small></div></li>';
      }).join(''));
      const ids = [...new Set([...configuredInstances(), ...result.instances].map(item => item.id))].sort();
      const key = JSON.stringify(ids);
      if (key !== inventoryKey) {
        profiles = profiles.filter(item => ids.includes(item.instance));
        inventoryKey = key;
        loadingProfiles = ids.length > 0;
        profileError = false;
        void profileLoader.load(ids, {force: true});
      }
      renderAccount();
    },
    onState(state, error) {
      refresh.setAttribute('aria-busy', String(state === 'loading'));
      if (state === 'error') status.textContent = error === 'Endpoint not found.'
        ? 'Update the PC agent to read ACBot upgrade exports.' : 'Could not load upgrade timers.';
    },
  });

  function tick(force = false) {
    if (!showing || !signedIn()) return;
    refresh.disabled = false;
    void loader.load(null, {force});
  }

  refresh.onclick = () => {
    tick(true);
    if (inventoryKey) void profileLoader.load(JSON.parse(inventoryKey), {force: true});
  };

  return {
    show() { showing = true; tick(true); },
    hide() {
      showing = false;
      inventoryKey = null;
      picker.close();
      loader.stop();
      profileLoader.stop();
    },
    tick,
    tickClock,
    reset() {
      loader.stop();
      profileLoader.stop();
      last = null;
      profiles = [];
      inventoryKey = null;
      profileError = false;
      loadingProfiles = false;
      sampledAt = 0;
      refresh.disabled = true;
      refresh.removeAttribute('aria-busy');
      picker.reset();
      updateAccountDom(list, '<div class="upgrade-empty">' + icon('hammer') + '<p>Sign in to view account upgrades.</p></div>');
      updateAccountDom(scanList, '');
      status.textContent = 'Connect the PC agent to see upgrade timers.';
    },
  };
}
