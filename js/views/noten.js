// noten.js (Ansicht) – Notenvorschlag für alle SuS einer Klasse, dazu die eigene Note.
// Erreichbar über "Übersicht" → "Notenvorschlag". Gerechnet wird in util/noten.js.

import { state, app, aktuelleKlasse, bezugsTag } from '../state.js';
import * as db from '../db.js';
import { el, toast, tipp, zeigeDialog, feld, avatar } from '../util/ui.js';
import { icon } from '../util/icons.js';
import { zeitraumGrenzen, schuljahrVon, schuljahrText, semester2Beginn, fuerDatum, LEISTUNG } from '../util/beobachtung.js';
import { notenvorschlag, noteText, artSchluessel, gewichtVon } from '../util/noten.js';
import { csvUebersicht } from '../util/sicherung.js';

const ZEITEN = [['sem1', '1. Semester'], ['sem2', '2. Semester'], ['schuljahr', 'Ganzes Schuljahr']];

export async function zeichneNoten(container) {
  const klasse = aktuelleKlasse();
  const bezug = bezugsTag();
  const sj = schuljahrVon(bezug);
  // Ohne eigene Wahl: das laufende Semester (im Archiv das ganze Schuljahr)
  const zeit = state.notenZeit ?? (klasse.archiviert ? 'schuljahr' : fuerDatum(bezug.toISOString()) < semester2Beginn(sj) ? 'sem1' : 'sem2');
  const zeitName = `${ZEITEN.find(([id]) => id === zeit)[1]} ${schuljahrText(sj)}`;
  const notenKey = `${sj}-${zeit}`; // unter diesem Schlüssel steht die eigene Note in person.noten
  const { ab, bis } = zeitraumGrenzen(zeit, bezug);
  const [personen, eintraege, schnellbuttons, einst] = await Promise.all([
    db.ladePersonen(klasse.id),
    db.ladeBeobachtungenKlasse(klasse.id, ab, bis),
    db.ladeSchnellbuttons(),
    db.ladeNotenEinstellung(klasse),
  ]);

  container.append(
    el('div', { class: 'leiste' },
      el('button', {
        class: 'knopf klein',
        onclick: () => { state.ansicht = 'uebersicht'; app.neuZeichnen(); },
      }, icon('links'), 'Übersicht'),
      el('h2', { class: 'wachsen', text: 'Notenvorschlag' }),
    ),
    el('div', { class: 'umschalter', role: 'group', 'aria-label': 'Zeitraum' }, ZEITEN.map(([id, name]) => el('button', {
      class: 'umschalter-knopf' + (zeit === id ? ' aktiv' : ''),
      'aria-pressed': String(zeit === id),
      onclick: () => { state.notenZeit = id; app.neuZeichnen(); },
    }, name))),
  );
  if (personen.length === 0) {
    container.append(tipp('Noch keine SuS in dieser Klasse.', 'SuS eintragen',
      () => { state.ansicht = 'schueler'; app.neuZeichnen(); }));
    return;
  }

  // Alle Arten von Leistungskontrollen im Zeitraum: Schlüssel -> Name
  const arten = new Map();
  for (const b of eintraege) if (b.kategorie === LEISTUNG) arten.set(artSchluessel(b.art), b.art.trim());

  const zeilen = personen.map((person) => ({
    person,
    name: `${person.nachname} ${person.vorname}`.trim(),
    v: notenvorschlag(eintraege.filter((b) => b.personId === person.id), einst, schnellbuttons),
  }));

  // ---------- Tabelle ----------
  const gesamt = einst.mitarbeit + [...arten.keys()].reduce((summe, key) => summe + gewichtVon(einst, key), 0);
  const kopf = (text, gewicht) => el('th', { class: 'noten-kopf' }, text,
    el('small', { text: gesamt ? `${Math.round(100 * gewicht / gesamt)} %` : '0 %' }));
  const teilZelle = (teil, gewicht) => el('td', {
    class: 'zahl' + (!teil || teil.note === null || !gewicht ? ' null' : ''),
    title: teil?.anzahl ? `Durchschnitt aus ${teil.anzahl} ${teil.anzahl === 1 ? 'Bewertung' : 'Bewertungen'}` : 'nichts Zählbares eingetragen',
  }, teil && teil.note !== null ? noteText(teil.note) : '–');

  // Eigene Note: wird beim Auswählen sofort gespeichert. Weicht sie vom Vorschlag ab, ist sie markiert.
  function eigeneNote({ person, name, v }) {
    const wahl = el('select', { class: 'eigene-note', 'aria-label': `Deine Note für ${name}` },
      el('option', { value: '', text: '–' }), [1, 2, 3, 4, 5].map((n) => el('option', { value: n, text: String(n) })));
    wahl.value = String(person.noten?.[notenKey] ?? '');
    const markieren = () => wahl.classList.toggle('anders', !!wahl.value && !!v.vorschlag && Number(wahl.value) !== v.vorschlag);
    markieren();
    wahl.addEventListener('change', async () => {
      await db.speichereNoten([[person.id, Number(wahl.value) || null]], notenKey);
      person.noten = { ...person.noten, [notenKey]: Number(wahl.value) || null };
      markieren();
    });
    return wahl;
  }

  const tabelle = el('table', { class: 'tabelle noten' },
    el('thead', {}, el('tr', {},
      el('th', { class: 'name-spalte', text: 'Name' }),
      kopf('Mitarbeit', einst.mitarbeit),
      [...arten].map(([key, name]) => kopf(name, gewichtVon(einst, key))),
      el('th', { class: 'noten-kopf lk-start', text: 'Schnitt' }),
      el('th', { class: 'noten-kopf', text: 'Vorschlag' }),
      el('th', { class: 'noten-kopf', text: 'Deine Note' }),
    )),
    el('tbody', {}, zeilen.map((z) => el('tr', {},
      el('th', { scope: 'row', class: 'name-spalte', title: 'Verlauf ansehen', onclick: () => oeffnePerson(z.person.id) },
        el('span', { class: 'name-zelle' }, avatar(z.person), el('span', { text: z.name }))),
      teilZelle(z.v.mitarbeit, einst.mitarbeit),
      [...arten.keys()].map((key) => teilZelle(z.v.arten.get(key), gewichtVon(einst, key))),
      el('td', { class: 'zahl lk-start', text: z.v.schnitt === null ? '–' : noteText(z.v.schnitt) }),
      el('td', { class: 'zahl vorschlag', text: z.v.vorschlag ?? '–' }),
      el('td', { class: 'zahl' }, eigeneNote(z)),
    ))),
  );

  // Bewertungen, die sich nicht in eine Note übersetzen lassen ("nicht abgegeben", "2/3" …)
  const unklar = zeilen.flatMap((z) => z.v.unklar.map((b) => `${z.name}: „${b.bewertung}“ (${b.art})`));

  container.append(
    el('div', { class: 'leiste uebersicht-kopf' },
      el('p', { class: 'unterzeile', text: 'Der Vorschlag ist nur gerechnet. Die Note legst du in der letzten Spalte selbst fest.' }),
      el('button', {
        class: 'knopf klein primaer',
        onclick: async () => { if (await gewichtungDialog(klasse, einst, arten, schnellbuttons)) app.neuZeichnen(); },
      }, icon('mehr'), 'Gewichtung'),
    ),
    el('div', { class: 'tabelle-huelle', dataset: { scroll: 'noten' } }, tabelle),
    unklar.length ? el('p', { class: 'hinweis' },
      el('strong', { text: unklar.length === 1 ? 'Eine Bewertung zählt nicht mit, ' : `${unklar.length} Bewertungen zählen nicht mit, ` }),
      `weil sie sich nicht in eine Note übersetzen lassen: ${unklar.join(' · ')}`) : null,
    el('p', { class: 'hinweis', text: 'Verhalten fließt nicht ein. Fehlt jemandem ein Bereich, zählen die anderen entsprechend mehr.' }),
    el('div', { class: 'leiste fuellen' },
      el('button', { class: 'knopf klein', onclick: uebernehmen }, icon('haken'), 'Vorschläge übernehmen, wo noch keine Note steht'),
      el('button', {
        class: 'knopf klein',
        onclick: async () => {
          const aktuell = new Map((await db.ladePersonen(klasse.id)).map((p) => [p.id, p.noten?.[notenKey]]));
          csvUebersicht(klasse,
            ['Nachname', 'Vorname', 'Mitarbeit', ...arten.values(), 'Schnitt', 'Vorschlag', 'Note', 'Zeitraum'],
            zeilen.map(({ person, v }) => [person.nachname, person.vorname, noteText(v.mitarbeit.note),
              ...[...arten.keys()].map((key) => noteText(v.arten.get(key)?.note ?? null)),
              noteText(v.schnitt), v.vorschlag ?? '', aktuell.get(person.id) ?? '', zeitName]),
            'Noten');
        },
      }, icon('herunter'), 'Noten als CSV'),
    ),
  );

  async function uebernehmen() {
    const offen = zeilen.filter((z) => z.v.vorschlag && !z.person.noten?.[notenKey]);
    if (offen.length === 0) { toast('Es gibt keinen offenen Vorschlag.'); return; }
    await db.speichereNoten(offen.map((z) => [z.person.id, z.v.vorschlag]), notenKey);
    await app.neuZeichnen();
    toast(offen.length === 1 ? '1 Note übernommen.' : `${offen.length} Noten übernommen.`, {
      knopf: 'Rückgängig', dauer: 8000,
      aktion: async () => {
        await db.speichereNoten(offen.map((z) => [z.person.id, null]), notenKey);
        app.neuZeichnen();
      },
    });
  }
}

function oeffnePerson(id) {
  state.personId = id;
  state.zurueck = 'noten';
  state.ansicht = 'person';
  app.neuZeichnen();
}

// Dialog "Gewichtung". Rückgabe: true, wenn gespeichert wurde.
async function gewichtungDialog(klasse, einst, arten, schnellbuttons) {
  const zahl = (wert, extra = {}) => el('input', { type: 'number', required: true, min: 0, max: 100, step: 'any', value: String(wert), ...extra });

  // ---------- Gewichte mit mitlaufendem Anteil in Prozent ----------
  const gewichte = new Map([['', zahl(einst.mitarbeit)],
    ...[...arten.keys()].map((key) => [key, zahl(gewichtVon(einst, key))])]);
  const anteile = new Map([...gewichte.keys()].map((key) => [key, el('span', { class: 'anteil' })]));
  const rechnen = () => {
    const summe = [...gewichte.values()].reduce((s, e) => s + (Number(e.value) || 0), 0);
    for (const [key, e] of gewichte) anteile.get(key).textContent = summe ? `= ${Math.round(100 * e.value / summe)} %` : '= 0 %';
  };
  gewichte.forEach((e) => e.addEventListener('input', rechnen));
  rechnen();

  // ---------- Was + / ✓ / − zählt, Schnellbuttons, Notenschlüssel ----------
  const note = (wert) => zahl(wert, { min: 1, max: 5 });
  const [plus, passt, minus] = [note(einst.plus), note(einst.passt), note(einst.minus)];
  const sammel = el('input', { type: 'checkbox', checked: einst.sammel });
  const buttons = schnellbuttons.filter((s) => !s.geloescht && s.wert !== 0)
    .map((s) => [s, el('input', { type: 'checkbox', checked: einst.buttons.includes(s.id) })]);
  const schluessel = einst.schluessel.map((g) => zahl(g));
  // Die Grenzen müssen absteigen, sonst gäbe es z. B. nie einen Zweier
  const pruefen = () => schluessel.forEach((e, i) => e.setCustomValidity(
    i > 0 && Number(e.value) >= Number(schluessel[i - 1].value) ? 'Muss kleiner sein als die Grenze davor.' : ''));
  schluessel.forEach((e) => e.addEventListener('input', pruefen));
  const fuerAlle = el('input', { type: 'checkbox' });

  const ergebnis = await zeigeDialog({
    titel: `Gewichtung für „${klasse.name}“`,
    breit: true,
    inhalt: [
      el('p', { class: 'hinweis', text: 'Höhere Zahl = zählt mehr, 0 = zählt nicht. Du kannst auch gleich Prozent eintragen, z. B. 40 und 60.' }),
      el('div', { class: 'gewichte' }, [...gewichte].map(([key, eingabe]) => el('label', { class: 'gewicht' },
        el('span', { class: 'wachsen', text: key ? arten.get(key) : 'Mitarbeit' }), eingabe, anteile.get(key)))),
      arten.size ? null : el('p', { class: 'hinweis', text: 'Tests, Heftkontrollen usw. erscheinen hier, sobald du in diesem Zeitraum eine Leistungskontrolle eingetragen hast.' }),
      el('h3', { text: 'Mitarbeit: welche Note zählt …' }),
      el('div', { class: 'feld-reihe drei' }, feld('+', plus), feld('✓ (passt)', passt), feld('−', minus)),
      el('div', { class: 'gewichte' },
        el('label', { class: 'haken' }, sammel, el('span', { text: '✓ aus „Mitarbeit für alle“ zählt mit' })),
        buttons.map(([s, haken]) => el('label', { class: 'haken' }, haken,
        el('span', { text: `„${s.name}“ zählt als Mitarbeit ${s.wert > 0 ? '+' : '−'}` })))),
      el('h3', { text: 'Punkte und Prozent: ab wie viel Prozent' }),
      el('div', { class: 'feld-reihe vier' }, schluessel.map((e, i) => feld(`Note ${i + 1}`, e))),
      el('label', { class: 'haken' }, fuerAlle, el('span', { text: 'Für alle meine Klassen verwenden' })),
    ],
    knoepfe: [{ text: 'Abbrechen' }, { text: 'Speichern', wert: 'ok', primaer: true }],
  });
  if (ergebnis !== 'ok') return false;

  const { '': mitarbeit, ...neueArten } = Object.fromEntries([...gewichte].map(([key, e]) => [key, Number(e.value)]));
  const neu = {
    mitarbeit,
    arten: { ...einst.arten, ...neueArten }, // Arten, die es in diesem Zeitraum nicht gibt, behalten ihr Gewicht
    plus: Number(plus.value), passt: Number(passt.value), minus: Number(minus.value),
    sammel: sammel.checked,
    buttons: buttons.filter(([, haken]) => haken.checked).map(([s]) => s.id),
    schluessel: schluessel.map((e) => Number(e.value)),
  };
  await db.speichereNotenEinstellung(klasse, neu, fuerAlle.checked);
  // Die geladenen Klassen nachziehen (sonst schriebe "Mehr" → "Speichern" den alten Stand zurück)
  if (!fuerAlle.checked) klasse.noten = neu;
  else for (const k of state.klassen) delete k.noten;
  toast(fuerAlle.checked ? 'Gewichtung für alle Klassen gespeichert.' : 'Gewichtung gespeichert.');
  return true;
}
