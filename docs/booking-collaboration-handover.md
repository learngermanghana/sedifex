# Booking collaboration review

## Repositories and existing systems

| Repository | Main revision audited | Existing role |
| --- | --- | --- |
| Sedifex | `6d3b5e6` (PR #1777) | Merchant bookings, availability, checkout, Paystack verification, expiring payment links, staff Quick Pay, customer portal, notifications and Apps Script sync |
| Sedifex Market | `a2a03d4` | Discovers services and routes customers to the business booking site |
| Sedifex Admin | `90fd98e` | Platform booking, checkout health and customer/store email diagnostics through booking mirrors |

This change is contained in Sedifex. Market and Admin can continue consuming the same booking and payment records.

## Changes

- The booking API, recovery links and customer portal share the deployed Quick Pay checkout implementation. Merchant destinations come from server-maintained routing. Booking checkout fails closed when routing is unavailable. Existing catalog pricing, conversion, commission and processing fee calculations run in that same implementation.
- A booking and slot reservation commit together before checkout. An optional client idempotency key recovers the same booking, including its reference. Checkout initialization failure leaves the booking available for recovery. A server-owned claim reserves a payment reference per booking. After an ambiguous provider response, Sedifex verifies that reference and only retries that same reference following an explicit provider not-found result.
- The signed webhook validates the amount and currency and updates the store booking and matching Admin mirror. On-demand verification uses Paystack's server API and the same reconciliation path.
- The Booking Control Centre uses bounded, on-demand page reads. Counts and filters apply to loaded records. It includes assignment, team notes, recent activity, payment verification and links to existing booking actions. The editor keeps the original reference, saves booking copies in one transaction and uses the configured server-side Apps Script sync.
- The customer portal sends eligible balances through the same expiring payment link. The hosted payment page shows outstanding amount and business contact information. Payment-return refresh is user initiated.
- Unpaid booking emails include the secure Sedifex link when the balance is eligible. The existing sender, triggers, per-store automation preferences and deduplication remain in use.
- Owners can check recent booking, routing, provider confirmation, email and Sheet sync status on demand. Diagnostics deliberately provide counts and state, without exposing keys, routing codes or customer details.
- The existing pay host serves `/book/{business-slug}`, using the published site, explicitly public paid slots and the shared capacity-aware booking API. Slot pricing comes from the stored data. The public response exposes only booking and payment fields needed by the customer.

## Integration examples

POST to `v1IntegrationBookings?storeId=YOUR_STORE_ID` with the existing server-side API key. Keep the same randomly generated key when repeating the same booking request after a response is lost.

```json
{
  "idempotencyKey": "77788f65-ec82-45df-924d-cb1882b431bf",
  "serviceId": "consultation",
  "slotId": "published-appointment",
  "customer": { "name": "Example Customer", "email": "customer@example.test" },
  "paymentAmount": 800,
  "attributes": { "currency": "GHS" },
  "initializePayment": true,
  "sourceChannel": "client_website"
}
```

A successful booking with failed checkout returns `ok: true`, the original `bookingId` and `reference`, `paymentInitializationStatus: "failed"`, and `paymentRecoveryRequired: true`. Use `recoveryUrl` when present. Show the saved reference and contact instructions when it is absent. A later response for the same key has `recovered: true`. A key reused with materially different booking details returns `409 idempotency-key-conflict`. A similar request without the same key can still return `429 duplicate-booking-submission`. Payment status and appointment status remain separate. Use existing integration status endpoints or verified booking state to confirm that funds actually arrived.

## Release verification

1. Review the draft. Verify Firestore rules and indexes in a staging project before deploying to production.
2. Deploy the included Firestore rules and indexes, updated Firebase Functions, and the existing Sedifex web build together. Wait for indexes to be ready before opening the new workspace.
3. Check a store with an active Paystack subaccount and a store with missing routing. Use authorized sandbox data to confirm split, fees, commission, foreign-currency conversion, duplicate submission, retry and verified mirror updates.
4. Verify two staff users, a linked branch owner and an unrelated store. Exercise assignment, internal notes, editor access, on-demand verification, and the existing Staff Quick Pay path.
5. Publish a test site's appointment. Open its public booking page and customer portal on mobile and desktop. Check one available and one full slot, expired links, cancellation and rescheduling requests.
6. Verify the existing email sender and configured Apps Script with a test mailbox. Check that the payment button opens the correct booking and a verified receipt is sent once. Exercise Sheet sync and diagnostics. No Apps Script code or trigger changes are required for this PR.

## Costs and follow-up

One callable provides collaboration, on-demand verification, and diagnostics. There are no added schedules, listeners, recurring services, Vercel projects or AI calls. Incremental usage is limited to booking and checkout guard records, existing payment link records, team activity writes, and bounded reads when the corresponding page or action is used.

Production checks still required include a verified sandbox checkout end to end, Firestore rules in the target project, real mailbox delivery and live mobile rendering. Storewide aggregates across multiple pages, structured branch reassignment, automatic capacity release on cancellation, and payment recovery for older provider sessions with no recoverable reference need follow-up. Existing public settings still carry configuration fields alongside published site data. Separating legacy sensitive settings into server-only documents requires a migration; avoid placing new credentials in publicly readable website settings.
