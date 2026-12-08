import {env} from 'cloudflare:workers';
import {pricingNotes} from './pricing-notes';
import {runAgentDraft} from './agent-draft-run.mjs';

// Session checks happen in the route. This path does not send to Yelp.
export async function agentDraft(req: Request, user: {userId: string}) {
 const settings = env as unknown as {OPENAI_API_KEY?: string; OPENAI_MODEL?: string};
 return runAgentDraft(req, user, env.DB, {notes: pricingNotes, key: settings.OPENAI_API_KEY, model: settings.OPENAI_MODEL});
}
