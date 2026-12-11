const {test} = require('node:test');
const assert = require('node:assert/strict');
const slots = require('../service/agent/profile-slot-options.json');

test('all configured research and pet options resolve to Wiki thumbnails', async () => {
  const {upgradeWikiMedia} = await import('../web/upgrade-wiki.js');
  for (const [group, prefix, kind] of [
    ['HOME RESEARCH', 'home_research_', 'research'],
    ['BB RESEARCH', 'bb_research_', 'research'],
    ['PETS', 'pet_upgrade_', 'pet'],
  ]) {
    for (const option of slots[group]) {
      const name = option.slice(prefix.length).replaceAll('_', ' ');
      assert.equal(new URL(upgradeWikiMedia(name, kind)?.thumbnail ?? 'https://missing.invalid').hostname,
        'static.wikia.nocookie.net', name);
    }
  }
  assert.match(upgradeWikiMedia('Electro Dragon', 'research').thumbnail, /Avatar_Electro_Dragon\.png/);
  assert.match(upgradeWikiMedia('Phoenix', 'pet').thumbnail, /Avatar_Phoenix\.png/);
  assert.match(upgradeWikiMedia('Barch Squad', 'research').thumbnail, /Avatar_Barch_Squad\.png/);
  assert.deepEqual(upgradeWikiMedia('Freeze', 'research'), upgradeWikiMedia('Freeze Spell', 'research'));
  assert.equal(upgradeWikiMedia('Freeze', 'pet'), null);
  assert.equal(upgradeWikiMedia('Unknown upgrade', 'research'), null);
});
