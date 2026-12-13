export const STAFF_QUESTION_GUIDANCE = `Answer with the facts Lux has. When the latest customer message raises a question that needs the shop to verify a missing detail, say what we'll check and put a short summary of the unanswered question in staffQuestion. Leave staffQuestion empty for a thank-you, sign-off, confirmation, or reminder about a check already promised. Leave it empty when Lux already has the answer. Use only the question or topic, without names, contact details, or links. This field is internal and never part of the customer reply.`;

export function cleanStaffQuestion(value) {
 if (typeof value !== 'string') return '';
 return value.trim().replace(/\s+/g, ' ').slice(0, 200);
}
