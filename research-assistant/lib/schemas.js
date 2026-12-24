const str = { type: 'string' };
const num = { type: 'number' };
const int = { type: 'integer' };
const arr = (items) => ({ type: 'array', items });
const obj = (properties, optional = []) => ({
  type: 'object', properties, additionalProperties: false,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
});

export const LAYOUTS = ['cover', 'statement', 'big_number', 'bars', 'compare', 'timeline', 'points', 'table', 'closing'];

const side = obj({ heading: str, points: arr(str) });
export const slideSchema = obj({
  layout: { type: 'string', enum: LAYOUTS },
  title: str,
  subtitle: str,
  big_number: obj({ value: str, label: str, context: str }),
  bars: obj({ unit: str, items: arr(obj({ label: str, value: num, highlight: { type: 'boolean' } })) }),
  compare: obj({ left: side, right: side }),
  timeline: arr(obj({ when: str, what: str })),
  points: arr(obj({ heading: str, body: str })),
  table: obj({ columns: arr(str), rows: arr(arr(str)) }),
  takeaway: str,
  source_refs: arr(str),
  derived: arr(obj({ value: str, formula: str })),
  notes: str,
}, ['subtitle', 'big_number', 'bars', 'compare', 'timeline', 'points', 'table', 'takeaway']);

export const schemas = {
  clarify: obj({
    understanding: str,
    questions: arr(obj({ question: str, why: str, options: arr(str), recommended: int })),
  }),
  plan: obj({
    title: str, audience: str, assumptions: arr(str),
    questions: arr(obj({ question: str, why: str })),
  }),
  research: obj({
    answer: str,
    findings: arr(obj({
      claim: str,
      kind: { type: 'string', enum: ['fact', 'estimate', 'opinion', 'calc'] },
      source_title: str, source_url: str, source_date: str,
    })),
    gaps: arr(str),
  }),
  deck: obj({ title: str, slides: arr(slideSchema) }),
  review: obj({
    main_point: str,
    issues: arr(obj({ slide: int, problem: str, suggestion: str })),
  }),
  revise: obj({ changes: arr(obj({ slide: int, content: slideSchema })) }),
  pitch: obj({
    one_line: str,
    argument: arr(obj({ claim: str, slides: arr(int), missing: str })),
    questions: arr(obj({ question: str, answer: str, source_refs: arr(str) })),
  }),
};
