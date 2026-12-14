import { del, download, get, patch, post, put } from '../api.js';
import { runtime } from '../app.js';
import * as google from '../google.js';
import { THEMES, currentTheme, setTheme } from '../theme.js';
import { changed, state } from '../state.js';
import { busy, confirmDialog, field, formData, icon, options, sheet, showErrors, toast, toastErr } from '../ui.js';
import { $, ACCOUNT_KINDS, formatMoneyInput, h, money, on, parseMoney } from '../util.js';
import { ext, sendState } from '../timer.js';

export async function settingsView(root, params) {
  const [accounts, backups, settings] = await Promise.all([get('/api/accounts'), get('/api/backups').catch(() => []), get('/api/settings')]);
  const cats = state.categories;
  const info = runtime.store?.info?.() || {};
  const canRead = !runtime.demo && google.calendarReadGranted();
  const calList = canRead && settings.gcal_import ? await get('/api/gcal/calendars').catch(() => []) : [];
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Cài đặt</h1></div></div>
    <div class="grid g2">
      <section class="panel"><div class="panel-head"><h2>Tài khoản tiền</h2><button class="btn sm" data-acc-new>${icon('plus')}Thêm</button></div>
        <div class="list">${accounts.map(a => `<div class="item" data-acc="${h(a.id)}"><span class="ic">${a.kind === 'bank' ? '🏦' : a.kind === 'ewallet' ? '📱' : a.kind === 'savings' ? '🐖' : '💵'}</span>
          <span><div class="t">${h(a.name)}${a.archived ? ' <span class="chip">Lưu trữ</span>' : ''}</div><div class="s">${h(ACCOUNT_KINDS[a.kind])}</div></span>
          <span class="v">${money(a.balance)}</span></div>`).join('')}</div>
        <p class="small muted mt-xs">Số dư được tính từ giao dịch. Để chỉnh số dư cho khớp thực tế, bấm vào tài khoản rồi nhập "Số dư thực tế hiện tại".</p></section>

      <section class="panel"><div class="panel-head"><h2>Danh mục</h2><button class="btn sm" data-cat-new>${icon('plus')}Thêm</button></div>
        <h3>Chi tiêu</h3><div class="row wrap mt-xs">${cats.filter(c => c.kind === 'expense').map(c => `<button class="chip cat-chip" data-cat="${h(c.id)}">${h(c.icon || '')} ${h(c.name)}</button>`).join('')}</div>
        <h3 class="mt">Thu khác</h3><div class="row wrap mt-xs">${cats.filter(c => c.kind === 'income').map(c => `<button class="chip cat-chip" data-cat="${h(c.id)}">${h(c.icon || '')} ${h(c.name)}</button>`).join('')}</div>
      </section>

      <section class="panel" id="focus"><div class="panel-head"><h2>Bấm giờ và tập trung</h2>${ext.installed ? '<span class="chip sage">Tiện ích đã cài</span>' : '<span class="chip amber">Chưa cài tiện ích</span>'}</div>
        <div class="form">
          <p class="small muted">Tiện ích cho Brave/Chrome trên máy tính: trong lúc bấm giờ, nó đo thời gian bạn mở các trang dưới đây (YouTube, Facebook…) và thời gian không đụng máy, rồi ghi vào lần bấm giờ đó. Lướt quá lâu thì nó nhắc. Thời gian bạn ở ngoài trình duyệt (Premiere, Lightroom…) được tính là đang làm.</p>
          ${field('Trang tính là xao nhãng (mỗi dòng một trang)', `<textarea class="input" name="distract_sites" rows="5">${h((settings.distract_sites || []).join('\n'))}</textarea>`, 'Hay xem YouTube để học hoặc tìm nhạc thì có thể bỏ youtube.com khỏi danh sách.')}
          <div class="two">
            ${field('Nhắc khi lướt liên tục quá', `<select class="input" name="nudge_minutes">${options([[0, 'Không nhắc'], [2, '2 phút'], [3, '3 phút'], [5, '5 phút'], [10, '10 phút']], settings.nudge_minutes ?? 3)}</select>`)}
            ${field('Pomodoro', `<select class="input" name="pomo">${options([['25/5', '25 phút làm, 5 phút nghỉ'], ['50/10', '50 phút làm, 10 phút nghỉ'], ['90/15', '90 phút làm, 15 phút nghỉ']], `${settings.pomodoro_work || 50}/${settings.pomodoro_break || 10}`)}</select>`)}
          </div>
          <label class="check"><input type="checkbox" name="block_on_pomodoro"${settings.block_on_pomodoro !== false ? ' checked' : ''}> Chặn các trang xao nhãng khi đang Pomodoro</label>
          <label class="check"><input type="checkbox" name="block_on_timer"${settings.block_on_timer ? ' checked' : ''}> Chặn cả khi bấm giờ thường (không Pomodoro)</label>
          <details class="more"${ext.installed ? '' : ' open'}><summary>Cách cài tiện ích (một lần, trên máy tính)</summary><ol class="small muted install-steps">
            <li>Trong thư mục app (ví dụ <code>E:\\tai-chinh-web-v6</code>) có thư mục <b>extension</b>.</li>
            <li>Mở Brave, gõ <code>brave://extensions</code> vào thanh địa chỉ (Chrome thì gõ <code>chrome://extensions</code>).</li>
            <li>Bật <b>Developer mode</b> (Chế độ dành cho nhà phát triển) ở góc trên bên phải.</li>
            <li>Bấm <b>Load unpacked</b> (Tải tiện ích đã giải nén), chọn thư mục <b>extension</b>.</li>
            <li>Mở lại trang app này. Mục này hiện "Tiện ích đã cài" là xong.</li></ol>
            <p class="small muted">Tiện ích chỉ chạy trên máy tính. Trên điện thoại, màn hình tập trung đếm số lần bạn rời app; muốn chặn hẳn thì bật <b>Chế độ tập trung</b> có sẵn của Android (Cài đặt → Sức khỏe kỹ thuật số).</p></details>
        </div></section>

      <section class="panel"><div class="panel-head"><h2>Chế độ nền</h2></div>
        <div class="theme-grid">${THEMES.map(([k, l, c]) => `<button class="theme-opt" data-theme-opt="${k}" aria-pressed="${currentTheme() === k}">
          <div class="theme-swatch" data-bg="${c[0]}"><i data-bg="${c[1]}"></i><i data-bg="${c[2]}"></i></div>${l}</button>`).join('')}</div>
        <p class="small muted mt-xs">Mỗi thiết bị nhớ lựa chọn riêng, ví dụ máy tính dùng Kem sáng, điện thoại dùng Đen OLED cho đỡ tốn pin.</p>
      </section>

      <section class="panel"><div class="panel-head"><h2>Bảo mật và hiển thị</h2></div>
        <div class="form">
          ${field('Tên hiển thị', `<input class="input" name="display_name" maxlength="100" value="${h(settings.display_name || '')}" placeholder="Tên của bạn">`)}
          ${field('Tự khóa sau khi không dùng', `<select class="input" name="lock_minutes">${options([[0, 'Không tự khóa'], [2, '2 phút'], [5, '5 phút'], [10, '10 phút'], [30, '30 phút'], [60, '1 giờ']], settings.lock_minutes)}</select>`,
            'Khi khóa, dữ liệu bị xóa khỏi bộ nhớ của trình duyệt; mở lại bằng đăng nhập Google.')}
          <label class="check"><input type="checkbox" name="hide_amounts"${settings.hide_amounts ? ' checked' : ''}> Ẩn số tiền trên màn hình (bật/tắt nhanh bằng nút con mắt)</label>
          <label class="check"><input type="checkbox" name="exclude_one_off"${settings.exclude_one_off ? ' checked' : ''}> Bỏ các khoản chi lớn bất thường khỏi mức chi trung bình khi dự báo</label>
          <div class="row wrap"><button class="btn" data-lock>${icon('lock')}Khóa ngay</button>
            ${runtime.demo ? '' : '<button class="btn ghost danger" data-logout>Đăng xuất Google</button>'}</div>
        </div></section>

      <section class="panel"><div class="panel-head"><h2>Google Calendar</h2>${settings.gcal_enabled || settings.gcal_import ? '<span class="chip sage">Đang đồng bộ</span>' : ''}</div>
        ${runtime.demo ? '<p class="muted small">Chế độ dùng thử không đồng bộ Google Calendar.</p>' : `
        <h3>Lấy lịch từ Google Calendar về app</h3>
        <p class="small muted">Sự kiện và việc cần làm bạn thêm trên Google Calendar (trên điện thoại hay máy tính) sẽ tự hiện trong app thành <b>show nháp, chưa có giá</b>. Mở show nháp để điền khách và tiền công, hoặc bấm "Không phải show" nếu đó là việc riêng. Đổi giờ hay xóa sự kiện trên Google thì app tự cập nhật theo. App chỉ đọc, không sửa lịch của bạn.</p>
        ${!canRead ? `<div class="notice warn mt-xs">Lần đăng nhập này chưa có quyền xem lịch. Bấm <b>Đăng xuất Google</b> ở mục Bảo mật, đăng nhập lại và tick ô cho phép <b>xem lịch</b>.</div>` : ''}
        ${settings.gcal_import && canRead ? `
          <div class="field mt-xs"><span>Lấy từ các lịch</span><div class="stack">${calList.filter(c => c.id !== settings.gcal_calendar_id).map(c => `<label class="check"><input type="checkbox" name="gcal_cal" value="${h(c.id)}"${(settings.gcal_read_ids || []).includes(c.id) ? ' checked' : ''}> ${h(c.primary ? `${c.name} (lịch chính)` : c.name)}</label>`).join('') || '<span class="small muted">Không tải được danh sách lịch.</span>'}</div></div>
          <label class="check mt-xs"><input type="checkbox" name="gcal_import_tasks"${settings.gcal_import_tasks ? ' checked' : ''}> Lấy cả <b>Việc cần làm</b> (Google Tasks) có đặt ngày</label>
          ${settings.gcal_import_tasks && !google.tasksReadGranted() ? `<div class="notice warn mt-xs">Lần đăng nhập này chưa có quyền xem Việc cần làm. Đăng xuất Google, đăng nhập lại và tick ô cho phép <b>Tasks</b>.</div>` : ''}
          ${field('Chỉ lấy sự kiện có chữ (tùy chọn)', `<input class="input" name="gcal_import_keyword" maxlength="200" value="${h(settings.gcal_import_keyword || '')}" placeholder="Ví dụ: quay, chụp, show">`,
            'Để trống: lấy mọi sự kiện. Nhiều từ thì cách nhau dấu phẩy. Sinh nhật và việc lặp lại hằng tuần luôn được bỏ qua.')}
          <div class="row wrap mt-xs"><button class="btn sm sage" data-gimp="save">Lưu và lấy lịch ngay</button><button class="btn sm ghost danger" data-gimp="off">Tắt lấy lịch về</button></div>`
        : `<div class="row wrap mt-xs"><button class="btn sm sage" data-gimp="on"${canRead ? '' : ' disabled'}>Bật lấy lịch về</button></div>`}

        ${settings.gcal_import && canRead ? `<p class="small ${google.calendarWriteGranted() ? 'sage-fg' : 'muted'} mt-xs">${google.calendarWriteGranted()
          ? '✓ Khi bấm "Xóa show" với show lấy từ lịch của bạn, app có thể xóa luôn sự kiện gốc (app sẽ hỏi trước). Nút "Không phải show" không xóa sự kiện.'
          : 'Xóa show lấy từ lịch của bạn thì sự kiện gốc trên Google Calendar vẫn còn. Muốn app xóa luôn: đăng xuất, đăng nhập lại và tick ô cho phép sửa sự kiện trên lịch bạn sở hữu.'}</p>` : ''}
        <h3 class="mt">Đưa lịch làm việc lên Google Calendar</h3>
        <p class="small muted">Show tạo trong app được đưa lên một lịch riêng tên <b>Lịch làm việc freelance</b>, để xem cùng lịch cá nhân và nhận nhắc việc trên điện thoại. Show lấy từ Google Calendar thì đã có sẵn trên lịch của bạn nên không đưa lên lần nữa.</p>
        ${!google.calendarGranted() ? `<div class="notice warn mt-xs">Lần đăng nhập này chưa có quyền tạo lịch. Đăng xuất Google, đăng nhập lại và tick ô cho phép <b>Lịch</b>.</div>` : ''}
        <div class="row wrap mt-xs">
          ${settings.gcal_enabled ? `<button class="btn sm sage" data-gcal="sync">Đồng bộ ngay</button><button class="btn sm ghost danger" data-gcal="disable">Tắt đưa lên</button>`
            : `<button class="btn sm sage" data-gcal="enable"${google.calendarGranted() ? '' : ' disabled'}>Bật đưa lên</button>`}
        </div>
        <label class="check mt-xs"><input type="checkbox" name="gcal_include_fee"${settings.gcal_include_fee ? ' checked' : ''}> Ghi tiền công vào mô tả sự kiện (lịch có thể hiện trên màn hình khóa điện thoại)</label>
        ${settings.gcal_last_sync ? `<p class="small faint mt-xs">Lần đồng bộ gần nhất: ${h(new Date(settings.gcal_last_sync).toLocaleString('vi-VN'))}</p>` : ''}`}
      </section>

      <section class="panel"><div class="panel-head"><h2>Dữ liệu trên Google Drive</h2></div>
        ${runtime.demo ? '<p class="muted small">Chế độ dùng thử không lưu lên Google.</p>' : `
        <p class="small muted">Dữ liệu nằm trong file Google Sheet riêng của bạn. Có thể mở ra xem, nhưng <b>đừng sửa tay</b> để tránh lệch số. Google Sheet tự lưu lịch sử phiên bản (Tệp → Nhật ký phiên bản).</p>
        <div class="row wrap mt-xs">${info.url ? `<a class="btn sm" href="${h(info.url)}" target="_blank" rel="noopener noreferrer">Mở file dữ liệu</a>` : ''}
          <button class="btn sm sage" data-backup>Sao lưu ngay</button></div>
        <h3 class="mt">Bản sao lưu (tự động mỗi ngày, giữ 30 bản)</h3>
        <div class="list mt-xs">${backups.slice(0, 8).map(b => `<div class="item"><span class="ic">🗄</span><span><div class="t small">${h(b.name)}</div>
          <div class="s">${h(new Date(b.created_at).toLocaleString('vi-VN'))}</div></span>
          <span class="v"><button class="btn sm ghost" data-restore-id="${h(b.id)}" data-restore-name="${h(b.name)}">Khôi phục</button></span></div>`).join('') || '<p class="muted small">Chưa có bản sao lưu.</p>'}</div>`}
        <h3 class="mt">Xuất và nhập dữ liệu</h3>
        <div class="row wrap mt-xs"><button class="btn sm" data-export="json">Toàn bộ dữ liệu (JSON)</button><button class="btn sm" data-export="csv">Giao dịch (CSV)</button>
          <button class="btn sm" data-export="report">Báo cáo 12 tháng (CSV)</button>
          ${runtime.demo ? '' : '<button class="btn sm" data-restore-json>Khôi phục từ file JSON</button>'}</div>
      </section>
    </div></div>`;

  on(root, 'click', '[data-acc-new]', () => accountForm());
  on(root, 'click', '[data-acc]', (e, el) => accountForm(accounts.find(a => a.id === el.dataset.acc)));
  on(root, 'click', '[data-cat-new]', () => categoryForm());
  on(root, 'click', '[data-cat]', (e, el) => categoryForm(cats.find(c => c.id === el.dataset.cat)));
  on(root, 'click', '[data-client]', (e, el) => clientForm(state.clients.find(c => c.id === el.dataset.client)));
  const save = async patchBody => { try { state.settings = await put('/api/settings', patchBody); toast('Đã lưu'); sendState(); } catch (err) { toastErr(err); } };
  $('[name=distract_sites]', root).addEventListener('change', e => {
    const list = [...new Set(e.target.value.split(/[\s,]+/).map(x => x.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')).filter(x => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(x)))].slice(0, 60);
    e.target.value = list.join('\n');
    save({ distract_sites: list });
  });
  $('[name=nudge_minutes]', root).addEventListener('change', e => save({ nudge_minutes: Number(e.target.value) }));
  $('[name=pomo]', root).addEventListener('change', e => { const [w, b] = e.target.value.split('/').map(Number); save({ pomodoro_work: w, pomodoro_break: b }); });
  $('[name=block_on_pomodoro]', root).addEventListener('change', e => save({ block_on_pomodoro: e.target.checked }));
  $('[name=block_on_timer]', root).addEventListener('change', e => save({ block_on_timer: e.target.checked }));
  if (params?.[0] === 'focus') setTimeout(() => $('#focus', root)?.scrollIntoView({ block: 'start' }), 50);
  $('[name=lock_minutes]', root).addEventListener('change', e => save({ lock_minutes: Number(e.target.value) }));
  $('[name=exclude_one_off]', root).addEventListener('change', e => save({ exclude_one_off: e.target.checked }));
  $('[name=display_name]', root).addEventListener('change', e => save({ display_name: e.target.value }));
  $('[name=hide_amounts]', root).addEventListener('change', () => window.dispatchEvent(new Event('toggle-privacy')));
  $('[name=gcal_include_fee]', root)?.addEventListener('change', async e => { await save({ gcal_include_fee: e.target.checked }); if (settings.gcal_enabled) post('/api/gcal/sync').catch(toastErr); });
  on(root, 'click', '[data-gcal]', (e, b) => busy(b, async () => {
    const a = b.dataset.gcal;
    try {
      if (a === 'disable') {
        await post('/api/gcal/disable');
        toast('Đã tắt đưa lịch lên. Lịch "Lịch làm việc freelance" trên Google Calendar vẫn giữ nguyên, bạn có thể tự xóa nếu không cần.');
      } else {
        const r = await post(a === 'enable' ? '/api/gcal/enable' : '/api/gcal/sync');
        toast(`Đã đồng bộ: thêm ${r.created}, sửa ${r.updated}, xóa ${r.deleted}${r.imported?.added ? `; lấy về ${r.imported.added} show nháp` : ''}`);
      }
      state.settings = await get('/api/settings');
      await changed();
    } catch (err) {
      if (err.code === 'gcal_api') toast('Cần bật Google Calendar API trong Google Cloud (xem hướng dẫn trong tin nhắn).', 'err');
      else toastErr(err);
    }
  }));
  on(root, 'click', '[data-gimp]', (e, b) => busy(b, async () => {
    const a = b.dataset.gimp;
    try {
      if (a === 'off') {
        await post('/api/gcal/import/disable');
        toast('Đã tắt lấy lịch về. Các show nháp đã lấy vẫn còn trong app.');
      } else {
        const body = {};
        if (a === 'save') {
          body.calendar_ids = [...root.querySelectorAll('[name=gcal_cal]:checked')].map(x => x.value);
          if (!body.calendar_ids.length) return toast('Chọn ít nhất một lịch.', 'err');
          body.keyword = $('[name=gcal_import_keyword]', root).value.trim();
          body.tasks = $('[name=gcal_import_tasks]', root).checked;
        }
        const r = await post('/api/gcal/import', body);
        const im = r.imported;
        toast(im.added || im.changed || im.removed ? `Đã lấy về: ${im.added} show nháp mới, cập nhật ${im.changed}, bỏ ${im.removed}` : 'Không có lịch mới.');
        if (im.tasks_error) toast(`Chưa lấy được Việc cần làm: ${im.tasks_error}`, 'err');
      }
      state.settings = await get('/api/settings');
      await changed();
    } catch (err) {
      if (err.code === 'gcal_api') toast('Cần bật Google Calendar API trong Google Cloud.', 'err');
      else toastErr(err);
    }
  }));
  on(root, 'click', '[data-lock]', () => window.dispatchEvent(new Event('app-lock')));
  on(root, 'click', '[data-theme-opt]', (e, b) => {
    setTheme(b.dataset.themeOpt);
    root.querySelectorAll('[data-theme-opt]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  });
  on(root, 'click', '[data-logout]', async () => {
    if (!await confirmDialog('Đăng xuất và thu hồi quyền của ứng dụng với Google Drive? Dữ liệu vẫn nằm nguyên trong Drive của bạn.', { ok: 'Đăng xuất' })) return;
    google.revoke(); location.reload();
  });
  on(root, 'click', '[data-backup]', (e, b) => busy(b, async () => { try { const r = await post('/api/backups'); toast('Đã sao lưu: ' + r.name); await changed(); } catch (err) { toastErr(err); } }));
  on(root, 'click', '[data-restore-id]', (e, b) => restoreBackup(b.dataset.restoreId, b.dataset.restoreName));
  on(root, 'click', '[data-restore-json]', () => restoreJson());
  on(root, 'click', '[data-export]', (e, b) => {
    const k = b.dataset.export;
    const p = k === 'json' ? '/api/export/all.json' : k === 'csv' ? '/api/export/transactions.csv' : '/api/export/report.csv?months=12';
    download(p, 'du-lieu').catch(toastErr);
  });
}

function accountForm(a = null) {
  sheet(a ? a.name : 'Tài khoản mới', `<form class="form" novalidate>
    ${field('Tên', `<input class="input" name="name" value="${h(a?.name || '')}" placeholder="Ví dụ: Vietcombank, MoMo" maxlength="200">`)}
    ${field('Loại', `<select class="input" name="kind">${options(Object.entries(ACCOUNT_KINDS), a?.kind || 'bank')}</select>`)}
    ${a ? `${field('Số dư thực tế hiện tại', `<input class="input" name="actual" inputmode="numeric" placeholder="${h(new Intl.NumberFormat('vi-VN').format(a.balance))}">`, 'Nhập nếu muốn điều chỉnh cho khớp. Ứng dụng tạo một giao dịch "Điều chỉnh số dư", không tính là thu hay chi.')}`
      : field('Số dư ban đầu', `<input class="input" name="opening_balance" inputmode="numeric" placeholder="0">`)}
    <div class="row">${a ? `<button type="button" class="btn ghost danger" data-del>${a.archived ? 'Đã lưu trữ' : 'Xóa / lưu trữ'}</button>` : ''}<span class="spacer"></span><button class="btn primary" type="submit">Lưu</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      ['actual', 'opening_balance'].forEach(n => form[n] && formatMoneyInput(form[n]));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const d = formData(form);
        await busy(form.querySelector('[type=submit]'), async () => {
          try {
            if (a) {
              await patch('/api/accounts/' + a.id, { name: d.name, kind: d.kind, archived: false });
              if (d.actual !== '') {
                const target = parseMoney(d.actual);
                const diff = target - a.balance;
                if (diff) await post('/api/transactions', { kind: 'adjustment', amount: diff, account_id: a.id, description: 'Điều chỉnh số dư' });
              }
            } else await post('/api/accounts', { name: d.name, kind: d.kind, opening_balance: parseMoney(d.opening_balance) || 0 });
            toast('Đã lưu'); close(); await changed();
          } catch (err) { showErrors(form, err); }
        });
      });
      $('[data-del]', root)?.addEventListener('click', async () => {
        if (!await confirmDialog('Tài khoản có giao dịch sẽ được lưu trữ (không mất dữ liệu). Tài khoản trống sẽ bị xóa. Tiếp tục?', { ok: 'Tiếp tục', danger: true })) return;
        try { const r = await del('/api/accounts/' + a.id); toast(r.archived ? 'Đã lưu trữ tài khoản' : 'Đã xóa tài khoản'); close(); await changed(); } catch (err) { toastErr(err); }
      });
    },
  });
}

function categoryForm(c = null) {
  const same = c ? state.categories.filter(x => x.kind === c.kind && x.id !== c.id) : [];
  sheet(c ? 'Sửa danh mục' : 'Danh mục mới', `<form class="form" novalidate>
    <div class="two">${field('Biểu tượng', `<input class="input" name="icon" value="${h(c?.icon || '')}" maxlength="4" placeholder="🍜">`)}
      ${field('Tên', `<input class="input" name="name" value="${h(c?.name || '')}" maxlength="60">`)}</div>
    ${c ? '' : field('Loại', `<select class="input" name="kind">${options([['expense', 'Chi tiêu'], ['income', 'Thu khác']], 'expense')}</select>`)}
    ${c && !c.is_system ? field(`Khi xóa, chuyển ${c.usage} giao dịch sang`, `<select class="input" name="reassign">${options(same.map(x => [x.id, x.name]))}</select>`) : ''}
    <div class="row">${c && !c.is_system ? `<button type="button" class="btn ghost danger" data-del>${icon('trash')}Xóa</button>` : ''}<span class="spacer"></span><button class="btn primary" type="submit">Lưu</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const d = formData(form);
        await busy(form.querySelector('[type=submit]'), async () => {
          try { c ? await patch('/api/categories/' + c.id, { name: d.name, icon: d.icon || null }) : await post('/api/categories', { name: d.name, icon: d.icon || null, kind: d.kind }); toast('Đã lưu'); close(); await changed(); }
          catch (err) { showErrors(form, err); }
        });
      });
      $('[data-del]', root)?.addEventListener('click', async () => {
        try { const r = await del(`/api/categories/${c.id}?reassign_to=${encodeURIComponent(form.reassign.value)}`); toast(`Đã xóa danh mục${r.moved ? `, chuyển ${r.moved} giao dịch` : ''}`); close(); await changed(); }
        catch (err) { toastErr(err); }
      });
    },
  });
}

function clientForm(c) {
  sheet('Khách hàng', `<form class="form" novalidate>
    ${field('Tên', `<input class="input" name="name" value="${h(c.name)}" maxlength="200">`)}
    ${field('Số điện thoại', `<input class="input" name="phone" value="${h(c.phone || '')}" inputmode="tel" maxlength="30">`)}
    ${field('Ghi chú', `<textarea class="input" name="note" maxlength="2000">${h(c.note || '')}</textarea>`)}
    <div class="row"><button type="button" class="btn ghost danger" data-del>${icon('trash')}Xóa</button><span class="spacer"></span><button class="btn primary" type="submit">Lưu</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const d = formData(form);
        try { await put('/api/clients/' + c.id, { name: d.name, phone: d.phone || null, note: d.note || null }); toast('Đã lưu'); close(); await changed(); } catch (err) { showErrors(form, err); }
      });
      $('[data-del]', root).addEventListener('click', async () => {
        if (!await confirmDialog('Xóa khách này? Các show cũ vẫn giữ nguyên.', { ok: 'Xóa', danger: true })) return;
        try { await del('/api/clients/' + c.id); close(); await changed(); } catch (err) { toastErr(err); }
      });
    },
  });
}


async function restoreBackup(id, name) {
  if (!await confirmDialog(`Thay toàn bộ dữ liệu hiện tại bằng bản sao lưu "${name}"? Ứng dụng sẽ tự sao lưu dữ liệu hiện tại trước khi khôi phục.`, { ok: 'Khôi phục', danger: true })) return;
  try { const r = await post('/api/backups/restore', { backup_id: id }); toast('Đã khôi phục. Bản an toàn: ' + r.safety_backup); await changed(); }
  catch (err) { toastErr(err); }
}

function restoreJson() {
  sheet('Khôi phục từ file JSON', `<form class="form" novalidate>
    <div class="notice warn">Toàn bộ dữ liệu hiện tại sẽ được thay bằng nội dung file. Ứng dụng tự sao lưu dữ liệu hiện tại trước khi khôi phục. Nhận cả file xuất từ bản chạy trên máy tính trước đây.</div>
    ${field('File dữ liệu (.json)', `<input class="input" type="file" name="file" accept=".json,application/json">`)}
    <div class="sheet-foot"><button class="btn danger block" type="submit">Khôi phục</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const f = form.file.files[0];
        if (!f) return showErrors(form, { fields: { file: 'Chọn file .json' } });
        await busy(form.querySelector('[type=submit]'), async () => {
          try { await post('/api/backups/restore', { json: await f.text() }); toast('Đã khôi phục dữ liệu'); close(); await changed(); }
          catch (err) { showErrors(form, err); }
        });
      });
    },
  });
}
