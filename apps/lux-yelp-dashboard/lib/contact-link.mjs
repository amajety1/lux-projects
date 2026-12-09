export function resolveContactMatch({phoneHits = [], emailHits = []} = {}) {
 const ids = list => [...new Set(list.map(contact => contact?.id).filter(Boolean))];
 const phoneIds = ids(phoneHits);
 const emailIds = ids(emailHits);
 if (phoneIds.length > 1 || emailIds.length > 1) return {action: 'conflict', reason: 'More than one GoHighLevel contact matches that phone or email.', phoneContactIds: phoneIds, emailContactIds: emailIds};
 if (phoneIds.length === 1 && emailIds.length === 1 && phoneIds[0] !== emailIds[0]) return {action: 'conflict', reason: 'The phone and email match different GoHighLevel contacts.', phoneContactId: phoneIds[0], emailContactId: emailIds[0]};
 if (phoneIds.length === 1) return {action: 'reuse', id: phoneIds[0]};
 if (emailIds.length === 1) return {action: 'reuse', id: emailIds[0]};
 return {action: 'create'};
}

function ids(list) {
 return [...new Set((list || []).map(contact => contact?.id).filter(Boolean))];
}
function notedConflict(reason, extra = {}) {
 return {
  reason,
  phoneContactId: extra.phoneContactId || '',
  emailContactId: extra.emailContactId || '',
  otherId: extra.otherId || '',
  phoneContactIds: extra.phoneContactIds || [],
  emailContactIds: extra.emailContactIds || [],
 };
}

export function linkDecision({tagged = [], phoneHits = [], emailHits = [], placeholder = false} = {}) {
 if (tagged.length > 1) return {action: 'conflict', reason: 'This Yelp lead matches more than one GoHighLevel contact.'};
 const match = resolveContactMatch({phoneHits, emailHits});
 const ours = tagged[0] || null;
 const phoneIds = ids(phoneHits);
 const emailIds = ids(emailHits);
 if (ours) {
  // An empty shell can take a single existing person. A lead that already has a
  // contact keeps that contact even when the phone and email belong elsewhere.
  if (placeholder && match.action === 'reuse' && match.id !== ours.id) return {action: 'adopt', contactId: match.id, previousId: ours.id};
  const phoneForeign = phoneIds.some(id => id !== ours.id);
  const emailForeign = emailIds.some(id => id !== ours.id);
  if (!phoneForeign && !emailForeign) return {action: 'keep', contactId: ours.id};
  const reason = match.reason || 'The phone or email also matches a different GoHighLevel contact.';
  return {
   action: 'keep',
   contactId: ours.id,
   withheld: {phone: phoneForeign, email: emailForeign},
   noted: notedConflict(reason, {
    phoneContactId: match.phoneContactId || phoneIds.find(id => id !== ours.id) || '',
    emailContactId: match.emailContactId || emailIds.find(id => id !== ours.id) || '',
    otherId: match.action === 'reuse' && match.id !== ours.id ? match.id : '',
    phoneContactIds: match.phoneContactIds || phoneIds.filter(id => id !== ours.id),
    emailContactIds: match.emailContactIds || emailIds.filter(id => id !== ours.id),
   }),
  };
 }
 if (match.action === 'reuse') return {action: 'reuse', contactId: match.id};
 if (match.action === 'conflict') return {action: 'conflict-create', reason: match.reason, phoneContactId: match.phoneContactId, emailContactId: match.emailContactId, phoneContactIds: match.phoneContactIds, emailContactIds: match.emailContactIds, noted: notedConflict(match.reason, match), withheld: {phone: true, email: true}};
 return {action: 'create'};
}
