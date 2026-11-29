import { t } from '@/lib/i18n'

const ALLERGENS = [
  'Nüsse', 'Erdnüsse', 'Laktose', 'Milcheiweiß (Kasein)', 'Gluten', 'Weizen', 'Ei', 'Soja', 'Fisch', 'Krebstiere', 'Sesam',
  'Sellerie', 'Senf', 'Kichererbsen', 'Hülsenfrüchte', 'Fruktose', 'Histamin', 'Äpfel', 'Steinobst', 'Erdbeeren', 'Tomaten',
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
// as "Lacktose"; without text, the most common ones.
export function allergySuggestions(typed: string, taken: string[]): string[] {
  const term = plain(typed)
  const used = new Set(taken.map(plain))
  const names = ALLERGENS.map((a) => t(a)).filter((a) => !used.has(plain(a)))
  if (!term) return names.slice(0, 6)
  return names
    .filter((a) => {
      const words = a.split(/[\s()]+/).filter(Boolean).map(plain)
      return words.some((w) => w.startsWith(term) || (term.length >= 4 && distance(w.slice(0, Math.max(term.length, w.length - 1)), term) <= 2))
    })
    .slice(0, 5)
}
