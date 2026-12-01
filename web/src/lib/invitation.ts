import { greeting, guestNames } from '@/lib/format'
import type { InviteLink, InvitePerson } from '@/lib/types'

export const MAX_PERSONS = 10

// Used until the couple writes their own text. It goes to the guests as it
// is, so it is not translated.
export const DEFAULT_MESSAGE = '{anrede} wir heiraten und möchten {dich|euch} dabeihaben. {Deine|Eure} Einladung: {link}'

export const codeUrl = (code: string) => `${window.location.origin}/join-us?code=${code}`

export function inviteMessage(template: string | undefined, link: InviteLink) {
  const values: Record<string, string> = {
    anrede: greeting(link.guests, link.salutation),
    namen: guestNames(link.guests),
    link: codeUrl(link.code),
    code: link.code,
  }
  const one = link.guests.length === 1
  return (template?.trim() || DEFAULT_MESSAGE)
    .replace(/\{(anrede|namen|link|code)\}/g, (_, key: string) => values[key])
    // {deine|eure}: the first word for one person, the second for several.
    .replace(/\{([^{}|]*)\|([^{}|]*)\}/g, (_, single: string, plural: string) => (one ? single : plural))
    .trim()
}

// The note as typed, so allergies keep their capital letters.
const notesOf = (notes: string, lower: string) => notes.split(',').map((n) => n.trim()).find((n) => n.toLowerCase() === lower) ?? lower

export interface ParsedLine {
  text: string
  persons: InvitePerson[]
  salutation: '' | 'liebe' | 'lieber'
  error: '' | 'name' | 'many' | 'note'
}

// "ron (vegan), harry (ohne Nüsse), somekid(kid,1y)": one invitation, persons
// split by commas, notes about a person in brackets.
export type NoteKind = 'gender' | 'child' | 'diet' | 'allergy' | 'plus'

// What a note in brackets means; anything unknown is an allergy.
export function noteKind(note: string): NoteKind {
  const n = note.trim().toLowerCase()
  if (n === 'm' || n === 'w' || n === 'f') return 'gender'
  if (n === '+1') return 'plus'
  if (n === 'kid' || n === 'kind' || /^(?:kind|kid)?\s*(\d{1,2})\s*(y|j|jahre?)?$/.test(n)) return 'child'
  if (['alles', 'isst alles', 'vegetarisch', 'vegetarian', 'vegan'].includes(n)) return 'diet'
  return 'allergy'
}

export function parseLine(text: string): ParsedLine {
  const line: ParsedLine = { text, persons: [], salutation: '', error: '' }
  for (const part of text.match(/[^,(]*(\([^)]*\))?[^,(]*/g) ?? []) {
    if (!part.trim()) continue
    const [, name, notes] = /^([^(]*)(?:\(([^)]*)\))?\s*$/.exec(part) ?? []
    if (name === undefined || !name.trim()) return { ...line, error: 'name' }
    const person: InvitePerson = { name: name.trim().replace(/\s+/g, ' '), isChild: false, age: 0 }
    for (const note of (notes ?? '').split(',').map((n) => n.trim().toLowerCase()).filter(Boolean)) {
      const age = /^(?:kind|kid)?\s*(\d{1,2})\s*(y|j|jahre?)?$/.exec(note)
      if (note === 'kid' || note === 'kind') person.isChild = true
      else if (age && Number(age[1]) <= 17) Object.assign(person, { isChild: true, age: Number(age[1]) })
      else if (note === 'alles' || note === 'isst alles') person.diet = 'none'
      else if (note === 'vegetarisch' || note === 'vegetarian') person.diet = 'vegetarian'
      else if (note === 'vegan') person.diet = 'vegan'
      else if (/^(ohne|allergie:?)\s+\S/.test(note)) {
        const allergy = note.replace(/^(ohne|allergie:?)\s+/, '')
        const original = /^(?:ohne|allergie:?)\s+(.*)$/i.exec(notesOf(notes ?? '', note))?.[1] ?? allergy
        person.allergies = person.allergies ? `${person.allergies}, ${original}` : original
      } else if (note === '+1') person.plusOne = true
      else if (note === 'm') person.gender = 'm'
      else if (note === 'w' || note === 'f') person.gender = 'w'
      else {
        const original = notesOf(notes ?? '', note)
        person.allergies = person.allergies ? `${person.allergies}, ${original}` : original
      }
    }
    line.persons.push(person)
  }
  if (line.persons.length === 0) return { ...line, error: 'name' }
  if (line.persons.length > MAX_PERSONS) return { ...line, error: 'many' }
  if (line.persons.length === 1) line.salutation = line.persons[0].gender === 'm' ? 'lieber' : 'liebe'
  return line
}

// The reverse of parseLine: an invitation as one editable line.
export function formatLine(link: InviteLink) {
  return link.persons
    .map((p, i) => {
      const notes = [
        (p.gender || (i === 0 && link.persons.length === 1 && link.salutation === 'lieber' ? 'm' : '')) || false,
        p.isChild && (p.age > 0 ? `Kind ${p.age}` : 'Kind'),
        p.diet === 'none' && 'Alles',
        p.diet === 'vegetarian' && 'vegetarisch',
        p.diet === 'vegan' && 'vegan',
        p.plusOne && '+1',
        ...(p.allergies ?? '').split(',').map((a) => a.trim()).filter(Boolean),
      ].filter(Boolean)
      return notes.length ? `${p.name} (${notes.join(', ')})` : p.name
    })
    .join(', ')
}

const same = (line: ParsedLine, link: InviteLink) =>
  line.salutation === (link.persons.length === 1 ? link.salutation || 'liebe' : '') &&
  line.persons.length === link.persons.length &&
  line.persons.every((p, i) => p.name === link.persons[i].name && p.isChild === link.persons[i].isChild && p.age === link.persons[i].age &&
      (p.diet || 'none') === (link.persons[i].diet || 'none') && (p.allergies ?? '') === (link.persons[i].allergies ?? '') &&
      (p.gender ?? '') === (link.persons[i].gender ?? '') && !!p.plusOne === !!link.persons[i].plusOne)

export interface ListPlan {
  added: ParsedLine[]
  changed: { link: InviteLink; line: ParsedLine }[]
  removed: InviteLink[]
  // Dropped from the list but already answered, so they stay.
  kept: InviteLink[]
}

// The invitations in the order the list shows them, oldest first.
export function listed(links: InviteLink[]) {
  return links.filter((l) => l.persons.length > 0).reverse()
}

// What has to happen so that the invitations match the edited list. A line
// that still shares a name with an invitation changes it, so its link and
// code stay the same.
export function planList(lines: ParsedLine[], links: InviteLink[]): ListPlan {
  const before = listed(links)
  const left = [...before]
  const open: [ParsedLine, number][] = []
  const inPlace = lines.length === before.length
  lines.forEach((line, i) => {
    // An unreadable line decides nothing yet.
    if (line.error) {
      if (inPlace && left.includes(before[i])) left.splice(left.indexOf(before[i]), 1)
      return
    }
    const at = left.findIndex((l) => same(line, l))
    if (at >= 0) left.splice(at, 1)
    else open.push([line, i])
  })
  const plan: ListPlan = { added: [], changed: [], removed: [], kept: [] }
  // With no line added or removed, a rewritten line is still the same invitation.
  for (const [line, i] of open) {
    const there = inPlace ? left.indexOf(before[i]) : -1
    if (there >= 0) {
      plan.changed.push({ link: left.splice(there, 1)[0], line })
      continue
    }
    const names = new Set(line.persons.map((p) => p.name.toLowerCase()))
    let best = -1
    let most = 0
    left.forEach((l, i) => {
      const shared = l.guests.filter((g) => names.has(g.toLowerCase())).length
      if (shared > most) [best, most] = [i, shared]
    })
    if (best >= 0) plan.changed.push({ link: left.splice(best, 1)[0], line })
    else plan.added.push(line)
  }
  for (const link of left) (link.responses > 0 ? plan.kept : plan.removed).push(link)
  return plan
}
