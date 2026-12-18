/*
 * Anbindung an Firebase (Authentication + Cloud Firestore).
 * Wird nur geladen, wenn in firebase-config.js eine Konfiguration eingetragen ist.
 *
 * Datenmodell in Firestore:
 *   users/{uid}                              { householdId }
 *   invites/{code}                           { householdId, createdBy, createdAt, expiresAt, usedBy }
 *   households/{hid}                         { createdBy, createdAt, updatedAt, sides[], meats[],
 *                                              suggestion?: { ids[], notes[], createdAt, device } }
 *   households/{hid}/members/{uid}           { role: 'owner'|'member', email, joinedAt, invite? }
 *   households/{hid}/dishes/{dishId}         { name, side, vegetarian, meat, description, note, createdAt, …,
 *                                              deleted, rev, updatedBy, updatedAt }
 *   households/{hid}/cookEvents/{eventId}    { dishId, at, by, device, undone, createdAt, undoneAt?, undoneBy? }
 * Die Zugriffsregeln stehen in firestore.rules.
 */
const SDK_VERSION = '13.5.1';
const SDK = `https://www.gstatic.com/firebasejs/${SDK_VERSION}/`;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne leicht verwechselbare Zeichen
const INVITE_LENGTH = 20;                                     // 20 × 5 Bit = 100 Bit Zufall
const INVITE_VALID_MS = 24 * 60 * 60 * 1000;

function randomString(alphabet, length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length]; // 256 ist durch 32 bzw. 64 teilbar → gleichverteilt
  return out;
}

export function normalizeInviteCode(input) {
  return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatInviteCode(code) {
  return code.match(/.{1,4}/g).join('-');
}

/** Verständliche deutsche Fehlermeldungen. */
export function errorMessage(err) {
  const code = (err && err.code) || '';
  const map = {
    'auth/invalid-credential': 'E-Mail-Adresse oder Passwort ist falsch.',
    'auth/wrong-password': 'E-Mail-Adresse oder Passwort ist falsch.',
    'auth/user-not-found': 'E-Mail-Adresse oder Passwort ist falsch.',
    'auth/invalid-email': 'Bitte gib eine gültige E-Mail-Adresse ein.',
    'auth/missing-password': 'Bitte gib ein Passwort ein.',
    'auth/weak-password': 'Das Passwort ist zu kurz. Bitte mindestens 8 Zeichen verwenden.',
    'auth/email-already-in-use': 'Für diese E-Mail-Adresse gibt es schon ein Konto. Bitte melde dich an.',
    'auth/too-many-requests': 'Zu viele Versuche. Bitte warte einen Moment.',
    'auth/network-request-failed': 'Keine Internetverbindung. Bitte versuche es mit Internet erneut.',
    'auth/operation-not-allowed': 'Die Anmeldung mit E-Mail und Passwort ist im Firebase-Projekt noch nicht aktiviert.',
    'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Die Firebase-Konfiguration ist ungültig (API-Schlüssel).',
    'permission-denied': 'Zugriff verweigert. Prüfe den Einladungscode oder die Datenbankregeln.',
    'unavailable': 'Der Dienst ist gerade nicht erreichbar. Bitte prüfe die Internetverbindung.',
    'not-found': 'Nicht gefunden.'
  };
  if (err && err.kkMessage) return err.kkMessage;
  return map[code] || map[code.replace(/^firestore\//, '')] || ('Fehler: ' + ((err && err.message) || code || 'unbekannt'));
}

function kkError(message, code) {
  return Object.assign(new Error(message), { kkMessage: message, code: code || 'kk' });
}

export async function connect(config) {
  const [appMod, A, F] = await Promise.all([
    import(SDK + 'firebase-app.js'),
    import(SDK + 'firebase-auth.js'),
    import(SDK + 'firebase-firestore.js')
  ]);
  const app = appMod.initializeApp(config);
  // Nur lokale Persistenz, kein Popup/Redirect → zuverlässig in der Home-Bildschirm-App.
  const auth = A.initializeAuth(app, { persistence: [A.indexedDBLocalPersistence, A.browserLocalPersistence] });
  let db;
  try {
    db = F.initializeFirestore(app, {
      ignoreUndefinedProperties: true,
      localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() })
    });
  } catch (e) {
    console.warn('Firestore-Offline-Speicher nicht verfügbar, nutze Arbeitsspeicher.', e);
    db = F.initializeFirestore(app, { ignoreUndefinedProperties: true });
  }
  return new FirebaseSync(A, F, auth, db);
}

class FirebaseSync {
  constructor(A, F, auth, db) {
    this.A = A; this.F = F; this.auth = auth; this.db = db;
  }

  /* ---------- Anmeldung ---------- */

  onAuth(cb) {
    return this.A.onAuthStateChanged(this.auth, (u) => cb(u ? { uid: u.uid, email: u.email } : null));
  }
  signIn(email, password) { return this.A.signInWithEmailAndPassword(this.auth, email.trim(), password); }
  register(email, password) {
    if (String(password).length < 8) return Promise.reject(kkError('Das Passwort ist zu kurz. Bitte mindestens 8 Zeichen verwenden.'));
    return this.A.createUserWithEmailAndPassword(this.auth, email.trim(), password);
  }
  resetPassword(email) { return this.A.sendPasswordResetEmail(this.auth, email.trim()); }
  signOut() { return this.A.signOut(this.auth); }

  /* ---------- gemeinsamer Bereich ---------- */

  ref(...path) { return this.F.doc(this.db, ...path); }

  /** Gemeinsamer Bereich des Nutzers, falls er schon Mitglied ist. */
  async findHousehold(uid) {
    const F = this.F;
    const u = await F.getDoc(this.ref('users', uid));
    if (!u.exists()) return null;
    const hid = u.data().householdId;
    if (!hid) return null;
    try {
      const m = await F.getDoc(this.ref('households', hid, 'members', uid));
      return m.exists() ? hid : null;
    } catch (e) {
      return null;
    }
  }

  /** Erstes Gerät: neuen gemeinsamen Bereich anlegen (der Nutzer wird Eigentümer). */
  async createHousehold(uid, email, sides, meats) {
    const F = this.F;
    const hid = randomString('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', 20);
    const b = F.writeBatch(this.db);
    b.set(this.ref('households', hid), {
      createdBy: uid, createdAt: F.serverTimestamp(), updatedAt: F.serverTimestamp(),
      sides: sides.slice(), meats: meats.slice()
    });
    b.set(this.ref('households', hid, 'members', uid), { role: 'owner', email: email || '', joinedAt: F.serverTimestamp() });
    b.set(this.ref('users', uid), { householdId: hid, updatedAt: F.serverTimestamp() });
    await b.commit();
    return hid;
  }

  /** Einmaliger Einladungscode, 24 Stunden gültig. */
  async createInvite(hid, uid) {
    const F = this.F;
    const code = randomString(INVITE_ALPHABET, INVITE_LENGTH);
    const expires = Date.now() + INVITE_VALID_MS;
    await F.setDoc(this.ref('invites', code), {
      householdId: hid, createdBy: uid, createdAt: F.serverTimestamp(),
      expiresAt: F.Timestamp.fromMillis(expires), usedBy: null
    });
    return { code, expiresAt: new Date(expires) };
  }

  /** Zweites Gerät: mit Einladungscode beitreten. */
  async joinWithCode(input, uid, email) {
    const F = this.F;
    const code = normalizeInviteCode(input);
    if (code.length !== INVITE_LENGTH) throw kkError(`Der Einladungscode muss ${INVITE_LENGTH} Zeichen haben.`);
    const snap = await F.getDoc(this.ref('invites', code));
    if (!snap.exists()) throw kkError('Dieser Einladungscode ist ungültig.');
    const inv = snap.data();
    if (inv.usedBy && inv.usedBy !== uid) throw kkError('Dieser Einladungscode wurde bereits verwendet. Bitte lass dir einen neuen erstellen.');
    if (inv.expiresAt && inv.expiresAt.toMillis() < Date.now()) throw kkError('Dieser Einladungscode ist abgelaufen. Bitte lass dir einen neuen erstellen.');
    const hid = inv.householdId;
    if (inv.usedBy === uid) return hid; // schon beigetreten (Wiederholung)
    const b = F.writeBatch(this.db);
    b.set(this.ref('households', hid, 'members', uid), { role: 'member', email: email || '', joinedAt: F.serverTimestamp(), invite: code });
    b.update(this.ref('invites', code), { usedBy: uid, usedAt: F.serverTimestamp() });
    b.set(this.ref('users', uid), { householdId: hid, updatedAt: F.serverTimestamp() });
    await b.commit();
    return hid;
  }

  /** Mitglieder des gemeinsamen Bereichs live beobachten (für die Anzeige „Verbundene Konten“). */
  watchMembers(hid, cb) {
    const F = this.F;
    return F.onSnapshot(F.collection(this.db, 'households', hid, 'members'), (snap) => {
      const list = snap.docs.map(d => {
        const m = d.data();
        return { uid: d.id, email: m.email || '', role: m.role || 'member', joinedAt: m.joinedAt ? m.joinedAt.toDate() : null };
      });
      list.sort((a, b) => (a.role === 'owner' ? -1 : 0) - (b.role === 'owner' ? -1 : 0) || ((a.joinedAt || 0) - (b.joinedAt || 0)));
      cb(list);
    }, () => cb(null));
  }

  /* ---------- Backend für SyncCore.Engine ---------- */

  backend(hid, uid) {
    const F = this.F;
    const db = this.db;
    const hh = this.ref('households', hid);
    const dishRef = (id) => this.ref('households', hid, 'dishes', id);
    const eventRef = (id) => this.ref('households', hid, 'cookEvents', id);

    const fromDish = (data) => {
      const { deleted, rev, updatedAt, updatedBy, ...rest } = data; // eslint-disable-line no-unused-vars
      return { data: rest, deleted: !!deleted, rev: rev || 0 };
    };
    const toDish = (w) => ({ ...w.data, deleted: !!w.deleted, rev: w.rev, updatedBy: uid, updatedAt: F.serverTimestamp() });
    const fromEvent = (d) => ({ dishId: d.dishId, at: d.at, undone: !!d.undone, by: d.by, device: d.device });

    return {
      dishTransaction(dishId, fn) {
        return F.runTransaction(db, async (tx) => {
          const snap = await tx.get(dishRef(dishId));
          const server = snap.exists() ? fromDish(snap.data()) : null;
          const result = fn(server);
          if (result.write) tx.set(dishRef(dishId), toDish(result.write));
          return { server, result };
        });
      },

      async commitBatch(ops) {
        const b = F.writeBatch(db);
        for (const op of ops) {
          if (op.kind === 'event-create') {
            const e = op.event;
            b.set(eventRef(e.id), { dishId: e.dishId, at: e.at, by: uid, device: e.device || '', undone: false, createdAt: F.serverTimestamp() });
          } else if (op.kind === 'event-undo') {
            b.update(eventRef(op.eventId), { undone: true, undoneAt: F.serverTimestamp(), undoneBy: uid });
          } else if (op.kind === 'cat') {
            const key = op.cat === 'side' ? 'sides' : 'meats';
            b.update(hh, { [key]: op.action === 'add' ? F.arrayUnion(op.value) : F.arrayRemove(op.value), updatedAt: F.serverTimestamp() });
          } else if (op.kind === 'suggestion') {
            b.update(hh, { suggestion: op.suggestion, updatedAt: F.serverTimestamp() });
          }
        }
        await b.commit();
      },

      subscribe(h) {
        const opts = { includeMetadataChanges: true };
        const unsubs = [
          F.onSnapshot(F.collection(db, 'households', hid, 'dishes'), opts, (snap) => {
            const changes = snap.docChanges().map(c => ({ id: c.doc.id, doc: c.type === 'removed' ? null : fromDish(c.doc.data()) }));
            h.onDishes(changes, snap.metadata.fromCache);
          }, h.onError),
          F.onSnapshot(F.collection(db, 'households', hid, 'cookEvents'), opts, (snap) => {
            const changes = snap.docChanges().filter(c => c.type !== 'removed').map(c => ({ id: c.doc.id, ev: fromEvent(c.doc.data()) }));
            h.onEvents(changes, snap.metadata.fromCache);
          }, h.onError),
          F.onSnapshot(hh, opts, (snap) => {
            h.onHousehold(snap.exists() ? snap.data() : null, snap.metadata.fromCache);
          }, h.onError)
        ];
        return () => unsubs.forEach(u => u());
      }
    };
  }
}
