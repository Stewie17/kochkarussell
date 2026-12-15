/*
 * Kochkarussell – Oberfläche und Datenhaltung.
 * Abhängigkeiten: db.js (window.DB), planner.js (window.Planner)
 */
(function () {
  'use strict';

  const DEFAULT_SIDES = ['Kartoffeln', 'Nudeln', 'Reis', 'Brot', 'Sonstiges'];
  const FALLBACK_SIDE = 'Sonstiges';
  const EXPORT_FORMAT = 'essensplaner-sicherung';

  const SAMPLE_DISHES = [
    ['Spaghetti Bolognese', 'Nudeln', false, 'Hackfleisch, Tomaten, Zwiebeln, Karotte, Parmesan'],
    ['Käsespätzle', 'Nudeln', true, 'Spätzle, Bergkäse, Röstzwiebeln'],
    ['Gemüse-Lasagne', 'Nudeln', true, 'Zucchini, Paprika, Tomatensoße, Béchamel'],
    ['Gemüse-Curry mit Kichererbsen', 'Reis', true, 'Kichererbsen, Kokosmilch, Spinat, Currypaste'],
    ['Hähnchen-Geschnetzeltes', 'Reis', false, 'Hähnchenbrust, Champignons, Sahnesoße'],
    ['Chili con Carne', 'Reis', false, 'Hackfleisch, Kidneybohnen, Mais, Paprika'],
    ['Linsen-Dal', 'Reis', true, 'Rote Linsen, Tomaten, Ingwer, Kreuzkümmel'],
    ['Ofenkartoffeln mit Kräuterquark', 'Kartoffeln', true, 'Kartoffeln, Quark, Schnittlauch, Petersilie'],
    ['Frikadellen mit Kartoffelpüree', 'Kartoffeln', false, 'Hackfleisch, Kartoffeln, Milch, Butter'],
    ['Lachs mit Dillkartoffeln', 'Kartoffeln', false, 'Lachsfilet, Kartoffeln, Dill, Zitrone'],
    ['Tomatensuppe mit Brot', 'Brot', true, 'Tomaten, Zwiebeln, Basilikum, Baguette'],
    ['Shakshuka', 'Brot', true, 'Eier, Tomaten, Paprika, Fladenbrot'],
    ['Flammkuchen', 'Brot', false, 'Schmand, Speck, Zwiebeln'],
    ['Pfannkuchen mit Apfelmus', 'Sonstiges', true, 'Mehl, Eier, Milch, Apfelmus']
  ];

  const state = {
    dishes: [],
    sides: DEFAULT_SIDES.slice(),
    suggestion: null,      // { ids: [], notes: [], createdAt }
    lastExport: null,
    view: 'plan',
    editingId: null
  };

  /* ---------- Hilfsfunktionen ---------- */

  const $ = (sel) => document.querySelector(sel);

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function byName(a, b) {
    return a.name.localeCompare(b.name, 'de', { sensitivity: 'base' });
  }

  function dishById(id) {
    return state.dishes.find(d => d.id === id);
  }

  const dateFmt = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric' });

  function relDate(date) {
    if (!date) return '';
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(new Date()) - startOf(date)) / 86400000);
    if (days <= 0) return 'heute';
    if (days === 1) return 'gestern';
    if (days < 14) return `vor ${days} Tagen`;
    return 'am ' + dateFmt.format(date);
  }

  function statsText(dish) {
    const s = Planner.stats(dish);
    if (s.count === 0) return 'Noch nie als gekocht markiert';
    return `${s.count}× gekocht · zuletzt ${relDate(s.last)}`;
  }

  function chipsHtml(dish) {
    return `<span class="chip chip-side">🍽️ ${esc(dish.side)}</span>` +
      (dish.vegetarian
        ? '<span class="chip chip-veg">🌱 Vegetarisch</span>'
        : '<span class="chip chip-meat">🍖 Mit Fleisch/Fisch</span>');
  }

  function normalizeSide(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  }

  function makeDish(fields) {
    return {
      id: fields.id || uid(),
      name: String(fields.name || '').trim().slice(0, 80),
      side: normalizeSide(fields.side) || FALLBACK_SIDE,
      vegetarian: !!fields.vegetarian,
      description: String(fields.description || '').trim().slice(0, 1000),
      note: String(fields.note || '').trim().slice(0, 500),
      cookLog: Array.isArray(fields.cookLog) ? fields.cookLog.slice() : [],
      createdAt: fields.createdAt || new Date().toISOString()
    };
  }

  function sampleCollection() {
    return SAMPLE_DISHES.map(([name, side, vegetarian, description]) =>
      makeDish({ name, side, vegetarian, description }));
  }

  /* ---------- Statusmeldungen ---------- */

  let toastTimer = null;
  function toast(message, opts = {}) {
    const el = $('#toast');
    const btn = $('#toastAction');
    $('#toastText').textContent = message;
    el.classList.toggle('toast-error', opts.type === 'error');
    if (opts.actionLabel && opts.onAction) {
      btn.textContent = opts.actionLabel;
      btn.hidden = false;
      btn.onclick = () => { hideToast(); opts.onAction(); };
    } else {
      btn.hidden = true;
      btn.onclick = null;
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, opts.duration || (opts.actionLabel ? 6000 : 3500));
  }
  function hideToast() { $('#toast').hidden = true; }

  function fail(message, err) {
    if (err) console.error(err);
    toast(message, { type: 'error', duration: 6000 });
  }

  function confirmBox(title, text, okLabel = 'OK', danger = false) {
    const dlg = $('#confirmDialog');
    $('#confirmTitle').textContent = title;
    $('#confirmText').textContent = text;
    const ok = $('#confirmOk');
    ok.textContent = okLabel;
    ok.className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary');
    dlg.returnValue = '';
    dlg.showModal();
    return new Promise(resolve => {
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    });
  }

  /* ---------- Speichern ---------- */

  async function saveDish(dish) {
    try {
      await DB.putDish(dish);
      return true;
    } catch (e) {
      fail('Speichern fehlgeschlagen. Bitte versuche es erneut.', e);
      return false;
    }
  }

  async function saveSides() {
    try { await DB.setMeta('sides', state.sides); }
    catch (e) { fail('Die Beilagen konnten nicht gespeichert werden.', e); }
  }

  async function saveSuggestion() {
    try { await DB.setMeta('suggestion', state.suggestion); }
    catch (e) { console.error(e); }
  }

  function ensureSide(name) {
    const side = normalizeSide(name);
    if (!side) return null;
    const existing = state.sides.find(s => s.toLocaleLowerCase('de') === side.toLocaleLowerCase('de'));
    if (existing) return existing;
    // "Sonstiges" bleibt immer am Ende.
    const idx = state.sides.indexOf(FALLBACK_SIDE);
    if (idx === -1) state.sides.push(side); else state.sides.splice(idx, 0, side);
    return side;
  }

  /* ---------- Koch-Historie ---------- */

  async function markCooked(id) {
    const dish = dishById(id);
    if (!dish) return;
    dish.cookLog.push(new Date().toISOString());
    if (!(await saveDish(dish))) { dish.cookLog.pop(); return; }
    renderAll();
    toast(`„${dish.name}“ als gekocht markiert.`, {
      actionLabel: 'Rückgängig',
      onAction: () => undoCooked(id, true)
    });
  }

  async function undoCooked(id, quiet) {
    const dish = dishById(id);
    if (!dish || dish.cookLog.length === 0) return;
    // Jüngsten Eintrag entfernen.
    let latest = 0;
    dish.cookLog.forEach((iso, i) => { if (Date.parse(iso) >= Date.parse(dish.cookLog[latest])) latest = i; });
    const [removed] = dish.cookLog.splice(latest, 1);
    if (!(await saveDish(dish))) { dish.cookLog.splice(latest, 0, removed); return; }
    renderAll();
    if (state.editingId === id) fillHistory(dish);
    toast(quiet ? 'Markierung zurückgenommen.' : `Letzte Markierung für „${dish.name}“ zurückgenommen.`);
  }

  async function resetHistory(id) {
    const dish = dishById(id);
    if (!dish) return;
    const ok = await confirmBox('Historie zurücksetzen?',
      `Alle ${dish.cookLog.length} Koch-Markierungen für „${dish.name}“ werden gelöscht.`, 'Zurücksetzen', true);
    if (!ok) return;
    const before = dish.cookLog;
    dish.cookLog = [];
    if (!(await saveDish(dish))) { dish.cookLog = before; return; }
    renderAll();
    if (state.editingId === id) fillHistory(dish);
    toast('Koch-Historie zurückgesetzt.');
  }

  /* ---------- Auslosen ---------- */

  async function drawNow() {
    const previousIds = state.suggestion ? state.suggestion.ids : [];
    let result;
    try {
      result = Planner.draw(state.dishes, { previousIds, allSides: state.sides });
    } catch (e) {
      fail('Beim Auslosen ist ein Fehler aufgetreten.', e);
      return;
    }
    state.suggestion = { ids: result.ids, notes: result.notes, createdAt: new Date().toISOString() };
    await saveSuggestion();
    renderPlan();
    renderCooked();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const cards = document.querySelectorAll('#planCards .card');
    cards.forEach((c, i) => c.animate(
      [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: 250, delay: i * 60, fill: 'backwards', easing: 'ease-out' }
    ));
  }

  /* ---------- Rendern ---------- */

  function renderAll() {
    renderPlan();
    renderDishes();
    renderSides();
    renderCooked();
    renderBackup();
  }

  const NOTE_ICONS = { count: '🔢', veg: '🌱', side: '🍽️' };

  function renderPlan() {
    const s = state.suggestion;
    const dishes = s ? s.ids.map(dishById).filter(Boolean) : [];
    const removed = s ? s.ids.length - dishes.length : 0;

    const notes = s ? s.notes.slice() : [];
    if (removed > 0) {
      notes.push({ type: 'count', text: 'Ein Gericht aus diesem Vorschlag wurde inzwischen gelöscht. Lose neu aus, um den Vorschlag zu aktualisieren.' });
    }
    $('#planNotes').innerHTML = notes.map(n =>
      `<div class="note"><span class="note-icon" aria-hidden="true">${NOTE_ICONS[n.type] || 'ℹ️'}</span><span>${esc(n.text)}</span></div>`
    ).join('');

    $('#planEmpty').hidden = !!(s && (dishes.length || notes.length));
    $('#planCards').innerHTML = dishes.map((d, i) => `
      <article class="card">
        <div class="card-head"><span class="card-num">${i + 1}</span><h2>${esc(d.name)}</h2></div>
        <div class="chips">${chipsHtml(d)}</div>
        ${d.description ? `<p class="card-desc">${esc(d.description)}</p>` : ''}
        ${d.note ? `<p class="card-note">📝 ${esc(d.note)}</p>` : ''}
        <div class="card-foot">
          <span class="card-stats">${esc(statsText(d))}</span>
          <button class="btn btn-small" data-action="cook" data-id="${esc(d.id)}">✅ Gekocht</button>
        </div>
      </article>`).join('');
  }

  function renderDishes() {
    const q = $('#dishSearch').value.trim().toLocaleLowerCase('de');
    const f = $('#dishFilter').value;
    const all = state.dishes.slice().sort(byName);
    const list = all.filter(d =>
      (f === 'all' || (f === 'veg' ? d.vegetarian : !d.vegetarian)) &&
      (!q || (d.name + ' ' + d.side + ' ' + d.description + ' ' + d.note).toLocaleLowerCase('de').includes(q)));

    const vegN = state.dishes.filter(d => d.vegetarian).length;
    $('#dishCount').textContent = `${state.dishes.length} Gerichte, davon ${vegN} vegetarisch` +
      (list.length !== all.length ? ` · ${list.length} angezeigt` : '');

    $('#dishList').innerHTML = list.length ? list.map(d => `
      <li class="item">
        <button class="item-tap" data-action="edit" data-id="${esc(d.id)}" aria-label="${esc(d.name)} bearbeiten">
          <div class="item-name">${esc(d.name)}</div>
          <div class="chips">${chipsHtml(d)}</div>
          <div class="item-stats">${esc(statsText(d))}</div>
        </button>
        <span class="chevron" aria-hidden="true">›</span>
      </li>`).join('')
      : `<li class="empty">${state.dishes.length ? 'Keine passenden Gerichte gefunden.' : 'Noch keine Gerichte. Lege oben dein erstes Gericht an.'}</li>`;
  }

  function renderSides() {
    const usage = new Map();
    state.dishes.forEach(d => usage.set(d.side, (usage.get(d.side) || 0) + 1));
    $('#sideList').innerHTML = state.sides.map(s => {
      const n = usage.get(s) || 0;
      const fixed = s === FALLBACK_SIDE;
      return `<li class="${fixed ? 'fixed' : ''}">${esc(s)} <span class="count">(${n})</span>${fixed ? '' :
        `<button class="side-del" data-action="delete-side" data-side="${esc(s)}" aria-label="Beilage ${esc(s)} löschen">×</button>`}</li>`;
    }).join('');
  }

  function cookedItem(d) {
    const count = d.cookLog.length;
    return `
      <li class="item">
        <div class="item-main">
          <div class="item-name">${esc(d.name)}</div>
          <div class="item-stats">${esc(statsText(d))}</div>
        </div>
        <div class="item-actions">
          <button class="btn btn-icon" data-action="undo" data-id="${esc(d.id)}" ${count ? '' : 'disabled'}
            aria-label="Letzte Markierung für ${esc(d.name)} zurücknehmen" title="Letzte Markierung zurücknehmen">↶</button>
          <button class="btn btn-primary btn-small" data-action="cook" data-id="${esc(d.id)}">✅ Gekocht</button>
        </div>
      </li>`;
  }

  function renderCooked() {
    const current = state.suggestion ? state.suggestion.ids.map(dishById).filter(Boolean) : [];
    $('#cookedCurrent').innerHTML = current.length
      ? `<h3 class="subhead">Aus dem aktuellen Vorschlag</h3><ul class="list">${current.map(cookedItem).join('')}</ul>
         <h3 class="subhead">Alle Gerichte</h3>`
      : '';
    const q = $('#cookedSearch').value.trim().toLocaleLowerCase('de');
    const list = state.dishes.slice().sort(byName).filter(d => !q || d.name.toLocaleLowerCase('de').includes(q));
    $('#cookedList').innerHTML = list.length ? list.map(cookedItem).join('')
      : `<li class="empty">${state.dishes.length ? 'Keine passenden Gerichte gefunden.' : 'Noch keine Gerichte vorhanden.'}</li>`;
  }

  function renderBackup() {
    const cooked = state.dishes.reduce((n, d) => n + d.cookLog.length, 0);
    $('#backupSummary').textContent =
      `Auf diesem Gerät gespeichert: ${state.dishes.length} Gerichte, ${state.sides.length} Beilagen-Kategorien, ${cooked} Koch-Markierungen.`;
    $('#lastExport').textContent = state.lastExport
      ? `Letzte Sicherung: ${relDate(new Date(state.lastExport))}.`
      : 'Du hast noch keine Sicherung exportiert.';
  }

  /* ---------- Ansichten ---------- */

  function showView(view) {
    state.view = view;
    document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== 'view-' + view; });
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('is-active', t.dataset.goto === view));
    const section = $('#view-' + view);
    $('#viewTitle').textContent = section.dataset.title;
    $('#drawBar').hidden = view !== 'plan';
    document.body.classList.toggle('no-drawbar', view !== 'plan');
    window.scrollTo(0, 0);
  }

  /* ---------- Gericht-Dialog ---------- */

  function fillSideSelect(selected) {
    $('#fSide').innerHTML = state.sides.map(s =>
      `<option value="${esc(s)}" ${s === selected ? 'selected' : ''}>${esc(s)}</option>`).join('');
  }

  function fillHistory(dish) {
    const s = Planner.stats(dish);
    $('#historyText').textContent = s.count === 0
      ? 'Noch nie als gekocht markiert.'
      : `${s.count}× als gekocht markiert, zuletzt am ${dateFmt.format(s.last)}.`;
    const box = $('#historyBox');
    box.querySelector('[data-action="dialog-undo"]').disabled = s.count === 0;
    box.querySelector('[data-action="dialog-reset-history"]').disabled = s.count === 0;
  }

  function openDishDialog(id) {
    const dish = id ? dishById(id) : null;
    state.editingId = dish ? dish.id : null;
    $('#dishDialogTitle').textContent = dish ? 'Gericht bearbeiten' : 'Neues Gericht';
    $('#fName').value = dish ? dish.name : '';
    $('#fNameError').hidden = true;
    fillSideSelect(dish ? dish.side : state.sides[0]);
    $('#newSideRow').hidden = true;
    $('#fNewSide').value = '';
    const veg = dish ? dish.vegetarian : false;
    document.querySelectorAll('#dishForm input[name="veg"]').forEach(r => { r.checked = (r.value === 'yes') === veg; });
    $('#fDesc').value = dish ? dish.description : '';
    $('#fNote').value = dish ? dish.note : '';
    $('#historyBox').hidden = !dish;
    $('#deleteDishBtn').hidden = !dish;
    if (dish) fillHistory(dish);
    $('#dishDialog').showModal();
    if (!dish) setTimeout(() => $('#fName').focus(), 50);
  }

  function closeDishDialog() {
    $('#dishDialog').close();
    state.editingId = null;
  }

  async function submitDish() {
    const name = $('#fName').value.trim();
    if (!name) {
      $('#fNameError').hidden = false;
      $('#fName').focus();
      return;
    }
    // Eine angefangene, noch nicht übernommene neue Beilage mitnehmen.
    let side = $('#fSide').value;
    if (!$('#newSideRow').hidden && normalizeSide($('#fNewSide').value)) {
      side = ensureSide($('#fNewSide').value);
      await saveSides();
    }
    const existing = state.editingId ? dishById(state.editingId) : null;
    const dish = makeDish({
      ...(existing || {}),
      name,
      side,
      vegetarian: document.querySelector('#dishForm input[name="veg"]:checked').value === 'yes',
      description: $('#fDesc').value,
      note: $('#fNote').value
    });
    const dupe = state.dishes.find(d => d.id !== dish.id && d.name.toLocaleLowerCase('de') === dish.name.toLocaleLowerCase('de'));
    if (!(await saveDish(dish))) return;
    if (existing) Object.assign(existing, dish); else state.dishes.push(dish);
    closeDishDialog();
    renderAll();
    toast(existing ? 'Änderungen gespeichert.' : `„${dish.name}“ hinzugefügt.` +
      (dupe ? ' Hinweis: Ein Gericht mit gleichem Namen gibt es bereits.' : ''));
  }

  async function deleteDish(id) {
    const dish = dishById(id);
    if (!dish) return;
    const ok = await confirmBox('Gericht löschen?', `„${dish.name}“ und seine Koch-Historie werden gelöscht.`, 'Löschen', true);
    if (!ok) return;
    try {
      await DB.deleteDish(id);
    } catch (e) {
      fail('Löschen fehlgeschlagen.', e);
      return;
    }
    state.dishes = state.dishes.filter(d => d.id !== id);
    closeDishDialog();
    renderAll();
    toast(`„${dish.name}“ gelöscht.`, {
      actionLabel: 'Rückgängig',
      onAction: async () => {
        if (await saveDish(dish)) { state.dishes.push(dish); renderAll(); toast('Gericht wiederhergestellt.'); }
      }
    });
  }

  /* ---------- Beilagen ---------- */

  async function addSide(name) {
    const clean = normalizeSide(name);
    if (!clean) { toast('Bitte gib einen Namen für die Beilage ein.', { type: 'error' }); return null; }
    const before = state.sides.length;
    const side = ensureSide(clean);
    if (state.sides.length === before) { toast(`„${side}“ gibt es bereits.`); return side; }
    await saveSides();
    renderSides();
    toast(`Beilage „${side}“ hinzugefügt.`);
    return side;
  }

  async function deleteSide(side) {
    if (side === FALLBACK_SIDE) return;
    const affected = state.dishes.filter(d => d.side === side);
    const ok = await confirmBox('Beilage löschen?',
      affected.length
        ? `${affected.length} ${affected.length === 1 ? 'Gericht nutzt' : 'Gerichte nutzen'} „${side}“. Sie werden auf „${FALLBACK_SIDE}“ umgestellt.`
        : `„${side}“ wird aus der Auswahl entfernt.`,
      'Löschen', true);
    if (!ok) return;
    try {
      affected.forEach(d => { d.side = FALLBACK_SIDE; });
      if (affected.length) await DB.putDishes(affected);
      state.sides = state.sides.filter(s => s !== side);
      if (!state.sides.includes(FALLBACK_SIDE)) state.sides.push(FALLBACK_SIDE);
      await saveSides();
    } catch (e) {
      fail('Die Beilage konnte nicht gelöscht werden.', e);
    }
    renderAll();
    toast(`Beilage „${side}“ gelöscht.`);
  }

  /* ---------- Export / Import ---------- */

  function buildExport() {
    return {
      format: EXPORT_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      sides: state.sides,
      dishes: state.dishes.map(d => {
        const s = Planner.stats(d);
        return {
          id: d.id, name: d.name, side: d.side, vegetarian: d.vegetarian,
          description: d.description, note: d.note,
          cookCount: s.count, lastCooked: s.last ? s.last.toISOString() : null,
          cookLog: d.cookLog, createdAt: d.createdAt
        };
      })
    };
  }

  async function exportData() {
    const json = JSON.stringify(buildExport(), null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `kochkarussell-sicherung-${stamp}.json`;
    toast('Sicherung wird erstellt …');
    try {
      const file = new File([json], filename, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        // iPhone: Teilen-Menü → "In Dateien sichern", AirDrop, Mail …
        await navigator.share({ files: [file], title: 'Kochkarussell-Sicherung' });
      } else {
        const url = URL.createObjectURL(file);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
      state.lastExport = new Date().toISOString();
      await DB.setMeta('lastExport', state.lastExport).catch(() => {});
      renderBackup();
      toast(`Sicherung „${filename}“ erstellt (${state.dishes.length} Gerichte).`);
    } catch (e) {
      if (e && e.name === 'AbortError') { toast('Export abgebrochen.'); return; }
      fail('Die Sicherung konnte nicht erstellt werden.', e);
    }
  }

  /** Prüft und bereinigt eine importierte Datei. Wirft einen Fehler mit deutscher Meldung. */
  function parseImport(text) {
    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error('Die Datei ist keine gültige Sicherung (kein lesbares JSON).'); }
    if (!data || typeof data !== 'object' || !Array.isArray(data.dishes)) {
      throw new Error('Die Datei enthält keine Gerichte-Liste. Bitte wähle eine Sicherung aus dem Kochkarussell.');
    }
    if (data.format && data.format !== EXPORT_FORMAT) {
      throw new Error('Die Datei stammt nicht aus dem Kochkarussell.');
    }
    const seen = new Set();
    const dishes = [];
    let skipped = 0;
    for (const raw of data.dishes) {
      if (!raw || typeof raw !== 'object' || !String(raw.name || '').trim()) { skipped++; continue; }
      let log = Array.isArray(raw.cookLog)
        ? raw.cookLog.filter(x => typeof x === 'string' && !Number.isNaN(Date.parse(x)))
        : [];
      // Ältere/handgeschriebene Dateien: nur Anzahl + letztes Datum vorhanden.
      const count = Number.isFinite(raw.cookCount) ? Math.max(0, Math.min(1000, Math.floor(raw.cookCount))) : 0;
      if (log.length === 0 && count > 0) {
        const last = raw.lastCooked && !Number.isNaN(Date.parse(raw.lastCooked)) ? raw.lastCooked : new Date().toISOString();
        log = Array(count).fill(last);
      }
      let id = typeof raw.id === 'string' && raw.id ? raw.id : uid();
      if (seen.has(id)) id = uid();
      seen.add(id);
      dishes.push(makeDish({
        id, name: raw.name, side: raw.side, vegetarian: raw.vegetarian === true,
        description: raw.description, note: raw.note, cookLog: log,
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined
      }));
    }
    const sides = [];
    const addUnique = (s) => {
      const c = normalizeSide(s);
      if (c && !sides.some(x => x.toLocaleLowerCase('de') === c.toLocaleLowerCase('de'))) sides.push(c);
    };
    (Array.isArray(data.sides) ? data.sides : []).forEach(addUnique);
    dishes.forEach(d => addUnique(d.side));
    if (!sides.includes(FALLBACK_SIDE)) sides.push(FALLBACK_SIDE);
    // Gerichte auf die exakte Schreibweise der Kategorie abbilden.
    dishes.forEach(d => { d.side = sides.find(s => s.toLocaleLowerCase('de') === d.side.toLocaleLowerCase('de')) || FALLBACK_SIDE; });
    return { dishes, sides, skipped };
  }

  async function importFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { fail('Die Datei ist zu groß für eine Kochkarussell-Sicherung.'); return; }
    toast('Sicherung wird gelesen …');
    let parsed;
    try {
      parsed = parseImport(await file.text());
    } catch (e) {
      fail('Import fehlgeschlagen: ' + e.message);
      return;
    }
    const ok = await confirmBox('Sicherung importieren?',
      `Die Datei enthält ${parsed.dishes.length} Gerichte. Deine aktuelle Sammlung (${state.dishes.length} Gerichte) wird dadurch ersetzt.`,
      'Importieren', true);
    if (!ok) { toast('Import abgebrochen. Es wurde nichts geändert.'); return; }
    try {
      await DB.replaceAll(parsed.dishes, { initialized: true, sides: parsed.sides, suggestion: null, lastExport: state.lastExport });
    } catch (e) {
      fail('Import fehlgeschlagen: Die Daten konnten nicht gespeichert werden. Deine bisherige Sammlung ist unverändert.', e);
      return;
    }
    state.dishes = parsed.dishes;
    state.sides = parsed.sides;
    state.suggestion = null;
    renderAll();
    toast(`Import erfolgreich: ${parsed.dishes.length} Gerichte übernommen.` +
      (parsed.skipped ? ` ${parsed.skipped} ungültige Einträge wurden übersprungen.` : ''), { duration: 5000 });
  }

  async function resetAll() {
    const ok = await confirmBox('Alles zurücksetzen?',
      'Alle Gerichte, Beilagen und die gesamte Koch-Historie auf diesem Gerät werden gelöscht und durch die Beispiel-Sammlung ersetzt. Exportiere vorher eine Sicherung, wenn du deine Daten behalten möchtest.',
      'Alles löschen', true);
    if (!ok) return;
    const dishes = sampleCollection();
    try {
      await DB.replaceAll(dishes, { initialized: true, sides: DEFAULT_SIDES, suggestion: null, lastExport: state.lastExport });
    } catch (e) {
      fail('Zurücksetzen fehlgeschlagen.', e);
      return;
    }
    state.dishes = dishes;
    state.sides = DEFAULT_SIDES.slice();
    state.suggestion = null;
    renderAll();
    showView('plan');
    toast('Beispiel-Sammlung wurde geladen.');
  }

  /* ---------- Offline / Service Worker ---------- */

  function updateOnline() {
    const offline = !navigator.onLine;
    $('#offlineBanner').hidden = !offline;
    $('#netPill').hidden = !offline;
  }

  async function updateOfflineInfo() {
    const parts = [];
    if (!('serviceWorker' in navigator)) {
      parts.push('⚠️ Dieser Browser unterstützt keinen Offline-Modus.');
    } else if (!window.isSecureContext) {
      parts.push('⚠️ Offline-Modus nicht aktiv: Die App muss über https:// geöffnet werden.');
    } else if (navigator.serviceWorker.controller) {
      parts.push('✅ Die App ist offline verfügbar.');
    } else {
      parts.push('⏳ Offline-Modus wird eingerichtet … Öffne die App einmal neu, solange du online bist.');
    }
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    parts.push(standalone
      ? '📱 Läuft als App vom Home-Bildschirm.'
      : '🌐 Läuft im Browser. Tipp: Füge die App zum Home-Bildschirm hinzu (Teilen → „Zum Home-Bildschirm“). Achtung: Browser und Home-Bildschirm-App haben getrennte Daten.');
    if (navigator.storage && navigator.storage.persisted) {
      try {
        const persisted = await navigator.storage.persisted();
        parts.push(persisted ? '🔒 Daten sind als dauerhaft markiert.' : 'ℹ️ Daten liegen lokal; exportiere gelegentlich eine Sicherung.');
      } catch { /* ignorieren */ }
    }
    $('#offlineInfo').innerHTML = parts.map(esc).join('<br>');
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) { updateOfflineInfo(); return; }
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        if (!sw) return;
        sw.addEventListener('statechange', () => {
          if (sw.state === 'activated' && !hadController) {
            toast('Die App ist jetzt offline verfügbar.');
            updateOfflineInfo();
          }
        });
      });
    }).catch(e => {
      console.error(e);
      $('#offlineInfo').textContent = '⚠️ Offline-Modus konnte nicht eingerichtet werden.';
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      updateOfflineInfo();
      if (hadController) {
        toast('Eine neue Version der App ist bereit.', { actionLabel: 'Neu laden', onAction: () => location.reload(), duration: 10000 });
      }
    });
    updateOfflineInfo();
  }

  /* ---------- Ereignisse ---------- */

  function bindEvents() {
    document.addEventListener('click', (ev) => {
      const goto = ev.target.closest('[data-goto]');
      if (goto) { showView(goto.dataset.goto); return; }
      const el = ev.target.closest('[data-action]');
      if (!el) return;
      const id = el.dataset.id;
      switch (el.dataset.action) {
        case 'draw': drawNow(); break;
        case 'cook': markCooked(id); break;
        case 'undo': undoCooked(id); break;
        case 'new-dish': openDishDialog(null); break;
        case 'edit': openDishDialog(id); break;
        case 'close-dialog': closeDishDialog(); break;
        case 'delete-dish': deleteDish(state.editingId); break;
        case 'dialog-cook': markCooked(state.editingId).then(() => {
          const d = dishById(state.editingId); if (d) fillHistory(d);
        }); break;
        case 'dialog-undo': undoCooked(state.editingId); break;
        case 'dialog-reset-history': resetHistory(state.editingId); break;
        case 'toggle-new-side': {
          const row = $('#newSideRow');
          row.hidden = !row.hidden;
          if (!row.hidden) $('#fNewSide').focus();
          break;
        }
        case 'add-side-inline':
          addSide($('#fNewSide').value).then(side => {
            if (!side) return;
            fillSideSelect(side);
            $('#fNewSide').value = '';
            $('#newSideRow').hidden = true;
          });
          break;
        case 'delete-side': deleteSide(el.dataset.side); break;
        case 'export': exportData(); break;
        case 'reset-all': resetAll(); break;
      }
    });

    $('#dishForm').addEventListener('submit', (ev) => { ev.preventDefault(); submitDish(); });
    $('#dishDialog').addEventListener('close', () => { state.editingId = null; });
    $('#fName').addEventListener('input', () => { $('#fNameError').hidden = true; });
    $('#fNewSide').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); document.querySelector('[data-action="add-side-inline"]').click(); }
    });

    $('#sideForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (await addSide($('#sideInput').value)) $('#sideInput').value = '';
    });

    $('#dishSearch').addEventListener('input', renderDishes);
    $('#dishFilter').addEventListener('change', renderDishes);
    $('#cookedSearch').addEventListener('input', renderCooked);

    $('#importInput').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      await importFile(file);
    });

    window.addEventListener('online', () => { updateOnline(); toast('Du bist wieder online.'); });
    window.addEventListener('offline', () => { updateOnline(); toast('Du bist offline – die App funktioniert weiter.'); });
  }

  /* ---------- Start ---------- */

  async function init() {
    bindEvents();
    updateOnline();
    showView('plan');
    try {
      const initialized = await DB.getMeta('initialized');
      if (!initialized) {
        await DB.replaceAll(sampleCollection(), { initialized: true, sides: DEFAULT_SIDES });
      }
      const [dishes, sides, suggestion, lastExport] = await Promise.all([
        DB.getAllDishes(), DB.getMeta('sides'), DB.getMeta('suggestion'), DB.getMeta('lastExport')
      ]);
      state.dishes = dishes.map(d => makeDish(d));
      state.sides = Array.isArray(sides) && sides.length ? sides : DEFAULT_SIDES.slice();
      // Beilagen, die nur an Gerichten hängen, in die Liste aufnehmen.
      state.dishes.forEach(d => ensureSide(d.side));
      if (!state.sides.includes(FALLBACK_SIDE)) state.sides.push(FALLBACK_SIDE);
      state.suggestion = suggestion && Array.isArray(suggestion.ids) ? suggestion : null;
      state.lastExport = lastExport || null;
    } catch (e) {
      fail('Die lokalen Daten konnten nicht geladen werden. ' + (e && e.message ? e.message : ''), e);
    }
    renderAll();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {}).finally(updateOfflineInfo);
    }
    registerServiceWorker();
  }

  // Für Tests in der Browser-Konsole.
  window.__essensplaner = { state, parseImport, buildExport };

  init();
})();
