// Kiểm thử phần tăng tốc: tải nhẹ (bỏ nhật ký), đồng bộ lịch không ghi khi không có gì đổi.
import { test } from 'node:test';
import { assert, makeApp, TODAY } from './helpers.mjs';
import { Api } from '../js/core/router.js';
import { DataSession, MemoryStore } from '../js/core/store.js';
import { addDays } from '../js/core/finance.js';

test('lượt tải thường bỏ nhật ký, nhưng xuất JSON và khôi phục vẫn đủ', async () => {
  const c = await makeApp();
  const cash = (await c.accounts())['Tiền mặt'].id;
  await c.post('/api/transactions', { kind: 'expense', amount: 45_000, account_id: cash, description: 'ăn trưa' });
  await c.session.refresh();
  assert.equal(c.session.db.all('audit_log').length, 0);  // không tải nhật ký
  const all = JSON.parse((await c.get('/api/export/all.json')).__download.content);
  assert.ok(all.audit_log.length >= 2);
  // ghi tiếp sau khi tải nhẹ: nhật ký vẫn được ghi thêm đúng chỗ, không đè dòng cũ
  await c.post('/api/transactions', { kind: 'expense', amount: 30_000, account_id: cash });
  const full = await c.store.load();
  assert.equal(full.audit_log.length, all.audit_log.length + 1);
  assert.ok(full.audit_log.every(r => r.id));
});

test('khôi phục từ JSON khi Sheet đang có nhiều nhật ký hơn: không sót dòng cũ', async () => {
  const c = await makeApp();
  const cash = (await c.accounts())['Tiền mặt'].id;
  const snap = (await c.get('/api/export/all.json')).__download.content;
  for (let i = 0; i < 5; i++) await c.post('/api/transactions', { kind: 'expense', amount: 10_000, account_id: cash });
  const store = c.store;
  const { Backups } = await import('../js/core/backups.js');
  // MemoryStore không có backup(): giả lập bản sao an toàn
  store.backup = async () => ({ name: 'an-toan' });
  await new Backups(store, c.session).restore({ json: snap });
  const after = await store.load();
  assert.equal(after.transactions.length, 0);
  assert.equal(after.audit_log.length, JSON.parse(snap).audit_log.length);
});

function fakeCalendar(events) {
  return {
    canRead: () => true, canReadTasks: () => true,
    listCalendars: async () => [{ id: 'me@x', name: 'Tôi', primary: true }],
    listRange: async () => events,
    listTasks: async () => new Map(),
    ensureCalendar: async id => id || 'app-cal',
    sync: async () => ({ created: 0, updated: 0, deleted: 0, unchanged: 0 }),
  };
}

test('đồng bộ Google Calendar: lần sau không có gì đổi thì không ghi lên Sheet', async () => {
  const store = new MemoryStore();
  const session = new DataSession(store);
  const ev = { id: 'e1', status: 'confirmed', summary: 'Quay cưới Linh', start: { dateTime: `${addDays(TODAY, 3)}T08:00:00+07:00` }, end: { dateTime: `${addDays(TODAY, 3)}T12:00:00+07:00` } };
  const api = new Api(session, { today: () => TODAY, calendar: fakeCalendar([ev]) });
  await api.handle('POST', '/api/setup', {});
  const r1 = await api.handle('POST', '/api/gcal/import', {});
  assert.equal(r1.imported.added, 1);
  const before = store.commits;
  const r2 = await api.handle('POST', '/api/gcal/sync', {});
  assert.equal(r2.imported.added + r2.imported.changed + r2.imported.removed, 0);
  assert.equal(store.commits, before);  // không ghi gì
  const st = await api.handle('GET', '/api/settings');
  assert.ok(st.gcal_last_sync);
  // sự kiện đổi giờ → lần này mới ghi
  ev.start = { dateTime: `${addDays(TODAY, 4)}T08:00:00+07:00` }; ev.end = { dateTime: `${addDays(TODAY, 4)}T12:00:00+07:00` };
  const r3 = await api.handle('POST', '/api/gcal/sync', {});
  assert.equal(r3.imported.changed, 1);
  assert.ok(store.commits > before);
  const jobs = await api.handle('GET', '/api/jobs?draft=1');
  assert.equal(jobs.items[0].work_date, addDays(TODAY, 4));
});
