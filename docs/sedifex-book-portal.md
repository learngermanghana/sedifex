# Sedifex Book launch

- Public host: `book.sedifex.com`; directory root and `/book/:slug` only. Existing `/book/:slug` links on other hosts remain valid.
- Preview on the existing web app at `/booking-directory`.
- The public directory reads at most 50 published website settings per request, returning only name, slug and validated logo. Search runs locally. No new service, schedule, listener or database collection.
- A business may have no available appointments. The existing catalog checks public, open, positive-price GHS/USD slots. The booking page selects service, then slot, then customer details; existing reservation, idempotency and checkout logic remains authoritative.
- This first version supports published paid slots only. Free bookings, deposits and pay-later must be implemented via explicit merchant payment policy and server-side validation before enabling them.
- No production deploy or DNS change is included. Deploy updated Firebase Functions first, verify directory response and tests, build existing Vercel web project manually, attach the custom subdomain to the same project and verify DNS/TLS. Do not create a new Vercel project or re-enable automatic deployment.
- Verify mobile/desktop, search, private/draft exclusion, unavailable and full slots, booking recovery, verified Paystack payment, existing merchant/admin mirror, email notifications and old pay host routes. Directory currently lists published websites even if they have no bookable slots; review which stores are published before launch.
