/*
 * Planner: Auslosung der Wochengerichte und Gewichtung.
 * Reine Logik ohne Zugriff auf DOM oder Datenbank, damit sie leicht testbar bleibt.
 */
(function (global) {
  'use strict';

  const TARGET = 4;            // Anzahl Gerichte pro Vorschlag, wenn nichts anderes gewählt ist
  const TARGET_MIN = 1;        // einstellbar von …
  const TARGET_MAX = 7;        // … bis (eine ganze Woche)
  const ATTEMPTS = 60;         // Versuche, um möglichst viele verschiedene Beilagen zu finden
  const RECENCY_DAYS = 28;     // ab so vielen Tagen gilt ein Gericht als "lange nicht gekocht"
  const DAY = 24 * 60 * 60 * 1000;

  /** Koch-Statistik eines Gerichts aus seinem Koch-Protokoll. */
  function stats(dish) {
    const log = Array.isArray(dish.cookLog) ? dish.cookLog : [];
    let last = null;
    for (const iso of log) {
      const t = Date.parse(iso);
      if (!Number.isNaN(t) && (last === null || t > last)) last = t;
    }
    return { count: log.length, last: last === null ? null : new Date(last) };
  }

  /**
   * Gewicht für die Zufallsauswahl. Höher = wahrscheinlicher.
   * - Häufigkeit: relativ zum am seltensten gekochten Gericht (1, 1/2, 1/3, …)
   * - Zuletzt gekocht: heute gekocht → 0,25; nach 4 Wochen wieder volles Gewicht
   * - Gerichte aus dem direkt vorherigen Vorschlag werden halbiert, damit ein
   *   erneutes Auslosen spürbar etwas Neues bringt.
   */
  function weight(dish, ctx) {
    const s = stats(dish);
    const countFactor = 1 / (1 + Math.max(0, s.count - ctx.minCount));
    let recencyFactor = 1;
    if (s.last) {
      const days = Math.max(0, (ctx.now - s.last.getTime()) / DAY);
      recencyFactor = 0.25 + 0.75 * Math.min(1, days / RECENCY_DAYS);
    }
    let w = countFactor * recencyFactor;
    if (ctx.previous && ctx.previous.has(dish.id)) w *= 0.5;
    return Math.max(w, 0.02);
  }

  function weightedPick(items, weights, rnd) {
    let total = 0;
    for (const w of weights) total += w;
    let r = rnd() * total;
    for (let i = 0; i < items.length; i++) {
      r -= weights[i];
      if (r < 0) return items[i];
    }
    return items[items.length - 1];
  }

  function shuffle(arr, rnd) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  /** Gültige Anzahl Gerichte; alles Unbrauchbare wird zum Standardwert. */
  function targetCount(value) {
    const v = Number(value);
    return Number.isInteger(v) && v >= TARGET_MIN && v <= TARGET_MAX ? v : TARGET;
  }

  /** Gewünschte vegetarische Gerichte: etwa ein Viertel bis die Hälfte (bei 4 Gerichten 1–2, bei 7 Gerichten 2–4). */
  function vegRange(n) {
    return { min: Math.round(n / 4), max: Math.round(n / 2) };
  }

  /**
   * Lost einen Vorschlag aus.
   * @param {Array} dishes   alle Gerichte
   * @param {Object} opts    { count: number (1–7, Standard 4), previousIds: string[], allSides: string[], random: () => number, now: number }
   * @returns {{ ids: string[], notes: {type:string, text:string}[] }}
   */
  function draw(dishes, opts = {}) {
    const rnd = opts.random || Math.random;
    const now = opts.now || Date.now();
    const target = targetCount(opts.count);
    const notes = [];
    const list = (dishes || []).filter(d => d && d.id);

    if (list.length === 0) {
      notes.push({ type: 'count', text: 'Deine Sammlung ist noch leer. Lege unter „Gerichte“ mindestens ' + (target === 1 ? 'ein Gericht' : target + ' Gerichte') + ' an, dann kann ich auslosen.' });
      return { ids: [], notes };
    }

    // Regel 1: so viele verschiedene Gerichte wie gewünscht – oder so viele, wie vorhanden sind.
    const n = Math.min(target, list.length);
    if (list.length < target) {
      const missing = target - list.length;
      notes.push({
        type: 'count',
        text: `Es sind nur ${list.length} ${list.length === 1 ? 'Gericht' : 'verschiedene Gerichte'} vorhanden. ` +
          `Ergänze ${missing === 1 ? 'ein weiteres Gericht' : missing + ' weitere Gerichte'}, damit ${target} verschiedene ausgelost werden können.`
      });
    }

    // Regel 2: etwa ein Viertel bis die Hälfte vegetarisch (genaue Anzahl zufällig), soweit möglich.
    const { min: vegMin, max: vegMax } = vegRange(n);
    const veg = list.filter(d => d.vegetarian);
    const meat = list.filter(d => !d.vegetarian);
    const lo = Math.max(0, n - meat.length);   // so viele vegetarische braucht es mindestens
    const hi = Math.min(veg.length, n);        // so viele vegetarische gibt es höchstens
    const wish = vegMin + Math.floor(rnd() * (vegMax - vegMin + 1));
    const vegCount = clamp(wish, lo, hi);

    if (vegCount < vegMin) {
      notes.push({
        type: 'veg',
        text: veg.length === 0
          ? 'Es gibt noch keine vegetarischen Gerichte. Ergänze mindestens ein vegetarisches Gericht, damit jede Woche eines dabei ist.'
          : 'Es gibt zu wenige vegetarische Gerichte für die gewünschte Anzahl. Ergänze vegetarische Gerichte.'
      });
    } else if (vegCount > vegMax) {
      notes.push({
        type: 'veg',
        text: `Es gibt zu wenige Gerichte mit Fleisch oder Fisch, deshalb sind ${vegCount} statt höchstens ${vegMax} Gerichte vegetarisch. ` +
          'Ergänze nicht-vegetarische Gerichte.'
      });
    }

    // Gewichte einmal vorberechnen.
    const counts = list.map(d => stats(d).count);
    const ctx = { now, minCount: Math.min(...counts), previous: new Set(opts.previousIds || []) };
    const w = new Map(list.map(d => [d.id, weight(d, ctx)]));

    // Regel 3 + 4: Beilagen möglichst verschieden, seltener Gekochtes bevorzugt.
    // Gierige, gewichtete Zufallsauswahl mit mehreren Versuchen; der erste Versuch
    // mit der bestmöglichen Beilagen-Vielfalt gewinnt. Die Anzahl der Versuche ist
    // fest begrenzt – es gibt keine Endlosschleife.
    const sidesInCollection = new Set(list.map(d => d.side || 'Sonstiges'));
    const maxDistinct = Math.min(n, sidesInCollection.size);

    // Regel 5 (nachrangig zur Beilage): dieselbe Fleischart nicht doppelt,
    // soweit möglich. Die "neutrale" Fleischart (Sonstiges) darf mehrfach vorkommen.
    const neutralMeat = opts.neutralMeat || 'Sonstiges';
    const meatKey = (d) => {
      if (d.vegetarian) return null;
      const m = d.meat || neutralMeat;
      return m === neutralMeat ? null : m;
    };
    // Besser = mehr verschiedene Beilagen, bei Gleichstand weniger doppelte Fleischarten.
    const better = (a, b) => a.bestDistinct > b.bestDistinct ||
      (a.bestDistinct === b.bestDistinct && a.meatDupes < b.meatDupes);
    const optimal = (r) => r.bestDistinct >= maxDistinct && r.meatDupes === 0;

    let result = pickSet(vegCount);
    // Lässt sich mit einer anderen erlaubten Anzahl vegetarischer Gerichte ein
    // besseres Ergebnis erreichen, werden so mehr Regeln gleichzeitig erfüllt.
    for (let alt = Math.max(vegMin, lo); alt <= Math.min(vegMax, hi) && !optimal(result); alt++) {
      if (alt === vegCount) continue;
      const other = pickSet(alt);
      if (better(other, result)) result = other;
    }
    const { best, bestDistinct } = result;

    // Bei mehr als vier Gerichten sind Wiederholungen normal. Hinweise gibt es dann nur noch,
    // wenn nicht einmal vier verschiedene Beilagen zusammenkommen.
    const wantedSides = Math.min(n, TARGET);
    if (bestDistinct < wantedSides) {
      if (sidesInCollection.size < wantedSides) {
        const missingSides = (opts.allSides || []).filter(s => !sidesInCollection.has(s));
        const tip = missingSides.length
          ? ` Ergänze Gerichte mit anderen Beilagen, zum Beispiel ${missingSides.slice(0, 3).join(', ')}.`
          : ' Ergänze Gerichte mit anderen Beilagen.';
        notes.push({
          type: 'side',
          text: `Es gibt zu wenige verschiedene Beilagen für ${wantedSides} unterschiedliche Beilagen ` +
            `(vorhanden: ${[...sidesInCollection].join(', ')}). Deshalb kommt eine Beilage mehrfach vor.` + tip
        });
      } else {
        notes.push({
          type: 'side',
          text: 'Zusammen mit der vegetarischen Vorgabe ließen sich nicht lauter verschiedene Beilagen kombinieren. ' +
            'Ergänze vegetarische und nicht-vegetarische Gerichte mit unterschiedlichen Beilagen.'
        });
      }
    }

    if (result.meatDupes > 0 && best && n <= TARGET) {
      const seen = new Set();
      const doubled = new Set();
      best.forEach(d => { const k = meatKey(d); if (k) { if (seen.has(k)) doubled.add(k); seen.add(k); } });
      const available = new Set(list.map(meatKey).filter(Boolean));
      const missing = (opts.allMeats || []).filter(m => m !== neutralMeat && !available.has(m));
      notes.push({
        type: 'meat',
        text: `Die Fleischart ${[...doubled].join(', ')} kommt mehrfach vor. Zusammen mit verschiedenen Beilagen ließ sich das mit deiner Sammlung nicht vermeiden. ` +
          (missing.length
            ? `Ergänze Gerichte mit anderen Fleischarten, zum Beispiel ${missing.slice(0, 3).join(', ')}.`
            : 'Ergänze Gerichte mit anderen Fleischarten oder Beilagen.')
      });
    }

    return { ids: best ? best.map(d => d.id) : [], notes };

    function pickSet(vegCount) {
      let r = { best: null, bestDistinct: -1, meatDupes: Infinity };

      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const slots = shuffle(
          Array(vegCount).fill(true).concat(Array(n - vegCount).fill(false)),
          rnd
        );
        const chosen = [];
        const chosenIds = new Set();
        const usedSides = new Map();
        const usedMeats = new Set();
        let meatDupes = 0;

        for (const wantVeg of slots) {
          const pool = (wantVeg ? veg : meat).filter(d => !chosenIds.has(d.id));
          if (pool.length === 0) break; // kann wegen lo/hi nicht passieren – nur Absicherung
          // 1. Vorrang: neue Beilage.
          let candidates = pool.filter(d => !usedSides.has(d.side || 'Sonstiges'));
          if (candidates.length === 0) {
            // Keine neue Beilage möglich: die bisher am seltensten genutzte wählen.
            const minUse = Math.min(...pool.map(d => usedSides.get(d.side || 'Sonstiges')));
            candidates = pool.filter(d => usedSides.get(d.side || 'Sonstiges') === minUse);
          }
          // 2. Danach: noch nicht verwendete Fleischart (falls möglich).
          const freshMeat = candidates.filter(d => { const k = meatKey(d); return !k || !usedMeats.has(k); });
          if (freshMeat.length) candidates = freshMeat;

          const pick = weightedPick(candidates, candidates.map(d => w.get(d.id)), rnd);
          chosen.push(pick);
          chosenIds.add(pick.id);
          const side = pick.side || 'Sonstiges';
          usedSides.set(side, (usedSides.get(side) || 0) + 1);
          const k = meatKey(pick);
          if (k) { if (usedMeats.has(k)) meatDupes++; usedMeats.add(k); }
        }

        const cand = { best: chosen, bestDistinct: usedSides.size, meatDupes };
        if (better(cand, r)) r = cand;
        if (optimal(r)) break;
      }
      return r;
    }
  }

  /**
   * Tauscht ein einzelnes Gericht des Vorschlags aus. Es gelten dieselben Vorlieben wie beim
   * Auslosen, bezogen auf die übrigen Gerichte: Vegetarier-Anteil, dann Beilage, dann Fleischart.
   * @param {Array} dishes   alle Gerichte
   * @param {Object} opts    { ids: string[], notes: [], id: string, exclude: Set (nicht erlaubt), rejected: Set (nur wenn sonst nichts bleibt),
   *                           neutralMeat: string, random: () => number, now: number }
   * @returns {{ id: string, notes: [] } | null}  null, wenn es kein anderes Gericht gibt
   */
  function swap(dishes, opts) {
    const now = opts.now || Date.now();
    const neutralMeat = opts.neutralMeat || 'Sonstiges';
    const sideOf = (d) => d.side || 'Sonstiges';
    const meatOf = (d) => (d.vegetarian || !d.meat || d.meat === neutralMeat ? null : d.meat);

    const others = dishes.filter(d => d.id !== opts.id && opts.ids.includes(d.id));
    const allowed = dishes.filter(d => !opts.ids.includes(d.id) && !opts.exclude.has(d.id));
    const fresh = allowed.filter(d => !opts.rejected.has(d.id));
    let pool = fresh.length ? fresh : allowed;
    if (!pool.length) return null;

    const n = others.length + 1;
    const range = vegRange(n);
    // Abstand zum gewünschten Vegetarier-Anteil (0 = passt)
    const vegMiss = (set) => {
      const v = set.filter(d => d.vegetarian).length;
      return Math.max(range.min - v, v - range.max, 0);
    };
    const keepBest = (penalty) => {
      const min = Math.min(...pool.map(penalty));
      pool = pool.filter(d => penalty(d) === min);
    };
    keepBest(d => vegMiss([...others, d]));
    keepBest(d => others.filter(o => sideOf(o) === sideOf(d)).length);
    keepBest(d => (meatOf(d) && others.some(o => meatOf(o) === meatOf(d)) ? 1 : 0));

    const ctx = { now, minCount: Math.min(...dishes.map(d => stats(d).count)) };
    const pick = weightedPick(pool, pool.map(d => weight(d, ctx)), opts.random || Math.random);

    // Hinweise, die durch den Tausch erledigt sind, fallen weg.
    const set = [...others, pick];
    const meats = set.map(meatOf).filter(Boolean);
    const solved = {
      veg: vegMiss(set) === 0,
      side: new Set(set.map(sideOf)).size >= Math.min(n, TARGET),
      meat: new Set(meats).size === meats.length
    };
    return { id: pick.id, notes: (opts.notes || []).filter(note => !solved[note.type]) };
  }

  global.Planner = { draw, swap, stats, weight, targetCount, vegRange, TARGET, TARGET_MIN, TARGET_MAX };
})(typeof window !== 'undefined' ? window : globalThis);
