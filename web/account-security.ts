import { enableKeyboardPress } from "./motion.js";
import { direction, isLanguage, translate, type Language, type TranslationKey } from "./i18n.js";

// Fragments are not sent to the server. Remove this one before any account API request.
const parameters = new URLSearchParams(window.location.hash.slice(1));
let actionToken = parameters.get("token") ?? "";
const action = parameters.get("action");
const linkLanguage = parameters.get("lang");
let language: Language = isLanguage(linkLanguage) ? linkLanguage : "fr";
let fragmentRemoved = false;
try { window.history.replaceState(null, "", window.location.pathname); fragmentRemoved = true; }
catch { actionToken = ""; }
parameters.delete("token");
const validAction = fragmentRemoved && /^(?:[A-Za-z0-9_-]{43})$/.test(actionToken) && (action === "verify-email" || action === "reset-password");
const main = document.querySelector<HTMLElement>("#account-action-main")!;
const form = document.querySelector<HTMLFormElement>("#reset-password-form")!;
const verifyButton = document.querySelector<HTMLButtonElement>("#confirm-email")!;
const resetButton = document.querySelector<HTMLButtonElement>("#reset-password-submit")!;
const languagePicker = document.querySelector<HTMLSelectElement>("#action-language")!;
const message = document.querySelector<HTMLElement>("#account-action-message")!;
let pending = false;
let finished = false;
let unusable = !validAction;
let uncertain = false;
let messageKey: TranslationKey | null = validAction ? null : "invalidAccountToken";
const t = (key: TranslationKey): string => translate(language, key);

function render(): void {
  document.documentElement.lang = language; document.documentElement.dir = direction(language);
  languagePicker.value = language;
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n]")) element.textContent = t(element.dataset.i18n as TranslationKey);
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n-aria]")) element.setAttribute("aria-label", t(element.dataset.i18nAria as TranslationKey));
  const verify = action === "verify-email";
  document.querySelector("#account-action-title")!.textContent = t(!validAction ? "accountActionTitle" : verify ? "verifyEmailTitle" : "resetPasswordTitle");
  document.querySelector("#account-action-description")!.textContent = t(!validAction ? "accountActionInvalidHint" : verify ? "verifyEmailDescription" : "resetPasswordDescription");
  document.querySelector<HTMLElement>("#verify-email-section")!.hidden = !validAction || !verify || finished || unusable;
  form.hidden = !validAction || verify || finished || unusable;
  verifyButton.disabled = pending; resetButton.disabled = pending;
  verifyButton.textContent = t(pending ? "verifyingEmail" : "confirmEmail");
  resetButton.textContent = t(pending ? "resettingPassword" : "resetPassword");
  for (const input of form.querySelectorAll<HTMLInputElement>("input")) input.disabled = pending;
  main.setAttribute("aria-busy", String(pending));
  message.textContent = messageKey ? t(messageKey) : ""; message.hidden = !messageKey;
  const next = document.querySelector<HTMLElement>("#account-action-next")!;
  next.hidden = !finished; next.textContent = finished ? t(verify ? "signInAfterVerification" : "signInAfterReset") : "";
  document.querySelector<HTMLElement>("#account-action-retry")!.hidden = !uncertain;
  document.querySelector<HTMLElement>("#account-action-security-hint")!.hidden = !validAction || finished || unusable;
}
function status(key: TranslationKey, focus = true): void { messageKey = key; render(); if (focus) message.focus(); }
languagePicker.addEventListener("change", () => { if (isLanguage(languagePicker.value)) { language = languagePicker.value; render(); } });

async function freshSession(signal?: AbortSignal): Promise<{ csrfToken: string }> {
  const response = await fetch("/api/account/session", { credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", signal });
  if (!response.ok) throw new Error("session_unavailable");
  const session = await response.json() as { csrfToken?: unknown };
  if (typeof session.csrfToken !== "string" || !session.csrfToken) throw new Error("invalid_session");
  return { csrfToken: session.csrfToken };
}
async function submit(password?: string, confirmPassword?: string): Promise<void> {
  if (pending || finished || unusable || !validAction) return;
  pending = true; messageKey = action === "verify-email" ? "verifyingEmail" : "resettingPassword"; render();
  const controller = new AbortController(); const timeout = window.setTimeout(() => { controller.abort(); }, 20_000);
  try {
    const session = await freshSession(controller.signal);
    const response = await fetch(`/api/account/${action}`, { method: "POST", credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer", signal: controller.signal,
      headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": session.csrfToken },
      body: JSON.stringify(action === "verify-email" ? { token: actionToken } : { token: actionToken, password, confirmPassword }) });
    const result = await response.json().catch(() => ({})) as { code?: string; verified?: boolean; reset?: boolean };
    if (response.ok && (action === "verify-email" ? result.verified === true : result.reset === true)) {
      finished = true; uncertain = false; actionToken = "";
      // Verification may refresh the current principal; password resets revoke sessions.
      await freshSession(controller.signal).catch(() => undefined);
      status(action === "verify-email" ? "emailVerifiedSuccess" : "passwordResetSuccess"); return;
    }
    if (result.code === "invalid_account_token") { unusable = true; actionToken = ""; status("invalidAccountToken"); return; }
    if (result.code === "account_identity_mismatch") { status("accountIdentityMismatch"); return; }
    if (result.code === "password_length") { status("passwordLength"); return; }
    if (result.code === "password_mismatch") { status("passwordMismatch"); return; }
    if (response.status === 429) { status("checkoutRateLimit"); return; }
    if (result.code === "invalid_csrf") { status("checkoutSecurityError"); return; }
    uncertain = true; status("accountActionError");
  } catch { uncertain = true; status("accountActionError"); }
  finally { window.clearTimeout(timeout); form.reset(); pending = false; render(); }
}
verifyButton.addEventListener("click", () => { void submit(); });
form.addEventListener("submit", event => {
  event.preventDefault(); if (pending || finished || unusable) return;
  const password = document.querySelector<HTMLInputElement>("#new-password")!.value;
  const confirmation = document.querySelector<HTMLInputElement>("#confirm-password")!.value;
  if (password.length < 14 || password.length > 128 || confirmation.length < 14 || confirmation.length > 128) { status("passwordLength"); return; }
  if (password !== confirmation) { status("passwordMismatch"); return; }
  void submit(password, confirmation);
});
window.addEventListener("pagehide", () => { actionToken = ""; form.reset(); if (!finished) { unusable = true; messageKey = "invalidAccountToken"; } });
window.addEventListener("pageshow", () => { render(); });
render();
enableKeyboardPress();
