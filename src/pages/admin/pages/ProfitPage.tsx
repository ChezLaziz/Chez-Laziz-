import { useEffect, useMemo, useState } from 'react'
import qrcode from 'qrcode-generator'
import { trpc } from '@/providers/trpc'
import type { Advice } from '@contracts/profitAdvice'
import {
  MISSING_LABELS,
  type ProfitReport,
  type ProfitScenario,
  type ProfitSettings,
} from '@contracts/profit'
import { moneyAvgDT, moneyDT } from '../ui/format'
import { Card, Kpi, KpiStrip } from '../ui/Card'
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

const signed = (m: number) => `${m < 0 ? '−' : ''}${moneyDT(Math.abs(m))}`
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
  const refresh = { onSuccess: () => void utils.profit.get.invalidate() }
  const saveSettings = trpc.profit.saveSettings.useMutation(refresh)
  const addSpend = trpc.profit.addAdSpend.useMutation(refresh)
  const delSpend = trpc.profit.deleteAdSpend.useMutation(refresh)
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
        <Skeleton className="h-[124px] rounded-xl" />
        <Skeleton className="h-[380px] rounded-xl" />
      </div>
    )
  }

  const { report, settings, entries, advice, catalog } = q.data
  const save = (patch: SettingsPatch) => saveSettings.mutate({ token, unlock, settings: { ...settings, ...patch } })

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button className="text-[12.5px] text-ink/50 hover:text-ink" onClick={onLock}>
          Verrouiller la page
        </button>
      </div>
      <Headline report={report} />
      <AdviceCard advice={advice} />
      <div className="grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <Statement report={report} />
        </div>
        <div className="space-y-4 lg:col-span-2">
          <AdSpendCard
            entries={entries}
            report={report}
            busy={addSpend.isPending || delSpend.isPending}
            error={addSpend.error?.message ?? null}
            onAdd={(e) => addSpend.mutate({ token, unlock, ...e })}
            onDelete={(id) => delSpend.mutate({ token, unlock, id })}
          />
          <SettingsCard
            key={JSON.stringify(settings)}
            settings={settings}
            saving={saveSettings.isPending}
            saved={saveSettings.isSuccess}
            onSave={save}
          />
        </div>
      </div>
      <CostsCard
        key={`costs-${JSON.stringify(settings.productCosts)}-${JSON.stringify(settings.excludedProductIds)}`}
        catalog={catalog}
        settings={settings}
        saving={saveSettings.isPending}
        saved={saveSettings.isSuccess}
        onSave={save}
      />
    </div>
  )
}

/* ------------------------------ À améliorer ------------------------------ */

const LEVEL_STYLE: Record<Advice['level'], { dot: string; label: string }> = {
  urgent: { dot: 'bg-[#b3303f]', label: 'Urgent' },
  attention: { dot: 'bg-[#c98a1b]', label: 'À regarder' },
  info: { dot: 'bg-ink/30', label: 'Info' },
}

function AdviceCard({ advice }: { advice: Advice[] }) {
  return (
    <Card title="À améliorer" hint="Calculé sur la période choisie, du plus coûteux au moins coûteux.">
      <ul className="divide-y divide-[#f0ece6]">
        {advice.map((a) => (
          <li key={a.title} className="flex gap-3 py-2.5 first:pt-0 last:pb-0">
            <span className={`mt-[6px] h-2 w-2 shrink-0 rounded-full ${LEVEL_STYLE[a.level].dot}`} aria-label={LEVEL_STYLE[a.level].label} />
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold leading-snug text-ink">{a.title}</p>
              <p className="mt-0.5 text-[12.5px] leading-snug text-ink/65">{a.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/* ------------------------------ Chiffres clés ------------------------------ */

function Headline({ report }: { report: ProfitReport }) {
  const r = report.realised
  const b = report.ifAllDelivered
  // Tant que le coût des makroudh manque, le chiffre utile n'est pas un
  // tiret : c'est ce qui reste APRÈS pub, transporteur et emballage. Le
  // libellé le dit, pour qu'on ne le lise pas comme un bénéfice net.
  const net = r.profitMillimes !== null
  const main = net ? r.profitMillimes : r.beforeProductCostMillimes
  const projected = b.profitMillimes ?? b.beforeProductCostMillimes
  const perOrder = main === null || r.orders === 0 ? null : main / r.orders
  const adPerOrder = r.adSpendMillimes === null || r.orders === 0 ? null : r.adSpendMillimes / r.orders
  const avgBasket = r.orders === 0 ? null : r.revenueMillimes / r.orders
  const round = (m: number) => Math.round(m / 100) * 100
  const dt = (m: number | null) => (m === null ? '—' : signed(m))
  const unit = (m: number | null) => (m === null ? undefined : 'DT')

  return (
    <div>
      <KpiStrip>
        <Kpi
          label={net ? (r.productCostEstimated ? 'Bénéfice net (estimé)' : 'Bénéfice net') : 'Reste avant coût des makroudh'}
          value={dt(main)}
          unit={unit(main)}
          detail={main === null ? 'voir ce qui manque ci-dessous' : `sur ${r.orders} commande${s(r.orders)} livrée${s(r.orders)}`}
        />
        <Kpi
          label={net ? 'Bénéfice par commande livrée' : 'Reste par commande livrée'}
          value={perOrder === null ? '—' : signed(round(perOrder))}
          unit={unit(perOrder)}
          detail={
            !net && perOrder !== null && avgBasket
              ? `rentable si makroudh < ${Math.round((perOrder / avgBasket) * 100)} % du prix`
              : undefined
          }
        />
        <Kpi
          label="Pub par commande livrée"
          value={adPerOrder === null ? '—' : moneyAvgDT(adPerOrder)}
          unit={unit(adPerOrder)}
          detail={
            report.counts.returned > 0
              ? `${report.counts.returned} colis retourné${s(report.counts.returned)}`
              : undefined
          }
        />
        <Kpi
          label="Si les commandes en cours sont livrées"
          value={dt(projected)}
          unit={unit(projected)}
          detail={`${report.counts.inProgress} commande${s(report.counts.inProgress)} en cours${b.profitMillimes === null && projected !== null ? ', avant makroudh' : ''}`}
        />
      </KpiStrip>
      <p className="mt-2 px-1 text-[12px] leading-snug text-ink/45">
        Réalisé = commandes livrées seulement. La pub de toute la période est déduite, même quand une
        partie des commandes n'est pas encore livrée.
      </p>
    </div>
  )
}

/* ------------------------------ Compte de résultat ------------------------------ */

function Statement({ report }: { report: ProfitReport }) {
  const a = report.realised
  const b = report.ifAllDelivered
  const missing = Array.from(new Set([...a.missing, ...b.missing]))

  type Line = { label: string; get: (x: ProfitScenario) => number | null; minus?: boolean; strong?: boolean; note?: string }
  const lines: Line[] = [
    { label: 'Ventes (hors livraison)', get: (x) => x.revenueMillimes },
    { label: 'Livraison payée par les clients', get: (x) => x.deliveryCollectedMillimes },
    { label: 'Transporteur', get: (x) => x.carrierCostMillimes, minus: true },
    { label: 'Colis retournés', get: (x) => x.returnCostMillimes, minus: true },
    { label: 'Emballage', get: (x) => x.packagingMillimes, minus: true },
    { label: 'Publicité', get: (x) => x.adSpendMillimes, minus: true },
    { label: 'Avant coût des makroudh', get: (x) => x.beforeProductCostMillimes, strong: true },
    {
      label: 'Makroudh',
      get: (x) => x.productCostMillimes,
      minus: true,
      note: a.productCostEstimated || b.productCostEstimated ? 'en partie estimé' : undefined,
    },
    { label: 'Bénéfice net', get: (x) => x.profitMillimes, strong: true },
  ]

  const cell = (v: number | null, minus?: boolean, strong?: boolean) => {
    if (v === null) return <span className="text-ink/35">à saisir</span>
    const value = minus ? -v : v
    const color = strong ? (value < 0 ? 'text-[#b3303f]' : 'text-[#1d6b47]') : 'text-ink'
    return <span className={color}>{signed(value)}</span>
  }

  return (
    <Card
      title="Compte de résultat"
      hint={`${a.orders} livrée${s(a.orders)} · ${report.counts.inProgress} en cours · ${report.counts.returned} retournée${s(report.counts.returned)} · ${report.counts.cancelledBeforeShipping} annulée${s(report.counts.cancelledBeforeShipping)} avant envoi`}
    >
      <table className="w-full text-[13px] tabular-nums">
        <thead>
          <tr className="text-left text-[11.5px] uppercase tracking-wide text-ink/45">
            <th className="pb-2 font-medium">En DT</th>
            <th className="pb-2 text-right font-medium">Réalisé</th>
            <th className="pb-2 text-right font-medium">Si tout est livré</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.label} className={`border-t border-[#f0ece6] ${l.strong ? 'font-semibold' : ''}`}>
              <td className="py-2 pr-2 text-ink/80">
                {l.label}
                {l.note && <span className="ml-1.5 text-[11.5px] font-normal text-ink/45">({l.note})</span>}
              </td>
              <td className="py-2 text-right">{cell(l.get(a), l.minus, l.strong)}</td>
              <td className="py-2 text-right">{cell(l.get(b), l.minus, l.strong)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {missing.length > 0 && (
        <p className="mt-3 rounded-lg bg-[#fbf6ee] px-3 py-2 text-[12.5px] leading-snug text-ink/70">
          Pour compléter le calcul, il manque {missing.map((m) => MISSING_LABELS[m]).join(', ')}.
          {missing.includes('cout_produit') &&
            ' Le coût des makroudh se saisit plus bas, dans « Coût matière au kilo ».'}
        </p>
      )}
      {report.adSpend.uncoveredDays > 0 && !report.adSpend.nothingEntered && (
        <p className="mt-2 text-[12px] leading-snug text-[#9a5b12]">
          {report.adSpend.uncoveredDays} jour{s(report.adSpend.uncoveredDays)} de la période sans dépense pub
          saisie : comptés à 0.
        </p>
      )}
      {report.adSpend.prorated && (
        <p className="mt-2 text-[12px] leading-snug text-ink/50">
          Une dépense saisie dépasse la période : sa part est calculée au prorata des jours.
        </p>
      )}
    </Card>
  )
}

/* ------------------------------ Dépenses pub ------------------------------ */

function AdSpendCard({
  entries,
  report,
  busy,
  error,
  onAdd,
  onDelete,
}: {
  entries: { id: string; from: string; to: string; amountCents: number; currency: 'AED' | 'TND'; note?: string }[]
  report: ProfitReport
  busy: boolean
  error: string | null
  onAdd: (e: { from: string; to: string; amountCents: number; currency: 'AED' | 'TND'; note?: string }) => void
  onDelete: (id: string) => void
}) {
  const [from, setFrom] = useState(todayKey())
  const [to, setTo] = useState(todayKey())
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState<'AED' | 'TND'>('AED')
  const [note, setNote] = useState('')

  const parsed = Number(amount.trim().replace(',', '.'))
  const valid = amount.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 && from <= to

  const dateFr = (d: string) =>
    new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })

  return (
    <Card
      title="Dépenses pub"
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
          <span className={LABEL}>Note (facultatif)</span>
          <input className={INPUT} placeholder="Meta, TikTok…" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button
          className={BTN}
          disabled={!valid || busy}
          onClick={() => {
            onAdd({ from, to, amountCents: Math.round(parsed * 100), currency, note: note.trim() || undefined })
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
    <Card title="Hypothèses" hint="Laisser vide = inconnu (jamais compté à 0). Taper 0 si c'est gratuit.">
      <div className="grid grid-cols-2 gap-2">
        {field('rate', '1 AED vaut', '0,81', 'DT')}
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
  settings,
  saving,
  saved,
  onSave,
}: {
  catalog: CatalogItem[]
  settings: ProfitSettings
  saving: boolean
  saved: boolean
  onSave: (s: SettingsPatch) => void
}) {
  const [costs, setCosts] = useState<Record<string, string>>(() =>
    Object.fromEntries(catalog.map((p) => [String(p.id), millimesToDt(settings.productCosts[String(p.id)] ?? null)])),
  )
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set(catalog.filter((p) => p.excluded).map((p) => p.id)))
  const missing = catalog.filter((p) => !excluded.has(p.id) && (costs[String(p.id)] ?? '').trim() === '')

  return (
    <Card
      title="Coût matière au kilo"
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
