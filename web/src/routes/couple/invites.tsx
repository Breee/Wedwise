import { cn } from '@/lib/utils'
import { useState, type ReactNode } from 'react'
import Editor from 'react-simple-code-editor'
import { copyText, reportLinkCopy } from '@/lib/clipboard'
import { t } from '@/lib/i18n'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { ClipboardList, Copy, Eye, EyeOff, Gauge, KeyRound, MessageSquareText, Plus, Check, RefreshCw, Send, Share2, Undo2, Trash2, UserCheck, UserPlus, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { inviteLinksQuery, publicContentQuery } from '@/lib/queries'
import { codeUrl, formatLine, inviteMessage, listed, MAX_PERSONS, noteKind, parseLine, planList, type NoteKind } from '@/lib/invitation'
import { DIET_OPTIONS, formatDateTime, greeting, guestNames } from '@/lib/format'
import type { InviteLink, InvitePerson } from '@/lib/types'
import { PageHeader } from '@/components/admin/PageHeader'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type Account = { id: number; name: string }

export const Route = createFileRoute('/couple/invites')({
  loader: ({ context }) => context.queryClient.ensureQueryData(inviteLinksQuery),
  component: InvitesPage,
})

const linkUrl = (token: string) => `${window.location.origin}/rsvp/${token}`

function InvitesPage() {
  const queryClient = useQueryClient()
  const { data: links } = useSuspenseQuery(inviteLinksQuery)
  const [pinTarget, setPinTarget] = useState<InviteLink | null>(null)
  const [limitTarget, setLimitTarget] = useState<InviteLink | null>(null)
  const [nameTarget, setNameTarget] = useState<InviteLink | 'new' | null>(null)
  const [pasting, setPasting] = useState(false)
  const [accountTarget, setAccountTarget] = useState<InviteLink | null>(null)
  const staff = useQuery({ queryKey: ['invite-links', 'accounts'], queryFn: async () => (await api.get<{ accounts: Account[] }>('/invite-links/accounts')).accounts }).data ?? []
  const template = useQuery(publicContentQuery).data?.content.inviteMessage
  const [revealed, setRevealed] = useState<number | null>(null)
  const [sending, setSending] = useState(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: inviteLinksQuery.queryKey })
  const onError = (e: unknown) => toast.error(errorMessage(e))

  const create = useMutation({ mutationFn: () => api.post<InviteLink>('/invite-links'), onSuccess: refresh, onError })
  const setActive = useMutation({
    mutationFn: ({ id, active }: { id: number; active: boolean }) => api.put(`/invite-links/${id}/active`, { active }),
    onSuccess: refresh,
    onError,
  })
  const regenerate = useMutation({
    mutationFn: (id: number) => api.post(`/invite-links/${id}/regenerate`),
    onSuccess: () => {
      refresh()
      toast.success(t('Neuer Link erzeugt. Der alte Link funktioniert nicht mehr.'))
    },
    onError,
  })
  const remove = useMutation({
    mutationFn: (id: number) => api.delete(`/invite-links/${id}`),
    onSuccess: refresh,
    onError,
  })

  const share = (l: InviteLink) => {
    reportLinkCopy('invite-link', l.id)
    navigator.share({ url: linkUrl(l.token) }).catch(() => {})
  }
  const copy = (l: InviteLink) => {
    reportLinkCopy('invite-link', l.id)
    copyText(linkUrl(l.token), t('Link kopiert.'))
  }
  const copyCode = (l: InviteLink) => {
    reportLinkCopy('invite-link', l.id)
    copyText(codeUrl(l.code), t('Link kopiert.'))
  }

  const copyMessage = (l: InviteLink) => {
    reportLinkCopy('invite-link', l.id)
    copyText(inviteMessage(template, l), t('Nachricht kopiert.'))
  }

  return (
    <>
      <PageHeader
        title={t('Einladungslinks')}
        description={t('Eine Einladung für bestimmte Personen, oder ein offener Link für alle – optional mit PIN.')}
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant={sending ? 'default' : 'outline'} onClick={() => setSending((v) => !v)}>
              <Send className="size-4" /> {sending ? t('Zur Liste') : t('Versenden')}
            </Button>
            <Button onClick={() => setNameTarget('new')}>
              <UserPlus className="size-4" /> {t('Einladung hinzufügen')}
            </Button>
            <Button variant="outline" onClick={() => setPasting(true)}>
              <ClipboardList className="size-4" /> {t('Liste bearbeiten')}
            </Button>
            <Button variant="outline" onClick={() => create.mutate()} disabled={create.isPending}>
              <Plus className="size-4" /> {t('Offener Link')}
            </Button>
          </div>
        }
      />
      {sending ? (
        <Sending links={links} template={template} onChange={refresh} />
      ) : (
      <Table className="block sm:table">
        <TableHeader className="hidden sm:table-header-group">
          <TableRow>
            <TableHead>{t('Link')}</TableHead>
            <TableHead>PIN</TableHead>
            <TableHead>{t('Antworten')}</TableHead>
            <TableHead>{t('Erstellt')}</TableHead>
            <TableHead>{t('Aktiv')}</TableHead>
            <TableHead className="text-right">{t('Aktionen')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="block sm:table-row-group">
          {links.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                {t('Noch keine Links. Erstellt einen und teilt ihn mit euren Gästen.')}
              </TableCell>
            </TableRow>
          )}
          {links.map((l) => (
            <TableRow key={l.id} className={`mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border bg-card p-3 sm:mb-0 sm:table-row sm:rounded-none sm:bg-transparent sm:p-0 ${l.active ? '' : 'opacity-60'}`}>
              <TableCell className="w-full min-w-0 p-0 sm:w-auto sm:p-2">
                {l.guests.length > 0 && (
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {guestNames(l.guests)}
                    {l.responses > 0 ? <Badge>{t('Antwort da')}</Badge> : <Badge variant="outline">{t('Offen')}</Badge>}
                    {l.userIds.length > 0 && (
                      <Badge variant="secondary">
                        {t('Konto: {name}', { name: l.userIds.map((id) => staff.find((u) => u.id === id)?.name ?? '?').join(', ') })}
                      </Badge>
                    )}
                  </p>
                )}
                {l.token ? (
                  <div className="flex items-center gap-1 font-mono text-xs">
                    <span className="truncate">{revealed === l.id ? linkUrl(l.token) : `${window.location.origin}/rsvp/••••••••••••`}</span>
                    <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0 sm:size-7" title={revealed === l.id ? t('Verbergen') : t('Anzeigen')} onClick={() => setRevealed(revealed === l.id ? null : l.id)}>
                      {revealed === l.id ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </Button>
                    <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0 sm:size-7" title={t('Link kopieren')} aria-label={t('Link kopieren')} onClick={() => copy(l)}>
                      <Copy className="size-3.5" />
                    </Button>
                    {'share' in navigator && (
                      <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0 sm:size-7" title={t('Link teilen')} aria-label={t('Link teilen')} onClick={() => share(l)}>
                        <Share2 className="size-3.5" />
                      </Button>
                    )}
                  </div>
                ) : (
                  <span className="text-xs text-muted-foreground">{t('Link nicht mehr lesbar – bitte neu erzeugen.')}</span>
                )}
                {l.token && l.code && (
                  <div className="flex items-center gap-1 text-xs">
                    <span className="text-muted-foreground">{t('Code')}</span>
                    <span className="font-mono tracking-widest">{l.code}</span>
                    <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0 sm:size-7" title={t('Link mit Code kopieren')} aria-label={t('Link mit Code kopieren')} onClick={() => copyCode(l)}>
                      <Copy className="size-3.5" />
                    </Button>
                  </div>
                )}
              </TableCell>
              <TableCell className="p-0 sm:p-2">{l.hasPin ? <Badge>PIN</Badge> : <span className="text-muted-foreground"><span className="sm:hidden">{t('Kein PIN')}</span><span className="hidden sm:inline">–</span></span>}</TableCell>
              <TableCell className="p-0 sm:p-2">{l.responses}{l.maxResponses > 0 && ` / ${l.maxResponses}`}<span className="text-muted-foreground sm:hidden"> {t('Antworten')}</span></TableCell>
              <TableCell className="hidden text-muted-foreground sm:table-cell">{formatDateTime(l.createdAt)}</TableCell>
              <TableCell className="p-0 sm:p-2">
                <Switch checked={l.active} onCheckedChange={(active) => setActive.mutate({ id: l.id, active })} aria-label={t('Aktiv')} />
              </TableCell>
              <TableCell className="ml-auto p-0 text-right sm:p-2">
                <div className="flex flex-wrap justify-end gap-1">
                  {l.guests.length > 0 && l.token && l.code && (
                    <Button variant="ghost" size="icon" className="h-10 w-auto gap-1.5 px-2 sm:size-9 sm:px-0" title={t('Nachricht kopieren')} onClick={() => copyMessage(l)}>
                      <MessageSquareText className="size-4" />
                      <span className="text-xs sm:hidden">{t('Nachricht')}</span>
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" className="h-10 w-auto gap-1.5 px-2 sm:size-9 sm:px-0" title={t('Für wen ist der Link?')} onClick={() => setNameTarget(l)}>
                    <UserRound className="size-4" />
                    <span className="text-xs sm:hidden">{t('Name')}</span>
                  </Button>
                  {l.guests.length > 0 && staff.length > 0 && (
                    <Button variant="ghost" size="icon" className="h-10 w-auto gap-1.5 px-2 sm:size-9 sm:px-0" title={t('Mit Konto verknüpfen')} onClick={() => setAccountTarget(l)}>
                      <UserCheck className="size-4" />
                      <span className="text-xs sm:hidden">{t('Konto')}</span>
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" className="h-10 w-auto gap-1.5 px-2 sm:size-9 sm:px-0" title={l.hasPin ? t('PIN ändern') : t('PIN setzen')} onClick={() => setPinTarget(l)}>
                    <KeyRound className="size-4" />
                    <span className="text-xs sm:hidden">PIN</span>
                  </Button>
                  <Button variant="ghost" size="icon" className="h-10 w-auto gap-1.5 px-2 sm:size-9 sm:px-0" title={t('Antworten begrenzen')} onClick={() => setLimitTarget(l)}>
                    <Gauge className="size-4" />
                    <span className="text-xs sm:hidden">{t('Limit')}</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-10 w-auto gap-1.5 px-2 sm:size-9 sm:px-0"
                    title={t('Neuen Link erzeugen')}
                    onClick={() => confirm(t('Der bisherige Link funktioniert danach nicht mehr. Fortfahren?')) && regenerate.mutate(l.id)}
                  >
                    <RefreshCw className="size-4" />
                    <span className="text-xs sm:hidden">{t('Neu')}</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-10 w-auto gap-1.5 px-2 sm:size-9 sm:px-0"
                    title={t('Löschen')}
                    onClick={() => confirm(t('Link löschen? Bereits abgegebene Antworten bleiben erhalten.')) && remove.mutate(l.id)}
                  >
                    <Trash2 className="size-4 text-destructive" />
                    <span className="text-xs text-destructive sm:hidden">{t('Löschen')}</span>
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      )}
      <PinDialog link={pinTarget} onClose={() => setPinTarget(null)} onSaved={refresh} />
      {accountTarget && (
        <AccountDialog key={accountTarget.id} link={accountTarget} staff={staff} onClose={() => setAccountTarget(null)} onSaved={refresh} />
      )}
      {limitTarget && <LimitDialog key={limitTarget.id} link={limitTarget} onClose={() => setLimitTarget(null)} onSaved={refresh} />}
      {nameTarget && <NameDialog key={nameTarget === 'new' ? 0 : nameTarget.id} link={nameTarget === 'new' ? null : nameTarget} onClose={() => setNameTarget(null)} onSaved={refresh} />}
      {pasting && <PasteDialog links={links} onClose={() => setPasting(false)} onSaved={refresh} />}
    </>
  )
}

const blank = (): InvitePerson => ({ name: '', isChild: false, age: 0 })

// Invitations to send one by one: copy the message, send it, confirm.
function Sending({ links, template, onChange }: { links: InviteLink[]; template?: string; onChange: () => void }) {
  const [copied, setCopied] = useState<number | null>(null)
  const mark = useMutation({
    mutationFn: ({ id, sent }: { id: number; sent: boolean }) => api.put(`/invite-links/${id}/sent`, { sent }),
    onSuccess: () => {
      setCopied(null)
      onChange()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })
  const all = listed(links)
  const open = all.filter((l) => !l.sentAt)
  const done = all.filter((l) => l.sentAt)
  const copy = (l: InviteLink) => {
    reportLinkCopy('invite-link', l.id)
    copyText(inviteMessage(template, l), t('Nachricht kopiert.'))
    setCopied(l.id)
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {t('{n} von {count} verschickt', { n: String(done.length), count: String(all.length) })}
      </p>
      <ul className="space-y-3">
        {open.map((l) => (
          <li key={l.id} className="space-y-3 rounded-lg border p-4">
            <p className="font-medium">{guestNames(l.guests)}</p>
            <p className="text-sm whitespace-pre-wrap text-muted-foreground">{inviteMessage(template, l)}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant={copied === l.id ? 'outline' : 'default'} onClick={() => copy(l)}>
                <Copy className="size-4" /> {t('Kopieren')}
              </Button>
              {copied === l.id && (
                <Button onClick={() => mark.mutate({ id: l.id, sent: true })} disabled={mark.isPending}>
                  <Check className="size-4" /> {t('Gesendet')}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {open.length === 0 && <p className="py-6 text-center text-muted-foreground">{t('Alle Einladungen sind verschickt.')}</p>}
      {done.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {done.map((l) => (
            <li key={l.id} className="flex min-h-12 items-center gap-3 px-4 text-muted-foreground">
              <Check className="size-4 shrink-0 text-primary" />
              <span className="min-w-0 flex-1 truncate line-through">{guestNames(l.guests)}</span>
              <Button variant="ghost" size="sm" onClick={() => mark.mutate({ id: l.id, sent: false })} disabled={mark.isPending}>
                <Undo2 className="size-4" /> {t('Rückgängig')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function NameDialog({ link, onClose, onSaved }: { link: InviteLink | null; onClose: () => void; onSaved: () => void }) {
  const [persons, setPersons] = useState<InvitePerson[]>(link?.persons.length ? link.persons : [blank()])
  const [salutation, setSalutation] = useState(link?.salutation || 'liebe')
  const named = persons.filter((p) => p.name.trim())
  const names = named.map((p) => p.name.trim())
  const change = (i: number, patch: Partial<InvitePerson>) => setPersons((l) => l.map((p, j) => (j === i ? { ...p, ...patch } : p)))
  const save = useMutation({
    mutationFn: () => {
      const body = { persons: named, salutation: named.length === 1 ? salutation : '' }
      return link ? api.put(`/invite-links/${link.id}/name`, body) : api.post('/invite-links', body)
    },
    onSuccess: () => {
      onSaved()
      onClose()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{link ? t('Für wen ist der Link?') : t('Einladung hinzufügen')}</DialogTitle>
            <DialogDescription>
              {link
                ? t('Die Einladung begrüßt die Gäste mit Namen, und das Antwortformular ist schon mit ihnen ausgefüllt. Leer lassen für keine Begrüßung.')
                : t('Die Personen bekommen einen eigenen Link für eine Antwort. Die Einladung begrüßt sie mit Namen.')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {persons.map((person, i) => (
              <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Input
                  className="min-w-0 flex-1 basis-40"
                  value={person.name}
                  onChange={(e) => change(i, { name: e.target.value })}
                  maxLength={80}
                  autoFocus={i === persons.length - 1}
                  autoComplete="off"
                  aria-label={t('Person {n}', { n: i + 1 })}
                  placeholder={t('Vorname')}
                />
                <Label className="flex min-h-11 items-center gap-2 font-normal md:min-h-9">
                  <Checkbox checked={person.isChild} onCheckedChange={(v) => change(i, { isChild: v === true, age: 0 })} />
                  {t('Kind')}
                </Label>
                {person.isChild && (
                  <Input
                    className="w-20"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={17}
                    value={person.age || ''}
                    onChange={(e) => change(i, { age: Math.min(17, Math.max(0, Number(e.target.value) || 0)) })}
                    aria-label={t('Alter')}
                    placeholder={t('Alter')}
                  />
                )}
                {persons.length > 1 && (
                  <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 md:size-9" aria-label={t('Person entfernen')} onClick={() => setPersons((l) => l.filter((_, j) => j !== i))}>
                    <Trash2 className="size-4" />
                  </Button>
                )}
                <div className="flex w-full flex-wrap gap-x-3 gap-y-2">
                  <div className="flex gap-2" role="group" aria-label={t('Ernährung')}>
                    {DIET_OPTIONS.map((d) => (
                      <Button key={d.value} type="button" variant={(person.diet || 'none') === d.value ? 'default' : 'outline'} size="sm" aria-pressed={(person.diet || 'none') === d.value} onClick={() => change(i, { diet: d.value as InvitePerson['diet'] })}>
                        {d.label}
                      </Button>
                    ))}
                  </div>
                  <Input
                    className="min-w-0 flex-1 basis-48"
                    value={person.allergies ?? ''}
                    onChange={(e) => change(i, { allergies: e.target.value })}
                    maxLength={200}
                    autoComplete="off"
                    aria-label={t('Allergien & Unverträglichkeiten')}
                    placeholder={t('Allergien & Unverträglichkeiten')}
                  />
                </div>
              </div>
            ))}
            {persons.length < MAX_PERSONS && (
              <Button type="button" variant="outline" size="sm" onClick={() => setPersons((l) => [...l, blank()])}>
                <Plus className="size-4" />
                {t('Weitere Person')}
              </Button>
            )}
          </div>
          {named.length === 1 && (
            <div className="flex gap-2" role="group" aria-label={t('Anrede')}>
              {(['liebe', 'lieber'] as const).map((s) => (
                <Button key={s} type="button" variant={salutation === s ? 'default' : 'outline'} size="sm" aria-pressed={salutation === s} onClick={() => setSalutation(s)}>
                  {s === 'liebe' ? t('Liebe {names},', { names: names[0] }) : t('Lieber {names},', { names: names[0] })}
                </Button>
              ))}
            </div>
          )}
          {named.length > 0 && <p className="text-sm text-muted-foreground">{greeting(names, salutation)}</p>}
          <DialogFooter className="sticky bottom-0 border-t bg-background pt-4 pb-1 sm:static sm:border-0 sm:p-0">
            <Button type="submit" disabled={save.isPending || (!link && named.length === 0)}>
              {t('Speichern')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function PasteDialog({ links, onClose, onSaved }: { links: InviteLink[]; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(() => listed(links).map(formatLine).join('\n'))
  const [wide] = useState(() => matchMedia('(min-width: 640px)').matches)
  const lines = text.split('\n').filter((l) => l.trim()).map(parseLine)
  const errors: Record<string, string> = {
    name: t('Hier fehlt ein Name.'),
    many: t('Höchstens zehn Personen pro Einladung.'),
    note: t('Die Angabe in Klammern ist nicht lesbar.'),
  }
  const wrong = lines.filter((l) => l.error)
  const plan = planList(lines, links)
  const changes = plan.added.length + plan.changed.length + plan.removed.length
  const names = (line: { persons: { name: string }[] }) => guestNames(line.persons.map((p) => p.name))
  const save = useMutation({
    mutationFn: async () => {
      for (const { link, line } of plan.changed) await api.put(`/invite-links/${link.id}/name`, { persons: line.persons, salutation: line.salutation })
      for (const line of plan.added) await api.post('/invite-links', { persons: line.persons, salutation: line.salutation })
      for (const link of plan.removed) await api.delete(`/invite-links/${link.id}`)
    },
    onSuccess: () => {
      toast.success(t('Liste gespeichert.'))
      onClose()
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: onSaved,
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="h-svh max-h-svh w-screen max-w-none overflow-y-auto rounded-none p-4 sm:h-auto sm:max-h-[94svh] sm:w-full sm:max-w-[min(72rem,96vw)] sm:rounded-lg sm:p-6">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{t('Liste bearbeiten')}</DialogTitle>
            <DialogDescription className="sr-only sm:not-sr-only">{t('Eine Zeile pro Einladung, die Personen mit Komma getrennt. Angaben in Klammern direkt nach dem Namen, mit Komma getrennt: m oder w, Kind 6, Alles, vegetarisch oder vegan, dann Allergien. Beispiel: Alex (m, Alles, Laktose), Mia (w, Kind 6, vegetarisch, Nüsse)')}</DialogDescription>
          </DialogHeader>
          <details open={wide} className="text-sm sm:contents">
            <summary className="flex min-h-11 cursor-pointer items-center font-medium sm:hidden">{t('So schreibt ihr die Liste')}</summary>
            <p className="mb-3 text-muted-foreground sm:hidden">{t('Eine Zeile pro Einladung, die Personen mit Komma getrennt. Angaben in Klammern direkt nach dem Namen, mit Komma getrennt: m oder w, Kind 6, Alles, vegetarisch oder vegan, dann Allergien. Beispiel: Alex (m, Alles, Laktose), Mia (w, Kind 6, vegetarisch, Nüsse)')}</p>
            <Legend />
          </details>
          <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
            <div className="min-h-48 rounded-md lg:max-h-[60svh] lg:min-h-80 lg:overflow-y-auto border bg-background focus-within:ring-2 focus-within:ring-ring">
              <Editor
                value={text}
                onValueChange={setText}
                highlight={highlight}
                padding={12}
                autoFocus
                aria-label={t('Liste')}
                placeholder={'Anna, Ben\nJack (m)\nRon, Harry, Lily (Kind 4, vegan)'}
                className="min-h-48 font-mono text-sm leading-6 lg:min-h-80 [&_textarea]:!text-sm"
                textareaClassName="outline-none"
              />
            </div>
            <ListPreview lines={lines} />
          </div>
          {(changes > 0 || wrong.length > 0 || plan.kept.length > 0) && (
            <ul className="divide-y rounded-lg border text-sm">
              {wrong.map((line, i) => (
                <li key={`w${i}`} className="px-3 py-2 text-destructive">
                  {line.text.trim()}: {errors[line.error]}
                </li>
              ))}
              {plan.added.map((line, i) => (
                <li key={`a${i}`} className="px-3 py-2">
                  <span className="text-muted-foreground">{t('Neu')}:</span> {names(line)}
                </li>
              ))}
              {plan.changed.map(({ link, line }) => (
                <li key={`c${link.id}`} className="px-3 py-2">
                  <span className="text-muted-foreground">{t('Geändert')}:</span> {guestNames(link.guests)} → {formatLine({ ...link, persons: line.persons, salutation: line.salutation })}
                </li>
              ))}
              {plan.removed.map((link) => (
                <li key={`r${link.id}`} className="px-3 py-2 text-destructive">
                  {t('Wird gelöscht')}: {guestNames(link.guests)}
                </li>
              ))}
              {plan.kept.map((link) => (
                <li key={`k${link.id}`} className="px-3 py-2 text-muted-foreground">
                  {t('{names} haben schon geantwortet und bleiben.', { names: guestNames(link.guests) })}
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm text-muted-foreground">{t('Geänderte Einladungen behalten ihren Link und Code.')}</p>
          <DialogFooter>
            <Button type="submit" disabled={save.isPending || changes === 0 || wrong.length > 0}>
              {t('Speichern')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const NOTE_STYLE: Record<NoteKind, string> = {
  gender: 'text-sky-700 dark:text-sky-300',
  child: 'text-amber-700 dark:text-amber-300',
  diet: 'text-emerald-700 dark:text-emerald-300',
  allergy: 'text-rose-700 dark:text-rose-300',
  plus: 'text-violet-700 dark:text-violet-300',
}

// Colours the list as it is typed; the text itself is never changed.
function highlight(code: string): ReactNode {
  return code.split('\n').map((line, n) => (
    <span
      key={n}
      className={cn(n % 2 === 1 && 'bg-muted/70 box-decoration-clone', parseLine(line).error && line.trim() && 'underline decoration-destructive decoration-wavy')}
    >
      {n > 0 && '\n'}
      {line.split(/(\([^)]*\)?)/).map((part, i) =>
        part.startsWith('(') ? (
          <span key={i} className="text-muted-foreground">
            {part.split(/([(),])/).map((note, j) =>
              note.trim() && !/^[(),]$/.test(note) ? (
                <span key={j} className={NOTE_STYLE[noteKind(note)]}>
                  {note}
                </span>
              ) : (
                note
              ),
            )}
          </span>
        ) : (
          <span key={i} className="font-semibold">
            {part}
          </span>
        ),
      )}
    </span>
  ))
}

function Legend() {
  const items: [NoteKind, string, string][] = [
    ['gender', t('Geschlecht'), 'm, w'],
    ['child', t('Kind'), 'Kind, Kind 6'],
    ['diet', t('Ernährung'), 'Alles, vegetarisch, vegan'],
    ['plus', t('Begleitung erlaubt'), '+1'],
    ['allergy', t('Allergien & Unverträglichkeiten'), t('alles andere, z. B. Nüsse')],
  ]
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {items.map(([kind, label, example]) => (
        <li key={kind}>
          <span className={`font-medium ${NOTE_STYLE[kind]}`}>{label}</span> <span className="text-muted-foreground">{example}</span>
        </li>
      ))}
    </ul>
  )
}

// Each line as the invitation it becomes.
function ListPreview({ lines }: { lines: ReturnType<typeof parseLine>[] }) {
  return (
    <ul className="max-h-[60svh] space-y-2 overflow-y-auto rounded-md border bg-muted/30 p-2 text-sm" aria-label={t('Vorschau')}>
      {lines.map((line, i) =>
        line.error ? (
          <li key={i} className="rounded-md border border-destructive/40 bg-background p-2 text-destructive">
            {line.text.trim()}
          </li>
        ) : (
          <li key={i} className="rounded-md border bg-background p-2">
            <p className="mb-1 text-muted-foreground">{greeting(line.persons.map((p) => p.name), line.salutation)}</p>
            <div className="flex flex-wrap gap-1.5">
              {line.persons.map((p, j) => (
                <span key={j} className="rounded-full border px-2 py-0.5">
                  <span className="font-medium">{p.name}</span>
                  {p.gender && <span className={`ml-1 ${NOTE_STYLE.gender}`}>{p.gender}</span>}
                  {p.isChild && <span className={`ml-1 ${NOTE_STYLE.child}`}>{p.age > 0 ? t('Kind, {age} Jahre', { age: p.age }) : t('Kind')}</span>}
                  {p.diet && p.diet !== 'none' && <span className={`ml-1 ${NOTE_STYLE.diet}`}>{p.diet === 'vegan' ? t('vegan') : t('vegetarisch')}</span>}
                  {p.plusOne && <span className={`ml-1 ${NOTE_STYLE.plus}`}>+1</span>}
                  {p.allergies && <span className={`ml-1 ${NOTE_STYLE.allergy}`}>{p.allergies}</span>}
                </span>
              ))}
            </div>
          </li>
        ),
      )}
    </ul>
  )
}

function PinDialog({ link, onClose, onSaved }: { link: InviteLink | null; onClose: () => void; onSaved: () => void }) {
  const [pin, setPin] = useState('')
  const save = useMutation({
    mutationFn: (value: string) => api.put(`/invite-links/${link!.id}/pin`, { pin: value }),
    onSuccess: () => {
      onSaved()
      onClose()
      setPin('')
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  return (
    <Dialog open={link !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(pin)
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{link?.hasPin ? t('PIN ändern') : t('PIN setzen')}</DialogTitle>
            <DialogDescription>{t('Gäste müssen die PIN eingeben, bevor sie antworten können. 4–64 Zeichen.')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="pin">PIN</Label>
            <Input id="pin" value={pin} onChange={(e) => setPin(e.target.value)} minLength={4} maxLength={64} required autoFocus autoComplete="off" />
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            {link?.hasPin ? (
              <Button type="button" variant="outline" onClick={() => save.mutate('')} disabled={save.isPending}>
                {t('PIN entfernen')}
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={save.isPending || pin.length < 4}>
              {t('Speichern')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function LimitDialog({ link, onClose, onSaved }: { link: InviteLink; onClose: () => void; onSaved: () => void }) {
  const [limit, setLimit] = useState(link.maxResponses ? String(link.maxResponses) : '')
  const save = useMutation({
    mutationFn: (maxResponses: number) => api.put(`/invite-links/${link.id}/limit`, { maxResponses }),
    onSuccess: () => {
      onSaved()
      onClose()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(Number(limit) || 0)
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{t('Antworten begrenzen')}</DialogTitle>
            <DialogDescription>{t('Ist die Zahl erreicht, nimmt der Link keine neuen Antworten mehr an. Leer lassen für unbegrenzt.')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="limit">{t('Höchstzahl an Antworten')}</Label>
            <Input id="limit" type="number" inputMode="numeric" min={0} max={10000} value={limit} onChange={(e) => setLimit(e.target.value)} autoFocus />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={save.isPending}>
              {t('Speichern')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function AccountDialog({ link, staff, onClose, onSaved }: { link: InviteLink; staff: Account[]; onClose: () => void; onSaved: () => void }) {
  const [users, setUsers] = useState<number[]>(link.userIds)
  const save = useMutation({
    mutationFn: () => api.put(`/invite-links/${link.id}/user`, { userIds: users }),
    onSuccess: () => {
      onSaved()
      onClose()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{t('Mit Konto verknüpfen')}</DialogTitle>
            <DialogDescription>
              {t('Wer hier angehakt ist, findet die Einladung „{names}“ auf der eigenen Übersicht und sieht und ändert dieselbe Antwort.', { names: guestNames(link.guests) })}
            </DialogDescription>
          </DialogHeader>
          <fieldset className="space-y-1">
            <legend className="sr-only">{t('Konto')}</legend>
            {staff.map((u) => (
              <Label key={u.id} className="flex min-h-11 items-center gap-3 font-normal md:min-h-8">
                <Checkbox
                  checked={users.includes(u.id)}
                  onCheckedChange={(on) => setUsers((l) => (on ? [...l, u.id] : l.filter((x) => x !== u.id)))}
                />
                {u.name}
              </Label>
            ))}
          </fieldset>
          <DialogFooter>
            <Button type="submit" disabled={save.isPending}>
              {t('Speichern')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
