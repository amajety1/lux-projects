# Lux Projects — coding handoff

Updated December 1, 2026. The Yelp app source matches production version 34, source commit `883d3d30d929d329c02107ec7a7cf7ea961efb5e`, except for the public-package exclusions listed below. Social and Marketing Studio source is included alongside it.

## Current automation state — paused December 1

The owner requested a pause while another coding agent simplifies the integration. Both automatic reply Zaps were turned **off** and their off states were observed in Zapier:

- `387021230` — Lux Yelp AI — Customer Replies (published version 7).
- `387737711` — Lux Yelp AI — New Leads (previously recorded published version 2).

The separate inbox sync and human-reply workflows were left enabled. Turning the automatic Zaps off does not establish that previously running jobs were canceled; no jobs were replayed or tested during this change.

**The simplified replacement has not been published.** The editor did not persist the attempted adapter-field edit. No backend implementation or deployment was changed. The existing backend uses `POST /api/agent-run` with separate `prepare`, `authorize`, and `finish` operations; `respond` is not currently implemented.

Requested next change: keep Zapier as transport only. Forward the Yelp event and lead details to one authenticated backend operation, forward only the backend-authorized reply to Yelp, then report the actual Yelp delivery result to the backend. Move preparation and pre-send authorization into that single backend operation while retaining duplicate prevention, human ownership holds, and delivery state. Keep the workflows off until the owner authorizes activation. Preserve the existing separate manual-reply and inbox-sync paths.

## Start here

Work in `apps/lux-yelp-dashboard`. Use Node 22.13+ and npm. Run `npm ci`, `npx tsc --noEmit --incremental false`, and `node --test tests/*.test.mjs`. The focused chat checks are `node --test tests/chat-messages.test.mjs tests/inbox-navigation.test.mjs`. Run `npm run dev` for a local preview; integration routes also require isolated Cloudflare D1 bindings and runtime secrets. Do not use production credentials for local tests.

The inbox is a plain HTML/JavaScript view, not a React component. Edit `lib/inbox.html`, then regenerate `lib/inbox-html.ts` as `export default <JSON-encoded HTML string>;`. The generated module is what the server actually serves. Keep both files in sync.

## Main files

- `lib/inbox.html`: customer list, chat selection, transcript, timestamps, reply composer, AI draft controls, review and feedback panel.
- `tests/inbox-navigation.test.mjs`: executes the shipped inline script against an in-memory DOM adapter and mocked read-only API responses. Covers chat switching, selected-chat retention while polling, unsent-text preservation, cancellation of navigation, and timestamp rendering. It is not an end-to-end browser test.
- `lib/chat-messages.mjs`: message cleanup, attachment URL validation, ID-based reconciliation, local-receipt/Yelp-echo matching, ordering.
- `lib/chat-store.ts`: durable message ledger in D1's existing `cache` table; merges stored snapshots, incoming events, and confirmed delivery jobs.
- `lib/yelp-inbound.ts`: authenticated customer/business sync, identities, history repair, review notifications.
- `lib/yelp-replies.ts`: manual reply queue, claim and delivery-receipt relay to the configured Zapier workflow. Claim acceptance is not delivery confirmation.
- `lib/agent-runtime.ts`, `lib/yelp-agent/workflow.mjs`: automatic response workflow and authorization/receipt state transitions.
- `lib/agent-draft.ts`: private AI suggestion for the currently saved conversation; it does not send the suggestion.
- `lib/attention.ts`, `lib/attention-policy.mjs`: review queue and human ownership.
- `app/api/[action]/route.ts`: API routing, conversation reads and GHL import.
- `lib/yelp-agent/pricing.json` and `pricing-reference.txt`: versioned retail price facts, not a live spreadsheet connection.

## Recent fixes and verification limits

Version 33 added message reconciliation, confirmed-reply recovery, timestamps, persistent inbound records, attachment rendering, and polling that preserves typed text. Its HTML edit accidentally removed `choose()`, so customer-row clicks failed at runtime. Version 34 restored that function and added navigation regression checks. Chrome verification opened Justin, then Ashlee, then Angela, without sending messages. The five focused UI checks passed; production source and deployment were confirmed. This does not validate the whole bot or every live integration.

## Known unfinished work

1. Customer photo delivery is incomplete. The existing Zapier message-sync mappings do not pass attachment URLs. The backend/UI can store and display supported HTTPS Yelp image URLs, but the mapping still needs completion. Missing historic photos cannot be reconstructed from text such as “Here's a photo.”
2. Some historic records lost message IDs/timestamps before these changes. They display an explicit unavailable timestamp; do not invent original send times from import times. Historical duplicate reconciliation can still be ambiguous when identity or timing is missing.
3. The sync covers configured workflows and saved records, not a guaranteed complete Yelp account export. Recovering missing historical messages requires source records.
4. The sidebar is re-rendered during polling. Further review should cover keyboard focus, click timing, mobile navigation and scroll position under continuous updates.
5. Automated sending depends on existing Zapier connections, GHL access, model configuration, ownership holds, and delivery receipts. No new live bot send was performed for these chat fixes. Do not replay failed customer jobs as part of a UI test.
6. The legacy incident-review page is replaced with a placeholder in this public repository because the original embeds private customer conversations.

## Configuration and publication

The production dashboard is https://lux-yelp-dashboard.aniketmaj21.workers.dev. Cloudflare Workers Builds deploys `main` automatically from `apps/lux-yelp-dashboard` using `npm run build:cloudflare` and `npx wrangler deploy --config dist/server/wrangler.json`. Runtime secrets live outside the source tree. See `lib/password-auth.ts` for login configuration. Relevant integration variables include `GHL_TOKEN`, `OPENAI_API_KEY`, `YELP_AGENT_SECRET`, `YELP_ALERT_SECRET`, `YELP_AGENT_MODE`, `YELP_AGENT_FINGERPRINT`, `YELP_REPLY_HOOK`, `YELP_REPLY_MODE` and `YELP_INBOUND_CONNECTED`. Configure a separate test environment and calculate its pricing/model release fingerprint from its own source.

Deployment project identifiers have been omitted from the public hosting manifests. A private pricing-document URL has been removed; retail facts remain. Customer exports, runtime databases, screenshots, credentials, assembled Zapier code with credentials, and private incident reports are excluded. Obtain deployment access and production configuration separately from the owner.

## Other apps

- `apps/lux-social-studio`: media drafts and approved scheduling/publishing through GHL Social Planner. Connections are managed in GHL; this is not a set of independent platform OAuth connections.
- `apps/lux-marketing-studio`: marketing consultation, campaign drafts, landing pages, lead tracking and reporting. See its `MARKETING-STUDIO.md` for implementation details and account-access limits.
