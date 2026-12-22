// noten.js – Notenvorschlag berechnen (ohne Oberfläche, gut testbar).
//
// So entsteht der Vorschlag:
//   1. Jeder Mitarbeitseintrag und jede Bewertung einer Leistungskontrolle wird in eine Note
//      von 1 bis 5 übersetzt ("+" = 1, "18/24" = 75 % = 2 …).
//   2. Pro Bereich (Mitarbeit, Test, Heftkontrolle …) wird der Durchschnitt gebildet.
//   3. Die Bereiche werden nach ihrem Gewicht zusammengezählt. Hat jemand in einem Bereich
//      nichts, zählen die übrigen entsprechend mehr.
//
// Verhalten zählt absichtlich NICHT: Es darf in Österreich nicht in die Leistungsbeurteilung
// einfließen (§ 18 Abs. 5 SchUG).

import { LEISTUNG } from './beobachtung.js';

// Einstellungen für den Notenvorschlag (pro Klasse änderbar)
export const NOTEN_STANDARD = {
  mitarbeit: 2,                         // Gewicht der Mitarbeit
  arten: { schularbeit: 3, test: 2 },   // Gewicht je Art der Leistungskontrolle (klein geschrieben), sonst 1
  plus: 1, passt: 3, minus: 5,          // welche Note + / ✓ / − bei der Mitarbeit zählen
  sammel: true,                         // zählt "Mitarbeit für alle" mit?
  buttons: [],                          // Schnellbuttons (ids), die zur Mitarbeit zählen
  schluessel: [87.5, 75, 62.5, 50],     // ab so viel Prozent gibt es 1, 2, 3, 4
};

export const artSchluessel = (art) => art.trim().toLowerCase();
export const gewichtVon = (einst, art) => einst.arten[artSchluessel(art)] ?? 1;

const WORTE = { 'sehr gut': 1, gut: 2, befriedigend: 3, 'genügend': 4, 'nicht genügend': 5 };

// Prozent -> Note 1–5
function ausProzent(prozent, schluessel) {
  const i = schluessel.findIndex((grenze) => prozent >= grenze);
  return i < 0 ? 5 : i + 1;
}

// Übersetzt eine frei eingetippte Bewertung in eine Note. null = nicht erkennbar (zählt nicht).
//   "2" "2+" "2-" "1-2" "2,5" · "18/24" "85 %" · "+" "~" "-" · "Gut"
export function noteAusText(text, einst) {
  const t = text.trim().toLowerCase().replace(/[−–]/g, '-').replace(/(\d),(\d)/g, '$1.$2');
  if (/^\++$/.test(t)) return einst.plus;
  if (/^-+$/.test(t)) return einst.minus;
  if (/^(~|✓|ok|passt)$/.test(t)) return einst.passt;
  if (WORTE[t]) return WORTE[t];

  let x = /^(\d(?:\.\d+)?)\s*([+-]?)$/.exec(t);          // Note, evtl. mit + oder −
  if (x) {
    const note = Number(x[1]);
    if (note < 1 || note > 5) return null;
    const viertel = x[2] === '+' ? -0.25 : x[2] === '-' ? 0.25 : 0;
    return Math.min(5, Math.max(1, note + viertel));
  }
  x = /^([1-5])\s*-\s*([1-5])$/.exec(t);                 // "1-2" = 1,5
  if (x) return Math.abs(x[1] - x[2]) === 1 ? (Number(x[1]) + Number(x[2])) / 2 : null;

  x = /^(\d+(?:\.\d+)?)\s*%$/.exec(t);                   // Prozent
  if (x) return ausProzent(Number(x[1]), einst.schluessel);

  x = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(t); // Punkte
  // "2/3" kann eine Zwischennote oder 2 von 3 Punkten sein – lieber nicht raten
  if (x && Number(x[2]) > 5) return ausProzent(100 * x[1] / x[2], einst.schluessel);
  return null;
}

const mittel = (liste) => liste.reduce((summe, n) => summe + n, 0) / liste.length;

// Notenvorschlag für EINE Person aus ihren Einträgen im gewählten Zeitraum. Rückgabe:
//   { mitarbeit: { note, anzahl } oder null,
//     arten: Map Schlüssel der Art -> { note, anzahl } (note null = nichts Zählbares),
//     unklar: [Einträge, deren Bewertung nicht erkannt wurde],
//     schnitt: 2.3 oder null, vorschlag: 2 oder null }
export function notenvorschlag(eintraege, einst, schnellbuttons) {
  const wertNote = (wert) => (wert > 0 ? einst.plus : wert < 0 ? einst.minus : einst.passt);
  const zaehlt = new Map(schnellbuttons
    .filter((s) => einst.buttons.includes(s.id)).map((s) => ['sb-' + s.id, s]));

  const mitarbeit = [];
  const arten = new Map(); // Schlüssel -> [Noten]
  const unklar = [];
  for (const b of eintraege) {
    if (b.kategorie === 'mitarbeit') {
      if (!b.sammel || einst.sammel) mitarbeit.push(wertNote(b.wert));
    }
    else if (zaehlt.has(b.kategorie) && b.wert !== 0) mitarbeit.push(wertNote(b.wert));
    else if (b.kategorie === LEISTUNG) {
      const key = artSchluessel(b.art);
      if (!arten.has(key)) arten.set(key, []);
      const note = noteAusText(b.bewertung, einst);
      if (note === null) unklar.push(b);
      else arten.get(key).push(note);
    }
  }

  const zusammen = (liste) => ({ note: liste.length ? mittel(liste) : null, anzahl: liste.length });
  const ergebnis = {
    mitarbeit: zusammen(mitarbeit),
    arten: new Map([...arten].map(([key, liste]) => [key, zusammen(liste)])),
    unklar, schnitt: null, vorschlag: null,
  };
  const teile = [[ergebnis.mitarbeit, einst.mitarbeit],
    ...[...ergebnis.arten].map(([key, teil]) => [teil, gewichtVon(einst, key)])]
    .filter(([teil, gewicht]) => teil.note !== null && gewicht > 0);
  const gesamt = teile.reduce((summe, [, gewicht]) => summe + gewicht, 0);
  if (gesamt > 0) {
    const schnitt = teile.reduce((summe, [teil, gewicht]) => summe + teil.note * gewicht, 0) / gesamt;
    ergebnis.schnitt = Math.round(schnitt * 100) / 100; // auf 2 Stellen, damit Anzeige und Vorschlag zusammenpassen
    ergebnis.vorschlag = Math.round(ergebnis.schnitt);  // ab ,5 die höhere Zahl
  }
  return ergebnis;
}

// 2.25 -> "2,25", 2 -> "2"
export function noteText(note) {
  return note === null ? '' : String(Math.round(note * 100) / 100).replace('.', ',');
}
