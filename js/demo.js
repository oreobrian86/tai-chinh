// Dữ liệu mẫu cho chế độ dùng thử (?demo). Không bao giờ ghi lên Google.
import { get, patch, post, put } from './api.js';

const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };

export async function seedDemo() {
  const accs = Object.fromEntries((await get('/api/accounts')).map(a => [a.name, a.id]));
  const cats = Object.fromEntries((await get('/api/categories')).map(c => [c.name, c.id]));
  const cash = accs['Tiền mặt'], bank = accs['Ngân hàng'];
  await post('/api/transactions', { kind: 'adjustment', amount: 3_500_000, account_id: cash, date: day(-120) });
  await post('/api/transactions', { kind: 'adjustment', amount: 21_000_000, account_id: bank, date: day(-120) });
  let seed = 7;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const plan = [['Ăn uống', 35, 90], ['Cà phê, nước uống', 25, 55], ['Đi lại, xăng xe', 50, 80]];
  for (let i = 0; i < 100; i++) {
    for (const [name, lo, hi] of plan) {
      if (rnd() < 0.55) await post('/api/transactions', { kind: 'expense', amount: (lo + Math.floor(rnd() * (hi - lo) / 5) * 5) * 1000,
        account_id: cash, category_id: cats[name], date: day(-i), description: name });
    }
  }
  await post('/api/transactions', { kind: 'expense', amount: 1_290_000, account_id: bank, category_id: cats['Phần mềm, dịch vụ'], date: day(-9), description: 'Adobe Premiere năm' });
  await post('/api/transactions', { kind: 'expense', amount: 4_800_000, account_id: bank, category_id: cats['Thiết bị quay, chụp'], date: day(-40), description: 'Gimbal mới', is_one_off: true });
  const jobs = [['Quay cưới Hoàng & Mai', 'Studio Mây', 'video', -50, 6_000_000, 6_000_000, 'done', -36],
    ['Chụp kỷ yếu THPT Lê Lợi', 'Chị Lan', 'photo', -32, 3_500_000, 1_500_000, 'done', -12],
    ['Dựng TVC quán cà phê', 'Anh Minh', 'edit', -15, 4_000_000, 1_000_000, 'done', 5],
    ['Quay sự kiện ra mắt sản phẩm', 'Anh Minh', 'video', 4, 2_500_000, 500_000, 'booked', 18],
    ['Chụp sản phẩm mỹ phẩm', 'Studio Mây', 'photo', 9, 1_800_000, 0, 'booked', 25]];
  for (const [title, client, wt, off, fee, dep, st, due] of jobs) {
    await post('/api/jobs', { title, client_name: client, work_type: wt, work_date: day(off), total_fee: fee, deposit: dep, deposit_account_id: bank,
      deposit_date: day(off), work_status: st, due_date: day(due), start_time: '08:00', end_time: '12:00' });
  }
  for (let m = 1; m <= 3; m++) {
    await post('/api/jobs', { title: `Show tháng trước ${m}`, client_name: 'Studio Mây', work_type: 'video', work_date: day(-(30 * m + 5)),
      total_fee: 3_000_000 + m * 500_000, deposit: 3_000_000 + m * 500_000, deposit_account_id: bank, deposit_date: day(-(30 * m + 5)), work_status: 'done' });
  }
  // tiến độ, giờ làm, chi phí, thuê thiết bị, loại khách
  const jl = (await get('/api/jobs')).items;
  const J = t => jl.find(j => j.title === t);
  await post(`/api/jobs/${J('Dựng TVC quán cà phê').id}/stage`, { stage: 'draft_sent' });
  await post(`/api/jobs/${J('Dựng TVC quán cà phê').id}/revision`, {});
  await post(`/api/jobs/${J('Quay sự kiện ra mắt sản phẩm').id}/stage`, { stage: 'confirmed' });
  await patch(`/api/jobs/${J('Quay sự kiện ra mắt sản phẩm').id}`, { deliver_due: day(6) });
  await patch(`/api/jobs/${J('Dựng TVC quán cà phê').id}`, { deliver_due: day(-1) });
  for (const [t, kind, mins] of [['Quay cưới Hoàng & Mai', 'edit', 1260], ['Chụp kỷ yếu THPT Lê Lợi', 'retouch', 540], ['Dựng TVC quán cà phê', 'edit', 600]]) {
    await post('/api/time-logs', { job_id: J(t).id, kind, date: day(-10), minutes: mins });
  }
  await post('/api/time-logs', { kind: 'study', date: day(-2), minutes: 90, note: 'Học color grading' });
  await post('/api/transactions', { kind: 'expense', amount: 800_000, account_id: bank, job_id: J('Quay cưới Hoàng & Mai').id, description: 'Thuê phụ quay' });
  await post('/api/rentals', { job_id: J('Quay sự kiện ra mắt sản phẩm').id, shop: 'Rental Q3', items: 'Sony FX3 + gimbal RS3', rent_from: day(3), rent_to: day(5), fee: 900_000, deposit: 5_000_000, account_id: bank, pay_now: true });
  const cl = Object.fromEntries((await get('/api/clients')).map(c => [c.name, c]));
  await put(`/api/clients/${cl['Studio Mây'].id}`, { name: 'Studio Mây', kind: 'agency', phone: '0901234567' });
  await put(`/api/clients/${cl['Anh Minh'].id}`, { name: 'Anh Minh', kind: 'owner' });
  let g = await post('/api/goals', { name: 'Quỹ dự phòng', target_amount: 15_000_000, is_emergency: true, monthly_plan: 1_000_000 });
  await post(`/api/goals/${g.id}/allocations`, { amount: 6_000_000 });
  g = await post('/api/goals', { name: 'Mua máy ảnh mới', target_amount: 30_000_000, target_date: day(330), monthly_plan: 2_000_000 });
  await post(`/api/goals/${g.id}/allocations`, { amount: 4_000_000 });
  await post('/api/obligations', { name: 'Tiền nhà', amount: 3_000_000, due_date: day(6), recurrence: 'monthly' });
}
