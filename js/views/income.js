import { del, get, patch, post } from '../api.js';
import { openCancelForm, openJobForm, openPaymentForm, openTxEditor } from '../forms.js';
import { busy, confirmDialog, empty, field, icon, options, sheet, showErrors, toast, toastErr } from '../ui.js';
import { timeRange,
  $, applyDynamic, daysBetween, dmy, h, JOB_STATUS, searchBox, money, monthEnd, monthStart, niceDate, on, payChip, SESSION_KINDS, short, today, WORK_ICONS, WORK_TYPES,
} from '../util.js';
import { openCostForm, renderMoneyForm } from '../forms.js';
import * as google from '../google.js';
import { nextStage, stageFlow, stageLabel } from '../core/stages.js';
import { bindRentalList, openRentalForm, rentalItem } from '../rentals.js';
import { hm, openManualLog, openTimer, TIME_KINDS } from '../timer.js';
import { changed } from '../state.js';

const tabs = active => `<div class="seg" role="tablist">
  <a class="btn sm ${active === 'jobs' ? '' : 'ghost'}" href="#/income" aria-pressed="${active === 'jobs'}">Show và dự án</a>
  <a class="btn sm ${active === 'rec' ? '' : 'ghost'}" href="#/income/receivables">Công nợ &amp; dự kiến</a>
  <a class="btn sm ${active === 'other' ? '' : 'ghost'}" href="#/income/other">Thu khác</a></div>`;

const jobItem = j => `<a class="item" href="#/job/${h(j.id)}">
  <span class="ic">${WORK_ICONS[j.work_type] || '•'}</span>
  <span><div class="t">${h(j.title)}</div>
    <div class="s">${h(niceDate(j.work_date))}${j.client_name ? `, ${h(j.client_name)}` : ''}</div></span>
  <span class="v">${money(j.work_status === 'cancelled' ? j.revenue : j.total_fee)}<small>${j.work_status === 'cancelled' ? '' : `<span class="chip stage-${h(j.stage)}">${h(j.stage === 'revising' ? `Đang sửa (${j.revisions})` : stageLabel(j.stage, j.work_type))}</span>`}${payChip(j)}</small></span></a>`;

let filter = { month: today().slice(0, 7), status: '', q: '' };

export async function incomeView(root, params) {
  let sub = params[0] || 'jobs';
  if (sub === 'draft') { filter = { month: '', status: '', q: '', draft: true }; sub = 'jobs'; params = []; }
  if (sub === 'receivables') return receivablesView(root);
  if (sub === 'other') return otherIncomeView(root);
  const data = await get('/api/jobs?' + jobsQuery());
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Thu nhập</h1><p class="muted">Mỗi show ghi một lần. Tiền khách trả từng đợt chỉ làm giảm công nợ.</p></div>
      <button class="btn primary" data-new>${icon('plus')}Show mới</button></div>
    <div class="row wrap">${tabs('jobs')}</div>
    ${filter.draft ? `<div class="notice warn mt">Đang xem show nháp lấy từ Google Calendar. Mở từng show để điền khách và tiền công.</div>` : ''}
    <section class="panel mt">
      <div class="row wrap">
        <input class="input w-auto" type="month" name="month" value="${h(filter.month)}" aria-label="Tháng">
        <select class="input w-auto" name="status" aria-label="Trạng thái">${options([['', 'Mọi trạng thái'], ...Object.entries(JOB_STATUS)], filter.status)}</select>
        <input class="input w-grow" name="q" value="${h(filter.q)}" placeholder="Tìm theo tên show hoặc khách" aria-label="Tìm">
        <button class="btn sm ghost" data-all>${filter.month ? 'Xem mọi tháng' : 'Chỉ tháng này'}</button>
      </div>
      <div class="jobs-body">${jobsBody(data)}</div>
    </section></div>`;
  on(root, 'click', '[data-new]', () => openJobForm());
  // Đổi bộ lọc / gõ tìm: chỉ vẽ lại phần danh sách, ô nhập giữ nguyên (không mất chữ đang gõ có dấu).
  let seq = 0;
  const refresh = async () => {
    const my = ++seq;
    const d = await get('/api/jobs?' + jobsQuery());
    if (my === seq) { $('.jobs-body', root).innerHTML = jobsBody(d); applyDynamic(root); }
  };
  $('[name=month]', root).addEventListener('change', e => { filter.draft = false; filter.month = e.target.value; $('[data-all]', root).textContent = filter.month ? 'Xem mọi tháng' : 'Chỉ tháng này'; refresh().catch(toastErr); });
  $('[name=status]', root).addEventListener('change', e => { filter.draft = false; filter.status = e.target.value; refresh().catch(toastErr); });
  searchBox($('[name=q]', root), v => { filter.draft = false; filter.q = v; refresh().catch(toastErr); });
  $('[data-all]', root).addEventListener('click', () => { filter.month = filter.month ? '' : today().slice(0, 7); incomeView(root, params); });
}

function jobsQuery() {
  const qs = new URLSearchParams();
  if (filter.month) { qs.set('from', filter.month + '-01'); qs.set('to', monthEnd(filter.month + '-01')); }
  if (filter.status) qs.set('status', filter.status);
  if (filter.q) qs.set('q', filter.q);
  if (filter.draft) qs.set('draft', '1');
  return qs;
}

const jobsBody = data => `<div class="stats mt">
    <div class="stat"><div class="k">Tổng tiền công</div><div class="stat-v">${money(data.totals.fee)}</div></div>
    <div class="stat"><div class="k">Đã nhận</div><div class="stat-v pos">${money(data.totals.received)}</div></div>
    <div class="stat"><div class="k">Công nợ (show đã làm xong)</div><div class="stat-v">${money(data.totals.receivable)}</div></div>
    <div class="stat"><div class="k">Dự kiến (show chưa làm)</div><div class="stat-v">${money(data.totals.pending)}</div><div class="n">${data.items.length} show</div></div>
  </div>
  <div class="list mt">${data.items.length ? data.items.map(jobItem).join('') : empty('🎬', 'Chưa có show nào khớp bộ lọc.', '<button class="btn" data-new>Thêm show</button>')}</div>`;

async function receivablesView(root) {
  const r = await get('/api/receivables');
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Công nợ và tiền dự kiến</h1><p class="muted"><b>Công nợ</b>: show đã bàn giao mà khách chưa trả đủ. <b>Dự kiến</b>: show chưa bàn giao, đã có giá. Cả hai đều chưa phải tiền, không tính vào tiền có thể tiêu. Tiền chỉ vào khi bấm "Ghi nhận tiền về".</p></div></div>
    <div class="row wrap">${tabs('rec')}</div>
    <div class="figures mt">
      <div class="fig"><div class="k">Công nợ cần thu</div><div class="v">${money(r.total)}</div><div class="n">${r.job_count} show đã làm xong, ${r.clients.length} khách</div></div>
      <div class="fig"><div class="k">Trong đó quá hạn</div><div class="v ${r.overdue_total ? 'neg' : ''}">${money(r.overdue_total)}</div><div class="n">Cần nhắc khách</div></div>
      <div class="fig"><div class="k">Tiền dự kiến</div><div class="v">${money(r.expected.total)}</div><div class="n">${r.expected.jobs.length} show chưa làm xong</div></div>
      <div class="fig"><div class="k">Cộng cả hai</div><div class="v">${money(r.total + r.expected.total)}</div><div class="n">Nếu mọi show đều thu đủ</div></div>
    </div>
    ${r.clients.length ? r.clients.map(c => `<section class="panel">
      <div class="panel-head"><div><h2>${h(c.client_name)}</h2>${c.max_overdue ? `<span class="chip danger">Quá hạn lâu nhất ${c.max_overdue} ngày</span>` : ''}</div>
        <div class="money"><b>${money(c.total)}</b></div></div>
      <div class="list">${c.jobs.map(j => `<div class="item rec-job" data-job="${h(j.id)}">
        <span class="ic">${WORK_ICONS[j.work_type]}</span>
        <span><div class="t">${h(j.title)}</div>
          <div class="s">Làm ${h(dmy(j.work_date))}, công ${short(j.total_fee)}, đã nhận ${short(j.received)}${j.due_date ? `, hạn ${h(dmy(j.due_date))}` : ''}</div>
          ${j.payments.length ? `<div class="s">Đã trả: ${j.payments.map(p => `${h(dmy(p.date))} ${h(short(p.amount))}`).join('; ')}</div>` : ''}</span>
        <span class="v">${money(j.outstanding)}<small>${payChip(j)}</small>
          <button class="btn sm sage mt-xs" data-pay="${h(j.id)}">Ghi nhận tiền về</button></span></div>`).join('')}</div>
    </section>`).join('') : `<section class="panel">${empty('✅', 'Không có công nợ. Mọi show đã làm xong đều được trả đủ.')}</section>`}
    <section class="panel">
      <div class="panel-head"><h2>Tiền dự kiến</h2><div class="money"><b>${money(r.expected.total)}</b></div></div>
      <p class="small muted">Show chưa bàn giao. Bàn giao xong bấm "Đã bàn giao", phần còn thiếu chuyển sang công nợ.</p>
      <div class="list">${r.expected.jobs.map(j => `<div class="item rec-job" data-job="${h(j.id)}">
        <span class="ic">${WORK_ICONS[j.work_type]}</span>
        <span><div class="t">${h(j.title)}${j.client_name ? ` <span class="faint">(${h(j.client_name)})</span>` : ''}</div>
          <div class="s">Làm ${h(dmy(j.work_date))}, ${h(stageLabel(j.stage, j.work_type).toLowerCase())}, công ${short(j.total_fee)}${j.received ? `, đã cọc ${short(j.received)}` : ''}</div></span>
        <span class="v">${money(j.pending)}<small>${payChip(j)}</small>
          <span class="row wrap mt-xs"><button class="btn sm" data-done="${h(j.id)}">Đã bàn giao</button><button class="btn sm ghost" data-pay="${h(j.id)}">Nhận thêm cọc</button></span></span></div>`).join('') || '<p class="muted small">Không có show nào đang chờ làm.</p>'}</div>
    </section>
  </div>`;
  on(root, 'click', '[data-done]', (e, b) => busy(b, async () => {
    e.stopPropagation();
    try { await post(`/api/jobs/${b.dataset.done}/stage`, { stage: 'delivered' }); toast('Đã bàn giao, phần còn thiếu chuyển sang công nợ. Khi khách trả, bấm "Ghi nhận tiền về".'); await changed(); }
    catch (err) { toastErr(err); }
  }));
  on(root, 'click', '[data-pay]', async (e, b) => {
    e.stopPropagation();
    const job = [...r.clients.flatMap(c => c.jobs), ...r.expected.jobs].find(j => j.id === b.dataset.pay);
    openPaymentForm(job);
  });
  on(root, 'click', '.rec-job', (e, el) => { if (!e.target.closest('button')) location.hash = '#/job/' + el.dataset.job; });
}

async function otherIncomeView(root) {
  const data = await get('/api/transactions?kind=other_income&limit=300');
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Thu khác</h1><p class="muted">Tiền vào không gắn với show nào: bán đồ cũ, quà tặng, hoàn tiền…</p></div>
      <button class="btn primary" data-new>${icon('plus')}Thêm khoản thu</button></div>
    <div class="row wrap">${tabs('other')}</div>
    <section class="panel mt"><div class="list">${data.items.length ? data.items.map(t => `<div class="item" data-tx="${h(t.id)}">
      <span class="ic">${h(t.category_icon || '💰')}</span><span><div class="t">${h(t.description || t.category_name || 'Khoản thu')}</div>
      <div class="s">${h(niceDate(t.date))}, ${h(t.lines[0]?.account_name || '')}</div></span>
      <span class="v pos">${money(t.amount, { sign: true })}</span></div>`).join('') : empty('💰', 'Chưa có khoản thu khác.')}</div></section></div>`;
  on(root, 'click', '[data-new]', () => sheet('Thêm khoản thu', '', { onMount: (b, c) => renderMoneyForm(b, { kind: 'other_income', close: c }) }));
  on(root, 'click', '[data-tx]', (e, el) => openTxEditor(data.items.find(t => t.id === el.dataset.tx)));
}

export async function jobView(root, params) {
  const [j, w] = await Promise.all([get('/api/jobs/' + encodeURIComponent(params[0])), get(`/api/jobs/${encodeURIComponent(params[0])}/work`)]);
  const pct = j.total_fee ? Math.min(100, (j.received / j.total_fee) * 100) : 0;
  const cancelled = j.work_status === 'cancelled';
  const flow = stageFlow(j.work_type);
  const cur = j.stage === 'revising' ? 'draft_sent' : j.stage;
  const curIdx = flow.indexOf(cur);
  const next = cancelled ? null : nextStage(j.stage, j.work_type);
  const canRevise = !cancelled && (j.stage === 'draft_sent' || j.stage === 'revising' || j.stage === 'delivered') && flow.includes('draft_sent');
  const due = w.deliver_due;
  const dueLate = due && j.stage !== 'delivered' && due < today();
  root.innerHTML = `<div class="page">
    <a class="btn ghost sm" href="#/income">${icon('left')}Thu nhập</a>
    <div class="page-head mt"><div><h1>${h(j.title)}</h1>
      <p class="muted">${WORK_ICONS[j.work_type]} ${h(WORK_TYPES[j.work_type])}${j.client_name ? `, <a href="#/client/${h(j.client_id)}">${h(j.client_name)}</a>` : ''}, ${h(niceDate(j.work_date))}</p></div>
      <div class="row wrap">
        ${!cancelled && j.outstanding > 0 ? `<button class="btn sage" data-pay>Ghi nhận tiền về</button>` : ''}
        ${!cancelled ? `<button class="btn" data-time>${icon('clock')}Bấm giờ</button>` : ''}
        ${!cancelled ? `<button class="btn" data-edit>${icon('edit')}Sửa</button>` : ''}
        <button class="btn" data-msg>${icon('copy')}Tin nhắn cho khách</button>
        <button class="btn ghost" data-copy>Nhân bản</button>
      </div></div>
    ${j.draft ? `<div class="notice warn draft-notice"><div><b>Show nháp lấy từ Google Calendar.</b> Điền khách và tiền công để app tính công nợ. Nếu đây là việc riêng, bấm "Không phải show", app sẽ không lấy sự kiện này nữa.</div>
      <div class="row wrap mt-xs"><button class="btn sm sage" data-fill>Điền khách và tiền công</button><button class="btn sm ghost danger" data-notshow>Không phải show</button></div></div>` : ''}
    ${j.conflicts.length ? `<div class="notice danger">Trùng giờ với: ${j.conflicts.map(c => h(c.a_job === j.id ? c.b_title : c.a_title) + ' (' + dmy(c.date) + ')').join(', ')}</div>` : ''}

    ${cancelled ? '' : `<section class="panel stage-panel">
      <div class="stepper" role="list">${flow.map((s, i) => `<div class="step ${i < curIdx ? 'done' : i === curIdx ? 'cur' : ''}" role="listitem">
        <i>${i < curIdx ? '✓' : i + 1}</i><span>${h(j.stage === 'revising' && s === 'draft_sent' ? `Đang sửa (lần ${j.revisions})` : stageLabel(s, j.work_type))}</span></div>`).join('')}</div>
      <div class="row wrap mt-xs">
        ${next ? `<button class="btn primary sm" data-stage="${next}">${next === 'delivered' ? 'Đã bàn giao' : `Chuyển sang: ${h(stageLabel(next, j.work_type))}`}</button>` : ''}
        ${canRevise ? `<button class="btn sm" data-revise>Khách yêu cầu sửa${j.revisions ? ` (đã sửa ${j.revisions} lần)` : ''}</button>` : ''}
        ${curIdx > 0 ? `<button class="btn sm ghost" data-stage="${flow[curIdx - 1]}">Lùi một bước</button>` : ''}
        <span class="spacer"></span>
        ${due ? `<span class="chip ${dueLate ? 'danger' : j.stage === 'delivered' ? '' : 'amber'}">Hạn giao ${h(dmy(due))}${dueLate ? `, trễ ${daysBetween(due, today())} ngày` : ''}</span>` : ''}
        ${j.deliver_link ? `<a class="btn sm ghost" href="${h(j.deliver_link)}" target="_blank" rel="noopener noreferrer">Mở link bàn giao</a>` : ''}
        ${j.delivered_at ? `<span class="small muted">Bàn giao ${h(dmy(j.delivered_at))}</span>` : ''}
      </div></section>`}

    <div class="grid g2">
      <section class="panel">
        <div class="panel-head"><h2>Tiền công</h2><span>${payChip(j)}</span></div>
        <div class="job-money">
          <div class="stat"><div class="k">Tổng công</div><div class="stat-v">${money(cancelled ? j.revenue : j.total_fee)}</div></div>
          <div class="stat"><div class="k">Đã nhận</div><div class="stat-v pos">${money(j.received)}</div></div>
          <div class="stat"><div class="k">${j.money_stage === 'expected' ? 'Dự kiến thu thêm' : 'Công nợ'}</div><div class="stat-v">${money(j.outstanding)}</div></div>
        </div>
        ${j.money_stage === 'expected' ? `<p class="small muted stage-note">Show chưa bàn giao nên số này mới là <b>dự kiến</b>. Bấm "Đã bàn giao" thì phần khách chưa trả thành công nợ.</p>`
          : j.money_stage === 'receivable' ? `<p class="small muted stage-note">Đã bàn giao nhưng khách chưa trả đủ. Tiền chỉ vào tài khoản khi bấm "Ghi nhận tiền về".</p>` : ''}
        <div class="bar"><i data-w="${pct}"></i></div>
        <p class="small muted mt-xs">${j.due_date ? `Hạn thanh toán ${h(dmy(j.due_date))}${j.overdue_days ? `, đã quá ${j.overdue_days} ngày` : ''}.` : 'Chưa đặt hạn thanh toán.'}
          ${cancelled ? (j.cancel_policy === 'keep' ? ' Show đã hủy, giữ lại tiền cọc.' : ' Show đã hủy, đã hoàn cọc.') : ''}</p>
        <h3 class="mt">Lịch sử thanh toán</h3>
        ${j.payments.length ? `<div class="timeline-pay mt-xs">${j.payments.map(p => `<div class="tp ${p.kind === 'job_refund' ? 'refund' : ''}">
          <div class="row"><b class="money">${money(p.amount, { sign: true })}</b><span class="spacer"></span>
            <button class="btn sm ghost" data-etx="${h(p.id)}" aria-label="Sửa">${icon('edit')}</button>
            <button class="btn sm ghost danger" data-dtx="${h(p.id)}" aria-label="Xóa">${icon('trash')}</button></div>
          <div class="small muted">${h(dmy(p.date))}, ${h(p.account_name)}${p.kind === 'job_refund' ? ', hoàn cọc' : ''}${p.note ? `, ${h(p.note)}` : ''}</div></div>`).join('')}</div>`
          : `<p class="muted small mt-xs">Chưa nhận đồng nào.</p>`}
      </section>

      <section class="panel">
        <div class="panel-head"><h2>Lãi và giờ làm</h2></div>
        <div class="job-money">
          <div class="stat"><div class="k">Chi phí</div><div class="stat-v">${money(w.cost)}</div></div>
          <div class="stat"><div class="k">Lãi thật</div><div class="stat-v ${w.profit < 0 ? 'neg' : 'pos'}">${money(w.profit)}</div></div>
          <div class="stat"><div class="k">Lãi mỗi giờ</div><div class="stat-v">${w.per_hour !== null ? money(w.per_hour) : '—'}</div><div class="n">${hm(w.minutes)} làm${hoursBreak(w.by_kind)}</div></div>
        </div>
        <h3 class="mt row">Chi phí<span class="spacer"></span><button class="btn sm ghost" data-cost>${icon('plus')}Thêm chi phí</button><button class="btn sm ghost" data-rent>${icon('box')}Thuê thiết bị</button></h3>
        <div class="list">${w.costs.length ? w.costs.map(c => `<div class="item"><span class="ic">${h(c.category_icon || '•')}</span><span><div class="t">${h(c.description || c.category_name || 'Chi phí')}</div><div class="s">${h(dmy(c.date))}</div></span><span class="v">${money(-c.amount, { sign: true })}</span></div>`).join('')
          : '<p class="small muted">Chưa có chi phí (thuê thiết bị, thuê người phụ, xăng xe…).</p>'}</div>
        ${w.rentals.length ? `<h3 class="mt">Thiết bị thuê</h3><div class="list job-rentals">${w.rentals.map(rentalItem).join('')}</div>` : ''}
        <h3 class="mt row">Giờ làm<span class="spacer"></span><button class="btn sm ghost" data-addlog>${icon('plus')}Nhập giờ</button></h3>
        <div class="list">${w.logs.length ? w.logs.map(l => `<div class="item" data-log="${h(l.id)}" role="button" tabindex="0">
          <span class="ic">${l.ended_at ? '⏱' : '●'}</span><span><div class="t">${h(TIME_KINDS[l.kind] || l.kind)}${l.ended_at ? '' : ' <span class="chip sage">Đang chạy</span>'}</div>
          <div class="s">${h(dmy(l.date))}${l.note ? `, ${h(l.note)}` : ''}${l.distract_min ? `, lướt web ${hm(l.distract_min)}${l.distract_top?.length ? ` (${l.distract_top.slice(0, 2).map(x => h(x.domain)).join(', ')})` : ''}` : ''}${l.away_count ? `, rời app ${l.away_count} lần` : ''}</div></span>
          <span class="v">${l.ended_at ? hm(l.minutes) : ''}</span></div>`).join('') : '<p class="small muted">Chưa có giờ làm. Bấm giờ khi dựng/chỉnh ảnh để biết show này lãi bao nhiêu mỗi giờ. Giờ quay trong lịch được tính tự động.</p>'}</div>
      </section>

      <section class="panel">
        <div class="panel-head"><h2>Lịch làm việc</h2></div>
        <div class="list">${j.sessions.map(s => `<div class="item">
          <span class="ic">${s.kind === 'deadline' ? '⚑' : s.kind === 'edit' ? '✂️' : s.kind === 'photo' ? '📷' : '🎥'}</span>
          <span><div class="t">${h(SESSION_KINDS[s.kind])}</div><div class="s">${s.start_time ? h(timeRange(s.start_time, s.end_time)) : 'Cả ngày'}${s.location ? `, ${h(s.location)}` : ''}</div></span>
          <span class="v small">${h(niceDate(s.date))}</span></div>`).join('')}</div>
        ${j.gcal_src ? `<p class="small faint mt-xs">Ngày giờ lấy theo Google Calendar: đổi giờ trên Google Calendar thì app tự cập nhật.</p>` : ''}
        ${j.description ? `<h3 class="mt">Nội dung</h3><p class="muted pre">${h(j.description)}</p>` : ''}
        ${j.note ? `<h3 class="mt">Ghi chú</h3><p class="muted pre">${h(j.note)}</p>` : ''}
      </section>
    </div>
    <div class="row wrap mt">
      ${!cancelled ? `<button class="btn danger" data-cancel>Hủy show</button>` : ''}
      ${j.received === 0 && !j.payments.length ? `<button class="btn ghost danger" data-del>${icon('trash')}Xóa show</button>` : ''}
    </div></div>`;
  const reload = () => jobView(root, params);
  $('[data-pay]', root)?.addEventListener('click', () => openPaymentForm(j, reload));
  $('[data-edit]', root)?.addEventListener('click', () => openJobForm(j, { onDone: reload }));
  $('[data-time]', root)?.addEventListener('click', () => openTimer({ jobId: j.id }));
  $('[data-msg]', root).addEventListener('click', () => openMessages(j, due));
  on(root, 'click', '[data-stage]', (e, b) => busy(b, async () => {
    const st = b.dataset.stage;
    if (st === 'delivered') return deliverDialog(j, reload);
    try { await post(`/api/jobs/${j.id}/stage`, { stage: st }); toast(`Đã chuyển sang: ${stageLabel(st, j.work_type)}`); await changed(); } catch (err) { toastErr(err); }
  }));
  $('[data-revise]', root)?.addEventListener('click', e => busy(e.currentTarget, async () => {
    try { const r = await post(`/api/jobs/${j.id}/revision`, {}); toast(`Đang sửa lần ${r.revisions}`); await changed(); } catch (err) { toastErr(err); }
  }));
  $('[data-cost]', root).addEventListener('click', () => openCostForm(j, reload));
  $('[data-rent]', root).addEventListener('click', () => openRentalForm({ jobId: j.id, onDone: reload }));
  $('[data-addlog]', root).addEventListener('click', () => openManualLog({ jobId: j.id, onDone: reload }));
  on(root, 'click', '[data-log]', (e, el) => { const l = w.logs.find(x => x.id === el.dataset.log); if (l.ended_at) openManualLog({ log: l, onDone: reload }); else openTimer(); });
  bindRentalList(root, w.rentals, reload);
  $('[data-fill]', root)?.addEventListener('click', () => openJobForm(j, { onDone: reload }));
  $('[data-notshow]', root)?.addEventListener('click', async () => {
    try { await del('/api/jobs/' + j.id); toast('Đã bỏ. App sẽ không lấy sự kiện này nữa.'); location.hash = '#/calendar'; await changed(); } catch (e) { toastErr(e); }
  });
  $('[data-copy]', root)?.addEventListener('click', () => openJobForm(null, { copyFrom: j, onDone: saved => { location.hash = '#/job/' + saved.id; } }));
  $('[data-cancel]', root)?.addEventListener('click', () => {
    if (j.received > 0) openCancelForm(j, reload);
    else confirmDialog('Hủy show này? Công nợ sẽ về 0.', { ok: 'Hủy show', danger: true }).then(async ok => {
      if (!ok) return;
      try { await post(`/api/jobs/${j.id}/cancel`, { policy: 'keep' }); toast('Đã hủy show'); await changed(); }
      catch (e) { toastErr(e); }
    });
  });
  $('[data-del]', root)?.addEventListener('click', () => {
    if (j.gcal_src && !j.gcal_src.startsWith('tasks:')) return deleteGcalShow(j);
    confirmDialog(`Xóa show "${j.title}"? Lịch làm việc của show cũng bị xóa.${j.gcal_src ? ' Việc cần làm trên Google Tasks vẫn giữ nguyên, xóa nó trên Google Tasks nếu muốn.' : ''}`, { ok: 'Xóa', danger: true }).then(async ok => {
      if (!ok) return;
      try { await del('/api/jobs/' + j.id); toast('Đã xóa show'); location.hash = '#/income'; await changed(); } catch (e) { toastErr(e); }
    });
  });
  on(root, 'click', '[data-etx]', async (e, b) => {
    const p = j.payments.find(x => x.id === b.dataset.etx);
    openTxEditor({ id: p.id, kind: p.kind, amount: p.amount, date: p.date, note: p.note, description: 'Thanh toán show', lines: [{ account_id: p.account_id }] }, reload);
  });
  on(root, 'click', '[data-dtx]', async (e, b) => {
    if (!await confirmDialog('Xóa lần thanh toán này? Công nợ của show sẽ tăng lại tương ứng.', { ok: 'Xóa', danger: true })) return;
    try { await del('/api/transactions/' + b.dataset.dtx); toast('Đã xóa'); await changed(); } catch (e) { toastErr(e); }
  });
}

const PLAN = { shoot_plan: 'quay theo lịch', photo_plan: 'chụp theo lịch' };
function hoursBreak(by) {
  const parts = Object.entries(by).filter(([, m]) => m > 0).map(([k, m]) => `${TIME_KINDS[k]?.toLowerCase() || PLAN[k] || k} ${hm(m)}`);
  return parts.length > 1 || (parts.length === 1 && PLAN[Object.keys(by)[0]]) ? `: ${parts.join(', ')}` : '';
}

function deliverDialog(j, reload) {
  sheet('Đã bàn giao', `<form class="form" novalidate>
    <p class="muted">Show <b>${h(j.title)}</b> sẽ chuyển sang <b>Đã bàn giao</b>.${j.outstanding > 0 ? ` Phần khách chưa trả (${money(j.outstanding)}) thành công nợ.` : ''}</p>
    ${field('Link bàn giao (tùy chọn)', `<input class="input" name="deliver_link" inputmode="url" maxlength="500" value="${h(j.deliver_link || '')}" placeholder="https://drive.google.com/…">`)}
    <div class="sheet-foot"><button class="btn primary block" type="submit">Đã bàn giao</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      form.addEventListener('submit', async e => {
        e.preventDefault();
        await busy(form.querySelector('[type=submit]'), async () => {
          try {
            await post(`/api/jobs/${j.id}/stage`, { stage: 'delivered', deliver_link: form.deliver_link.value.trim() || null });
            toast(j.outstanding > 0 ? 'Đã bàn giao. Khi khách trả, bấm "Ghi nhận tiền về".' : 'Đã bàn giao'); close(); await changed();
          } catch (err) { showErrors(form, err); }
        });
      });
    },
  });
}

/** Tin nhắn soạn sẵn để dán vào Zalo/Messenger: xác nhận lịch, nhắc thanh toán, báo đã giao file. */
function openMessages(j, due) {
  const name = j.client_name ? `anh/chị ${j.client_name}` : 'anh/chị';
  const nf = v => new Intl.NumberFormat('vi-VN').format(v) + 'đ';
  const sess = j.sessions.filter(s => s.kind !== 'deadline');
  const when = sess.length ? sess.map(s => `${dmy(s.date)}${s.start_time ? ` ${s.end_time ? timeRange(s.start_time, s.end_time) : s.start_time}` : ''}${s.location ? ` tại ${s.location}` : ''}`).join('; ') : dmy(j.work_date);
  const msgs = [
    ['Xác nhận lịch', `Chào ${name}, em xác nhận lịch ${j.title}: ${when}.\nChi phí: ${nf(j.total_fee)}${j.received ? `, đã cọc ${nf(j.received)}, còn lại ${nf(Math.max(0, j.total_fee - j.received))}` : ''}.${due ? `\nDự kiến giao file: ${dmy(due)}.` : ''}\nCó gì thay đổi ${name.split(' ')[0]} báo em sớm nhé. Cảm ơn ${name.split(' ')[0]}!`],
    ['Đã giao file', `Chào ${name}, em gửi file ${j.title}${j.deliver_link ? `: ${j.deliver_link}` : ''}.\n${name[0].toUpperCase() + name.slice(1)} xem giúp em, cần chỉnh gì cứ báo em nhé.${j.outstanding > 0 ? `\nPhần còn lại ${nf(j.outstanding)}, ${name.split(' ')[0]} thanh toán giúp em khi tiện ạ.` : ''}`],
    ['Nhắc thanh toán', `Chào ${name}, em nhắn nhẹ về khoản thanh toán ${j.title}: còn ${nf(j.outstanding)}${j.due_date ? ` (hạn ${dmy(j.due_date)})` : ''}.\nKhi tiện ${name.split(' ')[0]} chuyển giúp em nhé. Em cảm ơn ạ!`],
  ].filter(([k]) => k !== 'Nhắc thanh toán' || j.outstanding > 0);
  sheet('Tin nhắn cho khách', `<div class="stack">${msgs.map(([k, t], i) => `<div class="msg-card"><div class="row"><b>${h(k)}</b><span class="spacer"></span><button class="btn sm" data-cp="${i}">${icon('copy')}Sao chép</button></div>
    <textarea class="input msg-text" rows="5" data-t="${i}">${h(t)}</textarea></div>`).join('')}
    <p class="small muted">Sửa thoải mái trước khi sao chép. Số tài khoản ngân hàng không được thêm vào.</p></div>`, {
    onMount(root) {
      on(root, 'click', '[data-cp]', async (e, b) => {
        const t = $(`[data-t="${b.dataset.cp}"]`, root).value;
        try { await navigator.clipboard.writeText(t); toast('Đã sao chép, dán vào Zalo/Messenger để gửi'); }
        catch (_) { const ta = $(`[data-t="${b.dataset.cp}"]`, root); ta.select(); document.execCommand('copy'); toast('Đã sao chép'); }
      });
    },
  });
}

/** Show lấy từ sự kiện trên Google Calendar của bạn: hỏi có xóa luôn sự kiện gốc không. */
function deleteGcalShow(j) {
  const can = google.calendarWriteGranted();
  sheet('Xóa show', `<form class="form" novalidate>
    <p>Xóa show <b>${h(j.title)}</b>? Lịch làm việc của show cũng bị xóa.</p>
    <p class="small muted">Show này lấy từ một sự kiện trên Google Calendar của bạn.</p>
    ${can ? `<label class="check"><input type="checkbox" name="gcal" checked> Xóa luôn sự kiện trên Google Calendar</label>`
      : `<div class="notice warn small">App chưa có quyền xóa sự kiện trên lịch của bạn, nên sự kiện trên Google Calendar sẽ vẫn còn. Muốn xóa luôn từ app: đăng xuất Google, đăng nhập lại và tick ô cho phép <b>xem, tạo, sửa và xóa sự kiện trên lịch bạn sở hữu</b>.</div>`}
    <div class="sheet-foot row"><span class="spacer"></span><button type="button" class="btn ghost" data-x>Thôi</button><button class="btn danger" type="submit">Xóa show</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      $('[data-x]', root).addEventListener('click', close);
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const withGcal = can && form.gcal.checked;
        await busy(form.querySelector('[type=submit]'), async () => {
          try {
            const r = await del(`/api/jobs/${j.id}${withGcal ? '?gcal=1' : ''}`);
            close();
            if (r.gcal_error) toast(`Đã xóa show, nhưng chưa xóa được sự kiện trên Google Calendar: ${r.gcal_error}`, 'err');
            else toast(r.gcal_deleted ? 'Đã xóa show và sự kiện trên Google Calendar' : 'Đã xóa show. Sự kiện trên Google Calendar vẫn giữ nguyên.');
            location.hash = '#/income'; await changed();
          } catch (err) { toastErr(err); }
        });
      });
    },
  });
}
