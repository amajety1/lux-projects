export function leadMessages(body) {
 const event = body && typeof body === 'object' && body.event && typeof body.event === 'object' ? body.event : body;
 if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Send the Yelp lead.');
 const text = typeof event.text === 'string' ? event.text.trim() : '';
 const original = typeof event.original === 'string' ? event.original.trim() : '';
 if (!text) throw new Error('The lead needs the customer form text.');
 if (text.length > 8000 || original.length > 8000) throw new Error('That lead is too long.');
 if (event.userType && event.userType !== 'CONSUMER') throw new Error('Only a customer message can be answered.');
 const messages = [];
 if (original && original !== text) messages.push({ role: 'user', content: original });
 messages.push({ role: 'user', content: text });
 return {
  leadId: typeof event.leadId === 'string' ? event.leadId : '',
  eventId: typeof event.eventId === 'string' ? event.eventId : '',
  customerName: typeof event.customerName === 'string' ? event.customerName.trim() : '',
  messages,
 };
}
