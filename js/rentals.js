// Thuê thiết bị: form thuê, trả máy, danh sách. Tiền thuê là chi phí (gắn show nếu có); tiền cọc ra rồi về, không phải chi tiêu.
import { del, get, patch, post } from './api.js';
import { accountOptions, activeAccounts, changed } from './state.js';
import { busy, confirmDialog, empty, field, formData, icon, options, sheet, showErrors, toast, toastErr } from './ui.js';
import { $, dmy, formatMoneyInput, h, money, niceDate, on, parseMoney, short, today } from './util.js';

const nf = v => (v ? new Intl.NumberFormat('vi-VN').format(v) : '');

export async function openRentalForm({ rental = null, jobId = null, onDone } = {}) {
  const [data, jobsRes] = await Promise.all([get('/api/rentals'), get(`/api/jobs?from=${addDays(today(), -60)}`)]);
  const jobs = jobsRes.items.filter(j => j.work_status !== 'cancelled' && (j.stage !== 'delivered' || j.id === (rental?.job_id || jobId)));
  const shops = data.shops;
  const r = rental;
  sheet(r ? 'Sửa lượt thuê thiết bị' : 'Thuê thiết bị', `<form class="form" novalidate>
    ${field('Thiết bị', `<input class="input" name="items" maxlength="300" value="${h(r?.items || '')}" placeholder="Ví dụ: Sony FX3 + lens 24-70, gimbal RS3" autofocus>`)}
    ${field('Thuê ở đâu', `<input class="input" name="shop" list="shop-list" maxlength="100" value="${h(r?.shop || '')}" placeholder="Tên shop, người cho thuê">
      <datalist id="shop-list">${shops.map(s => `<option value="${h(s.shop)}">`).join('')}</datalist>`)}
    ${shops.length && !r ? `<div class="row wrap client-chips">${shops.slice(0, 6).map((s, i) => `<button type="button" class="chip" data-shop="${i}">${h(s.shop)}</button>`).join('')}</div>` : ''}
    <p class="small muted autofill-hint hidden"></p>
    ${field('Cho show', `<select class="input" name="job_id">${options([['', 'Không gắn show'], ...jobs.map(j => [j.id, `${j.title}${j.client_name ? ` · ${j.client_name}` : ''}`])], r?.job_id || jobId || '')}</select>`, 'Gắn show thì tiền thuê được tính vào chi phí của show đó.')}
    <div class="two">${field('Ngày nhận', `<input class="input" type="date" name="rent_from" value="${h(r?.rent_from || today())}">`)}
      ${field('Hạn trả', `<input class="input" type="date" name="rent_to" value="${h(r?.rent_to || today())}">`)}</div>
    <div class="two">${field('Tiền thuê', `<input class="input" name="fee" inputmode="numeric" value="${nf(r?.fee)}" placeholder="Ví dụ: 700k"${r?.returned_at ? ' disabled' : ''}>`)}
      ${field('Tiền cọc (nếu có)', `<input class="input" name="deposit" inputmode="numeric" value="${nf(r?.deposit)}" placeholder="0"${r?.returned_at ? ' disabled' : ''}>`, 'Cọc sẽ được trả lại, không tính là chi tiêu.')}</div>
    ${r ? '' : `<div class="two">${field('Trả từ tài khoản', `<select class="input" name="account_id">${options(accountOptions(), activeAccounts()[0]?.id)}</select>`)}
      <label class="check align-end"><input type="checkbox" name="pay_now" checked> Đã trả tiền thuê luôn</label></div>`}
    ${field('Ghi chú', `<input class="input" name="note" maxlength="300" value="${h(r?.note || '')}">`)}
    <div class="sheet-foot row">${r ? `<button type="button" class="btn ghost danger" data-del>${icon('trash')}Xóa</button>` : ''}<span class="spacer"></span>
      <button class="btn primary" type="submit">${r ? 'Lưu' : 'Lưu lượt thuê'}</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      ['fee', 'deposit'].forEach(n => formatMoneyInput(form[n]));
      const fill = s => {
        form.shop.value = s.shop;
        if (!form.items.value) form.items.value = s.items || '';
        if (!form.fee.value && s.fee) form.fee.value = nf(s.fee);
        if (!form.deposit.value && s.deposit) form.deposit.value = nf(s.deposit);
        const hint = $('.autofill-hint', root); hint.textContent = `Đã điền theo lần thuê gần nhất ở ${s.shop} (đã thuê ${s.count} lần). Sửa nếu lần này khác.`; hint.classList.remove('hidden');
      };
      on(root, 'click', '[data-shop]', (e, b) => fill(shops[+b.dataset.shop]));
      form.shop.addEventListener('change', () => { const s = shops.find(x => x.shop.toLowerCase() === form.shop.value.trim().toLowerCase()); if (s && !r) fill(s); });
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const d = formData(form);
        if (!d.items) return showErrors(form, { fields: { items: 'Nhập thiết bị thuê' } });
        const body = { items: d.items, shop: d.shop || null, job_id: d.job_id || null, rent_from: d.rent_from, rent_to: d.rent_to || d.rent_from, note: d.note || null };
        if (!r?.returned_at) { body.fee = parseMoney(d.fee || '0') || 0; body.deposit = parseMoney(d.deposit || '0') || 0; }
        if (!r) Object.assign(body, { account_id: d.account_id, pay_now: !!d.pay_now });
        await busy(form.querySelector('[type=submit]'), async () => {
          try {
            if (r) await patch('/api/rentals/' + r.id, body); else await post('/api/rentals', body);
            toast(r ? 'Đã lưu' : `Đã lưu lượt thuê${body.deposit ? `, đang cọc ${money(body.deposit)}` : ''}`);
            close(); await changed(); onDone?.();
          } catch (err) { showErrors(form, err); }
        });
      });
      $('[data-del]', root)?.addEventListener('click', async () => {
        if (!await confirmDialog('Xóa lượt thuê này? Các khoản tiền thuê và tiền cọc đi kèm cũng bị xóa.', { ok: 'Xóa', danger: true })) return;
        try { await del('/api/rentals/' + r.id); toast('Đã xóa'); close(); await changed(); onDone?.(); } catch (err) { toastErr(err); }
      });
    },
  });
}

export function openReturnForm(r, onDone) {
  sheet('Đã trả thiết bị', `<form class="form" novalidate>
    <p><b>${h(r.items)}</b>${r.shop ? ` · ${h(r.shop)}` : ''}</p>
    <div class="two">${field('Ngày trả', `<input class="input" type="date" name="date" value="${today()}">`)}
      ${field('Tài khoản', `<select class="input" name="account_id">${options(accountOptions(), r.account_id)}</select>`)}</div>
    ${r.deposit ? field('Tiền cọc nhận lại', `<input class="input" name="deposit_back" inputmode="numeric" value="${nf(r.deposit)}">`, `Đã cọc ${money(r.deposit)}. Shop giữ lại bao nhiêu (trễ hạn, hư hỏng) thì phần đó tính là chi phí.`) : ''}
    ${field(r.fee_paid ? 'Phụ phí phát sinh (nếu có)' : 'Phụ phí ngoài tiền thuê (nếu có)', `<input class="input" name="extra_fee" inputmode="numeric" placeholder="0">`)}
    ${r.fee_paid ? '' : `<p class="small muted">Tiền thuê ${money(r.fee)} chưa trả, sẽ được ghi thành khoản chi khi lưu.</p>`}
    <div class="sheet-foot"><button class="btn primary block" type="submit">Lưu</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      ['deposit_back', 'extra_fee'].forEach(n => form[n] && formatMoneyInput(form[n]));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const d = formData(form);
        const body = { date: d.date, account_id: d.account_id, extra_fee: parseMoney(d.extra_fee || '0') || 0 };
        if (form.deposit_back) body.deposit_back = parseMoney(d.deposit_back || '0') || 0;
        await busy(form.querySelector('[type=submit]'), async () => {
          try { await post(`/api/rentals/${r.id}/return`, body); toast('Đã ghi nhận trả thiết bị'); close(); await changed(); onDone?.(); }
          catch (err) { showErrors(form, err); }
        });
      });
    },
  });
}

const STATUS = { active: ['mist', 'Đang thuê'], due_today: ['amber', 'Hôm nay trả'], overdue: ['danger', 'Trễ hạn'], returned: ['', 'Đã trả'] };
export const rentalItem = r => `<div class="item" data-rental="${h(r.id)}">
  <span class="ic">📦</span>
  <span><div class="t">${h(r.items)}</div>
    <div class="s">${r.shop ? `${h(r.shop)}, ` : ''}${h(dmy(r.rent_from).slice(0, 5))} → ${h(dmy(r.rent_to).slice(0, 5))}${r.job_title ? `, ${h(r.job_title)}` : ''}</div>
    <div class="s">Thuê ${short(r.fee)}${r.fee_paid ? '' : ' (chưa trả)'}${r.deposit ? `, cọc ${short(r.deposit)}${r.returned_at ? `, nhận lại ${short(r.deposit_back || 0)}` : ''}` : ''}</div></span>
  <span class="v"><span class="chip ${STATUS[r.status][0]}">${r.status === 'overdue' ? `Trễ ${r.late_days} ngày` : STATUS[r.status][1]}</span>
    ${r.returned_at ? '' : `<button class="btn sm sage mt-xs" data-return="${h(r.id)}">Đã trả</button>`}</span></div>`;

export function bindRentalList(root, items, onDone) {
  on(root, 'click', '[data-return]', (e, b) => { e.stopPropagation(); openReturnForm(items.find(r => r.id === b.dataset.return), onDone); });
  on(root, 'click', '[data-rental]', (e, el) => { if (!e.target.closest('button')) openRentalForm({ rental: items.find(r => r.id === el.dataset.rental), onDone }); });
}

export async function rentalsView(root, tabs) {
  const data = await get('/api/rentals');
  const active = data.items.filter(r => !r.returned_at), done = data.items.filter(r => r.returned_at).slice(0, 30);
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Thuê thiết bị</h1><p class="muted">Tiền thuê tính là chi phí (của show nếu có gắn). Tiền cọc là tiền sẽ về lại, không tính là chi tiêu. Hạn trả được nhắc trên Tổng quan và Google Calendar.</p></div>
      <button class="btn primary" data-new>${icon('plus')}Thuê thiết bị</button></div>
    <div class="row wrap">${tabs}</div>
    <div class="figures mt">
      <div class="fig"><div class="k">Đang thuê</div><div class="v">${active.length}</div><div class="n">lượt chưa trả</div></div>
      <div class="fig"><div class="k">Đang cọc</div><div class="v">${money(data.deposits_held)}</div><div class="n">Sẽ nhận lại khi trả máy</div></div>
      <div class="fig"><div class="k">Tiền thuê chưa trả</div><div class="v">${money(data.unpaid_fees)}</div></div>
      <div class="fig"><div class="k">Nơi thuê quen</div><div class="v">${data.shops.length}</div></div>
    </div>
    <section class="panel"><div class="panel-head"><h2>Đang thuê</h2></div>
      <div class="list rl-active">${active.length ? active.map(rentalItem).join('') : empty('📦', 'Không có thiết bị nào đang thuê.')}</div></section>
    ${done.length ? `<section class="panel"><div class="panel-head"><h2>Đã trả</h2></div><div class="list">${done.map(rentalItem).join('')}</div></section>` : ''}
  </div>`;
  const reload = () => rentalsView(root, tabs);
  on(root, 'click', '[data-new]', () => openRentalForm({ onDone: reload }));
  bindRentalList(root, data.items, reload);
}

const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); const t = new Date(y, m - 1, d + n); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
export { niceDate };
