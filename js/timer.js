// Đồng hồ làm việc: ô đồng hồ luôn hiện, bảng bấm giờ, Pomodoro, màn hình tập trung, âm thanh nền,
// và cầu nối với tiện ích trình duyệt (đo thời gian lướt YouTube/Facebook… trong lúc bấm giờ).
import { del, get, patch, post } from './api.js';
import { changed, state } from './state.js';
import { busy, field, formData, icon, options, sheet, showErrors, toast, toastErr } from './ui.js';
import { $, h, on, today } from './util.js';

export const TIME_KINDS = { edit: 'Dựng', shoot: 'Quay', photo: 'Chụp', retouch: 'Chỉnh ảnh', other: 'Việc khác cho show', study: 'Tự học, luyện tập', personal: 'Dự án riêng' };
const SHOWLESS = new Set(['study', 'personal']);
const pad = n => String(n).padStart(2, '0');
export const hm = min => { min = Math.max(0, Math.round(min || 0)); const hh = Math.floor(min / 60), mm = min % 60; return hh ? `${hh} giờ${mm ? ` ${mm} phút` : ''}` : `${mm} phút`; };
const clock = sec => { sec = Math.max(0, Math.floor(sec)); const hh = Math.floor(sec / 3600), mm = Math.floor(sec % 3600 / 60), ss = sec % 60; return `${hh ? hh + ':' : ''}${pad(mm)}:${pad(ss)}`; };

export const timer = { running: null, today_min: 0, week_min: 0, skew: 0, live: null, ready: false };
let tick = null;

// ======================= tiện ích trình duyệt =======================
// Tiện ích chỉ chạy trên máy tính (Brave/Chrome). Nó gửi "hello" khi trang mở; app gửi trạng thái bấm giờ và xin báo cáo.
export const ext = { installed: false, version: null };
const extWaiters = new Map();
window.addEventListener('message', e => {
  if (e.source !== window || e.origin !== location.origin || e.data?.src !== 'tc-ext') return;
  const m = e.data;
  if (m.type === 'hello') { const first = !ext.installed; ext.installed = true; ext.version = m.version; if (first) { sendState(); syncReports(); } }
  if (m.type === 'report') { const w = extWaiters.get(m.rid); if (w) { extWaiters.delete(m.rid); w(m.reports || []); } }
});
const toExt = msg => window.postMessage({ src: 'tc-app', ...msg }, location.origin);
function askExt(logs) {
  if (!ext.installed || !logs.length) return Promise.resolve([]);
  const rid = Math.random().toString(36).slice(2);
  return new Promise(res => { extWaiters.set(rid, res); toExt({ type: 'report', rid, logs }); setTimeout(() => { if (extWaiters.delete(rid)) res([]); }, 3000); });
}
export function sendState() {
  const s = state.settings || {};
  const r = timer.running;
  toExt({ type: 'state', running: r ? { id: r.id, started_at: r.started_at, title: r.job_title || TIME_KINDS[r.kind], kind: r.kind } : null,
    focus: pomoState()?.phase === 'work' && pomoState()?.logId === r?.id,
    settings: { distract_sites: s.distract_sites || [], block_on_timer: !!s.block_on_timer, block_on_pomodoro: s.block_on_pomodoro !== false, nudge_minutes: s.nudge_minutes ?? 3 } });
}
/** Lấy báo cáo lướt web cho các lần bấm giờ đã xong mà chưa có số liệu, lưu lên Sheet. */
let syncing = false;
export async function syncReports() {
  if (!ext.installed || syncing) return;
  syncing = true;
  try {
    const logs = (await get(`/api/time-logs?from=${addDaysLocal(today(), -3)}&limit=50`)).filter(l => l.source === 'timer' && l.ended_at && l.distract_min == null);
    if (!logs.length) return;
    const reports = await askExt(logs.map(l => ({ id: l.id, started_at: l.started_at, ended_at: l.ended_at })));
    let saved = 0;
    for (const r of reports) {
      if (!r.has_data) continue;
      try { await post(`/api/time-logs/${r.id}/focus`, { distract_min: r.distract_min, idle_min: r.idle_min, top: r.top }); saved++; } catch (_) { }
    }
    if (saved) { toExt({ type: 'ack', ids: reports.filter(r => r.has_data).map(r => r.id) }); }
  } catch (_) { } finally { syncing = false; }
}
async function liveReport() {
  const r = timer.running;
  if (!r || !ext.installed) { timer.live = null; return; }
  const [rep] = await askExt([{ id: r.id, started_at: r.started_at, ended_at: null }]);
  timer.live = rep && rep.has_data ? rep : null;
}
const addDaysLocal = (s, n) => { const [y, m, d] = s.split('-').map(Number); const t = new Date(y, m - 1, d + n); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };

// ======================= trạng thái đồng hồ =======================
export async function refreshTimer() {
  try {
    const st = await get('/api/timer');
    const prevId = timer.running?.id;
    Object.assign(timer, st, { ready: true, skew: Date.parse(st.server_now) - Date.now() });
    if (!timer.running && pomoState()) clearPomo();
    if (prevId !== timer.running?.id) { sendState(); if (prevId) setTimeout(syncReports, 1500); }
  } catch (_) { }
  renderChip();
}
const elapsedSec = () => (timer.running ? (Date.now() + timer.skew - Date.parse(timer.running.started_at)) / 1000 : 0);

// ======================= Pomodoro (mỗi thiết bị tự nhớ) =======================
const PKEY = 'tc_pomo';
export function pomoState() { try { return JSON.parse(localStorage.getItem(PKEY) || 'null'); } catch (_) { return null; } }
function setPomo(p) { try { localStorage.setItem(PKEY, JSON.stringify(p)); } catch (_) { } sendState(); }
function clearPomo() { try { localStorage.removeItem(PKEY); } catch (_) { } sendState(); }
function startPomo() {
  const s = state.settings;
  const work = s.pomodoro_work || 50, brk = s.pomodoro_break || 10;
  setPomo({ logId: timer.running.id, phase: 'work', work, brk, endsAt: Date.now() + work * 60000, round: 1 });
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => { });
}
function pomoTick() {
  const p = pomoState();
  if (!p || !timer.running || p.logId !== timer.running.id) return null;
  const left = (p.endsAt - Date.now()) / 1000;
  if (left <= 0) {
    const next = p.phase === 'work' ? { ...p, phase: 'break', endsAt: Date.now() + p.brk * 60000 } : { ...p, phase: 'work', round: p.round + 1, endsAt: Date.now() + p.work * 60000 };
    setPomo(next);
    ding(next.phase === 'break' ? 2 : 3);
    notify(next.phase === 'break' ? `Hết ${p.work} phút tập trung. Nghỉ ${p.brk} phút nhé.` : `Hết giờ nghỉ. Vào lại phiên ${next.round}.`);
    return next;
  }
  return p;
}
function notify(text) {
  toast(text);
  try { if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') new Notification('Tài chính & Lịch', { body: text, icon: 'icons/icon-192.png' }); } catch (_) { }
}

// ======================= âm thanh =======================
let actx = null;
const ac = () => (actx ||= new (window.AudioContext || window.webkitAudioContext)());
function ding(times = 2) {
  try {
    const a = ac();
    for (let i = 0; i < times; i++) {
      const o = a.createOscillator(), g = a.createGain();
      o.frequency.value = 880; o.type = 'sine';
      const t = a.currentTime + i * 0.35;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g).connect(a.destination); o.start(t); o.stop(t + 0.32);
    }
  } catch (_) { }
}
// tiếng nền tạo ngay trong trình duyệt, không tải file
export const SOUNDS = { off: 'Tắt', rain: 'Mưa', brown: 'Ồn nâu (trầm)', pink: 'Ồn hồng', white: 'Ồn trắng' };
let noise = null;
export function playSound(kind) {
  stopSound();
  if (!kind || kind === 'off') return;
  const a = ac(); a.resume?.();
  const len = a.sampleRate * 4, buf = a.createBuffer(1, len, a.sampleRate), d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === 'white') d[i] = w * 0.25;
    else if (kind === 'brown' || kind === 'rain') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.2; }
    else { b0 = 0.997 * b0 + 0.029591 * w; b1 = 0.985 * b1 + 0.032534 * w; b2 = 0.95 * b2 + 0.048056 * w; d[i] = (b0 + b1 + b2 + w * 0.1) * 0.35; }
  }
  const src = a.createBufferSource(); src.buffer = buf; src.loop = true;
  const g = a.createGain(); g.gain.value = 0.6;
  let node = src;
  const extra = [];
  if (kind === 'rain') {
    // mưa: nền trầm + tiếng hạt mưa (ồn trắng lọc cao, độ lớn dao động chậm)
    const hb = a.createBuffer(1, len, a.sampleRate), hd = hb.getChannelData(0);
    for (let i = 0; i < len; i++) hd[i] = (Math.random() * 2 - 1) * (Math.random() < 0.02 ? 0.9 : 0.12);
    const hs = a.createBufferSource(); hs.buffer = hb; hs.loop = true;
    const hp = a.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const hg = a.createGain(); hg.gain.value = 0.18;
    const lfo = a.createOscillator(), lg = a.createGain(); lfo.frequency.value = 0.12; lg.gain.value = 0.08;
    lfo.connect(lg).connect(hg.gain); hs.connect(hp).connect(hg).connect(a.destination); hs.start(); lfo.start();
    extra.push(hs, lfo);
    const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; node = src.connect(lp);
  }
  node.connect(g).connect(a.destination); src.start();
  noise = { stop() { try { src.stop(); extra.forEach(x => x.stop()); } catch (_) { } }, kind };
}
export function stopSound() { if (noise) { noise.stop(); noise = null; } }

// ======================= ô đồng hồ =======================
export function renderChip() {
  let chip = $('.timer-chip');
  if (!$('.shell')) { chip?.remove(); return; }
  if (!chip) { chip = document.createElement('button'); chip.className = 'timer-chip'; chip.type = 'button'; chip.addEventListener('click', () => openTimer()); document.body.appendChild(chip); }
  const r = timer.running;
  chip.classList.toggle('idle', !r);
  if (!r) { chip.innerHTML = `${icon('clock')}<span>Bấm giờ</span>`; chip.setAttribute('aria-label', 'Bấm giờ làm việc'); return; }
  const p = pomoTick();
  const warn = timer.live && timer.live.current_distract_min >= (state.settings.nudge_minutes || 3);
  chip.classList.toggle('warn', !!warn);
  chip.classList.toggle('brk', p?.phase === 'break');
  chip.innerHTML = `<i class="rec"></i><span class="tc-t">${h(TIME_KINDS[r.kind])}${r.job_title ? ` · ${h(r.job_title)}` : ''}</span>
    <b class="num">${p ? `${p.phase === 'break' ? 'Nghỉ ' : ''}${clock((p.endsAt - Date.now()) / 1000)}` : clock(elapsedSec())}</b>`;
  chip.setAttribute('aria-label', `Đang bấm giờ ${TIME_KINDS[r.kind]}${r.job_title ? ' ' + r.job_title : ''}. Bấm để xem.`);
  const fo = $('.focus-screen');
  if (fo) updateFocus(fo);
}
export function startTicking() {
  clearInterval(tick);
  let n = 0;
  tick = setInterval(() => {
    renderChip();
    if (++n % 30 === 0 && timer.running && document.visibilityState === 'visible') liveReport().then(renderChip);
  }, 1000);
}

// ======================= bảng bấm giờ =======================
async function jobChoices() {
  const from = addDaysLocal(today(), -90);
  const r = await get(`/api/jobs?from=${from}`);
  const items = r.items.filter(j => j.work_status !== 'cancelled');
  items.sort((a, b) => (a.stage === 'delivered') - (b.stage === 'delivered') || Math.abs(dayNum(a.work_date)) - Math.abs(dayNum(b.work_date)));
  return items.slice(0, 40);
}
const dayNum = s => (Date.parse(s) - Date.parse(today())) / 864e5;
const kindFor = j => {
  if (!j) return 'study';
  if (j.stage === 'editing' || j.stage === 'draft_sent' || j.stage === 'revising') return j.work_type === 'photo' ? 'retouch' : 'edit';
  if (j.work_type === 'edit') return 'edit';
  if (j.work_type === 'photo') return j.stage === 'shot' ? 'retouch' : 'photo';
  return j.stage === 'shot' && j.work_type === 'video_edit' ? 'edit' : 'shoot';
};

export async function openTimer({ jobId = null, kind = null } = {}) {
  await refreshTimer();
  if (timer.running && !jobId) return runningSheet();
  const jobs = await jobChoices().catch(() => []);
  const pre = jobId ? jobs.find(j => j.id === jobId) || (await get('/api/jobs/' + jobId).catch(() => null)) : null;
  if (pre && !jobs.some(j => j.id === pre.id)) jobs.unshift(pre);
  sheet(timer.running ? 'Đổi sang việc khác' : 'Bấm giờ làm việc', `<form class="form" novalidate>
    ${timer.running ? `<div class="notice">Đang bấm giờ <b>${h(TIME_KINDS[timer.running.kind])}${timer.running.job_title ? ': ' + h(timer.running.job_title) : ''}</b>. Bắt đầu việc mới sẽ tự dừng việc đang chạy.</div>` : ''}
    ${field('Việc của show nào', `<select class="input" name="job_id">${options([['', 'Không gắn show (tự học, dự án riêng)'], ...jobs.map(j => [j.id, `${j.title}${j.client_name ? ` · ${j.client_name}` : ''}`])], pre?.id || '')}</select>`)}
    ${field('Đang làm gì', `<select class="input" name="kind">${options(Object.entries(TIME_KINDS), kind || kindFor(pre))}</select>`)}
    ${field('Ghi chú (tùy chọn)', `<input class="input" name="note" maxlength="300" placeholder="Ví dụ: dựng bản highlight">`)}
    ${extLine()}
    <div class="sheet-foot row wrap"><button class="btn primary grow" type="submit" data-go="plain">${icon('play')}Bắt đầu</button>
      <button class="btn grow" type="submit" data-go="pomo">Bắt đầu + Pomodoro ${state.settings.pomodoro_work || 50}/${state.settings.pomodoro_break || 10}</button></div>
    <p class="small muted">Quên bấm? <a href="#" data-manual>Nhập giờ đã làm</a>. Hôm nay đã làm <b>${hm(timer.today_min)}</b>, tuần này <b>${hm(timer.week_min)}</b>.</p>
  </form>`, {
    onMount(root, close) {
      const form = $('form', root);
      form.job_id.addEventListener('change', () => { const j = jobs.find(x => x.id === form.job_id.value); form.kind.value = kindFor(j); });
      on(root, 'click', '[data-manual]', e => { e.preventDefault(); close(); openManualLog({ jobId: form.job_id.value || null, kind: form.kind.value }); });
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const mode = e.submitter?.dataset.go || 'plain';
        const d = formData(form);
        if (!d.job_id && !SHOWLESS.has(d.kind) && d.kind !== 'other') return showErrors(form, { fields: { job_id: 'Chọn show, hoặc chọn "Tự học" / "Dự án riêng" ở ô Đang làm gì' } });
        await busy(e.submitter || form.querySelector('[type=submit]'), async () => {
          try {
            await post('/api/timer/start', { job_id: d.job_id || null, kind: d.kind, note: d.note || null });
            await refreshTimer();
            if (mode === 'pomo') { startPomo(); close(); openFocus(); } else { close(); toast('Đã bắt đầu bấm giờ'); }
            sendState(); changed();
          } catch (err) { showErrors(form, err); }
        });
      });
    },
  });
}

const extLine = () => (window.matchMedia('(max-width: 860px)').matches ? '' : ext.installed
  ? `<p class="small sage-fg">✓ Tiện ích trình duyệt đang theo dõi: app sẽ biết bạn có lướt ${h((state.settings.distract_sites || []).slice(0, 3).join(', '))}… trong lúc bấm giờ.</p>`
  : `<p class="small muted">Chưa cài tiện ích trình duyệt nên app chưa biết bạn có lướt YouTube, Facebook… trong lúc làm. <a href="#/settings/focus">Cách cài</a></p>`);

function runningSheet() {
  const r = timer.running;
  sheet('Đang bấm giờ', `<div class="stack timer-sheet">
    <div class="timer-big"><div class="small muted">${h(TIME_KINDS[r.kind])}${r.job_title ? ` · ${h(r.job_title)}` : ''}</div><div class="num big-clock" data-clock></div>
      <div class="small muted" data-pomo-line></div></div>
    <div data-live></div>
    ${extLine()}
    <div class="row wrap">
      <button class="btn primary grow" data-stop>${icon('stop')}Dừng, lưu ${'giờ'}</button>
      <button class="btn grow" data-focus>Màn hình tập trung</button>
    </div>
    <div class="row wrap">
      <button class="btn sm" data-pomo>${pomoState() ? 'Tắt Pomodoro' : `Bật Pomodoro ${state.settings.pomodoro_work || 50}/${state.settings.pomodoro_break || 10}`}</button>
      <button class="btn sm ghost" data-switch>Đổi sang việc khác</button>
      ${r.job_id ? `<a class="btn sm ghost" href="#/job/${h(r.job_id)}">Mở show</a>` : ''}
    </div>
    <p class="small muted">Hôm nay đã làm <b>${hm(timer.today_min)}</b> (chưa tính phiên này), tuần này <b>${hm(timer.week_min)}</b>.</p></div>`, {
    onMount(root, close) {
      const paint = () => {
        const p = pomoState();
        $('[data-clock]', root).textContent = clock(elapsedSec());
        $('[data-pomo-line]', root).textContent = p ? `Pomodoro: ${p.phase === 'break' ? 'đang nghỉ' : `phiên ${p.round}`}, còn ${clock((p.endsAt - Date.now()) / 1000)}` : '';
        const L = timer.live;
        $('[data-live]', root).innerHTML = L ? `<div class="notice ${L.distract_min >= 10 ? 'warn' : ''}">Trong phiên này: lướt web xao nhãng <b>${hm(L.distract_min)}</b>${L.top?.length ? ` (${L.top.slice(0, 3).map(x => `${h(x.domain)} ${x.min}p`).join(', ')})` : ''}${L.idle_min ? `, không đụng máy ${hm(L.idle_min)}` : ''}.</div>` : '';
      };
      paint();
      const iv = setInterval(paint, 1000);
      liveReport().then(paint);
      const old = root.closest('.overlay'); const mo = new MutationObserver(() => { if (!document.body.contains(old)) { clearInterval(iv); mo.disconnect(); } }); mo.observe(document.body, { childList: true });
      on(root, 'click', '[data-stop]', (e, b) => busy(b, async () => { await stopFlow(close); }));
      on(root, 'click', '[data-focus]', () => { close(); openFocus(); });
      on(root, 'click', '[data-switch]', () => { close(); openTimer({ jobId: '' }); });
      on(root, 'click', '[data-pomo]', (e, b) => { if (pomoState()) { clearPomo(); b.textContent = 'Bật Pomodoro'; } else { startPomo(); b.textContent = 'Tắt Pomodoro'; } paint(); renderChip(); });
    },
  });
}

async function stopFlow(close, endedAt) {
  const away = Number(sessionStorage.getItem('tc_away_' + timer.running?.id) || 0);
  try {
    const log = await post('/api/timer/stop', { ...(endedAt ? { ended_at: endedAt } : {}), ...(away ? { away_count: away } : {}) });
    clearPomo(); stopSound();
    $('.focus-screen')?.remove();
    close?.();
    await refreshTimer();
    toast(`Đã lưu ${hm(log.minutes)} ${TIME_KINDS[log.kind].toLowerCase()}${log.job_title ? ': ' + log.job_title : ''}`);
    setTimeout(syncReports, 800);
    changed();
  } catch (err) {
    if (err.code === 'too_long') return askEnd(close);
    toastErr(err);
  }
}
function askEnd(closePrev) {
  const r = timer.running;
  const st = new Date(r.started_at);
  const loc = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const guess = new Date(st.getTime() + 3 * 3600000);
  sheet('Bạn xong việc lúc nào?', `<form class="form" novalidate>
    <p class="muted">Đồng hồ bắt đầu lúc <b>${h(st.toLocaleString('vi-VN'))}</b> và đã chạy hơn 12 tiếng, có lẽ bạn quên tắt. Nhập giờ thực sự xong việc:</p>
    ${field('Xong lúc', `<input class="input" type="datetime-local" name="end" value="${loc(guess)}" min="${loc(st)}" max="${loc(new Date())}">`)}
    <div class="sheet-foot"><button class="btn primary block" type="submit">Lưu</button></div></form>`, {
    onMount(root, close) {
      $('form', root).addEventListener('submit', async e => {
        e.preventDefault();
        const v = $('[name=end]', root).value;
        if (!v) return;
        await stopFlow(() => { close(); closePrev?.(); }, new Date(v).toISOString());
      });
    },
  });
}

export async function openManualLog({ jobId = null, kind = null, log = null, prefill = null, onDone } = {}) {
  const jobs = await jobChoices().catch(() => []);
  const pre = jobId || log?.job_id;
  if (pre && !jobs.some(j => j.id === pre)) { const j = await get('/api/jobs/' + pre).catch(() => null); if (j) jobs.unshift(j); }
  const min0 = log?.minutes || prefill?.minutes || '';
  sheet(log ? 'Sửa giờ làm' : 'Nhập giờ đã làm', `<form class="form" novalidate>
    ${field('Việc của show nào', `<select class="input" name="job_id">${options([['', 'Không gắn show (tự học, dự án riêng)'], ...jobs.map(j => [j.id, `${j.title}${j.client_name ? ` · ${j.client_name}` : ''}`])], pre || '')}</select>`)}
    <div class="two">${field('Đã làm gì', `<select class="input" name="kind">${options(Object.entries(TIME_KINDS), log?.kind || kind || kindFor(jobs.find(j => j.id === pre)))}</select>`)}
      ${field('Ngày', `<input class="input" type="date" name="date" value="${h(log?.date || prefill?.date || today())}">`)}</div>
    <div class="two">${field('Số giờ', `<input class="input" name="hours" inputmode="numeric" value="${min0 ? Math.floor(min0 / 60) : ''}" placeholder="0">`)}
      ${field('Số phút', `<input class="input" name="mins" inputmode="numeric" value="${min0 ? min0 % 60 : ''}" placeholder="0">`)}</div>
    ${field('Ghi chú', `<input class="input" name="note" maxlength="300" value="${h(log?.note || '')}">`)}
    <div class="sheet-foot row">${log ? `<button type="button" class="btn ghost danger" data-del>${icon('trash')}Xóa</button>` : ''}<span class="spacer"></span><button class="btn primary" type="submit">Lưu</button></div></form>`, {
    onMount(root, close) {
      const form = $('form', root);
      form.job_id.addEventListener('change', () => { form.kind.value = kindFor(jobs.find(x => x.id === form.job_id.value)); });
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const d = formData(form);
        const minutes = (Number(d.hours) || 0) * 60 + (Number(d.mins) || 0);
        if (!(minutes >= 1 && minutes <= 1440)) return showErrors(form, { fields: { hours: 'Nhập thời gian từ 1 phút đến 24 giờ' } });
        if (!d.job_id && !SHOWLESS.has(d.kind) && d.kind !== 'other') return showErrors(form, { fields: { job_id: 'Chọn show, hoặc chọn "Tự học" / "Dự án riêng"' } });
        await busy(form.querySelector('[type=submit]'), async () => {
          try {
            const body = { job_id: d.job_id || null, kind: d.kind, date: d.date, minutes, note: d.note || null };
            if (log) await patch(`/api/time-logs/${log.id}`, body);
            else await post('/api/time-logs', body);
            toast(`Đã lưu ${hm(minutes)}`); close(); await refreshTimer(); await changed(); onDone?.();
          } catch (err) { showErrors(form, err); }
        });
      });
      $('[data-del]', root)?.addEventListener('click', async () => {
        try { await del('/api/time-logs/' + log.id); toast('Đã xóa'); close(); await refreshTimer(); await changed(); onDone?.(); } catch (err) { toastErr(err); }
      });
    },
  });
}

// ======================= màn hình tập trung =======================
export function openFocus() {
  if (!timer.running) return openTimer();
  $('.focus-screen')?.remove();
  const el = document.createElement('div');
  el.className = 'focus-screen';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Màn hình tập trung');
  const r = timer.running;
  el.innerHTML = `<div class="fs-inner">
    <div class="fs-task">${h(TIME_KINDS[r.kind])}${r.job_title ? ` · ${h(r.job_title)}` : ''}</div>
    <div class="fs-phase" data-phase></div>
    <div class="fs-clock num" data-fclock></div>
    <div class="fs-sub small" data-fsub></div>
    <div class="row wrap fs-actions">
      <select class="input w-auto" data-sound aria-label="Âm thanh nền">${options(Object.entries(SOUNDS), noise?.kind || 'off')}</select>
      <button class="btn" data-pomo>${pomoState() ? 'Tắt Pomodoro' : 'Bật Pomodoro'}</button>
      <button class="btn" data-skip>Bỏ qua lượt này</button>
      <button class="btn" data-exit>Thu nhỏ</button>
      <button class="btn primary" data-stop>${icon('stop')}Dừng, lưu giờ</button>
    </div>
    <p class="small fs-hint">Rời khỏi app trong lúc tập trung sẽ được đếm lại. Trên máy tính, tiện ích trình duyệt ${state.settings.block_on_pomodoro !== false ? 'chặn' : 'theo dõi'} các trang xao nhãng.</p></div>`;
  document.body.appendChild(el);
  document.body.style.overflow = 'hidden';
  updateFocus(el);
  el.querySelector('[data-sound]').addEventListener('change', e => playSound(e.target.value));
  el.querySelector('[data-pomo]').addEventListener('click', e => { if (pomoState()) { clearPomo(); e.target.textContent = 'Bật Pomodoro'; } else { startPomo(); e.target.textContent = 'Tắt Pomodoro'; } updateFocus(el); });
  el.querySelector('[data-skip]').addEventListener('click', () => { const p = pomoState(); if (p) { setPomo({ ...p, endsAt: Date.now() }); pomoTick(); updateFocus(el); } });
  el.querySelector('[data-exit]').addEventListener('click', () => { el.remove(); document.body.style.overflow = ''; });
  el.querySelector('[data-stop]').addEventListener('click', e => busy(e.currentTarget, () => stopFlow(() => { document.body.style.overflow = ''; })));
}
function updateFocus(el) {
  const p = pomoState();
  el.classList.toggle('brk', p?.phase === 'break');
  el.querySelector('[data-phase]').textContent = p ? (p.phase === 'break' ? 'Nghỉ ngơi' : `Tập trung · phiên ${p.round}`) : 'Đang làm';
  el.querySelector('[data-fclock]').textContent = p ? clock((p.endsAt - Date.now()) / 1000) : clock(elapsedSec());
  const away = Number(sessionStorage.getItem('tc_away_' + timer.running?.id) || 0);
  el.querySelector('[data-fsub]').textContent = `Đã làm ${clock(elapsedSec())}${away ? ` · rời app ${away} lần` : ''}${timer.live?.distract_min ? ` · lướt web ${hm(timer.live.distract_min)}` : ''}`;
}
// đếm số lần rời app khi đang ở màn hình tập trung (dùng được cả trên điện thoại)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && $('.focus-screen') && timer.running && pomoState()?.phase !== 'break') {
    const k = 'tc_away_' + timer.running.id;
    sessionStorage.setItem(k, String(Number(sessionStorage.getItem(k) || 0) + 1));
  }
  if (document.visibilityState === 'visible' && timer.ready) refreshTimer();
});
