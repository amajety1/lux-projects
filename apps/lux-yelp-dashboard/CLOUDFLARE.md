# Cloudflare deployment

This app can deploy directly into the owner's Cloudflare account, independently
of the original `chatgpt.site` deployment.

- URL: https://lux-yelp-dashboard.aniketmaj21.workers.dev
- Worker: `lux-yelp-dashboard`
- GitHub repository: `amajety1/lux-projects`
- Production branch: `main`
- Root directory: `apps/lux-yelp-dashboard`
- Node version: `22.16.0`
- Build command: `npm run build:cloudflare`
- Deploy command: `npx wrangler deploy --config dist/server/wrangler.json`
- Preview deployments: disabled

`wrangler.jsonc` declares the real D1 binding and the `INBOX_EVENTS` Durable
Object. `build:cloudflare` copies both into `dist/server/wrangler.json`. The
object class is `InboxEvents`, backed by SQLite storage (`new_sqlite_classes`,
migration tag `v1-inbox-events`). It accepts hibernating WebSockets at
`/api/inbox-live` and only fans out conversation ids and revisions.

Apply D1 migration `drizzle/0005_inbox_feed.sql` before relying on the indexed
inbox. The migration adds `inbox_summary`, `inbox_message`, `inbox_change`,
and the lead index. It does not send Yelp messages. The existing minute cron
backfills old conversations in resumable batches and then stops. Opening the
dashboard does not import GoHighLevel.

Store secrets in Cloudflare Worker settings, never in GitHub or build variables:
`LOGIN_USERNAME`, `LOGIN_PASSWORD_HASH`, `LOGIN_SALT`, `GHL_TOKEN`, and `OPENAI_API_KEY`.
The password hash uses PBKDF2-SHA256 with 100,000 iterations and a 32-byte output.
Deployments preserve existing runtime secrets.

## Staff text alerts

Store the intended staff recipient's phone in international format as
`YELP_STAFF_SMS_TO`, and the matching HighLevel contact ID as
`YELP_STAFF_SMS_CONTACT_ID`. Set `YELP_STAFF_SMS_FROM` to a distinct, active
SMS sender in the Lux location when alerts go to the shop's default number.
This sender applies only to staff alerts. The private
integration must have `contacts.readonly` and `conversations/message.write`.
The Worker checks the contact's location, phone, and Do Not Disturb settings
before sending.

A confirmed production Yelp reply that asks staff to verify an unanswered
question calls HighLevel directly with the question and the Yelp chat link.
The Worker records one dispatch per Yelp event in D1. A returned message ID
means HighLevel accepted the request. HighLevel Conversations shows whether
the SMS reached the recipient.

The initial standalone configuration keeps both automated sending and manual
Yelp delivery in test mode. The existing Zapier endpoints continue to target the
original deployment until a deliberate cutover. Do not enable either sending
path as part of a routine code deployment.

Apply reviewed database migrations before a release that needs a new schema:

```sh
npx wrangler d1 migrations apply DB --remote --config wrangler.jsonc
```

The initial database is a snapshot of the existing dashboard's conversations,
feedback, attention queue, and proposals. Login sessions, transient automation
jobs, and social media storage are intentionally not copied. Continued inbound
Yelp synchronization requires updating the existing integration's destination
after the new deployment is accepted. The original site stays available.

## Initial migration status

The database snapshot contains 11 live conversations, one test conversation,
feedback, 11 review queue items, and one proposal. Login and the GHL credential
are configured as Worker secrets. Generate AI Draft and the test assistant
both read `OPENAI_API_KEY` and the pricing notes. Yelp inbound webhooks and delivery still target the
original site; no automatic customer messages were enabled by this migration.
