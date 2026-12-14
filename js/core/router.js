// Bộ định tuyến chạy trong trình duyệt: giữ nguyên các đường dẫn /api/... của bản máy chủ cũ,
// nên giao diện gọi y như trước, chỉ khác là dữ liệu đọc/ghi thẳng vào Google Sheet.
import * as fe from './finance.js';
import * as imp from './importer.js';
import * as rp from './reports.js';
import * as sv from './services.js';
import * as wk from './work.js';
import { AppError } from './store.js';
import { S, parse } from './validate.js';
import { parseQuick } from './nlp.js';
import { applyImport, desiredEvents, IMPORT_FUTURE_DAYS, IMPORT_PAST_DAYS } from './gcal.js';

const pad = n => String(n).padStart(2, '0');
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const clone = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
// "Giao dịch" giả để chạy thử applyImport mà không ghi gì.
const DRY_TX = { insert: () => ({ id: 'dry' }), update() { }, softDelete() { }, audit() { } };
const checkDates = (...ds) => ds.forEach(d => { if (!fe.isValidDate(d)) throw new AppError(422, 'bad_date', 'Ngày không hợp lệ (YYYY-MM-DD).'); });

export class Api {
  /** session: DataSession; today(): chuỗi ngày hôm nay (cho phép giả lập khi kiểm thử). */
  constructor(session, { today = localToday, now = () => Date.now(), backups = null, calendar = null, appUrl = '' } = {}) {
    this.s = session;
    this.today = today;
    this.now = now;
    this.backups = backups;
    this.calendar = calendar;
    this.appUrl = appUrl;
    this.routes = [];
    this.build();
  }

  on(method, pattern, fn, model = null) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\{(\w+)\}/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    this.routes.push({ method, re, keys, fn, model });
  }

  async handle(method, url, body) {
    const [path, qs = ''] = url.split('?');
    const q = Object.fromEntries(new URLSearchParams(qs));
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      const p = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const data = r.model ? parse(r.model, body ?? {}) : body;
      return clone(await r.fn({ p, q, body: data, today: this.today() }));
    }
    throw new AppError(404, 'not_found', 'API không tồn tại.');
  }

  // tiện ích
  read() { return this.s.read(); }
  /** Dữ liệu đủ mới (dưới 1 phút) thì dùng luôn, cũ hơn thì tải lại. */
  async fresh(maxAgeMs = 60_000) { return this.s.loadedAt && Date.now() - this.s.loadedAt < maxAgeMs ? this.s.db : this.s.refresh(); }
  withSync(st) { if (this.lastSync && (!st.gcal_last_sync || this.lastSync > st.gcal_last_sync)) st.gcal_last_sync = this.lastSync; return st; }
  write(fn) { return this.s.mutate(fn); }

  build() {
    const R = (fn) => async ctx => fn(ctx, await this.read());
    const W = (fn) => ctx => this.write((tx, db) => fn(ctx, tx, db));
    const on = this.on.bind(this);

    // ---------- khởi tạo & cài đặt ----------
    on('GET', '/api/state', R((c, db) => ({ setup_needed: sv.needsSetup(db), settings: sv.getSettings(db) })));
    on('POST', '/api/setup', W((c, tx, db) => { if (!sv.needsSetup(db)) return { ok: true, already: true }; sv.initialSetup(tx); return { ok: true }; }));
    on('GET', '/api/settings', R((c, db) => this.withSync(sv.getSettings(db))));
    on('PUT', '/api/settings', W((c, tx, db) => sv.updateSettings(tx, db, c.body)), S.Settings);

    // ---------- tổng quan ----------
    on('GET', '/api/dashboard', R(({ today }, db) => {
      const st = sv.getSettings(db);
      const fc = fe.forecast(db, today, !!st.exclude_one_off, { budget: st.monthly_budget || 0 });
      const obl = sv.obligationSummary(db, today);
      const [ms, me] = fe.monthBounds(today);
      const inc = fe.incomeBetween(db, ms, me);
      const [exp, cnt] = fe.expensesBetween(db, ms, me);
      const rev = fe.revenueBetween(db, ms, me, today);
      const series = fe.monthSeries(db, today, 6);
      const byType = {};
      for (const m of series) for (const [k, v] of Object.entries(m.revenue_by_type)) byType[k] = (byType[k] || 0) + v;
      const jobs = new Map(fe.jobsWithMoney(db, today, j => j.work_status !== 'cancelled').map(j => [j.id, j]));
      const until = fe.addDays(today, 14);
      const upcoming = db.live('job_sessions').filter(s => jobs.has(s.job_id) && s.date >= today && s.date <= until)
        .map(s => { const j = jobs.get(s.job_id); return { ...fe.stripPriv(s), title: j.title, work_type: j.work_type, client_name: j.client_name }; })
        .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time || '99').localeCompare(b.start_time || '99')).slice(0, 8);
      const rec = rp.receivablesReport(db, today);
      const warnings = [];
      if (fc.insufficient_data) warnings.push({ level: 'info', text: 'Dữ liệu chi tiêu còn ít (dưới 14 ngày hoặc dưới 10 khoản chi) nên dự báo chưa chính xác.' });
      if (fc.over_committed) warnings.push({ level: 'danger', text: 'Tiền đã dành và các khoản phải trả đang nhiều hơn số tiền bạn có.' });
      const drafts = db.live('jobs').filter(j => j.draft && j.work_status !== 'cancelled').length;
      if (drafts) warnings.push({ level: 'warn', href: '#/income/draft', text: `Có ${drafts} show nháp lấy từ Google Calendar chưa điền khách và tiền công. Bấm để xem.` });
      // show đã qua ngày làm (buổi cuối) mà chưa bấm "Đã làm xong": tiền của nó vẫn nằm ở "dự kiến"
      const lastDay = new Map();
      for (const s of db.live('job_sessions')) if (!lastDay.has(s.job_id) || s.date > lastDay.get(s.job_id)) lastDay.set(s.job_id, s.date);
      const stale = [...jobs.values()].filter(j => j.stage === 'confirmed' && !j.draft && (lastDay.get(j.id) || j.work_date) < today);
      if (stale.length) warnings.push({ level: 'info', href: '#/income', text: `Có ${stale.length} show đã qua ngày làm nhưng vẫn ở bước "Đã chốt". Cập nhật tiến độ (đã quay, đang dựng, đã bàn giao…) để app tính công nợ đúng.` });
      for (const o of obl.due_soon.slice(0, 4)) {
        const period = o.kind === 'debt' && o.installments > 1 ? ` kỳ ${o.installment_no}/${o.installments}` : '';
        warnings.push({ level: o.overdue ? 'danger' : 'warn', href: '#/expenses/obligations',
          text: `${o.overdue ? 'Quá hạn' : 'Sắp đến hạn'}: ${o.name}${period}, ${new Intl.NumberFormat('vi-VN').format(o.amount)}đ, hạn ${o.due_date.slice(8)}/${o.due_date.slice(5, 7)}.` });
      }
      if (rec.overdue_total > 0) warnings.push({ level: 'warn', text: `Có ${new Intl.NumberFormat('vi-VN').format(rec.overdue_total)}đ công nợ đã quá hạn.` });
      const rent = wk.rentalSummary(db, today);
      for (const r of rent.active.filter(r => r.rent_to <= fe.addDays(today, 1))) {
        warnings.push({ level: r.status === 'overdue' ? 'danger' : 'warn', href: '#/expenses/rentals',
          text: `${r.status === 'overdue' ? `Trễ hạn trả thiết bị ${r.late_days} ngày` : r.rent_to === today ? 'Hôm nay trả thiết bị' : 'Mai trả thiết bị'}: ${r.items}${r.shop ? ` (${r.shop})` : ''}.` });
      }
      const tm = wk.timerState(db, today, this.now());
      return { today, forecast: fc, deliveries: wk.deliveries(db, today).slice(0, 6), timer: tm,
        rentals: { deposits_held: rent.deposits_held, active: rent.active.length },
        month: { income: inc.total, job_cash: inc.job_cash, other_income: inc.other, expense: exp, expense_count: cnt, revenue: rev.earned, expected_revenue: rev.expected,
          budget: st.monthly_budget || 0, fixed_monthly: obl.fixed_monthly,
          variable_spent: db.live('transactions').filter(t => t.kind === 'expense' && !t.obligation_id && t.date >= ms && t.date <= me).reduce((a, t) => a - fe.txSum(db, t), 0) },
        obligations: { fixed_monthly: obl.fixed_monthly, debt_remaining: obl.debt_remaining },
        series, expense_by_category: fe.expenseByCategory(db, ms, me), revenue_by_type: byType, upcoming,
        receivables: { total: rec.total, overdue_total: rec.overdue_total, job_count: rec.job_count, expected_total: rec.expected.total,
          top: rec.clients.slice(0, 5).map(c => ({ client_name: c.client_name, total: c.total, max_overdue: c.max_overdue })) },
        accounts: fe.accountBalances(db), warnings };
    }));
    on('GET', '/api/forecast', R(({ today }, db) => { const st = sv.getSettings(db); return fe.forecast(db, today, !!st.exclude_one_off, { budget: st.monthly_budget || 0 }); }));

    // ---------- tài khoản / danh mục / khách ----------
    on('GET', '/api/accounts', R((c, db) => fe.accountBalances(db)));
    on('POST', '/api/accounts', W((c, tx, db) => sv.createAccount(tx, db, c.body, c.today)), S.Account);
    on('PATCH', '/api/accounts/{id}', W((c, tx, db) => sv.updateAccount(tx, db, c.p.id, c.body)), S.AccountPatch);
    on('DELETE', '/api/accounts/{id}', W((c, tx, db) => sv.deleteAccount(tx, db, c.p.id)));
    on('GET', '/api/categories', R((c, db) => sv.listCategories(db)));
    on('POST', '/api/categories', W((c, tx, db) => sv.createCategory(tx, db, c.body)), S.Category);
    on('PATCH', '/api/categories/{id}', W((c, tx, db) => sv.updateCategory(tx, db, c.p.id, c.body)), S.CategoryPatch);
    on('DELETE', '/api/categories/{id}', W((c, tx, db) => sv.deleteCategory(tx, db, c.p.id, c.q.reassign_to)));
    on('GET', '/api/clients', R((c, db) => db.live('clients').map(fe.stripPriv).sort((a, b) => a.name.localeCompare(b.name))));
    on('GET', '/api/clients/recent', R((c, db) => sv.recentClients(db)));
    on('POST', '/api/clients', W((c, tx, db) => sv.saveClient(tx, db, c.body)), S.Client);
    on('PUT', '/api/clients/{id}', W((c, tx, db) => sv.saveClient(tx, db, c.body, c.p.id)), S.Client);
    on('DELETE', '/api/clients/{id}', W((c, tx, db) => { sv.deleteClient(tx, db, c.p.id); return { ok: true }; }));

    // ---------- show / công nợ ----------
    on('GET', '/api/jobs', R(({ q, today }, db) => {
      const sts = q.status ? q.status.split(',') : null, s = (q.q || '').toLowerCase();
      const clients = new Map(db.all('clients').map(c => [c.id, c.name.toLowerCase()]));
      let items = fe.jobsWithMoney(db, today, j => (!sts || sts.includes(j.work_status)) && (!q.from || j.work_date >= q.from) &&
        (!q.to || j.work_date <= q.to) && (!q.type || j.work_type === q.type) &&
        (!s || j.title.toLowerCase().includes(s) || (clients.get(j.client_id) || '').includes(s)));
      if (q.pay === 'unpaid') items = items.filter(j => j.outstanding > 0);
      if (q.draft) items = items.filter(j => j.draft);
      const sum = k => items.reduce((a, j) => a + j[k], 0);
      return { items, totals: { fee: sum('expected_revenue'), received: sum('received'), outstanding: sum('outstanding'),
        receivable: sum('receivable'), pending: sum('pending') } };
    }));
    on('POST', '/api/jobs', W((c, tx, db) => sv.createJob(tx, db, c.body, c.today)), S.Job);
    on('GET', '/api/jobs/{id}', R((c, db) => sv.getJob(db, c.p.id, c.today)));
    on('PATCH', '/api/jobs/{id}', W((c, tx, db) => sv.updateJob(tx, db, c.p.id, c.body, c.today)), S.JobPatch);
    on('DELETE', '/api/jobs/{id}', async c => {
      const src = (await this.read()).get('jobs', c.p.id)?.gcal_src || null;
      await this.write((tx, db) => sv.deleteJob(tx, db, c.p.id));
      const out = { ok: true };
      // ?gcal=1: xóa luôn sự kiện gốc trên Google Calendar (show lấy từ lịch của bạn). Show đã xóa trong app dù bước này lỗi.
      if (c.q.gcal === '1' && src && !src.startsWith('tasks:')) {
        try {
          if (!this.calendar) throw new AppError(409, 'gcal_off', 'Chưa kết nối Google Calendar.');
          await this.calendar.deleteSourceEvent(src);
          out.gcal_deleted = true;
        } catch (e) { out.gcal_error = e.message; }
      }
      return out;
    });
    on('POST', '/api/jobs/{id}/payments', W((c, tx, db) => sv.addPayment(tx, db, c.p.id, c.body, c.today)), S.Payment);
    on('POST', '/api/jobs/{id}/cancel', W((c, tx, db) => sv.cancelJob(tx, db, c.p.id, c.body, c.today)), S.Cancel);
    on('GET', '/api/receivables', R((c, db) => rp.receivablesReport(db, c.today)));

    // ---------- giao dịch ----------
    on('GET', '/api/transactions', R((c, db) => sv.listTx(db, c.q)));
    on('POST', '/api/transactions', W((c, tx, db) => sv.createTx(tx, db, c.body, c.today)), S.Tx);
    on('GET', '/api/transactions/summary', R(({ q, today }, db) => {
      const group = q.group || 'day';
      if (!['day', 'week', 'month'].includes(group)) throw new AppError(422, 'bad_group', 'group phải là day/week/month');
      const end = q.to || today, start = q.from || fe.addDays(today, -29);
      checkDates(start, end);
      return sv.expenseSummary(db, start, end, group);
    }));
    on('PATCH', '/api/transactions/{id}', W((c, tx, db) => sv.updateTx(tx, db, c.p.id, c.body)), S.TxPatch);
    on('DELETE', '/api/transactions/{id}', W((c, tx, db) => { sv.deleteTx(tx, db, c.p.id); return { ok: true }; }));

    // ---------- lịch ----------
    const range = ({ q, today }) => {
      const [ms, me] = fe.monthBounds(today);
      const s = q.from || ms, e = q.to || me;
      checkDates(s, e);
      return [s, e];
    };
    on('GET', '/api/calendar', R((c, db) => sv.calendarRange(db, ...range(c), c.today)));
    on('GET', '/api/calendar/stats', R((c, db) => sv.workStats(db, ...range(c), c.today)));
    on('POST', '/api/day-offs', W((c, tx, db) => sv.saveDayOff(tx, db, c.body)), S.DayOff);
    on('DELETE', '/api/day-offs/{id}', W((c, tx, db) => { sv.deleteDayOff(tx, db, c.p.id); return { ok: true }; }));

    // ---------- tiết kiệm / khoản phải trả ----------
    on('GET', '/api/goals', R((c, db) => sv.goalsOverview(db, c.today)));
    on('POST', '/api/goals', W((c, tx, db) => ({ id: sv.createGoal(tx, db, c.body, c.today) })), S.Goal);
    on('PATCH', '/api/goals/{id}', W((c, tx, db) => { sv.updateGoal(tx, db, c.p.id, c.body); return { ok: true }; }), S.GoalPatch);
    on('DELETE', '/api/goals/{id}', W((c, tx, db) => { sv.deleteGoal(tx, db, c.p.id); return { ok: true }; }));
    on('POST', '/api/goals/{id}/allocations', W((c, tx, db) => sv.allocate(tx, db, c.p.id, c.body, c.today)), S.Allocation);
    on('DELETE', '/api/allocations/{id}', W((c, tx, db) => { sv.deleteAllocation(tx, db, c.p.id); return { ok: true }; }));
    on('GET', '/api/obligations', R((c, db) => sv.listObligations(db, c.q.all === '1')));
    on('GET', '/api/obligations/summary', R((c, db) => sv.obligationSummary(db, c.today)));
    on('POST', '/api/obligations', W((c, tx, db) => sv.saveObligation(tx, db, c.body)), S.Obligation);
    on('PATCH', '/api/obligations/{id}', W((c, tx, db) => sv.saveObligation(tx, db, c.body, c.p.id)), S.ObligationPatch);
    on('DELETE', '/api/obligations/{id}', W((c, tx, db) => { sv.deleteObligation(tx, db, c.p.id); return { ok: true }; }));
    on('POST', '/api/obligations/{id}/pay', W((c, tx, db) => sv.payObligation(tx, db, c.p.id, c.body, c.today)), S.PayObligation);

    // ---------- nhập file ----------
    on('POST', '/api/import/upload', async ({ body }) => {
      const f = body?.get ? body.get('file') : body?.file;
      if (!f || typeof f === 'string') throw new AppError(422, 'no_file', 'Chưa chọn file.');
      const table = await imp.parseFile(f);
      if (!table.length) throw new AppError(422, 'empty', 'File không có dữ liệu.');
      return { token: imp.storePending(f.name || '', table), header: table[0], preview: table.slice(1, 21), total_rows: table.length - 1,
        columns: Math.max(...table.slice(0, 50).map(r => r.length)), guess: imp.guessMapping(table[0]) };
    });
    on('POST', '/api/import/analyze', async c => imp.analyze(await this.s.refresh(), c.body), S.ImportMap);
    on('POST', '/api/import/commit', c => imp.commit(this.s, c.body), S.ImportMap);
    on('GET', '/api/import/batches', R((c, db) => db.live('import_batches').map(fe.stripPriv)
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')).slice(0, 50)));
    on('POST', '/api/import/batches/{id}/undo', W((c, tx, db) => imp.undo(tx, db, c.p.id)));

    // ---------- báo cáo / xuất ----------
    const months = ({ q, today }) => {
      if (q.from && q.to) {
        if (!/^\d{4}-\d{2}$/.test(q.from) || !/^\d{4}-\d{2}$/.test(q.to)) throw new AppError(422, 'bad_month', 'Tháng phải có dạng YYYY-MM');
        const out = [];
        for (let a = `${q.from}-01`; a <= `${q.to}-01` && out.length < 60; a = fe.addMonths(a, 1)) out.push(a.slice(0, 7));
        return out;
      }
      return rp.monthsBack(today, Math.max(1, Math.min(Number(q.months) || 6, 36)));
    };
    on('GET', '/api/reports/monthly', R((c, db) => {
      const rep = rp.monthlyReport(db, months(c), c.today);
      const tot = {};
      for (const k of ['revenue', 'cash_in', 'expense', 'net_cashflow', 'work_days', 'jobs_done', 'saved']) tot[k] = rep.reduce((a, r) => a + r[k], 0);
      tot.savings_rate = tot.cash_in > 0 ? Math.round(tot.saved / tot.cash_in * 10000) / 10000 : null;
      tot.avg_per_job = tot.jobs_done ? Math.round(tot.revenue / tot.jobs_done) : 0;
      return { months: rep, totals: tot, receivables: rp.receivablesReport(db, c.today).total };
    }));
    on('GET', '/api/export/transactions.csv', R(({ q, today }, db) => ({ __download: {
      filename: `giao-dich-${today}.csv`, mime: 'text/csv;charset=utf-8', content: rp.toCsv(rp.transactionsTable(db, q.from, q.to)) } })));
    on('GET', '/api/export/report.csv', R((c, db) => ({ __download: {
      filename: `bao-cao-${c.today}.csv`, mime: 'text/csv;charset=utf-8', content: rp.toCsv(rp.reportTable(rp.monthlyReport(db, months(c), c.today))) } })));
    on('GET', '/api/export/all.json', async c => { const db = await this.s.full(); return { __download: {
      filename: `toan-bo-du-lieu-${c.today}.json`, mime: 'application/json', content: JSON.stringify(rp.exportAll(db), null, 1) } }; });

    // ---------- Google Calendar (hai chiều) ----------
    const needCal = () => { if (!this.calendar) throw new AppError(400, 'demo', 'Chế độ dùng thử không đồng bộ Google Calendar.'); };
    const needRead = () => {
      needCal();
      if (this.calendar.canRead && !this.calendar.canRead()) {
        throw new AppError(403, 'gcal_scope', 'Chưa cấp quyền xem lịch. Hãy đăng xuất Google, đăng nhập lại và tick ô cho phép xem lịch.');
      }
    };
    /** Mã thật của lịch chính (để khóa nhận diện sự kiện không đổi theo cách gọi). */
    const primaryId = async () => (await this.calendar.listCalendars()).find(c => c.primary)?.id || 'primary';
    // Kéo về: sự kiện trong các lịch đã chọn → show nháp.
    const pull = async st => {
      const today = this.today();
      const from = fe.addDays(today, -IMPORT_PAST_DAYS), to = fe.addDays(today, IMPORT_FUTURE_DAYS);
      const ids = st.gcal_read_ids?.length ? st.gcal_read_ids : [await primaryId()];
      const fetched = new Map();
      for (const id of ids) {
        try { fetched.set(id, await this.calendar.listRange(id, from, to)); }
        catch (e) { if (e.status === 404 || e.status === 410) continue; throw e; }  // lịch đã bị xóa / bỏ chia sẻ
      }
      // Việc cần làm (Google Tasks): lỗi ở đây (chưa bật API, chưa cấp quyền) không làm hỏng phần lấy lịch.
      let tasksError = null;
      if (st.gcal_import_tasks && (!this.calendar.canReadTasks || this.calendar.canReadTasks())) {
        try { for (const [k, v] of await this.calendar.listTasks(from, to)) fetched.set(k, v); }
        catch (e) { if (e.code === 'google_auth') throw e; tasksError = e.message; }
      }
      // Chạy thử trên dữ liệu đang có: nếu không có gì thay đổi thì khỏi ghi (khỏi tải lại cả Sheet).
      const opts = { from, to, keyword: st.gcal_import_keyword };
      const probe = applyImport(DRY_TX, await this.fresh(), fetched, opts);
      const stats = probe.added + probe.changed + probe.removed
        ? await this.write((tx, db) => applyImport(tx, db, fetched, opts)) : probe;
      return tasksError ? { ...stats, tasks_error: tasksError } : stats;
    };
    // Đẩy lên: lịch làm việc → lịch riêng do app tạo.
    const push = async st => {
      const db = await this.fresh();
      const calId = await this.calendar.ensureCalendar(st.gcal_calendar_id);
      const stats = await this.calendar.sync(calId, desiredEvents(db, { includeFee: !!st.gcal_include_fee, appUrl: this.appUrl }));
      return { ...stats, calendar_id: calId };
    };
    const syncCal = async ({ forcePush = false } = {}) => {
      needCal();
      const st = sv.getSettings(await this.fresh());
      let out = {};
      const canRead = !this.calendar.canRead || this.calendar.canRead();
      if (st.gcal_import && canRead) out.imported = await pull(st);
      if (st.gcal_enabled || forcePush) out = { ...out, ...(await push(st)) };
      // Mốc "đồng bộ gần nhất" giữ trong bộ nhớ; chỉ ghi lên Sheet khi đổi lịch hoặc đã hơn 30 phút (đỡ một lần ghi mỗi 5 phút).
      const now = new Date().toISOString();
      this.lastSync = now;
      const calChanged = out.calendar_id && (out.calendar_id !== st.gcal_calendar_id || !st.gcal_enabled);
      if (calChanged || !st.gcal_last_sync || Date.now() - Date.parse(st.gcal_last_sync) > 30 * 60_000) {
        await this.write((tx, d) => sv.updateSettings(tx, d, { ...(calChanged ? { gcal_enabled: true, gcal_calendar_id: out.calendar_id } : {}), gcal_last_sync: now }));
      }
      return out;
    };
    on('POST', '/api/gcal/enable', () => syncCal({ forcePush: true }));
    on('POST', '/api/gcal/sync', async () => {
      const st = sv.getSettings(await this.read());
      if (!st.gcal_enabled && !st.gcal_import) return { skipped: true };
      if (!this.calendar) return { skipped: true };
      return syncCal();
    });
    on('POST', '/api/gcal/disable', W((c, tx, db) => sv.updateSettings(tx, db, { gcal_enabled: false })));
    on('GET', '/api/gcal/calendars', async () => { needRead(); return this.calendar.listCalendars(); });
    // Bật / đổi lựa chọn lấy lịch về: { calendar_ids?: [], keyword?: '' }
    on('POST', '/api/gcal/import', async ({ body }) => {
      needRead();
      const b = body || {};
      const patch = { gcal_import: true };
      if (Array.isArray(b.calendar_ids)) patch.gcal_read_ids = b.calendar_ids.filter(x => typeof x === 'string' && x.length < 300).slice(0, 20);
      if (typeof b.keyword === 'string') patch.gcal_import_keyword = b.keyword.slice(0, 200);
      if (typeof b.tasks === 'boolean') patch.gcal_import_tasks = b.tasks;
      const st0 = sv.getSettings(await this.read());
      if (!(patch.gcal_read_ids || st0.gcal_read_ids)?.length) patch.gcal_read_ids = [await primaryId()];
      await this.write((tx, db) => sv.updateSettings(tx, db, patch));
      const imported = await pull(sv.getSettings(await this.fresh()));
      await this.write((tx, d) => sv.updateSettings(tx, d, { gcal_last_sync: new Date().toISOString() }));
      return { imported };
    });
    on('POST', '/api/gcal/import/disable', W((c, tx, db) => sv.updateSettings(tx, db, { gcal_import: false })));

    // ---------- tiến độ show ----------
    on('POST', '/api/jobs/{id}/stage', W((c, tx, db) => { wk.setStage(tx, db, c.p.id, c.body.stage, c.today, c.body); return sv.getJob(db, c.p.id, c.today); }), S.Stage);
    on('POST', '/api/jobs/{id}/revision', W((c, tx, db) => { wk.addRevision(tx, db, c.p.id, c.body.note); return sv.getJob(db, c.p.id, c.today); }), S.Revision);
    on('GET', '/api/deliveries', R((c, db) => wk.deliveries(db, c.today)));

    // ---------- giờ làm ----------
    on('GET', '/api/timer', R((c, db) => wk.timerState(db, c.today, this.now())));
    on('POST', '/api/timer/start', W((c, tx, db) => wk.startTimer(tx, db, c.body, c.today, this.now())), S.TimerStart);
    on('POST', '/api/timer/stop', W((c, tx, db) => wk.stopTimer(tx, db, c.body, this.now())), S.TimerStop);
    on('GET', '/api/time-logs', R((c, db) => wk.listTimeLogs(db, c.q)));
    on('POST', '/api/time-logs', W((c, tx, db) => wk.addTimeLog(tx, db, c.body)), S.TimeLog);
    on('PATCH', '/api/time-logs/{id}', W((c, tx, db) => wk.updateTimeLog(tx, db, c.p.id, c.body)), S.TimeLogPatch);
    on('DELETE', '/api/time-logs/{id}', W((c, tx, db) => { wk.deleteTimeLog(tx, db, c.p.id); return { ok: true }; }));
    on('POST', '/api/time-logs/{id}/focus', W((c, tx, db) => { wk.saveFocusReport(tx, db, c.p.id, c.body); return { ok: true }; }), S.Focus);
    on('GET', '/api/hours/stats', R((c, db) => wk.hourlyStats(db, c.today)));
    on('GET', '/api/jobs/{id}/work', R((c, db) => {
      const j = fe.jobsWithMoney(db, c.today, x => x.id === c.p.id)[0];
      if (!j) throw sv.notFound('show');
      return { ...wk.jobEconomics(db, j), logs: wk.listTimeLogs(db, { job_id: j.id }), rentals: wk.listRentals(db, c.today, { job_id: j.id }),
        deliver_due: wk.deliverDue(db, j) };
    }));

    // ---------- thuê thiết bị ----------
    on('GET', '/api/rentals', R((c, db) => ({ items: wk.listRentals(db, c.today, c.q), ...wk.rentalSummary(db, c.today) })));
    on('POST', '/api/rentals', W((c, tx, db) => ({ id: wk.createRental(tx, db, c.body, c.today) })), S.Rental);
    on('PATCH', '/api/rentals/{id}', W((c, tx, db) => { wk.updateRental(tx, db, c.p.id, c.body); return { ok: true }; }), S.RentalPatch);
    on('POST', '/api/rentals/{id}/return', W((c, tx, db) => { wk.returnRental(tx, db, c.p.id, c.body, c.today); return { ok: true }; }), S.RentalReturn);
    on('DELETE', '/api/rentals/{id}', W((c, tx, db) => { wk.deleteRental(tx, db, c.p.id); return { ok: true }; }));

    // ---------- khách hàng (chi tiết) ----------
    on('GET', '/api/clients/overview', R((c, db) => wk.clientsOverview(db, c.today)));
    on('GET', '/api/clients/{id}', R((c, db) => wk.clientDetail(db, c.p.id, c.today)));

    // ---------- chốt số dư, khoản hay chi ----------
    on('POST', '/api/reconcile', W((c, tx, db) => wk.reconcile(tx, db, c.body, c.today)), S.Reconcile);
    on('GET', '/api/quick/frequent', R((c, db) => wk.frequentExpenses(db, c.today)));

    // ---------- nhập nhanh bằng câu ngắn ----------
    on('POST', '/api/quick/parse', R(({ body, today }, db) => {
      const ctx = { today, accounts: fe.accountBalances(db), categories: db.live('categories').map(fe.stripPriv),
        clients: db.live('clients').map(c => ({ id: c.id, name: c.name })),
        jobs: fe.jobsWithMoney(db, today, j => j.work_status !== 'cancelled').filter(j => j.outstanding > 0),
        allJobs: fe.jobsWithMoney(db, today, j => j.work_status !== 'cancelled' && j.work_date >= fe.addDays(today, -120)) };
      return { items: parseQuick(String(body?.text || '').slice(0, 5000), ctx) };
    }));
    on('POST', '/api/quick/commit', ({ body, today }) => this.write((tx, db) => {
      const items = Array.isArray(body?.items) ? body.items.slice(0, 50) : [];
      let saved = 0;
      items.forEach((it, i) => {
        try {
          if (it.type === 'expense' || it.type === 'other_income') sv.createTx(tx, db, parse(S.Tx, it.data), today);
          else if (it.type === 'job') sv.createJob(tx, db, parse(S.Job, it.data), today);
          else if (it.type === 'payment') sv.addPayment(tx, db, String(it.data?.job_id || ''), parse(S.Payment, it.data), today);
          else if (it.type === 'obligation') sv.saveObligation(tx, db, parse(S.Obligation, it.data));
          else if (it.type === 'time') wk.addTimeLog(tx, db, parse(S.TimeLog, it.data));
          else return;
          saved++;
        } catch (e) {
          const err = new AppError(e.status || 422, e.code || 'quick_error', `Dòng ${i + 1}: ${e.message}`, e.fields);
          throw err;
        }
      });
      return { saved };
    }));

    // ---------- sao lưu (Google Drive) ----------
    on('GET', '/api/backups', async () => (this.backups ? this.backups.list() : []));
    on('POST', '/api/backups', async () => {
      if (!this.backups) throw new AppError(400, 'demo', 'Chế độ dùng thử không có sao lưu.');
      const r = await this.backups.create('thu-cong');
      await this.write((tx, db) => sv.updateSettings(tx, db, { last_backup_at: new Date().toISOString() }));
      return r;
    });
    on('POST', '/api/backups/restore', async ({ body }) => {
      if (!this.backups) throw new AppError(400, 'demo', 'Chế độ dùng thử không có khôi phục.');
      return this.backups.restore(body);
    });
  }
}
