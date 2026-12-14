// Kiểm thử cho các lỗi tính tiền đã sửa (12/2026).
import { test } from 'node:test';
import { assert, makeApp } from './helpers.mjs';
import * as fe from '../js/core/finance.js';

test('cuối tháng: khoản phải trả đầu tháng sau vẫn được giữ lại, không bị tính là tiền tiêu được', async () => {
  const c = await makeApp({ today: '2026-12-31' });
  const cash = (await c.accounts())['Tiền mặt'].id;
  await c.post('/api/transactions', { kind: 'adjustment', amount: 10_000_000, account_id: cash, date: '2026-12-01' });
  await c.post('/api/obligations', { kind: 'bill', name: 'Tiền nhà', amount: 3_000_000, due_date: '2027-01-01', recurrence: 'monthly' });
  const f = await c.fc();
  assert.equal(f.obligations_due, 3_000_000);
  assert.equal(f.available, 7_000_000);
  // tháng chỉ còn 1 ngày → chia tiền đến hết tháng sau, không cho tiêu hết trong một ngày
  assert.equal(f.period_end, '2027-01-31');
  assert.equal(f.days_left_period, 32);
  assert.equal(f.safe_daily, Math.floor(7_000_000 / 32));
});

test('giữa tháng: khoản phải trả trong 30 ngày tới được giữ, khoản xa hơn thì chưa', async () => {
  const c = await makeApp({ today: '2026-12-14' });
  const cash = (await c.accounts())['Tiền mặt'].id;
  await c.post('/api/transactions', { kind: 'adjustment', amount: 10_000_000, account_id: cash, date: '2026-12-01' });
  await c.post('/api/obligations', { kind: 'bill', name: 'Wifi', amount: 220_000, due_date: '2027-01-05', recurrence: 'monthly' });
  await c.post('/api/obligations', { kind: 'once', name: 'Bảo hiểm xe', amount: 500_000, due_date: '2027-02-20' });
  const f = await c.fc();
  assert.equal(f.obligations_due, 220_000);
  assert.equal(f.period_end, '2026-12-31');
  assert.equal(f.safe_daily, Math.floor((10_000_000 - 220_000) / 18));
});

test('trả tiền nhà không làm mức chi mỗi ngày tăng vọt (không tính hai lần)', async () => {
  const c = await makeApp({ today: '2026-12-14' });
  const cash = (await c.accounts())['Tiền mặt'].id;
  await c.post('/api/transactions', { kind: 'adjustment', amount: 40_000_000, account_id: cash, date: '2026-09-01' });
  for (let i = 0; i < 40; i++) await c.post('/api/transactions', { kind: 'expense', amount: 100_000, account_id: cash, date: c.day(-i * 2) });
  const o = await c.post('/api/obligations', { kind: 'bill', name: 'Nhà', amount: 3_000_000, due_date: '2026-12-01', recurrence: 'monthly' });
  await c.post(`/api/obligations/${o.id}/pay`, { account_id: cash, date: '2026-12-01' });
  const f = await c.fc();
  assert.equal(f.avg_daily_used, 50_000);          // chỉ chi thường: 15 khoản × 100k / 30 ngày
  assert.equal(f.fixed_monthly, 3_000_000);
  assert.equal(f.obligations_due, 3_000_000);      // kỳ 1/1 đã được giữ riêng
  // 30 ngày đầu chỉ trừ chi thường, sau đó trừ thêm tiền nhà quy ra mỗi ngày (100k)
  const H = fe.diffDays('2026-12-14', f.obligations_until) + 1;
  assert.equal(f.runway_days, H + Math.floor((f.available - 50_000 * H) / 150_000));
  assert.ok(f.runway_days > 150 && f.runway_days < 250);
  // số hiển thị "trung bình mỗi ngày" vẫn gồm mọi khoản chi
  assert.equal(f.avg_daily_30, 150_000);
});

test('có chi cố định nhưng chưa ghi khoản chi nào: vẫn ước tính được số ngày đủ dùng', async () => {
  const c = await makeApp({ today: '2026-12-14' });
  const cash = (await c.accounts())['Tiền mặt'].id;
  await c.post('/api/transactions', { kind: 'adjustment', amount: 9_000_000, account_id: cash });
  await c.post('/api/obligations', { kind: 'bill', name: 'Nhà', amount: 3_000_000, due_date: '2026-12-20', recurrence: 'monthly' });
  const f = await c.fc();
  assert.equal(f.available, 6_000_000);
  assert.equal(f.runway_days, fe.diffDays('2026-12-14', f.obligations_until) + 1 + 60);
});

test('hạn ngày 31 không trôi dần về 28', async () => {
  const c = await makeApp({ today: '2027-01-31' });
  const cash = (await c.accounts())['Tiền mặt'].id;
  await c.post('/api/transactions', { kind: 'adjustment', amount: 50_000_000, account_id: cash, date: '2027-01-01' });
  let o = await c.post('/api/obligations', { kind: 'bill', name: 'Gói phần mềm', amount: 100_000, due_date: '2027-01-31', recurrence: 'monthly' });
  const dates = [o.due_date];
  let id = o.id;
  for (let i = 0; i < 4; i++) {
    id = (await c.post(`/api/obligations/${id}/pay`, { account_id: cash })).next_id;
    dates.push((await c.get('/api/obligations')).find(x => x.id === id).due_date);
  }
  assert.deepEqual(dates, ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
});

test('trả góp theo kỳ và khoản hằng năm vẫn tính đúng hạn kỳ sau', () => {
  assert.equal(fe.nextDue({ due_date: '2028-02-29', recurrence: 'yearly', due_day: 29 }), '2029-02-28');
  assert.equal(fe.nextDue({ due_date: '2027-02-28', recurrence: 'monthly', due_day: 30 }), '2027-03-30');
  assert.equal(fe.nextDue({ due_date: '2027-03-15', recurrence: 'monthly' }), '2027-04-15');  // dữ liệu cũ chưa có due_day
});
