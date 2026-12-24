# Owner-booked appointments in ChatGPT

This pilot supports **existing scheduled Sedifex appointment slots in Ghana time**. It does not support standalone website availability windows (including a website whose appointments only use direct availability), ad hoc date/time, event tickets, public marketplace customer booking, quotes, or payment. Do not invent or create a slot to make a request fit this tool.

1. Connect as store owner; find the exact service in `list_services`, then use `list_owner_booking_slots`. A slot must already belong to that exact service and the service duration must match.
2. Use `preview_owner_booking` for the selected slot and the customer's name plus **one** contact method. Show the contact, service, duration, Ghana date/time, price and currency, and pending status before asking for explicit approval.
3. When the owner approves the preview, use `create_owner_booking` with the exact preview inputs, revision and one stable request ID. The preview expires after ten minutes. The server verifies ownership, service, price, actual slot and available capacity in a transaction. A success reserves one space and records a pending/unpaid appointment. It does not send the customer anything, create a checkout, or attach the merchant's identity to the guest. A separately approved confirmation or hosted payment can be handled in the dashboard.

## Safe rollout order

Keep `SEDIFEX_MCP_OWNER_BOOKING_ENABLED` unset or false until a release is approved. The MCP tools refuse this pilot workflow while disabled.

* Deploy and verify the Firebase booking automation changes **before** enabling the web/MCP action. Check the unpaid-booking create/fallback dispatch, booking update/reminder worker, customer identity/portal workers and booking sync worker. Only a matching server-only `chatgpt_owner_booking_records` marker can suppress automatic activity; the source string alone is insufficient. Verify the Firestore wildcard rule continues excluding `chatgpt_*` collections.
* Deploy the web/MCP code while the feature is disabled. With an authorized pilot and after verifying the Firebase prerequisite, enable the flag, refresh the app tool scan, and reconnect with the new `owner-bookings:create` scope. Read/preview uses `merchant-bookings:read`, but server ownership is required for all three tools.
* Verify the actual app against a designated synthetic account and existing test slot with no customer data, no charge and no outbound delivery. Verify reservation, capacity release, deduplication, and absence of any payment link or notification job. Keep the feature disabled if any worker deployment or verification is uncertain.
