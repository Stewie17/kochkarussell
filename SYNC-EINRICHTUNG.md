# Synchronisierung einrichten (Firebase, kostenlos)

Mit der Synchronisierung haben zwei iPhones dieselben Gerichte, Beilagen, Fleischarten und dieselbe Koch-Historie.
Die Daten liegen in einem privaten, gemeinsamen Bereich in **Google Firebase**, genauer in Authentication und Cloud Firestore.
Nur angemeldete Personen, die zu diesem Bereich eingeladen wurden, können ihn lesen oder ändern.

Der kostenlose **Spark-Tarif** reicht für zwei Personen bei Weitem: Er erlaubt 50 000 Lese- und 20 000 Schreibvorgänge pro Tag sowie 1 GB Speicher.
Für die Einrichtung ist **keine Kreditkarte** nötig. Wechsle nicht in den Blaze-Tarif, dann können keine Kosten entstehen.

> Ohne Einrichtung funktioniert die App weiter wie bisher, nur ohne Synchronisierung.

---

## 1. Firebase-Projekt anlegen (einmalig, am Computer)

1. Öffne <https://console.firebase.google.com> und melde dich mit einem Google-Konto an.
2. Klicke **„Projekt erstellen“** (bzw. „Projekt hinzufügen“).
3. Gib einen Namen ein, z. B. `kochkarussell`, und klicke auf „Weiter“.
4. **Google Analytics** brauchst du nicht. Schalte es aus und klicke „Projekt erstellen“.

## 2. Anmeldung mit E-Mail und Passwort aktivieren

1. Links im Menü: **Build → Authentication** (oder „Sicherheit → Authentication“) → **„Jetzt starten“**.
2. Reiter **„Anmeldemethode“** (Sign-in method) → **„E-Mail-Adresse/Passwort“** auswählen.
3. Den ersten Schalter **aktivieren**. „E-Mail-Link (Anmeldung ohne Passwort)“ bleibt aus. Klicke **Speichern**.
4. Empfohlen: Unter **Einstellungen → Nutzeraktionen** die Option **„Kontoerstellung (Registrierung) zulassen“**
   *nach* der Einrichtung beider Konten **deaktivieren**. Dann kann niemand mehr neue Konten anlegen.
   Das ist nicht zwingend nötig, weil fremde Konten ohne Einladungscode ohnehin nichts sehen.
5. Unter **Einstellungen → Autorisierte Domains** muss `stewie17.github.io` eingetragen sein. Füge die Domain hinzu, falls sie fehlt.

## 3. Datenbank (Cloud Firestore) anlegen

1. Links im Menü: **Build → Firestore Database** → **„Datenbank erstellen“**.
2. Edition **Standard**, Datenbank-ID `(default)`.
3. Standort in Europa wählen, z. B. **`eur3 (Europe)`** oder **`europe-west3 (Frankfurt)`**. Das lässt sich später nicht ändern.
4. Starte im **Produktionsmodus** (alles gesperrt) und klicke „Erstellen“.

## 4. Sicherheitsregeln einfügen

1. In **Firestore Database** den Reiter **„Regeln“** öffnen.
2. Den vorhandenen Text vollständig löschen und den **gesamten Inhalt der Datei `firestore.rules`** aus diesem Ordner einfügen.
3. Klicke **„Veröffentlichen“**.

Die Regeln sorgen für Folgendes:

- Ohne Anmeldung ist nichts lesbar.
- Gerichte und Koch-Historie sehen nur Mitglieder des gemeinsamen Bereichs.
- Mitglied wird nur, wer den Bereich erstellt hat oder einen **gültigen, unbenutzten, höchstens 24 Stunden alten Einladungscode** besitzt. Der Code wird dabei verbraucht.
- Gerichte werden nie endgültig gelöscht, sondern nur als gelöscht markiert. Koch-Markierungen werden nur hinzugefügt oder als rückgängig markiert.
- Ungültige oder zu große Daten werden abgelehnt.

> **Nach App-Updates:** Wenn sich `firestore.rules` geändert hat, die Regeln wie oben erneut vollständig einfügen und veröffentlichen.
> Seit Version v8 synchronisiert die App auch den ausgelosten Vorschlag. Ohne die neuen Regeln wird er still verworfen,
> und jedes iPhone zeigt weiter seinen eigenen Vorschlag.

## 5. Web-App registrieren und Konfiguration eintragen

1. Klicke auf der Projektübersicht (Zahnrad → **Projekteinstellungen** → Reiter **Allgemein**) unten bei „Meine Apps“ auf das **Web-Symbol `</>`**.
2. Gib als Spitzname `Kochkarussell` ein. Firebase Hosting **nicht** ankreuzen. Klicke „App registrieren“.
3. Es erscheint ein Codeblock mit `const firebaseConfig = { … }`. Du brauchst daraus diese vier Werte:
   `apiKey`, `authDomain`, `projectId`, `appId`.
4. Öffne die Datei **`firebase-config.js`** und ersetze die Zeile

   ```js
   window.KK_FIREBASE_CONFIG = null;
   ```

   durch (mit deinen Werten):

   ```js
   window.KK_FIREBASE_CONFIG = {
     apiKey: 'AIza…',
     authDomain: 'kochkarussell-xyz.firebaseapp.com',
     projectId: 'kochkarussell-xyz',
     appId: '1:1234567890:web:abcdef123456'
   };
   ```

> **Ist das nicht geheim?** Nein. Diese Werte stehen bei jeder Firebase-Web-App öffentlich im Browser. Sie sagen nur, *welches* Projekt gemeint ist.
> Geschützt werden die Daten durch Anmeldung und Sicherheitsregeln. **Niemals** einen Dienstkonto-Schlüssel (JSON-Datei mit `private_key`)
> oder andere Admin-Zugangsdaten in die App oder auf GitHub legen. Die App braucht so etwas nicht.

### Optional: API-Schlüssel auf deine Website beschränken

In der [Google Cloud Console](https://console.cloud.google.com/apis/credentials) dein Projekt wählen und den Schlüssel „Browser key (auto created by Firebase)“ öffnen.
Unter **Anwendungseinschränkungen → Websites** trägst du `https://stewie17.github.io/*` ein und speicherst.
Dann funktioniert der Schlüssel nur noch von deiner Website aus.

## 6. Hochladen

1. In **`sw.js`** die `CACHE_VERSION` um eins erhöhen (z. B. `'v6'` → `'v7'`), damit die iPhones die neue Konfiguration laden.
   Bei der ersten Einrichtung zusammen mit dem Sync-Update reicht die schon erhöhte Version.
2. Alle geänderten Dateien wie gewohnt auf GitHub hochladen und **„Commit changes“** klicken:
   `index.html`, `styles.css`, `app.js`, `db.js`, `sync-core.js`, `sync-ui.js`, `sync-firebase.js`, `firebase-config.js`, `sw.js`.
   `firestore.rules` und diese Anleitung dürfen mit hochgeladen werden. Sie enthalten nichts Geheimes.

---

## 7. Erstes iPhone (deine bestehende Sammlung)

1. App öffnen (sie aktualisiert sich automatisch) → Reiter **Sichern** → Bereich **Synchronisierung**.
2. E-Mail und Passwort (mindestens 8 Zeichen) eingeben → **„Neues Konto erstellen“**.
3. **„Gemeinsamen Bereich erstellen“** tippen. Deine komplette Sammlung wird übernommen: Gerichte, Notizen, Koch-Historie, Beilagen und Fleischarten.
   Eine Sicherung des bisherigen Stands bleibt zusätzlich auf dem iPhone und lässt sich dort jederzeit exportieren.
4. Oben rechts erscheint der Status, nach kurzer Zeit **„✓ Synchron“**.

## 8. Zweites iPhone einladen

1. **Erstes iPhone:** Sichern → **„Zweites iPhone einladen“**. Es erscheint ein Code wie `K7QM-2XPA-…`.
   Er ist **24 Stunden gültig** und **nur einmal verwendbar**. Schicke ihn über „Code teilen“ an die andere Person.
2. **Zweites iPhone:** Die App wie gewohnt von `https://stewie17.github.io/kochkarussell/` zum Home-Bildschirm hinzufügen.
   Dann App öffnen → **Sichern** → **eigenes Konto** erstellen (eigene E-Mail-Adresse) → Code eingeben → **„Beitreten“**.
3. Die Gerichte auf dem zweiten iPhone werden durch die gemeinsame Sammlung **ersetzt**. Es wird nichts hochgeladen, damit keine Beispielgerichte doppelt entstehen.
   Eine Sicherung der vorherigen Daten bleibt auf dem zweiten iPhone erhalten.

Ein neues Gerät oder eine neue Installation: einfach mit demselben Konto anmelden und **„Synchronisierung auf diesem iPhone starten“** tippen. Ein neuer Code ist dafür nicht nötig.

---

## So funktioniert die Synchronisierung

- **Automatisch:** Änderungen werden nach etwa einer Sekunde übertragen. Änderungen vom anderen iPhone kommen live an, solange die App offen ist, sonst beim nächsten Öffnen.
- **Offline:** Alles funktioniert weiter. Jede Änderung kommt in eine Warteschlange auf dem iPhone und wird übertragen, sobald wieder Internet da ist.
  Oben rechts steht dann z. B. **„⏳ 3 ausstehend“**.
- **Status:** Unter Sichern → Synchronisierung siehst du Konto, Verbindung, ausstehende Änderungen und den Zeitpunkt der letzten erfolgreichen Synchronisierung.
- **Gleichzeitige Änderungen:** Wurden auf beiden iPhones **verschiedene Felder** eines Gerichts geändert (z. B. hier die Notiz, dort die Beilage), werden beide Änderungen automatisch übernommen.
  Wurde **dasselbe Feld unterschiedlich** geändert, oder hier gelöscht und dort bearbeitet, erscheint ein Hinweis **„⚠️ Konflikt“**. Du entscheidest dann pro Feld: *Dieses iPhone* oder *Anderes iPhone*.
- **Gekocht-Markierungen** sind einzelne Ereignisse. Markieren beide iPhones dasselbe Gericht, zählen beide Markierungen. „Rückgängig“ wird ebenfalls übertragen.
- **Import / Alles zurücksetzen** wirkt bei aktiver Synchronisierung auch auf das andere iPhone. Die App weist vorher darauf hin.
- **Abmelden** beendet die Synchronisierung auf diesem iPhone. Die Gerichte bleiben lokal erhalten.

## Fehlerbehebung

| Meldung | Lösung |
|---|---|
| „Die Synchronisierung ist noch nicht eingerichtet“ | `firebase-config.js` ist noch leer, oder `CACHE_VERSION` wurde nicht erhöht. |
| „Anmeldung mit E-Mail und Passwort ist … nicht aktiviert“ | Schritt 2 durchführen. |
| „Zugriff verweigert“ beim Beitreten | Code falsch, abgelaufen oder schon benutzt → neuen Code erstellen. Prüfen, ob die Regeln (Schritt 4) veröffentlicht sind. |
| „Keine Berechtigung für den gemeinsamen Bereich“ | Abmelden und neu anmelden. Prüfen, ob die Regeln veröffentlicht sind. |
| Status bleibt auf „Verbinde …“ | Internetverbindung prüfen. Die Datenbank muss angelegt sein (Schritt 3). |
