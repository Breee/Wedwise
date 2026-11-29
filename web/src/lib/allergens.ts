import { t } from '@/lib/i18n'

const ALLERGENS = [
  'Nüsse', 'Erdnüsse', 'Laktose', 'Milcheiweiß (Kasein)', 'Gluten', 'Weizen', 'Ei', 'Soja', 'Fisch', 'Krebstiere', 'Sesam',
  'Sellerie', 'Senf', 'Kichererbsen', 'Hülsenfrüchte', 'Fruktose', 'Histamin', 'Äpfel', 'Steinobst', 'Erdbeeren', 'Tomaten',
  'Haselnüsse', 'Walnüsse', 'Mandeln', 'Cashewnüsse', 'Pistazien', 'Kokos', 'Milch', 'Weichtiere (Muscheln)',
  'Lupinen', 'Sulfite', 'Hafer', 'Roggen', 'Gerste', 'Dinkel', 'Mais', 'Buchweizen', 'Mohn', 'Linsen', 'Erbsen',
  'Bohnen', 'Sorbit', 'Kiwi', 'Bananen', 'Zitrusfrüchte', 'Pfirsiche', 'Kirschen', 'Ananas', 'Mango', 'Avocado',
  'Karotten', 'Paprika', 'Knoblauch', 'Zwiebeln', 'Pilze', 'Koriander', 'Zimt', 'Kakao', 'Honig', 'Hefe', 'Alkohol',
  'Koffein', 'Glutamat',
]

const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '')

// Number of single-letter edits between two words.
function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

// Common allergies matching what is being typed, including near misses such
// as "Lacktose".
export function allergySuggestions(typed: string, taken: string[]): string[] {
  const term = plain(typed)
  const used = new Set(taken.map(plain))
  const names = ALLERGENS.map((a) => t(a)).filter((a) => !used.has(plain(a)))
  if (!term) return []
  // Exact beginnings first, then near misses of what has been typed so far.
  const words = (a: string) => a.split(/[\s()]+/).filter(Boolean).map(plain)
  const starts = names.filter((a) => words(a).some((w) => w.startsWith(term)))
  const slack = term.length >= 6 ? 2 : 1
  const near = names.filter(
    (a) => !starts.includes(a) && term.length >= 4 && words(a).some((w) => distance(w.slice(0, term.length), term) <= slack),
  )
  return [...starts, ...near].slice(0, 5)
}
