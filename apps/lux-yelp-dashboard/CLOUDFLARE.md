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

`wrangler.jsonc` declares the real D1 binding. `build:cloudflare` selects that
configuration without changing the original Sites build. The emitted Worker
configuration lives at `dist/server/wrangler.json`.

Store secrets in Cloudflare Worker settings, never in GitHub or build variables:
`LOGIN_USERNAME`, `LOGIN_PASSWORD_HASH`, `LOGIN_SALT`, `GHL_TOKEN`, and `HF_TOKEN`.
The password hash uses PBKDF2-SHA256 with 100,000 iterations and a 32-byte output.
Deployments preserve existing runtime secrets.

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
are configured as Worker secrets. `HF_TOKEN` still needs to be set: Sites does
not export secret values and the saved local Hugging Face token is no longer
valid. AI draft generation and the test assistant therefore remain disconnected
on this new deployment. Yelp inbound webhooks and delivery still target the
original site; no automatic customer messages were enabled by this migration.
