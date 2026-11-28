# Marketing Studio

Separate application, own D1 database and password sessions. Public /p/:id routes serve approved landing-page snapshots; the workspace and previews require login.

Hugging Face: token supplied through authenticated Settings form, tested before saving, AES-GCM encrypted in D1 using SETTINGS_KEY from runtime secrets. No tokens are returned by list endpoints. Chat receives campaign plans and aggregate lead counts, never contact PII. AI copy is always editable and requires review.

GHL: existing location private integration. contacts.write for opted-in lead upsert; adPublishing.readonly/write for Google/Meta reads and staged drafts. The app does NOT call ad publish/resume endpoints. Launch, currency, budget and ad-account verification remain in GHL. Google draft budget uses micros per upsert API documentation; verify rendered value before launch because other read APIs report account-currency values.

Landing pages: separately approved public snapshot; edits do not silently change published pages. Test-mode leads never call GHL. UTM values and gclid/fbclid captured with consent and retained in the inbox; campaign ID tag and source go to GHL. No platform conversion upload or pixel attribution is claimed. Duplicate daily inquiries are deduplicated, with IP rate limits and honeypot.

Ad staging: fixed GHL origin/location, Google Search full draft structure and Meta traffic campaign/adset/image ad. Geo IDs and Meta Page/image required. Each platform is atomically claimed before external writes. Uncertain/partial attempts cannot auto-retry. Inspect GHL before duplicating. Existing campaigns are read-only here with GHL management links. No spend/ROAS claims without reporting data.

Runtime secrets: LOGIN_USERNAME, LOGIN_SALT, LOGIN_PASSWORD_HASH, GHL_TOKEN, SETTINGS_KEY. Keep .dev.vars ignored.

## Grounding (November 26, 2026)
Advice and draft-copy generation share `marketing-grounding.mjs`: source-labeled owner facts, explicitly dated approximate roof pricing, unknown targeting/economics, and user-supplied planning context. Earlier assistant answers are not fed back as evidence. A second model call audits each candidate; rejected, malformed or unavailable audits fail closed to clarification (copy returns 422). Old stored answers remain visible with a warning, never silently rewritten. This is a model-based quality gate, not a factual guarantee; review remains required. No live pricing sheet, GHL customer communications, or ad-performance retrieval is claimed. Generation plus audit uses two inference calls.

## Campaign management and reporting (November 26, 2026)
- `marketing-ops.ts` implements persisted change requests, review, execution and activity records. Local draft edits work without ad access and reset campaign approval without changing a published landing page. Linked campaign reads require matching Lux location and GHL ID. Execution re-fetches the provider snapshot and rejects changed data. The request is claimed before sending; uncertainty is retained as `needs_check`, never automatically retried. Connecting an account does not execute queued requests.
- Google name/budget/single-ad creative edits use documented upsert fields. Budget writes are micros while reads are account currency. Google live pause/resume remains a manual handoff: no dedicated live-status endpoint was verified. Meta has explicit pause/resume; budget/creative edits support a single identified ad set/ad or campaign-level budget. Multi-target changes remain in GHL. Acknowledgement is distinguished from readback; upsert is not claimed as verified live publication. Daily budgets only; no implicit lifetime-to-daily conversion. Resume and budget changes require explicit spending confirmation. No new launch endpoint added.
- Reporting reads account or explicitly linked GHL campaign reports for a selected range, preserves dated last-success snapshots on failure, and exposes source/error state. Google micros converted once; ratios recalculated from sums. Meta overlapping action buckets are not summed as leads. Missing data and zero denominators return null. Unknown or different account currencies are not combined. API reporting requires connected accounts and remains unverified end-to-end until access is enabled.
- CSV imports require explicit source review, strict dates/headers/nonnegative values, unique daily campaign rows, and an explicit currency. Separate batch selection prevents double counting across imports. Exports neutralize spreadsheet formula cells. Archive/restore is reversible. Demo reports are generated only in memory, never saved or used as AI evidence.
- Captured inquiries have manually recorded stages and optional revenue. Test leads are excluded. Explicit mapping joins platform campaign IDs to local plans. Tracked revenue/ROAS is only available for a fully closed, currency-consistent lead cohort; this is not platform attribution or accounting revenue. Outcomes are not bookings and do not create GHL opportunities. Existing GHL contact sync remains separate.
- Last fetched GHL report summaries (range, scope, currency, fetch time) may be included in AI context. Imported/demo data are not passed as verified evidence. No continuous sync or ad conversion upload/pixel deployment is implied.
- Local QA covers authentication, same-origin protection, change approval/application, stale/duplicate/uncertain execution, CSV ratios/mapping/archive/restore, test-lead exclusion, and responsive UI interactions.

### API references
https://marketplace.gohighlevel.com/docs/ghl/ad-publishing/google-get-reporting/
https://marketplace.gohighlevel.com/docs/ghl/ad-publishing/fb-get-reporting/
https://marketplace.gohighlevel.com/docs/ghl/ad-publishing/google-upsert-campaign/
https://marketplace.gohighlevel.com/docs/ghl/ad-publishing/fb-upsert-campaign/
https://marketplace.gohighlevel.com/docs/ghl/ad-publishing/fb-pause-campaign/
https://marketplace.gohighlevel.com/docs/ghl/ad-publishing/fb-resume-campaign/
