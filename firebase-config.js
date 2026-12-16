/*
 * Firebase-Konfiguration für die Synchronisierung zwischen zwei iPhones.
 *
 * Trage hier die Web-App-Konfiguration aus der Firebase-Konsole ein (Anleitung: SYNC-EINRICHTUNG.md).
 * Diese Werte sind öffentlich und KEINE Geheimnisse: Sie sagen der App nur, welches Projekt sie nutzt.
 * Den Zugriff auf die Daten schützen die Anmeldung und die Datenbankregeln (firestore.rules).
 * Trage hier niemals einen Dienstkonto- oder Admin-Schlüssel ein.
 *
 * Solange hier null steht, läuft die App wie bisher ohne Synchronisierung.
 * Nach einer Änderung in sw.js die CACHE_VERSION erhöhen, damit die iPhones die Datei neu laden.
 */
window.KK_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyC-opo4a-94-TIOZLUpTT87AJj_1fgtNJk',
  authDomain: 'kochkarussell-ab46c.firebaseapp.com',
  projectId: 'kochkarussell-ab46c',
  storageBucket: 'kochkarussell-ab46c.firebasestorage.app',
  messagingSenderId: '964416878071',
  appId: '1:964416878071:web:b3c841ca78e5c80531aaf2'
};

/* Beispiel (Werte aus Firebase-Konsole → Projekteinstellungen → Allgemein → Meine Apps):
window.KK_FIREBASE_CONFIG = {
  apiKey: 'AIza…',
  authDomain: 'kochkarussell-xyz.firebaseapp.com',
  projectId: 'kochkarussell-xyz',
  appId: '1:1234567890:web:abcdef123456'
};
*/
