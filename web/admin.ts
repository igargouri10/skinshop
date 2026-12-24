import { adminMoney, adminTranslate, isAdminLanguage, type AdminKey, type AdminLanguage } from "./admin-i18n.js";
import { animateDetails, countTo, createIndicator, enableKeyboardPress, flip } from "./motion.js";

type Resource = "users" | "products" | "orders" | "reviews";
type View = Resource | "overview";
interface BaseRecord { id: string; version: number; archivedAt: string | null; }
interface User extends BaseRecord { firstName: string; lastName: string; phone: string; email: string; address: string; city: string; role: "customer" | "admin"; isActive: boolean; }
interface Product extends BaseRecord { nameFr: string; nameAr: string; nameEn: string; brand: string; area: string; type: string; basePriceMillimes: number; priceMillimes?: number; availability: string; leadTimeMinDays: number; leadTimeMaxDays: number; imagePath: string; }
interface OrderItem { productId: string; quantity: number; productName: string; unitPriceMillimes: number; }
interface Order { accountPurchase?: boolean; fulfillmentTracked?: boolean; }
interface Order extends BaseRecord { customerId: string | null; firstName: string; lastName: string; email: string; phone: string; address: string; city: string; status: string; paymentStatus: string; paymentMethod: string; subtotalMillimes?: number; discountMillimes?: number; shippingMillimes?: number; pricingPolicyVersion?: string; totalMillimes: number; exactItemsSecured: boolean; deliveryConfirmed: boolean; paymentConfirmed: boolean; items: OrderItem[]; }
interface Review extends BaseRecord { orderId: string; productId: string; rating: number; text: string; moderationStatus: string; source?: string; }
interface Session { authenticated: boolean; csrfToken: string; user?: { id: string; email: string; role: string }; }
interface Summary { users: number; products: number; orders: number; reviews: number; pendingOrders: number; pendingReviews: number; }
type Entity = User | Product | Order | Review;
interface Records { users: User[]; products: Product[]; orders: Order[]; reviews: Review[]; }
interface Editing { resource: Resource; record: Entity | null; }
interface FieldOptions { required?: boolean; maxLength?: number; min?: string; max?: string; step?: string; full?: boolean; type?: string; autocomplete?: string; dir?: string; hint?: AdminKey; }
interface FulfillmentLine { productId: string; productName: string; quantity: number; unitPriceMillimes: number; discountMillimes: number; netMillimes: number; sourceState: "searching" | "secured" | "unavailable"; securedQuantity: number; exactItemVerified: boolean; supplierReference?: string | null; cancelledQuantity: number; remainingQuantity: number; cancelledNetMillimes: number; }
interface FulfillmentRefund { id: string; state: "pending" | "completed"; netMerchandiseMillimes: number; shippingMillimes: number; totalMillimes: number; reason: string; externalReference?: string | null; createdAt: string; confirmedAt?: string | null; items: { productId: string; quantity: number }[]; }
interface FulfillmentView { orderVersion: number; acceptedAt: string; sourceDeadline: string; isSourceOverdue: boolean; awaitingCustomerDecision: boolean; decisionState: "not_required" | "pending" | "accepted" | "cancelled"; lines: FulfillmentLine[]; cancelledNetMillimes: number; currentTotalMillimes: number; amountToCollectMillimes: number; refundPendingMillimes: number; refundCompletedMillimes: number; refunds: FulfillmentRefund[]; }
interface PendingFulfillmentOperation { key: string; orderId: string; }
interface FrozenFulfillmentOperation extends PendingFulfillmentOperation { path: string; body: Record<string, unknown>; }
class RequestError extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }
const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", value?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); node.className = className; if (value !== undefined) node.textContent = value; return node;
};
const button = (text: string, className: string, action: () => void): HTMLButtonElement => { const node = el("button", className, text); node.type = "button"; node.addEventListener("click", action); return node; };
let language: AdminLanguage = "fr";
try { const saved = localStorage.getItem("skinshop.language"); if (isAdminLanguage(saved)) language = saved; } catch { /* Language preference is optional. */ }
const t = (key: AdminKey, params: Record<string, string | number> = {}): string => adminTranslate(language, key, params);
const money = (amount: number): string => adminMoney(amount, language);
const records: Records = { users: [], products: [], orders: [], reviews: [] };
let session: Session = { authenticated: false, csrfToken: "" };
let summary: Summary = { users: 0, products: 0, orders: 0, reviews: 0, pendingOrders: 0, pendingReviews: 0 };
const isAdministrator = (): boolean => session.authenticated && session.user?.role === "admin";
let view: View = "overview";
let loading = false;
let mutating = false;
let includeArchived = false;
let search = "";
let requestRevision = 0;
let editing: Editing | null = null;
let archiving: Editing | null = null;
let toastTimer = 0;
let contentError: AdminKey | null = null;
let fulfillmentOrder: Order | null = null;
let fulfillmentView: FulfillmentView | null = null;
let fulfillmentLoading = false;
let fulfillmentConflict = false;
let pendingFulfillment: PendingFulfillmentOperation | null = null;
let frozenFulfillment: FrozenFulfillmentOperation | null = null;
let fulfillmentError: AdminKey | null = null;
const pendingFulfillmentStorage = "skinshop.admin.pending-fulfillment";
try {
  const stored: unknown = JSON.parse(sessionStorage.getItem(pendingFulfillmentStorage) ?? "null");
  if (stored && typeof stored === "object" && "key" in stored && "orderId" in stored && typeof stored.key === "string" && typeof stored.orderId === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(stored.key) && stored.key !== "00000000-0000-0000-0000-000000000000" && /^[a-zA-Z0-9_-]{1,80}$/.test(stored.orderId)) pendingFulfillment = { key: stored.key, orderId: stored.orderId };
} catch { /* A new operation will check storage before sending. */ }
const busyState = new Map<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement, boolean>();
const allowedImages = ["/assets/cleanser.png", "/assets/shampoo.png", "/assets/lotion.png", "/assets/placeholder.svg"];
const resources: Resource[] = ["users", "products", "orders", "reviews"];
const fields = $("#editor-fields");
const editor = $<HTMLDialogElement>("#editor");
const editorForm = $<HTMLFormElement>("#editor-form");
const archiveDialog = $<HTMLDialogElement>("#archive-dialog");
const content = $("#content");
const fulfillmentDialog = $<HTMLDialogElement>("#fulfillment-dialog");
const fulfillmentContent = $("#fulfillment-content");
const moveNav = createIndicator($("#admin-nav"), "[aria-current=page]");

async function api<T>(path: string, method = "GET", body?: unknown, idempotencyKey?: string): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers["X-CSRF-TOKEN"] = session.csrfToken;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const controller = new AbortController(), timeout = window.setTimeout(() => controller.abort(), 20_000);
  let response: Response;
  try { response = await fetch(`/api/admin${path}`, { method, credentials: "same-origin", headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal: controller.signal }); }
  finally { window.clearTimeout(timeout); }
  const data: unknown = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const code = data && typeof data === "object" && "code" in data && typeof data.code === "string" ? data.code : "request_failed";
    throw new RequestError(response.status, code);
  }
  return data as T;
}
function errorKey(error: unknown): AdminKey {
  if (!(error instanceof RequestError)) return "requestError";
  const known: Record<string, AdminKey> = {
    account_order_items_locked: "accountOrderReadOnly", checkout_customer_locked: "checkoutCustomerReadOnly",
    fulfillment_order_items_locked: "trackingReadOnly", items_not_secured: "saveSourceFirst", customer_decision_required: "partialConsentPending", pre_shipment_unpaid_required: "cancellationBlock",
    invalid_sourcing_quantity: "sourceConstraint", invalid_sourcing_state: "sourceConstraint", invalid_cancellation_quantity: "invalidQuantity", invalid_fulfillment_field: "invalidInput", invalid_operational_reference: "invalidInput",
    refund_quantity_exceeded: "refundConstraint", refund_amount_exceeded: "refundConstraint", shipping_already_refunded: "refundConstraint", shipping_refund_requires_all_items: "refundConstraint", paid_delivery_required: "refundUnavailable", attempt_closed: "reloadRequired",
    minimum_order: "minimumOrder",
    invalid_credentials: "invalidCredentials", login_failed: "invalidCredentials", last_admin: "lastAdmin", last_active_admin: "lastAdmin", last_admin_required: "lastAdmin",
    concurrency_conflict: "conflict", version_conflict: "conflict", stale_version: "conflict", invalid_order_transition: "invalidTransition", invalid_status_transition: "invalidTransition", invalid_transition: "invalidTransition",
    review_not_eligible: "verifiedReview", review_requires_delivered_order: "verifiedReview", verified_purchase_required: "verifiedReview", invalid_review_purchase: "verifiedReview",
    order_archive_not_allowed: "historyProtected", archive_not_allowed: "historyProtected", record_in_use: "historyProtected", protected_history: "historyProtected", order_history_protected: "historyProtected",
    admin_not_configured: "loginUnavailable", database_unavailable: "notConfigured", invalid_input: "invalidInput", validation_failed: "invalidInput", invalid_csrf: "sessionExpired",
    invalid_order_items: "invalidItems", invalid_product_amount: "invalidAmount", order_archive_requires_cancelled_unpaid: "historyProtected", order_details_locked: "invalidTransition", payment_confirmation_requires_delivery: "invalidTransition", delivery_confirmation_requires_delivery: "invalidTransition", cannot_disable_self: "lastAdmin", cannot_archive_self: "lastAdmin", password_length: "invalidInput", review_already_exists: "verifiedReview", review_purchase_locked: "verifiedReview", duplicate_record: "invalidInput"
  };
  if (known[error.code]) return known[error.code]!;
  if (error.status === 401) return "sessionExpired";
  if (error.status === 403) return "forbidden";
  if (error.status === 409) return "conflict";
  if (error.status === 400 || error.status === 422) return "invalidInput";
  if (error.status === 429) return "slowDown";
  if (error.status === 503) return "notConfigured";
  return "requestError";
}
function showError(target: HTMLElement, error: unknown): void { target.textContent = t(errorKey(error)); }
function toast(key: AdminKey): void {
  const node = $("#toast"); window.clearTimeout(toastTimer); node.textContent = t(key); node.hidden = false;
  toastTimer = window.setTimeout(() => { node.hidden = true; }, 4500);
}
function translatedStatus(value: string): string {
  const options: Record<string, AdminKey> = { confirmed: "confirmed", sourcing: "sourcing", packed: "packed", shipped: "shipped", out_for_delivery: "out_for_delivery", delivered: "delivered", cancelled: "cancelled", canceled: "cancelled", pending: "pending", paid: "paid", refunded: "refunded", refund_pending: "refund_pending", partially_refunded: "partially_refunded", failed: "failed", published: "published", approved: "approved", rejected: "rejected", source_on_demand: "source_on_demand", preorder: "preorder", unavailable: "unavailable", cash_on_delivery: "cash_on_delivery", flouci: "flouci", customer: "customer", admin: "admin", Face: "face", Hair: "hair", Skin: "skin", Body: "body", Other: "other" };
  return options[value] ? t(options[value]!) : value;
}
function productName(product: Product): string { return (language === "ar" ? product.nameAr : language === "en" ? product.nameEn : product.nameFr) || product.nameFr; }
function displayName(resource: Resource, record: Entity): string {
  if (resource === "users") { const user = record as User; return `${user.firstName} ${user.lastName}`; }
  if (resource === "products") return productName(record as Product);
  if (resource === "orders") { const order = record as Order; return `${order.firstName} ${order.lastName} · ${shortId(order.id)}`; }
  const review = record as Review; return `${t("reviews")} · ${shortId(review.id)}`;
}
function shortId(id: string): string { return id.length > 14 ? id.slice(0, 8) : id; }
function filtered(resource: Resource): Entity[] {
  const query = search.trim().toLocaleLowerCase(language === "ar" ? "ar" : language);
  return records[resource].filter(record => (includeArchived || !record.archivedAt) && (!query || JSON.stringify(record).toLocaleLowerCase(language === "ar" ? "ar" : language).includes(query)));
}
function badge(value: string, archivedAt?: string | null): HTMLSpanElement {
  const good = ["delivered", "paid", "published", "active"].includes(value), attention = ["pending", "sourcing", "preorder", "out_for_delivery"].includes(value);
  return el("span", `badge ${archivedAt || ["cancelled", "refunded", "rejected", "inactive", "unavailable"].includes(value) ? "closed" : good ? "good" : attention ? "attention" : ""}`, archivedAt ? t("archived") : value === "active" ? t("active") : value === "inactive" ? t("inactive") : translatedStatus(value));
}
function applyLanguage(): void {
  document.documentElement.lang = language; document.documentElement.dir = language === "ar" ? "rtl" : "ltr"; document.title = t("title");
  $<HTMLSelectElement>("#admin-language").value = language; $<HTMLSelectElement>("#admin-language").setAttribute("aria-label", t("language"));
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) node.textContent = t(node.dataset.i18n as AdminKey);
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-aria]")) node.setAttribute("aria-label", t(node.dataset.i18nAria as AdminKey));
  if (isAdministrator()) renderContent();
  if (editing) buildEditor(editing.resource, editing.record);
  if (archiving?.record) renderArchive();
  if (fulfillmentOrder) renderFulfillment();
}
function renderSession(): void {
  $("#login-panel").hidden = isAdministrator(); $("#workspace").hidden = !isAdministrator(); $("#logout").hidden = !session.authenticated;
  $("#staff-email").textContent = session.user?.email ?? "";
  if (!isAdministrator()) {
    requestRevision++; records.users = []; records.products = []; records.orders = []; records.reviews = [];
    editor.close(); archiveDialog.close(); fulfillmentDialog.close(); editing = null; archiving = null; fulfillmentOrder = null; fulfillmentView = null; fields.replaceChildren(); content.replaceChildren();
    summary = { users: 0, products: 0, orders: 0, reviews: 0, pendingOrders: 0, pendingReviews: 0 };
    if (session.authenticated) $("#login-error").textContent = t("forbidden");
  }
}
async function loadRecords(): Promise<void> {
  const revision = ++requestRevision; loading = true; contentError = null; renderContent();
  try {
    const [users, products, orders, reviews, counts] = await Promise.all([
      api<User[]>("/users?includeArchived=true"), api<Product[]>("/products?includeArchived=true"), api<Order[]>("/orders?includeArchived=true"), api<Review[]>("/reviews?includeArchived=true"), api<Summary>("/summary")
    ]);
    if (revision !== requestRevision || !isAdministrator()) return;
    records.users = users; records.products = products; records.orders = orders; records.reviews = reviews; summary = counts;
  } catch (error) {
    if (revision !== requestRevision) return;
    contentError = errorKey(error);
    if (error instanceof RequestError && error.status === 401) { session.authenticated = false; renderSession(); showError($("#login-error"), error); }
  } finally { if (revision === requestRevision) { loading = false; renderContent(); } }
}
function setView(next: View): void { view = next; search = ""; includeArchived = false; renderContent(); }
function heading(title: string, description: string, createResource?: Resource): HTMLElement {
  const node = el("div", "page-heading"), text = el("div"); text.append(el("h1", "", title), el("p", "", description)); node.append(text);
  if (createResource) { const add = button(`+ ${t("newRecord")}`, "primary", () => openEditor(createResource)); add.disabled = loading || mutating; node.append(add); }
  return node;
}
function renderContent(): void {
  if (!isAdministrator()) return;
  for (const nav of document.querySelectorAll<HTMLButtonElement>("[data-view]")) { if (nav.dataset.view === view) nav.setAttribute("aria-current", "page"); else nav.removeAttribute("aria-current"); }
  moveNav();
  content.replaceChildren();
  if (view === "overview") renderOverview();
  else renderResource(view);
}
function renderOverview(): void {
  content.append(heading(t("overviewTitle"), t("overviewDescription")));
  if (loading) { content.append(el("p", "loading-panel", t("loading"))); return; }
  renderContentError();
  const metrics = el("div", "metric-grid");
  const stats: [AdminKey, Resource, number][] = [
    ["activeProducts", "products", summary.products],
    ["openOrders", "orders", summary.pendingOrders],
    ["activeUsers", "users", summary.users],
    ["pendingReviews", "reviews", summary.pendingReviews]
  ];
  const figures: [AdminKey, HTMLElement, number][] = [];
  for (const [label, resource, amount] of stats) { const node = button("", "metric", () => setView(resource)); const figure = el("strong"); node.append(el("span", "", t(label)), figure); metrics.append(node); figures.push([label, figure, amount]); }
  content.append(metrics); for (const [label, figure, amount] of figures) countTo(label, figure, amount, value => new Intl.NumberFormat(language).format(value));
  content.append( el("h2", "section-label", t("quickActions")));
  const actions = el("div", "quick-actions");
  for (const resource of ["products", "orders", "users", "reviews"] as const) { const keys: Record<Resource, AdminKey> = { products: "addProduct", orders: "addOrder", users: "addUser", reviews: "addReview" }; actions.append(button(`+ ${t(keys[resource])}`, "secondary", () => openEditor(resource))); }
  content.append(actions, el("p", "notice-strip", t("demoNotice")), el("h2", "section-label", t("recentOrders")));
  const recent = records.orders.filter(item => !item.archivedAt).slice(0, 5); content.append(tableFor("orders", recent));
  content.append(el("p", "info-bar", t("financialPrivacy")));
}
function renderContentError(): void {
  if (!contentError) return;
  const wrapper = el("div"), error = el("p", "error", t(contentError)); error.setAttribute("role", "alert"); wrapper.append(error, button(t("reload"), "secondary", () => { void loadRecords(); })); content.append(wrapper);
}
function renderResource(resource: Resource): void {
  const descriptions: Record<Resource, AdminKey> = { users: "usersDescription", products: "productsDescription", orders: "ordersDescription", reviews: "reviewsDescription" };
  content.append(heading(t(resource), t(descriptions[resource]), resource));
  const toolbar = el("div", "toolbar"), searchBox = el("label", "search-box"), searchInput = el("input"); searchInput.type = "search"; searchInput.placeholder = t("searchPlaceholder"); searchInput.setAttribute("aria-label", t("search")); searchInput.value = search;
  searchInput.addEventListener("input", () => { search = searchInput.value; refreshTable(resource); }); searchBox.append(searchInput);
  const archiveFilter = el("label", "check-filter"), checkbox = el("input"); checkbox.type = "checkbox"; checkbox.checked = includeArchived; checkbox.addEventListener("change", () => { includeArchived = checkbox.checked; refreshTable(resource); }); archiveFilter.append(checkbox, el("span", "", t("showArchived")));
  const refresh = button(t("reload"), "secondary", () => { void loadRecords(); }); refresh.disabled = loading || mutating;
  toolbar.append(searchBox, archiveFilter, refresh); content.append(toolbar); renderContentError();
  const target = el("div"); target.id = "resource-table"; content.append(target); refreshTable(resource);
  content.append(el("p", "list-note", `${t("bounded")} ${t("historyNote")}`));
  if (resource === "orders") content.append(el("p", "notice-strip", t("demoNotice")));
}
function refreshTable(resource: Resource): void {
  const target = document.querySelector("#resource-table"); if (!target) return;
  if (loading) { target.replaceChildren(el("p", "loading-panel", t("loading"))); return; }
  const rows = filtered(resource);
  flip(() => [...target.querySelectorAll<HTMLElement>("tr[data-record-id]")], row => row.dataset.recordId ?? "", () => { target.replaceChildren(tableFor(resource, rows)); });
}
function tableFor(resource: Resource, rows: Entity[]): HTMLElement {
  const shell = el("div", "table-shell");
  if (!rows.length) { shell.append(el("p", "empty-state", t(search.trim() ? "noMatches" : "noRecords"))); return shell; }
  const scroll = el("div", "table-scroll"), table = el("table"), head = el("thead"), headRow = el("tr"), body = el("tbody");
  const labels: Record<Resource, AdminKey[]> = { users: ["customerName", "phone", "role", "status", "actions"], products: ["product", "area", "finalPrice", "availability", "actions"], orders: ["orderId", "customerName", "total", "status", "paymentStatus", "actions"], reviews: ["product", "rating", "reviewText", "moderationStatus", "actions"] };
  table.setAttribute("aria-label", t(resource));
  for (const label of labels[resource]) { const th = el("th", "", t(label)); th.scope = "col"; headRow.append(th); } head.append(headRow);
  for (const record of rows) {
    const row = el("tr"); row.dataset.recordId = record.id;
    if (resource === "users") {
      const user = record as User; row.append(titleCell(`${user.firstName} ${user.lastName}`, user.email), cell(user.phone), cell(translatedStatus(user.role)), cell(badge(user.isActive ? "active" : "inactive", user.archivedAt)));
    } else if (resource === "products") {
      const product = record as Product, details = el("div", "product-cell");
      if (allowedImages.includes(product.imagePath)) { const image = el("img"); image.src = product.imagePath; image.alt = ""; image.loading = "lazy"; details.append(image); }
      const text = el("div"); text.append(el("span", "row-title", productName(product)), el("span", "row-sub", product.brand)); details.append(text);
      row.append(cell(details), cell(translatedStatus(product.area)), cell(money(product.priceMillimes ?? product.basePriceMillimes)), cell(badge(product.availability, product.archivedAt)));
    } else if (resource === "orders") {
      const order = record as Order; row.append(titleCell(shortId(order.id), `${order.items.reduce((sum, item) => sum + item.quantity, 0)} ${t("products")}`), titleCell(`${order.firstName} ${order.lastName}`, order.email), cell(money(order.totalMillimes)), cell(badge(order.status, order.archivedAt)), cell(badge(order.paymentStatus)));
    } else {
      const review = record as Review, product = records.products.find(item => item.id === review.productId), stars = el("span", "stars", `${"★".repeat(review.rating)}${"☆".repeat(5 - review.rating)}`); stars.setAttribute("aria-label", `${review.rating} / 5`);
      const reviewText = el("span", "row-sub", review.text.length > 80 ? `${review.text.slice(0, 80)}…` : review.text || "—"); reviewText.style.whiteSpace = "normal"; reviewText.style.minWidth = "180px"; reviewText.style.maxWidth = "260px";
      row.append(titleCell(product ? productName(product) : t("detailsUnavailable"), `${shortId(review.orderId)}${review.source === "staff_entered" ? ` · ${t("staffEntered")}` : ""}`), cell(stars), cell(reviewText), cell(badge(review.moderationStatus, review.archivedAt)));
    }
    const actionCell = el("td"), actions = el("div", "row-actions"), name = displayName(resource, record);
    if (resource === "orders" && !record.archivedAt) { const track = button(t("manageFulfillment"), "row-action", () => { void openFulfillment(record as Order); }); track.disabled = mutating; track.setAttribute("aria-label", `${t("manageFulfillment")} · ${shortId(record.id)}`); actions.append(track); }
    if (record.archivedAt) { const restore = button(t("restore"), "row-action", () => { void restoreRecord(resource, record); }); restore.setAttribute("aria-label", t("restoreLabel", { name })); restore.disabled = mutating; actions.append(restore); }
    else {
      const edit = button(t("edit"), "row-action", () => openEditor(resource, record)); edit.setAttribute("aria-label", t("editLabel", { name })); edit.disabled = mutating;
      const archive = button(t("archive"), "row-action archive", () => openArchive(resource, record)); archive.setAttribute("aria-label", t("deleteLabel", { name })); archive.disabled = mutating; actions.append(edit, archive);
    }
    actionCell.append(actions); row.append(actionCell); body.append(row);
  }
  table.append(head, body); scroll.append(table); shell.append(scroll);
  const footer = el("div", "table-caption"); footer.append(el("span", "", t("records", { count: rows.length }))); shell.append(footer); return shell;
}
function cell(value: string | Node): HTMLTableCellElement { const node = el("td"); if (typeof value === "string") node.textContent = value; else node.append(value); return node; }
function titleCell(title: string, sub: string): HTMLTableCellElement { const node = el("td"); node.append(el("span", "row-title", title), el("span", "row-sub", sub)); return node; }

function field(name: string, label: AdminKey, value = "", options: FieldOptions = {}): HTMLInputElement {
  const wrapper = el("div", `field${options.full ? " full" : ""}`), caption = el("label", "", t(label)), input = el("input");
  input.name = name; input.id = `field-${name}`; input.type = options.type ?? "text"; input.value = value; input.required = options.required ?? true;
  caption.htmlFor = input.id;
  if (input.required) { const mark = el("span", "required-mark", "*"); mark.setAttribute("aria-hidden", "true"); caption.append(mark); }
  if (options.maxLength !== undefined) input.maxLength = options.maxLength;
  if (options.min !== undefined) input.min = options.min; if (options.max !== undefined) input.max = options.max; if (options.step !== undefined) input.step = options.step;
  input.setAttribute("autocomplete", options.autocomplete ?? "off"); if (options.dir) input.dir = options.dir;
  wrapper.append(caption, input);
  if (options.hint) { const hint = el("p", "hint", t(options.hint)); hint.id = `${input.id}-hint`; wrapper.append(hint); input.setAttribute("aria-describedby", hint.id); }
  fields.append(wrapper); return input;
}
function select(name: string, label: AdminKey, value: string, options: [string, string][], full = false): HTMLSelectElement {
  const wrapper = el("div", `field${full ? " full" : ""}`), caption = el("label", "", t(label)), input = el("select"); input.name = name; input.id = `field-${name}`; caption.htmlFor = input.id;
  for (const [key, text] of options) { const option = el("option", "", text); option.value = key; input.append(option); } input.value = value; wrapper.append(caption, input); fields.append(wrapper); return input;
}
function check(name: string, label: AdminKey, checked: boolean): HTMLInputElement {
  const wrapper = el("label", "checkbox-field"), input = el("input"); input.type = "checkbox"; input.name = name; input.checked = checked; wrapper.append(input, el("span", "", t(label))); fields.append(wrapper); return input;
}
function formNote(key: AdminKey): void { fields.append(el("p", "form-note", t(key))); }
function section(key: AdminKey): void { fields.append(el("h3", "form-section", t(key))); }
function readOnly(label: AdminKey, value: string): void { const wrapper = el("div", "field"), caption = el("span", "", t(label)); caption.style.fontSize = "12px"; caption.style.fontWeight = "700"; wrapper.append(caption, el("div", "readonly-value", value)); fields.append(wrapper); }
function exactMillimes(value: string): number | null {
  const normalized = value.trim().replace(",", "."); if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(normalized)) return null;
  const [whole = "0", fraction = ""] = normalized.split("."); const amount = Number(whole) * 1000 + Number(fraction.padEnd(3, "0"));
  return Number.isSafeInteger(amount) && amount <= 10_000_000 ? amount : null;
}
function priceInput(amount: number): string { return `${Math.floor(amount / 1000)}.${String(amount % 1000).padStart(3, "0")}`; }
function openEditor(resource: Resource, record: Entity | null = null): void {
  if (loading || mutating || pendingFulfillment) return; editing = { resource, record }; buildEditor(resource, record); editor.showModal();
}
function buildEditor(resource: Resource, record: Entity | null): void {
  editorForm.reset(); fields.replaceChildren(); $("#editor-error").textContent = ""; $("#editor-title").textContent = t(record ? "editTitle" : "createTitle", { resource: t(resource) });
  $<HTMLButtonElement>("#editor-save").disabled = false;
  if (resource === "users") buildUser(record as User | null);
  else if (resource === "products") buildProduct(record as Product | null);
  else if (resource === "orders") buildOrder(record as Order | null);
  else buildReview(record as Review | null);
}
function contactFields(record: Partial<User | Order> = {}, deliveryRequired = true): void {
  field("firstName", "firstName", record.firstName ?? "", { maxLength: 100, autocomplete: "given-name" }); field("lastName", "lastName", record.lastName ?? "", { maxLength: 100, autocomplete: "family-name" });
  field("email", "email", record.email ?? "", { type: "email", maxLength: 254, autocomplete: "email", dir: "ltr" }); field("phone", "phone", record.phone ?? "", { type: "tel", required: deliveryRequired, maxLength: 40, autocomplete: "tel", dir: "ltr" });
  field("address", "address", record.address ?? "", { maxLength: 500, required: deliveryRequired, full: true, autocomplete: "street-address" }); field("city", "city", record.city ?? "", { maxLength: 100, required: deliveryRequired, autocomplete: "address-level2" });
}
function buildUser(user: User | null): void {
  contactFields(user ?? {}, false); select("role", "role", user?.role ?? "customer", [["customer", t("customer")], ["admin", t("admin")]]);
  const password = field("password", "password", "", { type: "password", maxLength: 128, required: false, full: true, autocomplete: "new-password", hint: user ? "passwordEditHint" : "passwordCreateHint" }); password.minLength = 14;
  const passwordHint = el("p", "form-note", t("passwordHint")); fields.append(passwordHint); check("isActive", "accountActive", user?.isActive ?? true);
  const role = $<HTMLSelectElement>("#field-role"); const updateRequired = (): void => { password.required = (!user || user.role !== "admin") && role.value === "admin"; }; role.addEventListener("change", updateRequired); updateRequired();
}
function buildProduct(product: Product | null): void {
  field("nameFr", "nameFr", product?.nameFr ?? "", { maxLength: 200, full: true, dir: "ltr" }); field("nameAr", "nameAr", product?.nameAr ?? "", { maxLength: 200, full: true, dir: "rtl" }); field("nameEn", "nameEn", product?.nameEn ?? "", { maxLength: 200, full: true, dir: "ltr" });
  field("brand", "brand", product?.brand ?? "", { maxLength: 120 }); select("area", "area", product?.area ?? "Face", ["Face", "Hair", "Skin", "Body", "Other"].map(value => [value, translatedStatus(value)]));
  field("type", "type", product?.type ?? "", { maxLength: 80 }); const price = field("basePrice", "basePrice", product ? priceInput(product.basePriceMillimes) : "", { maxLength: 12, dir: "ltr" }); price.inputMode = "decimal";
  const preview = el("div", "price-preview"), amount = el("strong"); preview.append(el("span", "", t("finalPrice")), amount); fields.append(preview);
  const updatePrice = (): void => { const value = exactMillimes(price.value); amount.textContent = value === null ? "—" : money(value); }; price.addEventListener("input", updatePrice); updatePrice(); formNote("priceRule");
  select("availability", "availability", product?.availability ?? "source_on_demand", ["source_on_demand", "preorder", "unavailable"].map(value => [value, translatedStatus(value)]));
  select("imagePath", "imagePath", product?.imagePath || "/assets/placeholder.svg", [["/assets/placeholder.svg", t("noImage")], ["/assets/cleanser.png", t("cleanserImage")], ["/assets/shampoo.png", t("shampooImage")], ["/assets/lotion.png", t("lotionImage")]]);
  field("leadTimeMinDays", "minDays", String(product?.leadTimeMinDays ?? 3), { type: "number", min: "0", max: "365", step: "1" }); field("leadTimeMaxDays", "maxDays", String(product?.leadTimeMaxDays ?? 5), { type: "number", min: "0", max: "365", step: "1" });
}
function buildOrder(order: Order | null): void {
  const customers = records.users.filter(user => user.role === "customer" && ((!user.archivedAt && user.isActive) || user.id === order?.customerId));
  const customer = select("customerId", "customerAccount", order?.customerId ?? "", [["", t("guest")], ...customers.map(user => [user.id, `${user.firstName} ${user.lastName} · ${user.email}`] as [string, string])], true);
  section("customerDetails"); contactFields(order ?? {});
  if (order?.accountPurchase || order?.fulfillmentTracked) customer.disabled = true;
  if (order && !["confirmed", "sourcing"].includes(order.status)) {
    customer.disabled = true;
    for (const key of ["firstName", "lastName", "email", "phone", "address", "city"]) $<HTMLInputElement>(`#field-${key}`).readOnly = true;
  }
  customer.addEventListener("change", () => { const user = records.users.find(item => item.id === customer.value); if (!user) return; for (const key of ["firstName", "lastName", "email", "phone", "address", "city"] as const) $<HTMLInputElement>(`#field-${key}`).value = user[key]; });
  section("orderItems"); const editableItems = !order || !order.accountPurchase && !order.fulfillmentTracked && ["confirmed", "sourcing"].includes(order.status);
  const lineItems = el("div", "line-items"); lineItems.id = "order-lines"; fields.append(lineItems);
  const products = records.products.filter(product => !product.archivedAt && product.availability !== "unavailable");
  if (editableItems) {
    if (!products.length) { formNote("noProducts"); $<HTMLButtonElement>("#editor-save").disabled = true; }
    for (const item of order?.items ?? [{ productId: products[0]?.id ?? "", quantity: 1 }]) addOrderLine(item.productId, item.quantity);
    const add = button(`+ ${t("addLine")}`, "secondary", () => { if (lineItems.querySelectorAll(".item-row").length < 50) addOrderLine(products[0]?.id ?? "", 1); }); add.id = "add-order-line"; add.disabled = !products.length; lineItems.append(add); formNote("orderEditingHint");
  } else {
    for (const item of order.items) lineItems.append(el("p", "readonly-value", `${item.productName} · ${item.quantity} × ${money(item.unitPriceMillimes)}`)); formNote(order.fulfillmentTracked ? "trackingReadOnly" : order.accountPurchase ? "accountOrderReadOnly" : "orderReadOnly");
  }
  buildOrderAmounts(order, editableItems, lineItems);
  if (order) {
    section("status"); const nextStatuses: Record<string, string[]> = { confirmed: ["confirmed", "sourcing", "packed", "cancelled"], sourcing: ["sourcing", "packed", "cancelled"], packed: ["packed", "shipped", "cancelled"], shipped: ["shipped", "out_for_delivery", "delivered"], out_for_delivery: ["out_for_delivery", "delivered"], delivered: ["delivered"], cancelled: ["cancelled"] };
    const status = select("status", "status", order.status, (nextStatuses[order.status] ?? [order.status]).map(value => [value, translatedStatus(value)])); readOnly("paymentStatus", translatedStatus(order.paymentStatus)); readOnly("paymentMethod", translatedStatus(order.paymentMethod));
    const exact = check("exactItemsSecured", "exactItemsSecured", order.exactItemsSecured), delivery = check("deliveryConfirmed", "deliveryConfirmed", order.deliveryConfirmed), payment = check("paymentConfirmed", "paymentConfirmed", order.paymentConfirmed);
    exact.disabled = !["confirmed", "sourcing"].includes(order.status);
    if (order.fulfillmentTracked) formNote("saveSourceFirst");
    const updateConfirmationAccess = (): void => { const canConfirmDelivery = status.value === "delivered" && order.status !== "delivered"; delivery.disabled = !canConfirmDelivery; payment.disabled = !canConfirmDelivery; if (!canConfirmDelivery) { delivery.checked = order.deliveryConfirmed; payment.checked = order.paymentConfirmed; } };
    status.addEventListener("change", updateConfirmationAccess); updateConfirmationAccess(); formNote("workflowHint");
  } else formNote("newOrderHint");
}
function buildOrderAmounts(order: Order | null, editableItems: boolean, lineItems: HTMLElement): void {
  const wrapper = el("div", "order-amounts"), heading = el("p", "form-note"), amounts = el("div"); wrapper.append(heading, amounts); fields.append(wrapper);
  const originalQuantities = new Map(order?.items.map(item => [item.productId, item.quantity]));
  const update = (): void => {
    const inputs = [...lineItems.querySelectorAll<HTMLElement>(".item-row")].map(row => ({
      productId: row.querySelector<HTMLSelectElement>(".line-product")!.value,
      quantity: Number(row.querySelector<HTMLInputElement>(".line-quantity")!.value)
    }));
    const unchanged = !!order && (!editableItems || inputs.length === originalQuantities.size && inputs.every(item => originalQuantities.get(item.productId) === item.quantity));
    const snapshotSubtotal = order?.subtotalMillimes ?? order?.items.reduce((sum, item) => sum + item.unitPriceMillimes * item.quantity, 0) ?? 0;
    const subtotal = unchanged ? snapshotSubtotal : inputs.reduce((sum, item) => {
      const product = records.products.find(value => value.id === item.productId);
      return sum + (product?.priceMillimes ?? product?.basePriceMillimes ?? 0) * item.quantity;
    }, 0);
    const discount = unchanged ? order?.discountMillimes ?? 0 : 0;
    const shipping = unchanged ? order?.shippingMillimes ?? Math.max(0, (order?.totalMillimes ?? 0) - subtotal + discount) : inputs.length ? subtotal >= 100_000 ? 0 : 8_000 : 0;
    heading.textContent = t(unchanged ? "orderPricing" : "estimatedOrderPricing");
    amounts.replaceChildren();
    for (const [key, value] of [["subtotal", subtotal], ["discount", discount], ["shipping", shipping], ["total", unchanged ? order!.totalMillimes : subtotal - discount + shipping]] as const) {
      const row = el("div", "order-amount-row"); row.append(el("span", "", t(key)), el("bdi", "", Number.isSafeInteger(value) && value >= 0 ? money(value) : "—")); amounts.append(row);
    }
  };
  lineItems.addEventListener("input", update); lineItems.addEventListener("change", update);
  lineItems.addEventListener("click", () => { queueMicrotask(update); }); update();
}
function addOrderLine(productId: string, quantity: number): void {
  const holder = $("#order-lines"), row = el("div", "item-row"), productField = el("div"), quantityField = el("div"), productSelect = el("select"), quantityInput = el("input"), uid = `item-${crypto.randomUUID()}`;
  productSelect.className = "line-product"; productSelect.id = `${uid}-product`; const productLabel = el("label", "", t("product")); productLabel.htmlFor = productSelect.id;
  const products = records.products.filter(product => !product.archivedAt && product.availability !== "unavailable" || product.id === productId);
  for (const product of products) { const option = el("option", "", `${productName(product)} · ${money(product.priceMillimes ?? product.basePriceMillimes)}`); option.value = product.id; productSelect.append(option); }
  if (!products.some(product => product.id === productId) && productId) { const old = records.products.find(product => product.id === productId), option = el("option", "", old ? productName(old) : t("detailsUnavailable")); option.value = productId; productSelect.append(option); }
  productSelect.value = productId; productSelect.required = true; productField.append(productLabel, productSelect);
  quantityInput.className = "line-quantity"; quantityInput.type = "number"; quantityInput.id = `${uid}-quantity`; quantityInput.min = "1"; quantityInput.max = "100"; quantityInput.step = "1"; quantityInput.value = String(quantity); quantityInput.required = true;
  const quantityLabel = el("label", "", t("quantity")); quantityLabel.htmlFor = quantityInput.id; quantityField.append(quantityLabel, quantityInput);
  const remove = button("×", "icon-button", () => row.remove()); remove.setAttribute("aria-label", t("removeLine")); row.append(productField, quantityField, remove);
  const add = holder.querySelector("#add-order-line"); if (add) holder.insertBefore(row, add); else holder.append(row);
}
function buildReview(review: Review | null): void {
  const eligibleOrders = records.orders.filter(order => !order.archivedAt && order.status === "delivered" && order.paymentStatus === "paid");
  if (review) { readOnly("orderId", review.orderId); const product = records.products.find(item => item.id === review.productId); readOnly("productId", product ? productName(product) : review.productId); formNote("editIdentityHint"); }
  else {
    const orderSelect = select("orderId", "orderId", eligibleOrders[0]?.id ?? "", eligibleOrders.map(order => [order.id, `${shortId(order.id)} · ${order.firstName} ${order.lastName}`]), true);
    const productSelect = select("productId", "productId", "", [], true);
    const updateProducts = (): void => { productSelect.replaceChildren(); const order = eligibleOrders.find(item => item.id === orderSelect.value); for (const item of order?.items ?? []) { const product = records.products.find(p => p.id === item.productId), option = el("option", "", product ? productName(product) : item.productName); option.value = item.productId; productSelect.append(option); } }; orderSelect.addEventListener("change", updateProducts); updateProducts();
    if (!eligibleOrders.length) { formNote("noEligibleOrders"); $<HTMLButtonElement>("#editor-save").disabled = true; } else formNote("reviewHint");
  }
  select("rating", "rating", String(review?.rating ?? 5), [1, 2, 3, 4, 5].map(value => [String(value), `${value} / 5`])); select("moderationStatus", "moderationStatus", review?.moderationStatus ?? "pending", ["pending", "published", "rejected"].map(value => [value, translatedStatus(value)]));
  const wrapper = el("div", "field full"), caption = el("label", "", t("reviewText")), text = el("textarea"); text.name = "text"; text.id = "field-text"; text.maxLength = 4000; text.value = review?.text ?? ""; caption.htmlFor = text.id; wrapper.append(caption, text); fields.append(wrapper);
}
function formValue(name: string): string { return String(new FormData(editorForm).get(name) ?? "").trim(); }
function passwordValue(): string { return String(new FormData(editorForm).get("password") ?? ""); }
function checked(name: string): boolean { return !!editorForm.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.checked; }
function contactPayload(): Record<string, string> { return Object.fromEntries(["firstName", "lastName", "phone", "email", "address", "city"].map(name => [name, formValue(name)])); }
function editorPayload(current: Editing): Record<string, unknown> {
  const { resource, record } = current;
  const version = record ? { version: record.version } : {};
  if (resource === "users") return { ...contactPayload(), ...version, role: formValue("role"), isActive: checked("isActive"), ...(passwordValue() ? { password: passwordValue() } : {}) };
  if (resource === "products") {
    const basePriceMillimes = exactMillimes(formValue("basePrice")); if (basePriceMillimes === null) throw new RequestError(400, "invalid_amount");
    return { ...version, nameFr: formValue("nameFr"), nameAr: formValue("nameAr"), nameEn: formValue("nameEn"), brand: formValue("brand"), area: formValue("area"), type: formValue("type"), basePriceMillimes, availability: formValue("availability"), leadTimeMinDays: Number(formValue("leadTimeMinDays")), leadTimeMaxDays: Number(formValue("leadTimeMaxDays")), imagePath: formValue("imagePath") };
  }
  if (resource === "orders") {
    const order = record as Order | null, payload: Record<string, unknown> = { ...contactPayload(), ...version, customerId: order && (order.accountPurchase || order.fulfillmentTracked || !["confirmed", "sourcing"].includes(order.status)) ? order.customerId : formValue("customerId") || null, status: order ? formValue("status") : "confirmed", paymentStatus: order?.paymentStatus ?? "pending", paymentMethod: order?.paymentMethod ?? "cash_on_delivery", exactItemsSecured: order ? checked("exactItemsSecured") : false, deliveryConfirmed: order ? checked("deliveryConfirmed") : false, paymentConfirmed: order ? checked("paymentConfirmed") : false };
    if (!order || !order.accountPurchase && !order.fulfillmentTracked && ["confirmed", "sourcing"].includes(order.status)) {
      const items = [...fields.querySelectorAll<HTMLElement>(".item-row")].map(row => ({ productId: row.querySelector<HTMLSelectElement>(".line-product")!.value, quantity: Number(row.querySelector<HTMLInputElement>(".line-quantity")!.value) }));
      if (!items.length || items.length > 50 || new Set(items.map(item => item.productId)).size !== items.length || items.some(item => !item.productId || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100)) throw new RequestError(400, "invalid_items"); payload.items = items;
    } else payload.items = order.items.map(item => ({ productId: item.productId, quantity: item.quantity }));
    return payload;
  }
  const review = record as Review | null;
  return { ...version, orderId: review?.orderId ?? formValue("orderId"), productId: review?.productId ?? formValue("productId"), rating: Number(formValue("rating")), text: formValue("text"), moderationStatus: formValue("moderationStatus") };
}
function setMutationBusy(busy: boolean): void {
  mutating = busy;
  for (const nav of document.querySelectorAll<HTMLButtonElement>("[data-view]")) nav.disabled = busy;
  $<HTMLSelectElement>("#admin-language").disabled = busy;
  $<HTMLButtonElement>("#logout").disabled = busy;
  for (const node of editorForm.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>("input,button,select,textarea")) {
    if (busy) { busyState.set(node, node.disabled); node.disabled = true; }
    else node.disabled = busyState.get(node) ?? false;
  }
  if (!busy) busyState.clear();
  $<HTMLButtonElement>("#editor-save").textContent = t(busy ? "saving" : "save"); $<HTMLButtonElement>("#archive-confirm").disabled = busy; $<HTMLButtonElement>("#archive-close").disabled = busy; $<HTMLButtonElement>("#archive-cancel").disabled = busy;
}
async function saveEditor(event: SubmitEvent): Promise<void> {
  event.preventDefault(); if (!editing || mutating || pendingFulfillment) return;
  $("#editor-error").textContent = ""; const current = editing;
  let payload: Record<string, unknown>;
  try { payload = editorPayload(current); } catch (error) { $("#editor-error").textContent = t(error instanceof RequestError && error.code === "invalid_amount" ? "invalidAmount" : "invalidItems"); return; }
  setMutationBusy(true);
  try {
    const suffix = current.record ? `/${encodeURIComponent(current.record.id)}` : "";
    await api<Entity>(`/${current.resource}${suffix}`, current.record ? "PUT" : "POST", payload);
    editor.close(); editing = null; fields.replaceChildren(); toast("saved"); await loadRecords();
  } catch (error) {
    if (error instanceof RequestError && error.status === 401) { session.authenticated = false; renderSession(); showError($("#login-error"), error); }
    else showError($("#editor-error"), error);
  } finally { setMutationBusy(false); renderContent(); }
}
function renderArchive(): void {
  if (!archiving?.record) return; $("#archive-name").textContent = displayName(archiving.resource, archiving.record); $("#archive-description").textContent = t(archiving.resource === "orders" ? "archiveOrderDescription" : "archiveDescription"); $("#archive-error").textContent = "";
}
function openArchive(resource: Resource, record: Entity): void { if (loading || mutating || pendingFulfillment) return; archiving = { resource, record }; renderArchive(); archiveDialog.showModal(); }
async function archiveRecord(event: SubmitEvent): Promise<void> {
  event.preventDefault(); if (!archiving?.record || mutating || pendingFulfillment) return; const current = archiving; setMutationBusy(true); $("#archive-error").textContent = "";
  try { await api(`/${current.resource}/${encodeURIComponent(current.record!.id)}?version=${current.record!.version}`, "DELETE"); archiveDialog.close(); archiving = null; toast("archivedSuccess"); await loadRecords(); }
  catch (error) { showError($("#archive-error"), error); }
  finally { setMutationBusy(false); renderContent(); }
}
async function restoreRecord(resource: Resource, record: Entity): Promise<void> {
  if (mutating || pendingFulfillment) return; mutating = true; renderContent();
  try { await api(`/${resource}/${encodeURIComponent(record.id)}/restore`, "POST", { version: record.version }); toast("restored"); await loadRecords(); }
  catch (error) { contentError = errorKey(error); }
  finally { mutating = false; renderContent(); }
}
function fulfillmentDate(value: string): string {
  const date = new Date(value); return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(language === "ar" ? "ar-TN" : language === "fr" ? "fr-TN" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tunis", hourCycle: "h23" }).format(date);
}
function fulfillmentField(form: HTMLFormElement, label: string, options: { type?: string; value?: string; min?: number; max?: number; required?: boolean; maxLength?: number; hint?: AdminKey } = {}): HTMLInputElement {
  const holder = el("div", "field"), caption = el("label", "", label), input = el("input"); input.id = `fulfillment-${crypto.randomUUID()}`; caption.htmlFor = input.id; input.type = options.type ?? "text"; input.value = options.value ?? ""; input.required = options.required ?? true; input.autocomplete = "off";
  if (options.min !== undefined) input.min = String(options.min); if (options.max !== undefined) input.max = String(options.max); if (options.type === "number") { input.step = "1"; input.inputMode = "numeric"; }
  if (options.maxLength !== undefined) input.maxLength = options.maxLength;
  holder.append(caption, input);
  if (options.hint) { const note = el("p", "hint", t(options.hint)); note.id = `${input.id}-hint`; input.setAttribute("aria-describedby", note.id); holder.append(note); }
  form.append(holder); return input;
}
function fulfillmentCheck(form: HTMLFormElement, label: AdminKey, checked = false): HTMLInputElement {
  const holder = el("label", "checkbox-field"), input = el("input"); input.type = "checkbox"; input.checked = checked; holder.append(input, el("span", "", t(label))); form.append(holder); return input;
}
function fulfillmentForm(): HTMLFormElement { const form = el("form", "fulfillment-form"); form.noValidate = true; return form; }
function formError(key: AdminKey): void { fulfillmentError = key; $("#fulfillment-error").textContent = t(key); $("#fulfillment-error").scrollIntoView({ block: "nearest" }); }
function validWhole(input: HTMLInputElement, min: number, max: number): boolean { return /^\d+$/.test(input.value.trim()) && Number.isSafeInteger(Number(input.value)) && Number(input.value) >= min && Number(input.value) <= max; }
async function openFulfillment(order: Order): Promise<void> {
  if (mutating || loading) return;
  if (pendingFulfillment && pendingFulfillment.orderId !== order.id) {
    const original = records.orders.find(item => item.id === pendingFulfillment!.orderId); if (original) order = original; else { contentError = "pendingOperation"; renderContent(); return; }
  }
  fulfillmentOrder = order; fulfillmentView = null; fulfillmentError = null; fulfillmentConflict = false; fulfillmentLoading = true; renderFulfillment(); if (!fulfillmentDialog.open) fulfillmentDialog.showModal();
  try {
    fulfillmentView = await api<FulfillmentView>(`/orders/${order.id}/fulfillment`);
    const fresh = await api<Order>(`/orders/${order.id}`); fulfillmentOrder = { ...fresh, fulfillmentTracked: true }; const index = records.orders.findIndex(item => item.id === fresh.id); if (index >= 0) records.orders[index] = fulfillmentOrder;
    if (pendingFulfillment) await resolveFulfillmentOperation();
  } catch (error) { fulfillmentError = errorKey(error); }
  finally { fulfillmentLoading = false; renderFulfillment(); renderContent(); }
}
function renderFulfillment(): void {
  if (!fulfillmentOrder) return;
  $("#fulfillment-title").textContent = t("fulfillmentTitle", { id: shortId(fulfillmentOrder.id) }); fulfillmentContent.replaceChildren(); $("#fulfillment-error").textContent = fulfillmentError ? t(fulfillmentError) : "";
  $<HTMLButtonElement>("#fulfillment-close").disabled = mutating; $<HTMLButtonElement>("#fulfillment-done").disabled = mutating; $<HTMLButtonElement>("#fulfillment-reload").disabled = mutating || fulfillmentLoading;
  if (pendingFulfillment) {
    const banner = el("div", "fulfillment-pending"); banner.setAttribute("role", "status"); banner.append(el("p", "", t("pendingOperation"))); const actions = el("div", "quick-actions"), verify = button(t("checkOperation"), "secondary", () => { void resolveFulfillmentOperation(); }); verify.disabled = mutating || fulfillmentLoading; actions.append(verify);
    if (frozenFulfillment) { const retry = button(t("retryExactOperation"), "primary", () => { void sendFrozenFulfillment(); }); retry.disabled = mutating || fulfillmentLoading; actions.append(retry); } banner.append(actions); fulfillmentContent.append(banner);
  }
  if (fulfillmentLoading) { fulfillmentContent.append(el("p", "loading-panel", t("loading"))); return; }
  const data = fulfillmentView; if (!data) return;
  const summary = el("dl", "fulfillment-summary");
  for (const [key, value] of [["acceptedOn", fulfillmentDate(data.acceptedAt)], ["sourceDeadline", fulfillmentDate(data.sourceDeadline)], ["originalOrderTotal", money(fulfillmentOrder.totalMillimes)], ["currentOrderAmount", money(data.currentTotalMillimes)], ["remainingToCollect", money(data.amountToCollectMillimes)], ["cancelledAmount", money(data.cancelledNetMillimes)], ["pendingReimbursements", money(data.refundPendingMillimes)], ["completedReimbursements", money(data.refundCompletedMillimes)]] as const) { const pair = el("div"); pair.append(el("dt", "", t(key)), el("dd", "", value)); summary.append(pair); }
  fulfillmentContent.append(summary);
  if (data.isSourceOverdue) fulfillmentContent.append(el("p", "notice-strip", t("sourceOverdue")));
  if (data.awaitingCustomerDecision) fulfillmentContent.append(el("p", "notice-strip", t("partialConsentPending")));
  else if (data.decisionState === "accepted" || data.decisionState === "cancelled") fulfillmentContent.append(el("p", "notice-strip", t(data.decisionState === "accepted" ? "consentAccepted" : "consentCancelled")));
  fulfillmentContent.append(el("p", "form-note", t("fulfillmentPolicyNote")));
  const cards = el("div", "fulfillment-lines"); for (const line of data.lines) cards.append(renderFulfillmentLine(line, data)); fulfillmentContent.append(cards);
  renderRefunds(data);
  const blocked = mutating || !!pendingFulfillment || fulfillmentConflict;
  for (const form of fulfillmentContent.querySelectorAll<HTMLFormElement>("form")) for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input,select,button")) if (blocked) control.disabled = true;
  fulfillmentContent.setAttribute("aria-busy", String(mutating));
}
function renderFulfillmentLine(line: FulfillmentLine, data: FulfillmentView): HTMLElement {
  const card = el("section", "fulfillment-line"), header = el("div", "fulfillment-line-heading"), heading = el("div"); heading.append(el("h3", "", line.productName), el("bdi", "row-sub", `${t("originalUnitPrice")} : ${money(line.unitPriceMillimes)}`)); header.append(heading, el("span", `badge ${line.sourceState === "secured" ? "good" : "attention"}`, t(line.sourceState === "secured" ? "sourceSecured" : line.sourceState === "unavailable" ? "sourceUnavailable" : "sourceSearching"))); card.append(header);
  const quantities = el("div", "fulfillment-quantities"); for (const [key, amount] of [["orderedQuantity", line.quantity], ["remainingQuantity", line.remainingQuantity], ["cancelledQuantity", line.cancelledQuantity]] as const) quantities.append(el("span", "", `${t(key)} : ${amount}`)); card.append(quantities, el("p", "form-note", `${t("netLineAmount")} : ${money(line.netMillimes)}`));
  const beforeShipment = ["confirmed", "sourcing", "packed"].includes(fulfillmentOrder!.status), canSource = ["confirmed", "sourcing"].includes(fulfillmentOrder!.status) && line.remainingQuantity > 0;
  if (canSource) {
    const form = fulfillmentForm(), holder = el("div", "field"), caption = el("label", "", t("status")), state = el("select"); state.id = `source-state-${crypto.randomUUID()}`; caption.htmlFor = state.id;
    for (const [value, key] of [["searching", "sourceSearching"], ["secured", "sourceSecured"], ["unavailable", "sourceUnavailable"]] as const) { const option = el("option", "", t(key)); option.value = value; state.append(option); } state.value = line.sourceState; holder.append(caption, state); form.append(holder);
    const secured = fulfillmentField(form, t("securedQuantity"), { type: "number", value: String(line.securedQuantity), min: 0, max: line.remainingQuantity }), exact = fulfillmentCheck(form, "exactItemVerified", line.exactItemVerified), supplier = fulfillmentField(form, t("supplierReference"), { value: line.supplierReference ?? "", required: false, maxLength: 80, hint: "supplierReferenceHint" });
    const submit = el("button", "secondary", t("updateSourcing")); submit.type = "submit"; form.append(submit);
    form.addEventListener("submit", event => { event.preventDefault(); if (!validWhole(secured, 0, line.remainingQuantity)) { formError("invalidQuantity"); return; } if (state.value === "secured" && (Number(secured.value) !== line.remainingQuantity || !exact.checked)) { formError("sourceConstraint"); return; } void mutateFulfillment(`/orders/${fulfillmentOrder!.id}/sourcing`, { expectedVersion: data.orderVersion, productId: line.productId, state: state.value, securedQuantity: Number(secured.value), exactItemVerified: exact.checked, supplierReference: supplier.value.trim() || null }, false); }); card.append(form);
  } else card.append(el("p", "form-note", `${t("securedQuantity")} : ${line.securedQuantity}${line.exactItemVerified ? ` · ${t("exactItemVerified")}` : ""}`));
  if (beforeShipment && line.sourceState === "unavailable" && line.remainingQuantity > line.securedQuantity) {
    const details = el("details", "fulfillment-cancel"), summary = el("summary", "", t("cancelUnavailable")), form = fulfillmentForm(), maximum = line.remainingQuantity - line.securedQuantity; details.append(summary, el("p", "form-note", t("cancellationNotice")));
    const quantity = fulfillmentField(form, t("cancellationQuantity", { max: maximum }), { type: "number", value: String(maximum), min: 1, max: maximum }), reason = fulfillmentField(form, t("cancellationReason"), { maxLength: 500 }); const submit = el("button", "secondary danger", t("cancelPieces")); submit.type = "submit"; form.append(submit);
    form.addEventListener("submit", event => { event.preventDefault(); if (!validWhole(quantity, 1, maximum)) { formError("invalidQuantity"); return; } if (!reason.value.trim()) { formError("invalidInput"); reason.focus(); return; } void mutateFulfillment(`/orders/${fulfillmentOrder!.id}/cancellations`, { expectedVersion: data.orderVersion, productId: line.productId, quantity: Number(quantity.value), reason: reason.value.trim() }, true); }); details.append(form); card.append(details);
  } else if (line.remainingQuantity > 0) card.append(el("p", "form-note", t("cancellationBlock")));
  return card;
}
function renderRefunds(data: FulfillmentView): void {
  const section = el("section", "fulfillment-refunds"); section.append(el("h3", "", t("refundsTitle")), el("p", "form-note", t("refundNotice")));
  if (!data.refunds.length) section.append(el("p", "form-note", t("noRefunds")));
  for (const refund of data.refunds) {
    const row = el("article", "fulfillment-refund"), head = el("div", "fulfillment-line-heading"); head.append(el("strong", "", money(refund.totalMillimes)), el("span", `badge ${refund.state === "completed" ? "good" : "attention"}`, t(refund.state === "completed" ? "refundCompleted" : "refundPending"))); row.append(head, el("p", "row-sub", fulfillmentDate(refund.createdAt)), el("p", "", refund.reason));
    for (const item of refund.items) { const line = data.lines.find(value => value.productId === item.productId); row.append(el("p", "form-note", `${line?.productName ?? item.productId} · ${item.quantity}`)); }
    if (refund.shippingMillimes > 0) row.append(el("p", "form-note", `${t("shipping")} : ${money(refund.shippingMillimes)}`));
    if (refund.state === "pending") {
      const form = fulfillmentForm(), reference = fulfillmentField(form, t("externalReference"), { maxLength: 80, hint: "externalReferenceHint" }), submit = el("button", "secondary", t("recordReimbursement")); submit.type = "submit"; form.append(submit);
      form.addEventListener("submit", event => { event.preventDefault(); if (!reference.value.trim()) { formError("reimbursementProofRequired"); reference.focus(); return; } void mutateFulfillment(`/orders/${fulfillmentOrder!.id}/refunds/${refund.id}/confirm`, { expectedVersion: data.orderVersion, externalReference: reference.value.trim() }, true); }); row.append(form);
    } else if (refund.externalReference) row.append(el("p", "form-note", `${t("externalReference")} : ${refund.externalReference}`)); section.append(row);
  }
  const refundable = data.lines.map(line => ({ line, maximum: line.remainingQuantity - data.refunds.reduce((sum, refund) => sum + refund.items.filter(item => item.productId === line.productId).reduce((count, item) => count + item.quantity, 0), 0) })).filter(item => item.maximum > 0);
  const paidDelivered = fulfillmentOrder!.status === "delivered" && fulfillmentOrder!.paymentConfirmed;
  if (paidDelivered && refundable.length) {
    const form = fulfillmentForm(); form.append(el("h4", "", t("requestRefund"))); const inputs = refundable.map(({ line, maximum }) => ({ line, maximum, input: fulfillmentField(form, `${line.productName} · ${t("refundQuantity", { max: maximum })}`, { type: "number", value: "0", min: 0, max: maximum }) }));
    const includeShipping = fulfillmentCheck(form, "includeRefundShipping"), reservedShipping = data.refunds.some(refund => refund.shippingMillimes > 0); includeShipping.disabled = reservedShipping || (fulfillmentOrder!.shippingMillimes ?? 0) <= 0;
    const reason = fulfillmentField(form, t("refundReason"), { maxLength: 500 }), submit = el("button", "primary", t("requestRefund")); submit.type = "submit"; form.append(submit);
    form.addEventListener("submit", event => { event.preventDefault(); if (inputs.some(({ input, maximum }) => !validWhole(input, 0, maximum))) { formError("invalidQuantity"); return; } const items = inputs.filter(({ input }) => Number(input.value) > 0).map(({ line, input }) => ({ productId: line.productId, quantity: Number(input.value) })); if (!items.length || !reason.value.trim()) { formError("invalidInput"); return; } void mutateFulfillment(`/orders/${fulfillmentOrder!.id}/refunds`, { expectedVersion: data.orderVersion, items, includeShipping: includeShipping.checked && !includeShipping.disabled, reason: reason.value.trim() }, true); }); section.append(form);
  } else section.append(el("p", "form-note", t("refundUnavailable")));
  fulfillmentContent.append(section);
}
function clearPendingFulfillment(): void { pendingFulfillment = null; frozenFulfillment = null; try { sessionStorage.removeItem(pendingFulfillmentStorage); } catch { /* A stale applied key is harmless and resolved on reload. */ } }
async function applyFulfillmentResult(data: FulfillmentView): Promise<void> {
  fulfillmentView = data; fulfillmentConflict = false; fulfillmentError = null;
  if (!fulfillmentOrder) return;
  const order = await api<Order>(`/orders/${fulfillmentOrder.id}`); fulfillmentOrder = { ...order, fulfillmentTracked: true }; const index = records.orders.findIndex(item => item.id === order.id); if (index >= 0) records.orders[index] = fulfillmentOrder;
}
async function mutateFulfillment(path: string, body: Record<string, unknown>, needsKey: boolean): Promise<void> {
  if (mutating || pendingFulfillment || fulfillmentConflict || !fulfillmentOrder) return;
  if (needsKey) {
    const operation: FrozenFulfillmentOperation = { key: crypto.randomUUID(), orderId: fulfillmentOrder.id, path, body };
    try { sessionStorage.setItem(pendingFulfillmentStorage, JSON.stringify({ key: operation.key, orderId: operation.orderId })); }
    catch { formError("storageRequired"); return; }
    pendingFulfillment = { key: operation.key, orderId: operation.orderId }; frozenFulfillment = operation; await sendFrozenFulfillment(); return;
  }
  setMutationBusy(true); fulfillmentError = null; renderFulfillment();
  try { const result = await api<FulfillmentView>(path, "POST", body); await applyFulfillmentResult(result); toast("saved"); }
  catch (error) { fulfillmentError = errorKey(error); fulfillmentConflict = true; }
  finally { setMutationBusy(false); renderFulfillment(); renderContent(); }
}
async function sendFrozenFulfillment(): Promise<void> {
  if (!frozenFulfillment || mutating) return; const operation = frozenFulfillment; setMutationBusy(true); fulfillmentError = null; renderFulfillment();
  try {
    const result = await api<FulfillmentView>(operation.path, "POST", operation.body, operation.key); clearPendingFulfillment(); await applyFulfillmentResult(result); toast("saved");
  } catch (error) {
    fulfillmentError = errorKey(error);
    if (error instanceof RequestError && error.status >= 400 && error.status < 500 && ![401, 429].includes(error.status)) { clearPendingFulfillment(); fulfillmentConflict = true; }
  } finally { setMutationBusy(false); renderFulfillment(); renderContent(); }
}
async function resolveFulfillmentOperation(): Promise<void> {
  if (!pendingFulfillment || mutating) return; const operation = pendingFulfillment; setMutationBusy(true); fulfillmentError = null; renderFulfillment();
  try {
    const result = await api<{ state: "applied" | "closed"; fulfillment?: FulfillmentView }>(`/orders/${operation.orderId}/operations/${operation.key}/resolve`, "POST");
    if (result.state === "applied" && result.fulfillment) { clearPendingFulfillment(); await applyFulfillmentResult(result.fulfillment); toast("saved"); }
    else if (result.state === "closed") { clearPendingFulfillment(); await openFulfillmentAfterResolution(operation.orderId); }
    else fulfillmentError = "operationStillUnknown";
  } catch (error) { fulfillmentError = errorKey(error); }
  finally { setMutationBusy(false); renderFulfillment(); renderContent(); }
}
async function openFulfillmentAfterResolution(id: string): Promise<void> {
  const result = await api<FulfillmentView>(`/orders/${id}/fulfillment`); await applyFulfillmentResult(result);
}
async function recoverFulfillment(): Promise<void> { if (pendingFulfillment && isAdministrator()) { const order = records.orders.find(item => item.id === pendingFulfillment!.orderId); if (order) await openFulfillment(order); else { contentError = "pendingOperation"; renderContent(); } } }
async function initialize(): Promise<void> {
  applyLanguage(); $<HTMLButtonElement>("#login-button").disabled = true;
  try { session = await api<Session>("/session"); renderSession(); if (isAdministrator()) { await loadRecords(); await recoverFulfillment(); } }
  catch (error) { showError($("#login-error"), error); }
  finally { $<HTMLButtonElement>("#login-button").disabled = false; }
}
$("#login-form").addEventListener("submit", async event => {
  event.preventDefault(); const loginButton = $<HTMLButtonElement>("#login-button"); if (loginButton.disabled) return;
  const password = $<HTMLInputElement>("#login-password"), email = $<HTMLInputElement>("#login-email"); loginButton.disabled = true; loginButton.textContent = t("signingIn"); $("#login-error").textContent = "";
  try { session = await api<Session>("/session"); await api("/login", "POST", { email: email.value.trim(), password: password.value }); password.value = ""; session = await api<Session>("/session"); renderSession(); if (isAdministrator()) { await loadRecords(); $("#content").querySelector<HTMLHeadingElement>("h1")?.setAttribute("tabindex", "-1"); $("#content").querySelector<HTMLHeadingElement>("h1")?.focus(); } }
  catch (error) { showError($("#login-error"), error); password.value = ""; password.focus(); }
  finally { loginButton.disabled = false; loginButton.textContent = t("signIn"); }
});
$("#logout").addEventListener("click", async () => {
  if (mutating) return; const logout = $<HTMLButtonElement>("#logout"); logout.disabled = true;
  try { await api("/logout", "POST"); session = await api<Session>("/session"); renderSession(); $("#login-error").textContent = ""; $<HTMLInputElement>("#login-password").value = ""; $("#login-email").focus(); }
  catch (error) { contentError = errorKey(error); renderContent(); }
  finally { logout.disabled = false; }
});
$<HTMLSelectElement>("#admin-language").addEventListener("change", event => {
  const value = (event.target as HTMLSelectElement).value; if (!isAdminLanguage(value) || mutating) { $<HTMLSelectElement>("#admin-language").value = language; return; }
  if (editor.open || archiveDialog.open) { editor.close(); archiveDialog.close(); editing = null; archiving = null; }
  fields.replaceChildren();
  language = value; try { localStorage.setItem("skinshop.language", language); } catch { /* Optional preference. */ } applyLanguage(); $("#login-error").textContent = session.authenticated && !isAdministrator() ? t("forbidden") : "";
});
for (const nav of document.querySelectorAll<HTMLButtonElement>("[data-view]")) nav.addEventListener("click", () => { if (!mutating) setView(nav.dataset.view as View); });
editorForm.addEventListener("submit", event => { void saveEditor(event); });
const closeEditor = (): void => { if (!mutating) { editor.close(); editing = null; fields.replaceChildren(); } };
$("#editor-close").addEventListener("click", closeEditor); $("#editor-cancel").addEventListener("click", closeEditor); editor.addEventListener("cancel", event => { if (mutating) event.preventDefault(); else { editing = null; fields.replaceChildren(); } });
$("#archive-form").addEventListener("submit", event => { void archiveRecord(event as SubmitEvent); });
const closeArchive = (): void => { if (!mutating) { archiveDialog.close(); archiving = null; } };
$("#archive-close").addEventListener("click", closeArchive); $("#archive-cancel").addEventListener("click", closeArchive); archiveDialog.addEventListener("cancel", event => { if (mutating) event.preventDefault(); else archiving = null; });
enableKeyboardPress();
animateDetails(fulfillmentContent, ".fulfillment-cancel");
void initialize();
const closeFulfillment = (): void => { if (!mutating) { fulfillmentDialog.close(); fulfillmentOrder = null; fulfillmentView = null; } };
$("#fulfillment-close").addEventListener("click", closeFulfillment); $("#fulfillment-done").addEventListener("click", closeFulfillment);
$("#fulfillment-reload").addEventListener("click", () => { if (pendingFulfillment) void resolveFulfillmentOperation(); else if (fulfillmentOrder) void openFulfillment(fulfillmentOrder); });
fulfillmentDialog.addEventListener("cancel", event => { if (mutating) event.preventDefault(); else { fulfillmentOrder = null; fulfillmentView = null; } });
