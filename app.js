/*
 * Kochkarussell – Oberfläche und Datenhaltung.
 * Abhängigkeiten: db.js (window.DB), planner.js (window.Planner)
 */
(function () {
  'use strict';

  const DEFAULT_SIDES = ['Kartoffeln', 'Nudeln', 'Reis', 'Brot', 'Sonstiges'];
  const DEFAULT_MEATS = ['Hackfleisch', 'Hähnchen', 'Fisch', 'Sonstiges'];
  const FALLBACK = 'Sonstiges';            // feste, nicht löschbare Kategorie
  const EXPORT_FORMAT = 'essensplaner-sicherung'; // interne Kennung – nicht ändern (alte Sicherungen)
  const EXPORT_VERSION = 2;
  const MAX_TEXT = 10000;                  // Zeichen für Beschreibung und Notiz

  // Kategorien (Beilage, Fleischart) – gleich aufgebaut, beide erweiterbar.
  const CATS = {
    side: { stateKey: 'sides', field: 'side', defaults: DEFAULT_SIDES, label: 'Beilage',
      list: '#sideList', select: '#fSide', newRow: '#newSideRow', newInput: '#fNewSide' },
    meat: { stateKey: 'meats', field: 'meat', defaults: DEFAULT_MEATS, label: 'Fleischart',
      list: '#meatList', select: '#fMeat', newRow: '#newMeatRow', newInput: '#fNewMeat' }
  };

  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  const SAMPLE_DISHES = [
    ['Spaghetti Bolognese', 'Nudeln', 'Hackfleisch', 'Hackfleisch, Tomaten, Zwiebeln, Karotte, Parmesan'],
    ['Käsespätzle', 'Nudeln', null, 'Spätzle, Bergkäse, Röstzwiebeln'],
    ['Gemüse-Lasagne', 'Nudeln', null, 'Zucchini, Paprika, Tomatensoße, Béchamel'],
    ['Gemüse-Curry mit Kichererbsen', 'Reis', null, 'Kichererbsen, Kokosmilch, Spinat, Currypaste'],
    ['Hähnchen-Geschnetzeltes', 'Reis', 'Hähnchen', 'Hähnchenbrust, Champignons, Sahnesoße'],
    ['Chili con Carne', 'Reis', 'Hackfleisch', 'Hackfleisch, Kidneybohnen, Mais, Paprika'],
    ['Linsen-Dal', 'Reis', null, 'Rote Linsen, Tomaten, Ingwer, Kreuzkümmel'],
    ['Ofenkartoffeln mit Kräuterquark', 'Kartoffeln', null, 'Kartoffeln, Quark, Schnittlauch, Petersilie'],
    ['Frikadellen mit Kartoffelpüree', 'Kartoffeln', 'Hackfleisch', 'Hackfleisch, Kartoffeln, Milch, Butter'],
    ['Lachs mit Dillkartoffeln', 'Kartoffeln', 'Fisch', 'Lachsfilet, Kartoffeln, Dill, Zitrone'],
    ['Tomatensuppe mit Brot', 'Brot', null, 'Tomaten, Zwiebeln, Basilikum, Baguette'],
    ['Shakshuka', 'Brot', null, 'Eier, Tomaten, Paprika, Fladenbrot'],
    ['Flammkuchen', 'Brot', 'Sonstiges', 'Schmand, Speck, Zwiebeln'],
    ['Pfannkuchen mit Apfelmus', 'Sonstiges', null, 'Mehl, Eier, Milch, Apfelmus']
  ];

  const state = {
    dishes: [],
    sides: DEFAULT_SIDES.slice(),
    meats: DEFAULT_MEATS.slice(),
    suggestion: null,      // { ids: [], notes: [], createdAt }
    lastExport: null,
    drawCount: Planner.TARGET, // Anzahl Gerichte pro Auslosung, gilt nur auf diesem Gerät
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
    if (s.count === 0) return 'Noch nie gekocht';
    return `${s.count}× gekocht, zuletzt ${relDate(s.last)}`;
  }

  function meatLabel(meat) {
    return meat === FALLBACK ? 'Sonstiges Fleisch' : meat;
  }

  function chipsHtml(dish) {
    return (dish.vegetarian
      ? `<span class="chip">${icon('leaf')}Vegetarisch</span>`
      : `<span class="chip">${icon(dish.meat === 'Fisch' ? 'fish' : 'meat')}${esc(meatLabel(dish.meat))}</span>`) +
      `<span class="chip">Beilage: ${esc(dish.side)}</span>`;
  }

  /** Text mit anklickbaren Links (http/https und www.) als sicheres HTML. */
  function linkify(text) {
    const re = /\b(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+)/gi;
    let html = '';
    let last = 0;
    String(text).replace(re, (match, _u, offset) => {
      // Satzzeichen am Ende gehören meist nicht zum Link.
      const trimmed = match.replace(/[.,;:!?)\]]+$/, '');
      html += esc(text.slice(last, offset));
      const href = /^https?:/i.test(trimmed) ? trimmed : 'https://' + trimmed;
      html += `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(trimmed)}</a>`;
      last = offset + trimmed.length;
      return match;
    });
    return html + esc(String(text).slice(last));
  }

  function normalizeCat(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  }

  /** Errät die Fleischart aus Name/Beschreibung – nur für ältere Daten ohne Fleischart. */
  function guessMeat(fields) {
    const t = (String(fields.name || '') + ' ' + String(fields.description || '')).toLocaleLowerCase('de');
    if (/hack|bolognese|frikadell|bulette|fleischpflanzerl|köttbullar|chili con carne/.test(t)) return 'Hackfleisch';
    if (/hähnchen|haehnchen|huhn|hühn|chicken|pute|geflügel/.test(t)) return 'Hähnchen';
    if (/fisch|lachs|forelle|kabeljau|dorsch|hering|makrele|garnele|shrimp|scampi|thunfisch/.test(t)) return 'Fisch';
    return FALLBACK;
  }

  /**
   * Baut ein vollständiges Gericht. Unbekannte Zusatzfelder bleiben erhalten,
   * damit beim Export/Import nichts verloren geht.
   */
  function makeDish(fields) {
    // cookCount/lastCooked werden aus cookLog berechnet und nicht gespeichert.
    const { cookCount, lastCooked, ...rest } = fields; // eslint-disable-line no-unused-vars
    const vegetarian = !!fields.vegetarian;
    let meat = '';
    if (!vegetarian) {
      meat = fields.meat === undefined ? guessMeat(fields) : (normalizeCat(fields.meat) || FALLBACK);
    }
    return {
      ...rest,
      id: fields.id || uid(),
      name: String(fields.name || '').trim().slice(0, 120),
      side: normalizeCat(fields.side) || FALLBACK,
      vegetarian,
      meat,
      description: String(fields.description || '').trim().slice(0, MAX_TEXT),
      note: String(fields.note || '').trim().slice(0, MAX_TEXT),
      cookLog: Array.isArray(fields.cookLog) ? fields.cookLog.slice() : [],
      createdAt: fields.createdAt || new Date().toISOString()
    };
  }

  function sampleCollection() {
    return SAMPLE_DISHES.map(([name, side, meat, description]) =>
      makeDish({ name, side, vegetarian: !meat, meat: meat || '', description }));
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

  const snapshot = (d) => (d ? JSON.parse(JSON.stringify(d)) : null);

  /**
   * Speichert ein Gericht lokal. prev = Stand vor der Änderung (null bei neuen Gerichten);
   * daraus ermittelt die Synchronisierung, was sich geändert hat.
   */
  async function saveDish(dish, prev) {
    try {
      await DB.putDish(dish);
    } catch (e) {
      fail('Speichern fehlgeschlagen. Bitte versuche es erneut.', e);
      return false;
    }
    try {
      await sync.recordDish(prev, dish);
    } catch (e) {
      fail('Die Änderung ist gespeichert, konnte aber nicht für die Synchronisierung vorgemerkt werden.', e);
    }
    return true;
  }

  /** Kategorie-Änderung für die Synchronisierung vormerken. */
  function recordCat(type, action, value) {
    sync.recordCat(type, action, value).catch(e => console.error(e));
  }

  async function saveCats(type) {
    const c = CATS[type];
    try { await DB.setMeta(c.stateKey, state[c.stateKey]); }
    catch (e) { fail(`Die Liste „${c.label}“ konnte nicht gespeichert werden.`, e); }
  }

  async function saveSuggestion() {
    try { await DB.setMeta('suggestion', state.suggestion); }
    catch (e) { console.error(e); }
  }

  /** Nimmt eine Kategorie in die Liste auf (falls neu) und liefert die gültige Schreibweise. */
  function ensureCat(type, name) {
    const list = state[CATS[type].stateKey];
    const value = normalizeCat(name);
    if (!value) return null;
    const existing = list.find(s => s.toLocaleLowerCase('de') === value.toLocaleLowerCase('de'));
    if (existing) return existing;
    // "Sonstiges" bleibt immer am Ende.
    const idx = list.indexOf(FALLBACK);
    if (idx === -1) list.push(value); else list.splice(idx, 0, value);
    return value;
  }

  /* ---------- Koch-Historie ---------- */

  async function markCooked(id) {
    const dish = dishById(id);
    if (!dish) return;
    const prev = snapshot(dish);
    dish.cookLog.push(new Date().toISOString());
    if (!(await saveDish(dish, prev))) { dish.cookLog.pop(); return; }
    glidePlanCards(renderAll);
    toast(`„${dish.name}“ als gekocht markiert.`, {
      actionLabel: 'Rückgängig',
      onAction: () => undoCooked(id, true)
    });
  }

  async function undoCooked(id, quiet) {
    const dish = dishById(id);
    if (!dish || dish.cookLog.length === 0) return;
    // Jüngsten Eintrag entfernen.
    const prev = snapshot(dish);
    let latest = 0;
    dish.cookLog.forEach((iso, i) => { if (Date.parse(iso) >= Date.parse(dish.cookLog[latest])) latest = i; });
    const [removed] = dish.cookLog.splice(latest, 1);
    if (!(await saveDish(dish, prev))) { dish.cookLog.splice(latest, 0, removed); return; }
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
    const prev = snapshot(dish);
    const before = dish.cookLog;
    dish.cookLog = [];
    if (!(await saveDish(dish, prev))) { dish.cookLog = before; return; }
    renderAll();
    if (state.editingId === id) fillHistory(dish);
    toast('Koch-Historie zurückgesetzt.');
  }

  /* ---------- Auslosen ---------- */

  /*
   * Karussellfahrt beim Auslosen: Dach und Gondeln fahren gemeinsam nach links, die alten Gerichte
   * hinaus, die neuen herein. Beim Anfahren bleiben die Gondeln etwas zurück, nach dem Halt pendeln
   * sie langsam aus. Alle nutzen dieselbe Schwingung, deshalb ist der Ausschlag bei jeder
   * Auslosung gleich, egal wie hoch die Karten sind.
   */
  const RIDE = { travel: 1.5, settle: 3, fps: 60, period: 1.7, damping: 0.13, maxAngle: 2.4, lag: 3 };
  let ride = null; // laufende Fahrt: { hang, end }
  const canRide = () => !matchMedia('(prefers-reduced-motion: reduce)').matches && CSS.supports('overflow', 'clip');

  const RIDE_FRAMES = Math.round((RIDE.travel + RIDE.settle) * RIDE.fps) + 1;
  // Zurückgelegter Anteil der Strecke je Bild, ruckfrei angefahren und gebremst
  const ridePath = Array.from({ length: RIDE_FRAMES }, (_, k) => {
    const u = Math.min(1, k / RIDE.fps / RIDE.travel);
    return u * u * u * (10 - 15 * u + 6 * u * u);
  });
  // Pendelwinkel je Bild (Bogenmaß): gedämpftes Pendel, angestoßen durch die Beschleunigung der Fahrt
  const rideSwing = (() => {
    const dt = 1 / RIDE.fps, omega = 2 * Math.PI / RIDE.period;
    let a = 0, v = 0;
    const raw = ridePath.map((s, k) => {
      const push = k && k < RIDE_FRAMES - 1 ? -(ridePath[k + 1] - 2 * s + ridePath[k - 1]) / (dt * dt) : 0;
      v += (push - omega * omega * a - 2 * RIDE.damping * omega * v) * dt;
      a += v * dt;
      return a;
    });
    const scale = RIDE.maxAngle * Math.PI / 180 / Math.max(...raw.map(Math.abs));
    return raw.map((w, k) => {
      const rest = Math.min(1, (RIDE_FRAMES - 1 - RIDE.lag * 6 - k) * dt); // am Ende sanft auf null
      return rest > 0 ? w * scale * rest * rest * (3 - 2 * rest) : 0;
    });
  })();

  // Vor dem Neuzeichnen aufrufen: behält die alten Gondeln als Kopie, damit sie hinausfahren können.
  function keepOldGondolas() {
    if (ride) ride.end();
    const cards = $('#planCards');
    if (!cards.children.length || !canRide()) return null;
    const ghost = cards.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.classList.add('cards-leaving');
    ghost.classList.toggle('at-roof', !$('#planNotes').children.length);
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.top = cards.offsetTop + 'px';
    return ghost;
  }

  // Jede Gondel hängt an der darüber: Sie wandert mit deren Unterkante mit und folgt einen Hauch später.
  function swingFrames(container) {
    const cord = 18;
    let shift = ridePath.map(() => 0);
    return [...container.children].map((el, row) => {
      const angle = rideSwing.map((_, k) => rideSwing[Math.max(0, k - row * RIDE.lag)]);
      const frames = angle.map((w, k) => ({ transform: `translateX(${shift[k].toFixed(2)}px) rotate(${w.toFixed(5)}rad)` }));
      const arm = el.offsetHeight + cord;
      shift = shift.map((x, k) => x - arm * Math.sin(angle[k]));
      el.style.transformOrigin = `50% ${-cord}px`;
      return { el, frames };
    });
  }

  function rideCarousel(ghost) {
    if (ride) ride.end();
    if (!canRide()) return;
    const cards = $('#planCards');
    if (ghost) cards.after(ghost);
    // Die Bogenkante wiederholt sich alle 40 px, deshalb endet die Fahrt auf einem Vielfachen davon.
    const distance = Math.ceil(($('#view-plan').offsetWidth + 40) / 40) * 40;
    const timing = { duration: (RIDE_FRAMES - 1) / RIDE.fps * 1000, easing: 'linear' };
    const slide = (el, frame, opts) => el.animate(ridePath.map(frame), { ...timing, ...opts });

    const arrival = slide(cards, p => ({ transform: `translateX(${((1 - p) * distance).toFixed(2)}px)` }));
    const running = [arrival, slide($('.topbar'), p => ({ backgroundPosition: `${(-p * distance).toFixed(2)}px 0` }), { pseudoElement: '::after' })];
    if (ghost) {
      running.push(slide(ghost, p => ({
        transform: `translateX(${(-p * distance).toFixed(2)}px)`,
        visibility: p < 1 ? 'visible' : 'hidden' // draußen: nicht zurück ins Bild schwingen
      })));
      swingFrames(ghost).forEach(({ el, frames }) => running.push(el.animate(frames, timing)));
    }

    let swinging = [];
    const current = {
      // Hängt die sichtbaren Karten in die laufende Fahrt ein, auch wenn sie zwischendurch neu gezeichnet wurden.
      hang() {
        swinging.forEach(a => a.cancel());
        swinging = swingFrames(cards).map(({ el, frames }) => {
          const a = el.animate(frames, timing);
          if (arrival.startTime !== null) a.startTime = arrival.startTime; // exakt im Takt der Fahrt
          return a;
        });
      },
      end() {
        if (ride !== current) return;
        ride = null;
        [...running, ...swinging].forEach(a => a.cancel());
        if (ghost) ghost.remove();
      }
    };
    ride = current;
    current.hang();
    arrival.onfinish = current.end;
  }

  async function drawNow() {
    const previousIds = state.suggestion ? state.suggestion.ids : [];
    let result;
    try {
      result = Planner.draw(state.dishes, {
        count: state.drawCount, previousIds, allSides: state.sides, allMeats: state.meats, neutralMeat: FALLBACK
      });
    } catch (e) {
      fail('Beim Auslosen ist ein Fehler aufgetreten.', e);
      return;
    }
    state.suggestion = { ids: result.ids, notes: result.notes, createdAt: new Date().toISOString() };
    await saveSuggestion();
    sync.recordSuggestion(state.suggestion).catch(e => console.error(e));
    const oldGondolas = keepOldGondolas();
    renderPlan();
    renderCooked();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    rideCarousel(oldGondolas);
  }

  /* ---------- Einzelnes Gericht austauschen ---------- */

  // Schon weggetauschte Gerichte des aktuellen Vorschlags: kommen erst wieder, wenn sonst nichts bleibt.
  let rejected = { drawn: null, ids: new Set() };

  async function showChangedSuggestion(ids, notes) {
    // createdAt bleibt: Es ist weiterhin dieselbe Auslosung, bereits Gekochtes bleibt also erledigt.
    state.suggestion = { ...state.suggestion, ids, notes };
    glidePlanCards(() => { renderPlan(); renderCooked(); });
    await saveSuggestion();
    sync.recordSuggestion(state.suggestion).catch(e => console.error(e));
  }

  async function swapDish(id) {
    const before = state.suggestion;
    const dish = dishById(id);
    if (!before || !dish || !before.ids.includes(id)) return;
    if (rejected.drawn !== before.createdAt) rejected = { drawn: before.createdAt, ids: new Set() };

    const result = Planner.swap(state.dishes, {
      ids: before.ids, notes: before.notes, id, rejected: rejected.ids, neutralMeat: FALLBACK,
      exclude: new Set(state.dishes.filter(isDone).map(d => d.id))
    });
    if (!result) {
      toast('Es gibt gerade kein anderes Gericht zum Tauschen. Lege unter „Gerichte“ weitere an.');
      return;
    }
    rejected.ids.add(id);
    const replace = (ids, from, to) => ids.map(x => (x === from ? to : x));
    await showChangedSuggestion(replace(before.ids, id, result.id), result.notes);
    toast(`„${dish.name}“ ausgetauscht.`, {
      actionLabel: 'Rückgängig',
      onAction: () => {
        const now = state.suggestion;
        // Inzwischen neu ausgelost oder weiter getauscht (auch auf dem anderen iPhone)? Dann nichts überschreiben.
        if (!now || now.createdAt !== before.createdAt || !now.ids.includes(result.id) || now.ids.includes(id)) return;
        rejected.ids.delete(id);
        rejected.ids.add(result.id);
        showChangedSuggestion(replace(now.ids, result.id, id), before.notes);
      }
    });
  }

  /* ---------- Rendern ---------- */

  function renderAll() {
    $('#drawCount').value = String(state.drawCount);
    renderPlan();
    renderDishes();
    renderCats('side');
    renderCats('meat');
    renderCooked();
    renderBackup();
  }

  const NOTE_ICONS = { veg: 'leaf', side: 'plate', meat: 'meat' };

  let planHtml = '';

  /** Seit der Auslosung gekocht? Dann ist das Gericht im aktuellen Vorschlag erledigt. */
  function isDone(dish) {
    const drawn = Date.parse(state.suggestion.createdAt);
    return dish.cookLog.some(iso => Date.parse(iso) >= drawn);
  }

  /** Führt render aus, lässt die verbliebenen Karten sanft an ihren neuen Platz rücken und neue einblenden. */
  function glidePlanCards(render) {
    const cards = () => [...$('#planCards').children];
    const before = new Map(cards().map(el => [el.dataset.dish, el.offsetTop]));
    render();
    if (ride || !canRide()) return;
    cards().forEach(el => {
      if (!before.has(el.dataset.dish)) { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 350, easing: 'ease-out' }); return; }
      const dy = before.get(el.dataset.dish) - el.offsetTop;
      if (dy) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 350, easing: 'ease-out' });
    });
  }

  function renderPlan() {
    const s = state.suggestion;
    const dishes = s ? s.ids.map(dishById).filter(Boolean) : [];
    const removed = s ? s.ids.length - dishes.length : 0;

    const notes = s ? s.notes.slice() : [];
    if (removed > 0) {
      notes.push({ type: 'count', text: 'Ein Gericht aus diesem Vorschlag wurde inzwischen gelöscht. Lose neu aus, um den Vorschlag zu aktualisieren.' });
    }
    $('#planNotes').innerHTML = notes.map(n =>
      `<div class="note"><span class="note-icon">${icon(NOTE_ICONS[n.type] || 'info')}</span><span>${esc(n.text)}</span></div>`
    ).join('');

    // Gekochte Gerichte verschwinden aus dem Vorschlag; unter „Gekocht“ lassen sie sich zurückholen.
    const open = dishes.filter(d => !isDone(d));
    const done = dishes.length - open.length;
    const allDone = done > 0 && !open.length;
    $('#planDone').hidden = !done || allDone;
    $('#planDone').textContent = `${done} von ${dishes.length} Gerichten schon gekocht`;
    $('#planAllDone').hidden = !allDone;

    $('#planEmpty').hidden = !!(s && (dishes.length || notes.length));
    const html = open.map(d => `
      <article class="card" data-dish="${esc(d.id)}">
        <div class="card-text">
        <h2>${esc(d.name)}</h2>
        <div class="chips">${chipsHtml(d)}</div>
        ${d.description ? `<p class="card-desc">${linkify(d.description)}</p>` : ''}
        ${d.note ? `<p class="card-note">${linkify(d.note)}</p>` : ''}
        ${Planner.stats(d).count ? `<p class="card-stats">${esc(statsText(d))}</p>` : ''}
        </div>
        <div class="card-actions">
          <button class="btn btn-small btn-soft" data-action="cook" data-id="${esc(d.id)}" aria-label="${esc(d.name)} als gekocht markieren">Gekocht</button>
          <button class="btn btn-small btn-plain" data-action="swap" data-id="${esc(d.id)}" aria-label="${esc(d.name)} gegen ein anderes Gericht tauschen">Tauschen</button>
        </div>
      </article>`).join('');
    // Nur bei echten Änderungen neu aufbauen: das ersetzt die Karten und damit laufende Bewegungen.
    if (html !== planHtml) {
      planHtml = html;
      $('#planCards').innerHTML = html;
      if (ride) ride.hang();
    }
  }

  function renderDishes() {
    const q = $('#dishSearch').value.trim().toLocaleLowerCase('de');
    const f = $('#dishFilter').value;
    const all = state.dishes.slice().sort(byName);
    const list = all.filter(d =>
      (f === 'all' || (f === 'veg' ? d.vegetarian : !d.vegetarian)) &&
      (!q || (d.name + ' ' + d.side + ' ' + d.meat + ' ' + d.description + ' ' + d.note).toLocaleLowerCase('de').includes(q)));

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

  function renderCats(type) {
    const c = CATS[type];
    const usage = new Map();
    state.dishes.forEach(d => { if (d[c.field]) usage.set(d[c.field], (usage.get(d[c.field]) || 0) + 1); });
    $(c.list).innerHTML = state[c.stateKey].map(s => {
      const n = usage.get(s) || 0;
      const fixed = s === FALLBACK;
      return `<li class="${fixed ? 'fixed' : ''}">${esc(s)} <span class="count">(${n})</span>${fixed ? '' :
        `<button class="side-del" data-action="delete-cat" data-cat="${type}" data-value="${esc(s)}" aria-label="${c.label} ${esc(s)} löschen">×</button>`}</li>`;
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
            aria-label="Letzte Markierung für ${esc(d.name)} zurücknehmen" title="Letzte Markierung zurücknehmen">${icon('undo')}</button>
          <button class="btn btn-soft btn-small" data-action="cook" data-id="${esc(d.id)}">Gekocht</button>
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
      `Auf diesem Gerät gespeichert: ${state.dishes.length} Gerichte, ${state.sides.length} Beilagen, ${state.meats.length} Fleischarten, ${cooked} Koch-Markierungen.`;
    $('#lastExport').textContent = state.lastExport
      ? `Letzte Sicherung: ${relDate(new Date(state.lastExport))}.`
      : 'Du hast noch keine Sicherung exportiert.';
  }

  /* ---------- Ansichten ---------- */

  function showView(view) {
    if (ride) ride.end();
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

  function fillCatSelect(type, selected) {
    const c = CATS[type];
    $(c.select).innerHTML = state[c.stateKey].map(s =>
      `<option value="${esc(s)}" ${s === selected ? 'selected' : ''}>${esc(type === 'meat' ? meatLabel(s) : s)}</option>`).join('');
  }

  function isVegChecked() {
    const r = document.querySelector('#dishForm input[name="veg"]:checked');
    return !!r && r.value === 'yes';
  }

  function updateMeatField() {
    $('#meatField').hidden = isVegChecked();
  }

  function fillHistory(dish) {
    const s = Planner.stats(dish);
    $('#historyText').textContent = s.count === 0
      ? 'Noch nie gekocht.'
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
    fillCatSelect('side', dish ? dish.side : state.sides[0]);
    fillCatSelect('meat', dish && dish.meat ? dish.meat : FALLBACK);
    for (const c of Object.values(CATS)) { $(c.newRow).hidden = true; $(c.newInput).value = ''; }
    const veg = dish ? dish.vegetarian : false;
    document.querySelectorAll('#dishForm input[name="veg"]').forEach(r => { r.checked = (r.value === 'yes') === veg; });
    updateMeatField();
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
    // Eine angefangene, noch nicht übernommene neue Kategorie mitnehmen.
    const picked = {};
    for (const [type, c] of Object.entries(CATS)) {
      picked[type] = $(c.select).value;
      if (!$(c.newRow).hidden && normalizeCat($(c.newInput).value)) {
        const before = state[c.stateKey].length;
        picked[type] = ensureCat(type, $(c.newInput).value);
        await saveCats(type);
        if (state[c.stateKey].length !== before) recordCat(type, 'add', picked[type]);
      }
    }
    const vegetarian = isVegChecked();
    const existing = state.editingId ? dishById(state.editingId) : null;
    const dish = makeDish({
      ...(existing || {}),
      name,
      side: picked.side,
      vegetarian,
      meat: vegetarian ? '' : (picked.meat || FALLBACK),
      description: $('#fDesc').value,
      note: $('#fNote').value
    });
    const dupe = state.dishes.find(d => d.id !== dish.id && d.name.toLocaleLowerCase('de') === dish.name.toLocaleLowerCase('de'));
    if (!(await saveDish(dish, snapshot(existing)))) return;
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
    sync.recordDelete(dish).catch(e => console.error(e));
    state.dishes = state.dishes.filter(d => d.id !== id);
    closeDishDialog();
    renderAll();
    toast(`„${dish.name}“ gelöscht.`, {
      actionLabel: 'Rückgängig',
      onAction: async () => {
        if (await saveDish(dish, null)) { state.dishes.push(dish); renderAll(); toast('Gericht wiederhergestellt.'); }
      }
    });
  }

  /* ---------- Kategorien (Beilagen, Fleischarten) ---------- */

  async function addCat(type, name) {
    const c = CATS[type];
    const list = state[c.stateKey];
    const clean = normalizeCat(name);
    if (!clean) { toast(`Bitte gib einen Namen für die ${c.label} ein.`, { type: 'error' }); return null; }
    const before = list.length;
    const value = ensureCat(type, clean);
    if (list.length === before) { toast(`„${value}“ gibt es bereits.`); return value; }
    await saveCats(type);
    recordCat(type, 'add', value);
    renderCats(type);
    toast(`${c.label} „${value}“ hinzugefügt.`);
    return value;
  }

  async function deleteCat(type, value) {
    if (value === FALLBACK) return;
    const c = CATS[type];
    const affected = state.dishes.filter(d => d[c.field] === value);
    const ok = await confirmBox(`${c.label} löschen?`,
      affected.length
        ? `${affected.length} ${affected.length === 1 ? 'Gericht nutzt' : 'Gerichte nutzen'} „${value}“. Sie werden auf „${FALLBACK}“ umgestellt.`
        : `„${value}“ wird aus der Auswahl entfernt.`,
      'Löschen', true);
    if (!ok) return;
    try {
      const prevs = affected.map(snapshot);
      affected.forEach(d => { d[c.field] = FALLBACK; });
      if (affected.length) await DB.putDishes(affected);
      for (let i = 0; i < affected.length; i++) await sync.recordDish(prevs[i], affected[i]);
      state[c.stateKey] = state[c.stateKey].filter(s => s !== value);
      if (!state[c.stateKey].includes(FALLBACK)) state[c.stateKey].push(FALLBACK);
      await saveCats(type);
      recordCat(type, 'remove', value);
    } catch (e) {
      fail(`Die ${c.label} konnte nicht gelöscht werden.`, e);
    }
    renderAll();
    toast(`${c.label} „${value}“ gelöscht.`);
  }

  /* ---------- Export / Import ---------- */

  function buildExport() {
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      app: 'Kochkarussell',
      exportedAt: new Date().toISOString(),
      sides: state.sides.slice(),
      meats: state.meats.slice(),
      // Alle Felder jedes Gerichts, dazu zur besseren Lesbarkeit Anzahl und letztes Koch-Datum.
      dishes: state.dishes.map(d => {
        const s = Planner.stats(d);
        return { ...d, cookCount: s.count, lastCooked: s.last ? s.last.toISOString() : null };
      })
    };
  }

  // Vergleicht zwei Gerichte über alle gespeicherten Felder.
  function sameDish(a, b) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
    }
    return true;
  }

  /** Prüft, ob sich die Sicherung verlustfrei wieder einlesen lässt. Liefert die Namen fehlerhafter Gerichte. */
  function verifyExport(json) {
    const parsed = parseImport(json);
    const byId = new Map(parsed.dishes.map(d => [d.id, d]));
    return state.dishes.filter(d => !byId.has(d.id) || !sameDish(d, byId.get(d.id))).map(d => d.name);
  }

  async function exportData() {
    const json = JSON.stringify(buildExport(), null, 2);
    // Datum und Uhrzeit im Dateinamen: mehrere Sicherungen am selben Tag lassen sich unterscheiden.
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
    const filename = `kochkarussell-sicherung-${stamp}.json`;
    toast('Sicherung wird erstellt …');
    const broken = verifyExport(json);
    if (broken.length) {
      fail(`Achtung: Die Sicherung wäre unvollständig (${broken.slice(0, 3).join(', ')}). Bitte melde diesen Fehler.`);
      return;
    }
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
      // Alle Felder übernehmen (auch unbekannte), nur die bekannten werden geprüft.
      dishes.push(makeDish({
        ...raw,
        id, vegetarian: raw.vegetarian === true,
        description: typeof raw.description === 'string' ? raw.description : '',
        note: typeof raw.note === 'string' ? raw.note : '',
        cookLog: log,
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined
      }));
    }

    // Kategorien-Listen zusammenstellen und Schreibweisen vereinheitlichen.
    const lists = {};
    for (const [type, c] of Object.entries(CATS)) {
      const list = [];
      const addUnique = (s) => {
        const v = normalizeCat(s);
        if (v && !list.some(x => x.toLocaleLowerCase('de') === v.toLocaleLowerCase('de'))) list.push(v);
      };
      // Ältere Sicherungen ohne Fleischarten-Liste: Standardliste verwenden.
      const fromFile = Array.isArray(data[c.stateKey]) ? data[c.stateKey] : (type === 'meat' ? DEFAULT_MEATS : []);
      fromFile.forEach(addUnique);
      dishes.forEach(d => { if (d[c.field]) addUnique(d[c.field]); });
      const fi = list.indexOf(FALLBACK);
      if (fi !== -1) list.splice(fi, 1);
      list.push(FALLBACK);
      dishes.forEach(d => {
        if (!d[c.field]) return;
        d[c.field] = list.find(s => s.toLocaleLowerCase('de') === d[c.field].toLocaleLowerCase('de')) || FALLBACK;
      });
      lists[c.stateKey] = list;
    }
    return { dishes, sides: lists.sides, meats: lists.meats, skipped };
  }

  /**
   * Bei aktiver Synchronisierung: Ersetzen der ganzen Sammlung (Import, Zurücksetzen)
   * als einzelne Änderungen vormerken, damit es auch auf dem anderen iPhone ankommt.
   */
  async function recordReplacement(oldDishes, newDishes, newLists) {
    if (!sync.active) return;
    const newIds = new Set(newDishes.map(d => d.id));
    const oldById = new Map(oldDishes.map(d => [d.id, d]));
    for (const d of oldDishes) if (!newIds.has(d.id)) await sync.recordDelete(d);
    for (const d of newDishes) await sync.recordDish(snapshot(oldById.get(d.id)), d);
    for (const [type, c] of Object.entries(CATS)) {
      const before = state[c.stateKey];
      const after = newLists[c.stateKey];
      for (const v of after) if (!before.includes(v)) await sync.recordCat(type, 'add', v);
      for (const v of before) if (!after.includes(v)) await sync.recordCat(type, 'remove', v);
    }
    await sync.recordSuggestion(null); // alter Vorschlag passt nicht mehr – auch auf dem anderen iPhone verwerfen
  }

  const sharedHint = () => (sync.active ? ' Die Synchronisierung ist aktiv: Das gilt auch für das andere iPhone.' : '');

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
      `Die Datei enthält ${parsed.dishes.length} Gerichte. Deine aktuelle Sammlung (${state.dishes.length} Gerichte) wird dadurch ersetzt.` + sharedHint(),
      'Importieren', true);
    if (!ok) { toast('Import abgebrochen. Es wurde nichts geändert.'); return; }
    try {
      await DB.replaceAll(parsed.dishes, {
        initialized: true, sides: parsed.sides, meats: parsed.meats, suggestion: null, lastExport: state.lastExport
      });
    } catch (e) {
      fail('Import fehlgeschlagen: Die Daten konnten nicht gespeichert werden. Deine bisherige Sammlung ist unverändert.', e);
      return;
    }
    await recordReplacement(state.dishes, parsed.dishes, parsed).catch(e => console.error(e));
    state.dishes = parsed.dishes;
    state.sides = parsed.sides;
    state.meats = parsed.meats;
    state.suggestion = null;
    renderAll();
    toast(`Import erfolgreich: ${parsed.dishes.length} Gerichte übernommen.` +
      (parsed.skipped ? ` ${parsed.skipped} ungültige Einträge wurden übersprungen.` : ''), { duration: 5000 });
  }

  async function resetAll() {
    const ok = await confirmBox('Alles zurücksetzen?',
      'Alle Gerichte, Beilagen und die gesamte Koch-Historie auf diesem Gerät werden gelöscht und durch die Beispiel-Sammlung ersetzt. Exportiere vorher eine Sicherung, wenn du deine Daten behalten möchtest.' + sharedHint(),
      'Alles löschen', true);
    if (!ok) return;
    const dishes = sampleCollection();
    try {
      await DB.replaceAll(dishes, {
        initialized: true, sides: DEFAULT_SIDES, meats: DEFAULT_MEATS, suggestion: null, lastExport: state.lastExport
      });
    } catch (e) {
      fail('Zurücksetzen fehlgeschlagen.', e);
      return;
    }
    await recordReplacement(state.dishes, dishes, { sides: DEFAULT_SIDES, meats: DEFAULT_MEATS }).catch(e => console.error(e));
    state.dishes = dishes;
    state.sides = DEFAULT_SIDES.slice();
    state.meats = DEFAULT_MEATS.slice();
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
    const version = await getAppVersion();
    if (version) parts.push(`🏷️ App-Version: ${version}`);
    $('#offlineInfo').innerHTML = parts.map(esc).join('<br>');
  }

  /** Fragt den Service Worker nach der Version der aktiven App-Dateien. */
  function getAppVersion() {
    const ctrl = 'serviceWorker' in navigator && navigator.serviceWorker.controller;
    if (!ctrl) return Promise.resolve(null);
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(null), 1000);
      channel.port1.onmessage = (ev) => { clearTimeout(timer); resolve(ev.data); };
      ctrl.postMessage('getVersion', [channel.port2]);
    });
  }

  /* ---------- Automatische Updates ---------- */

  const UPDATE_CHECK_INTERVAL = 60 * 1000; // höchstens einmal pro Minute nachsehen
  let swRegistration = null;
  let lastUpdateCheck = 0;
  let updatePending = false;
  let reloading = false;

  /** Nach Updates suchen – beim Start und jedes Mal, wenn die App wieder in den Vordergrund kommt. */
  function checkForUpdate() {
    if (!swRegistration || !navigator.onLine) return;
    if (Date.now() - lastUpdateCheck < UPDATE_CHECK_INTERVAL) return;
    lastUpdateCheck = Date.now();
    swRegistration.update().catch(() => { /* offline o. Ä. – später erneut */ });
  }

  /** Während ein Dialog offen ist, nicht neu laden – sonst gingen Eingaben verloren. */
  function isBusy() {
    return $('#dishDialog').open || $('#confirmDialog').open || $('#conflictDialog').open;
  }

  function applyUpdate() {
    if (reloading) return;
    if (isBusy()) { updatePending = true; return; }
    reloading = true;
    try { sessionStorage.setItem('kk-updated', '1'); } catch { /* ignorieren */ }
    location.reload();
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) { updateOfflineInfo(); return; }
    let controlled = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(reg => {
      swRegistration = reg;
      lastUpdateCheck = Date.now(); // register() prüft beim Start bereits selbst
    }).catch(e => {
      console.error(e);
      $('#offlineInfo').textContent = '⚠️ Offline-Modus konnte nicht eingerichtet werden.';
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (controlled) {
        // Eine neue Version hat übernommen: automatisch neu laden.
        applyUpdate();
      } else {
        // Erste Installation: ab jetzt offline verfügbar.
        controlled = true;
        toast('Die App ist jetzt offline verfügbar.');
      }
      updateOfflineInfo();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
    window.addEventListener('pageshow', checkForUpdate);
    window.addEventListener('online', checkForUpdate);
    // Aufgeschobenes Update nachholen, sobald der Dialog geschlossen ist.
    ['#dishDialog', '#confirmDialog'].forEach(sel => $(sel).addEventListener('close', () => {
      if (updatePending) setTimeout(() => { if (updatePending && !isBusy()) applyUpdate(); }, 400);
    }));
    try {
      if (sessionStorage.getItem('kk-updated')) {
        sessionStorage.removeItem('kk-updated');
        getAppVersion().then(v => toast(`App wurde aktualisiert${v ? ' auf Version ' + v : ''}.`));
      }
    } catch { /* ignorieren */ }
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
        case 'swap': swapDish(id); break;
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
        case 'toggle-new-cat': {
          const c = CATS[el.dataset.cat];
          const row = $(c.newRow);
          row.hidden = !row.hidden;
          if (!row.hidden) $(c.newInput).focus();
          break;
        }
        case 'add-cat-inline': {
          const type = el.dataset.cat;
          const c = CATS[type];
          addCat(type, $(c.newInput).value).then(value => {
            if (!value) return;
            fillCatSelect(type, value);
            $(c.newInput).value = '';
            $(c.newRow).hidden = true;
          });
          break;
        }
        case 'delete-cat': deleteCat(el.dataset.cat, el.dataset.value); break;
        case 'export': exportData(); break;
        case 'reset-all': resetAll(); break;
      }
    });

    $('#dishForm').addEventListener('submit', (ev) => { ev.preventDefault(); submitDish(); });
    $('#dishDialog').addEventListener('close', () => { state.editingId = null; });
    $('#fName').addEventListener('input', () => { $('#fNameError').hidden = true; });
    document.querySelectorAll('#fNewSide, #fNewMeat').forEach(input => {
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          document.querySelector(`[data-action="add-cat-inline"][data-cat="${input.dataset.cat}"]`).click();
        }
      });
    });
    document.querySelectorAll('#dishForm input[name="veg"]').forEach(r => r.addEventListener('change', updateMeatField));

    document.querySelectorAll('.cat-form').forEach(form => {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const input = form.querySelector('input');
        if (await addCat(form.dataset.cat, input.value)) input.value = '';
      });
    });

    $('#dishSearch').addEventListener('input', renderDishes);
    $('#dishFilter').addEventListener('change', renderDishes);
    $('#cookedSearch').addEventListener('input', renderCooked);

    $('#drawCount').addEventListener('change', async (ev) => {
      state.drawCount = Planner.targetCount(ev.target.value);
      try { await DB.setMeta('drawCount', state.drawCount); }
      catch (e) { fail('Die Anzahl konnte nicht gespeichert werden.', e); }
    });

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
        await DB.replaceAll(sampleCollection(), { initialized: true, sides: DEFAULT_SIDES, meats: DEFAULT_MEATS });
      }
      const [dishes, sides, meats, suggestion, lastExport, drawCount] = await Promise.all([
        DB.getAllDishes(), DB.getMeta('sides'), DB.getMeta('meats'), DB.getMeta('suggestion'), DB.getMeta('lastExport'), DB.getMeta('drawCount')
      ]);
      // Ältere Gerichte ohne Fleischart werden hier einmalig umgestellt (Fleischart erraten).
      const needsMigration = dishes.some(d => !d.vegetarian && d.meat === undefined);
      state.dishes = dishes.map(d => makeDish(d));
      state.sides = Array.isArray(sides) && sides.length ? sides : DEFAULT_SIDES.slice();
      state.meats = Array.isArray(meats) && meats.length ? meats : DEFAULT_MEATS.slice();
      // Kategorien, die nur an Gerichten hängen, in die Listen aufnehmen und Schreibweise vereinheitlichen.
      for (const [type, c] of Object.entries(CATS)) {
        if (!state[c.stateKey].includes(FALLBACK)) state[c.stateKey].push(FALLBACK);
        state.dishes.forEach(d => { if (d[c.field]) d[c.field] = ensureCat(type, d[c.field]); });
      }
      if (needsMigration || meats === undefined) {
        await DB.putDishes(state.dishes);
        await DB.setMeta('meats', state.meats);
        await DB.setMeta('sides', state.sides);
      }
      state.suggestion = suggestion && Array.isArray(suggestion.ids) ? suggestion : null;
      state.lastExport = lastExport || null;
      state.drawCount = Planner.targetCount(drawCount);
      await sync.load();
    } catch (e) {
      fail('Die lokalen Daten konnten nicht geladen werden. ' + (e && e.message ? e.message : ''), e);
    }
    renderAll();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {}).finally(updateOfflineInfo);
    }
    registerServiceWorker();
    window.KK.ready = true;
    window.dispatchEvent(new CustomEvent('kk-ready'));
  }

  /* ---------- Synchronisierung: Anbindung ---------- */

  let reloadTimer = null;
  /** Lokale Daten neu einlesen, nachdem die Synchronisierung etwas geändert hat. */
  function reloadFromDb() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(async () => {
      try {
        const [dishes, sides, meats] = await Promise.all([DB.getAllDishes(), DB.getMeta('sides'), DB.getMeta('meats')]);
        state.dishes = dishes.map(d => makeDish(d));
        if (Array.isArray(sides) && sides.length) state.sides = sides;
        if (Array.isArray(meats) && meats.length) state.meats = meats;
        for (const c of Object.values(CATS)) {
          if (!state[c.stateKey].includes(FALLBACK)) state[c.stateKey].push(FALLBACK);
        }
        renderAll();
      } catch (e) {
        console.error(e);
      }
    }, 150);
  }

  /** Ein anderes Gerät hat neu ausgelost oder getauscht: denselben Vorschlag anzeigen. */
  function applySyncedSuggestion(s, fromOther) {
    const sameDraw = !!s && !!state.suggestion && s.createdAt === state.suggestion.createdAt;
    state.suggestion = s && Array.isArray(s.ids) ? s : null;
    renderPlan();
    renderCooked();
    if (fromOther && s && s.ids.length) toast(sameDraw
      ? 'Ein Gericht wurde auf dem anderen iPhone ausgetauscht.' : 'Neuer Vorschlag vom anderen iPhone übernommen.');
  }

  const sync = new SyncCore.Engine(DB.syncStore, {
    onLocalChange: reloadFromDb,
    onSuggestion: applySyncedSuggestion,
    onStatus: (status) => window.dispatchEvent(new CustomEvent('kk-sync-status', { detail: status }))
  });

  // Schnittstelle für sync-ui.js (und Tests in der Browser-Konsole).
  window.KK = {
    state, sync, reloadFromDb, renderAll, toast, fail, confirmBox, esc, relDate, showView,
    exportData, buildExport, sampleCollection, CATS, FALLBACK, DEFAULT_SIDES, DEFAULT_MEATS
  };
  window.__essensplaner = { state, parseImport, buildExport };

  init();
})();
