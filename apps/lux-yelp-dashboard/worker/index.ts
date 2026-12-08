import handler from "vinext/server/fetch-handler";
import { runWithConnectorBinding } from "../lib/connector-context";
import type { ConnectorBinding } from "../lib/connector-contract.mjs";
import { runScheduledFollowUps } from "../lib/follow-up-runtime";
import { advanceInboxBackfill, notifyInbox, publishInbox } from "../lib/inbox-feed.mjs";
import { InboxEvents, socketAllowed } from "../lib/inbox-events.mjs";
import { getUser, sessionTokenHash } from "../lib/password-auth";

export { InboxEvents };

let backfillDone = false;

async function inboxSocket(request: Request, env: Cloudflare.Env) {
  const url = new URL(request.url);
  const decision = socketAllowed({user: await getUser(request), origin: request.headers.get("origin"), targetOrigin: url.origin});
  if (!decision.ok) return Response.json({error: decision.error}, {status: decision.status, headers: {"Cache-Control": "no-store"}});
  const events = env.INBOX_EVENTS;
  if (!events) return Response.json({error: "Dashboard updates are not configured"}, {status: 503, headers: {"Cache-Control": "no-store"}});
  const session = await sessionTokenHash(request);
  const row = await env.DB!.prepare("SELECT expires FROM sessions WHERE token_hash=?").bind(session).first<{expires: string}>();
  const socketUrl = new URL(request.url);
  socketUrl.searchParams.set("expires", row?.expires || "");
  socketUrl.searchParams.set("session", session);
  return events.get(events.idFromName("lux-inbox")).fetch(new Request(socketUrl, request));
}

function kickBackfill(env: Cloudflare.Env, ctx: ExecutionContext) {
  if (backfillDone || !env.DB) return;
  ctx.waitUntil(advanceInboxBackfill(env.DB).then(async result => {
    if (result.done) backfillDone = true;
    await notifyInbox(env, result.changes);
  }).catch((error: unknown) => console.error("inbox backfill", error instanceof Error ? error.message : "failed")));
}

const worker = {
  fetch(request: Request, env: Cloudflare.Env, ctx: ExecutionContext<{ CONNECTORS?: ConnectorBinding }>) {
    const url = new URL(request.url);
    if (url.pathname === "/api/inbox-live") return inboxSocket(request, env);
    kickBackfill(env, ctx);
    let binding = ctx.props?.CONNECTORS;
    // Local preview emulates the same request-scoped capability. This branch and
    // the auxiliary service binding are absent from production builds.
    if (import.meta.env.DEV && !binding && env.CONNECTORS) {
      const preview = env.CONNECTORS;
      const expiresAt = Date.now() + 60_000;
      binding = {
        async getContext() {
          if (Date.now() >= expiresAt) return { status: "request_context_expired" };
          return preview.getContext?.() ?? { status: "binding_unavailable" };
        },
        async invoke(connectorId, actionName, args) {
          if (Date.now() >= expiresAt) {
            return { status: "request_context_expired", message: "This request has expired. Please try again." };
          }
          return preview.invoke(connectorId, actionName, args);
        },
      };
    }
    return runWithConnectorBinding(binding, () => handler.fetch(request, env, ctx));
  },
  scheduled(_event: unknown, env: Cloudflare.Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      try {
        const backfill = await advanceInboxBackfill(env.DB);
        if (backfill.done) backfillDone = true;
        await notifyInbox(env, backfill.changes);
      } catch (error) {console.error("inbox", error instanceof Error ? error.message : "failed");}
      try {await runScheduledFollowUps(env);} catch (error) {console.error("follow-up", error instanceof Error ? error.message : "failed");}
      await publishInbox(env);
    })());
  },
};

export default worker;
