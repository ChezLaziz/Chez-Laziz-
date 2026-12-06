import { useMemo, useState } from 'react'
import { trpc } from '@/providers/trpc'
import { formatTND } from '@/lib/shop'
import { ALLOWED_WEIGHTS_KG, TUNISIA_GOVERNORATES, priceForWeight, type WeightKg } from '@contracts/shop'
import { FIXED_PACKS, type FixedPackId } from '@contracts/packs'
import { buildHistories, type HistoryOrder } from '@contracts/customerHistory'
import { tunisianLocalPhone } from '@contracts/phone'

/** Une commande prise au TÉLÉPHONE, saisie en trente secondes.
 *
 * Mêmes prix que le site (le serveur les recalcule), marquée « téléphone » :
 * elle entre dans le carnet, l'export Jetpack, le bénéfice et le passé du
 * client, sans jamais être déclarée à Meta comme une vente de publicité.
 * Le passé du client s'affiche dès que le numéro est tapé : un client qui a
 * déjà renvoyé un colis se voit AVANT d'enregistrer. */

type Line =
  | { kind: 'product'; productId: number; weightKg: WeightKg; qty: number }
  | { kind: 'pack'; packId: FixedPackId; qty: number }

const FIELD = 'w-full rounded-lg border border-sand/80 bg-white px-3 py-2 text-sm text-ink outline-none focus:border-ink/40'

export default function PhoneOrderForm({
  token,
  orders,
  returnedIds,
  onCreated,
}: {
  token: string
  orders: HistoryOrder[]
  returnedIds: number[]
  onCreated: () => void
}) {
  const catalog = trpc.products.list.useQuery()
  const create = trpc.orders.createPhone.useMutation({ onSuccess: onCreated })
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [governorate, setGovernorate] = useState<string>('')
  const [city, setCity] = useState('')
  const [address, setAddress] = useState('')
  const [note, setNote] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [pick, setPick] = useState('')
  const [weight, setWeight] = useState<WeightKg>(1)

  const products = catalog.data ?? []
  const priceOf = (l: Line) => {
    if (l.kind === 'pack') return (FIXED_PACKS.find((p) => p.id === l.packId)?.priceMillimes ?? 0) * l.qty
    const p = products.find((x) => x.id === l.productId)
    return p ? priceForWeight(p.priceMillimes, l.weightKg) * l.qty : 0
  }
  const labelOf = (l: Line) =>
    l.kind === 'pack'
      ? FIXED_PACKS.find((p) => p.id === l.packId)?.name ?? l.packId
      : `${products.find((x) => x.id === l.productId)?.name ?? '?'} · ${String(l.weightKg).replace('.', ',')} kg`
  const subtotal = lines.reduce((s, l) => s + priceOf(l), 0)

  // Le passé du numéro tapé, sur toutes les commandes déjà chargées.
  const history = useMemo(() => {
    const local = tunisianLocalPhone(phone)
    if (!local) return null
    const probe = { id: -1, phone: local, status: 'nouvelle', carrier: null, trackingNumber: null, createdAt: new Date() }
    return buildHistories([...orders, probe], returnedIds).get(-1) ?? null
  }, [phone, orders, returnedIds])

  const add = () => {
    if (!pick) return
    if (pick.startsWith('pack:')) setLines([...lines, { kind: 'pack', packId: pick.slice(5) as FixedPackId, qty: 1 }])
    else setLines([...lines, { kind: 'product', productId: Number(pick), weightKg: weight, qty: 1 }])
    setPick('')
  }

  const valid =
    name.trim().length >= 2 && tunisianLocalPhone(phone) !== null && governorate && city.trim() && address.trim().length >= 3 && lines.length > 0

  return (
    <div className="rounded-xl border border-sand/70 bg-white p-4">
      <p className="text-sm font-semibold text-ink">Commande prise au téléphone</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <input className={FIELD} placeholder="Nom du client" value={name} onChange={(e) => setName(e.target.value)} />
        <div>
          <input className={FIELD} inputMode="tel" placeholder="Téléphone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          {history && history.level === 'red' && (
            <p className="mt-1 rounded-md bg-[#fee2e2] px-2 py-1 text-[12px] font-bold text-[#b91c1c]">
              ⚠ Ce client a déjà {history.returned > 0 ? `renvoyé ${history.returned} colis` : ''}
              {history.returned > 0 && history.cancelled > 0 ? ' et ' : ''}
              {history.cancelled > 0 ? `annulé ${history.cancelled} commande${history.cancelled > 1 ? 's' : ''}` : ''}
            </p>
          )}
          {history && history.level === 'green' && (
            <p className="mt-1 text-[12px] font-bold text-[#15803d]">✓ Client fidèle : {history.delivered} livrée{history.delivered > 1 ? 's' : ''}</p>
          )}
        </div>
        <select className={FIELD} value={governorate} onChange={(e) => setGovernorate(e.target.value)}>
          <option value="">Gouvernorat</option>
          {TUNISIA_GOVERNORATES.map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
        <input className={FIELD} placeholder="Ville / délégation" value={city} onChange={(e) => setCity(e.target.value)} />
        <input className={`${FIELD} sm:col-span-2`} placeholder="Adresse" value={address} onChange={(e) => setAddress(e.target.value)} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select className={`${FIELD} sm:w-auto sm:flex-1`} value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Ajouter un makroudh ou un pack…</option>
          <optgroup label="Au poids">
            {products.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {formatTND(p.priceMillimes)} DT/kg</option>
            ))}
          </optgroup>
          <optgroup label="Packs">
            {FIXED_PACKS.map((p) => (
              <option key={p.id} value={`pack:${p.id}`}>{p.name} · {formatTND(p.priceMillimes)} DT</option>
            ))}
          </optgroup>
        </select>
        {!pick.startsWith('pack:') && (
          <select className={`${FIELD} w-auto`} value={weight} onChange={(e) => setWeight(Number(e.target.value) as WeightKg)}>
            {ALLOWED_WEIGHTS_KG.map((w) => (
              <option key={w} value={w}>{String(w).replace('.', ',')} kg</option>
            ))}
          </select>
        )}
        <button type="button" onClick={add} disabled={!pick} className="rounded-lg border border-ink/20 px-3 py-2 text-sm text-ink disabled:opacity-40">
          Ajouter
        </button>
      </div>

      {lines.length > 0 && (
        <ul className="mt-3 divide-y divide-sand/50 border-y border-sand/50 text-sm">
          {lines.map((l, i) => (
            <li key={i} className="flex items-center justify-between gap-2 py-1.5">
              <span className="min-w-0 truncate text-ink/80">{labelOf(l)}</span>
              <span className="flex shrink-0 items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={l.qty}
                  onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))}
                  className="w-14 rounded border border-sand/80 px-1 py-0.5 text-center"
                />
                <span className="w-16 text-right tabular-nums text-ink">{formatTND(priceOf(l))} DT</span>
                <button type="button" onClick={() => setLines(lines.filter((_, j) => j !== i))} className="text-ink/30 hover:text-red-600">✕</button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <input className={`${FIELD} mt-3`} placeholder="Note (facultatif)" value={note} onChange={(e) => setNote(e.target.value)} />

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-ink/70">
          Sous-total <b className="text-ink">{formatTND(subtotal)} DT</b> + livraison 8 DT
        </span>
        <button
          type="button"
          disabled={!valid || create.isPending}
          onClick={() =>
            create.mutate({
              token,
              customerName: name.trim(),
              phone: phone.trim(),
              governorate: governorate as (typeof TUNISIA_GOVERNORATES)[number],
              city: city.trim(),
              address: address.trim(),
              note: note.trim() || undefined,
              items: lines.map((l) =>
                l.kind === 'pack'
                  ? { kind: 'pack' as const, packId: l.packId, qty: l.qty }
                  : { kind: 'product' as const, productId: l.productId, weightKg: l.weightKg, qty: l.qty },
              ),
            })
          }
          className="rounded-full bg-ink px-5 py-2 text-sm font-semibold text-white disabled:opacity-40"
        >
          Enregistrer la commande
        </button>
      </div>
      {create.error && <p className="mt-2 text-[12px] text-red-600">{create.error.message}</p>}
    </div>
  )
}
