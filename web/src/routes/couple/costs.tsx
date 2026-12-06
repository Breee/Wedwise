import { useMemo, useState } from 'react'
import { t } from '@/lib/i18n'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { costsQuery, type CostItem } from '@/lib/queries'
import { PageHeader } from '@/components/admin/PageHeader'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/couple/costs')({
  component: CostsPage,
})

// Category names are shown in German; the stored key is the English id.
const CATEGORY_NAME: Record<string, string> = {
  location: 'Location',
  catering: 'Catering',
  drinks: 'Getränke',
  music: 'Musik',
  photo: 'Fotos & Video',
  flowers: 'Blumen & Deko',
  attire: 'Kleidung & Styling',
  rings: 'Ringe',
  invitations: 'Einladungen & Papeterie',
  transport: 'Transport',
  accommodation: 'Übernachtung',
  gifts: 'Geschenke',
  other: 'Sonstiges',
}

const CATEGORY_COLOR: Record<string, string> = {
  location: 'bg-rose-500',
  catering: 'bg-amber-500',
  drinks: 'bg-sky-500',
  music: 'bg-violet-500',
  photo: 'bg-emerald-500',
  flowers: 'bg-pink-500',
  attire: 'bg-indigo-500',
  rings: 'bg-yellow-400',
  invitations: 'bg-teal-500',
  transport: 'bg-cyan-600',
  accommodation: 'bg-orange-500',
  gifts: 'bg-fuchsia-500',
  other: 'bg-stone-400',
}

const euro = (cents: number) =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100)

function CostsPage() {
  const { data } = useQuery(costsQuery)
  const costs = data?.costs ?? []
  const [editing, setEditing] = useState<CostItem | 'new' | null>(null)

  const total = useMemo(() => costs.reduce((sum, c) => sum + c.amountCents, 0), [costs])
  const byCategory = useMemo(() => {
    const sums = new Map<string, number>()
    for (const c of costs) sums.set(c.category, (sums.get(c.category) ?? 0) + c.amountCents)
    return [...sums.entries()].sort((a, b) => b[1] - a[1])
  }, [costs])
  const grouped = useMemo(() => {
    const groups = new Map<string, CostItem[]>()
    for (const c of costs) groups.set(c.category, [...(groups.get(c.category) ?? []), c])
    return [...groups.entries()].sort((a, b) => sumOf(b[1]) - sumOf(a[1]))
  }, [costs])

  return (
    <>
      <PageHeader title={t('Kosten')} description={t('Alle Kosten der Hochzeit an einem Ort. Beide sehen dieselben Zahlen.')} />
      <div className="mb-4 flex justify-end">
        <Button onClick={() => setEditing('new')}>
          <Plus className="size-4" />
          {t('Kosten hinzufügen')}
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-[2fr_3fr]">
        <Card className="bg-gradient-to-br from-primary/15 via-card to-card">
          <CardContent className="px-4 py-6 sm:px-6">
            <p className="text-xs font-medium tracking-wider text-muted-foreground uppercase">{t('Gesamt')}</p>
            <p className="mt-2 font-display text-4xl tabular-nums text-primary sm:text-5xl">{euro(total)}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t('{n} Posten in {c} Kategorien', { n: costs.length, c: byCategory.length })}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('Nach Kategorie')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {byCategory.length === 0 && <p className="text-sm text-muted-foreground">{t('Noch keine Kosten.')}</p>}
            {byCategory.map(([key, cents]) => (
              <div key={key} className="space-y-1">
                <div className="flex justify-between gap-2 text-sm">
                  <span>{CATEGORY_NAME[key] ? t(CATEGORY_NAME[key]) : key}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {euro(cents)} · {total ? Math.round((cents / total) * 100) : 0}%
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className={cn('h-full rounded-full', CATEGORY_COLOR[key] ?? 'bg-primary')} style={{ width: `${total ? (cents / total) * 100 : 0}%` }} />
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        {grouped.map(([key, items]) => (
          <Card key={key}>
            <CardHeader>
              <CardTitle className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <span className={cn('size-3 rounded-full', CATEGORY_COLOR[key] ?? 'bg-primary')} aria-hidden />
                  {CATEGORY_NAME[key] ? t(CATEGORY_NAME[key]) : key}
                </span>
                <span className="text-sm font-normal tabular-nums text-muted-foreground">{euro(sumOf(items))}</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1">
              {items.map((c) => (
                <div key={c.id} className="flex items-center gap-2 rounded-md py-1">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{c.title}</p>
                    {c.note && <p className="truncate text-xs text-muted-foreground">{c.note}</p>}
                  </div>
                  <span className="shrink-0 text-sm tabular-nums">{euro(c.amountCents)}</span>
                  <Button variant="ghost" size="icon" className="size-10 sm:size-9" aria-label={t('{name} bearbeiten', { name: c.title })} onClick={() => setEditing(c)}>
                    <Pencil className="size-4" />
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>

      {editing && <CostDialog key={editing === 'new' ? 'new' : editing.id} cost={editing === 'new' ? null : editing} categories={data?.categories ?? Object.keys(CATEGORY_NAME)} onClose={() => setEditing(null)} />}
    </>
  )
}

function sumOf(items: CostItem[]) {
  return items.reduce((sum, c) => sum + c.amountCents, 0)
}

function CostDialog({ cost, categories, onClose }: { cost: CostItem | null; categories: string[]; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [title, setTitle] = useState(cost?.title ?? '')
  const [category, setCategory] = useState(cost?.category ?? categories[0] ?? 'other')
  const [amount, setAmount] = useState(cost ? (cost.amountCents / 100).toFixed(2).replace('.', ',') : '')
  const [note, setNote] = useState(cost?.note ?? '')

  const cents = Math.round(Number(amount.replace(',', '.')) * 100)
  const valid = title.trim().length > 0 && Number.isFinite(cents) && cents >= 0

  const save = useMutation({
    mutationFn: () => {
      const body = { title: title.trim(), category, amountCents: cents, note: note.trim() }
      return cost ? api.put(`/costs/${cost.id}`, body) : api.post('/costs', body)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: costsQuery.queryKey })
      toast.success(t('Kosten gespeichert.'))
      onClose()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const remove = useMutation({
    mutationFn: () => api.delete(`/costs/${cost!.id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: costsQuery.queryKey })
      toast.success(t('Kosten gelöscht.'))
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
            if (valid) save.mutate()
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{cost ? t('Kosten bearbeiten') : t('Kosten hinzufügen')}</DialogTitle>
            <DialogDescription>{t('Betrag in Euro. Die Kategorie bestimmt, wo der Posten in der Übersicht landet.')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="cost-title">{t('Bezeichnung')}</Label>
            <Input id="cost-title" value={title} maxLength={200} autoFocus onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cost-category">{t('Kategorie')}</Label>
            <select id="cost-category" value={category} onChange={(e) => setCategory(e.target.value)} className="flex h-11 w-full rounded-md border border-input bg-transparent px-3 text-base md:h-9 md:text-sm">
              {categories.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_NAME[c] ? t(CATEGORY_NAME[c]) : c}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="cost-amount">{t('Betrag (€)')}</Label>
            <Input id="cost-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cost-note">{t('Notiz')}</Label>
            <Input id="cost-note" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            {cost ? (
              <Button type="button" variant="ghost" className="text-destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>
                <Trash2 className="size-4" />
                {t('Löschen')}
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={!valid || save.isPending}>
              {t('Speichern')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

