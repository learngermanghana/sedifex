# Standard Sedifex booking for websites

## Start here: use Sedifex Book for completion

For new website integrations, let customers browse on your site and complete booking through your workspace's **View booking page** link in Sedifex. This is the no-key option. It works for sites built on any platform, and keeps the final service, time, price, customer details and payment on Sedifex. Use the preview module below only when the site needs to show availability itself. There is no automatic migration or update to existing sites.

1. Select the correct workspace in Sedifex. In **Upcoming events**, check the **Public booking directory** and copy **View booking page**. A hidden or ineligible workspace may have no available booking page. Publishing a website isn't required if the workspace otherwise has an eligible public listing.
2. In **Items → Edit service**, publish appropriate services on **Sedifex Book**. Website visibility and Sedifex Book visibility are separate. For scheduled sessions, create an eligible future public slot with date, time, capacity, price and currency. For recurring drop-in times, set hours in **Bookings → Settings**.
3. Verify the link as a signed-out visitor. If you use Automatic and the workspace has neither a published site, an eligible future slot nor an eligible direct service, the page can be unavailable. Enabling the directory alone does not create offers.
4. Add your hosted link to the website only after checking the right workspace and what customers will see. Keep any existing request-only form intentionally separate and clearly labelled **Request a preferred time**.

| Offering | Website should say | What Sedifex does |
|---|---|---|
| Scheduled slot | Show only slots from the public catalog. Keep the exact slot ID and provider price/currency; display timestamps in Ghana time (Africa/Accra) like hosted Book. | Hosted Book submits the selected public slot to the existing capacity transaction. A competitor may claim it first; only an accepted booking represents a claim. Checkout still needs payment confirmation. |
| Direct service with appointments | Fetch available times for that exact service ID and date. Show Ghana time from the response. With no returned choices, show **No available times**. | Hosted Book validates hours again. Enable **Prevent overlapping online bookings for the same service** in Bookings → Settings if overlap checks are required; published hours alone do not reserve a time. |
| Direct service without times | Show the service without a time picker. | Hosted Book handles booking and applicable payment. |
| Quote or legacy inquiry | Say **Request a quote** or **Request a preferred time**. Do not label it a confirmed slot. | Quote, review and payment depend on the business's existing workflow. Time requests from legacy forms are not a live availability check. |

Do not turn a booking hold, checkout initiation, or browser return into proof of payment. Use Sedifex's verified payment status. Preserve prices and currency from the catalog; don't calculate exchange rates or fees in the starter. Manual events may have a slot ID but no service product ID; never match slot or service IDs by display name.

## Optional read-only availability preview on the custom site

Copy [`examples/sedifex-book.mjs`](examples/sedifex-book.mjs) into the website and configure its **exact** Sedifex store ID. It uses the same public Firebase endpoint used by Sedifex Book and does not need a private key. It performs only GETs and sends neither credentials nor personal information. The generated Book link goes only to the fixed HTTPS Sedifex Book host. It does not send an untrusted return URL or redirect to an API-supplied URL.

```html
<a id="sedifex-book" hidden>Continue in Sedifex Book</a>
<p id="booking-status" role="status"></p>
<script type="module">
  import { createSedifexBook } from './sedifex-book.mjs'
  const book = createSedifexBook({ storeId: 'YOUR_EXACT_WORKSPACE_ID' })
  const link = document.querySelector('#sedifex-book')
  const status = document.querySelector('#booking-status')
  try {
    const catalog = await book.getCatalog()
    if (catalog.state === 'empty') status.textContent = 'No online offers are listed right now.'
    else {
      link.href = book.bookUrl
      link.hidden = false
      status.textContent = 'Choose your service and review the final details in Sedifex Book.'
    }
  } catch (error) {
    status.textContent = error.code === 'not-published' ? 'Online booking is not available here.' : 'Could not check online booking. Please try again later.'
  }
</script>
```

After rendering `catalog.services` on your own site, call `book.getAppointmentTimes(selection.serviceId, selectedDate)` only for a `live-appointment` selection. Render an empty list as empty. With rapid selection changes, abort the previous fetch or ignore its response. This availability snapshot does not preselect a slot in hosted Book; customers review and select again there. The existing endpoint can cache times for up to 60 seconds. Avoid polling or hard-coded fallback time lists.

## Live appointments inside an existing custom booking form

Use this option only for direct appointment services. Scheduled event slots keep their existing capacity and checkout integration. Quotes and preferred-time inquiries stay labelled as requests, never confirmed appointments.

**On date selection**, request `GET /v1IntegrationBookings?publicAppointments=1&storeId=YOUR_STORE_ID&serviceId=EXACT_SERVICE_ID&date=YYYY-MM-DD`. Use the selected service's exact Sedifex ID, not its display name. Render only the returned `times` in **Africa/Accra (Ghana time, UTC)**. If no times are returned, disable appointment submission and show “No available times.” Do not show preferred-time placeholders as live availability. Abort superseded requests or ignore their responses; do not poll.

- **A service publicly bookable on Sedifex Book:** The existing public browser module can call the endpoint without a key.
- **A service not listed on Sedifex Book:** Call your own same-origin website backend. Configure its exact store ID and **that store's Website API key** in server environment variables only. The backend sends the key in `x-api-key`. Never put it in client code, frontend environment variables, a URL, or a browser response. The authenticated endpoint accepts eligible same-store direct services even when they aren't listed on Sedifex Book. It does not make draft, disabled, archived, cross-store or scheduled-slot services eligible. Only enable the proxy for services your website already sells; the website itself should check service eligibility and rate-limit access rather than proxy arbitrary requests.
- **Cache:** Don't poll. For date changes and conflict recovery, use a fresh read rather than a local cached copy. This server adapter uses no-store; return `Cache-Control: private, no-store` from your own availability route. Any optional intermediary cache must live at most 60 seconds. Sedifex itself can retain a read for up to 60 seconds, so refresh is not a reservation.

Use [the server-only appointment adapter](examples/sedifex-website-appointments.server.mjs) from your existing backend routes. On submit, send the exact `serviceId`, `bookingDate`, and `bookingTime` through the existing website integration `POST /v1IntegrationBookings?storeId=YOUR_STORE_ID`. Preserve existing server-side pricing, checkout routing, and validated customer fields. Do not forward client overrides of those fields or the workspace. Keep one idempotency key across retries when the outcome is uncertain; issue a new key for the genuinely new selection.

```js
// Inside the existing SERVER booking handler only (not a browser import).
import { createWebsiteAppointments } from './sedifex-website-appointments.server.mjs'
const appointments = createWebsiteAppointments()
// GET: validate that serviceId is offered on this site before querying.
const availability = await appointments.getAppointmentTimes(serviceId, selectedDate)
// POST: trustedBookingPayload comes from your existing validation and pricing logic.
const result = await appointments.submitAppointment(
  { serviceId, bookingDate: selectedDate, bookingTime: selectedTime, idempotencyKey },
  trustedBookingPayload,
)
// Your existing handler maps results to sanitized client output and handles safe checkout links.
```

If Sedifex replies **HTTP 409 `appointment-unavailable`**, return HTTP 409 to your form, clear the time, show “That time is no longer available,” and let the customer reselect. The adapter refreshes once and removes the rejected time from that response even if upstream caching still included it. Do not resubmit or replace the selection automatically. Other failures stay failures, not confirmation.

In Sedifex **Bookings → Settings**, enable **Apply availability to connected website bookings** to make the existing authenticated POST enforce the selected hours. Enable **Prevent overlapping online bookings for the same service** when the business needs the transaction to reject competing reservations. Without enforcement, displaying live times does not make an authenticated website POST reject times outside those hours. Without overlap protection, hours validation alone does not reserve a timeslot. Save and verify those choices per workspace before adopting the live flow.

Existing integrations with a server API key can keep using the [custom booking and checkout guide](client-website-service-booking-checkout-guide.md). For that path, the store's **Apply availability to connected website bookings** setting can reject an invalid submitted time, but does not replace a static time picker. See the API guide before building a fully custom booking submission. The example above deliberately has no custom POST, redirects, credentials, or customer form.

Run the offline fixtures with `node --test docs/examples/sedifex-book.test.mjs docs/examples/sedifex-website-appointments.test.mjs`. Before a site opts in, verify one actual public catalog and an example future appointment date without booking. Do not test real checkout without the workspace owner's go-ahead.

## Optional: only show online bookings after full payment

A store owner can enable **Bookings → Settings → Only show online bookings after full payment**. It is off unless the owner opts in. It applies prospectively to new paid direct-service requests created through Sedifex Book or the website bookings API. Manual bookings, existing bookings, free services, quotes and bookings against explicit event slots keep their existing behavior.

- The website backend must submit the saved service price/currency, valid customer email, and a stable idempotency key for each checkout attempt. Treat `requiresPaymentBeforeBooking: true` as a prompt to continue to the returned `checkoutUrl` (or the secure recovery link), not as a booking confirmation. Do not accept customer-provided price, payment status or fulfillment overrides.
- A selected appointment is held for up to 30 minutes. Without verified payment, it stays out of Bookings, booking and payment reports, exports and totals, and sends no booking alert. Sedifex retains the attempt internally for payment reconciliation. Holds expire through availability checks, without background polling or cleanup jobs. For an expired checkout or HTTP 409 `appointment-unavailable`, refresh times and create a new key only after a fresh selection. If the customer was charged, do not ask them to pay again.
- Sedifex opens the booking for review and queues one paid-booking alert per recipient after verifying the full saved price against the matching Paystack checkout. The payment does not confirm the appointment. A payment received after the hold was released is still recorded; the store must arrange another time, not charge the customer again. An already-open Paystack tab may still accept a late payment.
- Before enabling on an existing website, verify that it handles the checkout response, recovery, an expired hold/409, and the return to a payment receipt. Keep existing Paystack routing and payout settings unchanged.
