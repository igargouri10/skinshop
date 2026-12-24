import { direction, formatMoney, isLanguage, translate, type Language } from "./i18n.js";
import { enableKeyboardPress } from "./motion.js";
import { fulfillmentText as text, orderStatusText, renderFulfillment, type FulfillmentView } from "./fulfillment-view.js";

interface Receipt { orderId: string; status: string; paymentStatus: string; quote: { totalMillimes: number };
  items: { productName: string; quantity: number; unitPriceMillimes: number }[]; fulfillment: FulfillmentView; }
interface Pending { orderId: string; key: string; scope: "account" | "guest"; }
class RequestError extends Error { constructor(readonly status: number) { super("tracking_request"); } }
const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const form = $<HTMLFormElement>("#tracking-form"), input = $<HTMLInputElement>("#tracking-reference");
const languageSelect = $<HTMLSelectElement>("#tracking-language"), storageKey = "skinshop.customer.pending-decision";
let language: Language = "fr", scope: Pending["scope"] = "guest", busy = false, receipt: Receipt | null = null;
let pending: Pending | null = null, message: Parameters<typeof text>[1] | null = null;
try { const saved = localStorage.getItem("skinshop.language"); if (isLanguage(saved)) language = saved; } catch { /* Optional preference. */ }
try {
  const data = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as Pending | null;
  if (data && /^[a-zA-Z0-9_-]{1,80}$/.test(data.orderId) && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data.key) && data.key !== "00000000-0000-0000-0000-000000000000" && ["account", "guest"].includes(data.scope)) pending = data;
} catch { /* Invalid local data cannot authorize a request. */ }
const fragment = new URLSearchParams(location.hash.slice(1));
input.value = pending?.orderId ?? fragment.get("order") ?? "";
scope = pending?.scope ?? (fragment.get("scope") === "account" ? "account" : "guest");
function render(): void {
  document.documentElement.lang = language; document.documentElement.dir = direction(language); languageSelect.value = language;
  document.title = `SkinShop · ${text(language, "title")}`;
  $(".wordmark span").textContent = translate(language, "tagline"); $(".wordmark").setAttribute("aria-label", translate(language, "home"));
  for (const element of document.querySelectorAll<HTMLElement>("[data-track]")) element.textContent = text(language, element.dataset.track as Parameters<typeof text>[1]);
  $("#tracking-message").hidden = !message; $("#tracking-message").textContent = message ? text(language, message) : "";
  $("#tracking-recovery").hidden = !pending; $("#tracking-receipt").hidden = !receipt;
  input.disabled = busy || !!pending;
  $<HTMLSelectElement>("#tracking-scope").value = scope; $<HTMLSelectElement>("#tracking-scope").disabled = busy || !!pending;
  for (const button of document.querySelectorAll<HTMLButtonElement>("button")) button.disabled = busy || (!!pending && button.id !== "tracking-resolve");
  $("main").setAttribute("aria-busy", String(busy));
  if (!receipt) return;
  $("#tracking-status").textContent = `${text(language, "status")} : ${orderStatusText(language, receipt.status)} · ${text(language, "payment")} : ${orderStatusText(language, receipt.paymentStatus, true)}`;
  const original = $("#tracking-original"); original.replaceChildren();
  for (const item of receipt.items) {
    const row = document.createElement("p"); row.dir = "auto"; row.textContent = `${item.productName} · ${item.quantity} × ${formatMoney(item.unitPriceMillimes, language)}`; original.append(row);
  }
  const total = document.createElement("bdi"); total.dir = "ltr"; total.textContent = formatMoney(receipt.quote.totalMillimes, language); original.append(total);
  renderFulfillment($("#tracking-fulfillment"), receipt.fulfillment, language);
  $("#tracking-decisions").hidden = !receipt.fulfillment.awaitingCustomerDecision || !!pending;
}
async function request<T>(path: string, method = "GET", body?: unknown, key?: string): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method === "POST") {
    const sessionResponse = await fetch(`/api/${scope === "guest" ? "checkout" : "account"}/session`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!sessionResponse.ok) throw new RequestError(sessionResponse.status);
    const session = await sessionResponse.json() as { csrfToken: string; existingSession?: boolean; authenticated?: boolean; user?: { emailVerified: boolean } };
    if (scope === "guest" ? session.existingSession !== true : !session.authenticated || !session.user?.emailVerified) throw new RequestError(401);
    headers["X-CSRF-TOKEN"] = session.csrfToken; headers["Content-Type"] = "application/json";
    if (key) headers["Idempotency-Key"] = key;
  }
  const response = await fetch(`/api/${scope === "guest" ? "checkout" : "account"}${path}`, { method, credentials: "same-origin", cache: "no-store", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new RequestError(response.status);
  return await response.json() as T;
}
function errorMessage(error: unknown): Parameters<typeof text>[1] { return error instanceof RequestError && [401, 403, 404].includes(error.status) ? "missing" : "error"; }
async function load(): Promise<void> {
  if (busy || pending) return;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(input.value.trim())) { message = "invalid"; render(); return; }
  busy = true; message = "loading"; receipt = null; render();
  try {
    receipt = await request<Receipt>(`/orders/${encodeURIComponent(input.value.trim())}`); if (!receipt.fulfillment) throw new Error("missing_tracking");
    history.replaceState(null, "", `${location.pathname}#order=${encodeURIComponent(receipt.orderId)}&scope=${scope}`); message = null;
  }
  catch (error) { receipt = null; message = errorMessage(error); }
  finally { busy = false; render(); }
}
async function decide(decision: string): Promise<void> {
  if (busy || pending || !receipt?.fulfillment.awaitingCustomerDecision) return;
  const operation: Pending = { orderId: receipt.orderId, key: crypto.randomUUID(), scope };
  try { sessionStorage.setItem(storageKey, JSON.stringify(operation)); } catch { message = "storage"; render(); return; }
  pending = operation; busy = true; message = "loading"; render();
  try {
    receipt = await request<Receipt>(`/orders/${encodeURIComponent(operation.orderId)}/decision`, "POST", { expectedVersion: receipt.fulfillment.orderVersion, decision }, operation.key);
    clearPending(); message = "resolved";
  } catch (error) { message = errorMessage(error); }
  finally { busy = false; render(); }
}
function clearPending(): void { sessionStorage.removeItem(storageKey); pending = null; }
async function resolve(): Promise<void> {
  if (busy || !pending) return;
  const operation = pending; busy = true; message = "loading"; render();
  try {
    const result = await request<{ state: string }>(`/orders/${encodeURIComponent(operation.orderId)}/operations/${encodeURIComponent(operation.key)}/resolve`, "POST");
    if (result.state !== "applied" && result.state !== "closed") throw new Error("unknown_result");
    clearPending(); receipt = await request<Receipt>(`/orders/${encodeURIComponent(operation.orderId)}`); message = result.state === "closed" ? "conflict" : "resolved";
  } catch (error) { message = errorMessage(error); }
  finally { busy = false; render(); }
}
form.addEventListener("submit", event => { event.preventDefault(); void load(); });
$("#tracking-refresh").addEventListener("click", () => { void load(); });
$("#tracking-accept").addEventListener("click", () => { void decide("accept_remaining"); });
$("#tracking-decline").addEventListener("click", () => { void decide("cancel_remaining"); });
$("#tracking-resolve").addEventListener("click", () => { void resolve(); });
languageSelect.addEventListener("change", () => { if (!isLanguage(languageSelect.value)) return; language = languageSelect.value; try { localStorage.setItem("skinshop.language", language); } catch { /* Optional preference. */ } render(); });
$("#tracking-scope").addEventListener("change", event => { if (busy || pending) return; scope = (event.target as HTMLSelectElement).value === "account" ? "account" : "guest"; receipt = null; message = null; render(); });
window.addEventListener("beforeunload", event => { if (pending) { event.preventDefault(); event.returnValue = ""; } });
render(); if (pending) void resolve(); else if (input.value) void load();
enableKeyboardPress();
