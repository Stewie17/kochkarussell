# Kochkarussell

Eine kleine, deutschsprachige Web-App (PWA), die auf Knopfdruck **Gerichte für die Woche** auslost (standardmäßig vier, einstellbar von 1 bis 7).
Ohne Tracking. Alle Daten liegen auf deinem iPhone; auf Wunsch lassen sie sich kostenlos zwischen zwei iPhones synchronisieren (siehe Abschnitt 5).

## Dateien

| Datei | Zweck |
|---|---|
| `index.html` | Oberfläche (alle Ansichten und Dialoge) |
| `styles.css` | Gestaltung, für iPhone optimiert, mit Dunkelmodus |
| `app.js` | Bedienung, Gerichte verwalten, Koch-Historie, Export/Import |
| `planner.js` | Auslosung und Gewichtung (reine Logik) |
| `db.js` | Lokale Speicherung mit IndexedDB (inkl. Warteschlange für die Synchronisierung) |
| `sync-core.js` | Synchronisierung: Warteschlange, Zusammenführen, Konflikterkennung |
| `sync-firebase.js` | Anbindung an Firebase (Anmeldung, Datenbank, Einladungen) |
| `sync-ui.js` | Oberfläche der Synchronisierung (Status, Anmeldung, Einladen, Konflikte) |
| `firebase-config.js` | Öffentliche Firebase-Konfiguration (leer = ohne Synchronisierung) |
| `firestore.rules` | Sicherheitsregeln für die Datenbank (in die Firebase-Konsole einfügen) |
| `SYNC-EINRICHTUNG.md` | Schritt-für-Schritt-Anleitung für die Synchronisierung |
| `sw.js` | Service Worker für den Offline-Betrieb |
| `manifest.webmanifest`, `icons/` | PWA-Konfiguration und App-Symbole |
| `fonts/` | Schrift „Alegreya Sans“ (SIL Open Font License), liegt lokal, damit sie auch offline funktioniert |

Es gibt keinen Build-Schritt. Die Dateien werden so, wie sie sind, ausgeliefert. Nur für die (optionale) Synchronisierung lädt die App die offizielle Firebase-Bibliothek von Google nach.

## 1. Die App ins Internet stellen (einmalig)

Damit das iPhone die App installieren und **offline** nutzen kann, muss sie einmal über **https://** geladen werden.
(Über eine einfache `http://`-Adresse im WLAN startet die App zwar, aber der Offline-Modus funktioniert dort nicht.)
Der Webspace liefert nur die Dateien aus. Deine Gerichte werden nie dorthin übertragen.

Kostenlose Möglichkeiten, zum Beispiel:

- **Netlify Drop:** <https://app.netlify.com/drop> öffnen und den ganzen Ordner `Essensplaner` hineinziehen. Du erhältst eine `https://…netlify.app`-Adresse.
- **GitHub Pages:** Den Ordnerinhalt in ein Repository hochladen und unter *Settings → Pages* veröffentlichen.
- Jeder andere Webspace mit HTTPS. Die App funktioniert auch in einem Unterordner.

Zum Ausprobieren am Computer genügt ein lokaler Server:

```bash
cd Essensplaner && python3 -m http.server 8080
```

Danach <http://localhost:8080> öffnen (auf `localhost` funktioniert auch der Offline-Modus).

## 2. Auf dem iPhone öffnen und zum Home-Bildschirm hinzufügen

1. Öffne die https-Adresse in **Safari**.
2. Tippe auf das **Teilen-Symbol** (Quadrat mit Pfeil nach oben).
3. Wähle **„Zum Home-Bildschirm“**. Falls nötig, scrollst du im Menü etwas nach unten.
4. Lass „Als Web-App öffnen“ eingeschaltet und tippe auf **„Hinzufügen“**.
5. Starte das Kochkarussell ab jetzt **über das Symbol auf dem Home-Bildschirm**.

> **Wichtig:** Auf dem iPhone haben Safari und die Home-Bildschirm-App **getrennte Speicher**.
> Gerichte, die du in einem Safari-Tab anlegst, erscheinen nicht in der Home-Bildschirm-App.
> Nutze deshalb nur die App vom Home-Bildschirm, oder übertrage die Daten per Export/Import.

## 3. Offline nutzen

- Beim ersten Start (mit Internet) speichert die App alle benötigten Dateien auf dem Gerät.
  Unter **Sichern → Offline & Speicher** steht danach „✅ Die App ist offline verfügbar“.
  Steht dort noch „⏳ wird eingerichtet“, schließe die App einmal und öffne sie wieder.
- Danach startet die App auch im Flugmodus. Ohne Internet zeigt sie oben einen Hinweis an. Alle Funktionen arbeiten weiter.
- **Updates:** Wenn du neue Dateien hochlädst, erhöhe in `sw.js` den Wert `CACHE_VERSION` (z. B. von `'v5'` auf `'v6'`).
  Die App sucht beim Start und jedes Mal, wenn du sie wieder in den Vordergrund holst, nach einer neuen Version (höchstens einmal pro Minute, nur mit Internet).
  Findet sie eine, lädt sie die Dateien im Hintergrund und startet sich **automatisch neu**. Danach erscheint „App wurde aktualisiert auf Version …“.
  Bearbeitest du gerade ein Gericht, wartet sie damit, bis du den Dialog schließt.
  Die aktive Version steht unter **Sichern → Offline & Speicher** („🏷️ App-Version“).
  GitHub Pages braucht nach dem Hochladen 1–2 Minuten, bis die neuen Dateien online sind.

## 4. Daten sichern und übertragen

- **Sichern → Sicherung exportieren** erstellt eine Datei `kochkarussell-sicherung-JJJJ-MM-TT_HH-MM.json`.
  Sie enthält jedes Gericht mit **allen** Angaben (auch Notizen mit Links, Fleischart und Koch-Historie) sowie die Beilagen- und Fleischarten-Listen.
  Vor dem Speichern prüft die App, ob sich die Datei verlustfrei wieder einlesen lässt.
  Auf dem iPhone öffnet sich das Teilen-Menü. Wähle dort **„In Dateien sichern“** (z. B. iCloud Drive), AirDrop oder Mail.
- **Sichern → Sicherung importieren …** liest eine solche Datei wieder ein. Die Sammlung auf dem Gerät wird **ersetzt**; vorher fragt die App nach.
  Ungültige Dateien werden abgelehnt, und deine bestehenden Daten bleiben dann unverändert.
- Exportiere gelegentlich eine Sicherung, zum Beispiel bevor du das iPhone wechselst oder die App löschst.
  Wenn du das Symbol vom Home-Bildschirm löschst, werden auch die Daten gelöscht.

## 5. Zwei iPhones synchronisieren (optional, kostenlos)

Mit einem kostenlosen Firebase-Projekt teilen zwei iPhones dieselbe Sammlung, inklusive Koch-Historie, und das auch offline.
Die vollständige Anleitung mit Einrichtung, Einladung des zweiten iPhones und Erklärung von Konflikten steht in **[SYNC-EINRICHTUNG.md](SYNC-EINRICHTUNG.md)**.

## Wie die Auslosung funktioniert

Bei jedem Tippen auf **„Gerichte auslosen“** passiert Folgendes (`planner.js`):

1. **Anzahl:** Die App wählt so viele *verschiedene* Gerichte aus, wie links neben dem Knopf eingestellt ist (1 bis 7, Standard 4). Die Einstellung gilt pro Gerät. Hast du weniger Gerichte, zeigt sie alle vorhandenen an und füllt nichts mit Wiederholungen auf.
2. **Vegetarisch:** Etwa ein Viertel bis die Hälfte der Gerichte soll vegetarisch sein, die genaue Zahl ist zufällig: bei 4 Gerichten 1–2, bei 5 Gerichten 1–3, bei 6 Gerichten 2–3, bei 7 Gerichten 2–4. Ist das mit deiner Sammlung nicht möglich, nimmt die App den nächstmöglichen Wert.
3. **Beilagen:** Die Gerichte werden nacheinander gezogen. Dabei kommen bevorzugt Gerichte mit einer **noch nicht verwendeten Beilage** zum Zug. Die App macht bis zu 60 Versuche (fest begrenzt, keine Endlosschleife) und behält den ersten Vorschlag mit der größtmöglichen Beilagen-Vielfalt.
4. **Fleischart:** Danach meidet die App doppelte Fleischarten (Hackfleisch, Hähnchen, Fisch oder eigene), soweit das ohne doppelte Beilage möglich ist.
   „Sonstiges“ darf mehrfach vorkommen. Die Beilage hat also Vorrang, die Fleischart kommt an zweiter Stelle.
5. **Gewichtung:** Innerhalb der erlaubten Kandidaten wird gewichtet zufällig gezogen:
   - *Häufigkeit:* Gewicht = 1 / (1 + Anzahl Kochvorgänge mehr als das am seltensten gekochte Gericht).
     Ein Gericht, das zweimal öfter gekocht wurde als das seltenste, hat also ein Drittel des Gewichts.
   - *Zuletzt gekocht:* Heute gekochte Gerichte erhalten 25 % des Gewichts. Das Gewicht steigt dann gleichmäßig an und ist nach 4 Wochen wieder bei 100 %.
   - *Abwechslung beim Neu-Auslosen:* Gerichte aus dem direkt vorherigen Vorschlag zählen nur halb.
   - Jedes Gericht behält ein Mindestgewicht. So bleibt die Auswahl zufällig, und auch oft gekochte Gerichte kommen gelegentlich vor.

Kann eine Regel nicht eingehalten werden, erscheint **direkt über dem Vorschlag** ein Hinweis, was ergänzt werden sollte,
etwa „Es gibt zu wenige vegetarische Gerichte …“ oder „Es gibt zu wenige verschiedene Beilagen …“.

Passt dir ein einzelnes Gericht nicht, tippe auf seiner Karte auf **„Tauschen“**. Die App sucht dann nach denselben Regeln Ersatz,
passend zu den übrigen Gerichten. Schon weggetauschte Gerichte kommen erst wieder, wenn sonst keines mehr übrig ist.

Ein Gericht zählt erst als gekocht, wenn du **„✅ Gekocht“** antippst. Das bloße Auslosen ändert nichts an der Historie.
Die Karte verschwindet dann aus dem aktuellen Vorschlag. Mit **„Rückgängig“** oder dem Rückgängig-Knopf im Bereich **„Gekocht“** kommt sie zurück.
