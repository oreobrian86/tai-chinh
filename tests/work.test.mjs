// Kiểm thử các tính năng mới: tiến độ show, giờ làm, thuê thiết bị, khách hàng, chốt số dư, khoản hay chi.
import { test } from 'node:test';
import { assert, makeApp } from './helpers.mjs';
import { desiredEvents } from '../js/core/gcal.js';

const T0 = Date.parse('2026-11-12T02:00:00Z');  // 9h sáng giờ VN
async function app() {
  const c = await makeApp();
  c.clock = T0;
  c.api.now = () => c.clock;
  c.cash = (await c.accounts())['Tiền mặt'].id;
  c.bank = (await c.accounts())['Ngân hàng'].id;
  await c.post('/api/transactions', { kind: 'adjustment', amount: 20_000_000, account_id: c.cash, date: c.day(-60) });
  return c;
}
const show = (c, o = {}) => c.post('/api/jobs', { title: 'Quay cưới Linh', client_name: 'Linh', work_type: 'video_edit', work_date: c.today, total_fee: 8_000_000, ...o });

test('tiến độ: chuỗi bước theo loại việc, bàn giao mới thành công nợ', async () => {
  const c = await app();
  let j = await show(c, { deposit: 2_000_000, deposit_account_id: c.cash });
  assert.equal(j.stage, 'confirmed'); assert.equal(j.money_stage, 'expected');
  j = await c.post(`/api/jobs/${j.id}/stage`, { stage: 'shot' });
  assert.equal(j.stage, 'shot'); assert.equal(j.work_status, 'in_progress'); assert.equal(j.receivable, 0);
  j = await c.post(`/api/jobs/${j.id}/stage`, { stage: 'draft_sent' });
  j = await c.post(`/api/jobs/${j.id}/revision`, { note: 'đổi nhạc' });
  j = await c.post(`/api/jobs/${j.id}/revision`, {});
  assert.equal(j.stage, 'revising'); assert.equal(j.revisions, 2);
  j = await c.post(`/api/jobs/${j.id}/stage`, { stage: 'delivered', deliver_link: 'https://drive.google.com/x' });
  assert.equal(j.work_status, 'done'); assert.equal(j.delivered_at, c.today); assert.equal(j.deliver_link, 'https://drive.google.com/x');
  assert.equal(j.receivable, 6_000_000);
  assert.equal((await c.get('/api/receivables')).total, 6_000_000);
  // quay riêng không có bước dựng
  const v = await show(c, { title: 'Quay sự kiện', work_type: 'video' });
  const r = await c.post(`/api/jobs/${v.id}/stage`, { stage: 'editing' }, 422);
  assert.equal(r.error.code, 'bad_stage');
  // link sai định dạng
  await c.post(`/api/jobs/${v.id}/stage`, { stage: 'delivered', deliver_link: 'drive.google.com' }, 422);
});

test('tiến độ: show cũ (chỉ có work_status) vẫn hiểu đúng, nút "Đã làm xong" kiểu cũ vẫn chạy', async () => {
  const c = await app();
  const j = await show(c, { work_status: 'done' });
  assert.equal(j.stage, 'delivered');
  const k = await show(c, { title: 'B' });
  const u = await c.patch(`/api/jobs/${k.id}`, { work_status: 'done' });
  assert.equal(u.stage, 'delivered'); assert.equal(u.work_status, 'done');
  const u2 = await c.patch(`/api/jobs/${k.id}`, { stage: 'editing' });
  assert.equal(u2.work_status, 'in_progress'); assert.equal(u2.delivered_at, null);
});

test('hạn giao: liệt kê show chưa bàn giao, trễ hạn lên đầu; hiện ở Tổng quan', async () => {
  const c = await app();
  const a = await show(c, { title: 'Trễ', deliver_due: c.day(-2) });
  await c.post(`/api/jobs/${a.id}/stage`, { stage: 'editing' });
  await show(c, { title: 'Sắp tới', deliver_due: c.day(5) });
  const b = await show(c, { title: 'Đang dựng không hạn' });
  await c.post(`/api/jobs/${b.id}/stage`, { stage: 'editing' });
  const done = await show(c, { title: 'Xong', deliver_due: c.day(1) });
  await c.post(`/api/jobs/${done.id}/stage`, { stage: 'delivered' });
  await show(c, { title: 'Chưa quay, hạn xa', deliver_due: c.day(90) });
  const d = await c.get('/api/deliveries');
  assert.deepEqual(d.map(x => x.title), ['Trễ', 'Sắp tới', 'Đang dựng không hạn']);
  assert.equal(d[0].late_days, 2);
  assert.equal((await c.get('/api/dashboard')).deliveries.length, 3);
});

test('bấm giờ: bắt đầu trên máy này, dừng trên máy khác; bắt đầu việc mới tự dừng việc cũ', async () => {
  const c = await app();
  const j = await show(c);
  let r = await c.post('/api/timer/start', { job_id: j.id, kind: 'edit' });
  assert.equal(r.job_title, 'Quay cưới Linh');
  c.clock += 95 * 60000;
  let st = await c.get('/api/timer');
  assert.equal(st.running.elapsed_min, 95);
  // máy khác (cùng Sheet) dừng
  const { Api } = await import('../js/core/router.js');
  const { DataSession } = await import('../js/core/store.js');
  const phone = new Api(new DataSession(c.store), { today: () => c.today, now: () => c.clock });
  const log = await phone.handle('POST', '/api/timer/stop', {});
  assert.equal(log.minutes, 95);
  await c.session.refresh();
  st = await c.get('/api/timer');
  assert.equal(st.running, null); assert.equal(st.today_min, 95);
  // bắt đầu việc mới khi đang chạy → việc cũ tự dừng
  await c.post('/api/timer/start', { job_id: j.id, kind: 'edit' });
  c.clock += 30 * 60000;
  await c.post('/api/timer/start', { kind: 'study' });
  assert.equal((await c.get('/api/time-logs')).filter(l => l.ended_at).reduce((a, l) => a + l.minutes, 0), 125);
  // việc của show mà không chọn show → báo lỗi
  await c.post('/api/timer/stop', {});
  assert.equal((await c.post('/api/timer/start', { kind: 'edit' }, 422)).error.code, 'need_job');
});

test('bấm giờ: quên tắt hơn 12 tiếng thì hỏi giờ kết thúc', async () => {
  const c = await app();
  const j = await show(c);
  await c.post('/api/timer/start', { job_id: j.id, kind: 'edit' });
  c.clock += 15 * 3600000;
  assert.equal((await c.post('/api/timer/stop', {}, 409)).error.code, 'too_long');
  const l = await c.post('/api/timer/stop', { ended_at: new Date(T0 + 4 * 3600000).toISOString() });
  assert.equal(l.minutes, 240);
});

test('giờ làm, chi phí, lãi/giờ và gợi ý báo giá', async () => {
  const c = await app();
  const mk = async (title, fee, editMin, cost) => {
    const j = await show(c, { title, total_fee: fee, sessions: [{ kind: 'shoot', date: c.today, start_time: '08:00', end_time: '12:00' }] });
    await c.post('/api/time-logs', { job_id: j.id, kind: 'edit', date: c.today, minutes: editMin });
    if (cost) await c.post('/api/transactions', { kind: 'expense', amount: cost, account_id: c.cash, job_id: j.id, description: 'Thuê phụ quay' });
    return j;
  };
  const a = await mk('Cưới A', 8_000_000, 16 * 60, 1_000_000);  // 4h quay (theo lịch) + 16h dựng = 20h; lãi 7tr → 350k/h
  await mk('Cưới B', 6_000_000, 8 * 60, 0);                       // 12h; 6tr → 500k/h
  const w = await c.get(`/api/jobs/${a.id}/work`);
  assert.equal(w.minutes, 20 * 60); assert.equal(w.cost, 1_000_000); assert.equal(w.profit, 7_000_000); assert.equal(w.per_hour, 350_000);
  assert.equal(w.by_kind.shoot_plan, 240);
  // bấm giờ quay thật thì không cộng giờ theo lịch nữa
  await c.post('/api/time-logs', { job_id: a.id, kind: 'shoot', date: c.today, minutes: 300 });
  assert.equal((await c.get(`/api/jobs/${a.id}/work`)).minutes, 21 * 60);
  const s = await c.get('/api/hours/stats');
  assert.equal(s.jobs_counted, 2);
  assert.equal(s.overall_per_hour, Math.round(13_000_000 / 33));
  assert.equal(s.by_type[0].key, 'video_edit');
  assert.equal(s.quotes.length, 1);
  assert.equal(s.quotes[0].suggest, Math.round((16.5 * Math.round(13_000_000 / 33) + 500_000) / 100000) * 100000);
  // tự học không tính vào show
  await c.post('/api/time-logs', { kind: 'study', date: c.today, minutes: 60 });
  assert.equal((await c.get('/api/hours/stats')).minutes.study, 60);
});

test('báo cáo lướt web từ tiện ích được lưu vào lần bấm giờ', async () => {
  const c = await app();
  const j = await show(c);
  await c.post('/api/timer/start', { job_id: j.id, kind: 'edit' });
  c.clock += 120 * 60000;
  const l = await c.post('/api/timer/stop', {});
  await c.post(`/api/time-logs/${l.id}/focus`, { distract_min: 18, idle_min: 5, top: [{ domain: 'youtube.com', min: 12 }, { domain: 'facebook.com', min: 6 }] });
  const logs = await c.get(`/api/time-logs?job_id=${j.id}`);
  assert.equal(logs[0].distract_min, 18);
  assert.deepEqual(logs[0].distract_top.map(x => x.domain), ['youtube.com', 'facebook.com']);
  assert.equal((await c.get('/api/hours/stats')).distract_share, 15);
});

test('gõ câu: "dựng cưới Linh 3h" ghi giờ làm vào đúng show', async () => {
  const c = await app();
  const j = await show(c);
  const p = await c.post('/api/quick/parse', { text: 'dựng cưới Linh 3h\ntự học AE 1h30' });
  assert.deepEqual(p.items.map(i => i.type), ['time', 'time']);
  assert.equal(p.items[0].data.job_id, j.id);
  await c.post('/api/quick/commit', { items: p.items.map(i => ({ type: i.type, data: i.data })) });
  const logs = await c.get('/api/time-logs');
  assert.equal(logs.reduce((a, l) => a + l.minutes, 0), 270);
});

test('thuê thiết bị: tiền thuê là chi phí của show, cọc ra rồi về, phần bị giữ thành chi', async () => {
  const c = await app();
  const j = await show(c);
  const before = (await c.fc()).balance;
  const { id } = await c.post('/api/rentals', { job_id: j.id, shop: 'Rental Q3', items: 'Sony FX3 + gimbal', rent_from: c.today, rent_to: c.day(1),
    fee: 700_000, deposit: 5_000_000, account_id: c.cash });
  let f = await c.fc();
  assert.equal(f.balance, before - 5_700_000);
  let list = await c.get('/api/rentals');
  assert.equal(list.deposits_held, 5_000_000); assert.equal(list.items[0].fee_paid, true);
  assert.equal((await c.get(`/api/jobs/${j.id}/work`)).cost, 700_000);
  // cọc không phải chi tiêu
  assert.equal((await c.get('/api/dashboard')).month.expense, 700_000);
  // khoản cọc không sửa/xóa ở mục giao dịch được
  const dep = (await c.get('/api/transactions?kind=rental_deposit')).items[0];
  assert.equal(dep.amount, 5_000_000);
  assert.equal((await c.del(`/api/transactions/${dep.id}`, 409)).error.code, 'rental_locked');
  // trả: shop giữ 300k vì trễ
  await c.post(`/api/rentals/${id}/return`, { deposit_back: 4_700_000 });
  f = await c.fc();
  assert.equal(f.balance, before - 700_000 - 300_000);
  assert.equal((await c.get(`/api/jobs/${j.id}/work`)).cost, 1_000_000);
  list = await c.get('/api/rentals');
  assert.equal(list.deposits_held, 0); assert.equal(list.items[0].status, 'returned');
  assert.equal(list.shops[0].shop, 'Rental Q3');
  await c.post(`/api/rentals/${id}/return`, {}, 409);
});

test('thuê thiết bị: trả tiền thuê khi trả máy, sửa tiền cọc, xóa lượt thuê; nhắc hạn trả', async () => {
  const c = await app();
  const before = (await c.fc()).balance;
  const { id } = await c.post('/api/rentals', { items: 'Lens 24-70', rent_from: c.day(-3), rent_to: c.day(-1), fee: 300_000, deposit: 2_000_000, account_id: c.cash, pay_now: false });
  assert.equal((await c.fc()).balance, before - 2_000_000);
  const d = await c.get('/api/dashboard');
  assert.ok(d.warnings.some(w => w.text.includes('Trễ hạn trả thiết bị 1 ngày')));
  await c.patch(`/api/rentals/${id}`, { deposit: 1_500_000 });
  assert.equal((await c.fc()).balance, before - 1_500_000);
  const ev = desiredEvents(c.session.db);
  assert.ok(ev.some(e => e.summary.startsWith('📦 Trả thiết bị: Lens 24-70')));
  await c.post(`/api/rentals/${id}/return`, { extra_fee: 100_000 });
  assert.equal((await c.fc()).balance, before - 400_000);
  await c.del(`/api/rentals/${id}`);
  assert.equal((await c.fc()).balance, before);
});

test('khách hàng: loại khách, thống kê, không trùng tên, không xóa khách còn show', async () => {
  const c = await app();
  const cl = await c.post('/api/clients', { name: 'Agency Mây', kind: 'agency', phone: '0901234567' });
  await c.post('/api/clients', { name: 'agency mây' }, 409);
  const j = await show(c, { client_id: cl.id, deposit: 3_000_000, deposit_account_id: c.cash });
  await c.post(`/api/jobs/${j.id}/stage`, { stage: 'delivered' });
  await c.post('/api/time-logs', { job_id: j.id, kind: 'edit', date: c.today, minutes: 600 });
  const ov = await c.get('/api/clients/overview');
  const m = ov.find(x => x.id === cl.id);
  assert.equal(m.kind, 'agency'); assert.equal(m.jobs, 1); assert.equal(m.receivable, 5_000_000); assert.equal(m.per_hour, 800_000);
  const det = await c.get(`/api/clients/${cl.id}`);
  assert.equal(det.jobs_list.length, 1);
  assert.equal((await c.del(`/api/clients/${cl.id}`, 409)).error.code, 'has_jobs');
});

test('chốt số dư: thiếu thành "Chi lặt vặt chưa ghi" (tính vào chi tiêu), dư thì hỏi', async () => {
  const c = await app();
  const r = await c.post('/api/reconcile', { items: [{ account_id: c.cash, actual: 19_850_000 }, { account_id: c.bank, actual: 200_000, positive: 'income' }] });
  assert.equal(r.spent, 150_000);
  const b = await c.accounts();
  assert.equal(b['Tiền mặt'].balance, 19_850_000); assert.equal(b['Ngân hàng'].balance, 200_000);
  const d = await c.get('/api/dashboard');
  assert.equal(d.month.expense, 150_000); assert.equal(d.month.other_income, 200_000);
  assert.ok(d.expense_by_category.some(x => x.name === 'Lặt vặt chưa ghi'));
  // chốt lại lần nữa cùng số: không tạo gì; danh mục không bị tạo trùng
  assert.equal((await c.post('/api/reconcile', { items: [{ account_id: c.cash, actual: 19_850_000 }] })).items.length, 0);
  await c.post('/api/reconcile', { items: [{ account_id: c.cash, actual: 19_800_000 }] });
  assert.equal((await c.get('/api/categories')).filter(x => x.name === 'Lặt vặt chưa ghi').length, 1);
  assert.equal((await c.get('/api/settings')).last_reconcile_at, c.today);
});

test('khoản hay chi: gom theo nội dung + số tiền, chỉ hiện khoản lặp lại', async () => {
  const c = await app();
  const cf = await c.cat('Cà phê, nước uống');
  for (let i = 0; i < 4; i++) await c.post('/api/transactions', { kind: 'expense', amount: 30_000, account_id: c.cash, category_id: cf.id, description: 'Cà phê', date: c.day(-i) });
  for (let i = 0; i < 2; i++) await c.post('/api/transactions', { kind: 'expense', amount: 5_000, account_id: c.bank, description: 'Gửi xe', date: c.day(-i) });
  await c.post('/api/transactions', { kind: 'expense', amount: 1_200_000, account_id: c.cash, description: 'Mua thẻ nhớ' });
  const q = await c.get('/api/quick/frequent');
  assert.deepEqual(q.map(x => [x.label, x.amount, x.count]), [['Cà phê', 30_000, 4], ['Gửi xe', 5_000, 2]]);
  assert.equal(q[1].account_id, c.bank);
});

test('Google Calendar: buổi quay có nhắc trước 1 ngày và 2 tiếng; có sự kiện hạn giao', async () => {
  const c = await app();
  const j = await show(c, { deliver_due: c.day(10), sessions: [{ kind: 'shoot', date: c.day(2), start_time: '08:00', end_time: '12:00' }] });
  const ev = desiredEvents(c.session.db);
  const shoot = ev.find(e => e.summary.includes('Quay: Quay cưới Linh'));
  assert.deepEqual(shoot.reminders.overrides.map(o => o.minutes), [1440, 120]);
  assert.ok(ev.some(e => e.summary === '⚑ Hạn giao: Quay cưới Linh (Linh)'));
  await c.post(`/api/jobs/${j.id}/stage`, { stage: 'delivered' });
  assert.ok(!desiredEvents(c.session.db).some(e => e.summary.startsWith('⚑ Hạn giao')));
});
