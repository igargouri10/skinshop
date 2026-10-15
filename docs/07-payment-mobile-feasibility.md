# Payment and mobile feasibility

Status: research baseline; provider and app-store approval remain launch dependencies. Initial sources checked **2026-10-08**; advanced Flouci preauthorization/capture and legal-policy sources added **2026-10-09**. Public documentation confirms product capabilities, not this shop's merchant eligibility or signed commercial terms.

## Recommended payment starting point

Launch with cash on delivery (COD) and **one approved local hosted payment provider**, after sandbox validation and merchant onboarding. Flouci is a candidate; a Tunisian bank's e-commerce acquiring service or La Poste's MPGS offer is another candidate. Keep a payment-provider interface so a second approved provider can be added later. This is a recommendation, not a claim that a merchant contract has been approved.

Visa and Mastercard are card networks; accepting them requires an acquiring/payment-provider arrangement. Attijari bank explicitly advertises online acceptance of national and international Visa/Mastercard cards. Its public product page does not establish this shop's pricing, API access or onboarding approval. [Attijari E-payment](https://www.attijaribank.com.tn/fr/grande-entreprise-et-pme/cartes-et-offres-packagees/attijari-e-payment)

| Option | Verified public capability | Decision for this project |
| --- | --- | --- |
| COD | La Poste's e-commerce pack lists cash collection at delivery. | Suitable first method if the delivery contract defines collection, remittance, refusal and reconciliation. |
| Flouci | Hosted redirect checkout; API initiation and verification; methods depend on merchant activation. | Evaluate in sandbox, then activate only after merchant approval and acceptance tests. |
| D17 | Official service supports payments to affiliated merchants using QR codes. | Keep as requested future capability; obtain the applicable merchant integration agreement and documentation. |
| Bank/Poste card acquiring | Official bank offer lists Visa/Mastercard; Poste lists MPGS for national/international bank and postal cards. | Compare approved commercial offers and integration manuals. |
| Stripe | Tunisia is absent from Stripe's supported merchant-country list; TND is absent from its published card presentment-currency list. | Do not assume a Tunisia-based merchant can use standard Stripe or charge in TND. |

The Stripe findings refer to merchant eligibility and currency support, not whether a Tunisian customer can use a card with an eligible foreign merchant. Creating a foreign legal entity is a separate business/legal decision, not an integration workaround to assume. [Stripe global availability](https://stripe.com/global), [Stripe supported currencies](https://docs.stripe.com/currencies)

La Poste's public pack combines logistics, COD, MPGS and D17-related payment services. This does not prove a generally available D17 web API, callback signature protocol, sandbox or automatic refund API; obtain those details from the provider. [La Poste e-commerce pack](https://www.poste.tn/index_service.php?code_menu=9&code_sous_menu=13), [D17 official site](https://d17.tn/)

## Flouci findings and unresolved questions

The current Generate Payment endpoint returns a hosted checkout link and payment ID; its amount is expressed in millimes and `accept_card` enables a card option. Payment Steps explains that available methods depend on merchant activation. Store all TND amounts as integer millimes; do not use floating-point money. [Generate Payment](https://docs.flouci.com/api-reference/generate-transaction), [Payment Steps](https://docs.flouci.com/getting-started/payment-step)

The authenticated Verify Payment endpoint returns status, paid amount and merchant tracking reference. Flouci recommends verification after a webhook and cautions against repeated rapid polling. A browser redirect alone is insufficient evidence of payment. [Verify Payment](https://docs.flouci.com/api-reference/verify-transaction)

Refund Payment is documented as an exclusive feature for completed payments in an eligible refundable state. The published request contains a payment ID, without a partial-refund amount field. Confirm feature activation, eligible methods, partial refunds, time limits, costs and completion confirmation before promising automatic refunds to customers. The public page is not a guarantee that every payment can be refunded. [Refund Payment](https://docs.flouci.com/api-reference/refund-payment)

Flouci's advanced flow documents preauthorization and full or partial capture; the uncaptured remainder is released. This supports evaluating authorization before sourcing and capture after the available items are agreed, if enabled for this merchant and the authorization window covers the sourcing period. It does not establish partial refunds of an already captured payment. COD first, then approved hosted checkout, with a secure payment-link alternative after sourcing if preauthorization is unavailable, are proposals detailed in [business policy decisions](14-business-policy-decisions.md). [Initiate preauthorization](https://docs.flouci.com/api-reference/advanced-payment-flow/initiate-pre-authorization), [Confirm payment](https://docs.flouci.com/api-reference/advanced-payment-flow/confirm-payment)

Production access requires approved business verification, and the private token belongs only in backend code. [Create an Account](https://docs.flouci.com/getting-started/create-an-account), [Go Live](https://docs.flouci.com/essentials/production)

The reviewed public payment pages do not specify a webhook signature-verification algorithm. Ask Flouci for the current signed-callback/authentication specification and retry semantics. Until confirmed, treat a callback as a notification to query the authenticated verification endpoint, never as authoritative payment proof. Validate the expected payment ID, amount, reference and successful status, rate-limit notifications and process each confirmed payment once. Do not invent a signature header or claim unsupported signing guarantees.

## Payment integration requirements

These are project design requirements to validate against the chosen provider:

1. The backend calculates the payable amount from public catalog product prices, quantities and approved discounts. The current policy adds 8.000 TND separately once per order, with delivery free from 100.000 TND; the threshold basis is provisionally merchandise after discounts. The 10.000 TND minimum is checked after discounts excluding delivery. It creates an order and payment attempt with a unique internal reference. [Pricing policy](12-delivery-pricing.md)
2. The backend creates the provider session using server credentials. The customer enters payment details on the provider's hosted page.
3. After a callback or browser return, the backend verifies payment through the provider API, validates the expected reference and amount, and commits the result atomically. It deduplicates repeated notifications and schedules bounded reconciliation for unresolved attempts.
4. Order fulfillment, payment and refund states remain separate. Cancellation triggers a refund workflow for a captured online payment; it does not instantly mean a refund succeeded. COD cancellation must not create an online refund for money never collected.
5. Admins can see payment method, transaction reference, amount and status. They cannot overwrite a provider-confirmed payment as successful. COD needs explicit delivery/collection evidence and later carrier-remittance reconciliation.
6. Because goods are sourced after order placement, verify whether the provider supports suitable authorization/capture timing. Otherwise disclose sourcing lead times and implement cancellation/refund handling. Do not promise authorization holds last long enough without checking the contract.

The shop must not collect or store full card numbers, CVV, PINs, wallet PINs or banking passwords. Keep provider references and only approved masked metadata when needed. Exclude sensitive fields from logs, analytics, support messages and backups. PCI SSC explicitly prohibits CVV retention after authorization, even encrypted. A hosted payment page reduces card-data exposure but does not remove the shop's security responsibilities. [PCI SSC card-verification-code FAQ](https://www.pcisecuritystandards.org/faqs/are-merchants-allowed-to-request-card-verification-codes-values-from-cardholders/)

Before enabling real online payments, resolve merchant eligibility, TND settlement, supported cards/wallets, fees, payout terms, callback authentication, dispute handling, full/partial refunds and support escalation. Verify success, failure, expiration, duplicate notifications, amount mismatch, abandoned checkout, cancellation and refund failure in sandbox and perform an approved small live transaction during release validation.

## Web, Android and iOS delivery

Recommended sequence: responsive TypeScript web shop first, optional installable PWA, then **React Native with Expo and TypeScript** for Android/iOS, using the same authenticated backend API. Share API types, validation and reusable domain rules; expect separate mobile UI work and device testing. Expo officially supports TypeScript and provides store-ready builds. [Expo TypeScript](https://docs.expo.dev/guides/typescript/), [Expo build setup](https://docs.expo.dev/build/setup/)

French is the confirmed default and Arabic/English are required in both store apps as well as the web/admin platform. Share message keys, supported locale codes and stable API contracts; provide a persistent in-app language selector, localized catalog/errors/status/help, and Arabic RTL device layouts. Mobile preference storage and native RTL behavior need device-specific implementation/testing rather than copying browser storage code. Store listings/screenshots should represent the supported languages. Request the selected language from hosted payment providers where supported and localize the app's return/error screens; provider-owned language availability is an integration dependency. [Localization design](11-localization.md)

A PWA is a web delivery option, not automatic publication to Google Play or the Apple App Store. Browser installation and offline capabilities require their own implementation and device validation. Cache public catalog assets carefully; never cache payment/account responses, and revalidate price/availability at checkout. [Expo PWA guide](https://docs.expo.dev/guides/progressive-web-apps/)

Expo can build and submit signed Android/iOS binaries. Developer accounts, signing credentials, store listings, screenshots, privacy disclosures, testing and store review are additional release work. Submitting an iOS build to TestFlight does not automatically release it to the App Store. Native publishing is therefore a separate delivery phase, not a checkbox in web deployment. [Expo store submission](https://docs.expo.dev/deploy/submit-to-app-stores/)

This shop sells physical products: Apple guideline 3.1.3(e) requires payment methods other than its digital In-App Purchase system; Google Play's Payments policy excludes physical goods from Play Billing. Use the approved external merchant checkout in the app. These policies do not themselves approve a particular Tunisian payment provider. [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/), [Google Play Payments policy](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en)

Apple guideline 4.2 requires sufficient app functionality beyond a repackaged website. Review media also require user-generated-content moderation controls under guideline 1.2. Plan product browsing, order tracking, optional notifications, useful mobile navigation, reporting and administrative moderation; app approval remains subject to review. [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)

## Decisions still requiring business input

- Merchant legal registration and settlement account; provider contract to pursue first.
- Whether online payment occurs before procurement or after stock availability is confirmed.
- Courier COD collection/remittance process and delivery proof.
- Android/iOS priority, mobile budget and delivery coverage within the confirmed Tunisia launch market. French default with Arabic and English is confirmed.

These decisions do not block planning, requirements, schema design or a local non-payment prototype. They do block enabling unsupported real payment methods and promising unverified settlement/refund behavior.
