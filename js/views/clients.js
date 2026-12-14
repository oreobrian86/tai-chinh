// Danh sách khách hàng (agency, chủ show, khách lẻ) và trang chi tiết từng khách.
import { del, get, post, put } from '../api.js';
import { openJobForm } from '../forms.js';
import { stageLabel } from '../core/stages.js';
import { changed } from '../state.js';
import { busy, confirmDialog, empty, field, formData, icon, options, sheet, showErrors, toast, toastErr } from '../ui.js';
import { $, applyDynamic, dmy, h, money, niceDate, on, payChip, searchBox, short, WORK_ICONS } from '../util.js';
import { hm } from '../timer.js';

export const CLIENT_KINDS = { agency: 'Agency, công ty', owner: 'Chủ show', retail: 'Khách lẻ' };
const KIND_CHIP = { agency: 'mist', owner: 'sage', retail: '' };
let filter = { q: '', kind: '', sort: 'recent' };

export async function clientsView(root) {
  const all = await get('/api/clients/overview');
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Khách hàng</h1><p class="muted">Agency, chủ show và khách lẻ: số show, tiền công, đang nợ bao nhiêu và lãi mỗi giờ khi làm với từng người.</p></div>
      <button class="btn primary" data-new>${icon('plus')}Thêm khách</button></div>
    <div class="figures">
      <div class="fig"><div class="k">Khách</div><div class="v">${all.length}</div><div class="n">${all.filter(c => c.kind === 'agency').length} agency, ${all.filter(c => c.kind === 'owner').length} chủ show</div></div>
      <div class="fig"><div class="k">Đang nợ bạn</div><div class="v">${money(all.reduce((a, c) => a + c.receivable, 0))}</div><div class="n">${all.filter(c => c.receivable > 0).length} khách</div></div>
      <div class="fig"><div class="k">Show đang làm</div><div class="v">${all.reduce((a, c) => a + c.active, 0)}</div><div class="n">Chưa bàn giao</div></div>
      <div class="fig"><div class="k">Khách quen</div><div class="v">${all.filter(c => c.jobs >= 3).length}</div><div class="n">Từ 3 show trở lên</div></div>
    </div>
    <section class="panel">
      <div class="row wrap">
        <input class="input w-grow" name="q" value="${h(filter.q)}" placeholder="Tìm tên, số điện thoại" aria-label="Tìm khách">
        <select class="input w-auto" name="kind" aria-label="Loại khách">${options([['', 'Mọi loại'], ...Object.entries(CLIENT_KINDS), ['none', 'Chưa phân loại']], filter.kind)}</select>
        <select class="input w-auto" name="sort" aria-label="Sắp xếp">${options([['recent', 'Làm gần đây'], ['fee', 'Tiền công nhiều nhất'], ['debt', 'Đang nợ nhiều nhất'], ['per_hour', 'Lãi mỗi giờ cao nhất'], ['name', 'Tên A–Z']], filter.sort)}</select>
      </div>
      <div class="list mt cl-list"></div>
    </section></div>`;
  const paint = () => {
    const q = filter.q.toLowerCase();
    let items = all.filter(c => (!q || c.name.toLowerCase().includes(q) || (c.phone || '').includes(q)) &&
      (!filter.kind || (filter.kind === 'none' ? !c.kind : c.kind === filter.kind)));
    const by = { fee: (a, b) => b.fee - a.fee, debt: (a, b) => b.receivable - a.receivable, per_hour: (a, b) => (b.per_hour ?? -1e12) - (a.per_hour ?? -1e12), name: (a, b) => a.name.localeCompare(b.name) }[filter.sort];
    if (by) items = items.slice().sort(by);
    $('.cl-list', root).innerHTML = items.length ? items.map(c => `<a class="item" href="#/client/${h(c.id)}">
      <span class="ic">${c.kind === 'agency' ? '🏢' : c.kind === 'owner' ? '🎤' : '👤'}</span>
      <span><div class="t">${h(c.name)} ${c.kind ? `<span class="chip ${KIND_CHIP[c.kind]}">${h(CLIENT_KINDS[c.kind])}</span>` : ''}</div>
        <div class="s">${c.jobs} show${c.last_date ? `, gần nhất ${h(dmy(c.last_date))}` : ''}${c.per_hour !== null ? `, lãi ${short(c.per_hour)}/giờ` : ''}${c.phone ? `, ${h(c.phone)}` : ''}</div></span>
      <span class="v">${money(c.fee)}${c.receivable ? `<small><span class="chip amber">Nợ ${short(c.receivable)}</span></small>` : ''}</span></a>`).join('')
      : empty('👥', all.length ? 'Không có khách nào khớp.' : 'Chưa có khách. Khách được tự thêm khi bạn tạo show, hoặc bấm "Thêm khách".');
  };
  paint();
  searchBox($('[name=q]', root), v => { filter.q = v; paint(); }, 150);
  ['kind', 'sort'].forEach(n => $(`[name=${n}]`, root).addEventListener('change', e => { filter[n] = e.target.value; paint(); }));
  on(root, 'click', '[data-new]', () => clientForm(null, saved => { location.hash = '#/client/' + saved.id; }));
}

export async function clientView(root, params) {
  const c = await get('/api/clients/' + encodeURIComponent(params[0]));
  const live = c.jobs_list.filter(j => j.work_status !== 'cancelled');
  const tel = (c.phone || '').replace(/[^\d+]/g, '');
  root.innerHTML = `<div class="page">
    <a class="btn ghost sm" href="#/clients">${icon('left')}Khách hàng</a>
    <div class="page-head mt"><div><h1>${h(c.name)}</h1>
      <p class="muted">${c.kind ? h(CLIENT_KINDS[c.kind]) : 'Chưa phân loại'}${c.phone ? `, ${h(c.phone)}` : ''}</p></div>
      <div class="row wrap">
        ${tel ? `<a class="btn" href="tel:${h(tel)}">Gọi</a><a class="btn" href="https://zalo.me/${h(tel.replace(/^\+84/, '0'))}" target="_blank" rel="noopener noreferrer">Zalo</a>` : ''}
        <button class="btn primary" data-newjob>${icon('plus')}Show mới</button>
        <button class="btn" data-edit>${icon('edit')}Sửa</button>
      </div></div>
    ${c.note ? `<div class="notice pre">${h(c.note)}</div>` : ''}
    <div class="figures">
      <div class="fig"><div class="k">Số show</div><div class="v">${c.jobs}</div><div class="n">${c.active} đang làm</div></div>
      <div class="fig"><div class="k">Tổng tiền công</div><div class="v">${money(c.fee)}</div><div class="n">Đã nhận ${short(c.received)}</div></div>
      <div class="fig"><div class="k">Đang nợ</div><div class="v ${c.receivable ? 'neg' : ''}">${money(c.receivable)}</div><div class="n">${c.pending ? `Dự kiến thêm ${short(c.pending)}` : 'Show đã bàn giao'}</div></div>
      <div class="fig"><div class="k">Lãi mỗi giờ</div><div class="v">${c.per_hour !== null ? money(c.per_hour) : '—'}</div><div class="n">${c.minutes ? `Từ ${hm(c.minutes)} làm có ghi giờ` : 'Chưa có giờ làm'}</div></div>
    </div>
    <section class="panel"><div class="panel-head"><h2>Các show</h2></div>
      <div class="list">${c.jobs_list.length ? c.jobs_list.map(j => `<a class="item" href="#/job/${h(j.id)}">
        <span class="ic">${WORK_ICONS[j.work_type] || '•'}</span>
        <span><div class="t">${h(j.title)}</div><div class="s">${h(niceDate(j.work_date))}${j.work_status !== 'cancelled' ? `, ${h(stageLabel(j.stage, j.work_type).toLowerCase())}` : ''}${j.per_hour !== null ? `, lãi ${short(j.per_hour)}/giờ` : ''}</div></span>
        <span class="v">${money(j.total_fee)}<small>${payChip(j)}</small></span></a>`).join('') : empty('🎬', 'Chưa có show nào với khách này.')}</div></section>
    ${!live.length ? `<div class="row"><button class="btn ghost danger" data-del>${icon('trash')}Xóa khách</button></div>` : ''}
  </div>`;
  applyDynamic(root);
  $('[data-edit]', root).addEventListener('click', () => clientForm(c));
  $('[data-newjob]', root).addEventListener('click', () => openJobForm(null, { copyFrom: { client_name: c.name, title: '', work_type: c.jobs_list[0]?.work_type || 'video', total_fee: 0 } }));
  $('[data-del]', root)?.addEventListener('click', async () => {
    if (!await confirmDialog(`Xóa khách "${c.name}"?`, { ok: 'Xóa', danger: true })) return;
    try { await del('/api/clients/' + c.id); toast('Đã xóa'); location.hash = '#/clients'; await changed(); } catch (err) { toastErr(err); }
  });
}

export function clientForm(c = null, onDone) {
  sheet(c ? 'Sửa khách hàng' : 'Thêm khách hàng', `<form class="form" novalidate>
    ${field('Tên khách / agency / chủ show', `<input class="input" name="name" maxlength="200" value="${h(c?.name || '')}" autofocus>`)}
    <div class="two">${field('Loại', `<select class="input" name="kind">${options([['', 'Chưa phân loại'], ...Object.entries(CLIENT_KINDS)], c?.kind || '')}</select>`)}
      ${field('Số điện thoại', `<input class="input" name="phone" inputmode="tel" maxlength="30" value="${h(c?.phone || '')}">`)}</div>
    ${field('Ghi chú', `<textarea class="input" name="note" maxlength="2000" placeholder="Ví dụ: người liên hệ, cách thanh toán, hay trả chậm…">${h(c?.note || '')}</textarea>`)}
    <div class="sheet-foot"><button class="btn primary block" type="submit">Lưu</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const d = formData(form);
        if (!d.name) return showErrors(form, { fields: { name: 'Nhập tên' } });
        const body = { name: d.name, kind: d.kind || null, phone: d.phone || null, note: d.note || null };
        await busy(form.querySelector('[type=submit]'), async () => {
          try { const saved = c ? await put('/api/clients/' + c.id, body) : await post('/api/clients', body); toast('Đã lưu'); close(); await changed(); onDone?.(saved); }
          catch (err) { showErrors(form, err); }
        });
      });
    },
  });
}
