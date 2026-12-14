export const STAFF_QUESTION_GUIDANCE = `Answer with the facts Lux has. When the latest customer message raises a question that needs the shop to verify a missing detail, say what we'll check and put a short summary of the unanswered question in staffQuestion. Leave staffQuestion empty for a thank-you, sign-off, confirmation, or reminder about a check already promised. Leave it empty when Lux already has the answer. Use the provided facts for warranty details and film specs. If the exact coverage or transmission is missing, ask staff to verify that detail. For a question about a legal tint, leave out legal rules and compliance claims. Tell the customer what film details or installation information the shop can verify. Write one self-contained question of up to 180 characters. Include any relevant film or package names. Omit customer names, contact details, and links. This field is internal and never part of the customer reply.`;

export function cleanStaffQuestion(value) {
 if (typeof value !== 'string') return '';
 const question = value
  .replace(/<[^>]*>/g, ' ')
  .replace(/\b(?:https?:\/\/|www\.|tel:|mailto:)\S+/gi, ' ')
  .replace(/\b[\w.%+-]+@[a-z0-9-]+\.[a-z]{2,}\b/gi, ' ')
  .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?/gi, ' ')
  .replace(/\+?\d(?:[ .()\t-]*\d){9,14}\b/g, ' ')
  .replace(/\b(?=[A-HJ-NPR-Z0-9]*\d)[A-HJ-NPR-Z0-9]{17}\b/gi, ' ')
  .replace(/[\u0000-\u001f\u007f]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
 if (question.length <= 200) return question;
 const beginning = question.slice(0, 200);
 const endOfQuestion = beginning.lastIndexOf('?');
 return endOfQuestion > 0 ? beginning.slice(0, endOfQuestion + 1) : beginning.trimEnd();
}
