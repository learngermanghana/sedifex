# Store-wide appointment defaults on Sedifex Book
Bookable direct services on Sedifex Book use a 9:00 AM–8:00 PM Ghana-time window (30-minute slots) when hours have not been set. The last default start is 7:30 PM. Saved store hours and service-specific hours override the fallback. Explicit no-appointment items, quotes, courses, and fixed events retain their existing behavior. The store owner can opt out in Bookings → Settings → Online booking availability, without editing individual services.

The native Sedifex Book picker and booking write use the same strict overlap check. A customer can choose an available slot and go through the existing Paystack checkout without waiting for staff. The appointment stays in Needs review until the business confirms it; payment status is tracked separately. The paid checkout reference and recovery flow are unchanged. Other website connections and their flags are not modified.

Run the backend, rules and web checks before deployment. This change does not modify any live store settings or existing bookings.

The backend leaves the new default OFF unless `SEDIFEX_BOOK_DEFAULT_APPOINTMENTS_ENABLED=true`. Verify the web release before setting this Firebase Functions environment variable and deploying the booking function with it. Merging or deploying the backend alone does not activate this change.
