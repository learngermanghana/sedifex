# Private student ID cards

An authorized direct store owner may open **Students → Private ID card** or use the exact authenticated route `/students/{studentDocumentId}/id-card` after selecting that owned workspace. No attachment, portrait, contact information, or access token is returned by the ChatGPT connector. Existing student registration images are untouched; new private portraits are separate and are not exposed by the Students collection or to Media Manager.

The Photos step accepts a local JPEG, PNG or WebP, then converts and resizes to a bounded JPEG in the browser. The separate Firebase-ID-token endpoint rechecks revocation, direct owner membership, exact student store and portrait structure on every request. One overwritten/removable photo per store/student (up to 220 KiB raw) is held in `chatgpt_student_private_cards/{storeId}/photos/{studentId}`, already denied to all Firestore client SDKs by the existing `chatgpt_.*` exclusion. The response has no cache, public URL, or download token. The private card renders school, name, code, optional course, and photo. The owner can print or save a PDF locally; nothing is sent or published. Locally saved copies remain the owner’s responsibility.

## Rollout stays off in this draft

1. Deploy and verify the separate tenant-scoped Students Firestore rules first; some legacy rules allowed cross-tenant student writes. Do not expose this endpoint against that legacy policy.
2. Verify a test store with an authorized, revocation-checked Firebase session, one unrelated tenant, and a staff session. Exercise upload, reload, remove and print with synthetic data only.
3. Only on explicit rollout approval enable server `SEDIFEX_PRIVATE_STUDENT_CARDS_ENABLED=true` and web build `VITE_SEDIFEX_PRIVATE_STUDENT_CARDS_ENABLED=true`. The first controls the endpoint and the second makes the link visible in Students. Do not enable either for this draft.
4. Ensure portrait deletion is included when deleting a student or an entire workspace. The existing dashboard has no student deletion action; for supported erasure, remove the private portrait first. An owner can also erase a portrait with an already-deleted student ID via the authenticated delete API. Keep a future automatic purge separate if necessary.

No production student data or credentials are needed to test the mock suite. The feature does not import an attachment directly from a chat.
