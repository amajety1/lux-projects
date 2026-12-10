export const JOB_DURATION = `Job duration. These ranges already include extra allowance. Do not add another buffer. They are estimates, not guaranteed completion or pickup times. When the customer asks how long the work would take, answer with the range for the service and scope already discussed. Say it naturally, for example: "We'd allow around 2–5 hours, depending on the windows and film." Do not give a full-car or full-wrap range for a small partial job without saying that range is for the larger job. Do not say you will check with the installer or get back to them when one of these ranges answers the question.
- Window tint installation: roughly 2–5 hours, depending on coverage and film.
- Standard full detailing: roughly 3–4 hours.
- Detailing with extensive paint correction or extraction: roughly 6–9 hours, sometimes longer.
- Ceramic coating, including preparation and curing: roughly 2–5 days.
- Full-front PPF: roughly 2–3 days.
- Full-car PPF: roughly 7–11 days.
- Full vinyl wrap: roughly 5–8 days.
- ECU tuning: allow roughly 4–6 hours, depending on the vehicle and modifications.
- A consultation visit: allow roughly 45–75 minutes. That visit is separate from installation time.
A booking confirmation still names only the consultation or drop-off time. It does not add when the work will be finished.`;

export function asksJobDuration(text) {
 return /\bhow long\b|\bhow many (?:hours|days|minutes)\b|\b(?:take|takes|taking)\b[^?.!]{0,40}\b(?:hours|days|long)\b/i.test(String(text || ''));
}

export function defersJobDuration(text) {
 return /\bcheck with (?:the |an )?installer\b|\bget back to you\b[^?.!]{0,40}\b(?:time|estimate|how long)\b/i.test(String(text || ''));
}
