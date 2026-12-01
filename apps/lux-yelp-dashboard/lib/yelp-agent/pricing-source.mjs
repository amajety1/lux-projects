const HEADINGS = /^(SOURCE PRIORITY|RETAIL PRICING SNAPSHOT(?: \(USD\))?|TINT:|DETAILING:|CERAMIC COATING:|VINYL WRAPS:|PPF:|CHROME DELETE:)/;

export function pricingPassages(pricing) {
 const passages = [];
 let section = 'Pricing snapshot';
 let sectionLead = '';
 for (const line of String(pricing || '').split('\n')) {
  const raw = line.trim();
  if (!raw) continue;
  const quote = raw.replace(/^- /, '');
  if (HEADINGS.test(raw)) {
   section = raw.replace(/:.*/, '').replace(/ \(USD\)$/, '');
   sectionLead = raw;
  }
  if (quote.length < 12) continue;
  passages.push({section, sectionLead: sectionLead && sectionLead !== raw ? sectionLead : '', quote});
 }
 return passages;
}

export function locateEvidence(quote, pricing) {
 const norm = value => String(value || '').replace(/\s+/g, ' ').trim();
 const needle = norm(quote);
 if (needle.length < 8 || !norm(pricing).includes(needle)) return {verified: false, section: '', sectionLead: '', quote: typeof quote === 'string' ? quote : ''};
 const hit = pricingPassages(pricing).find(passage => {
  const text = norm(passage.quote);
  return text.includes(needle) || needle.includes(text);
 });
 return {verified: true, section: hit?.section || 'Pricing snapshot', sectionLead: hit?.sectionLead || '', quote};
}
