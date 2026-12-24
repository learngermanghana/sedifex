# Publish an existing service from ChatGPT

The owner first calls `preview_service_publication`, selecting website and Sedifex Book visibility separately. They review the exact service name, price, currency, duration, and both visibility choices before approving `publish_service`. The preview expires after ten minutes and can only be used once. If details need changing, go to **Items → Edit service**, then generate a fresh preview.

The write tool needs the separate `services:publish` OAuth scope. Existing draft-write consent does not grant it. After release, rescan the integration's MCP tools, add the new scope to the app configuration if needed, and reconnect under the owner account. Check the scope is advertised and consented in the production OAuth flow before relying on it.

The update writes the canonical Items record only. It preserves pricing, converted values, descriptions, images, stock, schedules, and appointments; it does not force the marketplace projection, storefront or third-party integrations to refresh. The result verifies the saved Items settings, not the external website's live state. Shop verification/public-listing eligibility is required, and complex or inconsistent records must be corrected in Items. Ordinary legacy and new direct-service drafts with canonical pricing remain supported.

Preview state is in the server-only `chatgpt_service_publication_previews` collection. Expiry is enforced by the server regardless of storage cleanup. Configure Firestore TTL on `expiresAt` before production release to remove abandoned previews; successful publication deletes the preview transactionally.
