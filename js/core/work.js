// Nghiệp vụ mới (12/2026): tiến độ show, giờ làm, thuê thiết bị, khách hàng, chốt số dư, khoản hay chi, thu nhập theo giờ.
// Mọi hàm ghi nhận (tx, db, ...) và chạy trong MỘT lần ghi nguyên khối, giống services.js.
import * as fe from './finance.js';
import { AppError } from './store.js';
import * as sv from './services.js';
import { jobStage, nextStage, stageFlow, statusOfStage, stageOfStatus } from './stages.js';

const fmt = n => new Intl.NumberFormat('vi-VN').format(n);
const owned = sv.owned;

// ======================= danh mục tự tạo khi cần =======================
function ensureCategory(tx, db, name, icon, color, kind = 'expense') {
  const found = db.live('categories').find(c => c.kind === kind && c.name.toLowerCase() === name.toLowerCase());
  if (found) return found.id;
  const sort = Math.max(0, ...db.live('categories').filter(c => c.kind === kind).map(c => c.sort || 0)) + 1;
  return tx.insert('categories', { name, kind, icon, color, sort, is_system: 0 }).id;
}
export const PETTY_CAT = ['Lặt vặt chưa ghi', '🪙', '#A9A39A'];
export const RENT_CAT = ['Thuê thiết bị', '📦', '#5F8370'];

// ======================= tiến độ show =======================
/** Đổi bước tiến độ. Đã bàn giao → ghi ngày bàn giao, show thành "đã xong" (phần khách chưa trả thành công nợ). */
export function setStage(tx, db, id, stage, today, { deliver_link } = {}) {
  const job = owned(db, 'jobs', id, 'show');
  if (job.work_status === 'cancelled') throw new AppError(409, 'cancelled', 'Show đã hủy.');
  const flow = stageFlow(job.work_type);
  if (stage !== 'revising' && !flow.includes(stage)) throw new AppError(422, 'bad_stage', 'Bước này không có trong loại việc của show.');
  const set = { stage, work_status: statusOfStage(stage) };
  if (stage === 'delivered') set.delivered_at = job.delivered_at || today;
  else set.delivered_at = null;
  if (deliver_link !== undefined) set.deliver_link = deliver_link || null;
  if (job.draft) set.draft = 0;
  tx.update('jobs', id, set);
  tx.audit('job', id, 'stage', { from: jobStage(job), to: stage });
}

/** Khách yêu cầu sửa: tăng số lần sửa, chuyển sang Đang sửa. */
export function addRevision(tx, db, id, note) {
  const job = owned(db, 'jobs', id, 'show');
  if (job.work_status === 'cancelled') throw new AppError(409, 'cancelled', 'Show đã hủy.');
  tx.update('jobs', id, { stage: 'revising', work_status: 'in_progress', revisions: (job.revisions || 0) + 1, delivered_at: null });
  tx.audit('job', id, 'revision', { no: (job.revisions || 0) + 1, note });
}

/** Hạn giao của show: ô "Hạn giao" hoặc ngày "Hạn bàn giao" muộn nhất trong lịch. */
export function deliverDue(db, job) {
  if (job.deliver_due) return job.deliver_due;
  let d = null;
  for (const s of db.live('job_sessions')) if (s.job_id === job.id && s.kind === 'deadline' && (!d || s.date > d)) d = s.date;
  return d;
}

/** Show chưa bàn giao: có hạn giao (sắp tới hoặc trễ) xếp trước, sau đó đến show đang làm hậu kỳ chưa đặt hạn. */
export function deliveries(db, today, { days = 30 } = {}) {
  const until = fe.addDays(today, days);
  const out = [];
  for (const j of fe.jobsWithMoney(db, today, j => j.work_status !== 'cancelled')) {
    if (j.stage === 'delivered' || j.draft) continue;
    const due = deliverDue(db, j);
    const flow = stageFlow(j.work_type);
    const post = flow.indexOf(j.stage) > 0 || j.stage === 'revising';  // đã qua bước "Đã chốt"
    if (due ? due > until && !post : !post) continue;
    out.push({ id: j.id, title: j.title, client_name: j.client_name, work_type: j.work_type, stage: j.stage, revisions: j.revisions,
      due, late_days: due && due < today ? fe.diffDays(due, today) : 0, days_left: due ? fe.diffDays(today, due) : null });
  }
  return out.sort((a, b) => (a.due ? 0 : 1) - (b.due ? 0 : 1) || (a.due || '').localeCompare(b.due || '') || a.title.localeCompare(b.title));
}

// ======================= chi phí, lãi của show =======================
export function jobCosts(db, jobId) {
  const cats = new Map(db.all('categories').map(c => [c.id, c]));
  return db.live('transactions').filter(t => t.job_id === jobId && t.kind === 'expense')
    .map(t => ({ id: t.id, date: t.date, description: t.description, category_name: cats.get(t.category_id)?.name || null,
      category_icon: cats.get(t.category_id)?.icon || null, amount: -fe.txSum(db, t) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const SHOW_KINDS = new Set(['shoot', 'photo', 'edit', 'retouch', 'other']);
export const TIME_KINDS = { shoot: 'Quay', photo: 'Chụp', edit: 'Dựng', retouch: 'Chỉnh ảnh', other: 'Việc khác cho show', study: 'Tự học, luyện tập', personal: 'Dự án riêng' };

const sessMinutes = s => {
  if (!s.start_time || !s.end_time) return 0;
  const [h1, m1] = s.start_time.split(':').map(Number), [h2, m2] = s.end_time.split(':').map(Number);
  const d = h2 * 60 + m2 - h1 * 60 - m1;
  return d < 0 ? d + 1440 : d;  // qua đêm
};

/** Giờ làm của từng show: giờ bấm/nhập + giờ buổi quay, chụp trong lịch (nếu show đó chưa bấm giờ quay/chụp). */
export function jobHours(db) {
  const by = new Map();
  const add = (id, k, m) => { if (!id || !m) return; const o = by.get(id) || { total: 0, by_kind: {}, logged: new Set() }; o.total += m; o.by_kind[k] = (o.by_kind[k] || 0) + m; by.set(id, o); };
  for (const l of db.live('time_logs')) {
    if (!l.job_id || !l.ended_at) continue;
    add(l.job_id, l.kind, l.minutes || 0);
    by.get(l.job_id)?.logged.add(l.kind);
  }
  for (const s of db.live('job_sessions')) {
    if (s.kind !== 'shoot' && s.kind !== 'photo') continue;
    const kind = s.kind === 'photo' ? 'photo' : 'shoot';
    if (by.get(s.job_id)?.logged.has(kind)) continue;
    add(s.job_id, kind + '_plan', sessMinutes(s));
  }
  return by;
}

/** Tiền, chi phí, lãi và giờ của một show. */
export function jobEconomics(db, job, hoursMap = jobHours(db)) {
  const costs = jobCosts(db, job.id);
  const cost = costs.reduce((a, c) => a + c.amount, 0);
  const income = job.work_status === 'cancelled' ? Math.max(0, job.received) : job.total_fee;
  const profit = income - cost;
  const h = hoursMap.get(job.id);
  const minutes = h ? h.total : 0;
  return { costs, cost, income, profit, minutes, by_kind: h ? h.by_kind : {},
    per_hour: minutes >= 30 ? Math.round(profit / (minutes / 60)) : null };
}

// ======================= giờ làm =======================
const iso = d => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
export const runningLog = db => db.live('time_logs').find(l => !l.ended_at) || null;

function decorateLog(db, l) {
  const j = l.job_id ? db.get('jobs', l.job_id) : null;
  let top = [];
  try { top = l.distract_json ? JSON.parse(l.distract_json) : []; } catch (_) { }
  return { ...fe.stripPriv(l), job_title: j?.title || null, work_type: j?.work_type || null, distract_top: top };
}

export function timerState(db, today, nowMs = Date.now()) {
  const r = runningLog(db);
  const week0 = fe.addDays(today, -fe.weekday(today));
  let today_min = 0, week_min = 0;
  for (const l of db.live('time_logs')) {
    if (!l.ended_at) continue;
    if (l.date === today) today_min += l.minutes || 0;
    if (l.date >= week0 && l.date <= today) week_min += l.minutes || 0;
  }
  const run = r ? { ...decorateLog(db, r), elapsed_min: Math.max(0, Math.floor((nowMs - Date.parse(r.started_at)) / 60000)) } : null;
  return { running: run, today_min, week_min, server_now: iso(nowMs) };
}

function closeLog(tx, l, endMs, extra = {}) {
  const start = Date.parse(l.started_at);
  const minutes = Math.max(0, Math.round((endMs - start) / 60000));
  tx.update('time_logs', l.id, { ended_at: iso(endMs), minutes, ...extra });
  return minutes;
}

export const MAX_RUN_MIN = 12 * 60;

export function startTimer(tx, db, data, today, nowMs = Date.now()) {
  if (data.job_id) { const j = owned(db, 'jobs', data.job_id, 'show'); if (j.work_status === 'cancelled') throw new AppError(409, 'cancelled', 'Show đã hủy.'); }
  if (!data.job_id && SHOW_KINDS.has(data.kind) && data.kind !== 'other') throw new AppError(422, 'need_job', 'Chọn show cho việc này, hoặc chọn "Tự học" / "Dự án riêng".', { job_id: 'Chọn show' });
  const cur = runningLog(db);
  if (cur) closeLog(tx, cur, Math.min(nowMs, Date.parse(cur.started_at) + MAX_RUN_MIN * 60000));
  const l = tx.insert('time_logs', { job_id: data.job_id || null, kind: data.kind, date: today, started_at: iso(nowMs), ended_at: null,
    minutes: null, note: data.note ?? null, source: 'timer', distract_min: null, idle_min: null, distract_json: null, away_count: null });
  tx.audit('time_log', l.id, 'start', data);
  return decorateLog(db, l);
}

export function stopTimer(tx, db, data, nowMs = Date.now()) {
  const cur = runningLog(db);
  if (!cur) throw new AppError(409, 'not_running', 'Không có đồng hồ nào đang chạy.');
  let end = data.ended_at ? Date.parse(data.ended_at) : nowMs;
  if (!Number.isFinite(end)) throw new AppError(422, 'bad_time', 'Giờ kết thúc không hợp lệ.');
  const start = Date.parse(cur.started_at);
  if (end < start) throw new AppError(422, 'bad_time', 'Giờ kết thúc phải sau giờ bắt đầu.', { ended_at: 'Trước giờ bắt đầu' });
  if (end > nowMs + 60000) end = nowMs;
  if (!data.ended_at && (end - start) / 60000 > MAX_RUN_MIN) {
    throw new AppError(409, 'too_long', 'Đồng hồ đã chạy hơn 12 tiếng, có lẽ bạn quên tắt. Hãy nhập giờ thực sự đã xong.');
  }
  const extra = {};
  if (data.note) extra.note = data.note;
  if (data.away_count != null) extra.away_count = data.away_count;
  const minutes = closeLog(tx, cur, end, extra);
  tx.audit('time_log', cur.id, 'stop', { minutes });
  return decorateLog(db, db.get('time_logs', cur.id));
}

export function addTimeLog(tx, db, data) {
  if (data.job_id) owned(db, 'jobs', data.job_id, 'show');
  if (!data.job_id && data.kind !== 'study' && data.kind !== 'personal' && data.kind !== 'other') {
    throw new AppError(422, 'need_job', 'Chọn show cho việc này, hoặc chọn "Tự học" / "Dự án riêng".', { job_id: 'Chọn show' });
  }
  const l = tx.insert('time_logs', { job_id: data.job_id || null, kind: data.kind, date: data.date, started_at: null,
    ended_at: `${data.date}T00:00:00Z`, minutes: data.minutes, note: data.note ?? null, source: 'manual' });
  tx.audit('time_log', l.id, 'create', data);
  return decorateLog(db, l);
}

export function updateTimeLog(tx, db, id, patch) {
  const l = owned(db, 'time_logs', id, 'giờ làm');
  if (!l.ended_at) throw new AppError(409, 'running', 'Đồng hồ đang chạy, hãy dừng trước khi sửa.');
  if (patch.job_id) owned(db, 'jobs', patch.job_id, 'show');
  const set = {};
  for (const f of ['kind', 'date', 'minutes', 'note']) if (patch[f] != null) set[f] = patch[f];
  if ('job_id' in patch) set.job_id = patch.job_id || null;
  tx.update('time_logs', id, set);
  return decorateLog(db, db.get('time_logs', id));
}

export function deleteTimeLog(tx, db, id) { owned(db, 'time_logs', id, 'giờ làm'); tx.softDelete('time_logs', id); }

/** Báo cáo từ tiện ích trình duyệt: thời gian lướt web xao nhãng, thời gian không đụng máy. */
export function saveFocusReport(tx, db, id, data) {
  owned(db, 'time_logs', id, 'giờ làm');
  const top = (data.top || []).filter(x => x && typeof x.domain === 'string').slice(0, 8)
    .map(x => ({ domain: x.domain.slice(0, 80), min: Math.max(0, Math.round(Number(x.min) || 0)) }));
  tx.update('time_logs', id, { distract_min: data.distract_min, idle_min: data.idle_min, distract_json: JSON.stringify(top) });
}

export function listTimeLogs(db, q = {}) {
  return db.live('time_logs').filter(l => (!q.job_id || l.job_id === q.job_id) && (!q.from || l.date >= q.from) && (!q.to || l.date <= q.to))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.started_at || b.created_at || '').localeCompare(a.started_at || a.created_at || ''))
    .slice(0, Math.min(Number(q.limit) || 200, 1000)).map(l => decorateLog(db, l));
}

// ======================= thu nhập theo giờ =======================
/** Lãi/giờ theo loại việc và theo khách, và gợi ý báo giá. Chỉ tính show đã có giờ làm. */
export function hourlyStats(db, today) {
  const hours = jobHours(db);
  const jobs = fe.jobsWithMoney(db, today, j => j.work_status !== 'cancelled' && !j.draft && j.total_fee > 0);
  const rows = jobs.map(j => ({ j, e: jobEconomics(db, j, hours) })).filter(x => x.e.minutes >= 30);
  const group = key => {
    const m = new Map();
    for (const { j, e } of rows) {
      const k = key(j); if (k == null) continue;
      const g = m.get(k) || { key: k, jobs: 0, minutes: 0, fee: 0, cost: 0, profit: 0 };
      g.jobs++; g.minutes += e.minutes; g.fee += e.income; g.cost += e.cost; g.profit += e.profit; m.set(k, g);
    }
    return [...m.values()].map(g => ({ ...g, per_hour: Math.round(g.profit / (g.minutes / 60)), avg_hours: Math.round(g.minutes / g.jobs / 6) / 10,
      avg_fee: Math.round(g.fee / g.jobs), avg_cost: Math.round(g.cost / g.jobs) })).sort((a, b) => b.per_hour - a.per_hour);
  };
  const totMin = rows.reduce((a, x) => a + x.e.minutes, 0), totProfit = rows.reduce((a, x) => a + x.e.profit, 0);
  const overall = totMin ? Math.round(totProfit / (totMin / 60)) : null;
  const by_type = group(j => j.work_type);
  const clients = new Map(db.all('clients').map(c => [c.id, c.name]));
  const by_client = group(j => j.client_id || null).map(g => ({ ...g, name: clients.get(g.key) || '(Chưa có tên)' }));
  const round100k = v => Math.round(v / 100000) * 100000;
  const quotes = overall ? by_type.filter(g => g.jobs >= 2).map(g => ({ work_type: g.key, avg_hours: g.avg_hours, avg_cost: g.avg_cost, avg_fee: g.avg_fee,
    suggest: round100k(g.avg_hours * overall + g.avg_cost) })) : [];
  const mins = { show: 0, study: 0, personal: 0 };
  for (const l of db.live('time_logs')) if (l.ended_at) mins[l.kind === 'study' ? 'study' : l.kind === 'personal' ? 'personal' : 'show'] += l.minutes || 0;
  let distract = 0, tracked = 0;
  for (const l of db.live('time_logs')) if (l.ended_at && l.distract_min != null) { distract += l.distract_min; tracked += l.minutes || 0; }
  return { overall_per_hour: overall, jobs_counted: rows.length, by_type, by_client: by_client.slice(0, 15), quotes, minutes: mins,
    distract_share: tracked ? Math.round(distract / tracked * 100) : null };
}

// ======================= thuê thiết bị =======================
function rentalFeePaid(db, r) { return !!(r.fee_tx_id && db.get('transactions', r.fee_tx_id)); }

function payRentalFee(tx, db, r, amount, accountId, date, label = 'Thuê') {
  const cat = ensureCategory(tx, db, ...RENT_CAT);
  return sv.insertTx(tx, 'expense', date, [[accountId, -amount]], { category_id: cat, job_id: r.job_id || null,
    description: `${label} ${r.items}${r.shop ? ` (${r.shop})` : ''}`.slice(0, 300) });
}

export function createRental(tx, db, d, today) {
  if (d.job_id) owned(db, 'jobs', d.job_id, 'show');
  if (d.rent_to && d.rent_to < d.rent_from) throw new AppError(422, 'bad_date', 'Ngày trả phải sau ngày nhận.', { rent_to: 'Trước ngày nhận' });
  const acc = owned(db, 'accounts', d.account_id, 'tài khoản');
  const r = tx.insert('rentals', { job_id: d.job_id || null, shop: d.shop || null, items: d.items, rent_from: d.rent_from, rent_to: d.rent_to || d.rent_from,
    fee: d.fee || 0, deposit: d.deposit || 0, account_id: acc.id, note: d.note ?? null });
  const set = {};
  if (d.fee > 0 && d.pay_now) set.fee_tx_id = payRentalFee(tx, db, r, d.fee, acc.id, d.rent_from);
  if (d.deposit > 0) {
    set.deposit_tx_id = sv.insertTx(tx, 'rental_deposit', d.rent_from, [[acc.id, -d.deposit]], { job_id: d.job_id || null,
      description: `Cọc thuê ${d.items}${d.shop ? ` (${d.shop})` : ''}`.slice(0, 300) });
  }
  if (Object.keys(set).length) tx.update('rentals', r.id, set);
  tx.audit('rental', r.id, 'create', d);
  return r.id;
}

/** Trả thiết bị: trả nốt tiền thuê (nếu chưa), nhận lại cọc. Phần cọc bị giữ lại (trễ hạn, hư hỏng) ghi thành khoản chi. */
export function returnRental(tx, db, id, d, today) {
  const r = owned(db, 'rentals', id, 'lượt thuê');
  if (r.returned_at) throw new AppError(409, 'returned', 'Đã trả thiết bị này rồi.');
  const acc = owned(db, 'accounts', d.account_id || r.account_id, 'tài khoản').id;
  const date = d.date || today;
  const back = d.deposit_back ?? r.deposit ?? 0;
  if (back > (r.deposit || 0)) throw new AppError(422, 'too_much', 'Tiền cọc nhận lại lớn hơn tiền đã cọc.', { deposit_back: 'Lớn hơn tiền cọc' });
  const set = { returned_at: date, deposit_back: back };
  if (!rentalFeePaid(db, r) && r.fee > 0) set.fee_tx_id = payRentalFee(tx, db, r, r.fee + (d.extra_fee || 0), acc, date);
  else if (d.extra_fee > 0) payRentalFee(tx, db, r, d.extra_fee, acc, date, 'Phụ phí thuê');
  if (back > 0) set.refund_tx_id = sv.insertTx(tx, 'rental_refund', date, [[acc, back]], { job_id: r.job_id, description: `Nhận lại cọc ${r.items}`.slice(0, 300) });
  const kept = (r.deposit || 0) - back;
  if (kept > 0) {
    // cọc bị giữ: tiền đã ra khỏi tài khoản từ lúc cọc, giờ ghi nhận là chi tiêu (cặp "nhận lại" + "chi" để số dư không đổi)
    sv.insertTx(tx, 'rental_refund', date, [[r.account_id, kept]], { job_id: r.job_id, description: `Cọc bị giữ: ${r.items}`.slice(0, 300) });
    sv.insertTx(tx, 'expense', date, [[r.account_id, -kept]], { category_id: ensureCategory(tx, db, ...RENT_CAT), job_id: r.job_id,
      description: `Bị giữ cọc ${r.items}${r.shop ? ` (${r.shop})` : ''}`.slice(0, 300) });
  }
  tx.update('rentals', id, set);
  tx.audit('rental', id, 'return', d);
}

export function updateRental(tx, db, id, p) {
  const r = owned(db, 'rentals', id, 'lượt thuê');
  if (p.job_id) owned(db, 'jobs', p.job_id, 'show');
  const set = {};
  for (const f of ['shop', 'items', 'rent_from', 'rent_to', 'note']) if (p[f] != null) set[f] = p[f];
  if ('job_id' in p) set.job_id = p.job_id || null;
  if ((set.rent_to || r.rent_to) < (set.rent_from || r.rent_from)) throw new AppError(422, 'bad_date', 'Ngày trả phải sau ngày nhận.', { rent_to: 'Trước ngày nhận' });
  const setLines = (txId, amount) => {
    const lines = fe.txLines(db, txId), accId = lines[0]?.account_id || r.account_id;
    for (const l of lines) tx.softDelete('transaction_lines', l.id);
    tx.insert('transaction_lines', { transaction_id: txId, account_id: accId, amount });
    tx.update('transactions', txId, {});
  };
  if (p.fee != null && p.fee !== r.fee) {
    if (r.returned_at) throw new AppError(409, 'returned', 'Đã trả thiết bị, không sửa tiền thuê ở đây được. Sửa trong mục Chi tiêu.');
    set.fee = p.fee;
    if (rentalFeePaid(db, r)) { if (p.fee > 0) setLines(r.fee_tx_id, -p.fee); else { tx.softDelete('transactions', r.fee_tx_id); set.fee_tx_id = null; } }
  }
  if (p.deposit != null && p.deposit !== r.deposit) {
    if (r.returned_at) throw new AppError(409, 'returned', 'Đã trả thiết bị, không sửa tiền cọc được.');
    set.deposit = p.deposit;
    if (r.deposit_tx_id && db.get('transactions', r.deposit_tx_id)) {
      if (p.deposit > 0) setLines(r.deposit_tx_id, -p.deposit); else { tx.softDelete('transactions', r.deposit_tx_id); set.deposit_tx_id = null; }
    } else if (p.deposit > 0) {
      set.deposit_tx_id = sv.insertTx(tx, 'rental_deposit', set.rent_from || r.rent_from, [[r.account_id, -p.deposit]], { job_id: r.job_id, description: `Cọc thuê ${set.items || r.items}` });
    }
  }
  tx.update('rentals', id, set);
  if ('job_id' in set) for (const k of ['fee_tx_id', 'deposit_tx_id', 'refund_tx_id']) {
    const tid = k in set ? set[k] : r[k];
    if (tid && db.get('transactions', tid)) tx.update('transactions', tid, { job_id: set.job_id });
  }
}

export function deleteRental(tx, db, id) {
  const r = owned(db, 'rentals', id, 'lượt thuê');
  for (const k of ['fee_tx_id', 'deposit_tx_id', 'refund_tx_id']) if (r[k] && db.get('transactions', r[k])) tx.softDelete('transactions', r[k]);
  tx.softDelete('rentals', id);
  tx.audit('rental', id, 'delete');
}

export function listRentals(db, today, q = {}) {
  const jobs = new Map(db.all('jobs').map(j => [j.id, j]));
  return db.live('rentals').filter(r => !q.job_id || r.job_id === q.job_id).map(r => ({ ...fe.stripPriv(r), job_title: jobs.get(r.job_id)?.title || null,
    fee_paid: rentalFeePaid(db, r), status: r.returned_at ? 'returned' : r.rent_to < today ? 'overdue' : r.rent_to === today ? 'due_today' : 'active',
    late_days: !r.returned_at && r.rent_to < today ? fe.diffDays(r.rent_to, today) : 0 }))
    .sort((a, b) => (a.returned_at ? 1 : 0) - (b.returned_at ? 1 : 0) || (a.returned_at ? b.rent_from.localeCompare(a.rent_from) : a.rent_to.localeCompare(b.rent_to)));
}

export function rentalSummary(db, today) {
  const active = listRentals(db, today).filter(r => !r.returned_at);
  const shops = new Map();
  for (const r of db.live('rentals').slice().sort((a, b) => (b.rent_from || '').localeCompare(a.rent_from || ''))) {
    if (!r.shop) continue;
    const k = r.shop.toLowerCase();
    if (!shops.has(k)) shops.set(k, { shop: r.shop, items: r.items, fee: r.fee, deposit: r.deposit, count: 0 });
    shops.get(k).count++;
  }
  return { active, deposits_held: active.reduce((a, r) => a + (r.deposit || 0), 0), unpaid_fees: active.filter(r => !r.fee_paid).reduce((a, r) => a + (r.fee || 0), 0),
    shops: [...shops.values()].slice(0, 20) };
}

// ======================= khách hàng =======================
export const CLIENT_KINDS = { agency: 'Agency, công ty', owner: 'Chủ show', retail: 'Khách lẻ' };

export function clientsOverview(db, today) {
  const hours = jobHours(db);
  const stats = new Map();
  for (const j of fe.jobsWithMoney(db, today, j => !!j.client_id)) {
    const s = stats.get(j.client_id) || { jobs: 0, active: 0, fee: 0, received: 0, receivable: 0, pending: 0, last_date: null, minutes: 0, profit: 0 };
    if (j.work_status !== 'cancelled') {
      s.jobs++; s.fee += j.total_fee; s.receivable += j.receivable; s.pending += j.pending;
      if (j.stage !== 'delivered') s.active++;
      const e = jobEconomics(db, j, hours);
      if (e.minutes >= 30) { s.minutes += e.minutes; s.profit += e.profit; }
    }
    s.received += j.received;
    if (!s.last_date || j.work_date > s.last_date) s.last_date = j.work_date;
    stats.set(j.client_id, s);
  }
  return db.live('clients').map(c => {
    const s = stats.get(c.id) || { jobs: 0, active: 0, fee: 0, received: 0, receivable: 0, pending: 0, last_date: null, minutes: 0, profit: 0 };
    return { ...fe.stripPriv(c), ...s, per_hour: s.minutes >= 60 ? Math.round(s.profit / (s.minutes / 60)) : null };
  }).sort((a, b) => (b.last_date || '').localeCompare(a.last_date || '') || a.name.localeCompare(b.name));
}

export function clientDetail(db, id, today) {
  owned(db, 'clients', id, 'khách hàng');
  const c = clientsOverview(db, today).find(x => x.id === id);
  const hours = jobHours(db);
  c.jobs_list = fe.jobsWithMoney(db, today, j => j.client_id === id).map(j => {
    const e = jobEconomics(db, j, hours);
    return { ...j, profit: e.profit, minutes: e.minutes, per_hour: e.per_hour };
  });
  return c;
}

// ======================= chốt số dư =======================
/** items: [{ account_id, actual, positive: 'income' | 'adjust' }]. Thiếu → "Chi lặt vặt chưa ghi"; dư → thu khác hoặc chỉ điều chỉnh. */
export function reconcile(tx, db, data, today) {
  const date = data.date || today;
  const bal = new Map(fe.accountBalances(db).map(a => [a.id, a.balance]));
  const out = [];
  for (const it of data.items) {
    const acc = owned(db, 'accounts', it.account_id, 'tài khoản');
    const diff = it.actual - (bal.get(acc.id) || 0);
    if (!diff) continue;
    const note = `Chốt số dư ${date.slice(8)}/${date.slice(5, 7)}: app ghi ${fmt(bal.get(acc.id) || 0)}đ, thực có ${fmt(it.actual)}đ`;
    if (diff < 0) {
      sv.insertTx(tx, 'expense', date, [[acc.id, diff]], { category_id: ensureCategory(tx, db, ...PETTY_CAT), description: 'Chi lặt vặt chưa ghi', note });
      out.push({ account: acc.name, kind: 'expense', amount: -diff });
    } else if (it.positive === 'income') {
      sv.insertTx(tx, 'other_income', date, [[acc.id, diff]], { category_id: sv.systemCategory(db, 'income'), description: 'Tiền dư khi chốt số dư', note });
      out.push({ account: acc.name, kind: 'other_income', amount: diff });
    } else {
      sv.insertTx(tx, 'adjustment', date, [[acc.id, diff]], { description: 'Điều chỉnh khi chốt số dư', note });
      out.push({ account: acc.name, kind: 'adjustment', amount: diff });
    }
  }
  sv.updateSettings(tx, db, { last_reconcile_at: date });
  tx.audit('reconcile', null, 'create', { date, out });
  return { items: out, spent: out.filter(x => x.kind === 'expense').reduce((a, x) => a + x.amount, 0) };
}

// ======================= khoản hay chi (một chạm) =======================
export function frequentExpenses(db, today, limit = 6) {
  const from = fe.addDays(today, -90);
  const m = new Map();
  for (const t of db.live('transactions')) {
    if (t.kind !== 'expense' || t.date < from || t.obligation_id || t.import_batch_id || t.job_id) continue;
    const amount = -fe.txSum(db, t);
    if (amount <= 0 || amount > 2_000_000) continue;
    const desc = (t.description || '').trim();
    if (/^(Chi lặt vặt chưa ghi|Phí chuyển khoản)$/i.test(desc)) continue;
    const key = `${t.category_id}|${desc.toLowerCase()}|${amount}`;
    const g = m.get(key) || { category_id: t.category_id, description: desc || null, amount, count: 0, last: '', account_id: null };
    g.count++;
    if ((t.date + (t.created_at || '')) > g.last) { g.last = t.date + (t.created_at || ''); g.account_id = fe.txLines(db, t.id)[0]?.account_id || null; }
    m.set(key, g);
  }
  const cats = new Map(db.all('categories').map(c => [c.id, c]));
  const ranked = [...m.values()].filter(g => g.count >= 2).sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
  // mỗi nội dung một nút trước (khoản hay dùng nhất), còn chỗ mới thêm mức tiền khác của cùng nội dung
  const keyOf = g => `${g.category_id}|${(g.description || '').toLowerCase()}`;
  const seen = new Set(), first = [], rest = [];
  for (const g of ranked) (seen.has(keyOf(g)) ? rest : (seen.add(keyOf(g)), first)).push(g);
  return [...first, ...rest].slice(0, limit)
    .map(g => ({ category_id: g.category_id, description: g.description, amount: g.amount, account_id: g.account_id, count: g.count,
      icon: cats.get(g.category_id)?.icon || '•', label: g.description || cats.get(g.category_id)?.name || 'Chi' }));
}

export { jobStage, nextStage, stageFlow, stageOfStatus, statusOfStage };
