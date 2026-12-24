# Storefront design — Ulta Beauty reference

The user requested an Ulta Beauty-inspired app design on 2026-10-08. The working web prototype now uses that visual direction. The reference is [Ulta Beauty's storefront](https://www.ulta.com/), inspected in the browser on that date: white navigation, orange identity, category navigation, pink promotional panels, rounded black buttons and product photography. These patterns are adapted to the existing SkinShop catalog and confirmed Tunisia/TND context.

## Implemented direction

- Orange SkinShop wordmark; white header with prominent search, category navigation and a live bag count.
- Pink beauty collection panel and peach planned-rewards panel, with black rounded actions.
- Desktop filter sidebar and three-column product grid. Mobile stacks the collection panels, places filters above products and uses two product columns.
- Original images for the existing fictional cleanser, shampoo and lotion. Product cards keep actual fixture prices and disclosed sourcing delays; no invented ratings, sales or stock claims.
- A native modal shopping bag drawer with item images, subtotal, remove controls, existing quote calculation, keyboard Escape support and background focus isolation.
- A rewards information modal describing the confirmed optional 100-point redemption. It is explicitly a planned account feature; the prototype does not apply rewards or accept orders.

Main palette: white `#ffffff`, text `#191919`, orange `#cc4e10`, collection pink `#f8c4d4`, rewards peach `#fae8d8`, neutral separators `#e5e3e0`. Use clear sans-serif type, generous product image space, visible keyboard focus and 44px primary controls. Category navigation scrolls horizontally on small screens. Reduced motion preferences are respected.

## Language design update

The user subsequently confirmed French as the primary/default language, Arabic and English for the whole platform. The storefront keeps this visual direction and adds a visible language selector, translated static/dynamic content and catalog labels, persisted browser preference, localized TND display and Arabic RTL. The no-preference entry view is French. Brand/packaging names and exact product identifiers keep their original form; fictional product display names are localized. Language switching must retain bag quantities, filters and quotes without changing business rules. [Localization record](11-localization.md) separates the current storefront from the future admin, checkout, notification, mobile and guided-assistant work. Localization verification is tracked separately in the test report; the earlier design screenshots below document the preceding English-only design update.

Source files: `web/app.ts`, `web/i18n.ts`, `src/SkinShop.Api/wwwroot/index.html`, `src/SkinShop.Api/wwwroot/styles.css`. The earlier visual update did not change server rules or SQL; the subsequent localization update adds localized API catalog presentation while preserving business rules and the SQL draft. The storefront remains a local prototype.

## Image assets and prompt set

Created with the **built-in ImageGen tool**, using the imagegen skill in product-mockup mode. Each asset is a 1254×1254 PNG. The prompts requested a single centered photorealistic studio product, a white background, realistic soft shadows, minimal readable fictional labels, no extra props, no real brands, no Ulta branding and no treatment claims.

| Saved file | Product-specific prompt |
|---|---|
| `src/SkinShop.Api/wwwroot/assets/cleanser.png` | Ivory squeeze tube with black cap and terracotta/orange label accent. Label: Demo Botanics, Gentle Face Cleanser. |
| `src/SkinShop.Api/wwwroot/assets/shampoo.png` | Translucent dark amber shampoo bottle with black pump and simple ivory label. Label: Demo Care, Everyday Hair Shampoo. |
| `src/SkinShop.Api/wwwroot/assets/lotion.png` | Pale blush/ivory cylindrical lotion bottle with orange cap. Label: Demo Care, Body Lotion. |

These are illustrative packaging assets, not images of real merchandise. Replace them with verified SKU photography before operating the commercial catalog. Production image optimization is future work.

## Verification

Strict TypeScript compilation and the existing API smoke checks are rerun for this update. Browser verification covers header search, clearing filters, category navigation, bag count/open/close, minimum rejection, a valid quote, removal and the rewards information dialog. Desktop and 390px mobile layouts are inspected; the temporary viewport override is reset afterward. Screenshot evidence is saved in `artifacts/ulta-inspired-storefront.png` and `artifacts/ulta-inspired-mobile.png`.

## Interaction motion

`web/motion.ts` holds the shared motion helpers (press, counters, tab indicator, FLIP lists, directional steps, drag to reorder, pointer light) for the storefront and the admin; `web/list-order.ts` holds the pure ordering rules. Motion starts from the position on screen, mirrors in Arabic, and is removed under `prefers-reduced-motion`. The bag's display order is separate from the bag itself: quotes and orders are built from the original bag, so rearranging lines never changes a request or an amount. Run `npm run test:motion` after `npm run build:web`.
