// Hai thiết bị dùng chung một Sheet: thay đổi trên máy này phải hiện ở máy kia.
import { test } from 'node:test';
import { assert, makeApp } from './helpers.mjs';
import { Api } from '../js/core/router.js';
import { DataSession } from '../js/core/store.js';

const RealDate = Date;
function withClock(offsetMs, fn) {
  globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(RealDate.now() + offsetMs); } static now() { return RealDate.now() + offsetMs; } };
  return Promise.resolve().then(fn).finally(() => { globalThis.Date = RealDate; });
}

for (const [name, skew] of [['cùng giờ', 0], ['đồng hồ điện thoại nhanh hơn máy tính 10 phút', 10 * 60000]]) {
  test(`xóa show trên máy tính, điện thoại thấy ngay khi tải lại nền (${name})`, async () => {
    const pc = await makeApp();
    const phoneSession = new DataSession(pc.store);
    const phone = new Api(phoneSession, { today: () => pc.today });
    // điện thoại tạo show (đồng hồ điện thoại có thể lệch)
    const j = await withClock(skew, () => phone.handle('POST', '/api/jobs', { title: 'Show tạo trên điện thoại', work_type: 'video', work_date: pc.today, total_fee: 1_000_000 }));
    // máy tính tải, rồi xóa
    await pc.session.refresh();
    await pc.del('/api/jobs/' + j.id);
    // điện thoại tải nền: phải nhận ra có thay đổi và vẽ lại
    let updated = 0;
    phoneSession.onUpdate = () => updated++;
    phoneSession.loadedAt = 1;
    await phoneSession.backgroundRefresh();
    assert.equal(updated, 1);
    const items = (await phone.handle('GET', '/api/jobs')).items;
    assert.ok(!items.some(x => x.id === j.id));
  });
}

test('sửa một ô (không thêm dòng) trên máy kia cũng được nhận ra', async () => {
  const pc = await makeApp();
  const phoneSession = new DataSession(pc.store);
  const phone = new Api(phoneSession, { today: () => pc.today });
  const j = await withClock(10 * 60000, () => phone.handle('POST', '/api/jobs', { title: 'A', work_type: 'video', work_date: pc.today, total_fee: 1_000_000 }));
  await pc.session.refresh();
  await pc.patch('/api/jobs/' + j.id, { title: 'B' });
  let updated = 0;
  phoneSession.onUpdate = () => updated++;
  phoneSession.loadedAt = 1;
  await phoneSession.backgroundRefresh();
  assert.equal(updated, 1);
});

function fakeCal(events, { deny = false } = {}) {
  const deleted = [];
  return { deleted, canRead: () => true, canReadTasks: () => true,
    listCalendars: async () => [{ id: 'me@x', name: 'Tôi', primary: true }],
    listRange: async () => events.filter(e => !deleted.includes(`me@x/${e.id}`)),
    listTasks: async () => new Map(),
    ensureCalendar: async id => id || 'app-cal',
    sync: async () => ({ created: 0, updated: 0, deleted: 0, unchanged: 0 }),
    deleteSourceEvent: async key => { if (deny) { const { AppError } = await import('../js/core/store.js'); throw new AppError(403, 'gcal_write', 'App chưa có quyền xóa sự kiện trên lịch này.'); } deleted.push(key); } };
}
async function importedShow(cal) {
  const c = await makeApp();
  const api = new Api(c.session, { today: () => c.today, calendar: cal });
  await api.handle('POST', '/api/gcal/import', { calendar_ids: ['me@x'] });
  const job = (await api.handle('GET', '/api/jobs?draft=1')).items[0];
  return { c, api, job };
}
const EV = d => ({ id: 'ev1', status: 'confirmed', summary: 'Quay cưới Linh', start: { dateTime: `${d}T08:00:00+07:00` }, end: { dateTime: `${d}T12:00:00+07:00` } });

test('xóa show lấy từ Google Calendar, chọn xóa luôn: sự kiện gốc bị xóa, show không quay lại', async () => {
  const c0 = await makeApp();
  const cal = fakeCal([EV(c0.day(3))]);
  const { api, job } = await importedShow(cal);
  assert.equal(job.gcal_src, 'me@x/ev1');
  const r = await api.handle('DELETE', `/api/jobs/${job.id}?gcal=1`);
  assert.equal(r.gcal_deleted, true);
  assert.deepEqual(cal.deleted, ['me@x/ev1']);
  await api.handle('POST', '/api/gcal/sync', {});
  assert.equal((await api.handle('GET', '/api/jobs')).items.length, 0);
});

test('xóa show không chọn xóa sự kiện ("Không phải show" hoặc bỏ tick): sự kiện giữ nguyên, không lấy lại', async () => {
  const c0 = await makeApp();
  const cal = fakeCal([EV(c0.day(3))]);
  const { api, job } = await importedShow(cal);
  const r = await api.handle('DELETE', `/api/jobs/${job.id}`);
  assert.equal(r.gcal_deleted, undefined);
  assert.deepEqual(cal.deleted, []);
  await api.handle('POST', '/api/gcal/sync', {});
  assert.equal((await api.handle('GET', '/api/jobs')).items.length, 0);
});

test('chưa có quyền xóa sự kiện: show vẫn xóa trong app, báo lỗi rõ ràng', async () => {
  const c0 = await makeApp();
  const cal = fakeCal([EV(c0.day(3))], { deny: true });
  const { api, job } = await importedShow(cal);
  const r = await api.handle('DELETE', `/api/jobs/${job.id}?gcal=1`);
  assert.match(r.gcal_error, /chưa có quyền/);
  assert.equal((await api.handle('GET', '/api/jobs')).items.length, 0);
});

test('show tạo trong app (không lấy từ lịch): ?gcal=1 không gọi Google', async () => {
  const c = await makeApp();
  const cal = fakeCal([]);
  const api = new Api(c.session, { today: () => c.today, calendar: cal });
  const j = await api.handle('POST', '/api/jobs', { title: 'A', work_type: 'video', work_date: c.today, total_fee: 1 });
  const r = await api.handle('DELETE', `/api/jobs/${j.id}?gcal=1`);
  assert.equal(r.gcal_deleted, undefined); assert.deepEqual(cal.deleted, []);
});

test('show nhiều ngày liền (25 → 30): đủ từng ngày trên lịch, lấy từ Google Calendar cũng vậy', async () => {
  const { eventSessions, desiredEvents } = await import('../js/core/gcal.js');
  // sự kiện cả ngày 25–30 (Google ghi ngày kết thúc là 31, không tính)
  assert.deepEqual(eventSessions({ start: { date: '2026-12-25' }, end: { date: '2026-12-31' } }, 'shoot').map(s => s.date),
    ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30']);
  // sự kiện có giờ 25 8:00 → 30 17:00: mỗi ngày 8:00–17:00
  const t = eventSessions({ start: { dateTime: '2026-12-25T08:00:00+07:00' }, end: { dateTime: '2026-12-30T17:00:00+07:00' } }, 'shoot');
  assert.equal(t.length, 6);
  assert.deepEqual([t[0].start_time, t[0].end_time, t[5].date], ['08:00', '17:00', '2026-12-30']);
  // kết thúc 0h ngày 31 → chỉ tới 30
  assert.equal(eventSessions({ start: { dateTime: '2026-12-25T08:00:00+07:00' }, end: { dateTime: '2026-12-31T00:00:00+07:00' } }, 'shoot').at(-1).date, '2026-12-30');
  // tạo trong app với đủ các buổi: lịch app và Google Calendar có đủ 6 ngày
  const c = await makeApp();
  const days = ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30'];
  const j = await c.post('/api/jobs', { title: 'Quay sự kiện 6 ngày', work_type: 'video', work_date: days[0], total_fee: 12_000_000,
    sessions: days.map(date => ({ kind: 'shoot', date, start_time: '08:00', end_time: '17:00' })) });
  assert.equal(j.sessions.length, 6);
  const cal = await c.get('/api/calendar?from=2026-12-24&to=2026-12-31');
  const n = (cal.sessions || cal.items || cal).filter?.(s => s.job_id === j.id).length;
  if (n !== undefined) assert.equal(n, 6);
  assert.equal(desiredEvents(c.session.db).filter(e => e.summary.includes('Quay sự kiện 6 ngày')).length, 6);
});

test('làm khuya qua đêm: 20:00 → 02:00 là MỘT buổi, không tách thành 2 ngày', async () => {
  const { eventSessions, desiredEvents } = await import('../js/core/gcal.js');
  const one = eventSessions({ start: { dateTime: '2026-12-25T20:00:00+07:00' }, end: { dateTime: '2026-12-26T02:00:00+07:00' } }, 'shoot');
  assert.deepEqual(one.map(s => [s.date, s.start_time, s.end_time]), [['2026-12-25', '20:00', '02:00']]);
  // nhiều đêm liền: 25 → 30, mỗi đêm 20:00–02:00 (đêm cuối bắt đầu ngày 29)
  const many = eventSessions({ start: { dateTime: '2026-12-25T20:00:00+07:00' }, end: { dateTime: '2026-12-30T02:00:00+07:00' } }, 'shoot');
  assert.deepEqual(many.map(s => s.date), ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29']);
  assert.ok(many.every(s => s.start_time === '20:00' && s.end_time === '02:00'));
  // tạo trong app ca 20:00–02:00: lưu được, tính 6 tiếng, đẩy lên Google kết thúc sáng hôm sau, có báo trùng giờ
  const c = await makeApp();
  const j = await c.post('/api/jobs', { title: 'Quay đêm nhạc', work_type: 'video', work_date: '2026-12-25', total_fee: 3_000_000, start_time: '20:00', end_time: '02:00' });
  assert.equal(j.sessions[0].end_time, '02:00');
  const ev = desiredEvents(c.session.db).find(e => e.summary.includes('Quay đêm nhạc'));
  assert.equal(ev.end.dateTime, '2026-12-26T02:00:00');
  const k = await c.post('/api/jobs', { title: 'Show muộn khác', work_type: 'video', work_date: '2026-12-25', total_fee: 1, start_time: '23:00', end_time: '01:00' });
  assert.ok(k.conflicts.length >= 1);
  const w = await c.get(`/api/jobs/${j.id}/work`);
  assert.equal(w.minutes, 360);
  await c.post('/api/jobs', { title: 'Sai giờ', work_type: 'video', work_date: '2026-12-25', total_fee: 1, start_time: '20:00', end_time: '20:00' }, 422);
});

test('gõ câu "quay đêm nhạc 20h-2h 3tr": giữ giờ kết thúc qua đêm', async () => {
  const c = await makeApp();
  const p = await c.post('/api/quick/parse', { text: 'quay đêm nhạc 20h-2h 3tr' });
  assert.equal(p.items[0].data.start_time, '20:00');
  assert.equal(p.items[0].data.end_time, '02:00');
});
