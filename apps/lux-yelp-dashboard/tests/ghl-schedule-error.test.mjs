import test from 'node:test';
import assert from 'node:assert/strict';
import {loadLiveSchedule, scopeAdvice} from '../lib/ghl-booking.mjs';

test('an unsupported hours route is not described as a missing calendars.readonly scope', async () => {
 const iam = new Error('GHL GET /calendars/waPlu1khCOL0Slmsgx4R/schedule returned 401');
 iam.status = 401;
 iam.ghlMessage = 'This route is not yet supported by the IAM Service. Please update your IAM config.';
 assert.equal(scopeAdvice(iam, 'calendars.readonly'), '');
 const missing = new Error('GHL GET /calendars returned 401');
 missing.status = 401;
 missing.ghlMessage = 'The token is not authorized for this scope.';
 assert.match(scopeAdvice(missing, 'calendars.readonly'), /calendars\.readonly/);
 const calls = [];
 const api = async path => {
  calls.push(path.split('?')[0]);
  if (path.includes('/schedules/search')) throw iam;
  if (path.startsWith('/calendars/events')) return {events: []};
  if (path.includes('/free-slots')) return {};
  return {calendar: {id: path.split('/')[2], teamMembers: [{userId: 'user-1'}], slotDuration: 60, slotDurationUnit: 'mins', slotBuffer: 60}};
 };
 const live = await loadLiveSchedule(api, new Date('2026-12-07T16:37:00.000Z'));
 assert.equal(calls.includes('/calendars/waPlu1khCOL0Slmsgx4R/schedule'), false);
 assert.ok(calls.includes('/calendars/schedules/search'));
 assert.match(live.error, /HTTP 401/);
 assert.match(live.error, /not yet supported by the IAM/);
 assert.doesNotMatch(live.error, /needs calendars\.readonly/);
});
