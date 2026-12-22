// schuljahr.js – Schuljahreswechsel und Archiv.
//
// "Ins neue Schuljahr" legt eine neue Klasse mit denselben SuS an (Fotos, Notizen und, wenn
// gewünscht, die Sitzordnung). Beobachtungen und Noten bleiben bei der alten Klasse, die ins
// Archiv kommt. Klassen im Archiv haben keinen Tab, lassen sich aber ansehen und zurückholen.

import { state, app } from '../state.js';
import * as db from '../db.js';
import { el, toast, zeigeDialog, bestaetigen, feld, kartenKopf, avatar } from '../util/ui.js';
import { icon } from '../util/icons.js';
import { schuljahrText, schuljahrVon } from '../util/beobachtung.js';

// Klassen und Archiv neu aus der Datenbank laden
export async function klassenNeuLaden() {
  [state.klassen, state.archiv] = await Promise.all([db.ladeKlassen(), db.ladeArchiv()]);
}

// "3a GWB" -> "4a GWB" (nach der 8. Klasse ist Schluss)
export function naechsterName(name) {
  return name.replace(/^([1-7])(?!\d)/, (z) => String(Number(z) + 1));
}

// "2026/27" -> "2027/28"; ohne lesbares Schuljahr das auf heute folgende
// (im September ist das neue Schuljahr schon das laufende)
export function naechstesSchuljahr(text, heute = new Date()) {
  const t = /^\s*(\d{4})/.exec(text || '');
  if (t) return schuljahrText(Number(t[1]) + 1);
  return schuljahrText(schuljahrVon(heute) + (heute.getMonth() >= 8 && heute.getMonth() <= 9 ? 0 : 1));
}

// Karte auf der Seite "Mehr" für die geöffnete Klasse
export function schuljahrKarte(klasse) {
  return el('div', { class: 'karte' },
    kartenKopf('klasse', 'Schuljahreswechsel'),
    el('p', { class: 'hinweis', text: 'Legt eine neue Klasse mit denselben SuS samt Fotos an. Sie beginnt ohne Einträge; die alten Einträge und Noten bleiben im Archiv erhalten.' }),
    el('div', { class: 'leiste fuellen' },
      el('button', { class: 'knopf primaer', onclick: () => neuesSchuljahrDialog(klasse) }, icon('rechts'), 'Ins neue Schuljahr'),
      el('button', { class: 'knopf', onclick: () => archivieren(klasse) }, icon('archiv'), 'Nur archivieren'),
    ),
  );
}

// Karte mit allen Klassen im Archiv (null, wenn keine da ist)
export function archivKarte() {
  if (state.archiv.length === 0) return null;
  return el('div', { class: 'karte' },
    kartenKopf('archiv', 'Archiv'),
    el('ul', { class: 'liste' }, state.archiv.map((k) => el('li', { class: 'sb-eintrag' },
      el('span', { class: 'zeile-text' },
        el('strong', { text: k.name }),
        el('small', { text: [`Schuljahr ${schuljahrText(k.archivJahr)}`, k.fach].filter(Boolean).join(' · ') })),
      el('button', { class: 'knopf klein', text: 'Ansehen', onclick: () => ansehen(k) }),
      el('button', { class: 'knopf klein', text: 'Zurückholen', onclick: () => zurueckholen(k) }),
    ))),
  );
}

// Hinweis über jeder Ansicht, solange eine Klasse aus dem Archiv geöffnet ist
export function archivHinweis(klasse) {
  return el('div', { class: 'tipp' },
    el('span', { class: 'wachsen', text: `„${klasse.name}“ ist im Archiv (Schuljahr ${schuljahrText(klasse.archivJahr)}).` }),
    state.klassen.length ? el('button', {
      class: 'knopf klein', text: 'Schließen', onclick: () => app.klasseWechseln(state.klassen[0].id),
    }) : null,
    el('button', { class: 'knopf klein primaer', text: 'Zurückholen', onclick: () => zurueckholen(klasse) }),
  );
}

async function ansehen(klasse) {
  state.ansicht = 'uebersicht';
  await app.klasseWechseln(klasse.id);
}

async function zurueckholen(klasse) {
  await db.holeAusArchiv(klasse.id);
  await klassenNeuLaden();
  await app.klasseWechseln(klasse.id);
  toast(`„${klasse.name}“ ist wieder bei deinen Klassen.`);
}

async function archivieren(klasse) {
  if (!await bestaetigen({
    titel: `„${klasse.name}“ archivieren?`,
    text: 'Die Klasse verschwindet oben aus der Leiste und aus dem Stundenplan. Es wird nichts gelöscht: Unter „Mehr“ → „Archiv“ kannst du sie ansehen und zurückholen.',
    knopf: 'Archivieren',
  })) return;
  await db.archiviereKlasse(klasse.id);
  await klassenNeuLaden();
  state.ansicht = state.klassen.length ? 'plan' : 'klasse';
  await app.klasseWechseln(state.klassen[0]?.id ?? null);
  toast(`„${klasse.name}“ archiviert.`, { knopf: 'Rückgängig', dauer: 6000, aktion: () => zurueckholen(klasse) });
}

async function neuesSchuljahrDialog(klasse) {
  const personen = await db.ladePersonen(klasse.id);
  const name = el('input', { required: true, maxlength: 30, value: naechsterName(klasse.name) });
  const schuljahr = el('input', { value: naechstesSchuljahr(klasse.schuljahr), placeholder: 'z. B. 2027/28' });
  const haken = new Map(personen.map((p) => [p.id, el('input', { type: 'checkbox', checked: true })]));
  const sitzordnung = el('input', { type: 'checkbox', checked: true });
  const archiv = el('input', { type: 'checkbox', checked: true });

  const ergebnis = await zeigeDialog({
    titel: `„${klasse.name}“ ins neue Schuljahr`,
    breit: true,
    inhalt: [
      el('div', { class: 'feld-reihe' }, feld('Name der neuen Klasse', name), feld('Schuljahr', schuljahr)),
      personen.length ? el('div', { class: 'lk-ueberschrift' },
        el('h3', { text: 'Wer kommt mit?' }),
        el('span', { class: 'hinweis', text: 'Haken entfernen bei allen, die nicht mehr in der Klasse sind' })) : null,
      el('div', { class: 'lk-liste kurz' }, personen.map((p) => el('label', { class: 'lk-person' },
        haken.get(p.id), avatar(p), el('span', { class: 'lk-name', text: `${p.nachname} ${p.vorname}`.trim() })))),
      el('label', { class: 'haken' }, sitzordnung, el('span', { text: 'Raum und Sitzordnung übernehmen' })),
      el('label', { class: 'haken' }, archiv, el('span', { text: `„${klasse.name}“ ins Archiv legen (Einträge und Noten bleiben erhalten)` })),
    ],
    knoepfe: [{ text: 'Abbrechen' }, { text: 'Neue Klasse anlegen', wert: 'ok', primaer: true }],
  });
  if (ergebnis !== 'ok') return;

  const neu = await db.legeFolgeklasseAn(klasse.id, {
    name: name.value.trim(),
    schuljahr: schuljahr.value.trim(),
    personIds: personen.map((p) => p.id).filter((id) => haken.get(id).checked),
    mitSitzordnung: sitzordnung.checked,
    archivieren: archiv.checked,
  });
  await klassenNeuLaden();
  state.ansicht = 'plan';
  state.modus = 'unterricht';
  await app.klasseWechseln(neu.id);
  toast(`„${neu.name}“ angelegt.` + (archiv.checked ? ` „${klasse.name}“ ist jetzt im Archiv.` : ''), { dauer: 4000 });
}
