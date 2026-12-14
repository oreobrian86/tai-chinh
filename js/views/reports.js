import { download, get } from '../api.js';
import { C, groupedBars } from '../charts.js';
import { toastErr } from '../ui.js';
import { h, money, monthLabel, monthShort, on, short, today, WORK_TYPES } from '../util.js';
import { hm } from '../timer.js';

let months = 6;
let compare = null; // [thángA, thángB]

const pctTxt = v => (v === null || v === undefined ? '—' : (v * 100).toFixed(1).replace('.', ',') + '%');

export async function reportsView(root) {
  const [rep, hs] = await Promise.all([get('/api/reports/monthly?months=' + months), get('/api/hours/stats')]);
  const ms = rep.months;
  compare ||= [ms[ms.length - 2]?.month, ms[ms.length - 1]?.month];
  const A = ms.find(m => m.month === compare[0]) || ms[0], B = ms.find(m => m.month === compare[1]) || ms[ms.length - 1];
  const rows = [
    ['Doanh thu show đã làm', 'revenue'], ['Tiền thực về', 'cash_in'], ['Chi tiêu', 'expense'], ['Dòng tiền ròng (lợi nhuận thực tế)', 'net_cashflow'],
    ['Công nợ phát sinh từ tháng', 'receivable_from_month'], ['Số ngày làm việc', 'work_days', 'n'], ['Show hoàn thành', 'jobs_done', 'n'],
    ['Thu nhập trung bình mỗi show', 'avg_per_job'], ['Chi tiêu trung bình mỗi ngày', 'avg_daily_expense'], ['Đã để dành', 'saved'], ['Tỷ lệ tiết kiệm', 'savings_rate', 'p'],
  ];
  const fmt = (v, t) => t === 'n' ? v : t === 'p' ? pctTxt(v) : money(v);
  const diff = (a, b, k, t) => {
    if (t === 'p') return a === null || b === null ? '' : ((b - a) * 100).toFixed(1).replace('.', ',') + ' điểm';
    const d = b - a;
    if (!d) return '<span class="faint">Không đổi</span>';
    const good = k === 'expense' || k === 'avg_daily_expense' || k === 'receivable_from_month' ? d < 0 : d > 0;
    return `<span class="${good ? 'pos' : 'neg'}">${d > 0 ? '+' : '−'}${t === 'n' ? Math.abs(d) : short(Math.abs(d))}</span>`;
  };
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Báo cáo</h1><p class="muted">Doanh thu tính theo ngày làm show. Tiền về tính theo ngày nhận tiền. Hai con số này không cộng vào nhau.</p></div>
      <div class="row wrap"><button class="btn" data-x="report">Xuất báo cáo (CSV)</button><button class="btn" data-x="csv">Xuất CSV giao dịch</button></div></div>
    <div class="row wrap"><div class="seg">${[3, 6, 12].map(n => `<button data-m="${n}" aria-pressed="${months === n}">${n} tháng</button>`).join('')}</div></div>
    <div class="figures mt">
      <div class="fig"><div class="k">Doanh thu ${months} tháng</div><div class="v">${money(rep.totals.revenue)}</div><div class="n">${rep.totals.jobs_done} show, TB ${short(rep.totals.avg_per_job)}/show</div></div>
      <div class="fig"><div class="k">Tiền thực về</div><div class="v pos">${money(rep.totals.cash_in)}</div><div class="n">&nbsp;</div></div>
      <div class="fig"><div class="k">Chi tiêu</div><div class="v">${money(rep.totals.expense)}</div><div class="n">${rep.totals.work_days} ngày đi làm</div></div>
      <div class="fig"><div class="k">Dòng tiền ròng</div><div class="v ${rep.totals.net_cashflow < 0 ? 'neg' : ''}">${money(rep.totals.net_cashflow)}</div><div class="n">Tỷ lệ tiết kiệm ${pctTxt(rep.totals.savings_rate)}</div></div>
    </div>
    <section class="panel">
      <div class="panel-head"><h2>Doanh thu, tiền về và chi tiêu</h2>
        <div class="legend"><span><i class="dot" data-bg="${C.revenue}"></i>Doanh thu</span><span><i class="dot" data-bg="${C.income}"></i>Tiền về</span><span><i class="dot" data-bg="${C.expense}"></i>Chi tiêu</span></div></div>
      ${groupedBars({ labels: ms.map(m => monthShort(m.month)), height: 240, series: [
        { name: 'Doanh thu', color: C.revenue, values: ms.map(m => m.revenue) },
        { name: 'Tiền về', color: C.income, values: ms.map(m => m.cash_in) },
        { name: 'Chi tiêu', color: C.expense, values: ms.map(m => m.expense) }] })}
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Từng tháng</h2></div>
      <div class="table-wrap"><table class="t"><thead><tr><th></th>${ms.map(m => `<th class="r">${h(monthShort(m.month))}/${m.month.slice(2, 4)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(([l, k, t]) => `<tr><td>${h(l)}</td>${ms.map(m => `<td class="r">${fmt(m[k], t)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>So sánh hai tháng</h2>
        <div class="row"><select class="input w-auto" data-c="0" aria-label="Tháng thứ nhất">${ms.map(m => `<option value="${m.month}"${m.month === A.month ? ' selected' : ''}>${h(monthLabel(m.month))}</option>`).join('')}</select>
        <span class="faint">với</span><select class="input w-auto" data-c="1" aria-label="Tháng thứ hai">${ms.map(m => `<option value="${m.month}"${m.month === B.month ? ' selected' : ''}>${h(monthLabel(m.month))}</option>`).join('')}</select></div></div>
      <div class="table-wrap"><table class="t"><thead><tr><th></th><th class="r">${h(monthLabel(A.month))}</th><th class="r">${h(monthLabel(B.month))}</th><th class="r">Thay đổi</th></tr></thead>
        <tbody>${rows.map(([l, k, t]) => `<tr><td>${h(l)}</td><td class="r">${fmt(A[k], t)}</td><td class="r">${fmt(B[k], t)}</td><td class="r">${diff(A[k], B[k], k, t)}</td></tr>`).join('')}</tbody></table></div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Hiệu quả theo giờ</h2><span class="faint small">Mọi show có ghi giờ làm</span></div>
      ${hs.jobs_counted ? `<div class="stats">
        <div class="stat"><div class="k">Lãi trung bình mỗi giờ</div><div class="stat-v">${money(hs.overall_per_hour)}</div><div class="n">Từ ${hs.jobs_counted} show (tiền công trừ chi phí, chia giờ quay + dựng)</div></div>
        <div class="stat"><div class="k">Giờ làm cho show</div><div class="stat-v">${hm(hs.minutes.show)}</div><div class="n">Tự học ${hm(hs.minutes.study)}, dự án riêng ${hm(hs.minutes.personal)}</div></div>
        ${hs.distract_share !== null ? `<div class="stat"><div class="k">Lướt web trong giờ làm</div><div class="stat-v">${hs.distract_share}%</div><div class="n">Đo bằng tiện ích trình duyệt</div></div>` : ''}
      </div>
      <h3 class="mt">Theo loại việc</h3>
      <div class="table-wrap"><table class="t"><thead><tr><th>Loại việc</th><th class="r">Show</th><th class="r">Giờ TB/show</th><th class="r">Tiền công TB</th><th class="r">Chi phí TB</th><th class="r">Lãi/giờ</th></tr></thead>
        <tbody>${hs.by_type.map(g => `<tr><td>${h(WORK_TYPES[g.key] || g.key)}</td><td class="r">${g.jobs}</td><td class="r">${String(g.avg_hours).replace('.', ',')}</td><td class="r">${short(g.avg_fee)}</td><td class="r">${short(g.avg_cost)}</td><td class="r"><b>${short(g.per_hour)}</b></td></tr>`).join('')}</tbody></table></div>
      ${hs.quotes.length ? `<h3 class="mt">Gợi ý báo giá</h3><div class="list">${hs.quotes.map(q => `<div class="item"><span class="ic">💡</span><span><div class="t">${h(WORK_TYPES[q.work_type])}: nên báo khoảng <b>${money(q.suggest)}</b></div>
        <div class="s">Trung bình mất ${String(q.avg_hours).replace('.', ',')} giờ, chi phí ${short(q.avg_cost)}. Tính theo mức lãi trung bình ${short(hs.overall_per_hour)}/giờ của bạn. Hiện bạn đang báo trung bình ${short(q.avg_fee)}.</div></span><span></span></div>`).join('')}</div>` : ''}
      <h3 class="mt">Theo khách</h3>
      <div class="table-wrap"><table class="t"><thead><tr><th>Khách</th><th class="r">Show</th><th class="r">Giờ TB/show</th><th class="r">Lãi/giờ</th></tr></thead>
        <tbody>${hs.by_client.map(g => `<tr><td>${g.key ? `<a href="#/client/${h(g.key)}">${h(g.name)}</a>` : h(g.name)}</td><td class="r">${g.jobs}</td><td class="r">${String(g.avg_hours).replace('.', ',')}</td><td class="r"><b>${short(g.per_hour)}</b></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted small">Chưa có show nào ghi giờ làm. Bấm giờ khi dựng, chỉnh ảnh (giờ quay trong lịch được tính tự động) để biết show nào lãi nhất theo giờ.</p>'}
    </section>
    <p class="small faint">Công nợ hiện tại: ${money(rep.receivables)}. Xem chi tiết ở trang Công nợ cần thu.</p>
  </div>`;
  on(root, 'click', '[data-m]', (e, b) => { months = Number(b.dataset.m); compare = null; reportsView(root); });
  root.querySelectorAll('[data-c]').forEach(s => s.addEventListener('change', () => { compare[Number(s.dataset.c)] = s.value; reportsView(root); }));
  on(root, 'click', '[data-x]', async (e, b) => {
    try {
      if (b.dataset.x === 'report') await download('/api/export/report.csv?months=' + months, 'bao-cao.csv');
      else await download('/api/export/transactions.csv', 'giao-dich.csv');
    } catch (err) { toastErr(err); }
  });
}
