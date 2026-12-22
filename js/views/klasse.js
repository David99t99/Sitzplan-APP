// klasse.js – die Seite "Mehr": Angaben zur Klasse (Name, Fach, Schuljahr, Raum, Reihenfolge),
// Datensicherung, PIN-Sperre, Schnellbuttons, Klasse löschen, Speicher-Info.
// Außerdem der Dialog "Neue Klasse".

import { state, app, aktuelleKlasse } from '../state.js';
import * as db from '../db.js';
import { el, toast, zeigeDialog, bestaetigen, feld, kartenKopf } from '../util/ui.js';
import { icon } from '../util/icons.js';
import { datumText, schuljahrVon, schuljahrText, semester2Beginn, setzeSemester2 } from '../util/beobachtung.js';
import { backupExportieren, backupPruefen, backupErinnerung } from '../util/sicherung.js';
import { dateiWaehlen } from '../util/datei.js';
import * as autobackup from '../util/autobackup.js';
import { klassenNeuLaden, schuljahrKarte, archivKarte } from './schuljahr.js';
import { pinKarte } from './sperre.js';

// Die Ansicht "Mehr" in der unteren Navigation
export async function zeichneKlasse(container) {
  const klasse = aktuelleKlasse();
  const raum = await db.ladeRaum(klasse.raumId);
  const f = klassenFelder(klasse, await db.ladeFaecher());

  const formular = el('form', {
    class: 'karte',
    onsubmit: async (e) => {
      e.preventDefault(); // Seite nicht neu laden
      Object.assign(klasse, f.werte());
      await db.speichereKlasse(klasse);
      toast('Gespeichert.');
      app.neuZeichnen(); // Tab-Name aktualisieren
    },
  },
    kartenKopf('klasse', 'Angaben zur Klasse'),
    f.elemente,
    el('button', { class: 'knopf primaer', type: 'submit', text: 'Speichern' }),
    // Ohne Schule gibt es hier keine Auswahl – dafür den Weg dorthin
    state.schulen.length ? null : el('div', { class: 'leiste' },
      el('span', { class: 'hinweis wachsen', text: 'Noch keine Schule (Farbe am Tab, Stundenzeiten im Sitzplan)' }),
      el('button', {
        type: 'button', class: 'knopf klein',
        onclick: () => { state.ansicht = 'stundenplan'; state.schuleId = null; app.neuZeichnen(); },
      }, 'Schule anlegen', icon('rechts')),
    ),
    // Der Raum wird unter "Räume" zugeteilt (dort stehen alle Räume)
    el('div', { class: 'leiste' },
      el('span', { class: 'hinweis wachsen', text: raum ? `Raum: ${raum.name}` : 'Noch kein Raum zugeteilt' }),
      el('button', {
        type: 'button', class: 'knopf klein',
        onclick: () => { state.ansicht = 'raum'; state.raumId = null; app.neuZeichnen(); },
      }, 'Raum ändern', icon('rechts')),
    ),
    // Reihenfolge der Tabs oben
    state.klassen.length > 1 && !klasse.archiviert ? el('div', { class: 'leiste' },
      el('span', { class: 'hinweis wachsen', text: 'Position in der Leiste oben (oder den Tab oben gedrückt halten und ziehen)' }),
      el('button', { type: 'button', class: 'knopf rund', 'aria-label': 'nach links', onclick: () => verschieben(-1) }, icon('links')),
      el('button', { type: 'button', class: 'knopf rund', 'aria-label': 'nach rechts', onclick: () => verschieben(1) }, icon('rechts')),
    ) : null,
  );

  async function verschieben(richtung) {
    await db.verschiebeKlasse(klasse.id, richtung);
    state.klassen = await db.ladeKlassen();
    app.neuZeichnen();
  }

  const loeschen = el('div', { class: 'karte' },
    kartenKopf('papierkorb', 'Klasse löschen', true),
    el('p', { class: 'hinweis', text: 'Löscht die Klasse mit allen SuS, Fotos, Sitzplänen und Beobachtungen. Das lässt sich nicht rückgängig machen.' }),
    el('button', {
      class: 'knopf gefahr-leise', text: `„${klasse.name}“ löschen`,
      onclick: async () => {
        if (!await bestaetigen({
          titel: `„${klasse.name}“ löschen?`,
          text: 'Die Klasse wird mit allen SuS, Fotos, Sitzplänen und Beobachtungen endgültig gelöscht.',
          knopf: 'Endgültig löschen', gefahr: true,
        })) return;
        await db.loescheKlasse(klasse.id);
        await klassenNeuLaden();
        state.klasseId = state.klassen[0]?.id ?? null;
        state.ansicht = 'plan';
        await db.speichereEinstellung('letzteKlasse', state.klasseId);
        toast('Klasse gelöscht.');
        app.neuZeichnen();
      },
    }),
  );

  // Oben, was nur DIESE Klasse betrifft – darunter, was für die ganze App gilt
  container.append(...[
    el('h3', { class: 'abschnitt-titel', text: `Klasse „${klasse.name}“` }),
    formular,
    klasse.archiviert ? null : schuljahrKarte(klasse),
    el('h3', { class: 'abschnitt-titel', text: 'Für alle Klassen' }),
    archivKarte(),
    await semesterKarte(),
    await sicherungKarte(),
    await autoBackupKarte(),
    await lueckenKarte(),
    await schnellbuttonsKarte(),
    await pinKarte(app.neuZeichnen),
    await speicherInfo(),
    el('h3', { class: 'abschnitt-titel', text: 'Gefahrenbereich' }),
    loeschen,
  ].filter(Boolean));
}

// Datensicherung: Backup erstellen/einspielen, Erinnerung einstellen
async function sicherungKarte() {
  const letztes = await db.ladeEinstellung('letztesBackup');
  const intervall = el('select', {
    onchange: async (e) => {
      await db.speichereEinstellung('backupIntervall', Number(e.target.value));
      state.backupFaellig = await backupErinnerung(state.klassen.length);
      toast('Gespeichert.');
      app.neuZeichnen();
    },
  }, [[7, 'wöchentlich'], [14, 'alle 2 Wochen'], [30, 'monatlich'], [0, 'nie']]
    .map(([w, t]) => el('option', { value: w, text: t })));
  intervall.value = String(await db.ladeEinstellung('backupIntervall', 30));

  return el('div', { class: 'karte' },
    kartenKopf('sicherung', 'Datensicherung'),
    letztes
      ? el('p', { class: 'status gut' }, icon('haken'), `Letztes Backup: ${datumText(letztes)}`)
      : el('p', { class: 'status warnung', text: 'Noch kein Backup erstellt.' }),
    el('p', { class: 'hinweis', text: 'Das Backup ist eine Datei mit allen Klassen, SuS, Fotos, Sitzplänen und Beobachtungen. Damit überträgst du auch die Daten zwischen iPhone und Laptop. Die Datei enthält Schülerdaten – sicher aufbewahren.' }),
    el('div', { class: 'leiste fuellen' },
      el('button', { class: 'knopf primaer', onclick: backupErstellen }, icon('herunter'), 'Backup erstellen'),
      el('button', { class: 'knopf', onclick: backupEinspielen }, icon('hinauf'), 'Backup einspielen'),
    ),
    feld('Erinnerung an ein Backup', intervall),
  );
}

// "Montag, 2. November"
const tagFormat = new Intl.DateTimeFormat('de-AT', { weekday: 'long', day: 'numeric', month: 'long' });

// Automatisches Backup in einen Ordner (nur Edge/Chrome am Computer, siehe util/autobackup.js)
async function autoBackupKarte() {
  const kopf = kartenKopf('sicherung', 'Automatisches Backup');
  if (!autobackup.moeglich()) {
    return el('div', { class: 'karte' }, kopf,
      el('p', { class: 'hinweis', text: 'Automatische Backups in einen Ordner gehen nur am Computer mit Edge oder Chrome. Hier bitte von Hand sichern (oben „Backup erstellen“).' }));
  }

  const [ordner, letztes, tage] = await Promise.all([
    autobackup.ladeOrdner(),
    db.ladeEinstellung('letztesAutoBackup'),
    db.ladeEinstellung('autoBackupTage', 7),
  ]);
  const naechstes = autobackup.naechstesAb(letztes, tage);
  const zugriff = ordner ? await ordner.queryPermission({ mode: 'readwrite' }) : null;

  async function waehlen() {
    if (!await autobackup.ordnerWaehlen()) return;
    // Gleich das erste Backup schreiben (der Klick erlaubt die Nachfrage nach dem Zugriff)
    const ergebnis = await autobackup.sichern({ mitNachfrage: true });
    if (ergebnis === 'ok') state.backupFaellig = null;
    toast(ergebnis === 'ok' ? 'Ordner gewählt, erstes Backup gespeichert.' : 'Ordner gewählt. Das Backup braucht noch deine Erlaubnis.', { dauer: 4000 });
    app.neuZeichnen();
  }

  if (!ordner) {
    return el('div', { class: 'karte' }, kopf,
      el('p', { class: 'hinweis', text: 'Die App speichert regelmäßig von selbst ein Backup in einen Ordner auf diesem Computer – so sind die Daten auch dann sicher, wenn der Browser sie einmal verliert. Tipp: im Ordner „Dokumente“ einen neuen Ordner „Sitzplan-Backups“ anlegen und wählen.' }),
      el('button', { class: 'knopf primaer', onclick: waehlen }, icon('sicherung'), 'Ordner wählen und einschalten'),
    );
  }

  const intervall = el('select', {
    onchange: async (e) => {
      await db.speichereEinstellung('autoBackupTage', Number(e.target.value));
      toast('Gespeichert.');
      app.neuZeichnen(); // "Nächstes" neu berechnen
    },
  }, [[1, 'jeden Tag (beim ersten Öffnen)'], [7, 'jede Woche']].map(([w, t]) => el('option', { value: w, text: t })));
  intervall.value = String(tage);

  return el('div', { class: 'karte' }, kopf,
    el('p', { class: 'status gut' }, icon('haken'), `Ein: Ordner „${ordner.name}“`),
    // Wann zuletzt, wann als Nächstes – damit man sieht, dass es von selbst weiterläuft
    el('ul', { class: 'backup-termine' },
      el('li', {}, el('span', { text: 'Zuletzt' }), el('strong', { text: letztes ? datumText(letztes) : 'noch nie' })),
      el('li', {}, el('span', { text: 'Nächstes' }), el('strong', {
        text: naechstes && naechstes > new Date()
          ? `ab ${tagFormat.format(naechstes)}, beim ersten Öffnen der App`
          : 'beim nächsten Öffnen der App',
      })),
    ),
    // Zugriff auf den Ordner: Nach einem Neustart von Browser/Laptop zeigt sich, ob er
    // dauerhaft erlaubt ist ("Bei jedem Besuch zulassen") oder neu bestätigt werden muss
    zugriff === 'granted'
      ? el('p', { class: 'status gut' }, icon('haken'), 'Zugriff auf den Ordner ist erlaubt')
      : el('div', { class: 'leiste' },
        el('p', { class: 'status warnung wachsen', text: 'Der Zugriff auf den Ordner muss einmal bestätigt werden.' }),
        el('button', {
          class: 'knopf klein primaer',
          onclick: async () => {
            await ordner.requestPermission({ mode: 'readwrite' });
            app.neuZeichnen();
          },
        }, 'Zugriff erlauben'),
      ),
    el('p', { class: 'hinweis', text: 'Fragt der Browser nach dem Zugriff, „Bei jedem Besuch zulassen“ wählen. Steht hier auch nach einem Neustart des Laptops „erlaubt“, läuft alles ohne Nachfrage. Die letzten 10 automatischen Backups bleiben im Ordner, ältere werden gelöscht.' }),
    feld('Automatisch sichern', intervall),
    el('div', { class: 'leiste fuellen' },
      el('button', {
        class: 'knopf primaer',
        onclick: async () => {
          const ergebnis = await autobackup.sichern({ mitNachfrage: true });
          if (ergebnis === 'ok') state.backupFaellig = null;
          toast(ergebnis === 'ok' ? 'Backup im Ordner gespeichert.'
            : ergebnis === 'erlaubnis' ? 'Ohne Erlaubnis kann die App nicht in den Ordner schreiben.'
              : 'Das hat nicht geklappt. Gibt es den Ordner noch? Sonst einen anderen wählen.', { dauer: 4000 });
          app.neuZeichnen();
        },
      }, icon('herunter'), 'Jetzt in den Ordner sichern'),
      el('button', { class: 'knopf', text: 'Anderer Ordner', onclick: waehlen }),
      el('button', {
        class: 'knopf gefahr-leise', text: 'Ausschalten',
        onclick: async () => {
          if (!await bestaetigen({
            titel: 'Automatisches Backup ausschalten?',
            text: 'Die bisherigen Backups bleiben im Ordner.',
            knopf: 'Ausschalten',
          })) return;
          await autobackup.ausschalten();
          app.neuZeichnen();
        },
      }),
    ),
  );
}

export async function backupErstellen() {
  if (await backupExportieren()) {
    state.backupFaellig = null;
    toast('Backup erstellt.');
    app.neuZeichnen();
  }
}

export async function backupEinspielen() {
  const datei = await dateiWaehlen('.json,application/json');
  if (!datei) return;
  let backup;
  try {
    backup = backupPruefen(datei.text);
  } catch (e) {
    await zeigeDialog({ titel: 'Import nicht möglich', inhalt: [el('p', { text: e.message })] });
    return;
  }
  const ergebnis = await zeigeDialog({
    titel: 'Backup einspielen?',
    inhalt: [
      el('p', { text: `Backup vom ${backup.erstellt ? datumText(backup.erstellt) : '?'}:` }),
      el('p', {}, el('strong', { text: backup.zusammenfassung })),
      el('p', { class: 'hinweis-warnung', text: 'Alle Klassen, SuS und Beobachtungen auf DIESEM Gerät werden durch das Backup ersetzt. Erstelle vorher ein Backup, falls du hier etwas Neueres hast.' }),
    ],
    knoepfe: [{ text: 'Abbrechen' }, { text: 'Ersetzen', wert: 'ok', primaer: true, gefahr: true }],
  });
  if (ergebnis !== 'ok') return;
  await db.alleDatenErsetzen(backup.daten);
  location.reload(); // App mit den neuen Daten neu starten
}

// Ab wann markiert der Sitzplan, wer lange keinen Mitarbeitseintrag hatte?
async function lueckenKarte() {
  const wahl = el('select', {
    onchange: async (e) => {
      await db.speichereEinstellung('lueckeWochen', Number(e.target.value));
      toast('Gespeichert.');
    },
  }, [[2, 'nach 2 Unterrichtswochen'], [3, 'nach 3 Unterrichtswochen'], [4, 'nach 4 Unterrichtswochen'],
    [6, 'nach 6 Unterrichtswochen'], [0, 'nie']].map(([w, t]) => el('option', { value: w, text: t })));
  wahl.value = String(await db.ladeEinstellung('lueckeWochen', 3));
  return el('div', { class: 'karte' },
    kartenKopf('uhr', 'Lange kein Mitarbeitseintrag'),
    el('p', { class: 'hinweis', text: 'Im Unterricht bekommt eine Uhr am Platz, wer schon länger kein eigenes +, ✓ oder − hat. „Mitarbeit für alle“ zählt dabei nicht, Ferienwochen auch nicht.' }),
    feld('Markieren', wahl),
  );
}

// Schnellbuttons im Schnellmenü konfigurieren (gelten für alle Klassen)
async function schnellbuttonsKarte() {
  const liste = await db.ladeSchnellbuttons();
  const zeichen = { '1': '+', '-1': '−', '0': '•' };

  const name = el('input', { placeholder: 'z. B. Referat gehalten', maxlength: 30 });
  const wert = el('select', { 'aria-label': 'Wertung' },
    el('option', { value: '-1', text: '− negativ' }),
    el('option', { value: '1', text: '+ positiv' }),
    el('option', { value: '0', text: '• neutral' }));

  return el('div', { class: 'karte' },
    kartenKopf('blitz', 'Schnellbuttons'),
    el('p', { class: 'hinweis', text: 'Zusätzliche Knöpfe im Schnellmenü, das sich im Unterricht beim Antippen einer Person öffnet. Bereits erfasste Einträge bleiben beim Entfernen erhalten.' }),
    el('ul', { class: 'liste' }, liste.filter((s) => !s.geloescht).map((s) => el('li', { class: 'sb-eintrag' },
      el('span', { class: 'eintrag-zeichen ' + (s.wert > 0 ? 'positiv' : s.wert < 0 ? 'negativ' : 'neutral'), text: zeichen[s.wert] }),
      el('span', { class: 'wachsen', text: s.name }),
      el('button', {
        class: 'knopf rund', 'aria-label': s.name + ' entfernen',
        onclick: async () => {
          if (!await bestaetigen({
            titel: `„${s.name}“ entfernen?`,
            text: 'Bereits erfasste Einträge bleiben erhalten.',
            knopf: 'Entfernen', gefahr: true,
          })) return;
          s.geloescht = true; // nur ausblenden, damit alte Einträge ihren Namen behalten
          await db.speichereSchnellbuttons(liste);
          app.neuZeichnen();
        },
      }, icon('x')),
    ))),
    el('form', {
      class: 'sb-neu',
      onsubmit: async (e) => {
        e.preventDefault();
        const n = name.value.trim();
        if (!n) return;
        liste.push({ id: db.neueId().slice(0, 8), name: n, wert: Number(wert.value) });
        await db.speichereSchnellbuttons(liste);
        toast(`„${n}“ hinzugefügt.`);
        app.neuZeichnen();
      },
    }, name, wert, el('button', { class: 'knopf', type: 'submit' }, icon('plus'), 'Hinzufügen')),
  );
}

// Dialog "Neue Klasse". Die Klasse kommt in einen vorhandenen Raum (dann geht es
// gleich zu den SuS) oder bekommt einen neuen (dann zuerst die Sitzplätze antippen).
export async function neueKlasseDialog() {
  // Schule vorschlagen: die der gerade geöffneten Klasse, oder die einzige
  const schuleId = aktuelleKlasse()?.schuleId ?? (state.schulen.length === 1 ? state.schulen[0].id : null);
  const f = klassenFelder({ schuljahr: schuljahrText(), schuleId }, await db.ladeFaecher());
  const raeume = await db.ladeRaeume();

  const neuerName = el('input', { maxlength: 40, placeholder: 'z. B. Raum 12 oder EDV Nord' });
  const neuerRaum = feld(raeume.length ? 'Name des neuen Raums' : 'Raum', neuerName);
  const wahl = el('select', { required: true, onchange: zeigeNeuenRaum },
    el('option', { value: '', text: '– Raum wählen –' }),
    raeume.map((r) => el('option', { value: r.id, text: r.name })),
    el('option', { value: 'neu', text: '+ Neuer Raum' }));
  if (raeume.length === 0) wahl.value = 'neu'; // noch kein Raum: nur nach dem Namen fragen
  // Das Namensfeld gibt es nur bei "Neuer Raum" (ausgeblendet darf es kein Pflichtfeld sein)
  function zeigeNeuenRaum() {
    neuerRaum.hidden = wahl.value !== 'neu';
    neuerName.required = wahl.value === 'neu';
  }
  zeigeNeuenRaum();

  const ergebnis = await zeigeDialog({
    titel: 'Neue Klasse',
    inhalt: [...f.elemente, raeume.length ? feld('Raum', wahl) : null, neuerRaum],
    knoepfe: [{ text: 'Abbrechen' }, { text: 'Anlegen', wert: 'ok', primaer: true }],
  });
  if (ergebnis !== 'ok') return;

  const werte = f.werte();
  const neu = wahl.value === 'neu';
  const raum = neu
    ? await db.legeRaumAn({ name: neuerName.value.trim() || `Raum ${werte.name}` })
    : raeume.find((r) => r.id === wahl.value);
  const klasse = await db.legeKlasseAn({ ...werte, raumId: raum.id });
  state.klassen = await db.ladeKlassen();
  state.klasseId = klasse.id;
  state.ansicht = neu ? 'raum' : 'schueler';
  state.raumId = neu ? raum.id : null; // neuer Raum: gleich in dessen Editor
  state.auswahl = null;
  await db.speichereEinstellung('letzteKlasse', klasse.id);
  await app.neuZeichnen();
  toast(neu ? 'Klasse angelegt. Tippe jetzt die Sitzplätze an.' : 'Klasse angelegt. Trage jetzt die SuS ein.', { dauer: 3500 });
}

// Die Eingabefelder einer Klasse (für Dialog und Ansicht).
// Die Auswahl "Schule" gibt es erst, wenn mindestens eine Schule angelegt ist.
// Beim Fach schlägt das Feld die Fächer aus dem Stundenplan vor (frei tippen geht trotzdem).
function klassenFelder(k, faecher = []) {
  const name = el('input', { required: true, maxlength: 30, value: k.name || '', placeholder: 'z. B. 1a GWB' });
  const vorschlaege = el('datalist', { id: 'fach-vorschlaege' }, faecher.map((f) => el('option', { value: f.name })));
  const fach = el('input', { value: k.fach || '', placeholder: 'z. B. Informatik', list: 'fach-vorschlaege', autocomplete: 'off' });
  const schuljahr = el('input', { value: k.schuljahr || '', placeholder: 'z. B. 2026/27' });
  const schule = state.schulen.length ? el('select', {},
    el('option', { value: '', text: '– keine Schule –' }),
    state.schulen.map((s) => el('option', { value: s.id, text: s.name })),
  ) : null;
  if (schule) schule.value = k.schuleId || '';
  return {
    elemente: [
      feld('Name', name),
      el('div', { class: 'feld-reihe' },
        feld('Fach (optional)', fach),
        feld('Schuljahr (optional)', schuljahr),
      ),
      vorschlaege,
      schule ? feld('Schule', schule) : null,
    ],
    werte: () => ({
      name: name.value.trim(),
      fach: fach.value.trim(),
      schuljahr: schuljahr.value.trim(),
      ...(schule ? { schuleId: schule.value || null } : {}),
    }),
  };
}

// Wann beginnt das 2. Semester? (Für die Zeiträume "1. Semester" und "2. Semester")
async function semesterKarte() {
  const sj = schuljahrVon();
  const datum = el('input', {
    type: 'date', required: true, value: semester2Beginn(sj), min: `${sj + 1}-01-01`, max: `${sj + 1}-06-30`,
  });
  return el('form', {
    class: 'karte',
    onsubmit: async (e) => {
      e.preventDefault();
      const eigene = { ...await db.ladeEinstellung('semester2', {}), [sj]: datum.value };
      await db.speichereEinstellung('semester2', eigene);
      setzeSemester2(eigene);
      toast('Gespeichert.');
      app.neuZeichnen();
    },
  },
    kartenKopf('kalender', 'Semester'),
    el('p', { class: 'hinweis', text: 'Bis zu diesem Tag zählen Einträge zum 1. Semester, ab dann zum 2. Semester. Vorgeschlagen ist der Montag nach den Tiroler Semesterferien.' }),
    feld(`Beginn des 2. Semesters ${schuljahrText(sj)}`, datum),
    el('button', { class: 'knopf primaer', type: 'submit', text: 'Speichern' }),
  );
}

// Zeigt, ob der Browser die Daten dauerhaft aufbewahrt und wie viel Platz sie brauchen
async function speicherInfo() {
  const dauerhaft = await db.dauerhaftSpeichern();
  let belegt = '';
  if (navigator.storage?.estimate) {
    const { usage } = await navigator.storage.estimate();
    belegt = ` · belegt ca. ${(usage / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  }
  return el('div', { class: 'karte' },
    kartenKopf('speicher', 'Speicher'),
    el('p', { class: 'hinweis', text: 'Alle Daten liegen nur auf diesem Gerät. Nichts wird ins Internet übertragen.' }),
    dauerhaft
      ? el('p', { class: 'status gut' }, icon('haken'), 'Dauerhafte Speicherung aktiv' + belegt)
      : el('p', { class: 'status warnung', text: 'Dauerhafte Speicherung nicht bestätigt' + belegt }),
  );
}
