import { formatMoney, type Language } from "./i18n.js";

export interface FulfillmentLine {
  productId: string; productName: string; quantity: number; unitPriceMillimes: number;
  discountMillimes: number; netMillimes: number; sourceState: string; securedQuantity: number;
  cancelledQuantity: number; remainingQuantity: number; cancelledNetMillimes: number;
}
export interface FulfillmentView {
  orderVersion: number; acceptedAt: string; sourceDeadline: string; isSourceOverdue: boolean;
  awaitingCustomerDecision: boolean; decisionState: string; lines: FulfillmentLine[];
  cancelledNetMillimes: number; currentTotalMillimes: number; amountToCollectMillimes: number;
  refundPendingMillimes: number; refundCompletedMillimes: number;
  refunds: { id: string; state: string; totalMillimes: number; createdAt: string; confirmedAt?: string | null;
    items: { productId: string; quantity: number }[] }[];
}
const fr = {
  scope: "Type de commande", guestOrders: "Commande sans compte", accountOrders: "Commande avec compte",
  title: "Suivre ma commande", reference: "Référence de commande", find: "Afficher la commande", refresh: "Actualiser",
  hint: "Commandes sans compte : utilisez le navigateur avec lequel vous avez commandé. Commandes avec compte : connectez-vous au même compte. La référence seule ne donne aucun accès.",
  original: "Commande acceptée à l’origine", current: "Montant actuel de la commande", collect: "À payer à la livraison",
  cancelled: "Produits annulés après réduction", pendingRefund: "Remboursement en attente", completedRefund: "Remboursement externe enregistré",
  tracking: "Approvisionnement et suivi", pending: "Certains articles ont été annulés. Choisissez d’accepter les articles restants ou d’annuler le reste avant l’expédition.",
  policy: "Les frais de livraison acceptés restent les mêmes. La commande restante peut être inférieure à 10 TND. Aucun nouveau frais n’est ajouté.",
  accept: "Accepter les articles restants", decline: "Annuler le reste de la commande", accepted: "Vous avez accepté les articles restants.", declined: "Le reste de la commande a été annulé.",
  ordered: "Commandée", remaining: "À livrer", removed: "Annulée", secured: "Disponible", searching: "En cours de recherche", unavailable: "Introuvable",
  deadline: "Limite de recherche", overdue: "La recherche a dépassé 48 heures. Le service client doit vérifier la disponibilité ; aucune annulation automatique n’est effectuée.",
  loading: "Chargement…", error: "Impossible de confirmer cette action. Réessayez la vérification du résultat.", missing: "Cette commande n’est pas accessible avec votre session. Utilisez le navigateur d’origine ou reconnectez-vous au compte de la commande.",
  invalid: "Saisissez une référence de commande valide.", uncertain: "Le résultat de votre choix doit être vérifié avant tout autre changement.", resolve: "Vérifier le résultat du choix", resolved: "Résultat vérifié. Consultez la commande actualisée.",
  conflict: "La commande a changé. Consultez les informations actualisées avant de choisir à nouveau.", storage: "Autorisez le stockage de session pour protéger votre choix contre les doublons. Seule sa référence est conservée.",
  back: "Retour à la boutique", status: "État de la commande", payment: "Paiement", confirmed: "Confirmée", sourcing: "Approvisionnement", packed: "Préparée", shipped: "Expédiée", out_for_delivery: "En cours de livraison", delivered: "Livrée", cancelledStatus: "Annulée", paid: "Payée", partially_refunded: "Partiellement remboursée", refunded: "Remboursée", paymentPending: "En attente", refundAdjustment: "Points retirés après remboursement",
  debt: "Des points ont été retirés après remboursement. Les prochains points gagnés réduiront ce solde négatif. Aucun montant ne vous est facturé."
};
type Key = keyof typeof fr;
const en: Record<Key, string> = {
  scope: "Order type", guestOrders: "Guest order", accountOrders: "Account order",
  title: "Track my order", reference: "Order reference", find: "Show order", refresh: "Refresh",
  hint: "Guest orders: use the browser where you ordered. Account orders: sign in to the same account. A reference alone does not grant access.",
  original: "Originally accepted order", current: "Current order amount", collect: "Cash to pay on delivery", cancelled: "Cancelled merchandise after discount", pendingRefund: "Reimbursement pending", completedRefund: "External reimbursement recorded",
  tracking: "Sourcing and tracking", pending: "Some items were cancelled. Accept the remaining items or cancel the remaining order before shipment.", policy: "The accepted delivery fee is kept. The remaining order may be below 10 TND. No new fee is added.",
  accept: "Accept remaining items", decline: "Cancel remaining order", accepted: "You accepted the remaining items.", declined: "The remaining order was cancelled.", ordered: "Ordered", remaining: "To deliver", removed: "Cancelled", secured: "Secured", searching: "Searching", unavailable: "Unavailable",
  deadline: "Sourcing deadline", overdue: "Sourcing has exceeded 48 hours. Customer service must check availability; no automatic cancellation runs.",
  loading: "Loading…", error: "This action could not be confirmed. Check the result again.", missing: "This order is not accessible with your session. Use the original browser or sign in to the order’s account.", invalid: "Enter a valid order reference.", uncertain: "Your choice must be checked before any further change.", resolve: "Check choice result", resolved: "Result checked. Review the updated order.", conflict: "The order changed. Review the updated information before choosing again.", storage: "Enable session storage to protect your choice from duplicates. Only its reference is retained.",
  back: "Return to shop", status: "Order status", payment: "Payment", confirmed: "Confirmed", sourcing: "Sourcing", packed: "Packed", shipped: "Shipped", out_for_delivery: "Out for delivery", delivered: "Delivered", cancelledStatus: "Cancelled", paid: "Paid", partially_refunded: "Partially reimbursed", refunded: "Reimbursed", paymentPending: "Pending", refundAdjustment: "Points removed after reimbursement",
  debt: "Points were removed after a reimbursement. Future earned points reduce this negative balance. No money is charged."
};
const ar: Record<Key, string> = {
  scope: "نوع الطلب", guestOrders: "طلب دون حساب", accountOrders: "طلب باستخدام حساب",
  title: "متابعة طلبي", reference: "مرجع الطلب", find: "عرض الطلب", refresh: "تحديث",
  hint: "لطلبات الضيوف، استخدم المتصفح الذي طلبت منه. لطلبات الحساب، سجّل الدخول إلى الحساب نفسه. مرجع الطلب وحده لا يمنح الوصول.",
  original: "الطلب المقبول أصلاً", current: "مبلغ الطلب الحالي", collect: "المبلغ النقدي عند التوصيل", cancelled: "المنتجات الملغاة بعد الخصم", pendingRefund: "استرداد قيد الانتظار", completedRefund: "تم تسجيل الاسترداد الخارجي",
  tracking: "التوفير والمتابعة", pending: "تم إلغاء بعض المنتجات. وافق على المنتجات المتبقية أو ألغِ بقية الطلب قبل الشحن.", policy: "تبقى رسوم التوصيل المعتمدة كما هي. يمكن أن يقل الطلب المتبقي عن 10 دنانير. لا تضاف رسوم جديدة.",
  accept: "الموافقة على المنتجات المتبقية", decline: "إلغاء بقية الطلب", accepted: "وافقت على المنتجات المتبقية.", declined: "تم إلغاء بقية الطلب.", ordered: "المطلوبة", remaining: "للتوصيل", removed: "الملغاة", secured: "متوفر", searching: "جارٍ البحث", unavailable: "غير متوفر",
  deadline: "آخر موعد للبحث", overdue: "تجاوز البحث 48 ساعة. يجب على خدمة العملاء التحقق من التوفر؛ لا يتم الإلغاء تلقائياً.",
  loading: "جارٍ التحميل…", error: "تعذر تأكيد هذا الإجراء. تحقق من النتيجة مجدداً.", missing: "هذا الطلب غير متاح في جلستك. استخدم المتصفح الأصلي أو سجّل الدخول إلى حساب الطلب.", invalid: "أدخل مرجع طلب صالحاً.", uncertain: "يجب التحقق من نتيجة اختيارك قبل أي تغيير آخر.", resolve: "التحقق من نتيجة الاختيار", resolved: "تم التحقق من النتيجة. راجع الطلب المحدّث.", conflict: "تغير الطلب. راجع المعلومات المحدّثة قبل الاختيار مجدداً.", storage: "فعّل تخزين الجلسة لحماية اختيارك من التكرار. يُحفظ المرجع فقط.",
  back: "العودة إلى المتجر", status: "حالة الطلب", payment: "الدفع", confirmed: "مؤكد", sourcing: "جارٍ التوفير", packed: "مجهز", shipped: "تم الشحن", out_for_delivery: "قيد التوصيل", delivered: "تم التوصيل", cancelledStatus: "ملغى", paid: "مدفوع", partially_refunded: "مسترد جزئياً", refunded: "مسترد", paymentPending: "قيد الانتظار", refundAdjustment: "نقاط مسحوبة بعد الاسترداد",
  debt: "سُحبت نقاط بعد الاسترداد. ستقلل النقاط المكتسبة مستقبلاً هذا الرصيد السالب. لن تُفرض عليك أي مبالغ."
};
export function fulfillmentText(language: Language, key: Key): string { return ({ fr, en, ar })[language][key]; }
export function orderStatusText(language: Language, status: string, payment = false): string {
  const key = status === "cancelled" ? "cancelledStatus" : payment && status === "pending" ? "paymentPending" : status;
  return key in fr ? fulfillmentText(language, key as Key) : fulfillmentText(language, "confirmed");
}
export function trackingUrl(id: string, scope: "account" | "guest"): string { return `/order-tracking.html#order=${encodeURIComponent(id)}&scope=${scope}`; }
export function renderFulfillment(target: HTMLElement, data: FulfillmentView, language: Language): void {
  const t = (key: Key): string => fulfillmentText(language, key);
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className = ""): HTMLElementTagNameMap[K] => {
    const element = document.createElement(tag); element.textContent = text; element.className = className; return element;
  };
  target.replaceChildren(); target.className = "customer-fulfillment";
  target.append(node("h3", t("tracking")));
  const date = new Date(data.sourceDeadline);
  if (!Number.isNaN(date.getTime())) target.append(node("p", `${t("deadline")} : ${new Intl.DateTimeFormat(language === "en" ? "en-GB" : `${language}-TN`, { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tunis", hourCycle: "h23" }).format(date)}`, "hint"));
  if (data.isSourceOverdue) target.append(node("p", t("overdue"), "notice-strip"));
  if (data.awaitingCustomerDecision) target.append(node("p", t("pending"), "notice-strip"), node("p", t("policy"), "hint"));
  else if (data.decisionState === "accepted" || data.decisionState === "cancelled") target.append(node("p", t(data.decisionState === "accepted" ? "accepted" : "declined"), "hint"));
  for (const line of data.lines) {
    const row = node("div", "", "tracking-line");
    row.append(node("strong", line.productName), node("p", `${t("ordered")} : ${line.quantity} · ${t("remaining")} : ${line.remainingQuantity} · ${t("removed")} : ${line.cancelledQuantity}`), node("p", t(line.sourceState === "secured" ? "secured" : line.sourceState === "unavailable" ? "unavailable" : "searching"), "hint")); target.append(row);
  }
  const summary = node("dl", "", "tracking-totals");
  for (const [key, amount] of [["current", data.currentTotalMillimes], ["collect", data.amountToCollectMillimes], ["cancelled", data.cancelledNetMillimes], ["pendingRefund", data.refundPendingMillimes], ["completedRefund", data.refundCompletedMillimes]] as const) {
    const row = node("div", ""); const value = node("dd", ""); const money = node("bdi", formatMoney(amount, language)); money.dir = "ltr"; value.append(money); row.append(node("dt", t(key)), value); summary.append(row);
  }
  target.append(summary);
}
