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

export function linkDecision({tagged = [], phoneHits = [], emailHits = [], placeholder = false} = {}) {
 if (tagged.length > 1) return {action: 'conflict', reason: 'This Yelp lead matches more than one GoHighLevel contact.'};
 const match = resolveContactMatch({phoneHits, emailHits});
 const ours = tagged[0] || null;
 if (ours && match.action === 'reuse' && match.id === ours.id) return {action: 'keep', contactId: ours.id};
 if (ours && match.action === 'reuse' && match.id !== ours.id) {
  if (placeholder) return {action: 'adopt', contactId: match.id, previousId: ours.id};
  return {action: 'conflict', reason: 'The saved conversation contact and the phone or email match are different people.', contactId: ours.id, otherId: match.id};
 }
 if (ours && match.action === 'conflict') return {action: 'conflict', reason: match.reason, contactId: ours.id, phoneContactId: match.phoneContactId, emailContactId: match.emailContactId, phoneContactIds: match.phoneContactIds, emailContactIds: match.emailContactIds};
 if (ours) return {action: 'keep', contactId: ours.id};
 if (match.action === 'reuse') return {action: 'reuse', contactId: match.id};
 if (match.action === 'conflict') return {action: 'conflict-create', reason: match.reason, phoneContactId: match.phoneContactId, emailContactId: match.emailContactId, phoneContactIds: match.phoneContactIds, emailContactIds: match.emailContactIds};
 return {action: 'create'};
}
