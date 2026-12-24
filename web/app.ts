import { direction, formatMoney, isLanguage, translate, type Language, type TranslationKey } from "./i18n.js";
import { fulfillmentText, orderStatusText, renderFulfillment, trackingUrl, type FulfillmentView } from "./fulfillment-view.js";
import { insertAt, isSortMode, moveTo, sortProducts, syncOrder, type SortMode } from "./list-order.js";
import { animateDetails, countTo, createIndicator, createSlider, enableKeyboardPress, flip, magnetic, releasePress, sortable, spotlight } from "./motion.js";

interface Product {
  id: string; name: string; brand: string; area: string; type: string; areaLabel: string; typeLabel: string;
  priceMillimes: number; availability: string; leadTimeMinDays: number; leadTimeMaxDays: number; imagePath: string;
}
interface QuoteResponse {
  quote: { subtotalMillimes: number; discountMillimes: number; shippingMillimes: number; totalMillimes: number };
  items: { productId: string; quantity: number; unitPriceMillimes: number }[];
  shippingConfigured: boolean; deliveryIncluded: boolean;
}
interface CheckoutReceipt {
  fulfillment?: FulfillmentView;
  orderId: string; status: string; paymentMethod: string; paymentStatus: string; currency: string;
  quote: QuoteResponse["quote"];
  items: { productId: string; quantity: number; productName: string; unitPriceMillimes: number }[];
}
interface CheckoutPayload {
  firstName: string; lastName: string; email: string; phone: string; address: string; city: string; language: Language;
  items: { productId: string; quantity: number }[];
  expectedQuote: QuoteResponse["quote"] & { items: QuoteResponse["items"] };
  activateReward: boolean; expectedCustomerId: string | null;
}
interface CustomerSession {
  authenticated: boolean; csrfToken: string;
  user: { id: string; firstName: string; lastName: string; email: string; emailVerified: boolean } | null;
  wallet: { balancePoints: number } | null;
}
interface WalletEntry { id: string; orderId: string; kind: string; points: number; createdAt: string }
function savedLanguage(): Language {
  try { const saved = localStorage.getItem("skinshop.language"); return isLanguage(saved) ? saved : "fr"; }
  catch { return "fr"; }
}
let language = savedLanguage();
const t = (key: TranslationKey, params: Record<string, string | number> = {}): string => translate(language, key, params);
const money = (value: number): string => formatMoney(value, language);
const inlineMoney = (value: number): string => `\u2066${money(value)}\u2069`;
const form = document.querySelector<HTMLFormElement>("#filters")!;
const catalog = document.querySelector<HTMLDivElement>("#catalog")!;
const cartView = document.querySelector<HTMLDivElement>("#cart")!;
const message = document.querySelector<HTMLParagraphElement>("#message")!;
const quoteButton = document.querySelector<HTMLButtonElement>("#quote")!;
const searchInput = document.querySelector<HTMLInputElement>("#product-search")!;
const areaFilter = document.querySelector<HTMLSelectElement>("#area-filter")!;
const resultCount = document.querySelector<HTMLSpanElement>("#result-count")!;
const bagDialog = document.querySelector<HTMLDialogElement>("#bag-dialog")!;
const rewardsDialog = document.querySelector<HTMLDialogElement>("#rewards-dialog")!;
const bagButton = document.querySelector<HTMLButtonElement>("#open-bag")!;
const languageSelect = document.querySelector<HTMLSelectElement>("#language")!;
const checkoutDialog = document.querySelector<HTMLDialogElement>("#checkout-dialog")!;
const checkoutForm = document.querySelector<HTMLFormElement>("#checkout-form")!;
const continueButton = document.querySelector<HTMLButtonElement>("#continue-checkout")!;
const confirmButton = document.querySelector<HTMLButtonElement>("#confirm-order")!;
const checkoutMessage = document.querySelector<HTMLParagraphElement>("#checkout-message")!;
const checkoutLanguage = document.querySelector<HTMLSelectElement>("#checkout-language")!;
const accountDialog = document.querySelector<HTMLDialogElement>("#account-dialog")!;
const accountForm = document.querySelector<HTMLFormElement>("#account-form")!;
const accountButton = document.querySelector<HTMLButtonElement>("#open-account")!;
const rewardCheckbox = document.querySelector<HTMLInputElement>("#activate-reward")!;
const productImages: Record<string, string> = {
  "demo-cleanser": "/assets/cleanser.png", "demo-shampoo": "/assets/shampoo.png", "demo-lotion": "/assets/lotion.png"
};
const cart = new Map<string, { product: Product; quantity: number }>();
const localizedProducts = new Map<Language, Map<string, Product>>();
// Display order of the bag. Quotes and orders keep reading `cart`, so rearranging lines never changes a request.
let cartOrder: string[] = [];
type BagUndo = { kind: "removed"; id: string; line: { product: Product; quantity: number }; cartIndex: number; index: number } | { kind: "moved"; id: string; index: number };
let bagUndo: BagUndo | null = null;
let sortMode: SortMode = "catalog";
let shownProducts: Product[] = [];
let shownLocale: Language | null = null;
const moveNav = createIndicator(document.querySelector<HTMLElement>(".category-nav")!, "[aria-pressed=true]");
const moveAccountTab = createIndicator(document.querySelector<HTMLElement>(".account-access-tabs")!, "[aria-pressed=true]");
const slideCheckout = createSlider();
const slideAccount = createSlider();
const selectedQuantities = new Map<string, number>();
let customerSession: CustomerSession | null = null;
let accountMode: "login" | "register" | "forgot" = "login";
let accountPending = false;
let accountMessageKey: TranslationKey | null = null;
let accountOrders: CheckoutReceipt[] = [];
let walletEntries: WalletEntry[] = [];
let accountDataPending = false;
let accountDataError = false;
let accountDataRequest = 0;
let activateReward = false;
let accountRecoveryLogin = false;
let catalogRequest = 0;
let filtersRequest = 0;
let cartRevision = 0;
let quoteRequest = 0;
let quotePending = false;
let quotedTotals: QuoteResponse["quote"] | null = null;
let quotedItems: QuoteResponse["items"] | null = null;
let messageState: { key: TranslationKey; amount?: number } | null = null;
let checkoutStep: "details" | "review" | "confirmed" = "details";
let shownCheckoutStep: string = checkoutStep;
let shownAccountMode: string = accountMode;
let checkoutPending = false;
let checkoutBlocked = false;
let checkoutAttempt: { key: string; payload: CheckoutPayload; ambiguous: boolean } | null = null;
let checkoutContact: Omit<CheckoutPayload, "items" | "expectedQuote" | "activateReward" | "expectedCustomerId"> | null = null;
let checkoutReceipt: CheckoutReceipt | null = null;
let checkoutMessageKey: TranslationKey | null = null;
let checkoutCsrf = "";
let checkoutNeedsSignIn = false;
const pendingCheckoutStorageKey = "skinshop.pending-checkout";
const validAttemptKey = (value: string): boolean => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
function savedPendingCheckout(): string | null {
  try { const key = sessionStorage.getItem(pendingCheckoutStorageKey); return key && validAttemptKey(key) ? key : null; }
  catch { return null; }
}
let pendingCheckoutKey = savedPendingCheckout();
let checkoutRecoveryClosed = false;
const checkoutLocked = (): boolean => checkoutPending || checkoutAttempt !== null || pendingCheckoutKey !== null;
function clearCheckoutAttempt(): void {
  checkoutAttempt = null; pendingCheckoutKey = null;
  try { sessionStorage.removeItem(pendingCheckoutStorageKey); } catch { /* A stale UUID can safely resolve again on reload. */ }
}

function renderMessage(): void {
  message.textContent = messageState ? t(messageState.key, { amount: inlineMoney(messageState.amount ?? 10_000) }) : "";
}
function renderRewardSelection(): void {
  const balance = customerSession?.wallet?.balancePoints ?? 0;
  const canUse = verifiedMember() && balance >= 100;
  document.querySelector("#bag-wallet-summary")!.textContent = signedIn() && !verifiedMember() ? t("verificationRequired") : verifiedMember() ? t(balance < 0 ? "pointsBalanceSigned" : "pointsBalance", { count: balance }) : t("signInRewards");
  rewardCheckbox.checked = activateReward; rewardCheckbox.disabled = !canUse || quantityLocked();
  document.querySelector("#bag-reward-hint")!.textContent = signedIn() && !verifiedMember() ? t("verificationGuestHint") : !signedIn() ? t("rewardsOptional") : t(activateReward ? "rewardSelected" : canUse ? "rewardAvailable" : "rewardNotEnough");
  const signIn = document.querySelector<HTMLButtonElement>("#bag-open-account")!; signIn.hidden = verifiedMember(); signIn.disabled = checkoutPending || accountPending;
  signIn.textContent = t(signedIn() ? "myAccount" : "signInRewards");
}
function accountStatus(key: TranslationKey | null, focus = false): void {
  accountMessageKey = key; const element = document.querySelector<HTMLElement>("#account-message")!;
  element.textContent = key ? t(key) : ""; element.hidden = !key;
  if (focus && accountDialog.open) element.focus();
}
function setCustomerSession(session: CustomerSession): void {
  const previousId = customerSession?.user?.id ?? null;
  const previousBalance = customerSession?.wallet?.balancePoints ?? 0;
  const previouslyVerified = customerSession?.user?.emailVerified === true;
  customerSession = session;
  if (!verifiedMember() || (session.wallet?.balancePoints ?? 0) < 100) activateReward = false;
  if (previousId !== (session.user?.id ?? null) || !verifiedMember()) { accountOrders = []; walletEntries = []; accountDataRequest++; accountDataPending = false; accountDataError = false; }
  if (!checkoutLocked() && (previousId !== (session.user?.id ?? null) || previousBalance !== (session.wallet?.balancePoints ?? 0) || previouslyVerified !== verifiedMember())) showCart();
  else showCart(false);
  renderAccount(); renderCheckout();
}
async function fetchCustomerSession(): Promise<CustomerSession> {
  const response = await fetch("/api/account/session", { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error("account_session_error");
  const session = await response.json() as CustomerSession;
  if (typeof session.authenticated !== "boolean" || typeof session.csrfToken !== "string" || !session.csrfToken ||
    (session.authenticated && (!session.user || typeof session.user.id !== "string" || typeof session.user.emailVerified !== "boolean" ||
      (session.user.emailVerified ? !session.wallet || !Number.isSafeInteger(session.wallet.balancePoints) : session.wallet !== null)))) throw new Error("invalid_account_session");
  return session;
}
function renderAccount(): void {
  document.querySelector<HTMLSelectElement>("#account-language")!.value = language;
  document.querySelector("#account-trigger-label")!.textContent = t("myAccount");
  const profile = signedIn() && !accountRecoveryLogin;
  document.querySelector<HTMLElement>("#account-access")!.hidden = profile;
  document.querySelector<HTMLElement>("#account-profile")!.hidden = !profile;
  const register = accountMode === "register" && !accountRecoveryLogin;
  const forgot = accountMode === "forgot" && !accountRecoveryLogin;
  for (const id of ["account-first-name-label", "account-last-name-label"]) document.querySelector<HTMLElement>(`#${id}`)!.hidden = !register;
  for (const id of ["account-first-name", "account-last-name"]) document.querySelector<HTMLInputElement>(`#${id}`)!.required = register;
  const password = document.querySelector<HTMLInputElement>("#account-password")!;
  document.querySelector<HTMLElement>("#account-password-label")!.hidden = forgot; password.required = !forgot;
  document.querySelector<HTMLElement>("#account-forgot-hint")!.hidden = !forgot;
  document.querySelector<HTMLButtonElement>("#account-forgot")!.hidden = register || forgot || accountRecoveryLogin;
  document.querySelector<HTMLButtonElement>("#account-back-login")!.hidden = !forgot;
  password.autocomplete = register ? "new-password" : "current-password"; password.minLength = register ? 14 : 1;
  document.querySelector<HTMLButtonElement>("#account-register-tab")!.hidden = accountRecoveryLogin;
  for (const mode of ["login", "register"]) document.querySelector(`#account-${mode}-tab`)!.setAttribute("aria-pressed", String(accountMode === mode));
  moveAccountTab();
  if (shownAccountMode !== accountMode) {
    const modes = ["login", "register", "forgot"], forward = modes.indexOf(accountMode) > modes.indexOf(shownAccountMode);
    shownAccountMode = accountMode; slideAccount(accountForm.querySelector<HTMLElement>(".checkout-fields")!, forward);
  }
  for (const control of accountForm.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input,button")) control.disabled = accountPending || checkoutPending;
  for (const id of ["account-login-tab", "account-register-tab", "close-account", "account-refresh", "account-refresh-verification", "account-forgot", "account-back-login", "account-resend-verification"]) document.querySelector<HTMLButtonElement>(`#${id}`)!.disabled = accountPending || (checkoutLocked() && (id === "account-register-tab" || id === "account-forgot"));
  const logout = document.querySelector<HTMLButtonElement>("#account-logout")!; logout.disabled = accountPending || checkoutLocked();
  document.querySelector("#account-submit")!.textContent = t(accountPending ? forgot ? "sendingAccountLink" : register ? "accountCreating" : "accountSaving" : forgot ? "sendResetLink" : register ? "createAccount" : "signIn");
  accountDialog.setAttribute("aria-busy", String(accountPending || accountDataPending)); accountStatus(accountMessageKey);
  if (!profile || !customerSession?.user) return;
  const user = customerSession.user, balance = customerSession.wallet?.balancePoints ?? 0;
  document.querySelector("#account-welcome")!.textContent = t("accountWelcome", { name: user.firstName });
  document.querySelector("#account-profile-email")!.textContent = user.email;
  document.querySelector<HTMLElement>("#account-verification")!.hidden = verifiedMember();
  document.querySelector<HTMLElement>("#account-member-content")!.hidden = !verifiedMember();
  if (!verifiedMember()) return;
  const walletBalance = document.querySelector<HTMLElement>("#wallet-balance")!, points = (count: number): string => t(count < 0 ? "pointsBalanceSigned" : "pointsBalance", { count });
  // Count only while the customer can see it, starting from the balance they saw last.
  if (accountDialog.open) countTo("wallet", walletBalance, balance, points); else walletBalance.textContent = points(balance);
  document.querySelector<HTMLElement>("#wallet-debt-note")!.hidden = balance >= 0;
  document.querySelector("#account-data-status")!.textContent = accountDataPending ? t("accountLoading") : accountDataError ? t("accountDataError") : "";
  const orders = document.querySelector<HTMLElement>("#account-orders")!; orders.replaceChildren();
  const statuses: Record<string, TranslationKey> = { confirmed: "orderStatusConfirmed", sourcing: "orderStatusSourcing", packed: "orderStatusPacked", shipped: "orderStatusShipped", out_for_delivery: "orderStatusOutForDelivery", delivered: "orderStatusDelivered", cancelled: "orderStatusCancelled" };
  if (!accountOrders.length && !accountDataPending && !accountDataError) orders.textContent = t("noAccountOrders");
  for (const order of accountOrders) {
    const card = document.createElement("details"); card.className = "account-order"; card.dataset.orderId = order.orderId;
    const heading = document.createElement("summary"); const reference = document.createElement("bdi"); reference.dir = "ltr"; reference.textContent = order.orderId;
    const status = document.createElement("span"); status.className = "account-order-status"; status.textContent = statuses[order.status] ? t(statuses[order.status]!) : t("awaitingSourcing");
    const amount = document.createElement("bdi"); amount.dir = "ltr"; amount.textContent = money(order.quote.totalMillimes);
    heading.append(reference, status, amount); card.append(heading);
    const payment = document.createElement("p"); payment.className = "hint"; payment.textContent = t("orderPaymentStatus", { status: orderStatusText(language, order.paymentStatus, true) });
    const items = document.createElement("div"); items.className = "checkout-items"; renderCheckoutItems(items, order.items, new Map(order.items.map(item => [item.productId, item.productName])));
    const totals = document.createElement("div"); totals.className = "checkout-totals"; renderTotals(totals, order.quote);
    card.append(payment, items, totals);
    if (order.fulfillment) {
      const tracking = document.createElement("section"); renderFulfillment(tracking, order.fulfillment, language); card.append(tracking);
      if (order.fulfillment.awaitingCustomerDecision) card.open = true;
    }
    const follow = document.createElement("a"); follow.href = trackingUrl(order.orderId, "account"); follow.className = "text-button"; follow.textContent = fulfillmentText(language, "title"); card.append(follow);
    orders.append(card);
  }
  const entries = document.querySelector<HTMLElement>("#wallet-entries")!; entries.replaceChildren();
  if (!walletEntries.length && !accountDataPending && !accountDataError) entries.textContent = t("noWalletEntries");
  const kinds: Record<string, TranslationKey> = { earned: "rewardEarned", redeemed: "rewardRedeemed", redemption_restored: "rewardRestored" };
  for (const entry of walletEntries) {
    const row = document.createElement("div"); row.className = "wallet-entry";
    const detail = document.createElement("div"); const label = document.createElement("strong"); label.textContent = entry.kind === "refund_adjustment" ? fulfillmentText(language, "refundAdjustment") : kinds[entry.kind] ? t(kinds[entry.kind]!) : t("pointsHistory");
    const reference = document.createElement("bdi"); reference.dir = "ltr"; reference.textContent = entry.orderId;
    const date = document.createElement("small"); const timestamp = new Date(entry.createdAt);
    date.textContent = Number.isNaN(timestamp.getTime()) ? "" : new Intl.DateTimeFormat({ fr: "fr-TN", ar: "ar-TN", en: "en-GB" }[language], { dateStyle: "medium", timeStyle: "short" }).format(timestamp);
    detail.append(label, reference, date); const points = document.createElement("bdi"); points.dir = "ltr"; points.textContent = `${entry.points > 0 ? "+" : ""}${entry.points}`;
    row.append(detail, points); entries.append(row);
  }
}
async function refreshAccountData(): Promise<void> {
  if (!verifiedMember()) return;
  const request = ++accountDataRequest, userId = customerSession!.user!.id;
  accountDataPending = true; accountDataError = false; renderAccount();
  try {
    const results = await Promise.all([fetch("/api/account/wallet", { credentials: "same-origin", cache: "no-store" }), fetch("/api/account/orders", { credentials: "same-origin", cache: "no-store" })]);
    if (request !== accountDataRequest || userId !== customerSession?.user?.id) return;
    if (results.some(response => response.status === 401)) { setCustomerSession(await fetchCustomerSession()); accountStatus("accountExpired"); return; }
    if (results.some(response => response.status === 403)) { setCustomerSession(await fetchCustomerSession()); accountStatus("verificationRequired"); return; }
    if (results.some(response => !response.ok)) throw new Error("account_data_error");
    const [wallet, orders] = await Promise.all([results[0]!.json() as Promise<{ balancePoints: number; entries: WalletEntry[] }>, results[1]!.json() as Promise<CheckoutReceipt[]>]);
    if (request !== accountDataRequest || userId !== customerSession?.user?.id) return;
    if (!Number.isSafeInteger(wallet.balancePoints) || !Array.isArray(wallet.entries) || !Array.isArray(orders) || !orders.every(validReceiptStructure)) throw new Error("invalid_account_data");
    accountOrders = orders; walletEntries = wallet.entries;
    setCustomerSession({ ...customerSession!, wallet: { balancePoints: wallet.balancePoints } });
  } catch { if (request === accountDataRequest) accountDataError = true; }
  finally { if (request === accountDataRequest) { accountDataPending = false; renderAccount(); } }
}
async function openAccount(recovery = false): Promise<void> {
  if (accountPending || checkoutPending) return;
  accountRecoveryLogin = recovery || checkoutLocked();
  if (accountRecoveryLogin) { accountMode = "login"; accountStatus("pendingAccountLogin"); }
  else accountStatus(null);
  renderAccount(); if (!accountDialog.open) accountDialog.showModal();
  document.querySelector<HTMLElement>("#account-title")!.focus();
  accountPending = true; renderAccount(); showCart(false);
  try { setCustomerSession(await fetchCustomerSession()); if (signedIn() && !accountRecoveryLogin) await refreshAccountData(); }
  catch { accountStatus("accountError"); }
  finally { accountPending = false; renderAccount(); showCart(false); }
}
accountButton.addEventListener("click", () => { void openAccount(); });
document.querySelector<HTMLButtonElement>("#bag-open-account")!.addEventListener("click", () => { void openAccount(); });
document.querySelector<HTMLButtonElement>("#checkout-sign-in")!.addEventListener("click", () => { void openAccount(true); });
document.querySelector<HTMLButtonElement>("#close-account")!.addEventListener("click", () => { if (!accountPending) { accountDialog.close(); accountForm.reset(); } });
accountDialog.addEventListener("cancel", event => { if (accountPending) event.preventDefault(); else accountForm.reset(); });
document.querySelector<HTMLSelectElement>("#account-language")!.addEventListener("change", event => { changeLanguage((event.target as HTMLSelectElement).value); });
for (const mode of ["login", "register"] as const) document.querySelector<HTMLButtonElement>(`#account-${mode}-tab`)!.addEventListener("click", () => {
  if (accountPending || (accountRecoveryLogin && mode === "register")) return;
  accountMode = mode; document.querySelector<HTMLInputElement>("#account-password")!.value = ""; accountStatus(null); renderAccount();
});
document.querySelector<HTMLButtonElement>("#account-refresh")!.addEventListener("click", () => { void refreshCustomerProfile(); });
document.querySelector<HTMLButtonElement>("#account-refresh-verification")!.addEventListener("click", () => { void refreshCustomerProfile(); });
async function refreshCustomerProfile(): Promise<void> {
  if (accountPending) return;
  accountPending = true; renderAccount();
  try {
    setCustomerSession(await fetchCustomerSession());
    if (!signedIn()) { accountMode = "login"; accountStatus("accountExpired", true); return; }
    await refreshAccountData();
    if (!signedIn()) { accountMode = "login"; accountStatus("accountExpired", true); return; }
    accountStatus(verifiedMember() ? "emailVerifiedSuccess" : "verificationRequired");
  }
  catch { accountStatus("accountError", true); }
  finally { accountPending = false; renderAccount(); showCart(false); }
}
document.querySelector<HTMLButtonElement>("#account-forgot")!.addEventListener("click", () => {
  if (accountPending || checkoutLocked()) return;
  accountMode = "forgot"; document.querySelector<HTMLInputElement>("#account-password")!.value = ""; accountStatus(null); renderAccount();
  document.querySelector<HTMLInputElement>("#account-email")!.focus();
});
document.querySelector<HTMLButtonElement>("#account-back-login")!.addEventListener("click", () => {
  if (accountPending) return;
  accountMode = "login"; accountStatus(null); renderAccount(); document.querySelector<HTMLInputElement>("#account-email")!.focus();
});
document.querySelector<HTMLButtonElement>("#account-resend-verification")!.addEventListener("click", async () => {
  if (accountPending || !signedIn() || verifiedMember()) return;
  accountPending = true; accountStatus("sendingAccountLink"); renderAccount(); showCart(false);
  try {
    setCustomerSession(await fetchCustomerSession());
    if (!signedIn()) { accountMode = "login"; accountStatus("accountExpired", true); return; }
    const response = await fetch("/api/account/request-verification", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": customerSession!.csrfToken }, body: JSON.stringify({ language }) });
    if (response.ok) { accountStatus("verificationLinkRequested", true); return; }
    const body = await response.json().catch(() => ({})) as { code?: string };
    accountStatus(response.status === 429 ? "checkoutRateLimit" : accountErrors[body.code ?? ""] ?? "accountError", true);
  } catch { accountStatus("accountError", true); }
  finally { accountPending = false; renderAccount(); showCart(false); }
});
rewardCheckbox.addEventListener("change", () => { if (quantityLocked() || !verifiedMember() || (customerSession?.wallet?.balancePoints ?? 0) < 100) { renderRewardSelection(); return; } activateReward = rewardCheckbox.checked; showCart(); });
const accountErrors: Record<string, TranslationKey> = { invalid_credentials: "invalidCredentials", invalid_account_field: "invalidAccount", invalid_email: "invalidEmail", password_length: "passwordLength", duplicate_record: "duplicateAccount", invalid_csrf: "checkoutSecurityError", rate_limit: "checkoutRateLimit", email_verification_required: "verificationRequired", account_identity_mismatch: "accountIdentityMismatch" };
accountForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (accountPending || checkoutPending || (checkoutLocked() && (!accountRecoveryLogin || accountMode !== "login"))) return;
  const data = new FormData(accountForm), email = String(data.get("email") ?? "").trim(), password = String(data.get("password") ?? "");
  const firstName = String(data.get("firstName") ?? "").trim(), lastName = String(data.get("lastName") ?? "").trim();
  if (!email || document.querySelector<HTMLInputElement>("#account-email")!.validity.typeMismatch) { accountStatus("invalidEmail", true); return; }
  if (accountMode !== "forgot" && (!password || password.length > 128 || (accountMode === "register" && password.length < 14))) { accountStatus("passwordLength", true); return; }
  if (accountMode === "register" && (!firstName || !lastName || /[\u0000-\u001f\u007f]/.test(firstName + lastName))) { accountStatus("invalidAccount", true); return; }
  accountPending = true; accountStatus(accountMode === "forgot" ? "sendingAccountLink" : accountMode === "register" ? "accountCreating" : "accountSaving"); renderAccount(); showCart(false);
  try {
    setCustomerSession(await fetchCustomerSession());
    const response = await fetch(`/api/account/${accountMode === "forgot" ? "forgot-password" : accountMode === "register" ? "register" : "login"}`, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": customerSession!.csrfToken }, body: JSON.stringify(accountMode === "forgot" ? { email, language } : accountMode === "register" ? { firstName, lastName, email, password, language } : { email, password }) });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { code?: string };
      if (body.code === "invalid_csrf") setCustomerSession(await fetchCustomerSession());
      accountStatus(response.status === 429 ? "checkoutRateLimit" : accountErrors[body.code ?? ""] ?? "accountError", true); return;
    }
    if (accountMode === "forgot") { accountStatus("resetLinkRequested", true); accountForm.reset(); return; }
    setCustomerSession(await fetchCustomerSession()); checkoutCsrf = ""; accountForm.reset();
    if (accountRecoveryLogin) {
      const expected = checkoutAttempt?.payload.expectedCustomerId;
      if (expected && expected !== customerSession?.user?.id) { accountStatus("checkoutIdentityChanged", true); return; }
      if (signedIn() && !verifiedMember()) { accountRecoveryLogin = false; accountStatus("verificationRequired", true); return; }
      accountDialog.close(); accountRecoveryLogin = false; checkoutBlocked = false; checkoutNeedsSignIn = false;
      if (!checkoutDialog.open) checkoutDialog.showModal();
      if (checkoutAttempt) { checkoutCsrf = (await getCheckoutSession()).csrfToken; setCheckoutMessage("refreshedSessionRetry", true); }
      else if (pendingCheckoutKey) { accountPending = false; await resolvePendingCheckout(); }
    } else {
      activateReward = false; showCart(); accountStatus(verifiedMember() ? "accountSignedIn" : accountMode === "register" ? "verificationLinkRequested" : "verificationRequired"); await refreshAccountData();
    }
  } catch { accountStatus("accountError", true); }
  finally { document.querySelector<HTMLInputElement>("#account-password")!.value = ""; accountPending = false; renderAccount(); showCart(false); renderCheckout(); }
});
document.querySelector<HTMLButtonElement>("#account-logout")!.addEventListener("click", async () => {
  if (accountPending || checkoutLocked() || !signedIn()) return;
  accountPending = true; renderAccount(); showCart(false);
  try {
    const response = await fetch("/api/account/logout", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": customerSession!.csrfToken }, body: "{}" });
    if (!response.ok) { setCustomerSession(await fetchCustomerSession()); accountStatus("accountError", true); return; }
    setCustomerSession(await fetchCustomerSession()); activateReward = false; checkoutCsrf = ""; checkoutContact = null; checkoutForm.reset(); accountStatus("accountSignedOut"); showCart();
  } catch { accountStatus("accountError", true); }
  finally { accountPending = false; renderAccount(); showCart(false); }
});
function setMessage(key: TranslationKey, amount?: number): void { messageState = { key, amount }; renderMessage(); }
function applyLanguage(): void {
  document.documentElement.lang = language;
  document.documentElement.dir = direction(language);
  languageSelect.value = language;
  checkoutLanguage.value = language;
  const bindings = [["data-i18n", null], ["data-i18n-aria", "aria-label"], ["data-i18n-placeholder", "placeholder"], ["data-i18n-content", "content"]] as const;
  for (const [binding, attribute] of bindings) {
    for (const element of document.querySelectorAll<HTMLElement>(`[${binding}]`)) {
      const value = t(element.getAttribute(binding) as TranslationKey, { amount: inlineMoney(10_000) });
      if (attribute) element.setAttribute(attribute, value); else element.textContent = value;
    }
  }
  for (const element of document.querySelectorAll<HTMLElement>("[data-track-link]")) element.textContent = fulfillmentText(language, "title");
  const debt = document.querySelector<HTMLElement>('[data-i18n="pointsDebt"]'); if (debt) debt.textContent = fulfillmentText(language, "debt");
  showCart(false);
  renderCheckout();
  renderAccount();
}
const signedIn = (): boolean => customerSession?.authenticated === true && !!customerSession.user;
const verifiedMember = (): boolean => signedIn() && customerSession?.user?.emailVerified === true;
const quantityLocked = (): boolean => checkoutLocked() || quotePending || accountPending;
function quantityControl(id: string, name: string, value: number, context: "product" | "cart", onChange: (value: number) => void): HTMLElement {
  const wrapper = document.createElement("div"); wrapper.className = "quantity-control";
  wrapper.dataset.quantityContext = context; wrapper.dataset.productId = id;
  const label = document.createElement("label"); label.className = "sr-only";
  const input = document.createElement("input"); input.type = "number"; input.min = "1"; input.max = "100"; input.step = "1"; input.inputMode = "numeric";
  input.id = `${context}-quantity-${id}`; input.value = String(value); input.dataset.quantityInput = context; input.dataset.productId = id;
  input.disabled = quantityLocked(); input.setAttribute("aria-label", t("quantityForProduct", { name }));
  label.htmlFor = input.id; label.textContent = t("quantityForProduct", { name });
  const button = (action: "decrease" | "increase", delta: number): HTMLButtonElement => {
    const control = document.createElement("button"); control.type = "button"; control.textContent = delta < 0 ? "−" : "+";
    control.dataset.quantityAction = action; control.dataset.productId = id;
    control.disabled = quantityLocked() || (delta < 0 ? value <= 1 : value >= 100);
    control.setAttribute("aria-label", t(delta < 0 ? "decreaseProduct" : "increaseProduct", { name }));
    control.addEventListener("click", () => {
      if (quantityLocked()) return;
      const current = Number(input.value); const next = current + delta;
      if (!Number.isInteger(next) || next < 1 || next > 100) return;
      onChange(next);
      if (context === "cart") {
        const replacement = cartView.querySelector<HTMLButtonElement>(`[data-product-id="${CSS.escape(id)}"] [data-quantity-action="${action}"]`);
        if (replacement && !replacement.disabled) { replacement.focus(); releasePress(replacement); }
        else cartView.querySelector<HTMLInputElement>(`#cart-quantity-${CSS.escape(id)}`)?.focus();
      }
    }); return control;
  };
  const decrease = button("decrease", -1), increase = button("increase", 1);
  const commitQuantity = (): void => {
    const next = Number(input.value);
    if (quantityLocked() || !Number.isInteger(next) || next < 1 || next > 100) { input.value = String(context === "product" ? selectedQuantities.get(id) ?? 1 : cart.get(id)?.quantity ?? value); if (!quantityLocked()) setMessage("invalidLine"); return; }
    if (next === (context === "product" ? selectedQuantities.get(id) ?? 1 : cart.get(id)?.quantity ?? value)) return;
    onChange(next);
    if (context === "cart") cartView.querySelector<HTMLInputElement>(`#cart-quantity-${CSS.escape(id)}`)?.focus();
  };
  input.addEventListener("change", commitQuantity);
  input.addEventListener("blur", commitQuantity);
  wrapper.append(label, decrease, input, increase); return wrapper;
}
function syncProductControls(): void {
  for (const card of catalog.querySelectorAll<HTMLElement>(".product")) {
    const id = card.dataset.productId ?? ""; const quantity = selectedQuantities.get(id) ?? 1;
    const input = card.querySelector<HTMLInputElement>("[data-quantity-input]");
    if (input) { input.value = String(quantity); input.disabled = quantityLocked(); }
    const decrease = card.querySelector<HTMLButtonElement>('[data-quantity-action="decrease"]');
    const increase = card.querySelector<HTMLButtonElement>('[data-quantity-action="increase"]');
    if (decrease) decrease.disabled = quantityLocked() || quantity <= 1;
    if (increase) increase.disabled = quantityLocked() || quantity >= 100;
    const add = card.querySelector<HTMLButtonElement>("[data-add-product]");
    if (add) add.disabled = quantityLocked() || (cart.get(id)?.quantity ?? 0) + quantity > 100;
  }
}
function cacheProducts(products: Product[], locale: Language): void {
  const cache = localizedProducts.get(locale) ?? new Map<string, Product>();
  for (const product of products) cache.set(product.id, product);
  localizedProducts.set(locale, cache);
  if (locale === language && checkoutDialog.open) renderCheckout();
}
function showCart(changed = true): void {
  if (changed) { cartRevision++; messageState = null; quotePending = false; quotedTotals = null; quotedItems = null; }
  cartView.replaceChildren(); renderMessage();
  const itemCount = [...cart.values()].reduce((total, line) => total + line.quantity, 0);
  const subtotal = [...cart.values()].reduce((total, line) => total + line.product.priceMillimes * line.quantity, 0);
  countTo("bag-count", document.querySelector<HTMLElement>("#bag-count")!, itemCount, String, true);
  document.querySelector("#bag-title-count")!.textContent = `(${itemCount})`;
  const estimateDiscount = activateReward && verifiedMember() ? Math.round(subtotal / 10) : 0;
  const estimateNet = subtotal - estimateDiscount;
  const totals = quotedTotals ?? { subtotalMillimes: subtotal, discountMillimes: estimateDiscount,
    shippingMillimes: cart.size ? (estimateNet >= 100_000 ? 0 : 8_000) : 0,
    totalMillimes: estimateNet + (cart.size && estimateNet < 100_000 ? 8_000 : 0) };
  countTo("bag-subtotal", document.querySelector<HTMLElement>("#bag-subtotal")!, totals.subtotalMillimes, money);
  document.querySelector<HTMLElement>("#bag-discount-row")!.hidden = totals.discountMillimes === 0;
  document.querySelector("#bag-discount")!.textContent = `− ${money(totals.discountMillimes)}`;
  document.querySelector("#bag-delivery")!.textContent = !cart.size ? "—" : totals.shippingMillimes === 0 ? t("freeDelivery") : money(totals.shippingMillimes);
  countTo("bag-total", document.querySelector<HTMLElement>("#bag-total")!, totals.totalMillimes, money);
  document.querySelector("#bag-summary-status")!.textContent = cart.size ? t(quotedTotals ? "confirmedQuote" : "estimatedQuote") : "";
  document.querySelector("#cart-status")!.textContent = t(itemCount === 1 ? "cartStatusOne" : "cartStatusOther", { count: itemCount });
  bagButton.setAttribute("aria-label", t(itemCount === 1 ? "openBagOne" : "openBagOther", { count: itemCount }));
  quoteButton.disabled = !cart.size || quotePending || checkoutLocked() || accountPending;
  continueButton.hidden = !cart.size || !quotedTotals || !quotedItems;
  continueButton.disabled = quotePending || checkoutLocked() || accountPending || (signedIn() && !verifiedMember());
  continueButton.textContent = t(signedIn() ? "continueMember" : "continueGuest");
  accountButton.disabled = accountPending || checkoutPending;
  renderRewardSelection(); syncProductControls();
  cartOrder = syncOrder(cartOrder, cart.keys()); renderBagUndo();
  if (!cart.size) { cartView.textContent = t("emptyBag"); return; }
  for (const id of cartOrder) {
    const line = cart.get(id)!;
    const productName = localizedProducts.get(language)?.get(id)?.name ?? line.product.name;
    const row = document.createElement("div"); row.className = "cart-line"; row.dataset.productId = id;
    const picture = document.createElement("img"); picture.className = "cart-image";
    picture.src = line.product.imagePath || productImages[id] || "/assets/placeholder.svg"; picture.alt = "";
    const detail = document.createElement("div"); detail.className = "cart-detail";
    const label = document.createElement("strong"); label.textContent = productName;
    const summary = document.createElement("p"); summary.textContent = t("quantity", { count: line.quantity, price: inlineMoney(line.product.priceMillimes * line.quantity) });
    const remove = document.createElement("button"); remove.type = "button";
    remove.disabled = quantityLocked(); remove.dataset.removeProduct = id;
    remove.textContent = t("remove"); remove.className = "text-button";
    remove.setAttribute("aria-label", t("removeProduct", { name: productName }));
    remove.addEventListener("click", () => { if (!quantityLocked()) removeFromBag(id); });
    const controls = quantityControl(id, productName, line.quantity, "cart", quantity => { line.quantity = quantity; showCart(); });
    detail.append(label, summary, controls, remove); row.append(picture, detail);
    if (cart.size > 1) {
      const handle = document.createElement("button"); handle.type = "button"; handle.className = "drag-handle"; handle.dataset.moveProduct = id;
      handle.disabled = quantityLocked(); handle.setAttribute("aria-label", t("moveProduct", { name: productName }));
      const grip = document.createElement("span"); grip.className = "grip"; grip.setAttribute("aria-hidden", "true"); handle.append(grip); row.append(handle);
    }
    cartView.append(row);
  }
}
/** Bag lines and everything under them glide together, so a removed or restored line never makes the summary jump. */
function glideBag(mutate: () => void): void {
  const after = [...bagDialog.children].slice([...bagDialog.children].indexOf(cartView) + 1) as HTMLElement[];
  flip(() => [...cartView.querySelectorAll<HTMLElement>(".cart-line"), ...after.filter(element => element.id !== "bag-undo")],
    element => element.dataset.productId ?? String(after.indexOf(element)), mutate, document.documentElement.dir === "rtl" ? 32 : -32);
}
function removeFromBag(id: string): void {
  const line = cart.get(id); if (!line) return;
  bagUndo = { kind: "removed", id, line, cartIndex: [...cart.keys()].indexOf(id), index: cartOrder.indexOf(id) };
  glideBag(() => { cart.delete(id); showCart(); });
  document.querySelector<HTMLButtonElement>("#undo-bag")!.focus({ preventScroll: true });
}
function moveInBag(id: string, index: number): void {
  const from = cartOrder.indexOf(id); if (quantityLocked() || from < 0 || index < 0 || index >= cartOrder.length || index === from) return;
  bagUndo = { kind: "moved", id, index: from }; cartOrder = moveTo(cartOrder, id, index); showCart(false);
}
function undoBag(): void {
  if (!bagUndo || quantityLocked()) return;
  const undo = bagUndo; bagUndo = null;
  glideBag(() => {
    if (undo.kind === "moved") { cartOrder = moveTo(cartOrder, undo.id, undo.index); showCart(false); return; }
    const entries = insertAt([...cart], [undo.id, undo.line] as const, undo.cartIndex); cart.clear(); for (const [id, line] of entries) cart.set(id, line);
    cartOrder = insertAt(cartOrder, undo.id, undo.index); showCart();
  });
  cartView.querySelector<HTMLElement>(`[data-product-id="${CSS.escape(undo.id)}"] ${undo.kind === "moved" ? ".drag-handle" : "[data-remove-product]"}`)?.focus();
}
function renderBagUndo(): void {
  // A product that was added again, or an accepted order, makes the earlier step meaningless.
  if (bagUndo && (bagUndo.kind === "removed" ? cart.has(bagUndo.id) || checkoutStep === "confirmed" : !cart.has(bagUndo.id))) bagUndo = null;
  const button = document.querySelector<HTMLButtonElement>("#undo-bag")!, text = document.querySelector<HTMLElement>("#bag-undo-text")!;
  let status = "";
  if (bagUndo) {
    const name = localizedProducts.get(language)?.get(bagUndo.id)?.name ?? (bagUndo.kind === "removed" ? bagUndo.line : cart.get(bagUndo.id)!).product.name;
    status = bagUndo.kind === "removed" ? t("removedFromBag", { name }) : t("movedInBag", { name, position: cartOrder.indexOf(bagUndo.id) + 1, count: cartOrder.length });
  }
  if (text.textContent !== status) text.textContent = status;
  document.querySelector("#bag-undo")!.classList.toggle("open", !!bagUndo); button.hidden = !bagUndo; button.disabled = quantityLocked();
}
document.querySelector<HTMLButtonElement>("#undo-bag")!.addEventListener("click", undoBag);
sortable(cartView, { row: ".cart-line", handle: ".drag-handle", settle: glideBag, move: (from, to) => { moveInBag(cartOrder[from]!, to); } });
cartView.addEventListener("keydown", event => {
  const handle = event.target instanceof Element ? event.target.closest<HTMLElement>(".drag-handle") : null, id = handle?.dataset.moveProduct;
  if (!id || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
  event.preventDefault(); glideBag(() => { moveInBag(id, cartOrder.indexOf(id) + (event.key === "ArrowUp" ? -1 : 1)); });
  cartView.querySelector<HTMLElement>(`.drag-handle[data-move-product="${CSS.escape(id)}"]`)?.focus();
});
async function refreshCartNames(): Promise<void> {
  if (!cart.size) return;
  const locale = language;
  try {
    const response = await fetch(`/api/catalog?lang=${locale}`);
    if (!response.ok) return;
    cacheProducts(await response.json() as Product[], locale);
    if (locale === language) showCart(false);
  } catch { /* Keep the previous product names if the network is unavailable. */ }
}
async function refreshFilters(): Promise<void> {
  const requestId = ++filtersRequest;
  const locale = language;
  try {
    const response = await fetch(`/api/catalog?lang=${locale}`);
    if (!response.ok) return;
    const products = await response.json() as Product[];
    if (requestId !== filtersRequest || locale !== language) return;
    cacheProducts(products, locale);
    const populate = (select: HTMLSelectElement, key: TranslationKey, entries: Map<string, string>): void => {
      const selected = select.value;
      const previousLabel = select.selectedOptions[0]?.textContent ?? selected;
      if (selected && !entries.has(selected)) entries.set(selected, previousLabel);
      const all = document.createElement("option"); all.value = ""; all.textContent = t(key); all.dataset.i18n = key;
      select.replaceChildren(all);
      for (const [value, label] of [...entries].sort((a, b) => a[1].localeCompare(b[1], locale))) {
        const option = document.createElement("option"); option.value = value; option.textContent = label; select.append(option);
      }
      select.value = selected;
    };
    populate(document.querySelector<HTMLSelectElement>("#brand-filter")!, "allBrands", new Map(products.map(p => [p.brand, p.brand])));
    const areas = new Map<string, string>([["Face", t("face")], ["Hair", t("hair")], ["Skin", t("skin")], ["Body", t("body")], ["Other", t("other")]]);
    for (const product of products) areas.set(product.area, product.areaLabel);
    populate(areaFilter, "allAreas", areas);
    populate(document.querySelector<HTMLSelectElement>("#type-filter")!, "allTypes", new Map(products.map(p => [p.type, p.typeLabel])));
    showCart(false);
  } catch { /* Keep usable existing filters if the catalog is unavailable. */ }
}
async function loadCatalog(): Promise<void> {
  const requestId = ++catalogRequest;
  const locale = language;
  const params = new URLSearchParams({ lang: locale });
  for (const [key, value] of new FormData(form)) if (String(value).trim()) params.set(key, String(value));
  // Products already on screen stay until the answer arrives, so they can glide to their new places.
  if (!shownProducts.length || shownLocale !== locale) { shownProducts = []; catalog.textContent = t("loading"); }
  resultCount.textContent = "";
  catalog.setAttribute("aria-busy", "true");
  for (const button of document.querySelectorAll<HTMLButtonElement>(".category-nav [data-area]")) {
    button.setAttribute("aria-pressed", String(button.dataset.area === areaFilter.value));
  }
  moveNav();
  try {
    const response = await fetch(`/api/catalog?${params}`);
    if (!response.ok) throw new Error("catalog_error");
    const products = await response.json() as Product[];
    if (requestId !== catalogRequest) return;
    cacheProducts(products, locale); showCart(false);
    shownProducts = products; shownLocale = locale;
    resultCount.textContent = t(products.length === 1 ? "productCountOne" : "productCountOther", { count: products.length });
    glideCatalog(() => { renderCatalog(locale); });
  } catch { if (requestId === catalogRequest) { shownProducts = []; catalog.textContent = t("catalogError"); resultCount.textContent = ""; } }
  finally { if (requestId === catalogRequest) catalog.setAttribute("aria-busy", "false"); }
}
const glideCatalog = (mutate: () => void): void => { flip(() => [...catalog.querySelectorAll<HTMLElement>(".product")], card => card.dataset.productId ?? "", mutate); };
function renderCatalog(locale: Language): void {
  catalog.replaceChildren();
  if (!shownProducts.length) {
    const empty = document.createElement("p"); empty.className = "empty-result";
    empty.textContent = t("noResults"); catalog.append(empty); return;
  }
  for (const product of sortProducts(shownProducts, sortMode, locale)) {
    const card = document.createElement("article"); card.className = "product"; card.dataset.productId = product.id;
    const imageWrap = document.createElement("div"); imageWrap.className = "product-image-wrap";
    const picture = document.createElement("img"); picture.className = "product-image";
    picture.src = product.imagePath || productImages[product.id] || "/assets/placeholder.svg";
    picture.alt = t("illustrativeImage", { brand: product.brand, name: product.name }); picture.loading = "lazy";
    const tag = document.createElement("span"); tag.className = `product-tag${product.availability === "preorder" ? " preorder" : ""}`;
    tag.textContent = t(product.availability === "preorder" ? "preorder" : "sourceOnDemand"); imageWrap.append(picture, tag);
    const type = document.createElement("p"); type.className = "eyebrow"; type.textContent = `${product.areaLabel} / ${product.typeLabel}`;
    const heading = document.createElement("h3"); heading.textContent = product.name;
    const brand = document.createElement("p"); brand.className = "product-brand";
    const brandName = document.createElement("bdi"); brandName.textContent = product.brand; brand.append(brandName);
    const price = document.createElement("p"); price.className = "price";
    const amount = document.createElement("bdi"); amount.dir = "ltr"; amount.textContent = money(product.priceMillimes); price.append(amount);
    const delivery = document.createElement("p"); delivery.className = "delivery-note"; delivery.textContent = t("deliveryPolicy");
    const availability = document.createElement("p"); availability.className = "availability";
    availability.textContent = t("leadTime", { availability: t(product.availability === "preorder" ? "preorder" : "sourcedAfterOrder"), range: `\u2066${product.leadTimeMinDays}–${product.leadTimeMaxDays}\u2069` });
    const add = document.createElement("button"); add.append(addIcon(), t("addToBag")); add.type = "button";
    add.dataset.addProduct = product.id;
    const selected = selectedQuantities.get(product.id) ?? 1;
    const controls = quantityControl(product.id, product.name, selected, "product", quantity => { selectedQuantities.set(product.id, quantity); syncProductControls(); });
    add.disabled = quantityLocked() || (cart.get(product.id)?.quantity ?? 0) + selected > 100;
    add.addEventListener("click", () => {
      if (quantityLocked()) return;
      const current = cart.get(product.id);
      const quantity = (current?.quantity ?? 0) + (selectedQuantities.get(product.id) ?? 1);
      if (quantity > 100) { setMessage("maxQuantity"); return; }
      cart.set(product.id, { product, quantity }); showCart(); confirmAdded(add);
    });
    card.append(imageWrap, type, brand, heading, price, delivery, availability, controls, add); catalog.append(card);
  }
}
/** Two strokes that sit as a plus and turn into a check while the button has the `is-added` class. */
function addIcon(): SVGSVGElement {
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg"); icon.setAttribute("viewBox", "0 0 24 24"); icon.setAttribute("aria-hidden", "true"); icon.classList.add("add-icon");
  for (const d of ["M12 5v14", "M5 12h14"]) { const stroke = document.createElementNS("http://www.w3.org/2000/svg", "path"); stroke.setAttribute("d", d); icon.append(stroke); }
  return icon;
}
const addedTimers = new WeakMap<HTMLElement, number>();
function confirmAdded(button: HTMLElement): void {
  window.clearTimeout(addedTimers.get(button)); button.classList.add("is-added");
  addedTimers.set(button, window.setTimeout(() => { button.classList.remove("is-added"); }, 1400));
}
const sortControl = document.querySelector<HTMLElement>("#sort-control")!, sortToggle = document.querySelector<HTMLButtonElement>("#sort-toggle")!, sortSelect = document.querySelector<HTMLSelectElement>("#sort-select")!;
function openSort(open: boolean): void {
  sortControl.classList.toggle("open", open); sortToggle.setAttribute("aria-expanded", String(open));
  if (open) sortSelect.focus({ preventScroll: true });
}
sortToggle.addEventListener("click", () => { openSort(!sortControl.classList.contains("open")); });
sortControl.addEventListener("keydown", event => { if (event.key === "Escape" && sortControl.classList.contains("open")) { openSort(false); sortToggle.focus(); } });
sortSelect.addEventListener("change", () => {
  sortMode = isSortMode(sortSelect.value) ? sortSelect.value : "catalog"; if (!shownLocale) return;
  const cards = new Map([...catalog.querySelectorAll<HTMLElement>(".product")].map(card => [card.dataset.productId, card]));
  // The same products only change places: do not read the whole catalog out again.
  catalog.setAttribute("aria-live", "off"); window.setTimeout(() => { catalog.setAttribute("aria-live", "polite"); }, 400);
  glideCatalog(() => { for (const product of sortProducts(shownProducts, sortMode, shownLocale!)) { const card = cards.get(product.id); if (card) catalog.append(card); } });
});
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-area]")) {
  button.addEventListener("click", () => {
    searchInput.value = "";
    document.querySelector<HTMLSelectElement>("#brand-filter")!.value = "";
    document.querySelector<HTMLSelectElement>("#type-filter")!.value = "";
    areaFilter.value = button.dataset.area ?? "";
    void loadCatalog();
    document.querySelector<HTMLElement>(".catalog-section")!.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start"
    });
  });
}
function changeLanguage(value: string): void {
  language = isLanguage(value) ? value : "fr";
  try { localStorage.setItem("skinshop.language", language); } catch { /* The current session still supports switching. */ }
  applyLanguage(); void refreshFilters(); void loadCatalog(); void refreshCartNames();
}
languageSelect.addEventListener("change", () => { changeLanguage(languageSelect.value); });
checkoutLanguage.addEventListener("change", () => { changeLanguage(checkoutLanguage.value); });
document.querySelector<HTMLButtonElement>("#browse-brands")!.addEventListener("click", () => { document.querySelector<HTMLSelectElement>("#brand-filter")!.focus(); });
bagButton.addEventListener("click", () => { bagDialog.showModal(); });
document.querySelector<HTMLButtonElement>("#close-bag")!.addEventListener("click", () => { bagDialog.close(); });
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-open-rewards]")) {
  button.addEventListener("click", () => { rewardsDialog.showModal(); });
}
document.querySelector<HTMLButtonElement>("#close-rewards")!.addEventListener("click", () => { rewardsDialog.close(); });
form.addEventListener("submit", event => { event.preventDefault(); void loadCatalog(); });
// The native reset's default action completes after the reset event; reload on the next task.
form.addEventListener("reset", () => { window.setTimeout(() => { void loadCatalog(); }, 0); });
const quoteErrors: Record<string, TranslationKey> = {
  minimum_order: "minimumError", invalid_cart: "invalidCart", empty_cart: "invalidCart", invalid_line: "invalidLine",
  duplicate_line: "duplicateLine", unknown_product: "unknownProduct", account_required: "accountRequired",
  insufficient_points: "insufficientPoints", amount_overflow: "amountOverflow", email_verification_required: "verificationRequired"
};
async function calculateQuote(): Promise<boolean> {
  if (!cart.size || quotePending || accountPending) return false;
  const requestId = ++quoteRequest;
  const revision = cartRevision;
  const isCurrent = (): boolean => requestId === quoteRequest && revision === cartRevision;
  quotedTotals = null; quotedItems = null;
  quotePending = true; quoteButton.disabled = true; setMessage("calculating"); showCart(false);
  try {
    const response = await fetch("/api/quotes", {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "same-origin", body: JSON.stringify({ items: [...cart.values()].map(line => ({ productId: line.product.id, quantity: line.quantity })), activateReward })
    });
    const body = await response.json() as QuoteResponse & { code?: string };
    if (!isCurrent()) return false;
    if (!response.ok) { quotedTotals = null; quotedItems = null; showCart(false); setMessage(quoteErrors[body.code ?? ""] ?? "quoteError"); return false; }
    if (!body.shippingConfigured || body.deliveryIncluded || !body.quote ||
      ![body.quote.subtotalMillimes, body.quote.discountMillimes, body.quote.shippingMillimes, body.quote.totalMillimes].every(value => Number.isSafeInteger(value) && value >= 0) ||
      body.quote.totalMillimes !== body.quote.subtotalMillimes - body.quote.discountMillimes + body.quote.shippingMillimes) { setMessage("quoteError"); return false; }
    if (!Array.isArray(body.items) || body.items.length !== cart.size || body.items.some(item =>
      !cart.has(item.productId) || cart.get(item.productId)!.quantity !== item.quantity ||
      !Number.isSafeInteger(item.unitPriceMillimes) || item.unitPriceMillimes < 0) ||
      new Set(body.items.map(item => item.productId)).size !== body.items.length ||
      body.items.reduce((sum, item) => sum + item.unitPriceMillimes * item.quantity, 0) !== body.quote.subtotalMillimes) { setMessage("quoteError"); return false; }
    let pricesChanged = false;
    for (const item of body.items) {
      const line = cart.get(item.productId)!;
      if (line.product.priceMillimes !== item.unitPriceMillimes) {
        line.product = { ...line.product, priceMillimes: item.unitPriceMillimes }; pricesChanged = true;
      }
    }
    quotedTotals = body.quote;
    quotedItems = body.items.map(item => ({ ...item }));
    showCart(false);
    setMessage(pricesChanged ? "quotePricesUpdated" : "quoteSuccess", body.quote.totalMillimes);
    return true;
  } catch { if (isCurrent()) { quotedTotals = null; quotedItems = null; showCart(false); setMessage("quoteError"); } return false; }
  finally { if (isCurrent()) { quotePending = false; showCart(false); renderCheckout(); } }
}
quoteButton.addEventListener("click", () => { if (!checkoutLocked()) void calculateQuote(); });

function setCheckoutMessage(key: TranslationKey | null, focus = false): void {
  checkoutMessageKey = key;
  checkoutMessage.textContent = key ? t(key) : "";
  checkoutMessage.hidden = key === null;
  if (focus && checkoutDialog.open) checkoutMessage.focus();
}
function checkoutHeadingFocus(): void { document.querySelector<HTMLElement>("#checkout-title")!.focus(); }
function renderTotals(target: HTMLElement, totals: QuoteResponse["quote"]): void {
  target.replaceChildren();
  const add = (key: TranslationKey, amount: number, total = false): void => {
    const row = document.createElement("div"); row.className = `checkout-total-row${total ? " final-total" : ""}`;
    const label = document.createElement("span"); label.textContent = t(key);
    const value = document.createElement("bdi"); value.dir = "ltr";
    value.textContent = key === "delivery" && amount === 0 ? t("freeDelivery") : key === "discount" ? `− ${money(amount)}` : money(amount);
    row.append(label, value); target.append(row);
  };
  add("subtotal", totals.subtotalMillimes);
  if (totals.discountMillimes) add("discount", totals.discountMillimes);
  add("delivery", totals.shippingMillimes); add("total", totals.totalMillimes, true);
}
function renderCheckoutItems(target: HTMLElement, items: QuoteResponse["items"], names?: Map<string, string>): void {
  target.replaceChildren();
  for (const item of items) {
    const row = document.createElement("div"); row.className = "checkout-item";
    const detail = document.createElement("div");
    const name = document.createElement("strong"); name.dir = "auto";
    name.textContent = names?.get(item.productId) ?? localizedProducts.get(language)?.get(item.productId)?.name ?? cart.get(item.productId)?.product.name ?? item.productId;
    const quantity = document.createElement("small"); quantity.textContent = t("orderQuantity", { count: item.quantity });
    const unit = document.createElement("small"); unit.textContent = t("unitPrice", { amount: inlineMoney(item.unitPriceMillimes) });
    detail.append(name, quantity, unit);
    const amount = document.createElement("bdi"); amount.dir = "ltr"; amount.textContent = money(item.unitPriceMillimes * item.quantity);
    row.append(detail, amount); target.append(row);
  }
}
function renderCheckout(): void {
  const details = checkoutStep === "details", confirmed = checkoutStep === "confirmed";
  const recovery = (!checkoutAttempt && !!pendingCheckoutKey) || checkoutRecoveryClosed;
  document.querySelector<HTMLElement>("#checkout-details")!.hidden = !details || recovery;
  document.querySelector<HTMLElement>("#checkout-review-section")!.hidden = details || confirmed || recovery;
  document.querySelector<HTMLElement>("#checkout-recovery")!.hidden = !recovery;
  document.querySelector<HTMLElement>(".checkout-steps")!.hidden = recovery;
  document.querySelector("#checkout-recovery-note")!.textContent = t(checkoutRecoveryClosed ? "recoveryClosed" : "recoveryDescription");
  const recover = document.querySelector<HTMLButtonElement>("#recover-order")!;
  recover.textContent = t(checkoutRecoveryClosed ? "continueShopping" : "checkOrderStatus");
  recover.disabled = checkoutPending || checkoutBlocked;
  document.querySelector<HTMLElement>("#checkout-confirmation")!.hidden = !confirmed;
  document.querySelector("#checkout-title")!.textContent = t(recovery ? "orderStatusTitle" : confirmed ? "confirmationTitle" : details ? "deliveryDetails" : "reviewTitle");
  document.querySelector("#checkout-identity")!.textContent = t(signedIn() ? "memberCheckout" : "guestCheckout");
  document.querySelector<HTMLElement>("#checkout-sign-in")!.hidden = !checkoutNeedsSignIn;
  const active = confirmed ? "done" : details ? "details" : "review";
  for (const name of ["details", "review", "done"]) {
    const step = document.querySelector<HTMLElement>(`#checkout-step-${name}`)!;
    if (name === active) step.setAttribute("aria-current", "step"); else step.removeAttribute("aria-current");
  }
  const locked = checkoutLocked();
  for (const control of checkoutForm.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input,textarea,button")) control.disabled = locked || quotePending;
  for (const id of ["close-checkout", "checkout-edit-details", "checkout-back-details"]) {
    document.querySelector<HTMLButtonElement>(`#${id}`)!.disabled = locked || quotePending;
  }
  confirmButton.disabled = checkoutPending || checkoutBlocked || quotePending || (!checkoutAttempt && (!quotedTotals || !quotedItems));
  confirmButton.textContent = t(checkoutPending ? "submittingOrder" : checkoutAttempt ? "retrySameOrder" : "confirmCashOrder");
  checkoutDialog.setAttribute("aria-busy", String(checkoutPending || quotePending));
  setCheckoutMessage(checkoutMessageKey);
  if (checkoutContact) {
    const summary = document.querySelector<HTMLDivElement>("#checkout-contact-summary")!; summary.replaceChildren();
    for (const [value, dir] of [[`${checkoutContact.firstName} ${checkoutContact.lastName}`, "auto"], [checkoutContact.address, "auto"], [checkoutContact.city, "auto"], [checkoutContact.phone, "ltr"], [checkoutContact.email, "ltr"]] as const) {
      const line = document.createElement("p"); line.textContent = value; line.dir = dir; summary.append(line);
    }
  }
  if (quotedTotals && quotedItems) {
    renderCheckoutItems(document.querySelector<HTMLElement>("#checkout-items")!, quotedItems);
    renderTotals(document.querySelector<HTMLElement>("#checkout-totals")!, quotedTotals);
  }
  if (shownCheckoutStep !== checkoutStep) {
    const steps = ["details", "review", "confirmed"], forward = steps.indexOf(checkoutStep) > steps.indexOf(shownCheckoutStep); shownCheckoutStep = checkoutStep;
    if (!recovery) slideCheckout(document.querySelector<HTMLElement>(details ? "#checkout-details" : confirmed ? "#checkout-confirmation" : "#checkout-review-section")!, forward);
  }
  if (checkoutReceipt) {
    const follow = document.querySelector<HTMLAnchorElement>("#receipt-tracking")!; follow.href = trackingUrl(checkoutReceipt.orderId, signedIn() ? "account" : "guest"); follow.textContent = fulfillmentText(language, "title");
    document.querySelector("#receipt-reference")!.textContent = checkoutReceipt.orderId;
    document.querySelector("#receipt-amount")!.textContent = money(checkoutReceipt.quote.totalMillimes);
    renderCheckoutItems(document.querySelector<HTMLElement>("#receipt-items")!, checkoutReceipt.items, new Map(checkoutReceipt.items.map(item => [item.productId, item.productName])));
    renderTotals(document.querySelector<HTMLElement>("#receipt-totals")!, checkoutReceipt.quote);
  }
}
async function getCheckoutSession(): Promise<{ csrfToken: string; existingSession: boolean }> {
  const response = await fetch("/api/checkout/session", { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error("session_error");
  const session = await response.json() as { csrfToken?: string; existingSession?: boolean };
  if (!session.csrfToken || typeof session.csrfToken !== "string") throw new Error("session_error");
  return { csrfToken: session.csrfToken, existingSession: session.existingSession === true };
}
async function beginCheckout(): Promise<void> {
  if (checkoutLocked() || quotePending || accountPending || !quotedTotals || !quotedItems) return;
  if (signedIn() && !verifiedMember()) { setMessage("verificationGuestHint"); void openAccount(); return; }
  if (checkoutStep === "confirmed") { checkoutForm.reset(); checkoutContact = null; checkoutReceipt = null; }
  checkoutStep = "details"; checkoutRecoveryClosed = false; checkoutBlocked = false; checkoutNeedsSignIn = false; checkoutPending = true;
  if (signedIn() && customerSession?.user) {
    const user = customerSession.user;
    for (const [id, value] of [["checkout-first-name", user.firstName], ["checkout-last-name", user.lastName], ["checkout-email", user.email]] as const) {
      const input = document.querySelector<HTMLInputElement>(`#${id}`)!; if (!input.value) input.value = value;
    }
  }
  setCheckoutMessage("preparingCheckout"); renderCheckout(); bagDialog.close(); checkoutDialog.showModal();
  try { checkoutCsrf = (await getCheckoutSession()).csrfToken; setCheckoutMessage(null); }
  catch { checkoutCsrf = ""; setCheckoutMessage("orderError", true); }
  finally { checkoutPending = false; renderCheckout(); showCart(false); }
}
continueButton.addEventListener("click", () => { void beginCheckout(); });
function returnToBag(): void {
  if (checkoutLocked() || quotePending) return;
  checkoutDialog.close(); bagDialog.showModal();
}
document.querySelector<HTMLButtonElement>("#checkout-back-bag")!.addEventListener("click", returnToBag);
document.querySelector<HTMLButtonElement>("#close-checkout")!.addEventListener("click", () => { if (!checkoutLocked() && !quotePending) checkoutDialog.close(); });
checkoutDialog.addEventListener("cancel", event => { if (checkoutLocked() || quotePending) event.preventDefault(); });
for (const id of ["checkout-back-details", "checkout-edit-details"]) {
  document.querySelector<HTMLButtonElement>(`#${id}`)!.addEventListener("click", () => {
    if (checkoutLocked() || quotePending) return;
    checkoutStep = "details"; setCheckoutMessage(null); renderCheckout(); checkoutHeadingFocus();
  });
}
checkoutForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (checkoutLocked() || quotePending) return;
  const values = new FormData(checkoutForm);
  const field = (name: string): string => String(values.get(name) ?? "").trim();
  const contact = { firstName: field("firstName"), lastName: field("lastName"), email: field("email"), phone: field("phone"), address: field("address"), city: field("city"), language };
  if (Object.values(contact).some(value => !value)) { setCheckoutMessage("requiredContact", true); return; }
  if (document.querySelector<HTMLInputElement>("#checkout-email")!.validity.typeMismatch) { setCheckoutMessage("invalidEmail", true); return; }
  if ([contact.firstName, contact.lastName, contact.email, contact.phone, contact.city].some(value => /[\u0000-\u001f\u007f]/.test(value)) || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(contact.address)) { setCheckoutMessage("invalidContact", true); return; }
  if (!/^(?:\+216)?\d{8}$/.test(contact.phone.replace(/[\s()-]/g, ""))) {
    setCheckoutMessage("invalidPhone", true); document.querySelector<HTMLInputElement>("#checkout-phone")!.focus(); return;
  }
  if (!quotedTotals || !quotedItems) { setCheckoutMessage("quoteRefreshRequired", true); return; }
  if (!checkoutCsrf) {
    checkoutPending = true; renderCheckout();
    try { checkoutCsrf = (await getCheckoutSession()).csrfToken; }
    catch { setCheckoutMessage("orderError", true); return; }
    finally { checkoutPending = false; renderCheckout(); }
  }
  checkoutContact = contact; checkoutStep = "review"; setCheckoutMessage(null); renderCheckout(); checkoutHeadingFocus();
});

const checkoutErrors: Record<string, TranslationKey> = {
  ...quoteErrors, invalid_checkout_field: "invalidContact", invalid_email: "invalidEmail", invalid_phone: "invalidPhone",
  invalid_language: "invalidLanguage", invalid_expected_quote: "quoteRefreshRequired", invalid_idempotency_key: "checkoutSecurityError",
  invalid_csrf: "checkoutSecurityError", rate_limit: "checkoutRateLimit"
};
function validReceipt(receipt: CheckoutReceipt, payload: CheckoutPayload): boolean {
  const quote = receipt.quote;
  return validReceiptStructure(receipt) &&
    ["subtotalMillimes", "discountMillimes", "shippingMillimes", "totalMillimes"].every(key => quote[key as keyof typeof quote] === payload.expectedQuote[key as keyof QuoteResponse["quote"]]) &&
    Array.isArray(receipt.items) && receipt.items.length === payload.items.length &&
    new Set(receipt.items.map(item => item.productId)).size === receipt.items.length && receipt.items.every(item => {
      const expected = payload.expectedQuote.items.find(line => line.productId === item.productId);
      return !!expected && item.quantity === expected.quantity && item.unitPriceMillimes === expected.unitPriceMillimes && typeof item.productName === "string";
    });
}
function validReceiptStructure(receipt: CheckoutReceipt): boolean {
  if (!receipt || typeof receipt.orderId !== "string" || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(receipt.orderId) || receipt.currency !== "TND" ||
    typeof receipt.status !== "string" || typeof receipt.paymentMethod !== "string" || typeof receipt.paymentStatus !== "string" || !receipt.quote) return false;
  const quote = receipt.quote;
  return [quote.subtotalMillimes, quote.discountMillimes, quote.shippingMillimes, quote.totalMillimes].every(amount => Number.isSafeInteger(amount) && amount >= 0) &&
    quote.discountMillimes <= quote.subtotalMillimes && quote.totalMillimes === quote.subtotalMillimes - quote.discountMillimes + quote.shippingMillimes &&
    Array.isArray(receipt.items) && receipt.items.length >= 1 && receipt.items.length <= 50 && new Set(receipt.items.map(item => item.productId)).size === receipt.items.length &&
    receipt.items.every(item => typeof item.productId === "string" && typeof item.productName === "string" && Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 100 &&
      Number.isSafeInteger(item.unitPriceMillimes) && item.unitPriceMillimes >= 0 && Number.isSafeInteger(item.unitPriceMillimes * item.quantity)) &&
    receipt.items.reduce((sum, item) => sum + item.quantity * item.unitPriceMillimes, 0) === quote.subtotalMillimes;
}
function acceptCheckoutReceipt(receipt: CheckoutReceipt): void {
  checkoutReceipt = receipt; clearCheckoutAttempt(); checkoutStep = "confirmed"; checkoutContact = null; checkoutRecoveryClosed = false;
  activateReward = false; checkoutNeedsSignIn = false; checkoutForm.reset(); cart.clear(); showCart(); setCheckoutMessage(null); renderCheckout(); checkoutHeadingFocus();
  if (signedIn()) void refreshAccountData();
}
async function submitCheckout(): Promise<void> {
  if (checkoutPending || quotePending || accountPending || checkoutBlocked || checkoutStep !== "review" || !checkoutContact) return;
  if (!checkoutAttempt) {
    if (signedIn() && !verifiedMember()) { setCheckoutMessage("verificationRequired", true); return; }
    if (!quotedTotals || !quotedItems) { setCheckoutMessage("quoteRefreshRequired", true); return; }
    const payload: CheckoutPayload = { ...checkoutContact, language, activateReward, expectedCustomerId: signedIn() ? customerSession!.user!.id : null,
      items: quotedItems.map(({ productId, quantity }) => ({ productId, quantity })),
      expectedQuote: { ...quotedTotals, items: quotedItems.map(item => ({ ...item })) } };
    const key = crypto.randomUUID();
    try {
      sessionStorage.setItem(pendingCheckoutStorageKey, key);
      if (sessionStorage.getItem(pendingCheckoutStorageKey) !== key) throw new Error("storage_unavailable");
    } catch { setCheckoutMessage("checkoutStorageError", true); return; }
    pendingCheckoutKey = key; checkoutAttempt = { key, payload, ambiguous: false };
  }
  const attempt = checkoutAttempt;
  checkoutPending = true; setCheckoutMessage("submittingOrder"); renderCheckout(); showCart(false);
  const controller = new AbortController(); const timeout = window.setTimeout(() => { controller.abort(); }, 20_000);
  try {
    const response = await fetch("/api/checkout/orders", { method: "POST", credentials: "same-origin", signal: controller.signal,
      headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": checkoutCsrf, "Idempotency-Key": attempt.key }, body: JSON.stringify(attempt.payload) });
    if (response.ok) {
      const receipt = await response.json() as CheckoutReceipt;
      if (!validReceipt(receipt, attempt.payload)) throw new Error("invalid_receipt");
      acceptCheckoutReceipt(receipt); return;
    }
    if (response.status >= 500) throw new Error("unknown_outcome");
    const body = await response.json().catch(() => ({})) as { code?: string };
    const code = body.code ?? "";
    if (code === "email_verification_required") {
      checkoutBlocked = true; checkoutNeedsSignIn = true; setCheckoutMessage("verificationRequired", true);
      try { setCustomerSession(await fetchCustomerSession()); } catch { /* Keep the original protected attempt while verification is unresolved. */ }
      return;
    }
    if (code === "checkout_identity_changed") {
      checkoutBlocked = true; checkoutNeedsSignIn = true; setCheckoutMessage("checkoutIdentityChanged", true); return;
    }
    if (code === "idempotency_conflict") { checkoutBlocked = true; setCheckoutMessage("idempotencyConflict", true); return; }
    if (code === "attempt_closed") {
      clearCheckoutAttempt(); checkoutRecoveryClosed = true; setCheckoutMessage(null); renderCheckout(); checkoutHeadingFocus(); return;
    }
    if (response.status === 401 || code === "checkout_session_required") {
      checkoutBlocked = true; checkoutNeedsSignIn = attempt.payload.expectedCustomerId !== null;
      setCheckoutMessage(checkoutNeedsSignIn ? "checkoutIdentityChanged" : "sessionUnavailable", true);
      return;
    }
    if (code === "invalid_csrf") {
      try {
        const session = await getCheckoutSession();
        if (attempt.ambiguous && !session.existingSession) { checkoutBlocked = true; setCheckoutMessage("sessionUnavailable", true); return; }
        checkoutCsrf = session.csrfToken;
        if (!attempt.ambiguous) clearCheckoutAttempt();
        setCheckoutMessage(attempt.ambiguous ? "refreshedSessionRetry" : "sessionRenewed", true);
      } catch { setCheckoutMessage(attempt.ambiguous ? "uncertainOrder" : "checkoutSecurityError", true); if (!attempt.ambiguous) clearCheckoutAttempt(); }
      return;
    }
    // Only a server-confirmed rejection releases an attempt. Unknown responses keep the original retry key.
    if (code === "price_changed") {
      clearCheckoutAttempt(); checkoutPending = false;
      const refreshed = await calculateQuote();
      setCheckoutMessage(refreshed ? "priceChanged" : "quoteRefreshRequired", true); return;
    }
    if (code === "insufficient_points" || code === "account_required") {
      clearCheckoutAttempt(); checkoutPending = false;
      try { setCustomerSession(await fetchCustomerSession()); } catch { /* The definitive rejection safely unlocks editing even if account refresh is unavailable. */ }
      activateReward = false; showCart(); setCheckoutMessage("quoteRefreshRequired", true); return;
    }
    if (checkoutErrors[code] || response.status === 429) {
      if (response.status !== 429 || !attempt.ambiguous) clearCheckoutAttempt();
      setCheckoutMessage(response.status === 429 ? "checkoutRateLimit" : checkoutErrors[code]!, true); return;
    }
    throw new Error("unknown_outcome");
  } catch {
    attempt.ambiguous = true; setCheckoutMessage("uncertainOrder", true);
  } finally {
    window.clearTimeout(timeout); checkoutPending = false; renderCheckout(); showCart(false);
  }
}
confirmButton.addEventListener("click", () => { void submitCheckout(); });
document.querySelector<HTMLButtonElement>("#receipt-close")!.addEventListener("click", () => { checkoutDialog.close(); });
async function resolvePendingCheckout(): Promise<void> {
  if (!pendingCheckoutKey || checkoutAttempt || checkoutPending || checkoutBlocked) return;
  const key = pendingCheckoutKey; checkoutPending = true; setCheckoutMessage("recoveringOrder"); renderCheckout(); showCart(false);
  try {
    const session = await getCheckoutSession();
    if (!session.existingSession) { checkoutBlocked = true; setCheckoutMessage("sessionUnavailable", true); return; }
    checkoutCsrf = session.csrfToken;
    const response = await fetch(`/api/checkout/attempts/${encodeURIComponent(key)}/resolve`, {
      method: "POST", credentials: "same-origin", headers: { "X-CSRF-TOKEN": checkoutCsrf }
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { code?: string };
      if (body.code === "email_verification_required") { checkoutBlocked = true; checkoutNeedsSignIn = true; setCheckoutMessage("verificationRequired", true); }
      else if (body.code === "checkout_identity_changed") { checkoutBlocked = true; checkoutNeedsSignIn = true; setCheckoutMessage("checkoutIdentityChanged", true); }
      else if (response.status === 401) { checkoutBlocked = true; setCheckoutMessage("sessionUnavailable", true); }
      else setCheckoutMessage(response.status === 429 ? "checkoutRateLimit" : "recoveryError", true);
      return;
    }
    const result = await response.json() as { state?: string; receipt?: CheckoutReceipt };
    if (result.state === "accepted" && result.receipt && validReceiptStructure(result.receipt)) { acceptCheckoutReceipt(result.receipt); return; }
    if (result.state === "closed") { clearCheckoutAttempt(); checkoutRecoveryClosed = true; setCheckoutMessage(null); renderCheckout(); checkoutHeadingFocus(); return; }
    throw new Error("unknown_recovery");
  } catch { setCheckoutMessage("recoveryError", true); }
  finally { checkoutPending = false; renderCheckout(); showCart(false); }
}
document.querySelector<HTMLButtonElement>("#recover-order")!.addEventListener("click", () => { if (checkoutRecoveryClosed) checkoutDialog.close(); else void resolvePendingCheckout(); });
window.addEventListener("beforeunload", event => {
  if (!pendingCheckoutKey) return;
  event.preventDefault(); event.returnValue = "";
});
enableKeyboardPress();
animateDetails(accountDialog, ".account-order");
for (const panel of document.querySelectorAll<HTMLElement>(".feature")) spotlight(panel);
for (const action of document.querySelectorAll<HTMLElement>(".feature .pill-button")) magnetic(action);
applyLanguage();
void refreshFilters();
void loadCatalog();
accountPending = true; showCart(false);
void fetchCustomerSession().then(setCustomerSession).catch(() => { accountStatus("accountError"); }).finally(() => {
  accountPending = false; renderAccount(); showCart(false);
  if (window.location.hash === "#account" && !checkoutLocked()) { window.history.replaceState(null, "", window.location.pathname); void openAccount(); }
});
if (pendingCheckoutKey) { checkoutDialog.showModal(); void resolvePendingCheckout(); }
