// Preset draft intents for inbox AI replies. These are private staff prompts
// passed as operator instructions. They do not send anything to Yelp.
export const DRAFT_INTENTS = [
 {
  id: 'normal',
  label: 'Normal reply',
  description: 'Answer their latest message with a useful estimate or next step.',
  instructions: 'Write a normal next reply to the customer’s latest message. Lead with a useful ballpark or clear answer when pricing supports it. Ask at most one genuinely missing detail. Do not invent bookings, discounts, or completed actions.',
 },
 {
  id: 'follow-up',
  label: 'Follow-up',
  description: 'Check in after Lux already replied and the customer went quiet.',
  instructions: 'Write a short, casual follow-up about the decision Lux already asked and the customer has not answered. Remind them of that offer. Do not ask a new question about shade, film, windows, or scheduling before they answer. Do not assume they agreed. Do not repeat the vehicle. Do not use an em dash. Do not add a price that is not already in the conversation. Do not say we called, emailed, or reserved a slot.',
 },
 {
  id: 'clarify',
  label: 'Ask one detail',
  description: 'Ask for the one missing detail needed for a better estimate.',
  instructions: 'Write a reply that asks for exactly ONE missing detail needed to tighten the estimate. First acknowledge what they already shared and, when possible, still give a useful conditional ballpark. Do not re-ask known vehicle/service details or stack multiple questions.',
 },
 {
  id: 'next-steps',
  label: 'Next steps',
  description: 'Move toward a call or shop visit without inventing a booking.',
  instructions: 'Write a reply that moves the conversation toward a concrete next step: calling the shop, texting photos, or stopping by for a final look. Include the business phone 571-417-5722 only if useful. Do not claim an appointment was booked or that someone will call them unless that already happened in the thread.',
 },
 {
  id: 'soft-bump',
  label: 'Soft bump',
  description: 'Very short re-engagement nudge if the chat stalled.',
  instructions: 'Write a very short soft bump / re-engagement message. One or two sentences max. Gently check whether they still want the estimate or have questions. No pressure, no new invented prices unless already established in the thread, and no booking claims.',
 },
];

export function intentById(id) {
 return DRAFT_INTENTS.find(intent => intent.id === id) || null;
}

export function combineInstructions(intentId, custom = '') {
 const intent = intentById(intentId);
 const extra = String(custom || '').trim();
 if (!intent && !extra) return '';
 if (!intent) return extra;
 if (!extra) return intent.instructions;
 return intent.instructions + '\n\nAdditional staff notes: ' + extra;
}
