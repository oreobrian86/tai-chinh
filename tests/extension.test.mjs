import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load() {
  let now = Date.parse('2026-12-14T02:00:00Z');
  const store = {}; const L = n => ({ fns: [], addListener(f) { this.fns.push(f); }, name: n });
  const ev = { focus: L(), act: L(), upd: L(), idle: L(), alarm: L(), msg: L(), start: L() };
  const env = { focused: true, idle: 'active', tab: { id: 1, url: 'http://127.0.0.1:8767/', active: true }, updates: [], notes: [] };
  const chrome = {
    runtime: { id: 'ext', getURL: p => 'chrome-extension://ext/' + p, onMessage: ev.msg, onStartup: ev.start, getManifest: () => ({ version: '1' }) },
    storage: { local: { get: async () => structuredClone(store), set: async o => { Object.assign(store, structuredClone(o)); } } },
    idle: { queryState: async () => env.idle, setDetectionInterval() { }, onStateChanged: ev.idle },
    windows: { getLastFocused: async () => ({ id: 1, focused: env.focused }), onFocusChanged: ev.focus },
    tabs: { query: async () => [env.tab], get: async () => env.tab, update: async (id, o) => { env.updates.push(o.url); env.tab = { ...env.tab, url: o.url }; },
      onActivated: ev.act, onUpdated: ev.upd },
    alarms: { create() { }, onAlarm: ev.alarm },
    notifications: { create: (id, o) => env.notes.push(o.message) },
  };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { a.length ? super(...a) : super(now); } static now() { return now; } }
  const ctx = vm.createContext({ chrome, Date: FakeDate, console, URL, structuredClone, setTimeout, Promise, Object, Math, Number, String, JSON, Array });
  vm.runInContext(fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8'), ctx);
  const settle = () => new Promise(r => setTimeout(r, 20));
  const fire = async (e, ...a) => { e.fns.forEach(f => f(...a)); await settle(); };
  const send = m => new Promise(res => { ev.msg.fns[0](m, { id: 'ext' }, res); });
  const advance = async min => { for (let i = 0; i < min; i++) { now += 60000; await fire(ev.alarm, { name: 'tick' }); } };
  return { env, ev, fire, send, advance, store, get now() { return now; }, set now(v) { now = v; } };
}
const SET = { distract_sites: ['youtube.com', 'facebook.com'], block_on_timer: false, block_on_pomodoro: true, nudge_minutes: 3 };

test('đo đúng: ngoài trình duyệt = làm, YouTube = xao nhãng, không đụng máy = nghỉ', async () => {
  const x = load();
  const t0 = x.now;
  await x.send({ type: 'state', running: { id: 'L1', started_at: new Date(t0).toISOString(), title: 'Dựng · Cưới Linh' }, focus: false, settings: SET, appUrl: 'http://127.0.0.1:8767/' });
  await x.advance(5);                                     // 5 phút trên trang app (browse)
  x.env.focused = false; await x.fire(x.ev.focus, -1);    // sang Premiere
  await x.advance(30);
  x.env.focused = true; x.env.tab = { id: 2, url: 'https://m.youtube.com/watch?v=1', active: true }; await x.fire(x.ev.act, { tabId: 2 });
  await x.advance(12);                                    // 12 phút YouTube
  x.env.idle = 'idle'; await x.fire(x.ev.idle, 'idle');
  await x.advance(10);                                    // 10 phút không đụng máy
  x.env.idle = 'active'; x.env.focused = false; await x.fire(x.ev.idle, 'active');
  await x.advance(3);
  const [r] = await x.send({ type: 'report', logs: [{ id: 'L1', started_at: new Date(t0).toISOString(), ended_at: new Date(t0 + 60 * 60000).toISOString() }] });
  assert.deepEqual([r.browse_min, r.outside_min, r.distract_min, r.idle_min], [5, 33, 12, 10]);
  assert.equal(JSON.stringify(r.top), JSON.stringify([{ domain: 'youtube.com', min: 12 }]));
  // nhắc sau 3 phút lướt liên tục, mỗi 3 phút nhắc lại
  assert.equal(x.env.notes.length, 4);
  assert.match(x.env.notes[0], /youtube\.com 3 phút/);
});

test('chỉ tính trong khoảng của lần bấm giờ; sau khi app báo dừng thì không ghi nữa', async () => {
  const x = load();
  const t0 = x.now;
  await x.send({ type: 'state', running: { id: 'L2', started_at: new Date(t0).toISOString(), title: 'A' }, focus: false, settings: SET, appUrl: 'http://127.0.0.1:8767/' });
  x.env.tab = { id: 2, url: 'https://www.facebook.com/', active: true }; await x.fire(x.ev.act, { tabId: 2 });
  await x.advance(20);
  await x.send({ type: 'state', running: null, focus: false, settings: SET });
  await x.advance(30);  // lướt tiếp sau khi dừng: không tính
  const [r] = await x.send({ type: 'report', logs: [{ id: 'L2', started_at: new Date(t0).toISOString(), ended_at: new Date(t0 + 15 * 60000).toISOString() }] });
  assert.equal(r.distract_min, 15);  // cắt theo giờ dừng thật (dừng trên điện thoại lúc phút 15)
  await x.send({ type: 'ack', ids: ['L2'] });
  const [r2] = await x.send({ type: 'report', logs: [{ id: 'L2', started_at: new Date(t0).toISOString(), ended_at: null }] });
  assert.equal(r2.has_data, false);
});

test('trình duyệt tắt / máy ngủ giữa chừng: không cộng khoảng trống vào trang đang mở', async () => {
  const x = load();
  const t0 = x.now;
  await x.send({ type: 'state', running: { id: 'L3', started_at: new Date(t0).toISOString(), title: 'A' }, focus: false, settings: SET, appUrl: 'http://127.0.0.1:8767/' });
  x.env.tab = { id: 2, url: 'https://youtube.com/', active: true }; await x.fire(x.ev.act, { tabId: 2 });
  await x.advance(4);
  x.now += 120 * 60000;                                   // 2 tiếng không có tín hiệu nào
  x.env.focused = false; await x.fire(x.ev.start);
  await x.advance(2);
  const [r] = await x.send({ type: 'report', logs: [{ id: 'L3', started_at: new Date(t0).toISOString(), ended_at: null }] });
  assert.equal(r.distract_min, 4);
  assert.equal(r.outside_min, 2);
});

test('chặn khi Pomodoro: mở YouTube bị chuyển sang trang chặn; "mở tạm 5 phút" thì cho qua', async () => {
  const x = load();
  await x.send({ type: 'state', running: { id: 'L4', started_at: new Date(x.now).toISOString(), title: 'Dựng' }, focus: true, settings: SET, appUrl: 'http://127.0.0.1:8767/' });
  x.env.tab = { id: 3, url: 'https://www.youtube.com/', active: true };
  await x.fire(x.ev.upd, 3, { url: 'https://www.youtube.com/' }, x.env.tab);
  assert.equal(x.env.updates.length, 1);
  assert.match(x.env.updates[0], /^chrome-extension:\/\/ext\/blocked\.html\?u=https%3A%2F%2Fwww\.youtube\.com/);
  await x.send({ type: 'allow', minutes: 5 });
  x.env.tab = { id: 3, url: 'https://www.youtube.com/', active: true };
  await x.fire(x.ev.upd, 3, { url: 'https://www.youtube.com/' }, x.env.tab);
  assert.equal(x.env.updates.length, 1);
  await x.advance(6);
  await x.fire(x.ev.upd, 3, { url: 'https://www.youtube.com/x' }, x.env.tab);
  assert.equal(x.env.updates.length, 2);
  // hết Pomodoro (nghỉ) hoặc bấm giờ thường: chỉ theo dõi, không chặn
  await x.send({ type: 'state', running: { id: 'L4', started_at: new Date(x.now).toISOString(), title: 'Dựng' }, focus: false, settings: SET });
  x.env.tab = { id: 3, url: 'https://facebook.com/', active: true };
  await x.fire(x.ev.upd, 3, { url: 'https://facebook.com/' }, x.env.tab);
  assert.equal(x.env.updates.length, 2);
  // trang không thuộc danh sách: không bao giờ chặn
  await x.send({ type: 'state', running: { id: 'L4', started_at: new Date(x.now).toISOString(), title: 'Dựng' }, focus: true, settings: SET });
  await x.fire(x.ev.upd, 3, { url: 'https://drive.google.com/' }, { id: 3, url: 'https://drive.google.com/', active: true });
  assert.equal(x.env.updates.length, 3);  // lần này là facebook.com đang mở (được quét lại khi bật chặn)
  assert.ok(!x.env.updates.some(u => u.includes('drive.google.com')));
});
