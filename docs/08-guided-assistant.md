# Guided product assistant and evidence policy

Status: design for a later feature, not a trained model or released recommendation engine.

The requested interaction can begin as a deterministic decision tree: a customer selects buttons, the API follows an approved menu path and returns an approved response with suitable product links and sources. This is cheaper to test and maintain than training a model. A model can later help editors draft content or produce tightly constrained responses, but every published claim and citation still needs review.

## Confirmed languages

The assistant must offer French by default, Arabic and English, matching the platform's selected locale. The assistant remains a future feature; the current storefront language switch does not implement or train it. Localize each published menu option, answer, concern, limitation, referral message and product explanation, while keeping node/product/source identities stable. Preserve original scientific titles, authors, journal names, DOI and source URLs; translated explanations are not new evidence.

Tie each translated claim to its reviewed source and claim version, and require qualified review of every language before publication. Translation must not strengthen a claim, remove limitations or change referral boundaries. A missing approved language variant must show a localized unavailable-content/referral state or explicitly offer an approved language; it must not silently machine-translate and publish medical guidance. Language selection changes presentation without saving a symptom history. [Localization design](11-localization.md)

## User journey and evidence record

1. Select a topic such as hair or skincare from a controlled menu.
2. Select an approved concern or shopping goal; ask only necessary follow-up options.
3. Follow the reviewed path to guidance, a referral message, or an approved exact-product list.
4. Show the rationale, relevant evidence links, limitations and product sourcing time. Avoid diagnosis or guaranteed outcomes.

Store source title, authors/DOI or stable identifier, journal, year, URL, study type, relevant population/formulation, finding and limitations, quality assessment, conflicts, reviewer, approval/review date and retraction status. Citation count may be recorded with its source and observation date; no citation count has been measured for the project yet.

Do not make citation popularity an automatic quality rule. Select relevant systematic reviews, well-designed trials and authoritative clinical guidance; inspect methods, applicability and limitations. Evidence for an ingredient does not prove every product containing it works: concentration, formulation, outcome and population must match the claim. Research papers, rather than conference reputation alone, must support the specific advice.

## Example grounding sources, not published shopping recommendations

The American Academy of Dermatology explains that overlapping itchy/flaky scalp symptoms can have different causes. That supports a referral boundary rather than diagnosing from a menu selection. [Dry scalp conditions](https://www.aad.org/public/everyday-care/hair-scalp-care/scalp/dry-scalp-conditions)

Cochrane's review of topical antifungals for seborrhoeic dermatitis reports evidence limitations and a search through December 2014. It is a candidate evidence record that requires an update check and clinical review; it is not enough by itself to approve a current commercial product recommendation. [Cochrane review](https://www.cochrane.org/evidence/CD008138_antifungal-treatments-applied-skin-treat-seborrhoeic-dermatitis)

No demo product is linked to a treatment claim. The local prototype contains ordinary fictional product fixtures only. Before adding a dandruff-related flow, a qualified reviewer must approve which claims/products are appropriate in the Tunisian market and which selections should route to professional care.

## Publication and maintenance controls

Only active menu nodes with currently approved sources and product mappings can be published. A revoked/retracted source disables affected guidance until reviewed. Do not invent titles, DOI links, quotation text, citation counts or the presence of ingredients in a product. Persist the answer version so an editorial change can be audited.

Tests should cover every menu path, dead ends/cycles, inactive products, unavailable evidence, referral outcomes and answer/source consistency. If a language model is later added, verify it cannot introduce products or claims outside the approved response schema. Treat research text as data rather than executable instructions.

Run those path and evidence checks in French, Arabic and English. Verify that switching language preserves the selected menu path, withdrawn evidence blocks every translation, original source links remain valid, Arabic layout is readable and missing/unapproved translation variants cannot be published.

Avoid saving sensitive symptom histories for the initial feature. If future personalization needs such data, decide its purpose, consent, retention and access rules first. Source links above were checked on 2026-10-08; they are starting points for editorial review.
