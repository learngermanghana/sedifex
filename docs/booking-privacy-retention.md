# Booking privacy and retention

## Current rollout: preview only

Account > Data & privacy > Privacy & Data Management is a store-owner-only view. One callable, previewBookingPrivacy, reads no more than 101 documents per request, counts at most 100, and writes one audit entry with counts (no customer contact details or notes). It checks the current store owner on the server. No listeners, scheduler or cleanup jobs are introduced. Run manual previews monthly across all four sources. The audit history shows the last ten page scans.

Proposed rules: 90 days for optional notes; 365 days for booking contact data after closure (or a more recent edit). Require explicit closure timestamps, settled payment status and zero known outstanding balance. Active bookings, conflicting statuses, missing dates, unknown payments, disputes, customer change requests and hold flags stay protected. Counts represent document copies, not unique bookings. Legacy rows without storeId are excluded. A candidate is not an authorization to erase data.

The existing public policy correctly discloses no fixed automatic expiry. Do not change it to promise enforcement before the deletion system is implemented and verified.

## Customer requests

Verify identity and booking ownership before any export/correction/deletion. Existing data-transfer tools export workspace data, not a verified per-person response. Contact info@sedifex.com for assistance; record requests in the existing support workflow. Do not email unrelated customer data. No automatic erasure or new customer export endpoint is included.

## Validation and deployment

- Run functions build and npm test in functions (includes bookingPrivacyPolicy.test.js).
- Run web build, ChatGPT tool tests and the ChatGPT rules emulator suite, including order and audit isolation. Check existing booking/order dashboards and public checkout recovery after rules tightening.
- Deploy the callable and Firestore rules as well as the web app. Verify owner preview, outsider denial, bounded pagination, and audit count-only history with synthetic records.
- Check public privacy policy at sedifex.com/privacy and re-run submitted ChatGPT cases on desktop and mobile.
- Do not enable cleanup until canonical mirror reconciliation, customer identity/CRM links, notification outboxes, payment/dispute/legal holds, exports and external integrations are mapped. Design transaction/revision checks, idempotency, manual review and audit retention. Only then consider one bounded monthly job, with explicit authorization and retention-policy update. No existing customer information is erased in this release.
