// aufrufen.js – zwei Hilfen im Unterrichtsmodus:
//   "Aufrufen":            zufällig jemanden aus den Anwesenden wählen
//   "… ohne Eintrag":      Liste der SuS, die schon lange keinen Mitarbeitseintrag haben

import { app } from '../state.js';
import * as db from '../db.js';
import { el, toast, zeigeDialog, avatar, vollerName } from '../util/ui.js';
import { icon } from '../util/icons.js';
import { datumKurz, wertZeichen } from '../util/beobachtung.js';
import { oeffneSchnellmenue } from './schnellmenue.js';

// Wählt zufällig eine Person. Wer seltener dran war, kommt eher: Jeder Aufruf Vorsprung
// gegenüber den am seltensten Aufgerufenen macht es viermal unwahrscheinlicher. Ab zwei
// Aufrufen wird nicht weiter abgestuft, sonst käme nach einer Krankheit dauernd dieselbe Person.
export function auslosen(personen, zufall = Math.random) {
  const anzahl = (p) => p.aufgerufen || 0;
  const min = Math.min(...personen.map(anzahl));
  const gewichte = personen.map((p) => 1 / 4 ** Math.min(2, anzahl(p) - min));
  let los = zufall() * gewichte.reduce((summe, g) => summe + g, 0);
  for (const [i, g] of gewichte.entries()) {
    los -= g;
    if (los < 0) return personen[i];
  }
  return personen.at(-1);
}

// anwesende: alle, die heute nicht als abwesend eingetragen sind
export async function aufrufenDialog(anwesende) {
  if (anwesende.length === 0) {
    toast('Heute sind alle als abwesend eingetragen.', { dauer: 3500 });
    return;
  }
  let uebrig = [...anwesende]; // wer in diesem Fenster noch nicht gezogen wurde
  let person = null;

  const bild = el('div', { class: 'aufruf-person', 'aria-live': 'polite' });
  const dialog = el('dialog', { class: 'dialog aufruf', 'aria-label': 'Zufällig aufrufen' });

  async function ziehen() {
    // "Jemand anderen": Die übersprungene Person war nicht dran, ihr Aufruf zählt nicht
    if (person) await zaehlen(person, -1);
    if (uebrig.length === 0) uebrig = anwesende.filter((p) => p !== person || anwesende.length === 1);
    person = auslosen(uebrig);
    uebrig = uebrig.filter((p) => p !== person);
    await zaehlen(person, 1);
    bild.replaceChildren(avatar(person), el('strong', { text: vollerName(person) }));
  }

  // Ein Tipp trägt die Mitarbeit gleich ein und schließt das Fenster
  async function eintragen(wert) {
    dialog.close();
    const b = await db.legeBeobachtungAn({ personId: person.id, klasseId: person.klasseId, kategorie: 'mitarbeit', wert });
    await app.neuZeichnen();
    toast(`${person.vorname}: Mitarbeit ${wertZeichen(wert, 'mitarbeit')}`, {
      knopf: 'Rückgängig', dauer: 5000,
      aktion: async () => { await db.loescheBeobachtung(b.id); await app.neuZeichnen(); toast('Eintrag entfernt.'); },
    });
  }
  const knopf = (art, symbol, wert, text) => el('button', {
    class: 'pm ' + art, title: text, 'aria-label': text, onclick: () => eintragen(wert),
  }, icon(symbol));

  dialog.append(el('div', { class: 'aufruf-inhalt' },
    bild,
    el('div', { class: 'pm-knoepfe' },
      knopf('plus', 'plus', 1, 'Mitarbeit plus'),
      knopf('passt', 'haken', 0, 'Mitarbeit passt'),
      knopf('minus', 'minus', -1, 'Mitarbeit minus')),
    el('div', { class: 'leiste fuellen' },
      el('button', { class: 'knopf', text: 'Schließen', onclick: () => dialog.close() }),
      anwesende.length > 1 ? el('button', { class: 'knopf', onclick: nochmal }, icon('wuerfel'), 'Jemand anderen') : null),
  ));
  // Knopf kurz sperren, damit ein Doppelklick nicht zwei Personen auf einmal zieht
  async function nochmal(e) {
    const k = e.currentTarget;
    k.disabled = true;
    await ziehen();
    k.disabled = false;
    k.focus();
  }
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());

  await ziehen();
  document.body.append(dialog);
  dialog.showModal();
}

async function zaehlen(person, um) {
  person.aufgerufen = Math.max(0, (person.aufgerufen || 0) + um);
  await db.speichereAufrufe(person.id, person.aufgerufen);
}

// Liste "Lange kein Eintrag". luecken: [{ person, letzter }], am längsten zuerst.
// Antippen öffnet das Schnellmenü der Person.
export async function lueckenDialog(luecken, wochen, heute) {
  const id = await zeigeDialog({
    titel: 'Lange kein Mitarbeitseintrag',
    inhalt: [
      el('p', { class: 'hinweis', text: `Kein eigenes +, ✓ oder − seit ${wochen === 1 ? 'einer Unterrichtswoche' : wochen + ' Unterrichtswochen'}. „Mitarbeit für alle“ und Wochen ohne Einträge in der Klasse (z. B. Ferien) zählen nicht. Einstellen unter „Mehr“.` }),
      el('ul', { class: 'liste' }, luecken.map(({ person, letzter }) => el('li', {},
        el('button', { type: 'button', class: 'zeile', onclick: (e) => e.currentTarget.closest('dialog').close(person.id) },
          avatar(person),
          el('span', { class: 'zeile-text' },
            el('strong', { text: vollerName(person) }),
            el('small', { text: letzter ? `zuletzt am ${datumKurz(letzter, true)}` : 'in diesem Schuljahr noch keiner' })),
          el('span', { class: 'pfeil' }, icon('rechts')))))),
    ],
    knoepfe: [{ text: 'Schließen', primaer: true }],
  });
  const person = luecken.find((l) => l.person.id === id)?.person;
  if (person) oeffneSchnellmenue(person, heute.get(person.id));
}
