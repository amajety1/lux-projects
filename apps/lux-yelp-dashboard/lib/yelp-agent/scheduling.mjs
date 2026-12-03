export const SCHEDULING_ACK='Let me check that for you.';
export const SCHEDULING_REASON='The customer requested scheduling. Someone must confirm availability. No appointment was booked.';

export function isSchedulingRequest(text){
 const s=String(text||'');
 if(/no longer pursuing this job/i.test(s))return false;
 if(/\b(?:unsubscribe|do not contact|don't contact|do not message|stop messaging)\b/i.test(s))return false;
 if(/\b(?:appointments?|schedul\w*|book(?:ing)?|reserv(?:e|ation|ing)|time ?slots?)\b/i.test(s))return true;
 if(/\b(?:can|could|may)\s+(?:i|we)\s+(?:come|drop|swing|stop|bring)\b/i.test(s))return true;
 if(/\bwhen\s+(?:can|could|should)\s+(?:i|we)\b/i.test(s))return true;
 if(/\b(?:what|which)\s+times?\b/i.test(s))return true;
 if(/\b(?:are you|you guys|y'all)\s+(?:open|available|free)\b/i.test(s))return true;
 if(/\bavailability\b/i.test(s))return true;
 if(/\b(?:set up|make|get)\s+(?:a\s+)?(?:time|appointment)\b/i.test(s))return true;
 return false;
}
// A draft that names a slot is not an availability check. It must not be sent.
export function promisesAppointment(reply){
 const s=String(reply||'');
 if(/\b(?:booked|reserved|scheduled you|appointment is|see you|we(?:'|’)ll see you|you(?:'|’)re set|you are set|have you down|pencilled you in|penciled you in)\b/i.test(s))return true;
 if(/\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|tomorrow|tonight)\b[^.]{0,48}\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b/i.test(s))return true;
 if(/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b/i.test(s)&&/\b(?:works|available|open|slot|appointment|come in)\b/i.test(s))return true;
 return false;
}
