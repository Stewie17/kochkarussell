/*
 * SyncCore: Synchronisierung zwischen mehreren Geräten – unabhängig vom konkreten Dienst.
 *
 * Grundidee
 * - Die App arbeitet weiter mit ihren lokalen Daten (IndexedDB). Jede lokale Änderung wird
 *   zusätzlich als "Operation" in eine Warteschlange (outbox) geschrieben.
 * - Für jedes Gericht merkt sich das Gerät den letzten bekannten Server-Stand ("shadow").
 *   Eine Operation speichert pro geändertem Feld den Ausgangswert ("base").
 * - Beim Übertragen wird Feld für Feld verglichen (in einer Transaktion):
 *     Server == Ausgangswert  → eigene Änderung übernehmen
 *     Server == eigener Wert  → nichts zu tun
 *     sonst                   → Konflikt (beide Seiten haben das Feld verschieden geändert)
 *   Änderungen an verschiedenen Feldern werden so automatisch zusammengeführt.
 * - Koch-Markierungen sind einzelne Ereignisse mit fester ID. "Rückgängig" setzt undone = true.
 * - Gerichte werden nie hart gelöscht, sondern mit deleted = true markiert (Grabstein).
 * - Der ausgeloste Vorschlag (die Gerichte auf der Startseite) liegt einmal für alle Geräte im
 *   gemeinsamen Bereich. Es gilt der zuletzt ausgeloste (createdAt), damit alle dasselbe sehen.
 *
 * Das Backend (z. B. Firebase) muss bereitstellen:
 *   dishTransaction(dishId, fn) → Promise<{ server, result }>
 *       liest den Server-Stand, ruft fn(server) auf und schreibt result.write (falls gesetzt)
 *   commitBatch(ops)            → schreibt Ereignis-, Kategorie- und Vorschlags-Operationen gemeinsam
 *   subscribe(handlers)         → meldet Änderungen: onDishes, onEvents, onHousehold, onError
 */
(function (global) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const PUSH_TIMEOUT = 25000;
  const BATCH_SIZE = 300;
  const FALLBACK = 'Sonstiges';
  const LOCAL_ONLY_FIELDS = new Set(['id', 'cookLog']);

  /* ---------- reine Hilfsfunktionen (gut testbar) ---------- */

  /** Vergleich unabhängig von der Reihenfolge der Schlüssel; undefined gilt wie null. */
  function stable(v) {
    if (v === undefined || v === null) return 'null';
    if (typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  }
  const eq = (a, b) => stable(a) === stable(b);

  /** Die synchronisierten Felder eines lokalen Gerichts (alles außer id und cookLog). */
  function fieldsOf(dish) {
    const out = {};
    for (const k of Object.keys(dish || {})) if (!LOCAL_ONLY_FIELDS.has(k)) out[k] = dish[k];
    return out;
  }

  function serverValue(shadow, field) {
    if (!shadow) return undefined;
    return field === 'deleted' ? !!shadow.deleted : shadow.data[field];
  }

  /** Trägt eine Feldänderung in eine Operation ein (Ausgangswert nur beim ersten Mal merken). */
  function setChange(op, field, value, shadow) {
    if (!(field in op.changes)) op.base[field] = serverValue(shadow, field);
    op.changes[field] = value;
    if (!op.create && eq(op.base[field], value)) {
      delete op.changes[field];
      delete op.base[field];
    }
  }

  /** Elemente von a, die (mit Vielfachheit) nicht in b vorkommen. */
  function multisetMinus(a, b) {
    const rest = b.slice();
    const out = [];
    for (const x of a) {
      const i = rest.indexOf(x);
      if (i === -1) out.push(x); else rest.splice(i, 1);
    }
    return out;
  }

  const MAX_SUGGESTION = 20;

  /** Vorschlag in die Form bringen, die im gemeinsamen Bereich gespeichert wird. */
  function cleanSuggestion(s, deviceId) {
    const out = {
      ids: (s && Array.isArray(s.ids) ? s.ids : []).slice(0, MAX_SUGGESTION).map(String),
      notes: (s && Array.isArray(s.notes) ? s.notes : []).slice(0, MAX_SUGGESTION)
        .map(n => ({ type: String((n && n.type) || ''), text: String((n && n.text) || '').slice(0, 1000) })),
      createdAt: String((s && s.createdAt) || new Date().toISOString())
    };
    if (deviceId) out.device = String(deviceId);
    return out;
  }

  /** Gleicher Vorschlag? (das Feld device zählt nicht) */
  function sameSuggestion(a, b) {
    if (!a || !b) return !a && !b;
    return a.createdAt === b.createdAt && eq(a.ids, b.ids) && eq(a.notes, b.notes);
  }

  /**
   * Kern der Konflikterkennung. Läuft innerhalb der Server-Transaktion.
   * @param server  { data, deleted, rev } oder null (gibt es auf dem Server noch nicht)
   * @param op      Operation aus der Warteschlange
   * @returns { write: {data, deleted, rev} | null, applied: string[], conflict: object | null }
   */
  function mergeDish(server, op) {
    const res = { write: null, applied: [], conflict: null };
    const mineDeleted = 'deleted' in op.changes ? op.changes.deleted : undefined;

    if (!server) {
      if (mineDeleted === true) return res; // nie übertragen und schon wieder gelöscht
      res.write = { data: { ...op.full }, deleted: false, rev: 1 };
      res.applied = Object.keys(op.changes);
      return res;
    }

    // Hier gelöscht …
    if (mineDeleted === true) {
      if (server.deleted) { res.applied = ['deleted']; return res; }
      if (server.rev === op.baseRev) {
        res.write = { data: { ...server.data }, deleted: true, rev: server.rev + 1 };
        res.applied = ['deleted'];
      } else {
        // … aber auf dem anderen Gerät inzwischen geändert.
        res.conflict = { type: 'delete-edit', theirs: { ...server.data } };
      }
      return res;
    }

    // Auf dem anderen Gerät gelöscht, hier geändert (und nicht ausdrücklich wiederhergestellt).
    if (server.deleted && mineDeleted !== false) {
      res.conflict = { type: 'edit-delete', mineFull: { ...op.full } };
      return res;
    }

    const apply = {};
    const fields = {};
    for (const f of Object.keys(op.changes)) {
      if (f === 'deleted') continue;
      const s = server.data[f];
      const m = op.changes[f];
      const b = op.base[f];
      if (eq(s, m)) { res.applied.push(f); continue; }
      if (op.create || eq(s, b)) { apply[f] = m; res.applied.push(f); continue; }
      fields[f] = { base: b, mine: m, theirs: s };
    }
    // Ein Gerät, das ein auf dem Server vorhandenes Gericht "neu anlegt" (z. B. Wiederholung
    // nach Verbindungsabbruch), hat keinen Ausgangswert – dort gelten abweichende Werte als Konflikt.
    if (op.create) {
      for (const f of Object.keys(apply)) {
        if (server.data[f] !== undefined && !eq(server.data[f], apply[f]) && op.base[f] === undefined && server.rev > 1) {
          fields[f] = { base: undefined, mine: apply[f], theirs: server.data[f] };
          delete apply[f];
          res.applied = res.applied.filter(x => x !== f);
        }
      }
    }
    const restore = mineDeleted === false && server.deleted;
    if (restore) res.applied.push('deleted');
    if (Object.keys(apply).length || restore) {
      res.write = { data: { ...server.data, ...apply }, deleted: false, rev: server.rev + 1 };
    }
    if (Object.keys(fields).length) res.conflict = { type: 'fields', fields };
    return res;
  }

  /** Lokale Ansicht eines Gerichts = Server-Stand + offene Konfliktauswahl + ausstehende Änderungen. */
  function overlay(id, shadow, op, conflict, cookLog) {
    let data = shadow ? { ...shadow.data } : {};
    let deleted = shadow ? !!shadow.deleted : true;
    if (conflict) {
      if (conflict.type === 'fields') {
        for (const [f, c] of Object.entries(conflict.fields)) data[f] = c.mine;
      } else if (conflict.type === 'edit-delete') {
        data = { ...conflict.mineFull };
        deleted = false;
      } else if (conflict.type === 'delete-edit') {
        deleted = true;
      }
    }
    if (op) {
      if (!shadow && op.full) { data = { ...op.full }; deleted = false; }
      for (const [f, v] of Object.entries(op.changes)) {
        if (f === 'deleted') deleted = v; else data[f] = v;
      }
    }
    if (deleted) return null;
    return { ...data, id, cookLog };
  }

  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('Zeitüberschreitung'), { code: 'timeout' })), ms); })
    ]).finally(() => clearTimeout(timer));
  }

  /** Fehler, bei denen eine Wiederholung nichts ändert (Operation wird verworfen). */
  function isPermanent(err) {
    const c = err && err.code ? String(err.code).replace(/^firestore\//, '') : '';
    return ['permission-denied', 'not-found', 'invalid-argument', 'failed-precondition', 'already-exists'].includes(c);
  }

  function uid() {
    if (global.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }

  /* ---------- Engine ---------- */

  class Engine {
    /**
     * @param store  lokaler Speicher (siehe DB.syncStore)
     * @param hooks  { onLocalChange(), onStatus(status) }
     */
    constructor(store, hooks = {}) {
      this.store = store;
      this.hooks = hooks;
      this.meta = null;          // { householdId, uid, email, deviceId, lastSyncAt, seq }
      this.conflicts = {};       // dishId → Konflikt
      this.backend = null;
      this.unsubscribe = null;
      this.pushing = false;
      this.again = false;
      this.timer = null;
      this.connected = false;
      this.pending = 0;
      this.error = null;
      this.authProblem = false;
      this.queue = Promise.resolve(); // lokale Aufzeichnungen nacheinander ausführen
    }

    get active() { return !!(this.meta && this.meta.householdId); }

    async load() {
      this.meta = (await this.store.getMeta('sync')) || null;
      this.conflicts = (await this.store.getMeta('conflicts')) || {};
      this.pending = await this.store.countOps();
      this.emit();
    }

    status() {
      const online = typeof navigator === 'undefined' ? true : navigator.onLine;
      return {
        active: this.active,
        attached: !!this.backend,
        email: this.meta ? this.meta.email : null,
        householdId: this.meta ? this.meta.householdId : null,
        online,
        connected: online && this.connected,
        pending: this.pending,
        conflicts: Object.keys(this.conflicts).length,
        lastSyncAt: this.meta ? this.meta.lastSyncAt : null,
        syncing: this.pushing,
        error: this.error,
        authProblem: this.authProblem
      };
    }

    emit() { if (this.hooks.onStatus) this.hooks.onStatus(this.status()); }
    localChanged() { if (this.hooks.onLocalChange) this.hooks.onLocalChange(); }

    async saveMeta() { await this.store.setMeta('sync', this.meta); }
    async saveConflicts() { await this.store.setMeta('conflicts', this.conflicts); }

    nextSeq() {
      this.meta.seq = (this.meta.seq || 0) + 1;
      return this.meta.seq;
    }

    /** Hintereinander ausführen, damit sich lokale Aufzeichnungen nicht überholen. */
    serial(fn) {
      const run = this.queue.then(fn, fn);
      this.queue = run.catch(() => {});
      return run;
    }

    async refreshPending() {
      this.pending = await this.store.countOps();
      this.emit();
    }

    /* ----- Ein- und Ausschalten ----- */

    async activate({ householdId, uid: userId, email }) {
      const deviceId = (this.meta && this.meta.deviceId) || uid();
      this.meta = { householdId, uid: userId, email, deviceId, lastSyncAt: null, seq: 0 };
      this.conflicts = {};
      await this.saveMeta();
      await this.saveConflicts();
      this.emit();
    }

    /** Synchronisierung beenden. Die lokalen Gerichte bleiben als eigenständige Sammlung erhalten. */
    async deactivate() {
      this.detach();
      this.meta = null;
      this.conflicts = {};
      await this.store.setMeta('sync', null);
      await this.store.setMeta('conflicts', {});
      await this.store.clearSync();
      await this.refreshPending();
    }

    attach(backend) {
      this.detach();
      this.backend = backend;
      this.authProblem = false;
      this.unsubscribe = backend.subscribe({
        onDishes: (changes, fromCache) => this.serial(() => this.onDishes(changes, fromCache)),
        onEvents: (changes, fromCache) => this.serial(() => this.onEvents(changes, fromCache)),
        onHousehold: (data, fromCache) => this.serial(() => this.onHousehold(data, fromCache)),
        onError: (err) => { this.error = describe(err); this.connected = false; this.emit(); }
      });
      this.schedule(0);
      this.emit();
    }

    detach() {
      if (this.unsubscribe) { try { this.unsubscribe(); } catch (e) { /* ignorieren */ } }
      this.unsubscribe = null;
      this.backend = null;
      this.connected = false;
    }

    /* ----- lokale Änderungen aufzeichnen ----- */

    /** Ein Gericht wurde angelegt (prev = null) oder geändert. */
    recordDish(prev, next) {
      if (!this.active) return Promise.resolve();
      return this.serial(() => this._recordDish(prev, next));
    }

    async _recordDish(prev, next) {
      const id = next.id;
      const shadow = await this.store.getShadow(id);
      let op = await this.store.getOp('dish:' + id);
      if (!op) {
        op = { id: 'dish:' + id, kind: 'dish', dishId: id, seq: this.nextSeq(), v: 0,
          create: !shadow, changes: {}, base: {}, baseRev: shadow ? shadow.rev : 0 };
      }
      const pf = prev ? fieldsOf(prev) : null;
      const nf = fieldsOf(next);
      const keys = new Set([...Object.keys(pf || {}), ...Object.keys(nf)]);
      const changed = [];
      for (const k of keys) {
        if (!pf || !eq(pf[k], nf[k])) { setChange(op, k, nf[k], shadow); changed.push(k); }
      }
      // (Wieder-)Anlegen: ein ausstehender oder auf dem Server vorhandener Lösch-Vermerk wird aufgehoben.
      if (!pf && shadow) setChange(op, 'deleted', false, shadow);
      op.full = nf;
      op.v++;
      await this.saveOp(op);

      // Wer ein Konfliktfeld erneut bearbeitet, hat sich damit für den neuen Wert entschieden.
      const c = this.conflicts[id];
      if (c && c.type === 'fields') {
        for (const k of changed) delete c.fields[k];
        if (!Object.keys(c.fields).length) delete this.conflicts[id];
        await this.saveConflicts();
      }

      // Vergleichsbasis sind die lokal bekannten Koch-Ereignisse (nicht prev.cookLog),
      // so entstehen auch beim Wiederherstellen oder Importieren keine doppelten Ereignisse.
      const known = (await this.store.eventsByDish(id)).filter(e => !e.undone).map(e => e.at);
      await this._recordCookLog(id, known, next.cookLog || []);
      await this.saveMeta();
      await this.refreshPending();
      this.schedule();
    }

    async _recordCookLog(dishId, prevLog, nextLog) {
      for (const at of multisetMinus(nextLog, prevLog)) {
        const ev = { id: uid(), dishId, at, undone: false, by: this.meta.uid, device: this.meta.deviceId };
        await this.store.putEvent(ev);
        await this.store.putOp({ id: 'evc:' + ev.id, kind: 'event-create', seq: this.nextSeq(), event: ev });
      }
      for (const at of multisetMinus(prevLog, nextLog)) {
        const candidates = (await this.store.eventsByDish(dishId)).filter(e => !e.undone && e.at === at);
        const ev = candidates[candidates.length - 1];
        if (!ev) continue;
        const pendingCreate = await this.store.getOp('evc:' + ev.id);
        if (pendingCreate) {
          // Noch nie übertragen: einfach verwerfen.
          await this.store.deleteOp(pendingCreate.id);
          await this.store.deleteEvent(ev.id);
        } else {
          ev.undone = true;
          await this.store.putEvent(ev);
          await this.store.putOp({ id: 'evu:' + ev.id, kind: 'event-undo', seq: this.nextSeq(), eventId: ev.id });
        }
      }
    }

    /** Ein Gericht wurde gelöscht. */
    recordDelete(dish) {
      if (!this.active) return Promise.resolve();
      return this.serial(async () => {
        const id = dish.id;
        const shadow = await this.store.getShadow(id);
        let op = await this.store.getOp('dish:' + id);
        if (!shadow) {
          // Nie übertragen: alles Ausstehende zu diesem Gericht verwerfen.
          if (op) await this.store.deleteOp(op.id);
          for (const ev of await this.store.eventsByDish(id)) {
            const pc = await this.store.getOp('evc:' + ev.id);
            if (pc) { await this.store.deleteOp(pc.id); await this.store.deleteEvent(ev.id); }
          }
        } else {
          if (!op) {
            op = { id: 'dish:' + id, kind: 'dish', dishId: id, seq: this.nextSeq(), v: 0,
              create: false, changes: {}, base: {}, baseRev: shadow.rev };
          }
          setChange(op, 'deleted', true, shadow);
          op.full = fieldsOf(dish);
          op.v++;
          await this.saveOp(op);
        }
        if (this.conflicts[id]) { delete this.conflicts[id]; await this.saveConflicts(); }
        await this.saveMeta();
        await this.refreshPending();
        this.schedule();
      });
    }

    /** Eine Kategorie (Beilage/Fleischart) wurde hinzugefügt oder gelöscht. */
    recordCat(cat, action, value) {
      if (!this.active) return Promise.resolve();
      return this.serial(async () => {
        const id = 'cat:' + cat + ':' + value;
        const existing = await this.store.getOp(id);
        if (existing && existing.action !== action) await this.store.deleteOp(id);
        else await this.store.putOp({ id, kind: 'cat', cat, action, value, seq: this.nextSeq() });
        await this.saveMeta();
        await this.refreshPending();
        this.schedule();
      });
    }

    /**
     * Ein neuer Vorschlag wurde ausgelost (oder durch Import/Zurücksetzen verworfen: s = null).
     * Es gibt immer nur eine ausstehende Vorschlags-Operation; eine neuere ersetzt die ältere.
     */
    recordSuggestion(s) {
      if (!this.active) return Promise.resolve();
      return this.serial(async () => {
        const value = cleanSuggestion(s || { createdAt: new Date().toISOString() }, this.meta.deviceId);
        await this.store.putOp({ id: 'suggestion', kind: 'suggestion', seq: this.nextSeq(), suggestion: value });
        await this.saveMeta();
        await this.refreshPending();
        this.schedule();
      });
    }

    async saveOp(op) {
      if (op.kind === 'dish' && !op.create && Object.keys(op.changes).length === 0) {
        await this.store.deleteOp(op.id);
      } else {
        await this.store.putOp(op);
      }
    }

    /** Erstes Gerät: die vorhandene lokale Sammlung vollständig in den gemeinsamen Bereich übernehmen. */
    async seedFromLocal(dishes) {
      for (const d of dishes) await this.recordDish(null, d);
    }

    /** Beitretendes Gerät: lokale Sammlung durch die gemeinsame ersetzen (vorher sichern!). */
    async resetLocalForJoin() {
      await this.store.clearSync();
      await this.store.clearDishes();
      await this.refreshPending();
    }

    /* ----- Übertragen ----- */

    schedule(delay = 800) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => { this.push(); }, delay);
    }

    async push() {
      if (!this.backend || !this.active) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) { this.emit(); return; }
      if (this.pushing) { this.again = true; return; }
      this.pushing = true;
      this.again = false;
      this.emit();
      try {
        const ops = (await this.store.allOps()).sort((a, b) => a.seq - b.seq);
        let batch = [];
        const flush = async () => {
          if (!batch.length) return;
          await this.pushBatch(batch);
          batch = [];
        };
        for (const op of ops) {
          if (op.kind === 'dish') {
            await flush();
            await this.pushDish(op);
          } else {
            batch.push(op);
            if (batch.length >= BATCH_SIZE) await flush();
          }
        }
        await flush();
        this.error = null;
        await this.refreshPending();
        if (this.pending === 0 && this.connected) await this.markSynced();
      } catch (err) {
        this.error = describe(err);
        if (err && (err.code === 'unauthenticated' || err.code === 'permission-denied')) this.authProblem = true;
      } finally {
        this.pushing = false;
        await this.refreshPending();
        if (this.again || (this.pending > 0 && !this.error)) this.schedule(this.again ? 300 : 5000);
        else if (this.pending > 0 && !this.authProblem) this.schedule(20000); // nach Fehler später erneut
      }
    }

    async pushBatch(ops) {
      try {
        await withTimeout(this.backend.commitBatch(ops), PUSH_TIMEOUT);
        await this.removeSent(ops);
      } catch (err) {
        if (!isPermanent(err)) throw err;
        // Einzeln versuchen; was dauerhaft abgelehnt wird (z. B. bereits vorhanden), verwerfen.
        for (const op of ops) {
          try {
            await withTimeout(this.backend.commitBatch([op]), PUSH_TIMEOUT);
          } catch (e2) {
            if (!isPermanent(e2)) throw e2;
            if (typeof console !== 'undefined') console.warn('Synchronisierung: Änderung verworfen', op, e2);
          }
          await this.removeSent([op]);
        }
      }
    }

    /** Übertragene Operationen entfernen – außer sie wurden inzwischen durch neuere ersetzt. */
    removeSent(ops) {
      return this.serial(async () => {
        for (const op of ops) {
          const cur = await this.store.getOp(op.id);
          if (cur && cur.seq === op.seq) await this.store.deleteOp(op.id);
        }
      });
    }

    async pushDish(op) {
      const { server, result } = await withTimeout(
        this.backend.dishTransaction(op.dishId, (srv) => mergeDish(srv, op)), PUSH_TIMEOUT);
      const id = op.dishId;
      const shadow = result.write ? { id, ...result.write } : (server ? { id, ...server } : null);
      if (shadow) await this.store.putShadow(shadow);

      // Während der Übertragung kann der Nutzer weiter bearbeitet haben.
      await this.serial(async () => {
        const cur = await this.store.getOp(op.id);
        if (cur) {
          if (cur.v === op.v) {
            await this.store.deleteOp(op.id);
          } else {
            const handled = new Set(result.applied.concat(result.conflict && result.conflict.fields ? Object.keys(result.conflict.fields) : []));
            for (const f of handled) {
              if (!(f in cur.changes)) continue;
              if (eq(cur.changes[f], op.changes[f])) { delete cur.changes[f]; delete cur.base[f]; }
              else cur.base[f] = serverValue(shadow, f);
            }
            cur.create = !shadow;
            cur.baseRev = shadow ? shadow.rev : 0;
            await this.saveOp(cur);
          }
        }
        if (result.conflict) {
          const name = (result.conflict.mineFull && result.conflict.mineFull.name) ||
            (op.full && op.full.name) || (shadow && shadow.data.name) || '';
          this.conflicts[id] = { ...result.conflict, dishId: id, name, at: new Date().toISOString() };
          await this.saveConflicts();
        }
        await this.refreshLocalDish(id);
      });
      this.localChanged();
    }

    async markSynced() {
      this.meta.lastSyncAt = new Date().toISOString();
      await this.saveMeta();
      this.emit();
    }

    /* ----- Änderungen vom Server übernehmen ----- */

    async refreshLocalDish(id) {
      const shadow = await this.store.getShadow(id);
      const op = await this.store.getOp('dish:' + id);
      const conflict = this.conflicts[id];
      const cookLog = (await this.store.eventsByDish(id)).filter(e => !e.undone).map(e => e.at).sort();
      const view = overlay(id, shadow, op, conflict, cookLog);
      if (view) await this.store.putDish(view);
      else await this.store.deleteDish(id);
    }

    async onDishes(changes, fromCache) {
      for (const c of changes) {
        if (c.doc) await this.store.putShadow({ id: c.id, ...c.doc });
        else await this.store.deleteShadow(c.id);
        // Konflikt "dort gelöscht" erledigt sich, wenn das Gericht drüben wiederhergestellt wurde.
        const conf = this.conflicts[c.id];
        if (conf && conf.type === 'edit-delete' && c.doc && !c.doc.deleted) {
          delete this.conflicts[c.id];
          await this.saveConflicts();
        }
        await this.refreshLocalDish(c.id);
      }
      await this.serverContact(fromCache);
      if (changes.length) this.localChanged();
    }

    async onEvents(changes, fromCache) {
      const dishes = new Set();
      for (const c of changes) {
        if (!c.ev) continue;
        const pendingUndo = await this.store.getOp('evu:' + c.id);
        await this.store.putEvent({ ...c.ev, id: c.id, undone: !!c.ev.undone || !!pendingUndo });
        dishes.add(c.ev.dishId);
      }
      for (const d of dishes) await this.refreshLocalDish(d);
      await this.serverContact(fromCache);
      if (changes.length) this.localChanged();
    }

    async onHousehold(data, fromCache) {
      if (data) {
        const ops = (await this.store.allOps()).filter(o => o.kind === 'cat');
        for (const [cat, key] of [['side', 'sides'], ['meat', 'meats']]) {
          let list = Array.isArray(data[key]) ? data[key].slice() : [];
          for (const o of ops.filter(x => x.cat === cat)) {
            if (o.action === 'add' && !list.includes(o.value)) list.push(o.value);
            if (o.action === 'remove') list = list.filter(v => v !== o.value);
          }
          list = list.filter(v => v !== FALLBACK);
          list.push(FALLBACK);
          await this.store.setMeta(key, list);
        }
        await this.applyServerSuggestion(data.suggestion || null, fromCache);
        this.localChanged();
      }
      await this.serverContact(fromCache);
    }

    /** Vorschlag aus dem gemeinsamen Bereich übernehmen; der zuletzt ausgeloste gewinnt. */
    async applyServerSuggestion(srv, fromCache) {
      const op = await this.store.getOp('suggestion');
      const local = (await this.store.getMeta('suggestion')) || null;
      if (op) {
        // Eigener, neuerer Vorschlag wartet noch auf die Übertragung.
        if (!srv || !(String(srv.createdAt) > String(op.suggestion.createdAt))) return;
        await this.store.deleteOp(op.id);
        await this.refreshPending();
      } else if (!srv) {
        // Bereich hat noch keinen Vorschlag (z. B. ältere Version): den eigenen einmal hochladen.
        if (!fromCache && local && Array.isArray(local.ids) && local.ids.length) {
          await this.store.putOp({ id: 'suggestion', kind: 'suggestion', seq: this.nextSeq(),
            suggestion: cleanSuggestion(local, this.meta.deviceId) });
          await this.saveMeta();
          await this.refreshPending();
          this.schedule();
        }
        return;
      }
      if (sameSuggestion(local, srv)) return;
      const value = cleanSuggestion(srv, srv.device);
      await this.store.setMeta('suggestion', value);
      if (this.hooks.onSuggestion) this.hooks.onSuggestion(value, !!srv.device && srv.device !== this.meta.deviceId);
    }

    async serverContact(fromCache) {
      const was = this.connected;
      this.connected = !fromCache;
      if (this.connected && this.pending === 0 && !this.pushing) await this.markSynced();
      if (was !== this.connected) this.emit();
      if (this.connected && this.pending > 0) this.schedule(300);
    }

    /* ----- Konflikte lösen ----- */

    /**
     * @param dishId
     * @param choice  bei Feldkonflikten: { feld: 'mine' | 'theirs', … }
     *                bei Lösch-Konflikten: 'mine' | 'theirs'
     */
    resolveConflict(dishId, choice) {
      return this.serial(async () => {
        const c = this.conflicts[dishId];
        if (!c) return;
        const shadow = await this.store.getShadow(dishId);
        let op = await this.store.getOp('dish:' + dishId);
        const newOp = () => ({ id: 'dish:' + dishId, kind: 'dish', dishId, seq: this.nextSeq(), v: 0,
          create: !shadow, changes: {}, base: {}, baseRev: shadow ? shadow.rev : 0 });

        if (c.type === 'fields') {
          for (const [f, info] of Object.entries(c.fields)) {
            if (choice[f] === 'mine') {
              op = op || newOp();
              // Ausgangswert ist jetzt der Server-Stand → wird beim nächsten Übertragen übernommen.
              if (!(f in op.changes)) op.base[f] = serverValue(shadow, f);
              op.changes[f] = info.mine;
            }
          }
          if (op) {
            const local = await this.store.getDish(dishId);
            op.full = { ...(shadow ? shadow.data : {}), ...(local ? fieldsOf(local) : {}), ...op.changes };
          }
        } else if (c.type === 'delete-edit' && choice === 'mine') {
          op = op || newOp();
          op.baseRev = shadow ? shadow.rev : 0;
          op.base.deleted = false;
          op.changes.deleted = true;
        } else if (c.type === 'edit-delete' && choice === 'mine') {
          op = op || newOp();
          for (const [f, v] of Object.entries(c.mineFull)) {
            op.base[f] = serverValue(shadow, f);
            op.changes[f] = v;
          }
          op.base.deleted = true;
          op.changes.deleted = false;
          op.full = { ...c.mineFull };
        }
        if (op) { op.v++; await this.saveOp(op); }
        delete this.conflicts[dishId];
        await this.saveConflicts();
        await this.saveMeta();
        await this.refreshLocalDish(dishId);
        await this.refreshPending();
        this.schedule(200);
        this.localChanged();
      });
    }
  }

  function describe(err) {
    if (!err) return null;
    const code = err.code ? String(err.code).replace(/^firestore\//, '') : '';
    const map = {
      'timeout': 'Der Server hat nicht rechtzeitig geantwortet. Neuer Versuch folgt.',
      'unavailable': 'Der Synchronisierungsdienst ist gerade nicht erreichbar. Neuer Versuch folgt.',
      'permission-denied': 'Keine Berechtigung für den gemeinsamen Bereich. Bitte melde dich erneut an.',
      'unauthenticated': 'Bitte melde dich erneut an.',
      'resource-exhausted': 'Das kostenlose Tageskontingent ist aufgebraucht. Morgen geht es weiter.',
      'aborted': 'Gleichzeitige Änderung erkannt. Neuer Versuch folgt.',
      'failed-precondition': 'Der Synchronisierungsdienst ist nicht vollständig eingerichtet.'
    };
    return map[code] || ('Synchronisierungsfehler: ' + (err.message || code || 'unbekannt'));
  }

  global.SyncCore = { Engine, mergeDish, overlay, fieldsOf, eq, multisetMinus, cleanSuggestion, sameSuggestion, describe, DAY_MS };
})(typeof window !== 'undefined' ? window : globalThis);
