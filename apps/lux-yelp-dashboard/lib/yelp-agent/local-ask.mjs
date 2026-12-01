import {draftReply, fingerprint, VERSION, MODEL, AUDIT_MODEL} from './agent.mjs';
import {locateEvidence} from './pricing-source.mjs';

const SOURCE = {
 name: 'Price List — Lux Garage',
 reviewed: 'November 29, 2026',
 file: 'lib/yelp-agent/pricing.json',
 note: 'The full snapshot is injected into the draft prompt. A price is evidence only when the quote is a verbatim excerpt of this file.',
};

function citedEvidence(candidate, pricing) {
 if (!Array.isArray(candidate?.evidence)) return [];
 return candidate.evidence.map(item => {
  const located = locateEvidence(item?.quote, pricing);
  return {...located, application: typeof item?.application === 'string' ? item.application : ''};
 });
}

// draftReply places the entire pricing string on pricingDocument. This wrapper
// does not trim or retrieve it. It only labels the quotes the draft cites.
export async function askWithEvidence({messages, pricing, complete, reviewComplete}) {
 const result = await draftReply({messages, pricing, complete, reviewComplete});
 const candidate = result.candidate;
 return {
  source: SOURCE,
  version: result.version || VERSION,
  model: result.model || MODEL,
  auditModel: AUDIT_MODEL,
  fingerprint: result.fingerprint || fingerprint(pricing),
  status: result.status,
  reason: result.reason || '',
  answer: candidate?.reply || '',
  handoff: Boolean(candidate?.handoff),
  handoffReason: candidate?.handoffReason || '',
  understood: candidate?.understood || null,
  cited: citedEvidence(candidate, pricing),
  tools: result.tools || [],
  dispatchAllowed: false,
 };
}
