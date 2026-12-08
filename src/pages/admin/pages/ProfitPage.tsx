import { useEffect, useMemo, useState } from 'react'
import qrcode from 'qrcode-generator'
import { trpc } from '@/providers/trpc'
import type { Advice } from '@contracts/profitAdvice'
import { CATEGORY_LABELS, MOVEMENT_CATEGORIES, type MovementCategory } from '@contracts/treasury'
import {
  MISSING_LABELS,
  type ProfitReport,
  type ProfitScenario,
  type ProfitSettings,
} from '@contracts/profit'
import { moneyAvgDT, moneyDT } from '../ui/format'
import { Card } from '../ui/Card'
import { ErrorState, Skeleton } from '../ui/State'
import { periodInput, type DashboardPeriod } from '../shell/period'

/** Bénéfice : ce qui reste une fois la pub, le transporteur, l'emballage
 * et les makroudh payés. Le calcul vit dans contracts/profit.ts ; cette page
 * l'affiche et sert à saisir ce que la base ne peut pas savoir seule. */

const INPUT =
  'w-full rounded-lg border border-[#e2dcd4] bg-white px-3 py-2 text-[13px] text-ink tabular-nums outline-none focus:border-ink/40'
const LABEL = 'mb-1 block text-[12px] text-ink/60'
const BTN =
  'rounded-lg bg-ink px-3.5 py-2 text-[13px] font-medium text-white disabled:opacity-40 hover:bg-ink/90'

/** « 6,5 » → 6500 millimes. Vide → null (inconnu), jamais 0. */
function dtToMillimes(v: string): number | null {
  const t = v.trim().replace(',', '.')
  if (t === '') return null
  const n = Number(t)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) : null
}
const millimesToDt = (m: number | null) => (m === null ? '' : String(m / 1000).replace('.', ','))

// Au dixième de dinar : trois décimales sur un bénéfice affichent une
// précision que les coûts saisis n'ont pas.
const signed = (m: number) => `${m < 0 ? '−' : ''}${moneyAvgDT(Math.abs(m))}`
const s = (n: number) => (n > 1 ? 's' : '')

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Jeton d'ouverture de la page, gardé pour l'onglet seulement : fermer le
 * navigateur referme la page Bénéfice. */
const UNLOCK_KEY = 'chezlaziz.profitUnlock'
function readUnlock(): string | null {
  try {
    return sessionStorage.getItem(UNLOCK_KEY)
  } catch {
    return null
  }
}
function writeUnlock(v: string | null) {
  try {
    if (v) sessionStorage.setItem(UNLOCK_KEY, v)
    else sessionStorage.removeItem(UNLOCK_KEY)
  } catch {
    /* navigation privée : la page redemandera le code */
  }
}

export default function ProfitPage({ token, period }: { token: string; period: DashboardPeriod }) {
  const [unlock, setUnlock] = useState<string | null>(readUnlock)
  const status = trpc.profit.lockStatus.useQuery({ token })

  const open = (v: string | null) => {
    writeUnlock(v)
    setUnlock(v)
  }

  if (status.isError) return <ErrorState label="Impossible de vérifier le verrou." />
  if (status.isLoading || !status.data) return <Skeleton className="h-[320px] rounded-xl" />
  if (!status.data.enrolled) return <SetupGate token={token} onDone={(u) => { open(u); void status.refetch() }} />
  if (!unlock) return <UnlockGate token={token} onDone={open} />
  return <ProfitBoard token={token} unlock={unlock} period={period} onLock={() => open(null)} />
}

/* ------------------------------ Verrou ------------------------------ */

function CodeInput({ onSubmit, busy, error }: { onSubmit: (code: string) => void; busy: boolean; error: string | null }) {
  const [code, setCode] = useState('')
  return (
    <form
      className="mt-4 flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (code.length === 6) onSubmit(code)
      }}
    >
      <input
        autoFocus
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        placeholder="123456"
        className="w-[160px] rounded-lg border border-[#e2dcd4] bg-white px-3 py-2 text-center text-[20px] tracking-[0.3em] text-ink tabular-nums outline-none focus:border-ink/40"
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />
      <button className={BTN} disabled={code.length !== 6 || busy}>
        Ouvrir
      </button>
      {error && <p className="w-full text-[12.5px] text-[#b3303f]">{error}</p>}
    </form>
  )
}

function SetupGate({ token, onDone }: { token: string; onDone: (unlock: string) => void }) {
  const start = trpc.profit.startSetup.useMutation()
  const confirm = trpc.profit.confirmSetup.useMutation({ onSuccess: (r) => onDone(r.unlock) })
  const qr = useMemo(() => {
    if (!start.data) return null
    const q = qrcode(0, 'M')
    q.addData(start.data.url)
    q.make()
    return q.createDataURL(6, 2)
  }, [start.data])

  return (
    <div className="mx-auto max-w-[520px]">
      <Card title="Protéger la page Bénéfice" hint="Une seule fois : ensuite il faudra le code de votre téléphone pour l'ouvrir.">
        {!start.data ? (
          <>
            <ol className="list-decimal space-y-1 pl-5 text-[13px] leading-snug text-ink/75">
              <li>Installez Google Authenticator (ou Microsoft Authenticator) sur votre téléphone.</li>
              <li>Cliquez ci-dessous, scannez le QR code avec l'appli.</li>
              <li>Tapez le code à 6 chiffres qu'elle affiche.</li>
            </ol>
            <button className={`${BTN} mt-4`} disabled={start.isPending} onClick={() => start.mutate({ token })}>
              Afficher le QR code
            </button>
            {start.error && <p className="mt-2 text-[12.5px] text-[#b3303f]">{start.error.message}</p>}
          </>
        ) : (
          <>
            {qr && <img src={qr} alt="QR code à scanner" className="mx-auto block h-[220px] w-[220px] [image-rendering:pixelated]" />}
            <p className="mt-2 text-center text-[11.5px] text-ink/45">
              Scan impossible ? Saisissez cette clé dans l'appli :
              <span className="mt-1 block select-all break-all font-mono text-[12px] text-ink/70">{start.data.secret}</span>
            </p>
            <CodeInput
              busy={confirm.isPending}
              error={confirm.error?.message ?? null}
              onSubmit={(code) => confirm.mutate({ token, code })}
            />
          </>
        )}
      </Card>
    </div>
  )
}

function UnlockGate({ token, onDone }: { token: string; onDone: (unlock: string) => void }) {
  const u = trpc.profit.unlock.useMutation({ onSuccess: (r) => onDone(r.unlock) })
  return (
    <div className="mx-auto max-w-[420px]">
      <Card title="Page verrouillée" hint="Ouvrez Google Authenticator et tapez le code « Chez Laziz ».">
        <CodeInput busy={u.isPending} error={u.error?.message ?? null} onSubmit={(code) => u.mutate({ token, code })} />
      </Card>
    </div>
  )
}

/* ------------------------------ Page ouverte ------------------------------ */

function ProfitBoard({
  token,
  unlock,
  period,
  onLock,
}: {
  token: string
  unlock: string
  period: DashboardPeriod
  onLock: () => void
}) {
  const utils = trpc.useUtils()
  const q = trpc.profit.get.useQuery({ token, unlock, period: periodInput(period) }, { retry: false })
  const tq = trpc.profit.treasury.useQuery({ token, unlock }, { retry: false })
  const refresh = {
    onSuccess: () => {
      void utils.profit.get.invalidate()
      void utils.profit.treasury.invalidate()
    },
  }
  const saveSettings = trpc.profit.saveSettings.useMutation(refresh)
  const addSpend = trpc.profit.addAdSpend.useMutation(refresh)
  const delSpend = trpc.profit.deleteAdSpend.useMutation(refresh)
  const setOpening = trpc.profit.setOpening.useMutation(refresh)
  const addMove = trpc.profit.addMovement.useMutation(refresh)
  const delMove = trpc.profit.deleteMovement.useMutation(refresh)
  const metaSync = trpc.profit.metaSync.useMutation(refresh)
  // Ouverture expirée (12 h) ou verrou changé : on redemande le code.
  const expired = q.error?.data?.code === 'FORBIDDEN'
  useEffect(() => {
    if (expired) onLock()
  }, [expired, onLock])

  if (q.isError) {
    if (expired) return null
    return <ErrorState label="Impossible de calculer le bénéfice." />
  }
  if (q.isLoading || !q.data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-[124px] rounded-2xl" />
        <Skeleton className="h-[380px] rounded-2xl" />
      </div>
    )
  }

  const { report, settings, entries, advice, catalog, adLabels, meta } = q.data
  const syncedLabel = meta.syncedAt
    ? new Date(meta.syncedAt).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : null
  const save = (patch: SettingsPatch) => saveSettings.mutate({ token, unlock, settings: { ...settings, ...patch } })

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <p className="text-[13px] text-slate-500">Chiffres de la période choisie en haut à droite.</p>
        <button className="rounded-full border border-slate-200 px-3 py-1 text-[12.5px] text-slate-600 hover:bg-slate-50" onClick={onLock}>
          Verrouiller
        </button>
      </div>

      <Headline report={report} balance={tq.data?.balanceMillimes ?? null} />

      <DailyCard days={q.data.daily} />
      <MonthlyCard months={q.data.months} uncosted={q.data.uncosted} />

      <div className="grid gap-5 lg:grid-cols-5">
        <div className="space-y-5 lg:col-span-3">
          <Statement report={report} />
          <ByAdCard rows={report.byAd} />
          <AdviceCard advice={advice} />
        </div>
        <div className="space-y-5 lg:col-span-2">
          <MaherCard token={token} unlock={unlock} period={period} />
          {tq.data && (
            <TreasuryCard
              data={tq.data}
              busy={setOpening.isPending || addMove.isPending || delMove.isPending}
              onOpening={(amountMillimes, date) => setOpening.mutate({ token, unlock, amountMillimes, date })}
              onAdd={(m) => addMove.mutate({ token, unlock, ...m })}
              onDelete={(id) => delMove.mutate({ token, unlock, id })}
            />
          )}
        </div>
      </div>

      <div className="space-y-3">
        <p className="px-1 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-slate-400">Réglages</p>
        <Fold
          title="Dépenses pub"
          summary={`${report.adSpend.millimes === null ? 'rien sur la période' : `${moneyAvgDT(report.adSpend.millimes)} DT sur la période`} · ${meta.configured ? (syncedLabel ? `Meta automatique, synchro ${syncedLabel}` : 'Meta en attente de la première synchro') : 'saisie à la main'}`}
        >
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-3 text-[12.5px]">
            {meta.configured ? (
              <>
                <span className={meta.error ? 'text-[#b91c1c]' : 'text-[#15803d]'}>
                  {meta.error ? `Meta : ${meta.error}` : `Meta relié · dépense par pub et par jour (heure de Tunis) depuis ${meta.firstDay ?? '…'}`}
                </span>
                <button className="rounded-full border border-slate-200 px-3 py-1 text-slate-600 hover:bg-slate-50 disabled:opacity-40" disabled={metaSync.isPending} onClick={() => metaSync.mutate({ token, unlock })}>
                  {metaSync.isPending ? 'Synchro…' : 'Synchroniser maintenant'}
                </button>
              </>
            ) : (
              <span className="text-slate-500">
                Meta n'est pas relié : ajoutez META_ACCESS_TOKEN et META_AD_ACCOUNT_ID sur Railway et la dépense arrivera seule, toutes les heures. En attendant, saisie à la main ci-dessous.
              </span>
            )}
          </div>
          <AdSpendCard
            adLabels={adLabels}
            entries={entries}
            report={report}
            busy={addSpend.isPending || delSpend.isPending}
            error={addSpend.error?.message ?? null}
            onAdd={(e) => addSpend.mutate({ token, unlock, ...e })}
            onDelete={(id) => delSpend.mutate({ token, unlock, id })}
          />
        </Fold>
        <Fold title="Charges et hypothèses" summary="livraison, emballage, taux AED">
          <SettingsCard key={JSON.stringify(settings)} settings={settings} saving={saveSettings.isPending} saved={saveSettings.isSuccess} onSave={save} />
        </Fold>
        <Fold title="Coût matière au kilo" summary={`${Object.keys(settings.productCosts).length} produit${s(Object.keys(settings.productCosts).length)} avec un coût`}>
          <CostsCard
            key={`costs-${JSON.stringify(settings.productCosts)}-${JSON.stringify(settings.excludedProductIds)}`}
            catalog={catalog}
            uncosted={q.data.uncosted.map((u) => u.name).filter((n) => !catalog.some((p) => p.name.trim().toLowerCase() === n.trim().toLowerCase()))}
            settings={settings}
            saving={saveSettings.isPending}
            saved={saveSettings.isSuccess}
            onSave={save}
          />
        </Fold>
      </div>
    </div>
  )
}

/** Un bloc de réglages replié : on le voit, on l'ouvre pour modifier. */
function Fold({ title, summary, children }: { title: string; summary: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <button className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-slate-50" onClick={() => setOpen(!open)}>
        <span className="min-w-0">
          <span className="block text-[14px] font-semibold text-slate-800">{title}</span>
          <span className="block truncate text-[12px] text-slate-400">{summary}</span>
        </span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}>
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <div className="border-t border-slate-100 [&>section]:rounded-none [&>section]:border-0">{children}</div>}
    </div>
  )
}

/* ------------------------------ Couleurs ------------------------------ */

const GAIN = 'font-bold text-[#15803d]'
const LOSS = 'font-bold text-[#b91c1c]'
/** Toute somme négative (dépense ou perte) : rouge ; positive : vert. */
const COST = LOSS
const tone = (m: number) => (m < 0 ? LOSS : m > 0 ? GAIN : 'font-semibold text-slate-400')

function Money({ m, unit = true, className = '' }: { m: number | null; unit?: boolean; className?: string }) {
  if (m === null) return <span className="text-slate-300">à saisir</span>
  return (
    <span className={`${tone(m)} tabular-nums ${className}`}>
      {m > 0 ? '+' : ''}
      {signed(m)}
      {unit && <span className="ml-1 text-[0.55em] font-semibold opacity-70">DT</span>}
    </span>
  )
}

/* ------------------------------ À améliorer ------------------------------ */

const LEVEL_STYLE: Record<Advice['level'], { dot: string; label: string }> = {
  urgent: { dot: 'bg-[#b91c1c]', label: 'Urgent' },
  attention: { dot: 'bg-[#d97706]', label: 'À regarder' },
  info: { dot: 'bg-slate-300', label: 'Info' },
}

function AdviceCard({ advice }: { advice: Advice[] }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-[15px] font-semibold text-slate-800">À améliorer</h2>
      <ul className="mt-3 divide-y divide-slate-100">
        {advice.map((a) => (
          <li key={a.title} className="flex gap-3 py-3 first:pt-0 last:pb-0">
            <span className={`mt-[7px] h-2 w-2 shrink-0 rounded-full ${LEVEL_STYLE[a.level].dot}`} aria-label={LEVEL_STYLE[a.level].label} />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold leading-snug text-slate-800">{a.title}</p>
              <p className="mt-0.5 text-[12.5px] leading-snug text-slate-500">{a.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ------------------------------ Chiffres clés ------------------------------ */

function Headline({ report, balance }: { report: ProfitReport; balance: number | null }) {
  const r = report.realised
  const net = r.profitMillimes
  const adPerOrder = r.adSpendMillimes === null || r.orders === 0 ? null : r.adSpendMillimes / r.orders
  const tile = 'rounded-2xl border px-5 py-4'
  const plain = 'border-slate-200 bg-white'
  const label = 'text-[12.5px] text-slate-500'
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <div className={`${tile} col-span-2 xl:col-span-1 ${net === null ? plain : net < 0 ? 'border-[#fecaca] bg-[#fef2f2]' : 'border-[#bbf7d0] bg-[#f0fdf4]'}`}>
        <p className={label}>Bénéfice net</p>
        <p className="mt-1.5 text-[30px] leading-none">
          <Money m={net} />
        </p>
        <p className="mt-2 text-[12px] text-slate-500">{r.orders} commande{s(r.orders)} livrée{s(r.orders)}</p>
      </div>
      <div className={`${tile} ${plain}`}>
        <p className={label}>Avant la pub</p>
        <p className="mt-1.5 text-[24px] leading-none">
          <Money m={r.beforeAdMillimes} />
        </p>
        <p className="mt-2 text-[12px] text-slate-500">ventes − matière, emballage, retours</p>
      </div>
      <div className={`${tile} ${plain}`}>
        <p className={label}>Pub par commande livrée</p>
        <p className={`mt-1.5 text-[24px] leading-none ${COST}`}>{adPerOrder === null ? '—' : `−${moneyAvgDT(adPerOrder)}`}<span className="ml-1 text-[0.55em] opacity-70">DT</span></p>
        <p className="mt-2 text-[12px] text-slate-500">{report.counts.returned} retour{s(report.counts.returned)}</p>
      </div>
      <div className={`${tile} ${plain}`}>
        <p className={label}>En caisse</p>
        <p className="mt-1.5 text-[24px] leading-none">
          {balance === null ? <span className="text-slate-300">à saisir</span> : <span className="font-bold tabular-nums text-slate-800">{signed(balance)}<span className="ml-1 text-[0.55em] opacity-70">DT</span></span>}
        </p>
        <p className="mt-2 text-[12px] text-slate-500">{report.counts.inProgress} commande{s(report.counts.inProgress)} en cours</p>
      </div>
    </div>
  )
}

/* ------------------------------ Compte de résultat ------------------------------ */

function Statement({ report }: { report: ProfitReport }) {
  const a = report.realised
  const b = report.expected
  const ratePct = Math.round(report.deliveryRate * 100)
  const missing = Array.from(new Set([...a.missing, ...b.missing]))

  type Line = { label: string; get: (x: ProfitScenario) => number | null; minus?: boolean; total?: boolean; note?: string }
  const lines: Line[] = [
    { label: 'Ventes', get: (x) => x.revenueMillimes },
    { label: 'Livraison payée par les clients', get: (x) => x.deliveryCollectedMillimes },
    { label: 'Transporteur', get: (x) => x.carrierCostMillimes, minus: true },
    { label: 'Colis retournés', get: (x) => x.returnCostMillimes, minus: true },
    { label: 'Emballage', get: (x) => x.packagingMillimes, minus: true },
    { label: 'Publicité', get: (x) => x.adSpendMillimes, minus: true },
    {
      label: 'Matière première',
      get: (x) => x.productCostMillimes,
      minus: true,
      note: a.productCostEstimated || b.productCostEstimated ? 'en partie estimée' : undefined,
    },
    { label: 'Bénéfice', get: (x) => x.profitMillimes, total: true },
  ]

  const cell = (v: number | null, minus?: boolean, total?: boolean) => {
    if (v === null) return <span className="text-slate-300">à saisir</span>
    const value = minus ? -v : v
    const cls = minus && value !== 0 ? COST : tone(value)
    return <span className={`${cls} ${total ? 'text-[15px]' : ''}`}>{value > 0 ? '+' : ''}{signed(value)}</span>
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-[15px] font-semibold text-slate-800">Compte de résultat</h2>
      <p className="mt-0.5 text-[12px] text-slate-400">
        {a.orders} livrée{s(a.orders)} · {report.counts.inProgress} en cours · {report.counts.returned} retour{s(report.counts.returned)} · {report.counts.cancelledBeforeShipping} annulée{s(report.counts.cancelledBeforeShipping)} avant envoi
      </p>
      <p className="mt-0.5 text-[12px] text-slate-400">
        « Prévu » : les commandes en cours comptées à {ratePct} % livrées
        {report.deliveryRateBasis === 'periode' ? ' (taux de la période)' : report.deliveryRateBasis === 'historique' ? ' (taux de tout l’historique)' : ' (pas encore assez de colis : 100 %)'}, le reste en retours.
      </p>
      <table className="mt-4 w-full text-[13.5px] tabular-nums">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-400">
            <th className="pb-2 font-medium">DT</th>
            <th className="pb-2 text-right font-medium">Livré</th>
            <th className="pb-2 text-right font-medium">Prévu ({ratePct} % livrés)</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.label} className={l.total ? 'border-t-2 border-slate-200 bg-slate-50/60' : 'border-t border-slate-100'}>
              <td className={`py-2.5 pr-2 ${l.total ? 'pl-2 font-bold text-slate-800' : 'text-slate-600'}`}>
                {l.label}
                {l.note && <span className="ml-1.5 text-[11.5px] font-normal text-slate-400">({l.note})</span>}
              </td>
              <td className="py-2.5 text-right">{cell(l.get(a), l.minus, l.total)}</td>
              <td className={`py-2.5 text-right ${l.total ? 'pr-2' : ''}`}>{cell(l.get(b), l.minus, l.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {missing.length > 0 && (
        <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-[12.5px] leading-snug text-amber-900">
          Il manque {missing.map((m) => MISSING_LABELS[m]).join(', ')} : ouvrez les réglages en bas de page.
        </p>
      )}
      {report.adSpend.uncoveredDays > 0 && !report.adSpend.nothingEntered && (
        <p className="mt-2 text-[12px] leading-snug text-amber-700">
          {report.adSpend.uncoveredDays} jour{s(report.adSpend.uncoveredDays)} sans dépense pub saisie, comptés à 0.
        </p>
      )}
    </section>
  )
}

/* ------------------------------ Relevé par mois ------------------------------ */

type DayRow = {
  day: string
  spendMillimes: number | null
  delivered: number
  returned: number
  inProgress: number
  cancelled: number
  adPerDeliveredMillimes: number | null
}

/** Le tableau de bord du budget : pub par commande livrée, jour par jour.
 * Vert sous 13 DT (on peut monter le budget), orange de 13 à 18, rouge
 * au-dessus de 18 DT : la commande a coûté plus que ce qu'elle laisse. */
function DailyCard({ days }: { days: DayRow[] }) {
  if (days.length === 0) return null
  const badge = (m: number | null) => {
    if (m === null) return <span className="text-slate-400">—</span>
    const cls = m > 18000 ? 'bg-[#fef2f2] text-[#b91c1c]' : m > 13000 ? 'bg-[#fff7ed] text-[#c2410c]' : 'bg-[#f0fdf4] text-[#15803d]'
    return <span className={`inline-block rounded-lg px-2 py-0.5 font-bold ${cls}`}>{moneyAvgDT(m)}</span>
  }
  const fmtDay = (d: string) => {
    const [, mo, dd] = d.split('-').map(Number)
    return `${dd} ${MONTHS_FR[mo - 1]}`
  }
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-[15px] font-semibold text-slate-800">Pub par commande livrée, jour par jour</h2>
      <p className="mt-0.5 text-[12px] text-slate-500">
        14 derniers jours. Les colis encore en route comptent à 94 %. <span className="text-[#15803d]">Vert</span> sous 13 DT : on peut monter le budget.{' '}
        <span className="text-[#c2410c]">Orange</span> 13–18 DT : on garde. <span className="text-[#b91c1c]">Rouge</span> au-dessus de 18 DT : on baisse.
      </p>
      <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[640px] text-[13px] tabular-nums">
          <thead className="bg-slate-50 text-right text-[11px] uppercase tracking-[0.06em] text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-left font-semibold">Jour</th>
              <th className="px-3 py-2.5 font-semibold">Pub Meta</th>
              <th className="px-3 py-2.5 font-semibold">Livrées</th>
              <th className="px-3 py-2.5 font-semibold">En route</th>
              <th className="px-3 py-2.5 font-semibold">Retours</th>
              <th className="px-3 py-2.5 font-semibold">Annulées</th>
              <th className="bg-slate-100 px-3 py-2.5 font-semibold">Pub / livrée</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day} className="border-t border-slate-100 text-right">
                <td className="px-3 py-2 text-left font-medium text-slate-700">{fmtDay(d.day)}</td>
                <td className="px-3 py-2">{d.spendMillimes === null ? <span className="text-slate-400">?</span> : <span className={LOSS}>−{moneyAvgDT(d.spendMillimes)}</span>}</td>
                <td className="px-3 py-2 font-semibold text-[#15803d]">{d.delivered}</td>
                <td className="px-3 py-2 text-slate-600">{d.inProgress}</td>
                <td className={`px-3 py-2 ${d.returned ? LOSS : 'text-slate-400'}`}>{d.returned}</td>
                <td className="px-3 py-2 text-slate-500">{d.cancelled}</td>
                <td className="bg-slate-100 px-3 py-2">{badge(d.adPerDeliveredMillimes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

type MonthRow = {
  month: string
  days: number
  counts: ProfitReport['counts']
  realised: ProfitScenario
  expected: ProfitScenario
  adSpend: ProfitReport['adSpend']
}

const MONTHS_FR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.']

/** Depuis la première commande, un mois par ligne, même calcul que le
 * compte de résultat. Tout est calculé à chaque ouverture : commandes,
 * transporteurs et pub Meta. Ligne Total = somme de chaque colonne. */
const MONTH_COLS: { key: string; label: string; hint: string }[] = [
  { key: 'delivered', label: 'Livrées', hint: 'colis reçus par le client' },
  { key: 'returned', label: 'Retours', hint: 'colis revenus' },
  { key: 'cancelled', label: 'Annulées', hint: 'avant expédition' },
  { key: 'inProgress', label: 'En cours', hint: 'pas encore livrées' },
  { key: 'revenue', label: 'Ventes', hint: 'makroudh livrés' },
  { key: 'material', label: 'Matière', hint: 'coût des makroudh' },
  { key: 'packaging', label: 'Emballage', hint: 'boîtes, sachets, carte' },
  { key: 'returnFee', label: 'Frais retours', hint: '8 DT par retour' },
  { key: 'beforeAd', label: 'Avant pub', hint: 'ventes − 3 colonnes' },
  { key: 'ad', label: 'Pub Meta', hint: 'dépense réelle' },
  { key: 'profit', label: 'Bénéfice net', hint: 'avant pub − pub' },
]

function MonthlyCard({ months, uncosted }: { months: MonthRow[]; uncosted: { name: string; lines: number }[] }) {
  if (months.length === 0) return null
  const sum = (get: (m: MonthRow) => number | null) =>
    months.reduce<number | null>((acc, m) => {
      const v = get(m)
      return acc === null || v === null ? null : acc + v
    }, 0)
  const total = {
    delivered: sum((m) => m.counts.delivered),
    returned: sum((m) => m.counts.returned),
    cancelled: sum((m) => m.counts.cancelledBeforeShipping),
    inProgress: sum((m) => m.counts.inProgress),
    revenue: sum((m) => m.realised.revenueMillimes),
    material: sum((m) => m.realised.productCostMillimes),
    packaging: sum((m) => m.realised.packagingMillimes),
    returnFee: sum((m) => m.realised.returnCostMillimes),
    beforeAd: sum((m) => m.realised.beforeAdMillimes),
    ad: sum((m) => m.realised.adSpendMillimes),
    profit: sum((m) => m.realised.profitMillimes),
  }
  const unknown = <span className="text-slate-400" title="Donnée manquante">?</span>
  /** Une dépense : en rouge, avec le signe −. */
  const cost = (v: number | null) =>
    v === null ? unknown : v === 0 ? <span className="font-semibold text-slate-400">0</span> : <span className={LOSS}>−{moneyAvgDT(v)}</span>
  /** Un résultat : vert si positif, rouge si négatif. */
  const res = (v: number | null) =>
    v === null ? unknown : <span className={tone(v)}>{v > 0 ? '+' : ''}{signed(v)}</span>
  const count = (n: number | null, cls: string) => <span className={n ? cls : 'text-slate-400'}>{n ?? '?'}</span>
  const profitCell = (v: number | null, big = false) => (
    <span className={`inline-flex items-center justify-end gap-1.5 ${big ? 'text-[15px]' : 'text-[14px]'}`}>
      {v !== null && v !== 0 && (
        <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] text-white ${v > 0 ? 'bg-[#16a34a]' : 'bg-[#dc2626]'}`}>
          {v > 0 ? '▲' : '▼'}
        </span>
      )}
      {res(v)}
    </span>
  )
  const row = (r: ProfitScenario, c: MonthRow['counts']) => [
    count(c.delivered, 'font-semibold text-[#15803d]'),
    count(c.returned, LOSS),
    count(c.cancelledBeforeShipping, 'text-slate-600'),
    count(c.inProgress, 'text-slate-600'),
    <span className="font-semibold text-slate-800">{moneyAvgDT(r.revenueMillimes)}</span>,
    cost(r.productCostMillimes),
    cost(r.packagingMillimes),
    cost(r.returnCostMillimes),
    res(r.beforeAdMillimes),
    cost(r.adSpendMillimes),
  ]
  const profitBg = 'bg-slate-100'
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-[15px] font-semibold text-slate-800">Relevé par mois, depuis le début</h2>
      <p className="mt-0.5 text-[12px] text-slate-500">
        Calculé tout seul à chaque ouverture (commandes, Jetpack/TPE, pub Meta). Montants en DT. <span className="text-[#15803d]">Vert</span> = gain, <span className="text-[#b91c1c]">rouge</span> = dépense ou perte.
      </p>
      {uncosted.length > 0 && (
        <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-[12.5px] leading-snug text-amber-900">
          Ces produits n'ont pas de coût au kilo, d'où les « ? » : {uncosted.map((u) => `${u.name} (${u.lines})`).join(', ')}. Saisissez-les en bas, dans « Coût matière au kilo ».
        </p>
      )}
      <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[1020px] text-[13px] tabular-nums">
          <thead className="bg-slate-50">
            <tr className="text-right align-bottom">
              <th className="px-3 py-2.5 text-left">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-600">Mois</span>
              </th>
              {MONTH_COLS.map((c) => (
                <th key={c.key} className={`px-3 py-2.5 ${c.key === 'profit' ? profitBg : ''}`}>
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-700">{c.label}</span>
                  <span className="mt-0.5 block text-[10.5px] font-normal normal-case text-slate-400">{c.hint}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((m) => {
              const r = m.realised
              const [y, mo] = m.month.split('-').map(Number)
              return (
                <tr key={m.month} className="border-t border-slate-100 text-right hover:bg-slate-50/60">
                  <td className="px-3 py-2.5 text-left font-medium text-slate-700">{MONTHS_FR[mo - 1]} {y}</td>
                  {row(r, m.counts).map((cell, i) => (
                    <td key={i} className="px-3 py-2.5">{cell}</td>
                  ))}
                  <td className={`px-3 py-2.5 ${profitBg}`}>{profitCell(r.profitMillimes)}</td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-300 bg-slate-50 text-right font-bold">
              <td className="px-3 py-3 text-left text-slate-900">Total</td>
              <td className="px-3 py-3">{count(total.delivered, 'font-bold text-[#15803d]')}</td>
              <td className="px-3 py-3">{count(total.returned, LOSS)}</td>
              <td className="px-3 py-3">{count(total.cancelled, 'text-slate-700')}</td>
              <td className="px-3 py-3">{count(total.inProgress, 'text-slate-700')}</td>
              <td className="px-3 py-3 text-slate-900">{total.revenue === null ? unknown : moneyAvgDT(total.revenue)}</td>
              <td className="px-3 py-3">{cost(total.material)}</td>
              <td className="px-3 py-3">{cost(total.packaging)}</td>
              <td className="px-3 py-3">{cost(total.returnFee)}</td>
              <td className="px-3 py-3">{res(total.beforeAd)}</td>
              <td className="px-3 py-3">{cost(total.ad)}</td>
              <td className="bg-slate-200/70 px-3 py-3">{profitCell(total.profit, true)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  )
}

/* ------------------------------ Par publicité ------------------------------ */

function ByAdCard({ rows }: { rows: ProfitReport['byAd'] }) {
  if (rows.length === 0) return null
  const dt = (m: number | null) => (m === null ? '—' : moneyAvgDT(m))
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-[15px] font-semibold text-slate-800">Rentabilité par publicité</h2>
      <p className="mt-0.5 text-[12px] text-slate-400">
        Dépense saisie avec le nom de la pub, commandes reconnues par le lien. Bénéfice = ce que ses commandes ont laissé (retours déduits, en cours au taux réel) moins la dépense.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] text-[13px] tabular-nums">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-slate-400">
              <th className="pb-2 font-medium">Pub</th>
              <th className="pb-2 text-right font-medium">Dépense</th>
              <th className="pb-2 text-right font-medium">Livrées</th>
              <th className="pb-2 text-right font-medium">Retours</th>
              <th className="pb-2 text-right font-medium">Annulées</th>
              <th className="pb-2 text-right font-medium">Pub / livrée</th>
              <th className="pb-2 text-right font-medium">Bénéfice</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className="border-t border-slate-100">
                <td className="max-w-[180px] truncate py-2 pr-2 text-slate-700">{r.label}</td>
                <td className={`py-2 text-right ${r.spendMillimes ? COST : 'text-slate-300'}`}>{r.spendMillimes === null ? 'non saisie' : `−${dt(r.spendMillimes)}`}</td>
                <td className="py-2 text-right text-slate-700">{r.delivered}{r.pending > 0 && <span className="text-slate-400"> +{r.pending}</span>}</td>
                <td className={`py-2 text-right ${r.returned > 0 ? LOSS : 'text-slate-300'}`}>{r.returned}</td>
                <td className={`py-2 text-right ${r.cancelled > 0 ? COST : 'text-slate-300'}`}>{r.cancelled}</td>
                <td className="py-2 text-right text-slate-700">{dt(r.costPerDeliveredMillimes)}</td>
                <td className="py-2 text-right">{r.profitMillimes === null ? <span className="text-slate-300">—</span> : <span className={tone(r.profitMillimes)}>{r.profitMillimes > 0 ? '+' : ''}{signed(r.profitMillimes)}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/* ------------------------------ Maher ------------------------------ */

type SpeechRec = {
  lang: string
  interimResults: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

const VOICE_LANGS = [
  { code: 'ar-TN', label: 'Tounsi' },
  { code: 'ar-SA', label: 'العربية' },
  { code: 'en-US', label: 'English' },
  { code: 'fr-FR', label: 'Français' },
]

function speak(text: string) {
  try {
    const u = new SpeechSynthesisUtterance(text.replace(/[*#_`]/g, ''))
    u.lang = /[؀-ۿ]/.test(text) ? 'ar-SA' : /\b(le|la|les|des|est)\b/i.test(text) ? 'fr-FR' : 'en-US'
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(u)
  } catch {
    /* pas de synthèse vocale sur ce navigateur */
  }
}

function MaherCard({ token, unlock, period }: { token: string; unlock: string; period: DashboardPeriod }) {
  const [msgs, setMsgs] = useState<{ role: 'user' | 'assistant'; content: string }[]>([])
  const [text, setText] = useState('')
  const [voiceLang, setVoiceLang] = useState('ar-TN')
  const [listening, setListening] = useState(false)
  const [readAloud, setReadAloud] = useState(false)
  const ask = trpc.profit.maher.useMutation({
    onSuccess: (r) => {
      setMsgs((m) => [...m, { role: 'assistant', content: r.reply }])
      if (readAloud) speak(r.reply)
    },
  })

  const send = (content: string) => {
    const c = content.trim()
    if (!c || ask.isPending) return
    const next = [...msgs, { role: 'user' as const, content: c }]
    setMsgs(next)
    setText('')
    ask.mutate({ token, unlock, period: periodInput(period), messages: next })
  }

  const listen = () => {
    const W = window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec }
    const Rec = W.SpeechRecognition ?? W.webkitSpeechRecognition
    if (!Rec) return
    const rec = new Rec()
    rec.lang = voiceLang
    rec.interimResults = false
    rec.onresult = (e) => send(e.results[0][0].transcript)
    rec.onend = () => setListening(false)
    setListening(true)
    rec.start()
  }

  return (
    <section className="flex h-[440px] flex-col rounded-2xl border border-slate-200 bg-white">
      <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-3.5">
        <span className="grid h-9 w-9 place-items-center rounded-full bg-slate-900 text-[14px] font-bold text-white">M</span>
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold text-slate-800">Maher</p>
          <p className="text-[11.5px] text-slate-400">ton comptable · voit commandes, coûts, pub et caisse</p>
        </div>
        <button
          className={`rounded-full px-2.5 py-1 text-[11.5px] ${readAloud ? 'bg-slate-900 text-white' : 'border border-slate-200 text-slate-500'}`}
          onClick={() => setReadAloud(!readAloud)}
          title="Lire les réponses à voix haute"
        >
          🔊
        </button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4" dir="auto">
        {msgs.length === 0 && (
          <div className="space-y-2">
            <p className="text-[12.5px] text-slate-400">Pose ta question en tounsi, en arabe, en anglais ou en français.</p>
            {['شنوة الحالة المالية اليوم؟', 'Which ad brings the cheapest delivered orders?', 'قداش لازمني طلبيات في النهار باش نربح؟'].map((q) => (
              <button key={q} className="block rounded-full border border-slate-200 px-3 py-1 text-left text-[12.5px] text-slate-600 hover:bg-slate-50" onClick={() => send(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <p
              dir="auto"
              className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-[13.5px] leading-relaxed ${m.role === 'user' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-800'}`}
            >
              {m.content}
            </p>
          </div>
        ))}
        {ask.isPending && <p className="text-[12.5px] text-slate-400">Maher calcule…</p>}
        {ask.error && <p className="text-[12.5px] text-[#b91c1c]">{ask.error.message}</p>}
      </div>
      <form
        className="flex items-center gap-2 border-t border-slate-100 p-3"
        onSubmit={(e) => {
          e.preventDefault()
          send(text)
        }}
      >
        <select className="rounded-full border border-slate-200 bg-white px-2 py-1.5 text-[12px] text-slate-600" value={voiceLang} onChange={(e) => setVoiceLang(e.target.value)} title="Langue du micro">
          {VOICE_LANGS.map((l) => (
            <option key={l.code} value={l.code}>{l.label}</option>
          ))}
        </select>
        <button type="button" onClick={listen} className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${listening ? 'bg-[#b91c1c] text-white' : 'bg-slate-100 text-slate-700'}`} title="Parler">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" /></svg>
        </button>
        <input dir="auto" className="min-w-0 flex-1 rounded-full border border-slate-200 px-4 py-2 text-[13.5px] outline-none focus:border-slate-400" placeholder="Écris à Maher…" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="rounded-full bg-slate-900 px-4 py-2 text-[13px] font-medium text-white disabled:opacity-40" disabled={!text.trim() || ask.isPending}>
          Envoyer
        </button>
      </form>
    </section>
  )
}

/* ------------------------------ Trésorerie ------------------------------ */

type TreasuryData = {
  treasury: { openingMillimes: number | null; openingDate: string | null; movements: { id: string; date: string; amountMillimes: number; category: MovementCategory; note?: string }[] }
  balanceMillimes: number | null
  receivableMillimes: number | null
  receivableOrders: number
  nextPayout: string
}

const INCOMING: MovementCategory[] = ['jetpack', 'apport']

function TreasuryCard({
  data,
  busy,
  onOpening,
  onAdd,
  onDelete,
}: {
  data: TreasuryData
  busy: boolean
  onOpening: (amountMillimes: number, date: string) => void
  onAdd: (m: { date: string; amountMillimes: number; category: MovementCategory; note?: string }) => void
  onDelete: (id: string) => void
}) {
  const [opening, setOpening] = useState(millimesToDt(data.treasury.openingMillimes))
  const [openingDate, setOpeningDate] = useState(data.treasury.openingDate ?? todayKey())
  const [date, setDate] = useState(todayKey())
  const [amount, setAmount] = useState('')
  const [cat, setCat] = useState<MovementCategory>('jetpack')
  const [showAll, setShowAll] = useState(false)
  const dateFr = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })
  const mv = [...data.treasury.movements].sort((a, b) => (a.date < b.date ? 1 : -1))
  const amt = dtToMillimes(amount)
  const field = 'rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 outline-none focus:border-slate-400'

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-[15px] font-semibold text-slate-800">Caisse</h2>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-slate-50 px-3.5 py-3">
          <p className="text-[12px] text-slate-500">Solde</p>
          <p className="mt-1 text-[20px] font-bold tabular-nums text-slate-800">{data.balanceMillimes === null ? '—' : `${signed(data.balanceMillimes)} DT`}</p>
        </div>
        <div className="rounded-xl bg-[#f0fdf4] px-3.5 py-3">
          <p className="text-[12px] text-slate-500">Jetpack doit (estim.)</p>
          <p className={`mt-1 text-[20px] tabular-nums ${GAIN}`}>{data.receivableMillimes === null ? '—' : `+${moneyDT(data.receivableMillimes)} DT`}</p>
          <p className="text-[11.5px] text-slate-500">{data.receivableOrders} livrée{s(data.receivableOrders)} · versement {dateFr(data.nextPayout)}</p>
        </div>
      </div>

      {data.treasury.openingMillimes === null && (
        <div className="mt-4 flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-slate-300 p-3">
          <label className="text-[12px] text-slate-500">
            Argent en caisse aujourd'hui
            <input inputMode="decimal" className={`${field} mt-1 block w-[120px]`} value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0" />
          </label>
          <input type="date" className={field} value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
          <button className={BTN} disabled={busy || dtToMillimes(opening) === null} onClick={() => onOpening(dtToMillimes(opening) ?? 0, openingDate)}>
            Départ
          </button>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select className={field} value={cat} onChange={(e) => setCat(e.target.value as MovementCategory)}>
          {MOVEMENT_CATEGORIES.map((c) => (
            <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
          ))}
        </select>
        <input inputMode="decimal" className={`${field} w-[90px]`} placeholder="DT" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <input type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} />
        <button
          className={BTN}
          disabled={busy || amt === null || amt === 0}
          onClick={() => {
            if (amt === null) return
            onAdd({ date, amountMillimes: INCOMING.includes(cat) ? amt : -amt, category: cat })
            setAmount('')
          }}
        >
          Ajouter
        </button>
      </div>

      {mv.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100 text-[13px]">
          {(showAll ? mv : mv.slice(0, 5)).map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2 py-2">
              <span className="min-w-0 truncate text-slate-600">
                {dateFr(m.date)} · {CATEGORY_LABELS[m.category]}
              </span>
              <span className="flex shrink-0 items-center gap-3">
                <span className={`tabular-nums ${m.amountMillimes < 0 ? COST : GAIN}`}>{m.amountMillimes > 0 ? '+' : ''}{signed(m.amountMillimes)}</span>
                <button className="text-[11.5px] text-slate-300 hover:text-[#b91c1c]" disabled={busy} onClick={() => onDelete(m.id)} aria-label="Supprimer">✕</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {mv.length > 5 && (
        <button className="mt-1 text-[12px] text-slate-500 underline" onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Moins' : `Tout voir (${mv.length})`}
        </button>
      )}
    </section>
  )
}

/* ------------------------------ Dépenses pub ------------------------------ */

function AdSpendCard({
  adLabels,
  entries,
  report,
  busy,
  error,
  onAdd,
  onDelete,
}: {
  adLabels: string[]
  entries: { id: string; from: string; to: string; amountCents: number; currency: 'AED' | 'TND'; note?: string; adLabel?: string }[]
  report: ProfitReport
  busy: boolean
  error: string | null
  onAdd: (e: { from: string; to: string; amountCents: number; currency: 'AED' | 'TND'; note?: string; adLabel?: string }) => void
  onDelete: (id: string) => void
}) {
  const [from, setFrom] = useState(todayKey())
  const [to, setTo] = useState(todayKey())
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState<'AED' | 'TND'>('AED')
  const [note, setNote] = useState('')
  const [adLabel, setAdLabel] = useState('')

  const parsed = Number(amount.trim().replace(',', '.'))
  const valid = amount.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 && from <= to

  const dateFr = (d: string) =>
    new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })

  return (
    <Card
      hint="Le montant dépensé d'Ads Manager, sur la plage de dates affichée là-bas."
    >
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className={LABEL}>Du</span>
          <input type="date" className={INPUT} value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          <span className={LABEL}>Au</span>
          <input type="date" className={INPUT} value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <label>
          <span className={LABEL}>Montant</span>
          <input
            inputMode="decimal"
            className={INPUT}
            placeholder="783"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <label>
          <span className={LABEL}>Devise</span>
          <select className={INPUT} value={currency} onChange={(e) => setCurrency(e.target.value as 'AED' | 'TND')}>
            <option value="AED">AED (Meta)</option>
            <option value="TND">DT</option>
          </select>
        </label>
        <label className="col-span-2">
          <span className={LABEL}>Publicité (nom dans le lien, vide = dépense globale)</span>
          <input className={INPUT} list="ad-labels" placeholder="A | 040674" maxLength={120} value={adLabel} onChange={(e) => setAdLabel(e.target.value)} />
          <datalist id="ad-labels">
            {adLabels.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </label>
        <label className="col-span-2">
          <span className={LABEL}>Note (facultatif)</span>
          <input className={INPUT} placeholder="Meta, TikTok…" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button
          className={BTN}
          disabled={!valid || busy}
          onClick={() => {
            onAdd({ from, to, amountCents: Math.round(parsed * 100), currency, note: note.trim() || undefined, adLabel: adLabel.trim() || undefined })
            setAmount('')
            setNote('')
          }}
        >
          Ajouter
        </button>
        {from > to && <span className="text-[12px] text-[#b3303f]">La fin est avant le début.</span>}
        {error && <span className="text-[12px] text-[#b3303f]">{error}</span>}
      </div>

      {entries.length > 0 && (
        <ul className="mt-4 divide-y divide-[#f0ece6] border-t border-[#f0ece6]">
          {entries.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-2 py-2 text-[13px]">
              <span className="min-w-0 truncate text-ink/75">
                {dateFr(e.from)} → {dateFr(e.to)}
                {e.adLabel && <span className="ml-1.5 font-medium text-ink/70">· {e.adLabel}</span>}
                {e.note && <span className="ml-1.5 text-ink/45">· {e.note}</span>}
              </span>
              <span className="flex shrink-0 items-center gap-3 tabular-nums">
                <span className="font-medium text-ink">
                  {(e.amountCents / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} {e.currency === 'AED' ? 'AED' : 'DT'}
                </span>
                <button
                  className="text-[12px] text-ink/40 hover:text-[#b3303f]"
                  disabled={busy}
                  onClick={() => onDelete(e.id)}
                  aria-label="Supprimer cette dépense"
                >
                  Supprimer
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {report.adSpend.millimes !== null && (
        <p className="mt-3 text-[12px] text-ink/50">
          Sur la période choisie : {moneyDT(report.adSpend.millimes)} DT.
        </p>
      )}
    </Card>
  )
}

/* ------------------------------ Réglages ------------------------------ */

type SettingsPatch = Partial<ProfitSettings>

/** Valeur enregistrée, sinon la valeur donnée par Amine le 6 déc. 2026 —
 * pré-remplie dans le formulaire seulement : rien n'est compté tant que
 * personne n'a cliqué sur « Enregistrer ». Pas de coût de makroudh ici :
 * ce fichier part dans le site public, les coûts restent en base. */
const orDefault = (m: number | null, d: string) => (m === null ? d : millimesToDt(m))

function SettingsCard({
  settings,
  saving,
  saved,
  onSave,
}: {
  settings: ProfitSettings
  saving: boolean
  saved: boolean
  onSave: (s: SettingsPatch) => void
}) {
  const fromSettings = () => ({
    rate: settings.aedToTndMillimes === null ? '' : String(settings.aedToTndMillimes / 1000).replace('.', ','),
    tpe: orDefault(settings.carrierFeeMillimes.tpe, '8'),
    jetpack: orDefault(settings.carrierFeeMillimes.jetpack, '8'),
    autre: orDefault(settings.carrierFeeMillimes.autre, '8'),
    retour: orDefault(settings.returnFeeMillimes, '8'),
    box1kg: orDefault(settings.packaging.box1kg, '0,2'),
    box500g: orDefault(settings.packaging.box500g, '0,15'),
    sticker: orDefault(settings.packaging.sticker, '0,35'),
    bag: orDefault(settings.packaging.bag, '0,045'),
    outerBag: orDefault(settings.packaging.outerBag, '0,1'),
    label: orDefault(settings.packaging.label, '0,5'),
    card: orDefault(settings.packaging.card, '0,2'),
    hypothese:
      settings.costRateHypothesis === null ? '' : String(Math.round(settings.costRateHypothesis * 1000) / 10).replace('.', ','),
  })
  // Les valeurs enregistrées sont relues par remontage (voir `key` chez le
  // parent), pas par un effet.
  const [f, setF] = useState(fromSettings)

  const field = (key: keyof typeof f, label: string, placeholder: string, unit: string) => (
    <label>
      <span className={LABEL}>{label}</span>
      <div className="relative">
        <input
          inputMode="decimal"
          className={`${INPUT} pr-10`}
          placeholder={placeholder}
          value={f[key]}
          onChange={(e) => setF({ ...f, [key]: e.target.value })}
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-ink/40">{unit}</span>
      </div>
    </label>
  )

  const hyp = f.hypothese.trim() === '' ? null : Number(f.hypothese.replace(',', '.')) / 100
  const unsaved = settings.returnFeeMillimes === null

  return (
    <Card hint="Laisser vide = inconnu (jamais compté à 0). Taper 0 si c'est gratuit.">
      <div className="grid grid-cols-2 gap-2">
        {field('rate', '1 AED débité (TVA + frais banque)', '0,985', 'DT')}
        {field('retour', 'Colis retourné', '8', 'DT')}
        {field('tpe', 'Team Parcel / colis', '8', 'DT')}
        {field('jetpack', 'Jetpack / colis', '8', 'DT')}
        {field('autre', 'Sans transporteur', '8', 'DT')}
        <span />
        {field('box1kg', 'Boîte 1 kg', '0,2', 'DT')}
        {field('box500g', 'Boîte 500 g', '0,15', 'DT')}
        {field('sticker', 'Sticker / boîte', '0,35', 'DT')}
        {field('bag', 'Sachet intérieur / boîte', '0,045', 'DT')}
        {field('outerBag', 'Sac extérieur / boîte', '0,1', 'DT')}
        {field('label', 'Bordereau imprimé / commande', '0,5', 'DT')}
        {field('card', 'Carte merci / commande', '0,2', 'DT')}
        <span />
        <div className="col-span-2">{field('hypothese', 'Makroudh sans coût saisi : % du prix', '', '%')}</div>
      </div>
      <p className="mt-2 text-[11.5px] leading-snug text-ink/45">
        Le client paie les 8 DT de livraison au transporteur : ils entrent et sortent, la boutique ne paie que
        les retours. Les boîtes se comptent sur le poids commandé (2,5 kg = 2 boîtes de 1 kg + 1 de 500 g ;
        un pack = une boîte de 500 g par saveur), chacune avec son sticker, son sachet intérieur et son sac extérieur ; plus, par commande, le bordereau imprimé et la carte merci.
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button
          className={BTN}
          disabled={saving || (hyp !== null && !(hyp >= 0 && hyp <= 1))}
          onClick={() =>
            onSave({
              aedToTndMillimes: dtToMillimes(f.rate),
              carrierFeeMillimes: {
                tpe: dtToMillimes(f.tpe),
                jetpack: dtToMillimes(f.jetpack),
                autre: dtToMillimes(f.autre),
              },
              returnFeeMillimes: dtToMillimes(f.retour),
              packaging: {
                box1kg: dtToMillimes(f.box1kg),
                box500g: dtToMillimes(f.box500g),
                sticker: dtToMillimes(f.sticker),
                bag: dtToMillimes(f.bag),
                outerBag: dtToMillimes(f.outerBag),
                label: dtToMillimes(f.label),
                card: dtToMillimes(f.card),
              },
              costRateHypothesis: hyp !== null && Number.isFinite(hyp) ? hyp : null,
            })
          }
        >
          Enregistrer
        </button>
        {unsaved && !saved && <span className="text-[12px] text-[#9a5b12]">Pré-rempli, pas encore enregistré</span>}
        {saved && !saving && <span className="text-[12px] text-[#1d6b47]">Enregistré</span>}
      </div>
    </Card>
  )
}

/* ------------------------------ Coûts matière ------------------------------ */

type CatalogItem = { id: number; name: string; priceMillimes: number; excluded: boolean }

function CostsCard({
  catalog,
  uncosted,
  settings,
  saving,
  saved,
  onSave,
}: {
  catalog: CatalogItem[]
  uncosted: string[]
  settings: ProfitSettings
  saving: boolean
  saved: boolean
  onSave: (s: SettingsPatch) => void
}) {
  // Produits sortis du catalogue mais présents dans d'anciennes commandes :
  // leur coût se saisit par leur nom.
  const oldKey = (n: string) => `name:${n.normalize('NFC').trim().toLowerCase()}`
  const oldNames = Array.from(
    new Set([
      ...uncosted,
      ...Object.keys(settings.productCosts)
        .filter((k) => k.startsWith('name:'))
        .map((k) => k.slice(5)),
    ]),
  )
  const [costs, setCosts] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(catalog.map((p) => [String(p.id), millimesToDt(settings.productCosts[String(p.id)] ?? null)])),
    ...Object.fromEntries(oldNames.map((n) => [oldKey(n), millimesToDt(settings.productCosts[oldKey(n)] ?? null)])),
  }))
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set(catalog.filter((p) => p.excluded).map((p) => p.id)))
  const missing = catalog.filter((p) => !excluded.has(p.id) && (costs[String(p.id)] ?? '').trim() === '')

  return (
    <Card
      hint="Visible seulement ici, derrière le code. Cochez « hors bénéfice » pour un produit vendu pour quelqu'un d'autre."
    >
      <table className="w-full text-[13px] tabular-nums">
        <thead>
          <tr className="text-left text-[11.5px] uppercase tracking-wide text-ink/45">
            <th className="pb-2 font-medium">Produit</th>
            <th className="pb-2 text-right font-medium">Vente/kg</th>
            <th className="pb-2 pl-3 font-medium">Coût/kg</th>
            <th className="pb-2 text-center font-medium">Hors bénéfice</th>
          </tr>
        </thead>
        <tbody>
          {catalog.map((p) => {
            const off = excluded.has(p.id)
            return (
              <tr key={p.id} className={`border-t border-[#f0ece6] ${off ? 'text-ink/35' : ''}`}>
                <td className="py-1.5 pr-2">{p.name}</td>
                <td className="py-1.5 text-right">{moneyDT(p.priceMillimes)}</td>
                <td className="py-1.5 pl-3">
                  <input
                    inputMode="decimal"
                    disabled={off}
                    className="w-[80px] rounded-md border border-[#e2dcd4] bg-white px-2 py-1 text-[13px] text-ink tabular-nums outline-none focus:border-ink/40 disabled:opacity-40"
                    value={costs[String(p.id)] ?? ''}
                    onChange={(e) => setCosts({ ...costs, [String(p.id)]: e.target.value })}
                  />
                </td>
                <td className="py-1.5 text-center">
                  <input
                    type="checkbox"
                    checked={off}
                    onChange={(e) => {
                      const next = new Set(excluded)
                      if (e.target.checked) next.add(p.id)
                      else next.delete(p.id)
                      setExcluded(next)
                    }}
                  />
                </td>
              </tr>
            )
          })}
          {oldNames.map((n) => (
            <tr key={oldKey(n)} className="border-t border-[#f0ece6]">
              <td className="py-1.5 pr-2">
                {n} <span className="text-[11px] text-ink/40">(ancien produit)</span>
              </td>
              <td className="py-1.5 text-right text-ink/30">—</td>
              <td className="py-1.5 pl-3">
                <input
                  inputMode="decimal"
                  className="w-[80px] rounded-md border border-[#e2dcd4] bg-white px-2 py-1 text-[13px] text-ink tabular-nums outline-none focus:border-ink/40"
                  value={costs[oldKey(n)] ?? ''}
                  onChange={(e) => setCosts({ ...costs, [oldKey(n)]: e.target.value })}
                />
              </td>
              <td />
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          className={BTN}
          disabled={saving}
          onClick={() => {
            const productCosts: Record<string, number> = {}
            for (const [id, v] of Object.entries(costs)) {
              const m = dtToMillimes(v)
              if (m !== null) productCosts[id] = m
            }
            onSave({ productCosts, excludedProductIds: Array.from(excluded) })
          }}
        >
          Enregistrer les coûts
        </button>
        {missing.length > 0 && (
          <span className="text-[12px] text-[#9a5b12]">
            {missing.length} produit{s(missing.length)} sans coût : {missing.map((p) => p.name).join(', ')}
          </span>
        )}
        {saved && !saving && <span className="text-[12px] text-[#1d6b47]">Enregistré</span>}
      </div>
    </Card>
  )
}
