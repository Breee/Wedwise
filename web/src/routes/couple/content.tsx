import { useState } from 'react'
import { t } from '@/lib/i18n'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Download, Plus, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { download } from '@/lib/handover'
import { contentQuery, publicContentQuery, themesQuery } from '@/lib/queries'
import type { Content, FAQEntry, ScheduleEntry } from '@/lib/types'
import { PageHeader } from '@/components/admin/PageHeader'
import { OpeningPreview } from '@/components/admin/OpeningPreview'
import { StayEditor } from '@/components/admin/StayEditor'
import { TravelEditor } from '@/components/admin/TravelEditor'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { DEFAULT_MESSAGE } from '@/lib/invitation'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DISPLAY_FONTS, displayFamily, displayScale, type DisplayFont } from '@/lib/fonts'

const TABS = ['hero', 'location', 'travel', 'stay', 'schedule', 'faq', 'theme'] as const
type Tab = (typeof TABS)[number]

export const Route = createFileRoute('/couple/content')({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } =>
    TABS.includes(search.tab as Tab) ? { tab: search.tab as Tab } : {},
  loader: ({ context }) =>
    Promise.all([context.queryClient.ensureQueryData(contentQuery), context.queryClient.ensureQueryData(themesQuery)]),
  component: ContentPage,
})

function ContentPage() {
  const { data } = useSuspenseQuery(contentQuery)
  const { data: themes } = useSuspenseQuery(themesQuery)
  const event = useQuery(publicContentQuery).data?.event
  const configured = event?.hero
  const [draft, setDraft] = useState<Content>(() => structuredClone(data))
  const queryClient = useQueryClient()
  const { tab = 'hero' } = Route.useSearch()
  const navigate = Route.useNavigate()

  const save = useMutation({
    mutationFn: () => {
      const unplaced = [...(draft.travel?.stops ?? []), ...(draft.accommodation?.hotels ?? [])].find((p) => p.lat === 0 && p.lng === 0)
      if (unplaced) throw new Error(t('Bitte wählt für „{name}“ noch einen Ort auf der Karte.', { name: unplaced.name || t('Neuer Eintrag') }))
      return api.put<Content>('/content', normalize(draft))
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(contentQuery.queryKey, saved)
      queryClient.invalidateQueries({ queryKey: ['content', 'public'] })
      setDraft(structuredClone(saved))
      toast.success(t('Inhalte gespeichert.'))
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const importFile = async (file: File | undefined) => {
    if (!file) return
    try {
      const parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, '')) as Partial<Content>
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
      setDraft({ ...structuredClone(data), ...parsed, updatedAt: data.updatedAt })
      toast.success(t('Datei geladen. Prüft die Inhalte und speichert.'))
    } catch {
      toast.error(t('Die Datei konnte nicht gelesen werden.'))
    }
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(data)
  const set = <K extends keyof Content>(key: K, value: Content[K]) => setDraft((d) => ({ ...d, [key]: value }))
  const names = draft.names ?? []
  const setName = (i: number, v: string) => set('names', [0, 1].map((n) => (n === i ? v : (names[n] ?? ''))))
  const travel = draft.travel ?? { lat: 0, lng: 0, stops: [] }
  const current = themes.find((t) => t.name === draft.theme) ?? themes[0]
  const stay = draft.accommodation ?? { checkIn: '', checkOut: '', hotels: [] }

  return (
    <>
      <PageHeader
        title={t('Inhalte')}
        description={t('Texte der öffentlichen Seite bearbeiten.')}
        action={
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? t('Speichert…') : t('Speichern')}
          </Button>
        }
      />
      <Tabs value={tab} onValueChange={(next) => navigate({ search: { tab: next as Tab }, replace: true })}>
        <TabsList>
          <TabsTrigger value="hero">{t('Begrüßung')}</TabsTrigger>
          <TabsTrigger value="location">{t('Ort')}</TabsTrigger>
          <TabsTrigger value="travel">{t('Anreise')}</TabsTrigger>
          <TabsTrigger value="stay">{t('Unterkünfte')}</TabsTrigger>
          <TabsTrigger value="schedule">{t('Ablauf')}</TabsTrigger>
          <TabsTrigger value="faq">{t('FAQ')}</TabsTrigger>
          <TabsTrigger value="theme">{t('Design')}</TabsTrigger>
        </TabsList>

        <TabsContent value="theme" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle>{t('Design')}</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_auto]">
              <div className="grid min-w-0 content-start gap-4">
              <div className="grid gap-2">
                <Label>{t('Thema')}</Label>
                <Select value={draft.theme || themes[0]?.name} onValueChange={(v) => set('theme', v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {themes.map((t) => (
                      <SelectItem key={t.name} value={t.name}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <ul className="flex flex-wrap items-end gap-2">
                {Object.entries(current?.colors ?? {}).map(([k, c]) => (
                  <li key={k} title={k} className="size-7 rounded-full border" style={{ background: c }} />
                ))}
              </ul>
              <div className="grid gap-2">
                <Label>{t('Namen erscheinen')}</Label>
                <Select value={draft.inviteWriting || 'letters'} onValueChange={(v) => set('inviteWriting', v as 'letters' | 'sweep')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="letters">{t('Buchstabe für Buchstabe')}</SelectItem>
                    <SelectItem value="sweep">{t('Alle auf einmal')}</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground">{t('So schreiben die Glühwürmchen eure Namen, wenn Gäste einen Link mit Code öffnen.')}</p>
              </div>
              <div className="grid gap-2">
                <Label>{t('Schrift für Überschriften')}</Label>
                <Select value={draft.displayFont || 'theme'} onValueChange={(v) => set('displayFont', v === 'theme' ? '' : (v as DisplayFont))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="theme">
                      <span style={{ fontFamily: current?.fonts.display }}>{t('Wie im Thema')}</span>
                    </SelectItem>
                    {Object.entries(DISPLAY_FONTS).map(([id, name]) => (
                      <SelectItem key={id} value={id}>
                        <span style={{ fontFamily: `'${name}'` }}>{name}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label>{t('Weitere Personen in der Antwort')}</Label>
                <Select value={draft.replyAdd || 'on'} onValueChange={(v) => set('replyAdd', v === 'off' ? 'off' : '')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="on">{t('Gäste dürfen Personen hinzufügen')}</SelectItem>
                    <SelectItem value="off">{t('Nur mit +1 in der Gästeliste')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label>{t('Größe der Überschriften')}</Label>
                <Select value={draft.displaySize || 'normal'} onValueChange={(v) => set('displaySize', v === 'normal' ? '' : (v as 'smaller' | 'small' | 'large'))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="smaller">{t('Kleiner')}</SelectItem>
                    <SelectItem value="small">{t('Etwas kleiner')}</SelectItem>
                    <SelectItem value="normal">{t('Normal')}</SelectItem>
                    <SelectItem value="large">{t('Größer')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              </div>
              <OpeningPreview
                scene={current?.decoration}
                font={displayFamily(draft.displayFont, current?.fonts.display ?? '')}
                scale={displayScale(draft.displaySize)}
                names={draft.names?.filter(Boolean).join(' &\u00a0') || event?.couple.map((c) => c.name).join(' &\u00a0') || event?.title || ''}
                date={event?.date}
                venue={draft.location?.name}
                writing={draft.inviteWriting || 'letters'}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hero" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>{t('Wer heiratet wann?')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <Field label={t('Name')} placeholder={event?.couple[0]?.name} value={names[0] ?? ''} onChange={(v) => setName(0, v)} />
              <Field label={t('Name')} placeholder={event?.couple[1]?.name} value={names[1] ?? ''} onChange={(v) => setName(1, v)} />
              <DateField label={t('Datum')} value={draft.date ?? ''} onChange={(v) => set('date', v)} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t('Kopfbereich')}</CardTitle>
              <p className="text-sm text-muted-foreground">{t('Leere Felder übernehmen die Werte aus der Konfiguration.')}</p>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <Field label={t('Kleine Überschrift')} placeholder={configured?.eyebrow} value={draft.hero.eyebrow} onChange={(v) => set('hero', { ...draft.hero, eyebrow: v })} />
              <Field label={t('Überschrift')} placeholder={configured?.headline} value={draft.hero.headline} onChange={(v) => set('hero', { ...draft.hero, headline: v })} />
              <Field label={t('Untertitel')} placeholder={configured?.subtitle} value={draft.hero.subtitle} onChange={(v) => set('hero', { ...draft.hero, subtitle: v })} />
              <Field label={t('Hinweis')} placeholder={configured?.note} value={draft.hero.note} onChange={(v) => set('hero', { ...draft.hero, note: v })} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t('Einleitung')}</CardTitle>
            </CardHeader>
            <CardContent>
              <Textarea rows={6} value={draft.introduction?.text ?? ''} onChange={(e) => set('introduction', { text: e.target.value })} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t('Datenschutzhinweis')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Textarea rows={4} value={draft.privacy ?? ''} onChange={(e) => set('privacy', e.target.value)} />
              <p className="text-xs text-muted-foreground">{t('Optional. Erscheint im Fußbereich der Seite.')}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t('Einladungsnachricht')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Textarea rows={4} maxLength={2000} value={draft.inviteMessage ?? ''} placeholder={DEFAULT_MESSAGE} onChange={(e) => set('inviteMessage', e.target.value)} />
              <p className="text-xs text-muted-foreground">
                {t('Diesen Text kopiert ihr unter „Einladungslinks“ für jede Einladung. Platzhalter: {anrede} für „Liebe Anna und Ben,“, {namen}, {link} und {code}. Für eine oder mehrere Personen: {deine|eure}, {dich|euch}, {du|ihr}. Leer lassen für den Text in Grau.')}
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="location" className="mt-4">
          <Card>
            <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
              <Field label={t('Name')} value={draft.location.name} onChange={(v) => set('location', { ...draft.location, name: v })} />
              <Field label={t('Adresse')} value={draft.location.address} onChange={(v) => set('location', { ...draft.location, address: v })} />
              <div className="space-y-2 sm:col-span-2">
                <Field label={t('Bild-URL')} value={draft.location.image ?? ''} onChange={(v) => set('location', { ...draft.location, image: v })} />
                <ImageUpload onUploaded={(url) => set('location', { ...draft.location, image: url })} />
              </div>
              <Field label={t('Beschreibung')} multiline value={draft.location.description} onChange={(v) => set('location', { ...draft.location, description: v })} className="sm:col-span-2" />
              <Field label={t('Hinweis zu Bus und Bahn (Haltestellen und Gehzeiten ergänzen wir automatisch)')} multiline value={draft.location.transport} onChange={(v) => set('location', { ...draft.location, transport: v })} />
              <Field label={t('Parken')} multiline value={draft.location.parking} onChange={(v) => set('location', { ...draft.location, parking: v })} />
              <Field label={t('Fahrrad')} multiline value={draft.location.bike} onChange={(v) => set('location', { ...draft.location, bike: v })} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="travel" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>{t('Location, Haltestellen und Parkplätze')}</CardTitle>
            </CardHeader>
            <CardContent>
              <TravelEditor
                travel={travel}
                query={[draft.location.name, draft.location.address].filter(Boolean).join(', ')}
                onChange={(next) => set('travel', next)}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="stay" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>{t('Reisezeitraum für Buchungslinks')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <DateField label={t('Anreise')} value={stay.checkIn} onChange={(v) => set('accommodation', { ...stay, checkIn: v })} />
              <DateField label={t('Abreise')} value={stay.checkOut} onChange={(v) => set('accommodation', { ...stay, checkOut: v })} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t('Unterkünfte')}</CardTitle>
            </CardHeader>
            <CardContent>
              <StayEditor hotels={stay.hotels} travel={travel} onChange={(hotels) => set('accommodation', { ...stay, hotels })} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schedule" className="mt-4">
          <ListEditor<ScheduleEntry>
            items={draft.schedule ?? []}
            onChange={(items) => set('schedule', items)}
            create={() => ({ id: 0, time: '', title: '', description: '', order: 0 })}
            addLabel={t('Programmpunkt hinzufügen')}
            render={(item, update) => (
              <div className="grid flex-1 gap-3 sm:grid-cols-[8rem_1fr]">
                <Field label={t('Uhrzeit')} value={item.time} onChange={(v) => update({ ...item, time: v })} />
                <Field label={t('Titel')} value={item.title} onChange={(v) => update({ ...item, title: v })} />
                <Field label={t('Beschreibung')} value={item.description} onChange={(v) => update({ ...item, description: v })} className="sm:col-span-2" />
              </div>
            )}
          />
        </TabsContent>

        <TabsContent value="faq" className="mt-4">
          <ListEditor<FAQEntry>
            items={draft.faq ?? []}
            onChange={(items) => set('faq', items)}
            create={() => ({ id: 0, question: '', answer: '', order: 0 })}
            addLabel={t('Frage hinzufügen')}
            render={(item, update) => (
              <div className="grid flex-1 gap-3">
                <Field label={t('Frage')} value={item.question} onChange={(v) => update({ ...item, question: v })} />
                <Field label={t('Antwort')} multiline value={item.answer} onChange={(v) => update({ ...item, answer: v })} />
              </div>
            )}
          />
        </TabsContent>
      </Tabs>
      <div className="mt-8 flex flex-wrap items-center gap-2 border-t pt-4 text-sm text-muted-foreground">
        <span className="mr-auto">{t('Alle Inhalte als Datei sichern oder aus einer Datei übernehmen.')}</span>
        <Button variant="outline" size="sm" onClick={() => download('hochzeit-inhalte.json', JSON.stringify(data, null, 2), 'application/json')}>
          <Download /> {t('Exportieren')}
        </Button>
        <Button variant="outline" size="sm" asChild>
          <label className="cursor-pointer">
            <Upload /> {t('Importieren')}
            <input
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(e) => {
                void importFile(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
        </Button>
      </div>
      {dirty && (
        <div className="sticky bottom-0 z-20 -mx-4 mt-6 flex items-center justify-between gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-lg sm:border">
          <p className="text-sm text-muted-foreground">{t('Ungespeicherte Änderungen')}</p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setDraft(structuredClone(data))} disabled={save.isPending}>
              {t('Verwerfen')}
            </Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending}>
              {save.isPending ? t('Speichert…') : t('Speichern')}
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

function normalize(c: Content): Content {
  return {
    ...c,
    schedule: (c.schedule ?? []).map((s, i) => ({ ...s, order: i + 1 })),
    faq: (c.faq ?? []).map((f, i) => ({ ...f, order: i + 1 })),
  }
}

function Field({
  label,
  value,
  onChange,
  multiline,
  className,
  placeholder,
}: {
  label: string
  placeholder?: string
  value: string
  onChange: (v: string) => void
  multiline?: boolean
  className?: string
}) {
  return (
    <div className={className ? `space-y-2 ${className}` : 'space-y-2'}>
      <Label>{label}</Label>
      {multiline ? (
        <Textarea rows={4} placeholder={placeholder} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <Input placeholder={placeholder} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  )
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <Input type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

const orderOf = (x: object) => (x as { order?: number }).order

function ListEditor<T extends object>({
  items,
  onChange,
  create,
  render,
  addLabel,
}: {
  items: T[]
  onChange: (items: T[]) => void
  create: () => T
  render: (item: T, update: (item: T) => void) => React.ReactNode
  addLabel: string
}) {
  const sorted = [...items].sort((a, b) => (orderOf(a) ?? 0) - (orderOf(b) ?? 0))
  const move = (i: number, dir: -1 | 1) => {
    const next = [...sorted]
    const j = i + dir
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j]!, next[i]!]
    onChange(next.map((x, k) => (orderOf(x) === undefined ? x : { ...x, order: k + 1 })))
  }
  return (
    <div className="space-y-3">
      {sorted.length === 0 && <p className="text-sm text-muted-foreground">{t('Noch keine Einträge.')}</p>}
      {sorted.map((item, i) => (
        <Card key={i}>
          <CardContent className="flex gap-3 pt-6">
            {render(item, (updated) => onChange(sorted.map((x, k) => (k === i ? updated : x))))}
            <div className="flex flex-col gap-1">
              <Button variant="ghost" size="icon-sm" onClick={() => move(i, -1)} disabled={i === 0} title={t('Nach oben')}>
                <ArrowUp className="size-4" />
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={() => move(i, 1)} disabled={i === sorted.length - 1} title={t('Nach unten')}>
                <ArrowDown className="size-4" />
              </Button>
              <Button variant="ghost" size="icon-sm" onClick={() => onChange(sorted.filter((_, k) => k !== i))} title={t('Entfernen')}>
                <Trash2 className="size-4 text-destructive" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
      <Button
        variant="outline"
        onClick={() => {
          const item = create()
          onChange([...sorted, orderOf(item) === undefined ? item : { ...item, order: sorted.length + 1 }])
        }}
      >
        <Plus className="size-4" /> {addLabel}
      </Button>
    </div>
  )
}

function ImageUpload({ onUploaded }: { onUploaded: (url: string) => void }) {
  const [busy, setBusy] = useState(false)

  async function upload(file: File) {
    setBusy(true)
    try {
      const res = await fetch('/api/uploads', { method: 'POST', credentials: 'include', body: file })
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.error?.message ?? t('Das Bild konnte nicht hochgeladen werden.'))
      onUploaded(body.url)
      toast.success(t('Bild hochgeladen. Speichern nicht vergessen.'))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button asChild variant="outline" size="sm" disabled={busy}>
      <label className="cursor-pointer">
        <Upload className="size-4" />
        {busy ? t('Lädt hoch…') : t('Bild hochladen')}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className="sr-only"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) upload(file)
          }}
        />
      </label>
    </Button>
  )
}
