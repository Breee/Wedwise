import { useEffect, useMemo, useRef, useState } from 'react'
import { locale, t } from '@/lib/i18n'
import { useQueries, useQuery } from '@tanstack/react-query'
import * as maplibregl from 'maplibre-gl'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { Bike, CalendarDays, Car, ChevronDown, ExternalLink, Footprints, Home, Map as MapIcon, MapPin, TramFront, X } from 'lucide-react'
import type { Accommodation, Hotel, StayKind, Stop, Travel } from '@/lib/types'
import {
  airbnbUrl,
  bookingUrl,
  hotelBookingUrl,
  distanceMeters,
  estimateRoute,
  formatStayDates,
  METERS_PER_MINUTE,
  routeQuery,
  TRAM_WAIT_MINUTES,
  googleDirectionsUrl,
  WALK_MAX_MINUTES,
  type LngLat,
  type Route,
} from '@/lib/geo'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { BaseMap, markerElement } from './BaseMap'
import { drawRoutes, fitPadding, venueMarker, type RouteFeature } from './mapParts'
import { ICON_SVG, KIND } from './TravelMap'

const INITIAL_VISIBLE = 3
const PIN_GAP = 26
const DESKTOP = '(min-width: 1024px)'

const TIER = { 1: { label: '€', hint: 'günstig' }, 2: { label: '€€', hint: 'mittel' }, 3: { label: '€€€', hint: 'gehoben' } } as const
// Up to this walking time we only suggest walking.
const WALK_ONLY_MINUTES = 15
const FOOT_COLOR = '#5e7f63'
const BED_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 20v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8"/><path d="M4 10V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/><path d="M12 4v6"/><path d="M2 18h20"/></svg>'
const FOOT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z"/><path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z"/><path d="M16 17h4M4 13h4"/></svg>'

type Board = { name: string; lat: number; lng: number; track?: { meters: number; coordinates: LngLat[] } }
// toBoard: the walk to the stop where guests get on; ride: from there to the stop at the location.
type Transit = { stop: Stop; board?: Board; toBoard?: Route; ride?: Route; totalMinutes: number }
// walk: walking is realistic (≤ WALK_MAX_MINUTES) and not slower than the tram.
type Ranked = Hotel & { foot?: Route; bike?: Route; car?: Route; transit: Transit | null; walk: boolean; minutes: number }

export function StayMap({ accommodation, travel, city, venueName = '' }: { accommodation: Accommodation; travel: Travel; city: string; venueName?: string }) {
  const venue = useMemo<LngLat>(() => [travel.lng, travel.lat], [travel.lat, travel.lng])
  const hasVenue = travel.lat !== 0 || travel.lng !== 0
  const { checkIn: firstCheckIn, checkOut } = accommodation
  const arrivalDays = useMemo(() => datesBetween(firstCheckIn, checkOut), [firstCheckIn, checkOut])
  const [checkIn, setCheckIn] = useState(firstCheckIn)
  const stop = useMemo(() => travel.stops.find((s) => s.kind !== 'parking'), [travel.stops])

  const footRoutes = useQueries({ queries: accommodation.hotels.map((h) => ({ ...routeQuery('foot', [h.lng, h.lat], venue), enabled: hasVenue })) })
  const bikeRoutes = useQueries({ queries: accommodation.hotels.map((h) => ({ ...routeQuery('bike', [h.lng, h.lat], venue), enabled: hasVenue })) })
  const carRoutes = useQueries({ queries: accommodation.hotels.map((h) => ({ ...routeQuery('car', [h.lng, h.lat], venue), enabled: hasVenue })) })
  const boards = useQueries({
    queries: accommodation.hotels.map((h) => ({
      queryKey: ['route', 'stop', stop?.kind, h.lng, h.lat],
      queryFn: () =>
        api
          .get<{ stop: Board; ride?: Board['track'] }>(`/route/stop?at=${h.lng},${h.lat}&to=${stop?.lng},${stop?.lat}&kind=${stop?.kind}&line=${encodeURIComponent(stop?.line ?? '')}`)
          .then((r) => ({ ...r.stop, track: r.ride }), () => null),
      enabled: hasVenue && !!stop,
      staleTime: Infinity,
      retry: false,
    })),
  })
  const boardRoutes = useQueries({
    queries: accommodation.hotels.map((h, i) => {
      const board = boards[i].data
      return { ...routeQuery('foot', [h.lng, h.lat], board ? [board.lng, board.lat] : venue), enabled: hasVenue && !!board }
    }),
  })
  const stopWalk = useQuery({ ...routeQuery('foot', stop ? [stop.lng, stop.lat] : venue, venue), enabled: hasVenue && !!stop }).data

  const allHotels = useMemo<Ranked[]>(() => {
    const ranked = accommodation.hotels.map((h, i): Ranked => {
      const here: LngLat = [h.lng, h.lat]
      // Fall back to a straight-line estimate so the walk-vs-tram decision never waits on the router.
      const foot = footRoutes[i].data ?? (hasVenue ? estimateRoute('foot', here, venue) : undefined)
      const bike = bikeRoutes[i].data
      const car = carRoutes[i].data
      const transit = viaStop(here, stop, venue, stopWalk, boards[i].data ?? undefined, boardRoutes[i].data)
      const walk = !!foot && (foot.minutes <= WALK_ONLY_MINUTES || (foot.minutes <= WALK_MAX_MINUTES && (!transit || foot.minutes <= transit.totalMinutes)))
      const minutes = walk ? foot!.minutes : (transit?.totalMinutes ?? foot?.minutes ?? 0)
      return { ...h, foot, bike, car, transit, walk, minutes }
    })
    return ranked.sort((a, b) => a.minutes - b.minutes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accommodation.hotels, stop, venue, hasVenue, stopWalk, ...boards.map((r) => r.data), ...boardRoutes.map((r) => r.data), ...footRoutes.map((r) => r.data), ...bikeRoutes.map((r) => r.data), ...carRoutes.map((r) => r.data)])

  const [map, setMap] = useState<MapLibreMap | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [tiers, setTiers] = useState<number[]>([])
  const [kind, setKind] = useState<StayKind | null>(null)
  const hotels = useMemo(
    () => allHotels.filter((h) => (!tiers.length || tiers.includes(h.priceTier)) && (!kind || (h.kind ?? 'hotel') === kind)),
    [allHotels, tiers, kind],
  )
  const hasApartments = allHotels.some((h) => h.kind === 'apartment')
  const toggleTier = (t: number) => setTiers((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]))
  // Phones get a plain list; the map opens full screen on request.
  const desktop = useDesktop()
  const [mapOpen, setMapOpen] = useState(false)
  const showMap = desktop || mapOpen
  const visible = showAll || !desktop ? hotels : hotels.slice(0, INITIAL_VISIBLE)
  const selectedIndex = hotels.findIndex((h) => h.name === selected)
  const active = hover ?? (selectedIndex >= 0 ? selectedIndex : null)

  const zoomedIn = useRef(false)

  useEffect(() => {
    if (!map) return
    const markers: maplibregl.Marker[] = []
    const bounds = new maplibregl.LngLatBounds()
    if (hasVenue) {
      markers.push(venueMarker(map, venue, venueName))
      bounds.extend(venue)
    }
    const hotelMarkers: maplibregl.Marker[] = []
    // Pins that would overlap are nudged apart on screen so every number stays readable.
    const spread = () => {
      const at = hotels.map((h) => map.project([h.lng, h.lat]))
      const moved = at.map((p) => ({ x: p.x, y: p.y }))
      for (let step = 0; step < 40; step++) {
        for (let i = 0; i < moved.length; i++) {
          for (let j = i + 1; j < moved.length; j++) {
            let dx = moved[j].x - moved[i].x
            let dy = moved[j].y - moved[i].y
            let gap = Math.hypot(dx, dy)
            if (gap >= PIN_GAP) continue
            if (gap < 0.01) {
              dx = Math.cos(i + j)
              dy = Math.sin(i + j)
              gap = 1
            }
            const push = (PIN_GAP - gap) / 2
            moved[i].x -= (dx / gap) * push
            moved[i].y -= (dy / gap) * push
            moved[j].x += (dx / gap) * push
            moved[j].y += (dy / gap) * push
          }
        }
      }
      hotelMarkers.forEach((m, i) => m.setOffset([moved[i].x - at[i].x, moved[i].y - at[i].y]))
    }
    hotels.forEach((h, i) => {
      const el = markerElement(`<span>${i + 1}</span>`, 'wed-marker wed-marker-hotel')
      el.title = h.name
      el.addEventListener('mouseenter', () => setHover(i))
      el.addEventListener('mouseleave', () => setHover(null))
      el.addEventListener('click', () => {
        setSelected(h.name)
        if (!desktop) return
        if (i >= INITIAL_VISIBLE) setShowAll(true)
        requestAnimationFrame(() => document.getElementById(`hotel-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
      })
      const marker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([h.lng, h.lat]).addTo(map)
      markers.push(marker)
      hotelMarkers.push(marker)
      bounds.extend([h.lng, h.lat])
    })
    if (!bounds.isEmpty() && selectedIndex < 0) map.fitBounds(bounds, { padding: fitPadding(map), maxZoom: 14, duration: 0 })
    spread()
    map.on('zoomend', spread)
    return () => {
      map.off('zoomend', spread)
      markers.forEach((m) => m.remove())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, hotels, hasVenue, venue, desktop, venueName])

  useEffect(() => {
    if (!map) return
    map.getContainer().querySelectorAll<HTMLElement>('.wed-marker-hotel').forEach((el, i) => el.classList.toggle('is-active', i === active))
  }, [map, active])

  // Draw the selected hotel's best route: walk, or tram + walk from the stop.
  useEffect(() => {
    if (!map) return
    const hotel = selectedIndex >= 0 ? hotels[selectedIndex] : undefined
    const drawable = hotel ? routeFeatures(hotel, stopWalk) : []
    const cleanup = drawRoutes(map, drawable)
    if (hotel) {
      map.fitBounds(routeBounds(hotel, venue, drawable), { padding: fitPadding(map), maxZoom: 15, duration: 800 })
      zoomedIn.current = true
    } else if (zoomedIn.current) {
      // Selection cleared: back to the view of all places.
      zoomedIn.current = false
      const all = new maplibregl.LngLatBounds()
      if (hasVenue) all.extend(venue)
      hotels.forEach((h) => all.extend([h.lng, h.lat]))
      if (!all.isEmpty()) map.fitBounds(all, { padding: fitPadding(map), maxZoom: 14, duration: 800 })
    }
    return cleanup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, hotels, selectedIndex, stopWalk, venue])

  // A tap beside the pins clears the selection.
  useEffect(() => {
    if (!map) return
    const clear = (e: maplibregl.MapMouseEvent) => {
      if (!(e.originalEvent.target as HTMLElement).closest('.wed-marker')) setSelected(null)
    }
    map.on('click', clear)
    return () => {
      map.off('click', clear)
    }
  }, [map])

  useEffect(() => {
    if (!mapOpen || desktop) return
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = ''
    }
  }, [mapOpen, desktop])

  const stay = formatStayDates(checkIn, checkOut)
  const chosen = selectedIndex >= 0 ? hotels[selectedIndex] : undefined
  // On phones an opened row moves to the top of the screen once, so its details fit without further jumps.
  useEffect(() => {
    if (desktop || mapOpen || selectedIndex < 0) return
    const timer = setTimeout(() => {
      document.getElementById(`hotel-${selectedIndex}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }, 120)
    return () => clearTimeout(timer)
  }, [selectedIndex, desktop, mapOpen])
  const openDetails = () => {
    setMapOpen(false)
    requestAnimationFrame(() => document.getElementById(`hotel-${selectedIndex}`)?.scrollIntoView({ block: 'start' }))
  }

  return (
    <div className="space-y-8">
      <div className="space-y-2 text-center text-sm text-muted-foreground">
        <p>{t('Sortiert nach Weg zur Location – zu Fuß oder mit der Tram.')}</p>
        {arrivalDays.length > 1 && (
          <div className="flex flex-wrap items-center justify-center gap-2" role="radiogroup" aria-label={t('Anreisetag')}>
            <span className="flex items-center gap-1.5"><CalendarDays className="size-4 text-primary" /> {t('Anreise am')}</span>
            {arrivalDays.map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={d === checkIn}
                onClick={() => setCheckIn(d)}
                className={cn(
                  'inline-flex min-h-10 items-center rounded-full border px-3 py-1 text-sm transition-colors sm:min-h-0',
                  d === checkIn ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:border-primary/60',
                )}
              >
                {formatDay(d)}
              </button>
            ))}
          </div>
        )}
        {stay && (
          <p>
            {t('Alle Links sind für')} <strong className="whitespace-nowrap text-foreground">{stay}</strong> {t('vorausgefüllt.')}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2" role="group" aria-label="Filter">
          {([1, 2, 3] as const).map((n) => (
            <FilterChip key={n} pressed={tiers.includes(n)} onClick={() => toggleTier(n)}>
              {TIER[n].label} <span className="ml-1 text-xs opacity-80">{t(TIER[n].hint)}</span>
            </FilterChip>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2" role="group" aria-label={t('Art')}>
          {hasApartments && (
            <>
              <FilterChip pressed={kind === 'hotel'} onClick={() => setKind(kind === 'hotel' ? null : 'hotel')}>Hotel</FilterChip>
              <FilterChip pressed={kind === 'apartment'} onClick={() => setKind(kind === 'apartment' ? null : 'apartment')}>{t('Ferienwohnung')}</FilterChip>
            </>
          )}
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-5">
        {showMap && (
          <div className={cn(desktop ? 'lg:col-span-3' : 'fixed inset-0 z-50 flex flex-col bg-background')}>
            {!desktop && (
              <div className="flex items-center justify-between border-b px-4 py-2">
                <h3 className="text-xl">{t('Unterkünfte')}</h3>
                <Button variant="ghost" size="sm" onClick={() => setMapOpen(false)}>
                  <X className="size-4" /> {t('Schließen')}
                </Button>
              </div>
            )}
            <BaseMap
              key={desktop ? 'side' : 'full'}
              gestures={desktop ? 'cooperative' : 'free'}
              onReady={(m) => {
                setMap(m)
                return () => setMap(null)
              }}
              className={desktop ? 'h-[640px] lg:sticky lg:top-24' : 'min-h-0 flex-1 rounded-none border-0'}
            >
              {selectedIndex < 0 ? (
                <div className="pointer-events-none absolute top-3 left-3 rounded-full bg-background/90 px-3 py-1.5 text-xs text-muted-foreground shadow backdrop-blur sm:text-sm">
                  {t('Unterkunft auswählen, um den Weg zu sehen')}
                </div>
              ) : (
                <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-3 rounded-full bg-background/90 px-3 py-1.5 text-xs shadow backdrop-blur" aria-label={t('Legende')}>
                  <span className="flex items-center gap-1.5"><span className="inline-block h-1 w-5 rounded-full" style={{ background: KIND.tram.color }} /><TramFront className="size-3.5" /> Tram</span>
                  <span className="flex items-center gap-1.5"><span className="inline-block h-1 w-5 rounded-full" style={{ background: FOOT_COLOR }} /><Footprints className="size-3.5" /> {t('zu Fuß')}</span>
                </div>
              )}
              {!desktop && chosen && (
                <div className="absolute inset-x-3 bottom-8 rounded-2xl border bg-card p-4 shadow-xl">
                  <div className="flex items-start justify-between gap-3">
                    <h4 className="text-lg leading-tight">{chosen.name}</h4>
                    <span className="shrink-0 rounded-full bg-gold/20 px-2.5 py-0.5 text-xs font-semibold tracking-wider">{(TIER[chosen.priceTier] ?? TIER[2]).label}</span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{headline(chosen)}</p>
                  <Button size="sm" className="mt-3 w-full" onClick={openDetails}>{t('Details')}</Button>
                </div>
              )}
            </BaseMap>
          </div>
        )}
        {!desktop && hotels.length > 0 && (
          <Button variant="outline" className="w-full" onClick={() => setMapOpen(true)}>
            <MapIcon className="size-4" /> {t('Karte anzeigen')}
          </Button>
        )}
        <ol className="space-y-3 lg:col-span-2">
          {hotels.length === 0 && (
            <li className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
              {t('Keine Unterkunft passt zu diesem Filter.')}
            </li>
          )}
          {visible.map((h, i) => (
            <HotelCard
              key={h.name}
              index={i}
              hotel={h}
              venue={hasVenue ? venue : null}
              active={active === i}
              selected={selectedIndex === i}
              expanded={desktop || selectedIndex === i}
              preview={!desktop && selectedIndex === i ? <RoutePreview hotel={h} venue={venue} stopWalk={stopWalk} onOpen={() => setMapOpen(true)} /> : null}
              city={city}
              checkIn={checkIn}
              checkOut={checkOut}
              onSelect={() => setSelected(selectedIndex === i ? null : h.name)}
              onEnter={() => setHover(i)}
              onLeave={() => setHover(null)}
            />
          ))}
          {!showAll && hotels.length > INITIAL_VISIBLE && (
            <li>
              <Button variant="outline" className="w-full" onClick={() => setShowAll(true)}>
                {t('Alle {count} anzeigen', { count: hotels.length })} <ChevronDown className="size-4" />
              </Button>
            </li>
          )}
        </ol>
      </div>
      <div className="rounded-3xl border border-gold/40 bg-card/70 p-6 md:flex md:items-center md:justify-between md:gap-6">
        <div className="flex items-start gap-3">
          <Home className="mt-1 size-5 shrink-0 text-sage" />
          <div>
            <h3 className="text-xl">{t('Lieber eine Ferienwohnung oder ein anderes Hotel?')}</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {t('Rund um die Location und in der Wiehre gibt es viele Wohnungen und weitere Hotels. Die Suchen sind mit den Daten vorausgefüllt.')}
            </p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 md:mt-0">
          <Button asChild variant="outline">
            <a href={airbnbUrl(city, checkIn, checkOut)} target="_blank" rel="noreferrer">
              Airbnb <ExternalLink className="size-3.5" />
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={bookingUrl(city, checkIn, checkOut)} target="_blank" rel="noreferrer">
              Booking.com <ExternalLink className="size-3.5" />
            </a>
          </Button>
        </div>
      </div>
    </div>
  )
}

function useDesktop() {
  const [desktop, setDesktop] = useState(() => window.matchMedia(DESKTOP).matches)
  useEffect(() => {
    const query = window.matchMedia(DESKTOP)
    const update = () => setDesktop(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return desktop
}

// The hotel's best way: walk, or tram plus the walk from the stop. Estimates are not drawn.
function routeFeatures(hotel: Ranked, stopWalk: Route | undefined): RouteFeature[] {
  const features: RouteFeature[] = []
  if (hotel.walk && hotel.foot) features.push({ route: hotel.foot, color: FOOT_COLOR, id: 0, icon: FOOT_SVG, walk: true })
  else if (hotel.transit) {
    if (hotel.transit.toBoard) features.push({ route: hotel.transit.toBoard, color: FOOT_COLOR, id: 3, icon: FOOT_SVG, walk: true })
    if (hotel.transit.ride) features.push({ route: hotel.transit.ride, color: KIND.tram.color, id: 1, icon: ICON_SVG.tram })
    if (stopWalk) features.push({ route: stopWalk, color: FOOT_COLOR, id: 2, icon: FOOT_SVG, walk: true })
  }
  return features.filter((f) => !f.route.estimated)
}

function routeBounds(hotel: Ranked, venue: LngLat, features: RouteFeature[]) {
  const bounds = new maplibregl.LngLatBounds(venue, venue)
  bounds.extend([hotel.lng, hotel.lat])
  features.forEach((f) => f.route.coordinates.forEach((c) => bounds.extend(c)))
  return bounds
}

function headline(hotel: Ranked): string {
  if (hotel.walk) return t('{n} Min zu Fuß zur Location', { n: hotel.foot?.minutes ?? '' })
  if (hotel.transit) return t('ca. {n} Min mit der Tram', { n: hotel.transit.totalMinutes })
  if (hotel.foot) return t('{n} Min zu Fuß zur Location', { n: hotel.foot.minutes })
  return ''
}

// A still picture of the way; tapping it opens the full map.
function RoutePreview({ hotel, venue, stopWalk, onOpen }: { hotel: Ranked; venue: LngLat; stopWalk: Route | undefined; onOpen: () => void }) {
  const [map, setMap] = useState<MapLibreMap | null>(null)
  useEffect(() => {
    if (!map) return
    const features = routeFeatures(hotel, stopWalk)
    const cleanup = drawRoutes(map, features, false)
    const markers = [
      venueMarker(map, venue),
      new maplibregl.Marker({ element: markerElement(BED_SVG, 'wed-marker wed-marker-hotel'), anchor: 'center' }).setLngLat([hotel.lng, hotel.lat]).addTo(map),
    ]
    map.fitBounds(routeBounds(hotel, venue, features), { padding: 48, maxZoom: 14, duration: 0 })
    return () => {
      cleanup()
      markers.forEach((m) => m.remove())
    }
  }, [map, hotel, venue, stopWalk])
  return (
    <BaseMap
      gestures="none"
      onReady={(m) => {
        setMap(m)
        return () => setMap(null)
      }}
      className="mt-3 h-44 rounded-2xl shadow-none"
    >
      <button type="button" aria-label={t('Karte anzeigen')} className="absolute inset-0" onClick={(e) => { e.stopPropagation(); onOpen() }} />
    </BaseMap>
  )
}

const SAME_STOP_METERS = 150

function viaStop(from: LngLat, stop: Stop | undefined, venue: LngLat, stopWalk: Route | undefined, board: Board | undefined, toBoard: Route | undefined): Transit | null {
  if (!stop) return null
  const at: LngLat = [stop.lng, stop.lat]
  const walkMinutes = stopWalk?.minutes ?? Math.round((distanceMeters(at, venue) * 1.3) / METERS_PER_MINUTE.foot)
  if (!board) {
    // Stop not known yet: a rough time, nothing to draw.
    const minutes = TRAM_WAIT_MINUTES + Math.round(distanceMeters(from, at) / METERS_PER_MINUTE.transit)
    return { stop, totalMinutes: minutes + walkMinutes }
  }
  const start: LngLat = [board.lng, board.lat]
  // The nearest stop is the one at the location: there is nothing to ride.
  if (distanceMeters(start, at) < SAME_STOP_METERS) return null
  const walk = toBoard ?? estimateRoute('foot', from, start)
  // Along the track when the line is known, else as the crow flies.
  const meters = board.track?.meters ?? distanceMeters(start, at)
  const minutes = TRAM_WAIT_MINUTES + Math.round(meters / METERS_PER_MINUTE.transit)
  const ride: Route = { coordinates: board.track?.coordinates ?? [start, at], meters, minutes, estimated: false }
  return { stop, board, toBoard: walk, ride, totalMinutes: walk.minutes + minutes + walkMinutes }
}

function HotelCard({
  index,
  hotel,
  venue,
  active,
  selected,
  expanded,
  preview,
  city,
  checkIn,
  checkOut,
  onSelect,
  onEnter,
  onLeave,
}: {
  index: number
  hotel: Ranked
  venue: LngLat | null
  active: boolean
  selected: boolean
  expanded: boolean
  preview: React.ReactNode
  city: string
  checkIn: string
  checkOut: string
  onSelect: () => void
  onEnter: () => void
  onLeave: () => void
}) {
  const tier = TIER[hotel.priceTier] ?? TIER[2]
  return (
    <li
      id={`hotel-${index}`}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onClick={onSelect}
      aria-current={selected || undefined}
      aria-expanded={expanded}
      className={cn(
        'scroll-mt-32 cursor-pointer rounded-2xl border bg-card p-5 transition-colors',
        selected ? 'border-primary bg-primary/5 shadow-lg' : active ? 'border-primary/60 shadow-lg' : 'border-border/60',
      )}
    >
      <div className="flex items-start gap-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold tabular-nums lining-nums text-primary-foreground">
          {index + 1}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-xl leading-tight">{hotel.name}</h3>
            <span className="shrink-0 rounded-full bg-gold/20 px-2.5 py-0.5 text-xs font-semibold tracking-wider text-foreground/80" title={t(tier.hint)}>
              {tier.label}
            </span>
            <ChevronDown aria-hidden className={cn('mt-1 size-5 shrink-0 text-muted-foreground transition-transform lg:hidden', expanded && 'rotate-180')} />
          </div>
          {hotel.area && (
            <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
              <MapPin className="size-3.5" /> {hotel.area}
            </p>
          )}
          {!expanded && (
            <p className="mt-1 text-sm font-medium">
              {headline(hotel)} <span className="font-normal text-muted-foreground">· {t('Details & Weg')}</span>
            </p>
          )}
          {expanded && (
            <>
              {hotel.note && <p className="mt-2 text-sm text-foreground/80">{hotel.note}</p>}
              {venue && <TravelTimes hotel={hotel} venue={venue} />}
              <div className="mt-3 flex flex-wrap gap-2" onClick={(e) => e.stopPropagation()}>
                <Button asChild size="sm">
                  <a href={hotelBookingUrl(hotel, city, checkIn, checkOut)} target="_blank" rel="noreferrer">
                    Booking.com <ExternalLink className="size-3.5" />
                  </a>
                </Button>
                {hotel.url && (
                  <Button asChild size="sm" variant="ghost">
                    <a href={hotel.url} target="_blank" rel="noreferrer">
                      Website <ExternalLink className="size-3.5" />
                    </a>
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {expanded && preview}
    </li>
  )
}

function TravelTimes({ hotel, venue }: { hotel: Ranked; venue: LngLat }) {
  const here: LngLat = [hotel.lng, hotel.lat]
  const primary = hotel.walk
    ? { Icon: Footprints, text: t('{n} Min zu Fuß zur Location', { n: hotel.foot?.minutes ?? '' }) }
    : hotel.transit
      ? { Icon: TramFront, text: t('ca. {n} Min mit der Tram', { n: hotel.transit.totalMinutes }), href: googleDirectionsUrl(venue, 'transit', here) }
      : hotel.foot
        ? { Icon: Footprints, text: t('{n} Min zu Fuß zur Location', { n: hotel.foot.minutes }) }
        : null
  const transit = hotel.walk ? null : hotel.transit
  const others: { Icon: typeof Car; minutes?: number; label: string }[] = [
    ...(!hotel.walk && hotel.transit && hotel.foot ? [{ Icon: Footprints, minutes: hotel.foot.minutes, label: t('zu Fuß') }] : []),
    { Icon: Bike, minutes: hotel.bike?.minutes, label: t('Rad') },
    ...(hotel.car ? [{ Icon: Car, minutes: hotel.car.minutes, label: t('Auto') }] : []),
  ].filter((t) => t.minutes !== undefined)
  return (
    <div className="mt-3 space-y-1.5 text-sm">
      {primary && (
        <p className="flex items-center gap-2 font-medium text-foreground">
          <primary.Icon className="size-4 text-primary" />
          {primary.href ? (
            <a href={primary.href} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center underline-offset-4 hover:underline sm:min-h-0" onClick={(e) => e.stopPropagation()}>
              {primary.text} ↗
            </a>
          ) : (
            primary.text
          )}
        </p>
      )}
      {transit?.board && transit.toBoard && (
        <p className="text-muted-foreground">
          {t('{n} Min zu Fuß bis {stop}, dann Tram bis {to}', { n: transit.toBoard.minutes, stop: transit.board.name, to: transit.stop.name })}
        </p>
      )}
      {others.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {others.map(({ Icon, minutes, label }) => (
            <span key={label} className="flex items-center gap-1">
              <Icon className="size-3.5" /> {minutes} {t('Min')} {label}
            </span>
          ))}
        </p>
      )}
    </div>
  )
}

function datesBetween(from: string, to: string): string[] {
  const start = new Date(from)
  const end = new Date(to)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [from]
  const days: string[] = []
  for (const d = new Date(start); d < end && days.length < 7; d.setUTCDate(d.getUTCDate() + 1)) {
    days.push(d.toISOString().slice(0, 10))
  }
  return days.length ? days : [from]
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString(locale(), { weekday: 'short', day: '2-digit', month: '2-digit' })
}

function FilterChip({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-10 items-center rounded-full border px-3 py-1.5 text-sm transition-colors sm:min-h-0',
        pressed ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:border-primary/60',
      )}
    >
      {children}
    </button>
  )
}
