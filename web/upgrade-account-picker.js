import {updateAccountDom} from './account-dom.js';
import {icon} from './icons.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const searchable = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});

export function mountUpgradeAccountPicker(root, onSelect) {
  const trigger = root.querySelector('#upgradeAccount');
  const name = trigger.querySelector('strong');
  const instance = trigger.querySelector('small');
  const dialog = root.querySelector('#upgradeAccountDialog');
  const dismiss = dialog.querySelector('#upgradeAccountClose');
  const search = dialog.querySelector('#upgradeAccountSearch');
  const filters = dialog.querySelector('#upgradeAccountFilters');
  const results = dialog.querySelector('#upgradeAccountOptions');
  const scroller = results.parentElement;
  let accounts = new Map(), selected = '', instanceFilter = '', groups = [];

  function renderDialog() {
    const query = searchable(search.value).trim().split(/\s+/).filter(Boolean);
    if (!groups.some(group => group.id === instanceFilter)) instanceFilter = '';
    const choices = [{id: '', label: 'All instances'}, ...groups];
    updateAccountDom(filters, choices.length > 2 ? choices.map(({id, label}) =>
      '<button type="button" data-key="filter:' + esc(id) + '" data-instance="' + esc(id) +
      '" aria-pressed="' + (id === instanceFilter) + '" title="' + esc(label) + '">' + esc(label) + '</button>').join('') : '');
    const matches = groups.filter(group => !instanceFilter || group.id === instanceFilter).map(group => ({
      ...group, accounts: group.accounts.filter(account => query.every(term => account.search.includes(term))),
    })).filter(group => group.accounts.length);
    updateAccountDom(results, matches.length ? matches.map(group =>
      '<section class="upgrade-picker-group" data-key="' + esc(group.id) + '"><h3>' + icon('monitor') + esc(group.label) +
      '</h3><ul>' + group.accounts.map(account =>
        '<li data-key="' + esc(account.id) + '"><button type="button" data-account="' + esc(account.id) +
        '"' + (account.id === selected ? ' aria-current="true"' : '') + '><strong>' + esc(account.name) + '</strong>' +
        (account.townHall ? '<small>TH ' + esc(account.townHall) + '</small>' : '') +
        (account.id === selected ? '<span class="upgrade-picker-check" aria-hidden="true">✓</span>' : '') +
        '</button></li>').join('') + '</ul></section>').join('') :
      '<p class="upgrade-picker-empty" role="status">No matching accounts.</p>');
  }

  function update(nextAccounts, {preferred = '', emptyLabel = 'Choose an account'} = {}) {
    accounts = nextAccounts;
    const byInstance = new Map();
    for (const account of accounts.values()) {
      if (!byInstance.has(account.instance)) byInstance.set(account.instance, {
        id: account.instance, label: account.instanceLabel, accounts: [],
      });
      byInstance.get(account.instance).accounts.push({...account, search: searchable(
        account.name + ' ' + account.instanceLabel + (account.townHall ? ' th' + account.townHall : ''),
      )});
    }
    groups = [...byInstance.values()].sort((a, b) => collator.compare(a.label, b.label));
    for (const group of groups) group.accounts.sort((a, b) => collator.compare(a.name, b.name));
    if (!accounts.has(selected)) selected = accounts.has(preferred) ? preferred : groups[0]?.accounts[0]?.id ?? '';
    const choice = accounts.get(selected);
    const title = choice?.name ?? emptyLabel;
    const label = choice?.instanceLabel ?? '';
    if (name.textContent !== title) name.textContent = title;
    if (instance.textContent !== label) instance.textContent = label;
    instance.hidden = !label;
    trigger.disabled = !choice;
    trigger.setAttribute('aria-label', choice ? 'Account: ' + title + ', ' + label : title);
    if (dialog.open) {
      if (choice) renderDialog();
      else dialog.close();
    }
  }

  trigger.addEventListener('click', () => {
    search.value = '';
    dialog.showModal();
    trigger.setAttribute('aria-expanded', 'true');
    renderDialog();
    scroller.scrollTop = 0;
  });
  dismiss.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => trigger.setAttribute('aria-expanded', 'false'));
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  search.addEventListener('input', () => {
    renderDialog();
    scroller.scrollTop = 0;
  });
  filters.addEventListener('click', event => {
    const button = event.target.closest('button[data-instance]');
    if (!button) return;
    instanceFilter = button.dataset.instance;
    renderDialog();
    scroller.scrollTop = 0;
  });
  results.addEventListener('click', event => {
    const button = event.target.closest('button[data-account]');
    if (!button || !accounts.has(button.dataset.account)) return;
    selected = button.dataset.account;
    dialog.close();
    onSelect();
  });

  return {
    update,
    get value() { return selected; },
    close() { if (dialog.open) dialog.close(); },
    reset() {
      instanceFilter = '';
      update(new Map());
    },
  };
}
