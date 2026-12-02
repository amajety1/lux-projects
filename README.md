# Lux Projects

Review snapshot of three Lux Garage applications. Public source only: no production credentials, customer exports, databases, private message history, or previous Git history are included. Existing hosted apps remain password-protected.

## Projects

### Social Studio
`apps/lux-social-studio`

Compose media posts, select Instagram, Facebook, Google Business Profile, TikTok and YouTube targets, review drafts, and submit approved publishing/scheduling through GHL Social Planner. Availability depends on the connected social accounts and each platform’s media requirements. Provider acceptance is distinct from confirmed publication; uncertain deliveries require inspection before retry.

Live: https://lux-social-studio.aniketmaj21.chatgpt.site

### Marketing Studio
`apps/lux-marketing-studio`

AI marketing consultation through Hugging Face, campaign and creative drafts, landing pages, captured inquiries and GHL contact sync. Includes budget planning, before/after change approvals, reporting drill-downs, CSV import/export, and manual lead outcomes. Model output is checked against supplied business facts; missing facts should trigger clarification.

Real Google and Meta account reporting was verified on November 26, 2026. Campaign management still requires GHL Ad Manager access and live integration verification. Google pause/resume is a manual handoff; new campaign launch remains in GHL. Imported/demo results are separated from fetched reports. Unknown account currencies are not combined.

Live: https://lux-marketing-studio.aniketmaj21.chatgpt.site

### Yelp Review Dashboard
`apps/lux-yelp-dashboard`

Current Yelp inbox and backend source, updated December 1, 2026 from deployed version 34. Includes real-conversation navigation, message history reconciliation, timestamps, review queue, feedback, AI draft generation, agent runtime, inbound sync and manual-reply relay. The separately configured Zapier workflows are not exported. Feedback alone does not automatically retrain or deploy the agent. The bundled evaluation examples are synthetic. The private incident report is replaced with a placeholder.

Start with [HANDOFF.md](HANDOFF.md) for the current architecture, recent fixes, known gaps, and key files.
Live: https://lux-yelp-dashboard.aniketmaj21.workers.dev

## Review and testing

Use Node 22.13+ and npm. Each app is independent; run commands inside its directory:

```sh
npm ci
npx tsc --noEmit
node --experimental-strip-types --test tests/*.test.mjs
npm run dev
```

Framework: Vinext/React, Cloudflare Workers and D1; Social Studio also uses R2 media storage. Deployment identity has been removed from each hosting manifest. Provision your own deployment identity, storage, and credentials before deploying. Do not point a review environment at Lux production accounts.

Runtime login requires LOGIN_USERNAME, LOGIN_SALT and LOGIN_PASSWORD_HASH (PBKDF2-SHA256, 100,000 iterations, 32-byte hex digest). Integrations use GHL_TOKEN; Marketing also requires SETTINGS_KEY for encrypted model credentials. Review each app’s auth/integration code before configuration. Apply the included D1 migrations to an isolated local database. Never copy a production database into a public repository.

The marketing policy, grounding and operations suite passed 22 checks before this snapshot; local integration checks covered approval/application, duplicate execution, CSV calculations and dummy-lead exclusion. This does not claim every platform action has been tested live. Existing `review-api.mjs` and password-login scripts are environment-dependent, not standalone unit tests.

Suggested review: authentication and authorization, mobile navigation, synthetic conversation drill-down, feedback approval flow, social draft review without submitting, marketing missing-fact handling, campaign approval invalidation, CSV metrics and missing-data handling. Use mock providers for writes. Publishing social posts or applying ad changes can affect real accounts.

## Scope

This repository contains the three application source snapshots. The WordPress website, credentials, customer communications and live Zapier configuration are intentionally not included. Existing per-app documentation contains historical implementation notes; this README describes the snapshot scope. Share app passwords privately with authorized reviewers.
