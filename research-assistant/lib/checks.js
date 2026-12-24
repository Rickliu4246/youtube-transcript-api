// 不靠模型自己說「我查過了」：數字、出處、版面都由程式核對。
const UNITS = {
  百: 1e2, 千: 1e3, 萬: 1e4, 万: 1e4, 百萬: 1e6, 千萬: 1e7, 億: 1e8, 亿: 1e8, 兆: 1e12,
  k: 1e3, m: 1e6, b: 1e9, thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12,
  成: 10, '%': 1, 倍: 1,
};
const NUM = /(\d[\d,]*(?:\.\d+)?)\s*(百萬|千萬|兆|億|亿|萬|万|千|百|%|成|倍|thousand|million|billion|trillion|[kmb](?![a-z]))?/gi;
const APPROX = /(約|近|逾|破|超過|上看|大概|左右)\s*$/;

/** 取出文字裡的數字，換算單位，並算出「寫成這樣」容許的四捨五入誤差。 */
export function parseNumbers(input) {
  const text = String(input ?? '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/，(?=\d{3}(?!\d))/g, ',').replace(/％/g, '%').replace(/．/g, '.');
  const found = [];
  for (const m of text.matchAll(NUM)) {
    const digits = m[1].replace(/,+$/, '').replace(/,/g, '');
    const unit = (m[2] ?? '').toLowerCase();
    const mult = UNITS[unit] ?? 1;
    const decimals = digits.split('.')[1]?.length ?? 0;
    let step = 10 ** -decimals;
    if (!decimals && APPROX.test(text.slice(0, m.index))) step = 10 ** (digits.match(/0*$/)[0].length);
    const n = {
      raw: m[0].trim().replace(/,+$/, ''), unit, mult,
      value: Number(digits) * mult,
      tol: step * mult * 0.5000001,
      end: m.index + m[0].length, start: m.index, integer: decimals === 0,
    };
    // 「1億2,000萬」「2,329萬9,132」是同一個數字
    const prev = found.at(-1);
    if (prev && prev.end === n.start && prev.integer && prev.mult >= 1e4 && n.mult < prev.mult && n.value < prev.mult && !['%', '成', '倍'].includes(unit)) {
      Object.assign(prev, { raw: prev.raw + n.raw, value: prev.value + n.value, tol: n.tol, end: n.end, mult: n.mult });
    } else found.push(n);
  }
  return found;
}

// 「3 個重點」「12 月」這類小整數不必有出處；帶 %、億、倍 的就要。
const needsSource = (n) => !(n.integer && !n.unit && n.value <= 12);
const sameNumber = (n, pool) => pool.some((p) => Math.abs(n.value - p.value) <= Math.max(n.tol, Math.abs(p.value) * 1e-9));

export function normalizeUrl(url) {
  try {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname).replace(/\/+$/, '');
    return (u.hostname.replace(/^www\./, '') + path + u.search).toLowerCase();
  } catch { return ''; }
}

/**
 * verified：開過原文，而且這條的數字都在原文裡
 * opened  ：開過原文，但有數字對不上（或沒有數字可對）
 * search  ：只在搜尋結果看過
 * unseen  ：整個過程沒出現過這個網址，不採用
 * calc    ：研究員自己試算的，不是來源原文
 */
export function gradeFinding(finding, { pages, searchText }) {
  if (finding.kind === 'calc') return 'calc';
  const key = normalizeUrl(finding.source_url);
  if (!key) return 'unseen';
  const text = pages.filter((p) => normalizeUrl(p.url) === key).map((p) => p.text).join('\n');
  if (text) {
    // 年月日和案號不算數據，不拿來比對
    const claim = finding.claim.replace(/(19|20)\d\d(?=\s*(年|[-/.]\d|[^\d,.%\w]))|\d+\s*(年度|年(?!增|減)|月|日|號)/g, ' ');
    const nums = parseNumbers(claim).filter(needsSource);
    const pool = parseNumbers(text);
    return nums.length && nums.every((n) => sameNumber(n, pool)) ? 'verified' : 'opened';
  }
  const seen = (searchText.match(/https?:\/\/[^\s"'<>)\]}\\]+/g) ?? []).some((u) => normalizeUrl(u) === key);
  return seen ? 'search' : 'unseen';
}

/** 只會加減乘除和括號的計算機，用來驗算簡報裡「自己算的」數字。 */
export function calculate(formula) {
  const tokens = String(formula).replace(/,/g, '').replace(/×/g, '*').replace(/÷/g, '/').match(/\d+(?:\.\d+)?|[-+*/()]|\S/g) ?? [];
  let i = 0;
  const atom = () => {
    const t = tokens[i++];
    if (t === '(') {
      const v = sum();
      if (tokens[i++] !== ')') throw new Error('括號不成對');
      return v;
    }
    if (t === '-') return -atom();
    if (!/^\d/.test(t ?? '')) throw new Error('看不懂的算式');
    return Number(t);
  };
  const product = () => {
    let v = atom();
    while (tokens[i] === '*' || tokens[i] === '/') v = tokens[i++] === '*' ? v * atom() : v / atom();
    return v;
  };
  const sum = () => {
    let v = product();
    while (tokens[i] === '+' || tokens[i] === '-') v = tokens[i++] === '+' ? v + product() : v - product();
    return v;
  };
  const v = sum();
  if (i !== tokens.length || !Number.isFinite(v)) throw new Error('看不懂的算式');
  return v;
}

export const textWidth = (s) => [...String(s ?? '')].reduce((w, c) => w + (c.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0);

const REQUIRED = { big_number: 'big_number', bars: 'bars', compare: 'compare', timeline: 'timeline', points: 'points', table: 'table' };

/** 這一頁畫面上看得到的字（講稿另外算）。只算該版型真的會畫出來的欄位。 */
export function slideTexts(s) {
  const t = [s.title, s.subtitle, s.takeaway];
  const body = s[REQUIRED[s.layout]];
  if (s.layout === 'bars') for (const b of body?.items ?? []) t.push(b.label, `${b.value}${body.unit}`);
  else if (body) (function walk(v) {
    if (typeof v === 'string') t.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  })(body);
  return t.filter(Boolean);
}

export function checkDeck(slides, findings, context = '') {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const poolOf = (list) => list.flatMap((f) => parseNumbers(`${f.claim}\n${f.source_date ?? ''}`));
  const everything = poolOf(findings);
  const given = parseNumbers(context);
  const issues = [];

  slides.forEach((s, index) => {
    const add = (type, message) => issues.push({ slide: index, type, message });

    const field = REQUIRED[s.layout];
    const body = s[field];
    if (field && !(Array.isArray(body) ? body.length : body && (body.items ?? body.rows ?? [1]).length)) add('layout', `版型是 ${s.layout}，但缺少 ${field} 內容`);
    if (s.layout === 'bars' && body?.items?.some((b) => b.value < 0)) add('layout', '長條圖不能放負數，請改用表格');
    if (s.layout === 'bars' && textWidth(body?.unit) > 6) add('layout', '長條圖的單位太長，只留單位，說明改放 takeaway');
    if (s.layout === 'table' && body?.rows?.some((r) => r.length !== body.columns.length)) add('layout', '表格每一列的欄數不一致');

    const refs = s.source_refs ?? [];
    for (const id of refs) if (!byId.has(id)) add('source', `引用了不存在的資料 ${id}`);
    const cited = poolOf(refs.map((id) => byId.get(id)).filter(Boolean));

    if (refs.some((id) => byId.get(id)?.kind === 'calc') && !/試算|估|假設|推算/.test(slideTexts(s).join(''))) add('source', '用了自己試算的數字，畫面上要寫明是試算');

    const derived = [];
    for (const d of s.derived ?? []) {
      try {
        const inputs = parseNumbers(d.formula).filter((n) => ![1, 100].includes(n.value));
        const missing = inputs.filter((n) => !everything.some((p) => sameNumber(n, [p, { value: p.value / p.mult }])));
        const shown = parseNumbers(d.value);
        const answer = calculate(d.formula);
        if (missing.length) add('number', `算式 ${d.formula} 用了研究裡沒有的數字：${missing.map((n) => n.raw).join('、')}`);
        else if (!shown.length || !shown.some((n) => Math.abs(n.value - Math.abs(answer)) <= n.tol || Math.abs(n.value / n.mult - Math.abs(answer)) <= n.tol / n.mult)) {
          add('number', `驗算不符：${d.formula} = ${Number(answer.toFixed(4))}，簡報寫 ${d.value}`);
        } else derived.push(...shown);
      } catch (e) { add('number', `無法驗算「${d.formula}」：${e.message}`); }
    }

    const flagged = new Set();
    for (const [where, texts] of [['', slideTexts(s)], ['講稿的 ', [s.notes]]]) {
      for (const n of texts.flatMap(parseNumbers).filter(needsSource)) {
        if (flagged.has(n.raw) || sameNumber(n, [...cited, ...derived, ...given])) continue;
        flagged.add(n.raw);
        add('number', sameNumber(n, everything) ? `${where}${n.raw} 研究裡有，但這頁沒引用那條資料` : `${where}${n.raw} 在研究裡找不到`);
      }
    }

    if (textWidth(s.title) > 40) add('length', '標題太長，超過兩行');
    if ((s.points?.length ?? 0) > 5) add('length', '重點超過 5 條');
    if ((s.bars?.items?.length ?? 0) > 8) add('length', '長條超過 8 條');
    if ((s.table?.rows?.length ?? 0) > 7) add('length', '表格超過 7 列');
    if ((s.timeline?.length ?? 0) > 6) add('length', '時間軸超過 6 點');
    if (slideTexts(s).reduce((w, t) => w + textWidth(t), 0) > 260) add('length', '整頁字太多，投影時看不清楚');
  });
  return issues;
}
