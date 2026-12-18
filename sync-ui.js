/*
 * Oberfläche der Synchronisierung: Anmeldung, gemeinsamer Bereich, Einladung, Status, Konflikte.
 * Abhängigkeiten: app.js (window.KK), sync-core.js, firebase-config.js; lädt sync-firebase.js bei Bedarf.
 */
(function () {
  'use strict';

  const KK = window.KK;
  const sync = KK.sync;
  const $ = (sel) => document.querySelector(sel);
  const esc = KK.esc;
  const config = window.KK_FIREBASE_CONFIG;

  let fbMod = null;           // Modul sync-firebase.js
  let fb = null;              // verbundene Firebase-Instanz
  let fbState = 'none';       // unconfigured | loading | unavailable | ready
  let user = null;            // { uid, email }
  let foundHousehold = null;  // Konto gehört schon zu einem Bereich, dieses Gerät ist aber nicht verbunden
  let invite = null;          // { code, expiresAt }
  let busy = false;
  let formError = '';
  let backupInfo = null;      // gespeicherte Daten von vor der Synchronisierung
  let members = null;         // verbundene Konten [{ uid, email, role }] oder null (noch unbekannt)
  let membersHid = null;
  let membersUnsub = null;

  const FIELD_LABELS = {
    name: 'Name', side: 'Beilage', vegetarian: 'Vegetarisch', meat: 'Fleischart',
    description: 'Zutaten / Beschreibung', note: 'Notiz'
  };

  /* ---------- Firebase laden & Anmeldung ---------- */

  async function loadFirebase() {
    if (!config || !config.apiKey || !config.projectId) { fbState = 'unconfigured'; render(); return; }
    if (fbState === 'loading' || fbState === 'ready') return;
    fbState = 'loading';
    render();
    try {
      fbMod = await import('./sync-firebase.js');
      fb = await fbMod.connect(config);
      fbState = 'ready';
      fb.onAuth(onAuth);
    } catch (e) {
      console.error(e);
      fbState = 'unavailable';
    }
    render();
  }

  async function onAuth(u) {
    user = u;
    foundHousehold = null;
    if (!u) {
      sync.detach();
      render();
      return;
    }
    if (sync.active) {
      if (sync.meta.uid === u.uid) sync.attach(fb.backend(sync.meta.householdId, u.uid));
    } else {
      try { foundHousehold = await fb.findHousehold(u.uid); } catch (e) { foundHousehold = null; }
    }
    render();
  }

  /** Mitgliederliste beobachten, solange dieses iPhone verbunden und angemeldet ist. */
  function updateMembersWatch() {
    const want = fb && user && sync.active && sync.meta.uid === user.uid ? sync.meta.householdId : null;
    if (want === membersHid) return;
    if (membersUnsub) { try { membersUnsub(); } catch (e) { /* ignorieren */ } }
    membersUnsub = null;
    members = null;
    membersHid = want;
    if (want) {
      membersUnsub = fb.watchMembers(want, (list) => {
        if (membersHid !== want) return;
        members = list;
        render();
      });
    }
  }

  function membersHtml() {
    if (!members) return '<span class="muted">wird geladen …</span>';
    const rows = members.map(m => {
      const me = user && m.uid === user.uid;
      const label = esc(m.email || 'unbekannt') + (me ? ' <span class="muted">(dieses iPhone)</span>' : '');
      return `<li>${m.role === 'owner' ? '👑' : '📱'} ${label}</li>`;
    }).join('');
    const hint = members.length < 2
      ? '<li class="muted">Noch kein zweites Konto – tippe auf „Zweites iPhone einladen“.</li>' : '';
    return `<ul class="member-list">${rows}${hint}</ul>`;
  }

  /* ---------- Aktionen ---------- */

  async function run(fn) {
    if (busy) return;
    busy = true;
    formError = '';
    render();
    try {
      await fn();
    } catch (e) {
      console.error(e);
      formError = fbMod ? fbMod.errorMessage(e) : (e.message || String(e));
    } finally {
      busy = false;
      render();
    }
  }

  function credentials() {
    return { email: ($('#syncEmail') || {}).value || '', password: ($('#syncPassword') || {}).value || '' };
  }

  async function storeBackup() {
    const backup = { at: new Date().toISOString(), data: KK.buildExport() };
    await DB.setMeta('backupBeforeSync', backup);
    backupInfo = backup;
  }

  async function createHousehold() {
    const dishes = KK.state.dishes;
    const cooked = dishes.reduce((n, d) => n + d.cookLog.length, 0);
    const ok = await KK.confirmBox('Gemeinsamen Bereich erstellen?',
      `Deine Sammlung auf diesem iPhone (${dishes.length} Gerichte, ${cooked} Koch-Markierungen, Beilagen und Fleischarten) ` +
      'wird in den gemeinsamen Bereich übernommen. Eine Sicherung der bisherigen Daten bleibt zusätzlich auf diesem iPhone gespeichert.',
      'Erstellen');
    if (!ok) return;
    await storeBackup();
    const hid = await fb.createHousehold(user.uid, user.email, KK.state.sides, KK.state.meats);
    await sync.activate({ householdId: hid, uid: user.uid, email: user.email });
    await sync.seedFromLocal(KK.state.dishes);
    if (KK.state.suggestion) await sync.recordSuggestion(KK.state.suggestion);
    sync.attach(fb.backend(hid, user.uid));
    KK.toast('Gemeinsamer Bereich erstellt. Deine Gerichte werden hochgeladen …', { duration: 5000 });
  }

  async function connectExisting(hid, joined) {
    const n = KK.state.dishes.length;
    if (!joined) {
      const ok = await KK.confirmBox('Synchronisierung starten?',
        `Die ${n} Gerichte auf diesem iPhone werden durch die gemeinsame Sammlung ersetzt. ` +
        'Eine Sicherung der bisherigen Daten bleibt auf diesem iPhone gespeichert und lässt sich unter „Sichern“ exportieren.',
        'Starten', true);
      if (!ok) return;
    }
    await storeBackup();
    await sync.activate({ householdId: hid, uid: user.uid, email: user.email });
    await sync.resetLocalForJoin();
    KK.state.suggestion = null;
    await DB.setMeta('suggestion', null);
    KK.reloadFromDb();
    sync.attach(fb.backend(hid, user.uid));
    foundHousehold = null;
    KK.toast('Verbunden. Die gemeinsame Sammlung wird geladen …', { duration: 5000 });
  }

  async function join() {
    const code = ($('#syncCode') || {}).value || '';
    if (fbMod.normalizeInviteCode(code).length === 0) { formError = 'Bitte gib den Einladungscode ein.'; return; }
    const n = KK.state.dishes.length;
    const ok = await KK.confirmBox('Gemeinsamer Sammlung beitreten?',
      `Die ${n} Gerichte auf diesem iPhone werden durch die gemeinsame Sammlung ersetzt (sie werden nicht hochgeladen, damit nichts doppelt angelegt wird). ` +
      'Eine Sicherung der bisherigen Daten bleibt auf diesem iPhone gespeichert und lässt sich unter „Sichern“ exportieren.',
      'Beitreten', true);
    if (!ok) return;
    const hid = await fb.joinWithCode(code, user.uid, user.email);
    await connectExisting(hid, true);
  }

  async function createInvite() {
    invite = await fb.createInvite(sync.meta.householdId, user.uid);
  }

  async function shareInvite() {
    if (!invite) return;
    const code = fbMod.formatInviteCode(invite.code);
    const text = `Einladung zum Kochkarussell: Öffne die App, melde dich an und gib unter „Sichern → Synchronisierung“ diesen Code ein: ${code} (gültig bis ${fmtDateTime(invite.expiresAt)}, nur einmal verwendbar).`;
    try {
      if (navigator.share) { await navigator.share({ text }); return; }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(code);
      KK.toast('Code kopiert.');
    } catch (e) {
      KK.toast('Bitte den Code abschreiben oder markieren und kopieren.');
    }
  }

  async function signOutNow() {
    const pending = sync.pending;
    const ok = await KK.confirmBox('Abmelden?',
      (pending ? `Achtung: ${pending} Änderung(en) wurden noch nicht übertragen und gehen für das andere iPhone verloren. ` : '') +
      'Die Synchronisierung auf diesem iPhone wird beendet. Die Gerichte bleiben auf diesem iPhone erhalten.',
      'Abmelden', true);
    if (!ok) return;
    await sync.deactivate();
    invite = null;
    if (fb) await fb.signOut();
    KK.toast('Abgemeldet. Die App läuft auf diesem iPhone wieder ohne Synchronisierung.');
  }

  async function exportBackup() {
    if (!backupInfo) return;
    const json = JSON.stringify(backupInfo.data, null, 2);
    const filename = `kochkarussell-vor-synchronisierung-${backupInfo.at.slice(0, 10)}.json`;
    const file = new File([json], filename, { type: 'application/json' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Kochkarussell-Sicherung' });
      } else {
        const url = URL.createObjectURL(file);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
      KK.toast('Sicherung exportiert.');
    } catch (e) {
      if (!(e && e.name === 'AbortError')) KK.fail('Export fehlgeschlagen.', e);
    }
  }

  /* ---------- Anzeige ---------- */

  function fmtDateTime(date) {
    const d = date instanceof Date ? date : new Date(date);
    return d.toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function lastSyncText(iso) {
    if (!iso) return 'noch nie';
    const d = new Date(iso);
    return `${KK.relDate(d)}, ${d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`;
  }

  function renderPill(s) {
    const pill = $('#syncPill');
    if (!s.active) { pill.hidden = true; return; }
    let text, cls;
    if (s.conflicts) { text = `⚠️ ${s.conflicts} Konflikt${s.conflicts > 1 ? 'e' : ''}`; cls = 'warn'; }
    else if (s.authProblem || (fbState === 'ready' && !user)) { text = '⚠️ Anmelden'; cls = 'warn'; }
    else if (s.syncing) { text = '⟳ Synchronisiere'; cls = ''; }
    else if (s.pending) { text = `⏳ ${s.pending} ausstehend`; cls = ''; }
    else if (s.error) { text = '⚠️ Sync-Fehler'; cls = 'warn'; }
    else if (!s.online) { text = '☁️ Offline'; cls = ''; }
    else if (!s.connected) { text = '☁️ Verbinde …'; cls = ''; }
    else { text = '✓ Synchron'; cls = 'ok'; }
    pill.textContent = text;
    pill.className = 'pill pill-sync ' + cls;
    pill.hidden = false;
  }

  function renderBanner(s) {
    const b = $('#conflictBanner');
    if (!s.active || !s.conflicts) { b.hidden = true; return; }
    b.textContent = s.conflicts === 1
      ? '⚠️ Ein Gericht wurde auf beiden iPhones unterschiedlich geändert. Tippe hier, um zu entscheiden.'
      : `⚠️ ${s.conflicts} Gerichte wurden auf beiden iPhones unterschiedlich geändert. Tippe hier, um zu entscheiden.`;
    b.hidden = false;
  }

  function statusHtml(s) {
    const conn = !s.online
      ? 'Offline – Änderungen bleiben auf diesem iPhone gespeichert und werden später übertragen.'
      : (s.attached ? (s.connected ? 'Online – verbunden' : 'Online – verbinde …') : 'Online – Dienst wird verbunden …');
    const rows = [
      ['Konto', esc(s.email || '–')],
      ['Verbindung', esc(conn)],
      ['Ausstehend', s.pending ? `${s.pending} Änderung${s.pending > 1 ? 'en' : ''} noch nicht übertragen` : 'Alles übertragen'],
      ['Zuletzt synchronisiert', esc(lastSyncText(s.lastSyncAt))]
    ];
    if (fbState === 'ready' && user && sync.meta && sync.meta.uid === user.uid) {
      rows.push([`Verbundene Konten${members ? ' (' + members.length + ')' : ''}`, membersHtml()]);
    }
    if (s.conflicts) rows.push(['Konflikte', `${s.conflicts} – <button class="link-btn" data-action="open-conflicts">jetzt lösen</button>`]);
    if (s.error) rows.push(['Hinweis', esc(s.error)]);
    return '<dl class="sync-status">' + rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('') + '</dl>';
  }

  function errorHtml() {
    return formError ? `<p class="error" role="alert">${esc(formError)}</p>` : '';
  }

  function loginHtml(note) {
    return `
      ${note ? `<p class="small">${note}</p>` : ''}
      <p class="muted small">Melde dich an oder erstelle ein Konto. Jede Person nutzt ihr eigenes Konto.</p>
      <form id="syncLoginForm" class="sync-form" autocomplete="on">
        <label class="field"><span>E-Mail</span>
          <input id="syncEmail" type="email" autocomplete="username" inputmode="email" required></label>
        <label class="field"><span>Passwort (mindestens 8 Zeichen)</span>
          <input id="syncPassword" type="password" autocomplete="current-password" minlength="8" required></label>
        ${errorHtml()}
        <button class="btn btn-primary btn-block" type="submit" data-sync="login" ${busy ? 'disabled' : ''}>Anmelden</button>
        <button class="btn btn-block" type="button" data-sync="register" ${busy ? 'disabled' : ''}>Neues Konto erstellen</button>
        <button class="link-btn" type="button" data-sync="reset" ${busy ? 'disabled' : ''}>Passwort vergessen?</button>
      </form>`;
  }

  function render() {
    updateMembersWatch();
    const s = sync.status();
    renderPill(s);
    renderBanner(s);
    const body = $('#syncBody');
    if (!body) return;
    let html = '<p class="muted small">Gleiche Gerichte und Koch-Historie auf zwei iPhones. Ohne Internet funktioniert alles weiter; Änderungen werden später übertragen.</p>';

    if (fbState === 'unconfigured') {
      html += '<p class="small">Die Synchronisierung ist noch nicht eingerichtet. Die Anleitung steht in der Datei <code>SYNC-EINRICHTUNG.md</code>.</p>';
      if (s.active) html += statusHtml(s);
    } else if (fbState === 'loading' || fbState === 'none') {
      html += '<p class="small">Synchronisierungsdienst wird geladen …</p>';
      if (s.active) html += statusHtml(s);
    } else if (fbState === 'unavailable') {
      html += '<p class="small">Der Synchronisierungsdienst konnte nicht geladen werden (keine Internetverbindung?). Neuer Versuch, sobald du online bist.</p>';
      if (s.active) html += statusHtml(s);
    } else if (!user) {
      html += loginHtml(s.active ? '⚠️ Bitte melde dich wieder an, damit Änderungen übertragen werden.' : '');
      if (s.active) html += statusHtml(s);
    } else if (s.active && sync.meta.uid !== user.uid) {
      html += `<p class="small">Dieses iPhone ist mit dem Konto ${esc(sync.meta.email || '')} synchronisiert, angemeldet ist aber ${esc(user.email || '')}.</p>
        <button class="btn btn-block" data-sync="signout">Abmelden</button>`;
    } else if (!s.active) {
      html += `<p class="small">Angemeldet als <strong>${esc(user.email || '')}</strong>.</p>`;
      if (foundHousehold) {
        html += `<p class="small">Dein Konto gehört bereits zu einer gemeinsamen Sammlung.</p>
          ${errorHtml()}
          <button class="btn btn-primary btn-block" data-sync="connect" ${busy ? 'disabled' : ''}>Synchronisierung auf diesem iPhone starten</button>`;
      } else {
        html += `
          <h3 class="subhead">Erstes iPhone</h3>
          <p class="muted small">Übernimmt deine aktuelle Sammlung in einen neuen, privaten gemeinsamen Bereich.</p>
          <button class="btn btn-primary btn-block" data-sync="create" ${busy ? 'disabled' : ''}>Gemeinsamen Bereich erstellen</button>
          <h3 class="subhead">Zweites iPhone</h3>
          <p class="muted small">Gib den Einladungscode ein, den du auf dem ersten iPhone erstellt hast.</p>
          <form id="syncJoinForm" class="inline-form">
            <input id="syncCode" type="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" aria-label="Einladungscode">
            <button class="btn" type="submit" ${busy ? 'disabled' : ''}>Beitreten</button>
          </form>
          ${errorHtml()}`;
      }
      html += '<button class="link-btn" data-sync="signout">Abmelden</button>';
    } else {
      html += statusHtml(s) + errorHtml();
      html += `<div class="sync-actions">
          <button class="btn btn-primary" data-sync="now" ${s.syncing ? 'disabled' : ''}>Jetzt synchronisieren</button>
          <button class="btn" data-sync="invite" ${busy || !s.online ? 'disabled' : ''}>Zweites iPhone einladen</button>
        </div>`;
      if (invite) {
        html += `<div class="invite-box">
            <p class="small">Einladungscode (gültig bis ${esc(fmtDateTime(invite.expiresAt))}, nur einmal verwendbar):</p>
            <p class="invite-code" id="inviteCode">${esc(fbMod.formatInviteCode(invite.code))}</p>
            <p class="muted small">Auf dem zweiten iPhone: App öffnen → Sichern → mit eigenem Konto anmelden → Code eingeben.</p>
            <button class="btn btn-block" data-sync="share-invite">Code teilen oder kopieren</button>
          </div>`;
      }
      html += '<button class="link-btn" data-sync="signout">Abmelden</button>';
    }
    if (backupInfo) {
      html += `<p class="muted small sync-backup">Sicherung von vor der Synchronisierung (${esc(fmtDateTime(backupInfo.at))}):
        <button class="link-btn" data-sync="export-backup">exportieren</button></p>`;
    }

    // Eingaben beim Neuzeichnen erhalten.
    const keep = {};
    for (const id of ['syncEmail', 'syncPassword', 'syncCode']) { const el = document.getElementById(id); if (el) keep[id] = el.value; }
    body.innerHTML = html;
    for (const [id, v] of Object.entries(keep)) { const el = document.getElementById(id); if (el) el.value = v; }
  }

  /* ---------- Konflikte ---------- */

  function fmtValue(field, v) {
    if (field === 'vegetarian') return v ? 'Ja' : 'Nein';
    if (v === undefined || v === null || v === '') return '(leer)';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > 240 ? s.slice(0, 240) + ' …' : s;
  }

  function renderConflicts() {
    const list = Object.values(sync.conflicts);
    if (!list.length) { $('#conflictList').innerHTML = '<p>Keine offenen Konflikte.</p>'; return; }
    $('#conflictList').innerHTML = list.map((c, i) => {
      const title = `<h3>„${esc(c.name || 'Gericht')}“</h3>`;
      if (c.type === 'fields') {
        const rows = Object.entries(c.fields).map(([f, info], j) => `
          <fieldset class="conflict-field">
            <legend>${esc(FIELD_LABELS[f] || f)}</legend>
            <label class="choice"><input type="radio" name="c${i}f${j}" data-field="${esc(f)}" value="mine" checked>
              <span><strong>Dieses iPhone:</strong> ${esc(fmtValue(f, info.mine))}</span></label>
            <label class="choice"><input type="radio" name="c${i}f${j}" data-field="${esc(f)}" value="theirs">
              <span><strong>Anderes iPhone:</strong> ${esc(fmtValue(f, info.theirs))}</span></label>
          </fieldset>`).join('');
        return `<section class="conflict panel" data-dish="${esc(c.dishId)}">${title}
          <p class="muted small">Auf beiden iPhones geändert. Andere Änderungen wurden bereits zusammengeführt.</p>
          ${rows}
          <button class="btn btn-primary btn-block" data-action="resolve-fields" data-dish="${esc(c.dishId)}">Auswahl übernehmen</button>
        </section>`;
      }
      if (c.type === 'delete-edit') {
        return `<section class="conflict panel">${title}
          <p class="small">Auf diesem iPhone gelöscht, auf dem anderen iPhone aber inzwischen geändert.</p>
          <div class="row wrap">
            <button class="btn btn-danger" data-action="resolve-delete" data-dish="${esc(c.dishId)}" data-choice="mine">Trotzdem löschen</button>
            <button class="btn btn-primary" data-action="resolve-delete" data-dish="${esc(c.dishId)}" data-choice="theirs">Behalten (Version vom anderen iPhone)</button>
          </div></section>`;
      }
      return `<section class="conflict panel">${title}
        <p class="small">Auf diesem iPhone geändert, auf dem anderen iPhone aber gelöscht.</p>
        <div class="row wrap">
          <button class="btn btn-primary" data-action="resolve-delete" data-dish="${esc(c.dishId)}" data-choice="mine">Mit meinen Änderungen wiederherstellen</button>
          <button class="btn btn-danger" data-action="resolve-delete" data-dish="${esc(c.dishId)}" data-choice="theirs">Gelöscht lassen</button>
        </div></section>`;
    }).join('');
  }

  async function resolveFields(dishId) {
    const section = document.querySelector(`.conflict[data-dish="${CSS.escape(dishId)}"]`);
    const choice = {};
    section.querySelectorAll('input[type="radio"]:checked').forEach(r => { choice[r.dataset.field] = r.value; });
    await sync.resolveConflict(dishId, choice);
    afterResolve();
  }

  function afterResolve() {
    KK.toast('Entscheidung gespeichert und wird übertragen.');
    renderConflicts();
    if (!Object.keys(sync.conflicts).length) $('#conflictDialog').close();
    render();
  }

  /* ---------- Ereignisse ---------- */

  document.addEventListener('click', (ev) => {
    const s = ev.target.closest('[data-sync]');
    if (s && !s.disabled) {
      const a = s.dataset.sync;
      if (a === 'login' || a === 'register') {
        ev.preventDefault();
        const { email, password } = credentials();
        run(async () => {
          if (a === 'login') await fb.signIn(email, password);
          else await fb.register(email, password);
        });
      } else if (a === 'reset') {
        const { email } = credentials();
        if (!email) { formError = 'Bitte gib zuerst deine E-Mail-Adresse ein.'; render(); return; }
        run(async () => { await fb.resetPassword(email); KK.toast('E-Mail zum Zurücksetzen des Passworts wurde gesendet.'); });
      } else if (a === 'create') run(createHousehold);
      else if (a === 'connect') run(() => connectExisting(foundHousehold, false));
      else if (a === 'now') { sync.schedule(0); KK.toast('Synchronisierung gestartet …'); }
      else if (a === 'invite') run(createInvite);
      else if (a === 'share-invite') shareInvite();
      else if (a === 'signout') run(signOutNow);
      else if (a === 'export-backup') exportBackup();
      return;
    }
    const el = ev.target.closest('[data-action]');
    if (!el) return;
    if (el.dataset.action === 'open-conflicts') { renderConflicts(); $('#conflictDialog').showModal(); }
    else if (el.dataset.action === 'close-conflicts') $('#conflictDialog').close();
    else if (el.dataset.action === 'resolve-fields') resolveFields(el.dataset.dish).catch(e => KK.fail('Konnte nicht gespeichert werden.', e));
    else if (el.dataset.action === 'resolve-delete') {
      sync.resolveConflict(el.dataset.dish, el.dataset.choice).then(afterResolve).catch(e => KK.fail('Konnte nicht gespeichert werden.', e));
    }
  });

  document.addEventListener('submit', (ev) => {
    if (ev.target.id === 'syncLoginForm') {
      ev.preventDefault();
      const { email, password } = credentials();
      run(() => fb.signIn(email, password));
    } else if (ev.target.id === 'syncJoinForm') {
      ev.preventDefault();
      run(join);
    }
  });

  window.addEventListener('kk-sync-status', () => {
    render();
    if ($('#conflictDialog').open) renderConflicts();
  });
  window.addEventListener('online', () => {
    if (fbState === 'unavailable') { fbState = 'none'; loadFirebase(); }
    sync.schedule(0);
    render();
  });
  window.addEventListener('offline', render);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync.schedule(0);
  });
  // Regelmäßig nachfassen, falls etwas aussteht.
  setInterval(() => { if (sync.pending && navigator.onLine) sync.schedule(0); }, 60 * 1000);

  async function start() {
    try { backupInfo = (await DB.getMeta('backupBeforeSync')) || null; } catch (e) { backupInfo = null; }
    render();
    loadFirebase();
  }

  // app.js lädt seine Daten asynchron; erst danach starten.
  if (KK.ready) start(); else window.addEventListener('kk-ready', start, { once: true });
})();
