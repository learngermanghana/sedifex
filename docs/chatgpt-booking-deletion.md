# Deleting a booking through Sedifex Business
The owner first asks ChatGPT to find the exact booking in their connected store and show a deletion preview. The preview gives its reference, customer name, appointment and saved payment status. It does not change the record. The owner must explicitly approve permanent deletion of that exact booking after reviewing the preview. Previews expire after ten minutes.

Only pending bookings without linked orders, checkout records, payment links or other payment evidence, and without reserved slots, are eligible. The action rechecks both booking copies and ownership inside the deletion transaction and keeps an idempotency receipt. It does not delete customer records, send any notification, issue a refund or change other bookings. Use the existing Sedifex workflow for blocked cases; do not substitute cancellation without asking.

After the server release, rescan the existing Sedifex Business app and reconnect the store-owner account with the new `merchant-bookings:delete` permission. For release verification use synthetic records only.
