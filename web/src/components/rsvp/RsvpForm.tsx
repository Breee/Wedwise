import { useEffect, useRef, useState } from 'react'
import { t } from '@/lib/i18n'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { CheckCircle2, ChevronRight, Clock, KeyRound, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { meQuery, publicContentQuery, rsvpQuery } from '@/lib/queries'
import { DIET_OPTIONS, guestNames } from '@/lib/format'
import { allergySuggestions } from '@/lib/allergens'
import type { Attendee, ContributionRequest, GuestView, InvitePerson, RsvpStatus, RsvpSubmit } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { GENRES, NEEDS_OPTIONS, genreIcon, SongSearch, type Track, formatNeeds, joinList, parseNeeds, splitList } from '@/components/rsvp/music'
import { MESSENGERS, MessengerIcon } from '@/lib/contact'
import { rememberToken } from '@/lib/remember'
import { createKey, webauthnSupported } from '@/lib/webauthn'
import { PasskeyHelp } from '@/components/PasskeyHelp'
import { InstallApp } from '@/components/public/InstallApp'
import { GuestNotifications, Option } from '@/components/public/Notifications'

const MAX_ATTENDEES = 10

export function RsvpHeader() {
  return (
    <div className="mb-10 hidden text-center sm:block">
      <p className="text-xs font-medium tracking-[0.35em] text-primary uppercase">{t('Rückmeldung')}</p>
      <h1 className="mt-3 text-5xl">{t('Seid ihr dabei?')}</h1>
      <p className="mt-3 text-muted-foreground">{t('Wir freuen uns auf eure Antwort.')}</p>
    </div>
  )
}

export type FormProps = {
  /** Existing response to edit. */
  initial?: GuestView
  /** Invite link token used for new responses. */
  link?: string
  /** Persons the invite link names; they prefill a new response. */
  guests?: string[]
  persons?: InvitePerson[]
  onDone: (view: GuestView) => void
}

const req = <span aria-hidden className="text-destructive">*</span>

// Picking a suggestion leaves a comma for the next entry.
const tidy = (text: string) => text.replace(/[\s,]+$/, '').trim()

const newAttendee = (name = ''): Attendee => ({ name, isChild: false, age: 0, photoOk: true, diet: 'none', allergies: '' })
const emptyContribution: ContributionRequest = { title: '', description: '', needs: '', phone: '', messengers: [] }

// A half-filled form survives a reload: the draft stays in this tab until the
// reply is sent or the tab is closed.
const DRAFT_VERSION = 4

type Draft = {
  version: number
  /** When the reply being edited was last saved; a draft for an older state is dropped. */
  base: string
  index: number
  contactName: string
  status: RsvpStatus
  attendees: Attendee[]
  message: string
  genres: string[]
  song: string
  track: Track | null
  wantsContribution: boolean
  contribution: ContributionRequest
  needs: { selected: string[]; other: string }
  plain: boolean | null
  late: number[]
}

function readDraft(key: string, base: string): Draft | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Draft | null
    if (draft?.version === DRAFT_VERSION && draft.base === base && Array.isArray(draft.attendees)) return draft
    sessionStorage.removeItem(key)
  } catch {
    // No storage or a broken draft: start from the saved reply.
  }
  return null
}

const invited = (p: InvitePerson): Attendee => ({ ...newAttendee(p.name), isChild: p.isChild, age: p.age, photoOk: !p.isChild, diet: p.diet || 'none', allergies: p.allergies ?? '' })

export function RsvpForm({ initial, link, guests, persons, onDone }: FormProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: site } = useQuery(publicContentQuery)
  const genreOptions: readonly string[] = site?.event.musicGenres?.length ? site.event.musicGenres : GENRES
  const minutes = site?.event.contributionMinutes || 15

  const draftKey = `wedwise.reply.${link ?? ''}.${initial?.id ?? 'new'}`
  const draftBase = initial?.updatedAt ?? ''
  const [draft] = useState(() => readDraft(draftKey, draftBase))

  const [contactName, setContactName] = useState(draft?.contactName ?? initial?.contactName ?? (guests?.length ? guestNames(guests) : ''))
  const [status, setStatus] = useState<RsvpStatus>(draft?.status ?? initial?.status ?? 'yes')
  const [attendees, setAttendees] = useState<Attendee[]>(draft?.attendees ?? (initial?.attendees?.length ? initial.attendees : persons?.length ? persons.map(invited) : [newAttendee()]))
  const [message, setMessage] = useState(draft?.message ?? initial?.message ?? '')
  const [genres, setGenres] = useState<string[]>(draft?.genres ?? splitList(initial?.musicGenres ?? ''))
  const [song, setSong] = useState(draft?.song ?? initial?.musicSong ?? '')
  const [track, setTrack] = useState<Track | null>(draft?.track ?? null)
  const [wantsContribution, setWantsContribution] = useState(draft?.wantsContribution ?? Boolean(initial?.contribution))
  const [contribution, setContribution] = useState<ContributionRequest>(draft?.contribution ?? initial?.contribution ?? emptyContribution)
  const [needs, setNeeds] = useState(() => draft?.needs ?? parseNeeds(initial?.contribution?.needs ?? ''))

  const attending = status === 'yes'
  // A link made for named guests already says who answers and how many they are.
  const known = Boolean(guests?.length && contactName.trim())
  // A link for one person speaks to that person alone.
  const solo = persons?.length === 1
  // A single guest who has not added anyone yet is offered a plus-one.
  const alone = solo && attendees.length === 1 && persons?.[0]?.plusOne === true
  // Guests may add persons unless the couple turned that off; a plus-one always may.
  const closed = site?.content.replyAdd === 'off' && !alone
  // Set while a page was opened from the summary; "Weiter" then leads back there.
  const [review, setReview] = useState(false)
  // Whether everyone eats everything, which skips the question per person.
  const [plain, setPlain] = useState<boolean | null>(draft?.plain ?? null)
  // Persons added at "Fehlt noch jemand?"; they are asked for their name first.
  const [late, setLate] = useState<number[]>(draft?.late ?? [])
  const removeAttendee = (i: number) => {
    setAttendees((l) => l.filter((_, k) => k !== i))
    setLate((l) => l.filter((k) => k !== i).map((k) => (k > i ? k - 1 : k)))
  }
  const asked = (a: Attendee, i: number) => [
    ...(late.includes(i) ? [`name:${i}`] : []),
    ...(plain && attendees.length > 1 && !late.includes(i) ? [] : [`diet:${i}`]),
    ...(a.isChild ? [`age:${i}`, `photo:${i}`] : []),
  ]
  // The invitation list already says what everyone eats: no need for the shortcut question.
  const told = new Set((persons ?? []).filter((p) => p.diet).map((p) => p.name))
  const allTold = attendees.every((a, i) => !late.includes(i) && told.has(a.name))
  const pages: string[] = (attending
    ? ['who', 'status', 'people', 'contribution', 'plan', 'music', 'song', 'message', 'check']
    : ['who', 'status', 'message']
  )
    .filter((p) => (!known || p !== 'who') && (p !== 'plan' || wantsContribution))
    .flatMap((p) => (p === 'people' ? ['people', ...(attendees.length > 1 && !allTold ? ['food'] : []), ...attendees.flatMap(asked), ...(closed ? [] : ['more'])] : [p]))
  const [index, setIndex] = useState(draft?.index ?? 0)
  const sent = useRef(false)
  useEffect(() => {
    if (sent.current) return
    const next: Draft = { version: DRAFT_VERSION, base: draftBase, index, contactName, status, attendees, message, genres, song, track, wantsContribution, contribution, needs, plain, late }
    try {
      sessionStorage.setItem(draftKey, JSON.stringify(next))
    } catch {
      // Without storage the form simply starts over after a reload.
    }
  }, [draftKey, draftBase, index, contactName, status, attendees, message, genres, song, track, wantsContribution, contribution, needs, plain, late])
  const at = Math.min(index, pages.length - 1)
  const page = pages[at]
  const [kind, num] = page.split(':')
  const pi = Number(num)
  const person = num === undefined ? undefined : attendees[pi]
  const who = person?.name.trim() || t('die Person')
  const last = at === pages.length - 1
  const formRef = useRef<HTMLFormElement>(null)
  // Brings the start of the form into view when it is scrolled away; never jumps to the page top.
  const reveal = () =>
    requestAnimationFrame(() => {
      const top = formRef.current?.getBoundingClientRect().top ?? 0
      if (top < 0) formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  const go = (next: number) => {
    setIndex(next)
    reveal()
    requestAnimationFrame(() => {
      const title = formRef.current?.querySelector<HTMLElement>('[data-slot=card-title]')
      if (!title) return
      title.tabIndex = -1
      title.style.outline = 'none'
      title.focus({ preventScroll: true })
    })
  }
  const Step = (_: { n?: number }) => (
    <div className="space-y-2">
      <p className="text-xs font-medium tracking-[0.25em] text-primary uppercase">
        {person ? `${who} · ${t('{n} von {count}', { n: pi + 1, count: attendees.length })}` : '\u00a0'}
      </p>
      <progress className="wed-progress" value={at + 1} max={pages.length} aria-hidden />
    </div>
  )

  const submit = useMutation({
    mutationFn: () => {
      const body: RsvpSubmit = {
        contactName,
        email: initial?.email ?? '',
        phone: initial?.phone ?? '',
        status,
        message,
        musicGenres: attending ? joinList(genres) : '',
        musicSong: attending ? song : '',
        attendees: attending ? attendees
              .filter((a) => a.name.trim())
              .map((a) => ({
                name: a.name,
                isChild: a.isChild,
                age: a.age,
                photoOk: a.photoOk,
                diet: a.diet,
                allergies: tidy(a.allergies),
              }))
          : [],
        contribution: attending && wantsContribution ? { ...contribution, needs: formatNeeds(needs.selected, needs.other) } : null,
      }
      return initial
        ? api.put<GuestView>(`/rsvp/${encodeURIComponent(initial.editToken)}`, body)
        : api.post<GuestView>(`/rsvp/links/${encodeURIComponent(link ?? '')}`, body)
    },
    onSuccess: (view) => {
      sent.current = true
      try {
        sessionStorage.removeItem(draftKey)
      } catch {
        // Nothing was stored.
      }
      queryClient.setQueryData(rsvpQuery(view.editToken).queryKey, view)
      onDone(view)
      queryClient.invalidateQueries({ queryKey: ['rsvp', 'mine'] })
      queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
      if (initial && !link) navigate({ to: '/rsvp', search: { token: view.editToken }, replace: true })
      reveal()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const updateAttendee = (i: number, patch: Partial<Attendee>) =>
    setAttendees((list) => list.map((a, k) => (k === i ? { ...a, ...patch } : a)))

  return (
    <>
      <motion.form
        ref={formRef}
        key={page}
        initial={{ opacity: 0.4 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
        className="flex min-h-[calc(100svh-1rem)] flex-col gap-6 sm:min-h-0"
        onSubmit={(e) => {
          e.preventDefault()
          if (page === 'plan' && contribution.messengers.length === 0) {
            toast.error(t('Bitte mindestens einen Messenger auswählen.'))
            return
          }
          if (page === 'people' && attendees.some((a) => !a.name.trim())) {
            toast.error(t('Bitte für jede Person einen Namen eintragen.'))
            return
          }
          if (page === 'food' && plain === null) {
            toast.error(t('Bitte wählt eine Antwort.'))
            return
          }
          if (last) submit.mutate()
          else if (review) {
            setReview(false)
            go(pages.length - 1)
          } else go(at + 1)
        }}
      >
        {page === 'who' && <Card>
          <CardHeader>
            {Step({ n: 1 })}
            <CardTitle>{t('Wer antwortet?')}</CardTitle>
            <CardDescription>{t('Eine Antwort pro Haushalt genügt.')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="contactName">{t('Name')} {req}</Label>
              <Input id="contactName" placeholder={t('z. B. Familie Müller oder Anna & Ben')} autoCapitalize="words" value={contactName} onChange={(e) => setContactName(e.target.value)} required autoComplete="name" enterKeyHint="next" />
            </div>
          </CardContent>
        </Card>}

        {page === 'status' && <Card>
          <CardHeader>
            {Step({ n: 2 })}
            <CardTitle>{solo ? t('Kommst du?') : t('Kommt ihr?')}</CardTitle>
          </CardHeader>
          <CardContent>
            <RadioGroup value={status} onValueChange={(v) => setStatus(v as RsvpStatus)} className="grid gap-3 sm:grid-cols-2">
              {(
                [
                  ['yes', solo ? t('Ja, ich komme!') : t('Ja, wir kommen!')],
                  ['no', t('Leider nicht')],
                ] as const
              ).map(([v, label]) => (
                <Label
                  key={v}
                  htmlFor={`status-${v}`}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border p-4 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-accent/60"
                >
                  <RadioGroupItem id={`status-${v}`} value={v} />
                  {label}
                </Label>
              ))}
            </RadioGroup>
          </CardContent>
        </Card>}

        {page === 'people' && (
          <Card>
            <CardHeader>
              {Step({ n: 3 })}
              <CardTitle>{t('Wer kommt?')}</CardTitle>
              <CardDescription>{t('Entfernt, wer nicht kommen kann.')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {attendees.map((a, i) => (
                <div key={i} className="space-y-2 rounded-lg border bg-background/60 p-3">
                  <div className="flex items-center gap-1">
                    <Input id={`name-${i}`} aria-label={t('{n}. Person', { n: i + 1 })} placeholder={`${t('{n}. Person', { n: i + 1 })} *`} value={a.name} onChange={(e) => updateAttendee(i, { name: e.target.value })} required autoCapitalize="words" enterKeyHint="done" />
                    <Label className="ml-2 flex min-h-11 shrink-0 items-center gap-2 font-normal">
                      <Checkbox checked={a.isChild} onCheckedChange={(v) => updateAttendee(i, { isChild: v === true, photoOk: v !== true })} />
                      {t('Kind')}
                    </Label>
                    {attendees.length > 1 && (
                      <Button type="button" variant="ghost" size="icon" className="-mr-2 size-11 shrink-0 text-muted-foreground sm:size-9" title={t('Entfernen')} aria-label={t('Entfernen')} onClick={() => removeAttendee(i)}>
                        <X className="size-4" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
              {attendees.length < MAX_ATTENDEES && !closed && (
                <div className="space-y-2">
                  <p className="font-medium">{t('Fehlt jemand?')}</p>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={() => {
                      const next = attendees.length
                      setAttendees((l) => [...l, newAttendee()])
                      requestAnimationFrame(() => document.getElementById(`name-${next}`)?.focus())
                    }}
                  >
                    <Plus className="size-4" /> {t('Person hinzufügen')}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {page === 'food' && (
          <Card>
            <CardHeader>
              {Step({})}
              <CardTitle>{t('Essen alle alles, ohne Allergien oder Unverträglichkeiten?')}</CardTitle>
              <CardDescription>{t('Also niemand vegetarisch, vegan oder mit einer Allergie. Sonst fragen wir für jede Person einzeln.')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <Button type="button" variant={plain === true ? 'default' : 'outline'} className={choice} aria-pressed={plain === true} onClick={() => { setPlain(true); setAttendees((l) => l.map((a, i) => (late.includes(i) ? a : { ...a, diet: 'none', allergies: '' }))) }}>
                {t('Ja, alle')}
              </Button>
              <Button type="button" variant={plain === false ? 'default' : 'outline'} className={choice} aria-pressed={plain === false} onClick={() => setPlain(false)}>
                {t('Nein, nicht alle')}
              </Button>
            </CardContent>
          </Card>
        )}

        {kind === 'name' && person && (
          <Card>
            <CardHeader>
              {Step({})}
              <CardTitle>{t('Wer fehlt noch?')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Input id="late-name" aria-label={t('Name')} placeholder={`${t('Name')} *`} value={person.name} onChange={(e) => updateAttendee(pi, { name: e.target.value })} required autoCapitalize="words" enterKeyHint="next" />
              <div className="grid grid-cols-2 gap-3">
                <Button type="button" variant={person.isChild ? 'outline' : 'default'} className="h-12" aria-pressed={!person.isChild} onClick={() => updateAttendee(pi, { isChild: false, photoOk: true })}>
                  {t('Erwachsen')}
                </Button>
                <Button type="button" variant={person.isChild ? 'default' : 'outline'} className="h-12" aria-pressed={person.isChild} onClick={() => updateAttendee(pi, { isChild: true, photoOk: false })}>
                  {t('Kind')}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {kind === 'diet' && person && (
          <Card>
            <CardHeader>
              {Step({})}
              <CardTitle>{t('Was isst {name}?', { name: who })}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              {DIET_OPTIONS.filter((o) => o.value !== 'other' || person.diet === 'other').map((o) => {
                const on = (person.diet || 'none') === o.value
                return (
                  <Button key={o.value} type="button" variant={on ? 'default' : 'outline'} className={choice} aria-pressed={on} onClick={() => updateAttendee(pi, { diet: o.value as Attendee['diet'] })}>
                    {o.label}
                  </Button>
                )
              })}
              <div className="mt-2 space-y-2">
                <Label htmlFor="allergies">{t('Allergien & Unverträglichkeiten')} <span className="font-normal text-muted-foreground">{t('(optional)')}</span></Label>
                <AllergyField key={pi} value={person.allergies} onChange={(allergies) => updateAttendee(pi, { allergies })} />
              </div>
            </CardContent>
          </Card>
        )}

        {kind === 'age' && person && (
          <Card>
            <CardHeader>
              {Step({})}
              <CardTitle>{t('Wie alt ist {name}?', { name: who })}</CardTitle>
            </CardHeader>
            <CardContent className="flex items-center gap-3">
              <Input id="age" type="number" inputMode="numeric" min={0} max={17} required className="w-24" aria-label={t('Alter')} value={person.age || ''} onChange={(e) => updateAttendee(pi, { age: Math.min(17, Math.max(0, Number(e.target.value) || 0)) })} enterKeyHint="next" />
              <span>{t('Jahre')}</span>
            </CardContent>
          </Card>
        )}

        {kind === 'photo' && person && (
          <Card>
            <CardHeader>
              {Step({})}
              <CardTitle>{t('Dürfen Fotos von {name} gemacht werden?', { name: who })}</CardTitle>
              <CardDescription>{t('Die Fotos bleiben eine private Erinnerung für uns und werden nicht veröffentlicht. Beides ist völlig in Ordnung.')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              <Button type="button" variant={person.photoOk ? 'default' : 'outline'} className={choice} aria-pressed={person.photoOk} onClick={() => updateAttendee(pi, { photoOk: true })}>
                {t('Ja')}
              </Button>
              <Button type="button" variant={person.photoOk ? 'outline' : 'default'} className={choice} aria-pressed={!person.photoOk} onClick={() => updateAttendee(pi, { photoOk: false })}>
                {t('Nein')}
              </Button>
            </CardContent>
          </Card>
        )}

        {page === 'more' && (
          <Card>
            <CardHeader>
              {Step({})}
              <CardTitle>{alone ? t('Bringst du jemanden mit?') : t('Fehlt noch jemand?')}</CardTitle>
              <CardDescription>
                {alone ? t('Partnerin, Partner oder Begleitung? Bring sie oder ihn gern mit.') : attendees.map((a) => a.name.trim()).filter(Boolean).join(', ')}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {attendees.length < MAX_ATTENDEES && (
                <Button
                  type="button"
                  variant="outline"
                  className={choice}
                  onClick={() => {
                    setLate((l) => [...l, attendees.length])
                    setAttendees((l) => [...l, newAttendee()])
                    go(at)
                    requestAnimationFrame(() => document.getElementById('late-name')?.focus())
                  }}
                >
                  <Plus className="size-4" /> {alone ? t('Begleitung hinzufügen') : t('Person hinzufügen')}
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {page === 'contribution' && (
          <Card>
            <CardHeader>
              {Step({ n: 4 })}
              <CardTitle>{solo ? t('Möchtest du einen Beitrag zum Programm leisten?') : t('Möchtet ihr einen Beitrag zum Programm leisten?')}</CardTitle>
              <CardDescription>{solo ? t('Rede, Spiel, Musik, Überraschung – unsere Trauzeugen koordinieren alles und melden sich bei dir.') : t('Rede, Spiel, Musik, Überraschung – unsere Trauzeugen koordinieren alles und melden sich bei euch.')}</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 sm:grid-cols-2">
                <Button type="button" variant={wantsContribution ? 'default' : 'outline'} className="h-12" onClick={() => setWantsContribution(true)}>
                  {t('Ja, gern')}
                </Button>
                <Button type="button" variant={!wantsContribution ? 'default' : 'outline'} className="h-12" onClick={() => setWantsContribution(false)}>
                  {t('Nein')}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {page === 'plan' && (
          <Card>
            <CardHeader>
              {Step({ n: 5 })}
              <CardTitle>{solo ? t('Dein Beitrag') : t('Euer Beitrag')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="flex items-start gap-2 rounded-md bg-accent/50 px-3 py-2 text-sm">
                <Clock className="mt-0.5 size-4 shrink-0 text-primary" />
                {t('Bitte plant maximal ca. {minutes} Minuten ein, damit alle Beiträge Platz finden.', { minutes })}
              </p>
              <div className="space-y-2">
                <Label htmlFor="c-title">{solo ? t('Was hast du vor?') : t('Was habt ihr vor?')} {req}</Label>
                <Input id="c-title" value={contribution.title} onChange={(e) => setContribution({ ...contribution, title: e.target.value })} placeholder={t('z. B. Rede, Spiel, Lied')} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="c-desc">{t('Kurze Beschreibung')} <span className="font-normal text-muted-foreground">{t('(optional)')}</span></Label>
                <Textarea id="c-desc" rows={3} value={contribution.description} onChange={(e) => setContribution({ ...contribution, description: e.target.value })} />
              </div>
              <div className="space-y-3">
                <Label>{solo ? t('Was brauchst du dafür?') : t('Was braucht ihr dafür?')}</Label>
                <div className="flex flex-wrap gap-2">
                  {NEEDS_OPTIONS.map((o) => {
                    const on = needs.selected.includes(o)
                    return (
                      <Button
                        key={o}
                        type="button"
                        size="sm"
                        variant={on ? 'default' : 'outline'}
                        className="rounded-full border border-primary/60"
                        aria-pressed={on}
                        onClick={() => setNeeds((n) => ({ ...n, selected: on ? n.selected.filter((x) => x !== o) : [...n.selected, o] }))}
                      >
                        {t(o)}
                      </Button>
                    )
                  })}
                </div>
                <Input placeholder={t('Sonstiges …')} value={needs.other} onChange={(e) => setNeeds((n) => ({ ...n, other: e.target.value }))} />
              </div>
              <div className="space-y-3">
                <Label>{solo ? t('Wie erreichen dich die Trauzeugen?') : t('Wie erreichen euch die Trauzeugen?')} {req}</Label>
                <div className="flex flex-wrap gap-2">
                  {MESSENGERS.map((m) => {
                    const on = contribution.messengers.some((x) => x.kind === m.id)
                    return (
                      <Button
                        key={m.id}
                        type="button"
                        size="sm"
                        variant={on ? 'default' : 'outline'}
                        className="rounded-full border border-primary/60"
                        aria-pressed={on}
                        onClick={() =>
                          setContribution({
                            ...contribution,
                            messengers: on
                              ? contribution.messengers.filter((x) => x.kind !== m.id)
                              : [...contribution.messengers, { kind: m.id, handle: '' }],
                          })
                        }
                      >
                        <MessengerIcon kind={m.id} className={on ? 'size-4 [&>path]:fill-current' : 'size-4'} />
                        {m.label}
                      </Button>
                    )
                  })}
                </div>
                {contribution.messengers.map((m) => {
                  const meta = MESSENGERS.find((x) => x.id === m.kind)!
                  return (
                    <div key={m.kind} className="flex items-center gap-2">
                      <MessengerIcon kind={m.kind} className="size-5 shrink-0" />
                      <Input
                        aria-label={`${meta.label}: ${t(meta.handleHint)}`}
                        placeholder={t(meta.handleHint)}
                        value={m.handle}
                        required
                        onChange={(e) =>
                          setContribution({
                            ...contribution,
                            messengers: contribution.messengers.map((x) => (x.kind === m.kind ? { ...x, handle: e.target.value } : x)),
                          })
                        }
                      />
                    </div>
                  )
                })}
                {contribution.messengers.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t('Bitte mindestens einen Messenger auswählen.')}</p>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {page === 'music' && (
          <Card>
            <CardHeader>
              {Step({ n: 5 })}
              <CardTitle>{t('Musikwünsche')}</CardTitle>
              <CardDescription>{solo ? t('Was bringt dich auf die Tanzfläche?') : t('Was bringt euch auf die Tanzfläche?')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="flex flex-wrap gap-1.5">
                {genreOptions.map((g) => {
                  const on = genres.includes(g)
                  return (
                    <Button
                      key={g}
                      type="button"
                      size="sm"
                      variant={on ? 'default' : 'outline'}
                      className="min-h-10 rounded-full border border-primary/60 px-2.5 sm:min-h-0"
                      aria-pressed={on}
                      onClick={() => setGenres((l) => (on ? l.filter((x) => x !== g) : [...l, g]))}
                    >
                      <span aria-hidden>{genreIcon(g)}</span> {g}
                    </Button>
                  )
                })}
              </div>
            </CardContent>
          </Card>
        )}

        {page === 'song' && (
          <Card>
            <CardHeader>
              {Step({ n: 6 })}
              <CardTitle className="flex items-center gap-2">
                {solo ? t('Dein Must-play-Song') : t('Euer Must-play-Song')} <span className="text-sm font-normal text-muted-foreground">{t('(optional)')}</span>
              </CardTitle>
              <CardDescription>{solo ? t('Bei welchem Lied musst du einfach tanzen?') : t('Bei welchem Lied müsst ihr einfach tanzen?')}</CardDescription>
            </CardHeader>
            <CardContent>
              <SongSearch value={song} onChange={setSong} chosen={track} onChosen={setTrack} />
            </CardContent>
          </Card>
        )}

        {page === 'message' && <Card>
          <CardHeader>
            {Step({ n: 7 })}
            <CardTitle className="flex items-center gap-2">
              {t('Nachricht an uns')} <span className="text-sm font-normal text-muted-foreground">{t('(optional)')}</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
          </CardContent>
        </Card>}

        {page === 'check' && (
          <Card>
            <CardHeader>
              {Step({})}
              <CardTitle>{t('Stimmt alles?')}</CardTitle>
              <CardDescription>{t('Tippt auf eine Zeile, um sie zu ändern.')}</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y rounded-lg border">
                {[
                  ...attendees.map((a, i) => ({
                    to: pages.includes(`diet:${i}`) ? `diet:${i}` : a.isChild ? `age:${i}` : 'people',
                    label: a.name,
                    value: [
                      a.isChild && (a.age === 1 ? t('Kind, 1 Jahr') : t('Kind, {age} Jahre', { age: a.age })),
                      DIET_OPTIONS.find((o) => o.value === (a.diet || 'none'))?.label,
                      tidy(a.allergies),
                      a.isChild && (a.photoOk ? t('Fotos erlaubt') : t('Keine Fotos')),
                    ].filter(Boolean).join(' · '),
                  })),
                  { to: 'contribution', label: t('Beitrag'), value: wantsContribution ? contribution.title : t('Nein') },
                  { to: 'music', label: t('Musikwünsche'), value: genres.join(', ') || '–' },
                  { to: 'song', label: t('Must-play-Song'), value: song || '–' },
                  { to: 'message', label: t('Nachricht an uns'), value: message.trim() || '–' },
                ].map((row, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left"
                      onClick={() => {
                        setReview(true)
                        go(pages.indexOf(row.to))
                      }}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{row.label}</span>
                        <span className="block truncate text-sm text-muted-foreground">{row.value}</span>
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        <div className="sticky bottom-0 z-10 -mx-4 mt-auto bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:static sm:mx-0 sm:bg-transparent sm:p-0 sm:pt-2 sm:backdrop-blur-none">
          <div className="flex gap-3">
            {at > 0 && (
              <Button
                type="button"
                size="lg"
                variant="outline"
                onClick={() => {
                  // A person added without a name was not meant.
                  if (kind === 'name' && !person?.name.trim()) removeAttendee(pi)
                  else go(at - 1)
                }}
              >
                {t('Zurück')}
              </Button>
            )}
            <Button type="submit" size="lg" className="flex-1 shadow-lg sm:shadow-none" disabled={submit.isPending}>
              {!last ? t('Weiter') : submit.isPending ? t('Wird gesendet…') : initial ? t('Antwort aktualisieren') : t('Antwort absenden')}
            </Button>
          </div>
          {last && <p className="mt-2 text-center text-xs text-muted-foreground">{solo ? t('Deine Angaben sehen nur wir und unsere Trauzeugen.') : t('Eure Angaben sehen nur wir und unsere Trauzeugen.')}</p>}
        </div>
      </motion.form>
    </>
  )
}

const choice = 'h-14 w-full justify-start px-4 text-base'

// Allergies as free text; the word being typed gets matching suggestions.
// Finished entries show as pills; the field only holds the one being typed.
function AllergyField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [items, setItems] = useState(() => value.split(',').map((x) => x.trim()).filter(Boolean))
  const [draft, setDraft] = useState('')
  const [typing, setTyping] = useState(false)
  const save = (list: string[], text: string) => {
    setItems(list)
    setDraft(text)
    onChange([...list, text.trim()].filter(Boolean).join(', '))
  }
  const add = (text: string) => {
    const entry = text.replace(/,/g, ' ').trim()
    const known = items.some((i) => i.toLowerCase() === entry.toLowerCase())
    save(entry && !known ? [...items, entry] : items, '')
  }
  const suggestions = typing ? allergySuggestions(draft.trim(), items) : []
  return (
    <div className="space-y-2">
      {items.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {items.map((item, i) => (
            <li key={item} className="flex items-center gap-1 rounded-full border bg-secondary/60 py-1 pr-1 pl-3 text-sm">
              {item}
              <button
                type="button"
                className="flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-accent"
                aria-label={t('{name} entfernen', { name: item })}
                onClick={() => save(items.filter((_, j) => j !== i), draft)}
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="relative">
        <Input
          id="allergies"
          placeholder={items.length ? t('Noch etwas?') : t('Zum Beispiel Nüsse')}
          value={draft}
          onChange={(e) => {
            setTyping(true)
            const text = e.target.value
            if (text.includes(',')) add(text)
            else save(items, text)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add(draft)
            }
          }}
          onBlur={() => {
            setTyping(false)
            add(draft)
          }}
          autoComplete="off"
          enterKeyHint="done"
        />
        {suggestions.length > 0 && (
          <ul className="absolute inset-x-0 top-full z-20 mt-1 divide-y rounded-md border bg-popover shadow-md">
            {suggestions.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center px-3 text-left text-sm hover:bg-accent"
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => add(s)}
                >
                  {s}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export function Done({ view, onEdit }: { view: GuestView; onEdit: () => void }) {
  useEffect(() => rememberToken(view.editToken), [view.editToken])
  const signedIn = useQuery(meQuery).data?.authenticated === true
  return (
    <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }}>
      <Card>
        <CardContent className="space-y-6 py-10">
          <div className="space-y-3 text-center">
            <CheckCircle2 className="mx-auto size-12 text-primary" />
            <h2 className="text-4xl">{t('Vielen Dank!')}</h2>
            <p className="text-muted-foreground">
              {view.status === 'no'
                ? t('Schade, dass ihr nicht dabei sein könnt. Wir denken an euch.')
                : t('Eure Rückmeldung ist angekommen. Wir freuen uns riesig auf euch!')}
            </p>
            {view.contribution && <p className="text-sm text-muted-foreground">{t('Euer Beitrag wurde an die Trauzeugen weitergeleitet.')}</p>}
          </div>
          <Button asChild size="lg" className="w-full">
            <Link to="/">{t('Alle Infos zur Hochzeit ansehen')}</Link>
          </Button>
          <div>
            <p className="text-xs font-medium tracking-widest text-muted-foreground uppercase">{t('Wenn ihr mögt')}</p>
            <ul className="divide-y">
              <GuestNotifications compact />
              <InstallApp compact />
              {signedIn && <SavePasskey />}
            </ul>
          </div>
          <p className="text-center text-sm text-muted-foreground">
            {t('Etwas vertippt?')}{' '}
            <button type="button" className="font-medium text-primary underline underline-offset-4" onClick={onEdit}>
              {t('Antwort bearbeiten')}
            </button>
          </p>
        </CardContent>
      </Card>
    </motion.div>
  )
}

export function SavePasskey() {
  const queryClient = useQueryClient()
  const keys = useQuery({
    queryKey: ['account', '2fa'],
    queryFn: () => api.get<{ keys: unknown[] }>('/account/2fa'),
    retry: false,
  })
  const save = useMutation({
    mutationFn: async () => {
      const options = await api.post<{ publicKey: unknown }>('/account/2fa/keys/begin')
      const credential = await createKey(options)
      await api.post('/account/2fa/keys', { name: 'Passkey', credential })
    },
    onSuccess: () => {
      toast.success(t('Gesichert'))
      queryClient.invalidateQueries({ queryKey: ['account', '2fa'] })
    },
    onError: (e) => toast.error(errorMessage(e, t('Der Passkey konnte nicht gespeichert werden.'))),
  })
  if (!webauthnSupported() || !keys.data || keys.data.keys.length > 0) return null
  return (
    <>
      <Option icon={<KeyRound className="size-5" />} title={t('Mit Passkey sichern')} hint={t('Auf jedem Gerät ohne Passwort anmelden.')}>
        <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate()}>
          {t('Sichern')}
        </Button>
      </Option>
      {save.isError && (
        <li className="pb-3">
          <PasskeyHelp />
        </li>
      )}
    </>
  )
}
