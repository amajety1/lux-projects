import {randomBytes} from 'node:crypto';
import {LOCATION} from '../yelp-agent/ghl-client.mjs';
import {SERVICES, ZONE, serviceByCalendar} from '../scheduling.mjs';

export const GHL_ORIGIN = 'https://services.leadconnectorhq.com';
export const TEST_CONTACT_TAG = 'lux-yelp-booking-test';
export const OUTCOMES = ['success', 'denied', 'validation', 'unavailable', 'rate-limit', 'timeout-created', 'timeout-missing'];
const SYNTHETIC = /^(simcontact|simappt|simnote|simtask)[a-f0-9]{16}$/;
const CALENDAR_IDS = new Set(Object.values(SERVICES).map(service => service.calendarId));

// A later sandbox would supply its own host, token, location, and calendar map.
// This page never enables that path and never copies a production contact into it.
export function sandboxBinding() {
 return {enabled: false, host: '', locationId: '', calendarMap: {}, reason: 'A separate GoHighLevel sandbox is not connected. This test cannot write to production or copy customer records into a sandbox.'};
}

export function isSyntheticId(id) {
 return SYNTHETIC.test(String(id || ''));
}
function newId(prefix) {
 return prefix + randomBytes(8).toString('hex');
}
function jsonResponse(body, status = 200) {
 return new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
}
function failClosed(message) {
 const error = new Error(message);
 error.status = 400;
 error.ghlMessage = message;
 return error;
}
function timeoutError() {
 const error = new Error('The operation was aborted due to timeout');
 error.name = 'TimeoutError';
 return error;
}
function requestTimedOut(error) {
 return error?.name === 'TimeoutError' || error?.name === 'AbortError' || /aborted due to timeout|operation was aborted/i.test(String(error?.message || ''));
}
function unansweredContact() {
 const error = new Error('GoHighLevel did not answer the contact create. The request timed out. Nothing was booked.');
 error.name = 'TimeoutError';
 error.ghlMessage = error.message;
 return error;
}

export function appointmentContractErrors(body) {
 const errors = [];
 if (!body || typeof body !== 'object' || Array.isArray(body)) return ['payload'];
 if (body.locationId !== LOCATION) errors.push('locationId');
 if (!CALENDAR_IDS.has(body.calendarId)) errors.push('calendarId');
 if (typeof body.contactId !== 'string' || !body.contactId) errors.push('contactId');
 if (typeof body.startTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(body.startTime)) errors.push('startTime');
 if (typeof body.endTime !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(body.endTime)) errors.push('endTime');
 if (typeof body.title !== 'string' || !body.title.trim()) errors.push('title');
 if (!/^luxPurpose=(drop_off|consultation)$/.test(body.description || '')) errors.push('description');
 if (body.appointmentStatus !== 'confirmed') errors.push('appointmentStatus');
 if (body.toNotify !== false) errors.push('toNotify');
 if ('ignoreDateRange' in body && typeof body.ignoreDateRange !== 'boolean') errors.push('ignoreDateRange');
 if ('ignoreFreeSlotValidation' in body && typeof body.ignoreFreeSlotValidation !== 'boolean') errors.push('ignoreFreeSlotValidation');
 return errors;
}
export function contactCreateContractErrors(body) {
 const errors = [];
 if (!body || typeof body !== 'object' || Array.isArray(body)) return ['payload'];
 if (body.locationId !== LOCATION) errors.push('locationId');
 if (typeof body.firstName !== 'string' || !body.firstName.trim()) errors.push('firstName');
 if (body.source !== 'Yelp') errors.push('source');
 if (!Array.isArray(body.tags) || !body.tags.length || body.tags.some(tag => typeof tag !== 'string')) errors.push('tags');
 return errors;
}

// POST is not treated as a write by itself. Search is a read; everything else fails closed.
export function classifyOperation(method, url) {
 let parsed;
 try { parsed = new URL(url); }
 catch { return {effect: 'reject', reason: 'The request URL is not valid.'}; }
 if (parsed.origin !== GHL_ORIGIN || parsed.username || parsed.password) return {effect: 'reject', reason: 'Only GoHighLevel calendar and contact reads are allowed, and only on the production API host.'};
 const path = parsed.pathname;
 const query = parsed.searchParams;
 const verb = String(method || 'GET').toUpperCase();
 const id = value => {
  try { return decodeURIComponent(value); }
  catch { return ''; }
 };
 const contact = path.match(/^\/contacts\/([^/]+)$/);
 const notes = path.match(/^\/contacts\/([^/]+)\/notes$/);
 const tags = path.match(/^\/contacts\/([^/]+)\/tags$/);
 const tasks = path.match(/^\/contacts\/([^/]+)\/tasks$/);
 const calendar = path.match(/^\/calendars\/([^/]+)$/);
 const slots = path.match(/^\/calendars\/([^/]+)\/free-slots$/);
 if (verb === 'POST' && path === '/contacts/search') return {effect: 'read', purpose: 'contact-search', path, query};
 if (verb === 'GET' && path === '/calendars/events') return {effect: 'read', purpose: 'events-read', path, query};
 if (verb === 'GET' && path === '/calendars/schedules/search') return {effect: 'read', purpose: 'schedule-search', path, query};
 if (verb === 'GET' && contact) return {effect: 'read', purpose: 'contact-read', path, query, contactId: id(contact[1])};
 if (verb === 'GET' && notes) return {effect: 'read', purpose: 'notes-read', path, query, contactId: id(notes[1])};
 if (verb === 'GET' && calendar) return {effect: 'read', purpose: 'calendar-read', path, query, calendarId: id(calendar[1])};
 if (verb === 'GET' && slots) return {effect: 'read', purpose: 'free-slots-read', path, query, calendarId: id(slots[1])};
 if (verb === 'POST' && (path === '/contacts' || path === '/contacts/')) return {effect: 'write', purpose: 'contact-create', path: '/contacts/'};
 if (verb === 'PUT' && contact) return {effect: 'write', purpose: 'contact-update', path, contactId: id(contact[1])};
 if (verb === 'POST' && tags) return {effect: 'write', purpose: 'tags-add', path, contactId: id(tags[1])};
 if (verb === 'DELETE' && tags) return {effect: 'write', purpose: 'tags-remove', path, contactId: id(tags[1])};
 if (verb === 'POST' && notes) return {effect: 'write', purpose: 'notes-write', path, contactId: id(notes[1])};
 if (verb === 'POST' && tasks) return {effect: 'write', purpose: 'task-create', path, contactId: id(tasks[1])};
 if (verb === 'POST' && path === '/calendars/events/appointments') return {effect: 'write', purpose: 'appointment-create', path};
 const appointmentItem = path.match(/^\/calendars\/events\/appointments\/([^/]+)$/);
 if (verb === 'GET' && appointmentItem) return {effect: 'read', purpose: 'appointment-read', path, query, appointmentId: id(appointmentItem[1])};
 if (verb === 'PUT' && appointmentItem) return {effect: 'write', purpose: 'appointment-cancel', path, appointmentId: id(appointmentItem[1])};
 return {effect: 'reject', reason: `${verb} ${path} is not an allowlisted GoHighLevel read or a known mutation.`};
}

function requireLocation(query, errors) {
 if (query.get('locationId') !== LOCATION) errors.push('locationId');
}
function requireCalendar(id, errors) {
 if (!CALENDAR_IDS.has(id)) errors.push('calendarId');
}
function readErrors(op) {
 const errors = [];
 const calendarId = op.calendarId || op.query?.get('calendarId') || '';
 if (op.purpose === 'contact-search') return errors;
 if (op.purpose === 'appointment-read') {
  if (!op.appointmentId || /[/?#]/.test(op.appointmentId)) errors.push('appointmentId');
  return errors;
 }
 if (op.purpose === 'calendar-read' || op.purpose === 'free-slots-read') requireCalendar(op.calendarId, errors);
 if (op.purpose === 'schedule-search' || op.purpose === 'events-read') {
  requireLocation(op.query, errors);
  requireCalendar(calendarId, errors);
 }
 if (op.purpose === 'schedule-search' && !op.query.get('userId')) errors.push('userId');
 if (op.purpose === 'events-read' && (!Number.isFinite(Number(op.query.get('startTime'))) || !Number.isFinite(Number(op.query.get('endTime'))))) errors.push('timeRange');
 if (op.purpose === 'free-slots-read') {
  if (op.query.get('timezone') !== ZONE) errors.push('timezone');
  if (!Number.isFinite(Number(op.query.get('startDate'))) || !Number.isFinite(Number(op.query.get('endDate')))) errors.push('timeRange');
 }
 if (op.contactId && /[/?#]/.test(op.contactId)) errors.push('contactId');
 return errors;
}
function slotTimes(data) {
 const found = [];
 const walk = (value, depth) => {
  if (depth > 5 || found.length > 24) return;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) found.push(value);
  else if (Array.isArray(value)) for (const item of value) walk(item, depth + 1);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) walk(item, depth + 1);
 };
 walk(data, 0);
 return found;
}
function readTrace(op, extra) {
 const query = op.query;
 const calendarId = op.calendarId || query?.get('calendarId') || '';
 const service = serviceByCalendar(calendarId);
 return {
  purpose: op.purpose,
  method: op.method || 'GET',
  route: op.path + (query && [...query.keys()].length ? '?' + query.toString() : ''),
  source: extra.source,
  status: extra.status || 0,
  error: extra.error || '',
  at: extra.at,
  calendarId,
  calendarName: service?.name || '',
  start: query?.get('startTime') || query?.get('startDate') || '',
  end: query?.get('endTime') || query?.get('endDate') || '',
  timezone: op.purpose === 'free-slots-read' ? (query?.get('timezone') || '') : (op.purpose === 'events-read' || op.purpose === 'calendar-read' ? ZONE : ''),
  slots: extra.slots === undefined ? null : extra.slots,
 };
}
function payloadOf(options) {
 if (options?.body == null || options.body === '') return {};
 if (typeof options.body !== 'string') throw failClosed('The test transport only accepts the JSON body produced by the GoHighLevel client.');
 try { return JSON.parse(options.body); }
 catch { throw failClosed('The GoHighLevel request body was not JSON.'); }
}
function matches(contact, filters) {
 if (!Array.isArray(filters) || !filters.length) return false;
 return filters.every(filter => {
  if (filter?.operator !== 'eq') return false;
  if (filter.field === 'tags') return (contact.tags || []).includes(filter.value);
  if (filter.field === 'phone') return contact.phone === filter.value;
  if (filter.field === 'email') return String(contact.email || '').toLowerCase() === String(filter.value || '').toLowerCase();
  return false;
 });
}
function remember(seen, data) {
 for (const contact of data?.contacts || []) if (contact?.id) seen.set(contact.id, contact);
 if (data?.contact?.id) seen.set(data.contact.id, data.contact);
}
function overlayContact(overlay, seen, id) {
 if (overlay.contacts[id]) return overlay.contacts[id];
 const prior = seen.get(id);
 if (!prior?.id) return null;
 const copy = {...prior, tags: [...(prior.tags || [])]};
 overlay.contacts[id] = copy;
 return copy;
}
function inWindow(event, query) {
 const start = Number(query.get('startTime'));
 const end = Number(query.get('endTime'));
 const when = Date.parse(event.startTime || '');
 return event.calendarId === query.get('calendarId') && Number.isFinite(when) && when >= start && when <= end;
}

export function createRestrictedTransport({mode, outcome, overlay, trace, fetchImpl, permit = {appointment: false, cancelId: '', contactId: ''}, now = () => new Date().toISOString()}) {
 if (mode !== 'blocked' && mode !== 'simulated' && mode !== 'real') throw failClosed('Choose blocked, simulated, or real booking test.');
 if (!OUTCOMES.includes(outcome)) throw failClosed('Choose a simulated appointment outcome.');
 if (typeof fetchImpl !== 'function') throw failClosed('The test transport has no live read client.');
 const seen = new Map();
 const stamp = () => now();
 async function live(url, options) {
  const response = await fetchImpl(url, {...options, redirect: 'manual'});
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) throw failClosed('Redirects are blocked in the agent test.');
  return response;
 }
 async function readLive(op, url, options) {
  const problems = readErrors(op);
  if (problems.length) throw failClosed('Blocked read. The request did not match the allowlist: ' + problems.join(', ') + '.');
  let response;
  try { response = await live(url, options); }
  catch (error) {
   trace.reads.push(readTrace(op, {source: 'live', status: error.status || 0, error: error.message || 'GoHighLevel read failed', at: stamp(), slots: null}));
   throw error;
  }
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; }
  catch { data = {}; }
  const failed = !response.ok;
  const error = failed ? String(data.message || data.error || `HTTP ${response.status}`) : '';
  let source = 'live';
  let slots = null;
  if (!failed && op.purpose === 'contact-search') {
   remember(seen, data);
   const filters = JSON.parse(options.body || '{}').filters;
   const overlaid = Object.values(overlay.contacts).filter(contact => matches(contact, filters));
   if (overlaid.length || (data.contacts || []).some(contact => overlay.contacts[contact.id])) {
    const ids = new Set();
    data.contacts = [...(data.contacts || []).filter(contact => !overlay.contacts[contact.id]), ...overlaid].filter(contact => contact?.id && !ids.has(contact.id) && ids.add(contact.id));
    source = 'live+simulated';
   }
  }
  if (!failed && op.purpose === 'contact-read') {
   remember(seen, data);
   if (overlay.contacts[op.contactId]) {
    const liveContact = data.contact || data;
    data = {contact: {...liveContact, ...overlay.contacts[op.contactId], id: op.contactId, tags: overlay.contacts[op.contactId].tags || liveContact.tags || []}};
    source = 'live+simulated';
   }
  }
  if (!failed && op.purpose === 'notes-read') {
   const extra = overlay.notes[op.contactId] || [];
   data = {notes: [...(data.notes || []), ...extra]};
   if (extra.length) source = 'live+simulated';
  }
  if (!failed && op.purpose === 'events-read') {
   const extra = overlay.appointments.filter(event => inWindow(event, op.query));
   data = {...data, events: [...(data.events || data.appointments || []), ...extra]};
   if (extra.length) source = 'live+simulated';
  }
  if (!failed && op.purpose === 'free-slots-read') slots = slotTimes(data);
  if (failed) slots = null;
  trace.reads.push(readTrace(op, {source, status: response.status, error, at: stamp(), slots}));
  return jsonResponse(data, response.status);
 }
 function simulatedRead(op, body, source) {
  trace.reads.push(readTrace({...op, query: op.query || new URLSearchParams()}, {source, status: 200, at: stamp(), slots: null}));
  return jsonResponse(body);
 }
 function recordWrite(op, payload, disposition, message, syntheticId = '', status = 0) {
  trace.writes.push({method: op.method || 'POST', route: op.path, purpose: op.purpose, payload, disposition, message, syntheticId, status, at: stamp()});
 }
 async function forwardWrite(op, url, options, payload) {
  let response;
  try { response = await live(url, options); }
  catch (error) {
   recordWrite(op, payload, 'failed', error.message || 'GoHighLevel write failed', '', error.status || 0);
   throw error;
  }
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; }
  catch { data = {}; }
  const message = response.ok ? '' : String(data.message || data.error || `HTTP ${response.status}`).slice(0, 300);
  const syntheticId = data.contact?.id || data.id || data.appointment?.id || data.event?.id || '';
  recordWrite(op, payload, response.ok ? 'live' : 'failed', message, syntheticId, response.status);
  if (op.purpose === 'contact-create' && data.contact?.id) permit.contactId = data.contact.id;
  return jsonResponse(data, response.status);
 }
 let transport;
 async function recoverTestContact(headers, payload) {
  const checks = [];
  if (payload.phone) checks.push({field: 'phone', value: payload.phone});
  if (payload.email) checks.push({field: 'email', value: payload.email});
  for (const check of checks) {
   let response;
   try {
    response = await transport(GHL_ORIGIN + '/contacts/search', {
     method: 'POST',
     headers,
     body: JSON.stringify({locationId: LOCATION, page: 1, pageLimit: 5, filters: [{field: check.field, operator: 'eq', value: check.value}]}),
     signal: AbortSignal.timeout(12000),
    });
   } catch (error) {
    if (/existing customer/i.test(String(error?.message || ''))) throw error;
    continue;
   }
   const data = await response.json();
   const tagged = (data.contacts || []).find(contact => contact?.id && (contact.tags || []).includes(TEST_CONTACT_TAG));
   if (tagged) return tagged;
  }
  return null;
 }
 transport = async function transport(url, options = {}) {
  if (typeof url !== 'string') throw failClosed('The test transport refuses Request objects and alternate clients.');
  const method = String(options.method || 'GET').toUpperCase();
  const op = classifyOperation(method, url);
  op.method = method;
  if (op.effect === 'reject') {
   trace.writes.push({method, route: String(url).replace(/bearer\s+\S+/ig, ''), purpose: 'rejected', payload: null, disposition: 'rejected', message: op.reason, syntheticId: '', at: stamp()});
   throw failClosed(op.reason);
  }
  if (op.effect === 'read') {
   if (op.contactId && isSyntheticId(op.contactId)) {
    if (op.purpose === 'contact-read') {
     const contact = overlay.contacts[op.contactId];
     if (!contact) return jsonResponse({message: 'Simulated contact was not found in this test session.'}, 404);
     return simulatedRead(op, {contact}, 'simulated');
    }
    if (op.purpose === 'notes-read') return simulatedRead(op, {notes: overlay.notes[op.contactId] || []}, 'simulated');
   }
   const searchBody = op.purpose === 'contact-search' ? payloadOf(options) : null;
   if (searchBody && searchBody.locationId !== LOCATION) throw failClosed('Contact search was blocked because it targeted a different location.');
   if (searchBody) options = {...options, body: JSON.stringify(searchBody)};
   if (mode === 'real' && op.purpose === 'contact-search') {
    const response = await readLive(op, url, options);
    const data = await response.json();
    const personal = (searchBody?.filters || []).some(filter => filter?.field === 'phone' || filter?.field === 'email');
    const contacts = data.contacts || [];
    if (personal && contacts.some(contact => !(contact.tags || []).includes(TEST_CONTACT_TAG))) throw failClosed('That phone or email belongs to an existing customer. Real booking test will not change that contact. Use a different test phone and email.');
    const tagged = contacts.find(contact => (contact.tags || []).includes(TEST_CONTACT_TAG));
    if (tagged?.id) permit.contactId = permit.contactId || tagged.id;
    return jsonResponse(data, response.status);
   }
   return readLive(op, url, options);
  }
  if (op.purpose === 'appointment-cancel') {
   if (permit.cancelId !== op.appointmentId) {
    recordWrite(op, null, 'rejected', 'This test can cancel only an appointment it created.', '', 403);
    throw failClosed('This test can cancel only an appointment it created.');
   }
   return forwardWrite(op, url, options, payloadOf(options));
  }
  const payload = payloadOf(options);
  if (mode === 'real' && op.purpose === 'appointment-create') {
   const problems = appointmentContractErrors(payload);
   if (problems.length) {
    recordWrite(op, payload, 'rejected', 'The appointment payload does not match the production contract: ' + problems.join(', ') + '.', '', 400);
    return jsonResponse({message: 'Appointment payload is invalid: ' + problems.join(', ') + '.'}, 400);
   }
   if (!permit.appointment) {
    recordWrite(op, payload, 'rejected', 'This test is not allowed to create an appointment.', '', 409);
    throw failClosed('This test is not allowed to create an appointment.');
   }
   if (!permit.contactId || payload.contactId !== permit.contactId) {
    recordWrite(op, payload, 'rejected', 'The appointment contact does not match the designated test contact.', '', 409);
    throw failClosed('The appointment contact does not match the designated test contact.');
   }
   return forwardWrite(op, url, options, payload);
  }
  if (mode === 'real' && op.purpose === 'contact-create') {
   const next = {...payload, tags: [...new Set([...(payload.tags || []), TEST_CONTACT_TAG])]};
   const problems = contactCreateContractErrors(next);
   if (problems.length) {
    recordWrite(op, next, 'rejected', 'The contact create payload does not match the production contract: ' + problems.join(', ') + '.', '', 400);
    return jsonResponse({message: 'Contact create payload is invalid: ' + problems.join(', ') + '.'}, 400);
   }
   try {
    return await forwardWrite(op, url, {...options, body: JSON.stringify(next)}, next);
   } catch (error) {
    if (!requestTimedOut(error)) throw error;
    const found = await recoverTestContact(options.headers, next);
    if (found?.id) {
     permit.contactId = found.id;
     recordWrite(op, next, 'live', 'The contact create timed out. The test contact was already in GoHighLevel, so it was reused. No second contact was created.', found.id, 200);
     return jsonResponse({contact: found});
    }
    throw unansweredContact();
   }
  }
  if (mode === 'real' && (op.purpose === 'contact-update' || op.purpose === 'tags-add' || op.purpose === 'tags-remove' || op.purpose === 'notes-write')) {
   if (!permit.contactId || op.contactId !== permit.contactId) {
    recordWrite(op, payload, 'rejected', 'Real booking test will not change a different contact.', '', 403);
    throw failClosed('Real booking test will not change a different contact.');
   }
   return forwardWrite(op, url, options, payload);
  }
  if (mode === 'real' && op.purpose === 'task-create') {
   const syntheticId = newId('simtask');
   recordWrite(op, payload, 'simulated', 'Review tasks stay in this test and are not sent to GoHighLevel.', syntheticId, 200);
   return jsonResponse({task: {id: syntheticId, assignedTo: payload.assignedTo || ''}});
  }
  if (op.purpose === 'contact-create') {
   const problems = contactCreateContractErrors(payload);
   if (problems.length) {
    recordWrite(op, payload, 'rejected', 'The contact create payload does not match the production contract: ' + problems.join(', ') + '.', '');
    return jsonResponse({message: 'Contact create payload is invalid: ' + problems.join(', ') + '.'}, 400);
   }
   const contact = {...payload, id: newId('simcontact'), locationId: LOCATION, tags: [...payload.tags]};
   overlay.contacts[contact.id] = contact;
   const message = mode === 'blocked' ? 'Write blocked for this test. The contact was kept only in this test session and was not sent to GoHighLevel.' : 'Simulated contact response. Not sent to GoHighLevel.';
   recordWrite(op, payload, mode === 'blocked' ? 'blocked' : 'simulated', message, contact.id);
   return jsonResponse({contact});
  }
  if (op.purpose === 'appointment-create') {
   const problems = appointmentContractErrors(payload);
   if (problems.length) {
    recordWrite(op, payload, 'rejected', 'The appointment payload does not match the production contract: ' + problems.join(', ') + '.', '');
    return jsonResponse({message: 'Appointment payload is invalid: ' + problems.join(', ') + '.'}, 400);
   }
   if (isSyntheticId(payload.contactId) === false && String(payload.contactId).startsWith('sim')) {
    recordWrite(op, payload, 'rejected', 'A synthetic contact id was not in the session format, so it was not sent to GoHighLevel.', '');
    return jsonResponse({message: 'Synthetic contact id refused.'}, 400);
   }
   if (mode === 'blocked') {
    recordWrite(op, payload, 'blocked', 'Write blocked for this test.', '', 409);
    return jsonResponse({message: 'Write blocked for this test.'}, 409);
   }
   const selected = outcome;
   if (selected === 'denied') {
    recordWrite(op, payload, 'simulated', 'Simulated permission denial. Not sent to GoHighLevel. This is not proof of a live GoHighLevel response.', '');
    return jsonResponse({message: 'The token is not authorized for this scope.'}, 403);
   }
   if (selected === 'validation') {
    recordWrite(op, payload, 'simulated', 'Simulated validation rejection. Not sent to GoHighLevel.', '');
    return jsonResponse({message: 'The appointment payload was rejected by the simulated server.'}, 422);
   }
   if (selected === 'unavailable') {
    recordWrite(op, payload, 'simulated', 'Simulated slot conflict. Not sent to GoHighLevel.', '');
    return jsonResponse({message: 'The slot is no longer available.'}, 400);
   }
   if (selected === 'rate-limit') {
    recordWrite(op, payload, 'simulated', 'Simulated rate limit. Not sent to GoHighLevel.', '');
    return jsonResponse({message: 'Rate limit exceeded.'}, 429);
   }
   const appointment = {id: newId('simappt'), calendarId: payload.calendarId, contactId: payload.contactId, startTime: payload.startTime, endTime: payload.endTime, appointmentStatus: 'confirmed', description: payload.description, title: payload.title};
   if (selected === 'timeout-created' || selected === 'success') overlay.appointments.push(appointment);
   if (selected === 'timeout-created' || selected === 'timeout-missing') {
    recordWrite(op, payload, 'simulated', selected === 'timeout-created' ? 'Simulated timeout after a session-local appointment was recorded. Nothing was sent to GoHighLevel. This is not proof that GoHighLevel created a booking.' : 'Simulated timeout with no appointment recorded. Nothing was sent to GoHighLevel.', selected === 'timeout-created' ? appointment.id : '');
    throw timeoutError();
   }
   recordWrite(op, payload, 'simulated', 'Simulated appointment response. No real appointment exists. This is not proof that GoHighLevel accepted a booking.', appointment.id);
   return jsonResponse({id: appointment.id, appointment});
  }
  const contact = overlayContact(overlay, seen, op.contactId);
  if (!contact && !isSyntheticId(op.contactId)) {
   recordWrite(op, payload, 'rejected', 'The contact was not loaded in this test, so the write was not sent.', '');
   return jsonResponse({message: 'Contact write blocked because that contact was not part of this test turn.'}, 404);
  }
  if (!contact) {
   recordWrite(op, payload, 'rejected', 'The synthetic contact is not in this test session.', '');
   return jsonResponse({message: 'Simulated contact was not found in this test session.'}, 404);
  }
  let syntheticId = '';
  if (op.purpose === 'contact-update') Object.assign(contact, payload);
  if (op.purpose === 'tags-add') contact.tags = [...new Set([...(contact.tags || []), ...(payload.tags || [])])];
  if (op.purpose === 'tags-remove') contact.tags = (contact.tags || []).filter(tag => !(payload.tags || []).includes(tag));
  if (op.purpose === 'notes-write') {
   syntheticId = newId('simnote');
   (overlay.notes[contact.id] ||= []).push({id: syntheticId, body: payload.body || '', bodyText: payload.body || ''});
  }
  if (op.purpose === 'task-create') syntheticId = newId('simtask');
  const message = mode === 'blocked' ? 'Write blocked for this test. The change was kept only in this test session and was not sent to GoHighLevel.' : 'Simulated write response. Not sent to GoHighLevel.';
  recordWrite(op, payload, mode === 'blocked' ? 'blocked' : 'simulated', message, syntheticId);
  if (op.purpose === 'notes-write') return jsonResponse({note: {id: syntheticId}});
  if (op.purpose === 'task-create') return jsonResponse({task: {id: syntheticId, assignedTo: payload.assignedTo || ''}});
  if (op.purpose === 'contact-update') return jsonResponse({contact});
  return jsonResponse({});
 };
 return transport;
}
