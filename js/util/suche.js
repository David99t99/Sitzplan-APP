// suche.js – Namen suchen: Suchfeld für die SuS-Liste, die Übersicht und die Leistungskontrolle.
// Während des Tippens werden nur Zeilen aus- und eingeblendet, nichts wird neu gezeichnet
// (sonst verlöre das Suchfeld den Cursor).

import { el } from './ui.js';
import { icon } from './icons.js';

// "Müller-Weiß" -> "muller weiss" (Kleinbuchstaben, ohne Akzente, Bindestrich = Leerzeichen)
const einfach = (text) => text.toLowerCase().replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[-'’,\s]+/g, ' ').trim();

// "Müller" -> "Mueller": So findet auch die Schreibweise ohne Umlaute
const umlauteAls2 = (text) => text.toLowerCase().normalize('NFC')
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');

// Passt die Person zum Suchtext? Jedes getippte Wort muss am ANFANG eines Vor- oder
// Nachnamens stehen, die Reihenfolge ist egal: "hub", "anna h" und "h an" finden Anna Huber.
export function passtZurSuche(person, suche) {
  const name = `${person.vorname} ${person.nachname}`;
  const teile = [...einfach(name).split(' '), ...einfach(umlauteAls2(name)).split(' ')];
  return einfach(suche).split(' ').every((wort) => teile.some((teil) => teil.startsWith(wort)));
}

// Suchfeld, das eine Liste filtert.
//   zeilen:  Map Person -> Element, das aus- oder eingeblendet wird
//   wert:    Suchtext, der schon drinsteht
//   onSuche: wird mit dem neuen Suchtext aufgerufen
//   onEnter: Enter im Suchfeld, bekommt die erste gefundene Person
// Rückgabe: { element, eingabe, leeren }
export function suchfeld({ zeilen, wert = '', onSuche = () => {}, onEnter = () => {} }) {
  const eingabe = el('input', {
    type: 'search', value: wert, placeholder: 'Name suchen …', 'aria-label': 'Name suchen',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search',
  });
  const x = el('button', {
    type: 'button', class: 'suche-x', 'aria-label': 'Suche löschen',
    onclick: () => { leeren(); eingabe.focus(); },
  }, icon('x'));
  const niemand = el('p', { class: 'hinweis', role: 'status', text: 'Niemand mit diesem Namen gefunden.' });

  const treffer = () => [...zeilen.keys()].filter((p) => passtZurSuche(p, eingabe.value));

  function filtern() {
    const gefunden = new Set(treffer());
    for (const [person, zeile] of zeilen) zeile.hidden = !gefunden.has(person);
    x.hidden = !eingabe.value;
    niemand.hidden = gefunden.size > 0;
  }
  function leeren() {
    eingabe.value = '';
    filtern();
    onSuche('');
  }

  eingabe.addEventListener('input', () => { filtern(); onSuche(eingabe.value); });
  eingabe.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); // in einem Dialog nicht gleich speichern
      const [erste] = treffer();
      if (erste && eingabe.value.trim()) onEnter(erste);
    } else if (e.key === 'Escape' && eingabe.value) {
      e.preventDefault(); // nur die Suche leeren, nicht den ganzen Dialog schließen
      leeren();
    }
  });
  filtern();

  return {
    element: el('div', { class: 'suche' }, el('div', { class: 'suche-feld' }, icon('lupe'), eingabe, x), niemand),
    eingabe,
    leeren,
  };
}
