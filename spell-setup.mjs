import path from 'node:path';
import {readFile, rename, writeFile} from 'node:fs/promises';

// Match OP.GG's icon keys to Riot's spell IDs independently of the display language.
export const spellIds = new Map(Object.entries({
  SummonerFlash: 4, SummonerSnowball: 32, SummonerHaste: 6, SummonerDot: 14,
  SummonerHeal: 7, SummonerMana: 13, SummonerBarrier: 21, SummonerBoost: 1
}));

export function spellSlots(pair, flashKey) {
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const slots = pair.map(spell => {
    const icon = spell?.image?.split('/').pop()?.replace(/\.png$/i, '');
    return {id: spellIds.get(icon), name: spell?.name};
  });
  if (slots.some(spell => !spell.id || !spell.name) || slots[0].id === slots[1].id) return null;
  const flashIndex = slots.findIndex(spell => spell.id === 4);
  const preferredIndex = flashKey === 'D' ? 0 : 1;
  if (flashIndex >= 0 && flashIndex !== preferredIndex) slots.reverse();
  return slots;
}

const sameSpells = (a, b) => a[0] === b[0] && a[1] === b[1];

export async function createSpellSetup({directory, readSelection, recommend, now = Date.now}) {
  const file = path.join(directory, 'spell-setup.json');
  let enabled = true, flashKey = 'F', handled = null;
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    if (typeof saved.enabled === 'boolean' && ['D', 'F'].includes(saved.flashKey)) {
      enabled = saved.enabled;
      flashKey = saved.flashKey;
      handled = saved.handled ?? null;
    }
  } catch { /* No saved preferences. Use the first-launch defaults. */ }

  let phase = enabled ? 'waiting' : 'off', loadout = '';
  let selection = null, revision = 0, busy = false;
  let writes = Promise.resolve(), pendingSettings = 0;
  const status = () => ({enabled, flashKey, phase, loadout});

  function queueWrite(task) {
    const writing = writes.then(task);
    writes = writing.catch(() => {});
    return writing;
  }

  async function save(settings) {
    await writeFile(file + '.tmp', JSON.stringify(settings));
    await rename(file + '.tmp', file);
  }

  async function configure(on, key) {
    // Opening the board enables automation using the most recently saved Flash key.
    const opening = key === undefined && on === true;
    if (typeof on !== 'boolean' || (!opening && !['D', 'F'].includes(key))) throw Error('Invalid spell preference');
    const unchanged = () => enabled === on && (opening || flashKey === key);
    if (!pendingSettings && unchanged()) return status();
    ++revision;
    ++pendingSettings;
    try {
      await queueWrite(async () => {
        if (unchanged()) return;
        const nextKey = opening ? flashKey : key;
        const nextHandled = opening || (!on && nextKey === flashKey) ? handled : null;
        await save({enabled: on, flashKey: nextKey, handled: nextHandled});
        enabled = on;
        flashKey = nextKey;
        handled = nextHandled;
        selection = null;
        loadout = '';
        phase = enabled ? 'waiting' : 'off';
      });
    } finally {
      --pendingSettings;
    }
    return status();
  }

  async function finish(key, result, caption = '', ids = null) {
    phase = result;
    loadout = caption;
    handled = {key, phase, loadout, ids};
    const settings = {enabled, flashKey, handled};
    await queueWrite(() => save(settings));
  }

  // A pair chosen on the phone counts as manual, just like an edit in the client. Raising the revision stops a lookup in progress.
  async function keepManual(session, id) {
    ++revision;
    selection = null;
    handled = {key: session + '/' + id, phase: 'manual', loadout: '', ids: null};
    if (enabled) {
      phase = 'manual';
      loadout = '';
    }
    // The choice already holds in memory, so a failed save must not stop the spells from changing.
    await queueWrite(() => save({enabled, flashKey, handled})).catch(error => console.error('spell setup',error.message));
  }

  async function tick() {
    if (!enabled || busy || pendingSettings) return;
    const version = revision;
    busy = true;
    try {
      const pick = await readSelection();
      if (revision !== version) return;
      if (!pick) {
        selection = null;
        phase = 'waiting';
        loadout = '';
        return;
      }
      const key = pick.session + '/' + pick.id;
      if (handled?.key === key) {
        if (handled.phase === 'applied' && handled.ids && !sameSpells(handled.ids, pick.spells)) {
          await finish(key, 'manual');
        } else {
          phase = handled.phase;
          loadout = handled.loadout;
        }
        return;
      }
      if (selection?.key !== key) {
        selection = {key, original: pick.spells, retryAt: 0};
        phase = 'looking';
        loadout = '';
      }
      // The client can commit a PATCH even if its response times out.
      if (selection.sent && sameSpells(selection.sent.ids, pick.spells)) {
        await finish(key, 'applied', selection.sent.caption, selection.sent.ids);
        return;
      }
      if (!sameSpells(selection.original, pick.spells)) {
        await finish(key, 'manual');
        return;
      }
      if (now() < selection.retryAt) return;
      phase = 'looking';
      const pair = await recommend(pick.id);
      if (revision !== version) return;
      const slots = spellSlots(pair, flashKey);
      if (!slots) {
        phase = 'unavailable';
        selection.retryAt = now() + 15000;
        return;
      }

      // A trade, a manual choice or the end of champion select can occur during the lookup.
      const fresh = await readSelection();
      if (revision !== version) return;
      if (!fresh || fresh.session !== pick.session || fresh.id !== pick.id) {
        selection = null;
        phase = 'waiting';
        return;
      }
      const ids = slots.map(spell => spell.id);
      const caption = 'D ' + slots[0].name + ' · F ' + slots[1].name;
      if (!sameSpells(fresh.spells, ids)) {
        if (!sameSpells(fresh.spells, selection.original)) {
          await finish(key, 'manual');
          return;
        }
        selection.sent = {ids, caption};
        await fresh.apply(ids);
        if (revision !== version) return;
      }
      await finish(key, 'applied', caption, ids);
    } catch {
      if (revision === version) {
        phase = 'retry';
        if (selection) selection.retryAt = now() + 5000;
      }
    } finally {
      busy = false;
    }
  }
  return {status, configure, tick, keepManual};
}
