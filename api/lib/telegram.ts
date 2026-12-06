// Telegram : le canal qui sonne sur le téléphone quand une commande arrive.
//
// Pourquoi Telegram plutôt qu'un e-mail : une commande arrive à n'importe
// quelle heure et il faut rappeler le client vite. Un e-mail dort dans une
// boîte ; Telegram sonne, et laisse choisir un son propre à la conversation
// — c'est là qu'on règle le « cha-ching », pas dans ce code.
//
// Trois personnes dans le groupe, deux rôles :
//   — qui confirme  : voit le client, appelle, appuie sur ✅ ;
//   — la cuisine    : ne voit que des kilos par type (voir telegramKitchen).
//
// Contrat, identique à celui de l'e-mail (api/lib/email.ts) : activé
// seulement si les variables d'environnement sont présentes, ne lève JAMAIS,
// journalise l'échec. Une commande n'est jamais refusée parce qu'une
// notification n'est pas partie.
//
// Variables : TELEGRAM_BOT_TOKEN (donné par @BotFather),
// TELEGRAM_CHAT_ID (le groupe ; négatif, ex. -1001234567890).

import { createHash } from "node:crypto";
import type { OrderItem } from "../queries/orders";
import { formatDinars, formatWeight } from "@contracts/shop";
import { escapeTelegramHtml } from "@contracts/kitchenBoard";
import { CANCEL_REASONS, cancelReasonAr } from "@contracts/cancelReasons";
import { orderConfirmWhatsAppUrl, type ConfirmableOrder } from "@contracts/orderConfirmWhatsApp";
import { sansDemiCaracteres } from "@contracts/demiCaracteres";
import type { CustomerHistory } from "@contracts/customerHistory";

export type NotifiableOrder = {
  id: number;
  customerName: string;
  phone: string;
  governorate: string;
  city: string;
  address: string;
  postalCode: string | null;
  items: string;
  subtotalMillimes: number;
  deliveryFeeMillimes: number;
  totalMillimes: number;
  paymentStatus: string;
  note: string | null;
};

/** Un bouton fait l'une de deux choses : rappeler le serveur
 * (`callback_data`) ou ouvrir un lien (`url`). Jamais les deux — Telegram
 * refuse le clavier entier. */
export type InlineButton = { text: string; callback_data: string } | { text: string; url: string };

export type InlineKeyboard = {
  inline_keyboard: InlineButton[][];
};

/** Telegram refuse un message au-delà de 4096 caractères : une commande à
 * vingt lignes ne doit pas faire disparaître la notification entière. */
const LIMITE_TELEGRAM = 4096;

const ADMIN_URL = "https://chezlaziz.com/admin";
/** Le domaine public : Telegram doit pouvoir joindre le webhook. */
export const PUBLIC_URL = "https://chezlaziz.com";

function tnd(millimes: number): string {
  return `${formatDinars(millimes)} د.ت`;
}

const esc = escapeTelegramHtml;

function parseItems(json: string): OrderItem[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as OrderItem[]) : [];
  } catch {
    return [];
  }
}

export function isTelegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

// ---- L'identifiant du groupe, et pourquoi il ne peut pas être une constante
//
// Un groupe Telagram ORDINAIRE devient un « supergroupe » dès qu'on le rend
// public, qu'on active les sujets, ou qu'il grossit — et son identifiant
// CHANGE à ce moment-là (« -5472483644 » devient « -100... »). L'ancien
// n'existe plus : tout s'arrêterait, sans une seule erreur visible, exactement
// le genre de panne muette qui a déjà coûté une journée d'images à cette
// boutique.
//
// Telegram prévient pourtant : il renvoie `migrate_to_chat_id` avec le refus.
// On l'enregistre et on repart dessus, sans que personne n'ait à toucher une
// variable d'environnement.

let chatIdCourant: string | null = null;

export function chatId(): string {
  return chatIdCourant ?? process.env.TELEGRAM_CHAT_ID ?? "";
}

/** Chargé au démarrage : un groupe migré reste joignable après un
 * redéploiement. */
export function setChatIdOverride(id: string | null): void {
  chatIdCourant = id;
}

/** Le secret que Telegram renvoie dans l'en-tête de chaque appel au webhook.
 *
 * DÉRIVÉ du jeton du bot plutôt que demandé en plus : une variable de moins à
 * poser, et un secret qui reste aussi difficile à deviner que le jeton dont
 * il vient. Le jeton lui-même n'est jamais exposé — seul son condensé. */
export function telegramWebhookSecret(): string {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  return createHash("sha256").update(`${token}:webhook`).digest("hex").slice(0, 48);
}

/** Un appel à l'API Telegram. Ne lève jamais : retourne le `result` de
 * Telegram, ou null si quoi que ce soit a échoué (déjà journalisé). */
/** Telegram refuse une modification qui ne change rien. Ce n'est pas une
 * panne : le message affiché est déjà celui qu'on voulait. Sans cette
 * exception, on supprimerait et renverrait un tableau identique — du bruit
 * dans le groupe pour rien. */
const RIEN_A_CHANGER = "message is not modified";

/** Persiste un identifiant de groupe migré. Branché au démarrage plutôt
 * qu'importé ici : ce module ne connaît pas la base de données. */
let onMigration: ((id: string) => Promise<void>) | null = null;
export function setMigrationHandler(fn: (id: string) => Promise<void>): void {
  onMigration = fn;
}

export async function tgCall<T = unknown>(
  method: string,
  payload: Record<string, unknown>,
  deja = false,
): Promise<T | null> {
  if (!isTelegramConfigured()) return null;
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const body = (await res.json()) as {
      ok: boolean;
      result?: T;
      description?: string;
      parameters?: { migrate_to_chat_id?: number };
    };
    if (!res.ok || !body.ok) {
      if (body.description?.includes(RIEN_A_CHANGER)) return {} as T;
      // Le groupe est devenu un supergroupe : Telegram donne le nouvel
      // identifiant dans son refus. On le garde et on refait l'appel une
      // seule fois — `deja` empêche toute boucle si le second échoue aussi.
      const migre = body.parameters?.migrate_to_chat_id;
      if (typeof migre === "number" && !deja) {
        console.log(`[telegram] le groupe a migré vers ${migre} — enregistré`);
        chatIdCourant = String(migre);
        // Une écriture en base qui échoue ici ne doit pas tuer le processus
        // (une promesse rejetée sans .catch arrête Node) : une ligne de
        // journal, et l'appel continue avec le nouvel identifiant.
        Promise.resolve(onMigration?.(String(migre))).catch((err: unknown) =>
          console.error("[telegram] nouvel identifiant non enregistré :", err),
        );
        return tgCall<T>(method, { ...payload, chat_id: String(migre) }, true);
      }
      // La description porte la vraie cause (bot hors du groupe, jeton
      // révoqué, message trop vieux) ; sans elle on chercherait à l'aveugle.
      // Le jeton n'apparaît jamais dans le journal.
      console.error(`[telegram] ${method} refusé (${res.status}) : ${body.description ?? ""}`);
      return null;
    }
    return body.result ?? null;
  } catch (err) {
    console.error(`[telegram] ${method} — erreur réseau :`, err);
    return null;
  }
}

/** Telegram rejette tout message au-delà de 4096 caractères, et rejeter veut
 * dire : rien ne s'affiche. Le garde-fou est ici, au dernier moment, pour
 * qu'AUCUN appelant ne puisse l'oublier — un rappel qui grossit, une question
 * ajoutée sous une commande déjà longue.
 *
 * Couper vaut mieux que se taire : la première ligne, celle que lit l'aperçu,
 * survit toujours. */
export function couperPourTelegram(texte: string): string {
  if (texte.length <= LIMITE_TELEGRAM) return texte;
  // La coupe peut tomber au milieu d'un emoji : Telegram refuserait le
  // message entier pour une moitié de caractère. Voir demiCaracteres.ts.
  return `${sansDemiCaracteres(texte.slice(0, LIMITE_TELEGRAM - 2))}\n…`;
}

/** Le même clavier, sans ses boutons-liens — ou `null` s'il n'en portait
 * aucun (il n'y a alors rien à retirer, donc rien à retenter).
 *
 * LA COMMANDE D'ABORD, LE BOUTON ENSUITE. Un bouton-lien est le seul élément
 * d'un clavier qui dépend d'une donnée venue du client : son numéro, son
 * prénom, dans une adresse wa.me. Les boutons de décision, eux, sont des
 * constantes. Or Telegram ne refuse pas un bouton, il refuse le MESSAGE
 * ENTIER : une adresse qu'il n'aimerait pas, et la commande ne sonnerait
 * plus du tout sur le téléphone du patron — pour un bouton facultatif.
 * Aucun refus de ce genre n'a été observé ; le filet est là parce que le
 * premier coûterait une commande. */
export function sansBoutonsLiens(keyboard: InlineKeyboard): InlineKeyboard | null {
  if (!keyboard.inline_keyboard.some((rangee) => rangee.some((b) => "url" in b))) return null;
  return {
    inline_keyboard: keyboard.inline_keyboard
      .map((rangee) => rangee.filter((b) => !("url" in b)))
      .filter((rangee) => rangee.length > 0),
  };
}

export async function sendMessage(
  text: string,
  keyboard?: InlineKeyboard,
): Promise<{ message_id: number } | null> {
  const envoyer = (k?: InlineKeyboard) =>
    tgCall<{ message_id: number }>("sendMessage", {
      chat_id: chatId(),
      text: couperPourTelegram(text),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(k ? { reply_markup: k } : {}),
    });
  const res = await envoyer(keyboard);
  if (res) return res;
  // Refusé ou perdu : on retente UNE fois sans les boutons-liens — voir
  // sansBoutonsLiens. Un clavier qui n'en porte pas n'est pas retenté : le
  // même envoi échouerait de la même façon.
  const repli = keyboard ? sansBoutonsLiens(keyboard) : null;
  if (!repli) return null;
  console.error("[telegram] sendMessage — nouvel essai sans bouton-lien");
  return envoyer(repli);
}

export async function editMessage(
  messageId: number,
  text: string,
  keyboard?: InlineKeyboard,
): Promise<boolean> {
  const modifier = (k?: InlineKeyboard) =>
    tgCall("editMessageText", {
      chat_id: chatId(),
      message_id: messageId,
      text: couperPourTelegram(text),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: k ?? { inline_keyboard: [] },
    });
  if ((await modifier(keyboard)) !== null) return true;
  // Même filet que sendMessage : sans lui, un bouton-lien refusé laisserait
  // le ❌ sans effet — la question « علاش تلغات ؟ » ne s'afficherait jamais.
  const repli = keyboard ? sansBoutonsLiens(keyboard) : null;
  if (!repli) return false;
  console.error("[telegram] editMessageText — nouvel essai sans bouton-lien");
  return (await modifier(repli)) !== null;
}

/** Supprime un message du groupe. Rend FAUX quand Telegram refuse — et il
 * refuse dès qu'un message a plus de quarante-huit heures : l'appelant doit
 * alors s'en occuper autrement, sinon le vieux message reste là, intact. */
export async function deleteMessage(messageId: number): Promise<boolean> {
  const res = await tgCall("deleteMessage", {
    chat_id: chatId(),
    message_id: messageId,
  });
  return res !== null;
}

/** Épingle le tableau du matbakh : il reste accessible en haut de la
 * conversation, sans remonter des heures de messages pour le retrouver.
 * Silencieux — le message qui vient d'arriver a déjà sonné. */
export async function pinMessage(messageId: number): Promise<void> {
  await tgCall("pinChatMessage", {
    chat_id: chatId(),
    message_id: messageId,
    disable_notification: true,
  });
}

/** Désépingle UN message — celui qu'on n'a pas pu supprimer et qui ne doit
 * plus trôner en haut du groupe. */
export async function unpinMessage(messageId: number): Promise<void> {
  await tgCall("unpinChatMessage", {
    chat_id: chatId(),
    message_id: messageId,
  });
}

/** Sans cet appel, le bouton tourne en rond sur le téléphone de celui qui a
 * appuyé, même quand tout s'est bien passé. */
export async function answerCallback(id: string, text?: string): Promise<void> {
  await tgCall("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) });
}

/** Déclare le webhook auprès de Telegram. Idempotent : appelé à chaque
 * démarrage du serveur, pour qu'il n'y ait RIEN à faire à la main après avoir
 * posé les deux variables. */
export async function registerTelegramWebhook(): Promise<void> {
  if (!isTelegramConfigured()) {
    console.log("[telegram] non configuré — webhook non déclaré");
    return;
  }
  const ok = await tgCall("setWebhook", {
    url: `${PUBLIC_URL}/api/telegram/webhook`,
    secret_token: telegramWebhookSecret(),
    // Seuls les appuis sur les boutons nous intéressent : ni les messages du
    // groupe, ni les ajouts de membres.
    allowed_updates: ["callback_query"],
  });
  if (ok !== null) console.log("[telegram] webhook déclaré");
}

/** Le message que lit la personne qui confirme.
 *
 * La PREMIÈRE ligne est ce que l'aperçu affiche sur un écran verrouillé :
 * numéro de commande et montant, rien d'autre.
 *
 * Le numéro de téléphone reste en texte brut : Telegram le détecte et le rend
 * cliquable tout seul, alors qu'un lien `tel:` serait rejeté. */
/** Une ligne sur le passé du client, pour la personne qui confirme : un
 * client qui a déjà renvoyé un colis se rappelle AVANT de préparer. */
export function historyLine(h: CustomerHistory | null | undefined): string | null {
  if (!h) return null;
  if (h.level === "red") {
    const parts = [
      h.returned > 0 ? `رجّع ${h.returned} طرد` : null,
      h.cancelled > 0 ? `ألغى ${h.cancelled} طلبية` : null,
    ].filter(Boolean);
    return `⚠️ <b>انتبه : الحريف ${parts.join(" و")} قبل</b>`;
  }
  if (h.level === "green") return `✅ حريف قديم : ${h.delivered} طلبية توصلت قبل`;
  return `🆕 حريف جديد`;
}

export function buildNewOrderTelegramMessage(order: NotifiableOrder, history?: CustomerHistory | null): string {
  const items = parseItems(order.items);
  const adresse = `${order.address}, ${order.city}${order.postalCode ? ` ${order.postalCode}` : ""}, ${order.governorate}`;

  const lignes: string[] = [];
  for (const it of items) {
    lignes.push(
      `${it.qty} × ${esc(it.name)} (${formatWeight(it.weightKg, "ar")}) — ${tnd(it.qty * it.unitPriceMillimes)}`,
    );
    // Le contenu d'un pack : sans lui, « Custom Pack 2 kg » ne dit pas quoi
    // préparer.
    for (const c of it.contents ?? []) {
      lignes.push(`    • ${esc(c.name)} — ${formatWeight(c.weightKg, "ar")}`);
    }
  }

  const corps = [
    `💰 <b>طلبية جديدة #${order.id} — ${tnd(order.totalMillimes)}</b>`,
    ``,
    `👤 ${esc(order.customerName)}`,
    `📞 ${esc(order.phone)}`,
    ...(historyLine(history) ? [historyLine(history) as string] : []),
    `📍 ${esc(adresse)}`,
    ``,
    ...lignes,
    ``,
    `المجموع الفرعي : ${tnd(order.subtotalMillimes)}`,
    `التوصيل : ${tnd(order.deliveryFeeMillimes)}`,
    `<b>المجموع : ${tnd(order.totalMillimes)}</b>`,
    `الدفع : نقداً عند التوصيل`,
    ...(order.note ? [`📝 « ${esc(order.note)} »`] : []),
    ``,
    ADMIN_URL,
  ].join("\n");

  if (corps.length <= LIMITE_TELEGRAM) return corps;
  // On coupe dans la liste des articles, jamais dans l'en-tête : mieux vaut
  // une commande tronquée qui sonne qu'un message perdu.
  const fin = `\n…\n\n${ADMIN_URL}`;
  return sansDemiCaracteres(corps.slice(0, LIMITE_TELEGRAM - fin.length)) + fin;
}

/** Le bouton qui ouvre WhatsApp sur le client, message de confirmation déjà
 * écrit — ou rien, si la commande n'est pas fournie ou si son numéro n'est
 * pas exploitable. Voir contracts/orderConfirmWhatsApp.ts : presque une
 * annulation sur deux est un client qui n'a pas décroché. */
function boutonWhatsApp(order: ConfirmableOrder | undefined, text: string): InlineButton[][] {
  // CE BOUTON EST UN PLUS, JAMAIS UNE CONDITION. Il se fabrique avec le nom
  // tapé par la cliente, et un nom qui faisait lever le lien emportait le
  // clavier, donc la notification, donc le serveur (une promesse rejetée
  // que personne n'attendait). La cause est corrigée dans
  // contracts/prenom.ts ; ici on s'assure que la prochaine, quelle qu'elle
  // soit, ne coûtera que le bouton : la commande sonne quand même.
  let url: string | null = null;
  try {
    url = order ? orderConfirmWhatsAppUrl(order) : null;
  } catch (err) {
    console.error(`[telegram] bouton WhatsApp impossible pour la commande #${order?.id} :`, err);
  }
  return url ? [[{ text, url }]] : [];
}

/** Les deux seules décisions possibles sur une commande qui vient d'arriver,
 * et entre les deux le moyen de joindre le client autrement qu'en appelant.
 * `callback_data` reste sous les 64 octets imposés par Telegram.
 *
 * `order` est facultatif : sans lui, le clavier d'origine à deux boutons. */
export function newOrderKeyboard(orderId: number, order?: ConfirmableOrder): InlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: "✅ تأكيد الطلبية", callback_data: `o:ok:${orderId}` }],
      ...boutonWhatsApp(order, "💬 واتساب للحريف"),
      [{ text: "❌ إلغاء", callback_data: `o:no:${orderId}` }],
    ],
  };
}

/** Après ❌ : POURQUOI. La commande n'est pas encore annulée à ce stade — elle
 * l'est au moment où une raison est choisie, dans le même geste. Annuler puis
 * demander la raison laisserait des annulations sans raison dès la première
 * fois que quelqu'un range son téléphone.
 *
 * « رجوع » parce qu'un ❌ touché par erreur doit se rattraper sans avoir rien
 * changé. */
export function cancelReasonKeyboard(orderId: number, order?: ConfirmableOrder): InlineKeyboard {
  return {
    inline_keyboard: [
      // LE DERNIER MOMENT UTILE. Celle qui s'apprête à toucher « ما جابش
      // تليفون » a le client injoignable sous les yeux : c'est exactement
      // là qu'un message WhatsApp peut encore sauver la commande. Le bouton
      // ouvre un lien et ne change rien à la commande — elle reste
      // « nouvelle » tant qu'aucune raison n'est choisie.
      ...boutonWhatsApp(order, "💬 جرّب واتساب قبل ما تلغي"),
      ...CANCEL_REASONS.map((r) => [
        { text: r.ar, callback_data: `o:r:${r.code}:${orderId}` },
      ]),
      [{ text: "↩️ رجوع", callback_data: `o:back:${orderId}` }],
    ],
  };
}

/** La question posée au-dessus des raisons. */
export function cancelReasonPrompt(base: string): string {
  return `${base}\n\n❓ <b>علاش تلغات ؟</b>`;
}

/** Ce que devient le message une fois la décision prise : les boutons
 * disparaissent, la décision reste écrite, avec qui l'a prise. */
export function decidedOrderMessage(
  base: string,
  decision: "confirmee" | "annulee",
  par?: string,
  raison?: string | null,
): string {
  const etat = decision === "confirmee" ? "✅ <b>مؤكّدة</b>" : "❌ <b>ملغاة</b>";
  // Sans nom quand la décision ne vient pas d'un bouton : elle a été prise
  // dans le tableau de bord, et attribuer ce geste à celui qui vient
  // d'appuyer serait un mensonge écrit dans le groupe.
  const ligne = par ? `${etat} — ${esc(par)}` : etat;
  // Une raison inconnue ne s'écrit pas « autre » : elle ne s'écrit pas.
  const libelle = cancelReasonAr(raison);
  return `${base}\n\n${ligne}${libelle ? ` · ${libelle}` : ""}`;
}

/** Message écrit depuis le site (commande spéciale, mariage, Aïd, grande
 * quantité…).
 *
 * Il ne sonnait NULLE PART : `contact.send` écrivait la ligne en base et
 * s'arrêtait là, pendant que `orders.create` faisait sonner Telegram et
 * partir un e-mail. Une demande de douze kilos pour un mariage attendait
 * donc que quelqu'un pense à ouvrir l'onglet Messages. C'est le chemin le
 * plus court de la page vers une vente perdue. */
export function buildNewMessageTelegramMessage(m: {
  name: string;
  phone?: string | null;
  message: string;
}): string {
  const lignes = [
    "✉️ <b>Nouveau message du site</b>",
    `👤 ${couperPourTelegram(m.name)}`,
    ...(m.phone ? [`📞 ${couperPourTelegram(m.phone)}`] : []),
    "",
    couperPourTelegram(m.message),
  ];
  return lignes.join("\n");
}

/** Envoie la notification de nouveau message ; ne lève jamais. */
export async function notifyAdminNewMessageTelegram(m: {
  name: string;
  phone?: string | null;
  message: string;
}): Promise<void> {
  if (!isTelegramConfigured()) {
    console.log("[telegram] non configuré — message du site non notifié");
    return;
  }
  // Pas de clavier : un message ne se valide pas, il se lit et se rappelle.
  const envoye = await sendMessage(buildNewMessageTelegramMessage(m));
  if (envoye) console.log("[telegram] message du site notifié");
}

/** Envoie la notification de nouvelle commande ; ne lève jamais.
 *
 * « Jamais » était faux : le texte et le clavier se construisent AVANT
 * l'envoi, hors de la garde de sendMessage, avec ce que la cliente a tapé.
 * Appelée sans être attendue (`void`, voir orders.create), la moindre
 * exception devenait une promesse rejetée sans gardien — et Node arrête le
 * processus sur celles-là. Une commande pouvait donc éteindre le site. */
export async function notifyAdminNewOrderTelegram(order: NotifiableOrder): Promise<void> {
  if (!isTelegramConfigured()) {
    console.log(`[telegram] non configuré — commande #${order.id} non notifiée`);
    return;
  }
  try {
    // Le passé du client est un plus : s'il ne se lit pas, la commande sonne
    // quand même, sans la ligne.
    let history: CustomerHistory | null = null;
    try {
      const { historyForOrder } = await import("../queries/customerHistory");
      history = await historyForOrder(order.id);
    } catch (err) {
      console.error(`[telegram] passé du client illisible pour #${order.id} :`, err);
    }
    const envoye = await sendMessage(
      buildNewOrderTelegramMessage(order, history),
      newOrderKeyboard(order.id, order),
    );
    if (envoye) console.log(`[telegram] commande #${order.id} notifiée`);
  } catch (err) {
    console.error(`[telegram] commande #${order.id} NON notifiée :`, err);
  }
}
