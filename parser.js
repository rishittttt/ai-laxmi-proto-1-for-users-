(function(){
// Free, offline understanding of Hindi / Hinglish shopkeeper sentences.
// No API key needed.

const DEV = '०१२३४५६७८९';
const NW = { ek: 1, एक: 1, do: 2, दो: 2, teen: 3, तीन: 3, char: 4, chaar: 4, चार: 4, paanch: 5, panch: 5, पांच: 5, chhe: 6, saat: 7, सात: 7, aath: 8, आठ: 8, nau: 9, नौ: 9, das: 10, दस: 10 };
const NWR = Object.keys(NW).join('|');
const UNIT = 'kg|kilo|gram|gm|meter|mtr|metre|piece|pcs|pc|bori|packet|pkt|dozen|jar|litre|ltr|bag|set|मीटर|किलो|पीस';
const STOP = new Set(['aaj', 'sabka', 'sab', 'mera', 'meri', 'kitna', 'kitni', 'kya', 'hisaab', 'munafa', 'bikri']);
const ISTOP = new Set(
  'diya diye do likh likho ka ke ki ko bill parcha banao bhejo bhej whatsapp par rupaye rupee rs udhar cash aaj mujhe de dena dijiye chahiye hai ne ji jee per hisaab hisab bhav rate jod jodo jodna add दिया दिये का के की को बिल जी उधार'.split(' ')
);

const cap = (s) => s.replace(/(^|\s)([a-z\u0900-\u097f])/g, (m, a, b) => a + b.toUpperCase());

function normalize(t) {
  t = t
    .toLowerCase()
    .replace(/[०-९]/g, (d) => DEV.indexOf(d))
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/₹/g, ' ');
  t = t.replace(new RegExp(`(?:(\\d+)|(${NWR}))\\s*(sau|सौ|hazar|hazaar|हज़ार|हजार)`, 'g'), (m, d, w, u) =>
    String((d ? +d : NW[w]) * (/sau|सौ/.test(u) ? 100 : 1000))
  );
  return t.replace(new RegExp(`(^|\\s)(${NWR})(?=\\s*(?:${UNIT}))`, 'g'), (m, sp, w) => sp + NW[w]);
}

function phoneFrom(t) {
  let d = normalize(t).replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d[0] === '0') d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

function makeCtx(customers) {
  const list = (customers || []).map((c) => ({ k: c.name_key, n: c.name }));
  const keys = () => list.map((c) => c.k);
  const nameOf = (k) => (list.find((c) => c.k === k) || { n: cap(k) }).n;
  return { keys, nameOf };
}

function findCust(t, ctx) {
  for (const k of ctx.keys()) if (t.includes(k)) return { k, n: ctx.nameOf(k) };
  for (const k of ctx.keys()) {
    const f = k.split(' ')[0];
    if (f.length > 2 && new RegExp('(^|\\s)' + f.replace(/[^\w\u0900-\u097f]/g, '') + '(\\s|$)').test(t)) {
      return { k, n: ctx.nameOf(k) };
    }
  }
  const m = t.match(/^\s*([a-z\u0900-\u097f]+(?:\s[a-z\u0900-\u097f]+){0,2}?)\s+(?:ji\s+|जी\s+)?(ko|ne|ka|ki|को|ने|का|की)\s/);
  if (m) {
    const w = m[1].replace(/\s+(ji|जी)$/, '').trim();
    const p = m[2];
    if (w && !STOP.has(w.split(' ')[0]) && (/^(ko|ne|को|ने)$/.test(p) || /baaki|बाकी|number|नंबर|khata/.test(t))) {
      return { k: w, n: cap(w), isNew: true };
    }
  }
  return null;
}

function parseItems(t, c, prices) {
  let s = t;
  if (c) {
    const m = s.match(/^.*?\s(?:ko|को|ne|ने)\s/);
    if (m && m[0].includes(c.k.split(' ')[0])) s = s.slice(m[0].length);
  }
  const out = { items: [], ask: null };
  for (const seg of s.split(/\s+(?:aur|और|plus)\s+|\s*[,+]\s*/)) {
    const per = /\bper\b|hisaab|hisab|bhav|rate/.test(seg);
    const um = seg.match(new RegExp('(\\d+(?:\\.\\d+)?)\\s*(' + UNIT + ')(?![a-z\\u0900-\\u097f])'));
    let q = 1;
    let u = 'pc';
    let rest = seg;
    if (um) {
      q = +um[1];
      u = um[2];
      rest = seg.replace(um[0], ' ');
    }
    const pm = rest.match(/\d+(?:\.\d+)?/);
    const price = pm ? +pm[0] : null;
    if (pm) rest = rest.replace(pm[0], ' ');
    const name = rest
      .replace(/[^a-z\u0900-\u097f\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !ISTOP.has(w))
      .join(' ');
    if (!name || q <= 0) continue;
    let total;
    if (price == null) {
      if (!um) continue;
      const r = prices[name];
      if (r == null) {
        out.ask = `“${cap(name)}” ka paisa bhi bataiye 🙏`;
        continue;
      }
      total = r * q;
    } else {
      total = per ? price * q : price;
    }
    out.items.push({ n: cap(name), q, u, total });
  }
  return out;
}

function understand(raw, { customers = [], prices = {} } = {}) {
  const t = normalize(String(raw || ''));
  const ctx = makeCtx(customers);
  const c = findCust(t, ctx);
  const nums = t.match(/\d+(?:\.\d+)?/g) || [];
  const hasU = new RegExp('\\d\\s*(?:' + UNIT + ')(?![a-z\\u0900-\\u097f])').test(t);

  if (c && /number|नंबर|नम्बर|whatsapp/.test(t)) {
    const p = phoneFrom(t);
    if (p) return { k: 'ph', c, p };
  }
  if (/kharcha|kharch|खर्च/.test(t) && nums.length) {
    const label =
      cap(
        t
          .split(/\s+/)
          .filter((w) => w && !ISTOP.has(w) && !/\d|kharch|खर्च/.test(w))
          .join(' ')
      ) || 'Kharcha';
    return { k: 'exp', amt: +nums[0], label };
  }
  if (c && nums.length && !hasU && !/udhar|उधार/.test(t) && /jama|जमा|received|paid|mile|diye|दिए|दिये|\bne\b/.test(t)) {
    return { k: 'pay', c, amt: +nums[0] };
  }
  if (!nums.length && /munafa|bikri|hisaab|हिसाब|बिक्री|summary|aaj/.test(t) && !/baaki|बाकी/.test(t)) return { k: 'sum' };
  if (!nums.length && /baaki|बाकी|khata|खाता/.test(t)) return c ? { k: 'bal', c } : { k: 'dues' };

  const r = parseItems(t, c, prices);
  if (r.items.length) return { k: 'bill', c, items: r.items, credit: /udhar|उधार/.test(t) };
  return r.ask ? { k: 'ask', m: r.ask } : { k: 'none' };
}
window.LaxmiParser={understand,normalize,phoneFrom,cap};
})();
