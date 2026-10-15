# Platform localization — French, Arabic and English

Confirmed on **2026-10-08**: French is the primary/default language, with Arabic and English options for the **whole platform**. This closes the earlier language question; nationwide Tunisia coverage was subsequently confirmed on 2026-10-09, while carrier agreements and estimates remain to arrange. The confirmed scope is FR036/NFR017 in [requirements](02-requirements.md).

## Current slice and future scope

The current implementation covers the working web storefront, PostgreSQL catalog/quote API, guest COD checkout and separate staff admin interface. Delivery details, order review, confirmation, recovery and validation use French, Arabic and English messages, as do staff users/products/orders/reviews. Customer self-service accounts, customer-owned reviews/media, returns, notifications, guided assistant and native store apps remain future work; the language requirement applies when each journey is built. COD checkout does not implement online gateways or refunds.

| Surface | Required translated content | Current scope |
|---|---|---|
| Storefront | Navigation, search, filters, hero panels, product names/care/type labels, sourcing times, loading/empty/error states, bag, totals, quote validation, rewards explanation, accessible labels | Storefront localization slice |
| Checkout and accounts | Contact/address labels, validation, payment choices/status/return screens, order tracking, rewards, account/recovery/support messages | Guest COD details/review/confirmation/retry recovery implemented; accounts, rewards, hosted payment and cross-device order recovery remain future |
| Admin | Staff login/session, navigation, dashboard, user/product/order/review editors, search/archive/restore, fulfillment/coarse COD status, help and validation | Management pilot implemented; detailed procurement/refunds/returns remain future. Original contacts/review text/SKUs remain intact |
| Notifications | Order/cancellation/refund/return/service templates, secure guest-link text and optional app notifications | Future implementation with locale snapshot |
| Android/iOS | Same language choices and core journeys, persistent preference, native RTL and localized accessibility text | Future implementation and device/store tests |
| Guided assistant | Reviewed menus, concerns, answers, limitations, referrals and product explanations | Future implementation with approval per language |

Brand names, exact SKUs/GTINs, original scientific source metadata and customer-authored review/notes are preserved. No automatic translation of customer addresses or scientific claims is implied. The current generated packaging contains fictional labels; translated display names do not change those image assets.

## Locale contract

Use stable supported codes `fr`, `ar`, `en`. With no saved supported preference, start in French even if the browser prefers another language. Save an explicit choice under browser key `skinshop.language`; reject unsupported saved values and safely continue in French if storage is denied/unavailable. Language preference is separate from account identity and does not create a guest account.

Set document `<html lang>` to the chosen code and `dir="rtl"` only for Arabic. Translate page title/description, labels, placeholders, accessible names and dynamic messages as well as visible navigation. Use logical layout properties and explicit direction isolation for mixed identifiers, prices, email/phone data and brands. Arabic must be usable on desktop, mobile and with keyboard focus; changing only text strings is insufficient.

`web/i18n.ts` provides typed storefront message keys for all three languages and `web/app.ts` applies them. `web/admin-i18n.ts` and `web/admin.ts` provide staff login, navigation, editor, status, validation and archive/restore messages, using the same saved supported locale. Keys describe meaning rather than a particular English sentence. Parameterized strings handle counts and sourcing ranges. The API owns persisted French/Arabic/English product names and known care/type labels. Ordinary missing/invalid locale requests use French fallback. Translation coverage is checked during the typed build; current admin dynamic/browser verification must be recorded separately from historical storefront checks.

`GET /api/catalog?lang=fr|ar|en` returns localized product `name`, `areaLabel` and `typeLabel`; missing/unsupported locale falls back to French. Product IDs and canonical `area`/`type` filter values remain stable. Text search checks all three persisted names and known care/type labels and ignores accents, allowing a French query while viewing Arabic or English. Administrator product changes persist all three names and affect subsequent reads. Custom brand/type text retains the entered form; a richer localized category/type taxonomy is future work. At commercial scale, add reviewed translations, indexes/search strategy and pagination; the current 500-record query bound is not a production search-performance claim.

Quote and admin errors use stable codes translated by the corresponding frontend. Internal workflow enum values, audit metadata and concurrency versions remain locale-neutral. Customer/admin roles and archive/workflow protections are server checks, independent of language choice. Unknown failures use a localized general message rather than exposing backend diagnostic text. Public catalog caches must include the selected locale once caching is introduced.

## Money, state and persistence

Money remains integer **millimes** in API/database/domain arithmetic, with currency **TND**; language selection never changes prices, minimum rules, discount/reward calculations or provider amounts. Display uses `Intl.NumberFormat` regional conventions with exactly three decimals, Latin digits and an isolated `TND` amount in the initial storefront design. Stored dates/timestamps remain locale-neutral; future screens format them for the selected locale and approved timezone.

The current [separate-delivery pricing update](12-delivery-pricing.md) uses the same product prices in every language without the superseded 10.000 TND unit allowance. Catalog/bag/quote statements disclose 8.000 TND once per order and free delivery from 100.000 TND, with the after-discount threshold basis marked provisional in policy documents. Delivery is a distinct total line, not an included-product-price claim. The prototype's inability to place an order remains translated accurately.

Switching languages retains current exact item IDs, quantities, filter codes and quote values. Re-render the catalog/bag/errors/rewards view from state, and protect against stale requests after language changes just as after filter/cart edits. Browser persistence currently covers the language choice; a persistent cart/account preference is separate future work.

For future checkout, record the selected communication locale on the accepted order and relevant outbox/notification job. Later browser/profile changes must not silently rewrite already queued communications. Versioned translated templates use this snapshot. Future accounts may store a preferred locale while guests explicitly select theirs. Hosted payment-provider languages depend on the provider: pass the chosen supported locale where available and translate the app's own return/help screens.

## Proposed database and editorial extensions

The normalized `001` SQL draft and ER diagram remain unchanged. The current `002` management runtime stores three localized name fields in typed JSONB products rather than the proposed normalized translation relation. Future reviewed commerce migrations should add:

- `product_translations` keyed by product and supported locale, with name/description and publication/version data; category/care/type translations linked to stable codes.
- An account locale preference and order/notification locale snapshot.
- Versioned `content_translations` for help, legal policies, support and notification templates, with editorial approval and traceable published versions.
- Reviewed assistant node/option/answer and claim-explanation translations tied to approved source/claim versions. Original title/authors/journal/DOI/URL remain in the evidence source record.

Commercial/legal/scientific translations require an identified reviewer. Ordinary missing content may use clearly defined French fallback; unapproved assistant guidance must show a translated unavailable/referral state or explicitly offer an approved language. Do not silently machine-translate and publish an evidence-based claim. Withdrawing a source or claim invalidates every affected language variant.

## Verification and maintenance

Verification/recovery verified **2026-10-12**: five dictionary/display checks cover the standalone action page and account messages; 23 new API groups exercise French/Arabic/English local messages. Browser checks cover French restricted/verified profiles and generic recovery, French/English/Arabic reset fields and empty-password validation. Arabic RTL at 390px measured document width 375px and main client/scroll width 333px without overflow; the viewport was reset. External mail/provider delivery, reviewed commercial translations and complete password-entry/device/accessibility journeys remain future verification. [Milestone evidence](17-email-verification-password-recovery.md)

Account/quantity milestone verified **2026-10-10**: all four dictionary/display checks passed after strict TypeScript compilation. New product/cart quantity controls and their product-specific accessible names, account registration/login/errors, order history, wallet/ledger, optional reward selection and member checkout have French/Arabic/English messages. Browser checks exercised French signup/login/order/reward/cancellation, English wallet and Arabic RTL history; at 390px, document width was 390px and account dialog client/scroll width was 375px. Accepted product names in historical receipts retain their purchase snapshot; richer catalog translation snapshots remain part of the commerce migration. [Evidence and limits](16-customer-accounts-rewards-quantities.md)

Executed on 2026-10-08: TypeScript and .NET builds passed; 29 API/static-file checks and 3 translation/display checks passed. Browser verification covered all three language choices, French initial content, Arabic persistence after reload, multilingual search, filter/search/bag/quote preservation, localized minimum and successful quote messages, empty results, rewards and removal. Arabic uses a mirrored desktop layout and left-side bag drawer. At the 390px mobile viewport, all three languages fit a 375px document without horizontal page overflow. The full evidence and limits are in [the test report](05-testing.md).

Those are historical storefront localization results. Latest verification completed 2026-10-09 adds four storefront/admin dictionary checks, 37 public API checks, 62 admin integration check groups, synthetic legacy-order preservation and restart persistence. Earlier browser checks verified French staff content/editors, English management, Arabic names/mirrored layout, saved Arabic preference and all three languages at a 390px viewport without horizontal page overflow (375px document width). New separate-fee browser presentation needs its own evidence. Monetary data and customer-entered text remain unchanged across languages. Positive verified-review CRUD and role denial are tested through the API; full device/keyboard accessibility and future commercial-flow translations remain release work. [Detailed evidence](05-testing.md)

Screenshots are saved in `artifacts/storefront-french.png`, `artifacts/storefront-arabic.png`, `artifacts/storefront-french-mobile.png` and `artifacts/storefront-arabic-mobile.png`. Generated JavaScript modules are ignored and reproduced by `npm run build:web`. Run `npm run test:i18n` after compilation; it is also included in `scripts/verify.ps1`.

Denied/unsupported browser-storage behavior is implemented defensively but was not explicitly simulated in the browser. Full keyboard/accessibility/device coverage remains future verification. Current admin journeys need their own recorded checks; future checkout/notifications/mobile/guidance require order-language snapshots, template/cache isolation and approved content-path checks in all three languages.

Each later feature includes French/Arabic/English messages and relevant RTL checks in its acceptance criteria. Track untranslated keys/content and locale-specific defects per release. Content/evidence/policy changes update affected approved language versions, rather than allowing stale translations to remain published.

## Sourcing and refund milestone — 2026-10-12

[Milestone 18](18-sourcing-cancellations-refunds.md) adds per-item sourcing, a 48-calendar-hour staff flag, partial cancellation with retained delivery/minimum exception and protected customer agreement, paid external-reimbursement records, cumulative point adjustments and a signed negative wallet. Original accepted economics remain immutable. Customer reference alone grants no access. UUID/version/CSRF/ownership guards and atomic applied-or-closed recovery protect repeated operations. External money movement, customer return eligibility, notifications, carrier evidence and production capacity remain outside this local slice.