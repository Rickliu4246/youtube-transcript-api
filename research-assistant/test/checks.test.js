import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNumbers, gradeFinding, calculate, checkDeck } from '../lib/checks.js';

const values = (s) => parseNumbers(s).map((n) => n.value);
const F = (id, claim) => ({ id, claim, source_date: '2026-01-10' });
const slide = (o) => ({ layout: 'statement', title: '標題', source_refs: ['Q1-1'], notes: '', ...o });
const messages = (slides, findings, ctx) => checkDeck(slides, findings, ctx).map((i) => i.message);

test('數字會換算中英文單位與全形', () => {
  assert.deepEqual(values('23,299,132 人'), [23299132]);
  assert.deepEqual(values('2,329萬9,132人'), [23299132]);
  assert.deepEqual(values('1億2,000萬'), [120000000]);
  assert.deepEqual(values('$4.2 billion、３９％'), [4200000000, 39]);
  assert.deepEqual(values('2026 Beijing 5 km'), [2026, 5]);
});

test('四捨五入算對，差太多算錯', () => {
  const f = [F('Q1-1', '總人口 23,299,132 人')];
  assert.deepEqual(messages([slide({ title: '人口 2,330 萬' })], f), []);
  assert.deepEqual(messages([slide({ title: '人口約 2,300 萬' })], f), []);
  assert.deepEqual(messages([slide({ title: '人口 2,300 萬' })], f), ['2,300 萬 在研究裡找不到']);
  assert.deepEqual(messages([slide({ title: '人口 2,400 萬' })], f), ['2,400 萬 在研究裡找不到']);
});

test('數字沒被這一頁引用時會提醒，題目裡的數字不用出處', () => {
  const f = [F('Q1-1', '甲 40%'), F('Q2-1', '乙 55%')];
  assert.deepEqual(messages([slide({ title: '乙是 55%' })], f), ['55% 研究裡有，但這頁沒引用那條資料']);
  assert.deepEqual(messages([slide({ title: '2030 年的 3 個重點' })], f, '2030 年會怎樣'), []);
  assert.deepEqual(messages([slide({ notes: '其實是 77%' })], f), ['講稿的 77% 在研究裡找不到']);
});

test('長條圖用真正畫出來的數值檢查', () => {
  const f = [F('Q1-1', '甲營收 145.8 億')];
  const bars = (value) => slide({ layout: 'bars', bars: { unit: ' 億', items: [{ label: '甲', value }] } });
  assert.deepEqual(messages([bars(145.8)], f), []);
  assert.deepEqual(messages([bars(154.8)], f), ['154.8 億 在研究裡找不到']);
  const wordy = slide({ layout: 'bars', bars: { unit: ' 億（十二個月合計）', items: [{ label: '甲', value: 145.8 }] } });
  assert.match(messages([wordy], f)[0], /單位太長/);
});

test('自己算的數字會驗算', () => {
  const f = [F('Q1-1', '從 145.8 億掉到 57 億')];
  const d = (value, formula) => slide({ title: `只剩 ${value}`, derived: [{ value, formula }] });
  assert.deepEqual(messages([d('39%', '57 / 145.8 * 100')], f), []);
  assert.match(messages([d('49%', '57 / 145.8 * 100')], f)[0], /驗算不符/);
  assert.match(messages([d('39%', '58.3 / 149.5 * 100')], f)[0], /研究裡沒有的數字/);
  assert.match(messages([d('39%', 'process.exit()')], f)[0], /無法驗算/);
});

test('calculate 遵守先乘除後加減', () => {
  assert.equal(calculate('(10 - 4) / 3 + 2 × 5'), 12);
  assert.throws(() => calculate('1 / 0'));
  assert.throws(() => calculate('1 2'));
});

test('出處分級看實際紀錄，不看模型自稱', () => {
  const log = {
    pages: [{ url: 'https://www.a.com/x/', text: '總人口數為 23,299,132 人' }],
    searchText: 'Links: [{"title":"b","url":"https://b.com/y"}]',
  };
  const g = (claim, source_url) => gradeFinding({ claim, source_url }, log);
  assert.equal(g('人口 2,330 萬', 'http://a.com/x'), 'verified');
  assert.equal(g('人口 2,500 萬', 'https://a.com/x'), 'opened');
  assert.equal(g('人口 2,330 萬', 'https://b.com/y'), 'search');
  assert.equal(g('人口 2,330 萬', 'https://made-up.com'), 'unseen');
  assert.equal(g('人口', 'javascript:alert(1)'), 'unseen');
});

test('年份和案號不拿來比對，自己試算的不算有出處', () => {
  const log = { pages: [{ url: 'https://a.com', text: '判賠 120 萬元；年增 7%' }], searchText: '' };
  const g = (claim, kind = 'fact') => gradeFinding({ claim, kind, source_url: 'https://a.com' }, log);
  assert.equal(g('2025 年 113年度訴字第855號判賠 120 萬元'), 'verified');
  assert.equal(g('2025 年判賠 130 萬元'), 'opened');
  assert.equal(g('營收 2,025 萬元'), 'opened');
  assert.equal(g('每天要賣 120 萬元', 'calc'), 'calc');
  const f = [{ ...F('Q1-1', '每天要賣 356 杯'), kind: 'calc' }];
  assert.match(messages([slide({ title: '每天賣 356 杯才回本' })], f)[0], /寫明是試算/);
  assert.deepEqual(messages([slide({ title: '試算每天賣 356 杯才回本' })], f), []);
});

test('缺內容的版型會被抓出來', () => {
  assert.match(messages([slide({ layout: 'bars' })], [F('Q1-1', 'x')])[0], /缺少 bars/);
  assert.match(messages([slide({ layout: 'table', table: { columns: ['a', 'b'], rows: [['1']] } })], [F('Q1-1', 'x')])[0], /欄數/);
});
