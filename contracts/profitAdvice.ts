/** « Ce qu'il faut améliorer » : des constats tirés du calcul du bénéfice.
 *
 * Chaque conseil part d'un chiffre de la période et en dit le coût en
 * dinars. Aucun ne s'affiche sur une base trop maigre (moins de 10
 * commandes livrées) : un taux sur trois colis ne décrit rien.
 *
 * Les seuils (10 % de retours, 30 % du panier en pub…) sont des repères,
 * pas des vérités : ils servent à pointer ce qui pèse le plus, et le texte
 * donne toujours le chiffre réel pour qu'on juge soi-même. */

import type { ProfitReport, ProfitSettings } from "./profit";

export type Advice = {
  level: "urgent" | "attention" | "info";
  title: string;
  detail: string;
};

const MIN_ORDERS = 10;
const dt = (m: number) => (Math.round(m / 100) / 10).toLocaleString("fr-FR", { maximumFractionDigits: 1 });
const pct = (r: number) => `${Math.round(r * 100)} %`;

export function buildAdvice(report: ProfitReport, settings: ProfitSettings): Advice[] {
  const out: Advice[] = [];
  const r = report.realised;
  const c = report.counts;
  const delivered = c.delivered;

  if (delivered < MIN_ORDERS) {
    out.push({
      level: "info",
      title: "Pas encore assez de commandes livrées",
      detail: `${delivered} livrée${delivered > 1 ? "s" : ""} sur la période : les conseils apparaissent à partir de ${MIN_ORDERS}. Élargissez la période en haut à droite.`,
    });
    return out;
  }

  const basket = r.revenueMillimes / delivered;
  const adPer = r.adSpendMillimes === null ? null : r.adSpendMillimes / delivered;

  // 1. La commande moyenne perd de l'argent.
  if (r.profitMillimes !== null && r.profitMillimes < 0) {
    const perOrder = r.profitMillimes / delivered;
    out.push({
      level: "urgent",
      title: `Chaque commande livrée coûte ${dt(-perOrder)} DT`,
      detail:
        adPer === null
          ? "Le bénéfice net est négatif sur la période."
          : `La pub pèse ${dt(adPer)} DT par commande. Pour revenir à l'équilibre, elle doit descendre sous ${dt(Math.max(adPer + perOrder, 0))} DT par commande livrée, ou le panier moyen doit monter.`,
    });
  }

  // 2. La livraison facturée ne couvre pas le transporteur.
  const fees = [
    ["Team Parcel", settings.carrierFeeMillimes.tpe],
    ["Jetpack", settings.carrierFeeMillimes.jetpack],
  ] as const;
  const charged = r.deliveryCollectedMillimes / delivered;
  for (const [name, fee] of fees) {
    if (fee !== null && fee > charged) {
      out.push({
        level: "attention",
        title: `Perte sur la livraison avec ${name}`,
        detail: `Le client paie ${dt(charged)} DT, ${name} garde ${dt(fee)} DT : ${dt(fee - charged)} DT perdus sur chaque colis.`,
      });
    }
  }

  // 3. Retours : le colis voyage deux fois et le makroudh est perdu.
  const shipped = delivered + c.returned;
  const returnRate = shipped === 0 ? 0 : c.returned / shipped;
  if (c.returned >= 3 && returnRate >= 0.1) {
    const cost = r.returnCostMillimes ?? null;
    out.push({
      level: returnRate >= 0.2 ? "urgent" : "attention",
      title: `${pct(returnRate)} des colis reviennent`,
      detail: `${c.returned} retour${c.returned > 1 ? "s" : ""}${cost !== null ? `, ${dt(cost)} DT de frais sans compter le makroudh perdu` : ""}. Un message WhatsApp la veille de la livraison, avec le montant exact à préparer, réduit les refus à la porte.`,
    });
  }

  // 4. Annulations avant envoi : de la pub payée pour rien.
  const placed = delivered + c.inProgress + c.returned + c.cancelledBeforeShipping;
  const cancelRate = placed === 0 ? 0 : c.cancelledBeforeShipping / placed;
  if (c.cancelledBeforeShipping >= 3 && cancelRate >= 0.15) {
    out.push({
      level: "attention",
      title: `${pct(cancelRate)} des commandes annulées avant l'envoi`,
      detail:
        r.adSpendMillimes === null
          ? "Regardez les raisons d'annulation sur le tableau de bord."
          : `Sans elles, la pub par commande livrée serait plus basse. Les raisons d'annulation du tableau de bord disent si ce sont des faux numéros (ciblage) ou des clients qui changent d'avis (prix, délai).`,
    });
  }

  // 5. La pub mange une trop grosse part du panier.
  if (adPer !== null && basket > 0 && adPer / basket >= 0.3) {
    out.push({
      level: adPer / basket >= 0.45 ? "urgent" : "attention",
      title: `La pub prend ${pct(adPer / basket)} du panier`,
      detail: `${dt(adPer)} DT de pub pour un panier moyen de ${dt(basket)} DT. Deux leviers : couper les pubs dont le coût par commande est le plus haut, ou pousser un pack plus grand pour que la même pub rapporte plus.`,
    });
  }

  // 6. Beaucoup de commandes pas encore livrées.
  const pendingShare = c.inProgress / (delivered + c.inProgress);
  if (pendingShare >= 0.4 && c.inProgress >= 5) {
    out.push({
      level: "info",
      title: `${c.inProgress} commandes pas encore livrées`,
      detail: `${pct(pendingShare)} des commandes sont encore en cours : le bénéfice réalisé est sous-estimé. Regardez la colonne « Si tout est livré » pour le plafond.`,
    });
  }

  // 7. Ce qui empêche le calcul complet.
  if (r.profitMillimes === null && r.beforeProductCostMillimes !== null) {
    out.push({
      level: "info",
      title: "Le bénéfice net attend le coût des makroudh",
      detail: `Il reste ${dt(r.beforeProductCostMillimes / delivered)} DT par commande pour payer les makroudh. Saisissez le coût au kilo dans « Coût matière au kilo », en bas de la page.`,
    });
  }

  if (report.adSpend.uncoveredDays > 0 && !report.adSpend.nothingEntered) {
    out.push({
      level: "info",
      title: `${report.adSpend.uncoveredDays} jour${report.adSpend.uncoveredDays > 1 ? "s" : ""} sans dépense pub saisie`,
      detail: "Ils sont comptés à 0. Si une pub tournait ces jours-là, le bénéfice affiché est trop haut.",
    });
  }

  if (out.length === 0) {
    out.push({
      level: "info",
      title: "Rien d'anormal sur la période",
      detail: "Pas de perte par commande, peu de retours, pub sous 30 % du panier.",
    });
  }

  const order = { urgent: 0, attention: 1, info: 2 } as const;
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
