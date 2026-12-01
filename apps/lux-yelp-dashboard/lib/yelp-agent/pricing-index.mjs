// Lexical index over the versioned retail snapshot in pricing.json.
// Chunks are verbatim lines. Search never paraphrases them.

const STOP = new Set('the a an for to of and or my on in is are was be do you your how much what would with about roughly just our can it this that not from have has'.split(' '));

const SECTION_HEADINGS = [
  [/^TINT:/, 'Tint'],
  [/^DETAILING:/, 'Detailing'],
  [/^CERAMIC COATING:/, 'Ceramic coating'],
  [/^VINYL WRAPS:/, 'Vinyl wraps'],
  [/^PPF:/, 'PPF'],
  [/^CHROME DELETE:/, 'Chrome delete'],
  [/^RETAIL PRICING SNAPSHOT/, 'Retail snapshot'],
  [/^SOURCE PRIORITY$/, 'Source priority'],
  [/^DATED SOURCE:/, 'Source'],
];

function tokens(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter(word => word.length > 2 && !STOP.has(word));
}

function sectionBoost(query, section) {
  const q = query.toLowerCase();
  const rules = [
    [/ceramic tint|window tint|\btint\b|windshield|sunroof|puremax|megamax|llumar/, 'Tint'],
    [/ceramic coating|paint correction|\bcoating\b/, 'Ceramic coating'],
    [/paint protection|\bppf\b|stek|dynoshield|forceshield/, 'PPF'],
    [/chrome delete|\bbadge|\bbadges\b/, 'Chrome delete'],
    [/detail|polish|\bwax\b|\bwash\b/, 'Detailing'],
    [/roof wrap|gloss[- ]black roof|black roof/, 'Roof wrap'],
    [/\bwrap\b|\bvinyl\b|\bstripe\b/, 'Vinyl wraps'],
  ];
  let score = 0;
  for (const [pattern, name] of rules) if (pattern.test(q) && section === name) score += 8;
  if (/\bceramic\b/.test(q) && !/tint|window|glass|windshield/.test(q) && !/coating|paint/.test(q)) {
    if (section === 'Tint' || section === 'Ceramic coating') score += 5;
  }
  return score;
}

function phraseBoost(query, quote) {
  const words = tokens(query);
  const hay = quote.toLowerCase();
  let score = 0;
  for (let i = 0; i < words.length - 1; i++) {
    if (hay.includes(`${words[i]} ${words[i + 1]}`)) score += 6;
  }
  return score;
}

export function buildIndex(pricing) {
  if (typeof pricing !== 'string' || pricing.length < 100) throw new Error('Pricing document unavailable');
  const lines = pricing.split('\n');
  let section = 'Pricing snapshot';
  const chunks = [];
  for (const line of lines) {
    const quote = line.trim();
    if (!quote) continue;
    if (/roof-wrap guidance/i.test(quote)) section = 'Roof wrap';
    else {
      for (const [pattern, name] of SECTION_HEADINGS) if (pattern.test(quote)) { section = name; break; }
    }
    const id = `${section.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${chunks.length}`;
    chunks.push({id, section, quote});
    if (!pricing.includes(quote)) throw new Error('Chunk is not a verbatim pricing line');
  }
  const byId = new Map(chunks.map(chunk => [chunk.id, chunk]));

  function scoreChunk(query, chunk, priceQuestion) {
    const queryTokens = tokens(query);
    const chunkTokens = new Set(tokens(chunk.quote));
    let score = sectionBoost(query, chunk.section) + phraseBoost(query, chunk.quote);
    for (const word of queryTokens) if (chunkTokens.has(word)) score += 2;
    if (priceQuestion && chunk.quote.includes('$')) score += 2;
    if (queryTokens.some(word => chunk.section.toLowerCase().includes(word))) score += 3;
    return score;
  }

  function withHeaders(hits) {
    const seen = new Set();
    const out = [];
    for (const hit of hits) {
      const header = chunks.find(chunk => chunk.section === hit.section && chunk !== hit && /:/.test(chunk.quote.slice(0, 40)));
      for (const chunk of [header, hit]) {
        if (!chunk || seen.has(chunk.id)) continue;
        seen.add(chunk.id);
        out.push(chunk);
      }
    }
    return out;
  }

  return {
    source: 'lib/yelp-agent/pricing.json',
    reviewed: 'November 29, 2026',
    chunks,
    sections() {
      const groups = [];
      for (const chunk of chunks) {
        const last = groups.at(-1);
        if (!last || last.section !== chunk.section) groups.push({section: chunk.section, chunks: [chunk]});
        else last.chunks.push(chunk);
      }
      return groups;
    },
    search(query, limit = 4) {
      const text = String(query || '').trim();
      if (text.length < 2) return [];
      const priceQuestion = /\b(price|prices|cost|much|ballpark|quote|estimate|charge|pricing|how much)\b/i.test(text);
      const ranked = chunks
        .map(chunk => ({chunk, score: scoreChunk(text, chunk, priceQuestion)}))
        .filter(item => item.score >= 4)
        .sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id))
        .slice(0, limit)
        .map(item => item.chunk);
      return withHeaders(ranked);
    },
    read(section) {
      const name = String(section || '').trim().toLowerCase();
      if (!name) return [];
      return chunks.filter(chunk => chunk.section.toLowerCase() === name || chunk.section.toLowerCase().includes(name));
    },
    get(id) { return byId.get(id) || null; },
  };
}
