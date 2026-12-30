/**
 * Chronicle: the workspace.
 *
 * One window, two ways to show it (like Living World and Lorekeeper):
 *   - full:  full screen, over the chat;
 *   - float: a window beside the chat that stays open while you play. Drag it by its top bar, resize it
 *            from the corner, shrink it to a small pill; it remembers where it was. On a phone it's a bottom sheet.
 *
 * Every view shares the top bar (name, status, view switcher, Read now, Tidy up, more). Below it:
 *   - Everything: a rail (Memories, Threads, Timeline, Scenes, People, Who owns what), the list, an editor;
 *   - Journal:    pending threads, then the story by day: scenes, turning points and what was recorded in them;
 *   - Cast:       relationships across the top, a column per person and one for the world;
 *   - Now:        (window only) what's coming up, what was just recorded, what was recalled for this reply.
 *
 * The engine is core.js; index.js hands this file what it needs in `app`.
 */
import * as C from './core.js';

let app = null;
const ui = { root: null, dock: null, view: null, section: 'memories', filter: 'all', person: '', search: '', sel: null, showHidden: false, castPerson: '', pending: false, morePeople: false, picking: null, openB: new Set() };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => `<i class="fa-solid ${name}" aria-hidden="true"></i>`;
const isPhone = () => window.matchMedia?.('(max-width: 760px)').matches;
const uiCfg = () => { const c = app.cfg(); c.ui = Object.assign({ mode: 'full', x: null, y: null, w: 440, h: 680, view: 'all', floatView: 'now', minimized: false, dockW: 400, dockSide: 'right', dockOpen: false }, c.ui); return c.ui; };
/** 1.6: docked as a column beside the chat (wide screens only; narrower, the column is a window). */
function canDock() {
    if (window.innerWidth < 1001) return false;
    // keep the chat readable: with the tracker's column open too, the chat needs about 520px between them
    const h = document.documentElement.classList;
    const ts = h.contains('tks-bn-docked') && !h.contains('tks-bn-dock-over') ? (document.getElementById('tks-banner')?.getBoundingClientRect().width || 0) + 20 : 0;
    const want = Math.max(320, Math.min(600, Number(uiCfg().dockW) || 400));
    const st = document.documentElement.style;
    const rail = (parseFloat(st.getPropertyValue('--tc-rail-l')) || 0) + (parseFloat(st.getPropertyValue('--tc-rail-r')) || 0);
    return window.innerWidth - rail - ts - want >= 520;
}
const isDock = () => uiCfg().mode === 'dock' && canDock();
const isFloat = () => uiCfg().mode === 'float' || (uiCfg().mode === 'dock' && !canDock());
/** The window or the column: one narrow column with the Now view. */
const isWin = () => isFloat() || isDock();
/** The window, the column, or any phone: one column, a strip of sections instead of the rail. */
const compact = () => isWin() || isPhone();
/** The column's side: away from the tracker's dock when that's docked, else Chronicle's own setting. */
function dockSide() {
    const h = document.documentElement.classList;
    if (h.contains('tks-bn-docked')) return h.contains('tks-bn-dock-left') ? 'right' : 'left';
    return uiCfg().dockSide === 'left' ? 'left' : 'right';
}
const dockW = () => Math.max(320, Math.min(600, Number(uiCfg().dockW) || 400));
/** Where SillyTavern's menu is (Yggdrasil's menu rail can sit on any edge): the column stays out of its way.
 *  Tracker Styles measures the same thing into the same variables. */
function measureRail() {
    const h = document.documentElement;
    const el = document.getElementById('top-settings-holder') || document.getElementById('top-bar');
    let t = 0, l = 0, r = 0, b = 0;
    const r0 = el?.getBoundingClientRect();
    if (r0 && r0.width > 0 && r0.height > 0 && getComputedStyle(el).display !== 'none') {
        const W = window.innerWidth, H = window.innerHeight;
        if (r0.width >= r0.height) { if (r0.top + r0.height / 2 < H / 2) t = r0.bottom; else b = H - r0.top; }
        else if (r0.left + r0.width / 2 < W / 2) l = r0.right; else r = W - r0.left;
    }
    for (const [k, v] of [['t', t], ['l', l], ['r', r], ['b', b]]) {
        const px = `${Math.max(0, Math.round(v))}px`;
        if (h.style.getPropertyValue(`--tc-rail-${k}`) !== px) h.style.setProperty(`--tc-rail-${k}`, px);
    }
}
/** The chat makes room for the column (see style.css: html.chr-docked #sheld). */
function setRoom(on) {
    measureRail();
    const h = document.documentElement;
    h.classList.toggle('chr-docked', on);
    h.classList.toggle('chr-dock-left', on && dockSide() === 'left');
    if (on) h.style.setProperty('--chr-dock-w', `${dockW()}px`); else h.style.removeProperty('--chr-dock-w');
}
const TONE = (t) => `var(--chr-t-${t || 'fact'})`;
const PALETTE = ['#e8a58c', '#8cc78a', '#b5a3f0', '#79a8e0', '#e6b45e', '#e88aa8', '#5fc4b8', '#d9a0e0'];
const personColor = (name) => { let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };
const initial = (name) => (String(name).trim()[0] || '?').toUpperCase();
/** " · 3 hours ago" for an entry's running-clock time (or a written time). */
const rel = (w) => { const now = app.storyNowAt(); const r = now == null ? '' : C.relativeTime(w, now); return r ? ` · ${r}` : ''; };
const relWords = (w) => { const now = app.storyNowAt(); return now == null ? '' : C.relativeTime(w, now); };
const ago = (t) => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const shortDate = (w) => String(w || '').replace(/,\s*\d{4}/, '').replace(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday),\s*/i, (d) => `${d.slice(0, 3)}, `);
const clock = (w) => (String(w || '').match(/\d{1,2}:\d{2}\s*[AP]M/i) || [''])[0];

export function initUI(a) { app = a; }
export const isOpen = () => !!ui.root && !ui.root.hidden;

// ───────────────────────────── opening, modes, dragging ─────────────────────────────

function build() {
    const r = document.createElement('div');
    r.className = 'chr-ws';
    r.hidden = true;
    r.setAttribute('role', 'dialog');
    r.setAttribute('aria-label', 'Chronicle');
    document.body.append(r);
    ui.root = r;
    r.addEventListener('click', (e) => onClick(e).catch((err) => { console.error('[Chronicle]', err); toastr.error(String(err?.message ?? err), 'Chronicle'); }));
    r.addEventListener('change', (e) => onChange(e));
    r.addEventListener('input', (e) => onInput(e));
    r.addEventListener('focusout', () => setTimeout(() => { if (ui.pending && !r.contains(document.activeElement)) { ui.pending = false; render(); } }, 0));
    r.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        // the menu first, then the editor, then the workspace
        const open = r.querySelector('.chr-more[open]');
        if (open) { e.stopPropagation(); open.removeAttribute('open'); open.querySelector('summary')?.focus(); return; }
        if (r.querySelector('.chr-sheet')) { e.stopPropagation(); document.activeElement?.blur?.(); ui.sel = null; render(); return; }
        if (!isWin()) { e.stopPropagation(); close(); }
    });
    r.addEventListener('pointerdown', (e) => {
        if (isDock() && e.target.closest('.chr-dock-grip')) {
            e.preventDefault();
            const left = dockSide() === 'left';
            const move = (ev) => {
                uiCfg().dockW = Math.round(Math.max(320, Math.min(600, left ? ev.clientX : window.innerWidth - ev.clientX)));
                r.style.width = `${dockW()}px`;
                setRoom(true);
            };
            const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.documentElement.classList.remove('chr-resizing'); app.saveCfg(); };
            document.documentElement.classList.add('chr-resizing');
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up);
            return;
        }
        if (!isFloat() || isPhone()) return;
        const bar = e.target.closest('.chr-top');
        if (!bar || e.target.closest('button, input, select, a, label, summary, [role="tab"]')) return;
        const start = { x: e.clientX, y: e.clientY, left: r.offsetLeft, top: r.offsetTop };
        bar.setPointerCapture(e.pointerId);
        const move = (ev) => {
            r.style.left = `${Math.max(0, Math.min(window.innerWidth - 120, start.left + ev.clientX - start.x))}px`;
            r.style.top = `${Math.max(0, Math.min(window.innerHeight - 60, start.top + ev.clientY - start.y))}px`;
        };
        const up = () => {
            bar.removeEventListener('pointermove', move);
            bar.removeEventListener('pointerup', up);
            Object.assign(uiCfg(), { x: r.offsetLeft, y: r.offsetTop });
            app.saveCfg();
        };
        bar.addEventListener('pointermove', move);
        bar.addEventListener('pointerup', up);
    });
    let t = null;
    new ResizeObserver(() => {
        if (!isFloat() || isPhone() || r.hidden) return;
        clearTimeout(t);
        t = setTimeout(() => { Object.assign(uiCfg(), { w: r.offsetWidth, h: r.offsetHeight }); app.saveCfg(); render(); }, 300);
    }).observe(r);
    window.addEventListener('resize', () => { if (isOpen()) applyMode(); });
    // the tracker's dock moving sides (or coming and going) moves the column to the other side
    let lastKey = null;
    new MutationObserver(() => {
        if (!isOpen() || uiCfg().mode !== 'dock') return;
        const key = `${canDock()}|${dockSide()}`;
        if (key !== lastKey) { lastKey = key; applyMode(); render(); }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    let mq = 0;
    const one = () => { if (isOpen() && isDock()) { measureRail(); if (!canDock()) { applyMode(); render(); } } };
    const remeasure = () => { cancelAnimationFrame(mq); mq = requestAnimationFrame(one); setTimeout(one, 150); setTimeout(one, 500); };
    const holder = document.getElementById('top-settings-holder');
    if (holder && window.ResizeObserver) new ResizeObserver(remeasure).observe(holder);
    const rmo = new MutationObserver(remeasure);
    rmo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    rmo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('resize', remeasure);
    document.getElementById('top-settings-holder')?.addEventListener('transitionend', remeasure);

    const d = document.createElement('button');
    d.className = 'chr-dock';
    d.type = 'button';
    d.hidden = true;
    d.addEventListener('click', () => { uiCfg().minimized = false; app.saveCfg(); d.hidden = true; r.hidden = false; applyMode(); render(); });
    d.classList.toggle('is-dockside', false);
    document.body.append(d);
    ui.dock = d;
}

function applyMode() {
    const r = ui.root, c = uiCfg();
    const dock = isDock();
    const float = c.mode === 'float' || dock || (c.mode === 'dock' && !canDock());
    r.classList.toggle('is-float', float);
    r.classList.toggle('is-full', !float);
    r.classList.toggle('is-dock', dock);
    r.classList.toggle('is-dock-left', dock && dockSide() === 'left');
    setRoom(dock && !r.hidden);
    if (dock) {
        Object.assign(r.style, { width: `${dockW()}px`, height: '', left: '', top: '' });
        r.classList.toggle('is-narrow', true);
        return;
    }
    if (float && !isPhone()) {
        const w = Math.max(340, Math.min(window.innerWidth - 20, Number(c.w) || 440));
        const h = Math.max(360, Math.min(window.innerHeight - 20, Number(c.h) || 680));
        const x = Number.isFinite(c.x) ? c.x : window.innerWidth - w - 24;
        const y = Number.isFinite(c.y) ? c.y : 64;
        Object.assign(r.style, { width: `${w}px`, height: `${h}px`, left: `${Math.max(0, Math.min(window.innerWidth - 120, x))}px`, top: `${Math.max(0, Math.min(window.innerHeight - 60, y))}px` });
    } else Object.assign(r.style, { width: '', height: '', left: '', top: '' });
    r.classList.toggle('is-narrow', float && (r.offsetWidth || Number(c.w)) < 620);
}

export function open({ mode = null, view = null, section = null, person = null } = {}) {
    if (!app.hasChat()) return toastr.warning('Open a one-on-one chat first.', 'Chronicle');
    if (!ui.root) build();
    const c = uiCfg();
    // the tracker asks for the window; a docked column stays a column
    if (mode && !(mode === 'float' && c.mode === 'dock' && canDock())) {
        if (mode === 'full' && c.mode !== 'full') c.prevMode = c.mode;   // close returns there
        else if (mode !== 'full') c.prevMode = null;
        c.mode = mode;
    }
    c.minimized = false;
    c.dockOpen = c.mode === 'dock';
    app.saveCfg();
    if (view) ui.view = view;
    if (section) ui.section = section;
    if (person != null) ui.person = person;
    if (compact()) ui.sel = null; // the editor covers the view there: never open on it
    ui.root.hidden = false;
    ui.dock.hidden = true;
    app.reconcile();
    applyMode();
    render();
}
export function close({ keep = false } = {}) {
    // closing the full workspace goes back to the column or the window it was opened from
    const cfg = uiCfg();
    if (!keep && cfg.mode === 'full' && (cfg.prevMode === 'dock' || cfg.prevMode === 'float') && ui.root && !ui.root.hidden) {
        Object.assign(cfg, { mode: cfg.prevMode, prevMode: null, dockOpen: cfg.prevMode === 'dock', minimized: false });
        app.saveCfg(); ui.view = null; ui.sel = null; applyMode(); render();
        return;
    }
    if (ui.root) ui.root.hidden = true;
    if (ui.dock) ui.dock.hidden = true;
    setRoom(false);
    if (!keep && uiCfg().dockOpen) { uiCfg().dockOpen = false; app.saveCfg(); }
}
function minimize() {
    ui.minimizedAt = Date.now();
    uiCfg().minimized = true;
    app.saveCfg();
    ui.root.hidden = true;
    setRoom(false);
    ui.dock.hidden = false;
    renderDock();
}

/** Called when anything changes. Waits while you're typing in the workspace. */
/** The memory open in the editor (it stays in the chat while it's open, even when retired). */
export const selectedId = () => ui.sel;
/** Many changes come in a burst (a reading, a check, a save): they're drawn once, on the next frame. */
let refreshQueued = false;
export function refresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    const go = () => { refreshQueued = false; refreshNow(); };
    if (typeof requestAnimationFrame === 'function' && !document.hidden) requestAnimationFrame(go); else setTimeout(go, 0);
}
function refreshNow() {
    refreshColumn();
    renderDock();
    if (!isOpen()) return;
    const a = document.activeElement;
    if (a && ui.root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { ui.pending = true; return; }
    render();
}
/** A new chat: start from the defaults, and close if there's nothing to show. */
export function chatChanged() {
    Object.assign(ui, { sel: null, person: '', search: '', filter: 'all', castPerson: '' });
    if (!app.hasChat()) { close({ keep: true }); return; }
    // the column stays open from chat to chat (and comes back after a reload)
    const c = uiCfg();
    if (c.mode === 'dock' && c.dockOpen && !c.minimized && !isOpen()) { open(); return; }
    refresh();
}

// ───────────────────────────── shared pieces ─────────────────────────────

const views = () => (compact() ? [['now', 'Now', 'fa-bolt'], ['all', 'Everything', 'fa-layer-group'], ['journal', 'Journal', 'fa-book-open'], ['cast', 'Cast', 'fa-users']]
    : [['all', 'Everything', 'fa-layer-group'], ['journal', 'Journal', 'fa-book-open'], ['cast', 'Cast', 'fa-users']]);
function currentView() {
    const c = uiCfg();
    let v = ui.view || (isWin() ? c.floatView : c.view);
    if (!views().some(([k]) => k === v)) v = compact() ? 'now' : 'all';
    return v;
}
function setView(v) {
    ui.view = v;
    const c = uiCfg();
    if (isWin()) c.floatView = v; else c.view = v;
    app.saveCfg();
}

/** 1.12.1: the ⋯ menu, the same in every mode: where Chronicle sits, then its actions by what they're for. */
function moreMenu(st) {
    const mode = isDock() ? 'dock' : isFloat() ? 'float' : 'full';
    const item = (a, ic, label, tip = '') => `<button type="button" data-act="${a}"${tip ? ` title="${tip}"` : ''}>${icon(ic)}<span>${label}</span></button>`;
    const group = (title, items) => { const x = items.filter(Boolean).join(''); return x ? `<div class="chr-menu-group" role="group" aria-label="${title}"><span class="chr-menu-title">${title}</span>${x}</div>` : ''; };
    const where = (k, ic, label) => `<button type="button" data-act="mode-${k}" class="${mode === k ? 'on' : ''}" aria-pressed="${mode === k}">${icon(ic)}<span>${label}</span></button>`;
    return `<details class="chr-more"><summary class="chr-icon-btn" aria-label="More" title="More">${icon('fa-ellipsis')}</summary><div class="chr-menu">
        ${isPhone() ? '' : `<div class="chr-menu-where" role="group" aria-label="Where Chronicle sits">${canDock() ? where('dock', 'fa-table-columns', 'Column') : ''}${where('float', 'fa-up-right-from-square', 'Window')}${where('full', 'fa-expand', 'Full screen')}</div>`}
        <div class="chr-menu-groups">
        ${group('Read', [
        item('readall', 'fa-scroll', 'Read the whole chat'),
        app.earlierPending(st) && item('readearlier', 'fa-backward', 'Read earlier chapters'),
        st && item('scene', 'fa-scissors', 'Start a new scene here', 'The latest message starts a new scene'),
        st && item('importbook', 'fa-file-import', 'Import lorebook milestones'),
    ])}
        ${st ? group('Organize', [
        item('tidy', 'fa-broom', 'Tidy up', 'Merge duplicates, drop trivia, shorten long entries (nothing is deleted)'),
        item('suggestb', 'fa-layer-group', 'Suggest bundles', 'Find memories that are details of one thing'),
        item('ends', 'fa-list-check', 'Check what\'s finished', 'Closes finished threads, plans and promises, updates what\'s out of date, notes new plans'),
        item('whoall', 'fa-ear-listen', 'Work out who was told what'),
        item('leaks', 'fa-user-secret', 'Check the last reply for leaks', 'Looks for things its characters can\'t know'),
    ]) : ''}
        ${st ? group('Chapters', [
        item('nextch', 'fa-book-open', 'Next chapter…', 'Sums this chapter up, shelves small memories and opens a new chat'),
        app.chapters.links().prev && item('prevch', 'fa-backward-step', 'Previous chapter'),
        app.chapters.links().next && item('fwdch', 'fa-forward-step', 'Go to the next chapter'),
        app.chapters.links().prev && item('sumch', 'fa-scroll', 'Write summaries for earlier chapters', 'One per chapter, into this chat\'s lorebook'),
    ]) : ''}
        ${group('Look', [
        st && item('preview', 'fa-eye', 'What the story model sees'),
        item('owners', 'fa-sitemap', 'Who owns what', 'What Chronicle keeps and what the tracker keeps'),
    ])}
        ${st ? group('Start over', [
        item('clear', 'fa-eraser', 'Clear and read again…'),
        st.backup && item('restore', 'fa-clock-rotate-left', 'Undo the last clear'),
    ]) : ''}
        </div></div></details>`;
}

function dockTop(st) {
    const busy = app.isBusy(), buffer = app.buf(), waiting = st ? C.pendingIndices(app.info(), st, app.cfg().holdBack, buffer).length : 0;
    const v = currentView();
    const status = busy ? `${icon('fa-feather-pointed fa-beat-fade')} ${esc(app.progress() || 'Reading…')}`
        : !st ? 'Not started in this chat' : `Read ${ago(st.lastRun)} · ${waiting} waiting${buffer ? ` · newest ${buffer} settling` : ''}`;
    const more = moreMenu(st);
    const side = dockSide();
    return `<div class="chr-dock-grip" aria-hidden="true" title="Drag to make the column wider or narrower"></div>
      <header class="chr-top chr-docktop">
        <div class="chr-dockrow">
          <span class="chr-kicker"><span class="chr-spark">●</span> Chronicle</span><div class="chr-grow"></div>
          ${busy ? `<button type="button" class="chr-btn chr-sm" data-act="stop">${icon('fa-stop')}<span>Stop</span></button>`
            : `<button type="button" class="chr-btn chr-sm chr-primary" data-act="run" title="Read the settled messages now">${icon('fa-book-open-reader')}<span>Read now</span></button>`}
          <button type="button" class="chr-icon-btn" data-act="mode-full" aria-label="Open the full workspace" title="Open the full workspace">${icon('fa-expand')}</button>
          ${more}
          <button type="button" class="chr-icon-btn chr-foldbtn${side === 'left' ? '' : ' is-right'}" data-act="minimize" aria-label="Fold the column" title="Fold the column to a small button (the chat gets the room back)"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"></rect><path d="M5.5 4H9v16H5.5A2.5 2.5 0 0 1 3 17.5v-11A2.5 2.5 0 0 1 5.5 4z" fill="currentColor"></path><path d="M16 9.5l-2.5 2.5 2.5 2.5"></path></svg></button>
        </div>
        <div class="chr-dockstatus">${status}${st?.lastError ? ` · <span class="chr-dock-err" title="${esc(st.lastError)}">${icon('fa-triangle-exclamation')} last reading failed</span>` : ''}</div>
        <div class="chr-docktabs" role="tablist" aria-label="View">${views().map(([k, l]) => `<button type="button" role="tab" aria-selected="${v === k}" class="${v === k ? 'on' : ''}" data-view="${k}">${l}</button>`).join('')}</div>
      </header>`;
}

function topBar(st) {
    if (isDock()) return dockTop(st);
    const float = isWin(), dock = isDock(), busy = app.isBusy(), buffer = app.buf(), waiting = st ? C.pendingIndices(app.info(), st, app.cfg().holdBack, buffer).length : 0;
    const v = currentView();
    const status = busy ? `<span class="chr-pill is-busy">${icon('fa-feather-pointed fa-beat-fade')} ${esc(app.progress() || 'Reading…')}</span>`
        : !st ? '<span class="chr-pill">Not started here</span>'
            : `<span class="chr-pill" title="When the reading model last read this chat">Read ${ago(st.lastRun)}</span><span class="chr-pill" title="Messages waiting to be read${buffer ? `. The newest ${buffer} messages settle first and aren't counted yet.` : ''}">${waiting} waiting · reads at ${app.cfg().everyN}${buffer ? ` · newest ${buffer} settling` : ''}</span>`;
    const err = st?.lastError ? `<span class="chr-pill is-warn" title="${esc(st.lastError)}">${icon('fa-triangle-exclamation')} Last reading failed</span>` : '';
    const more = moreMenu(st);
    return `${dock ? '<div class="chr-dock-grip" aria-hidden="true" title="Drag to make the column wider or narrower"></div>' : ''}<header class="chr-top" ${float && !dock ? 'title="Drag to move"' : ''}>
        ${float && !dock ? `<span class="chr-grip">${icon('fa-grip-vertical')}</span>` : ''}
        <div class="chr-brand"><span class="chr-kicker"><span class="chr-spark">●</span><span class="chr-kicker-word"> Chronicle</span></span><span class="chr-title">${esc(app.chatTitle())}</span></div>
        <div class="chr-status">${status}${err}</div>
        <div class="chr-switch" role="tablist" aria-label="View">${views().map(([k, l, ic]) => `<button type="button" role="tab" aria-selected="${v === k}" class="${v === k ? 'on' : ''}" data-view="${k}" title="${l}">${icon(ic)}<span>${l}</span></button>`).join('')}</div>
        <div class="chr-grow"></div>
        ${busy ? `<button type="button" class="chr-btn" data-act="stop">${icon('fa-stop')}<span>Stop</span></button>`
        : `<button type="button" class="chr-btn chr-primary" data-act="run" title="Read the waiting messages now">${icon('fa-book-open-reader')}<span>Read now</span></button>
           ${float ? '' : `<button type="button" class="chr-btn" data-act="tidy" title="Merge duplicates, drop trivia, shorten long entries (nothing is deleted)">${icon('fa-broom')}<span>Tidy up</span></button>`}`}
        ${more}
        ${float ? '' : `<button type="button" class="chr-icon-btn" data-act="mode-float" aria-label="Pop out into a window" title="Pop out into a window beside the chat">${icon('fa-up-right-from-square')}</button>`}
        ${float ? `<button type="button" class="chr-icon-btn" data-act="minimize" aria-label="${dock ? 'Fold the column' : 'Minimize'}" title="${dock ? 'Fold the column to a small button (the chat gets the room back)' : 'Shrink to a small button'}">${icon(dock ? (dockSide() === 'left' ? 'fa-chevron-left' : 'fa-chevron-right') : 'fa-minus')}</button>` : ''}
        <button type="button" class="chr-icon-btn" data-act="close" aria-label="Close" title="Close">${icon('fa-xmark')}</button>
    </header>`;
}

function renderDock() {
    if (!ui.dock || ui.dock.hidden) return;
    const st = app.getState();
    const fresh = st ? recentChanges(st, (Date.now() - (ui.minimizedAt || Date.now())) / 60000).length : 0;
    const next = st ? sortedOpen(st).find((t) => t.due) : null;
    ui.dock.innerHTML = `<span class="chr-spark">●</span> Chronicle${app.isBusy() ? ` <span class="chr-dock-note">${icon('fa-feather-pointed fa-beat-fade')} reading</span>` : ''}${fresh ? ` <span class="chr-dock-count">${fresh} new</span>` : ''}${next ? ` <span class="chr-dock-note">${esc(next.title)}${rel(C.whenAt(next, 'due', 'dueAt'))}</span>` : ''}`;
}

function render() {
    const r = ui.root;
    if (!r || r.hidden) return;
    ui.pending = false;
    renderDock();
    const st = app.getState();
    applyMode();
    if (!app.hasChat()) { r.innerHTML = `${topBar(null)}<div class="chr-empty">${icon('fa-book-journal-whills')}<h2>No chat open</h2></div>`; return; }
    if (!st) {
        r.innerHTML = `${topBar(null)}<div class="chr-empty">${icon('fa-book-journal-whills')}<h2>Chronicle hasn't started in this chat</h2>
            <p>It starts by itself when the next reply arrives${app.cfg().autoStart ? '' : ' (auto-start is off in the settings)'}, or you can start it now.</p>
            <div class="chr-row-btns"><button type="button" class="chr-btn chr-primary" data-act="start">${icon('fa-play')}<span>Start from here</span></button>
            <button type="button" class="chr-btn" data-act="readall">${icon('fa-scroll')}<span>Read whole chat</span></button>
            ${app.earlierPending(null) ? `<button type="button" class="chr-btn" data-act="readearlier">${icon('fa-backward')}<span>Read earlier chapters</span></button>` : ''}</div></div>`;
        return;
    }
    const v = currentView();
    const scroll = r.querySelector('.chr-body .chr-scroll')?.scrollTop || 0;
    const body = v === 'now' ? nowView(st) : v === 'journal' ? journalView(st) : v === 'cast' ? castView(st) : everythingView(st);
    // in the column, the window and on a phone the editor opens over whatever view you're in
    const sheet = compact() && st.memories.some((x) => x.id === ui.sel) ? `<aside class="chr-side chr-sheet" aria-label="Edit memory">${sidePane(st, true)}</aside>` : '';
    r.innerHTML = `${topBar(st)}<div class="chr-body chr-v-${v}">${body}</div>${sheet}`;
    const db = r.querySelector('[data-dockbody]');
    if (db) {
        Object.assign(dockCol, { body: db, foot: r.querySelector('[data-dockfoot]'), now: '' });
        db.classList.add('chr-colpart'); dockCol.foot.classList.add('chr-colpart', 'chr-colfoot');
        bindColumn(db, dockCol); bindColumn(dockCol.foot, dockCol);
        renderColumn(dockCol);
    }
    const sc = r.querySelector('.chr-body .chr-scroll');
    if (sc && ui.lastView === v) sc.scrollTop = scroll;
    ui.lastView = v;
}

// ───────────────────────────── helpers over the memory ─────────────────────────────

/** Names of places and objects (a place's "about" is the place; an object's keys usually name it). */
function thingNames(st) {
    const out = new Set();
    // anyone a person or relationship memory is about is a person, even when a place memory names them too
    const c = app.ctx(), people = new Set([c.name1, String(c.name2 || '').split(/\s+/)[0]].filter(Boolean).map((n) => n.toLowerCase()));
    for (const m of C.activeMemories(st)) if (m.type === 'person' || m.type === 'relationship') for (const a of m.about || []) people.add(a.toLowerCase());
    for (const m of C.activeMemories(st)) {
        if (m.type === 'place' || m.type === 'group') for (const a of m.about || []) if (!people.has(a.toLowerCase())) out.add(a.toLowerCase());
        if (m.type === 'place' || m.type === 'object' || m.type === 'group') for (const k of (m.keys || []).slice(0, 1)) out.add(k.toLowerCase());
    }
    return out;
}
/** Everyone memories are about, most mentioned first. Places and objects aren't people. */
function peopleOf(st) {
    const things = thingNames(st), n = new Map();
    for (const m of C.activeMemories(st)) for (const a of m.about || []) if (!things.has(a.toLowerCase())) n.set(a, (n.get(a) || 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]);
}
/** What to call a memory in a chip: a person, place or object by its name, anything else by its words. */
const thingLabel = (m) => (m.type === 'person' ? m.about?.[0] : m.type === 'group' ? (m.about?.[0] || m.keys?.[0]) : (m.type === 'place' || m.type === 'object') ? (m.keys?.[0] || m.about?.[0]) : null);
const sortedOpen = (st) => st.threads.filter((t) => t.status === 'open').sort((a, b) => (C.whenAt(a, 'due', 'dueAt') ?? Infinity) - (C.whenAt(b, 'due', 'dueAt') ?? Infinity));
/** What changed in the last `minutes` of real time: new and updated memories, threads, events. Newest first. */
function recentChanges(st, minutes = 30) {
    const since = Date.now() - minutes * 60000, out = [];
    for (const m of st.memories) {
        if (m.retired) continue;
        if (m.created >= since) out.push({ at: m.created, kind: 'new', m });
        else if (m.updated >= since && m.v.length > 1) out.push({ at: m.updated, kind: 'updated', m });
    }
    for (const t of st.threads) if (t.updated >= since) out.push({ at: t.updated, kind: t.status === 'closed' ? 'resolved' : (t.created >= since ? 'opened' : 'updated'), t });
    for (const e of st.timeline) if (!e.hidden && e.created >= since) out.push({ at: e.created, kind: 'event', e });
    return out.sort((a, b) => b.at - a.at);
}

function memCard(m, { compact = false, archived = false } = {}) {
    const pick = !archived && ui.picking, sel = !archived && (pick ? ui.picking.has(m.id) : ui.sel === m.id);
    return `<button type="button" class="chr-card ${sel ? 'is-sel' : ''} ${m.retired ? 'is-off' : ''} ${m.pin ? 'is-pin' : ''}" style="--tone: ${TONE(m.type)}" ${archived ? `${m.shelved ? `data-shelf-mem="${esc(C.uidOf(m))}" title="On the shelf: click to put it back in the active list"` : `data-arch-mem="${esc(C.uidOf(m))}" title="In the story's archive: click to open it"`}` : pick ? `data-pick="${m.id}" aria-pressed="${sel}"` : `data-mem="${m.id}"`}>
        <span class="chr-card-text">${pick ? `<i class="fa-regular ${sel ? 'fa-square-check' : 'fa-square'}" aria-hidden="true"></i> ` : ''}${esc(C.current(m))}</span>
        <span class="chr-meta"><b class="chr-type">${C.TYPE_LABEL[m.type]}</b>${(m.about || []).length ? `<span>${esc(m.about.join(', '))}</span>` : ''}${!compact && m.when ? `<span>${esc(shortDate(m.when))}${rel(C.whenAt(m))}</span>` : ''}${m.imp >= 2 ? `<span class="chr-stars">${'★'.repeat(m.imp)}</span>` : ''}${compact ? '' : whoChip(m)}${m.pin ? `<span>${icon('fa-thumbtack')} pinned</span>` : ''}${m.tidied ? `<span>${m.tidied === 'merged' ? 'merged' : 'tidied away'}</span>` : ''}${m.until ? `<span class="chr-due">${icon('fa-regular fa-calendar')} until ${esc(shortDate(m.until))}${rel(m.untilAt)}</span>` : ''}${m.retired && m.done ? `<span>finished: ${esc(m.done.how)}</span>` : m.retired && m.expired ? '<span>its date passed</span>' : ''}${m.shelved ? `<span>${icon('fa-book')} shelf${m.ch ? ` · chapter ${m.ch}` : ''}</span>` : archived ? `<span>${icon('fa-box-archive')} archive</span>` : ''}</span>
    </button>`;
}
/** A card in the memory list, with its edit and copy buttons in view. */
const memRow = (m) => (ui.picking ? memCard(m) : `<div class="chr-cardrow">${memCard(m)}<span class="chr-tools"><button type="button" data-mem="${m.id}" title="Edit" aria-label="Edit">${icon('fa-pen')}</button><button type="button" data-dup="${m.id}" title="Duplicate" aria-label="Duplicate">${icon('fa-clone')}</button></span></div>`);

// ───────────────────────────── Everything ─────────────────────────────

function everythingView(st) {
    const float = compact(), narrow = isPhone() || (isWin() && ui.root.classList.contains('is-narrow'));
    const act = C.activeMemories(st);
    const sections = [['memories', 'Memories', 'fa-brain', act.length], ['threads', 'Threads', 'fa-route', st.threads.filter((t) => t.status === 'open').length], ['timeline', 'Timeline', 'fa-timeline', C.visibleTimeline(st).length], ['scenes', 'Scenes', 'fa-clapperboard', st.scenes.length], ['owners', 'Who owns what', 'fa-sitemap', '']];
    const main = ui.section === 'threads' ? threadsList(st) : ui.section === 'timeline' ? timelineList(st) : ui.section === 'scenes' ? scenesList(st) : ui.section === 'owners' ? ownersTable() : memoriesList(st);
    if (float) {
        const sel = `<div class="chr-subnav">${sections.map(([k, l, ic, n]) => `<button type="button" class="${ui.section === k ? 'on' : ''}" data-section="${k}" title="${l}">${icon(ic)}${narrow ? '' : `<span>${l}</span>`}${n !== '' ? ` <small>${n}</small>` : ''}</button>`).join('')}</div>`;
        return `${sel}<div class="chr-scroll chr-pad">${main}</div>`;
    }
    const people = peopleOf(st), shown = people.slice(0, ui.morePeople ? 40 : 10);
    const rail = `<nav class="chr-rail">
        <span class="chr-section">Story</span>
        ${sections.slice(0, 4).map(([k, l, ic, n]) => `<button type="button" class="chr-nav ${ui.section === k ? 'is-current' : ''}" data-section="${k}">${icon(ic)}<span>${l}</span><small>${n}</small></button>`).join('')}
        ${people.length ? `<span class="chr-section">People</span>
        ${shown.map(([name, n]) => `<button type="button" class="chr-nav ${ui.person === name && ui.section === 'memories' ? 'is-current' : ''}" data-person="${esc(name)}"><span class="chr-avatar" style="background: ${personColor(name)}">${esc(initial(name))}</span><span>${esc(name)}</span><small>${n}</small></button>`).join('')}
        ${people.length > 10 ? `<button type="button" class="chr-nav chr-faint" data-act="morepeople">${icon(ui.morePeople ? 'fa-chevron-up' : 'fa-chevron-down')}<span>${ui.morePeople ? 'Fewer' : `${people.length - 10} more`}</span></button>` : ''}` : ''}
        <div class="chr-grow"></div>
        <span class="chr-section">Setup</span>
        <button type="button" class="chr-nav ${ui.section === 'owners' ? 'is-current' : ''}" data-section="owners">${icon('fa-sitemap')}<span>Who owns what</span></button>
    </nav>`;
    return `${rail}<main class="chr-main chr-scroll">${main}</main><aside class="chr-side">${sidePane(st)}</aside>`;
}

function memoriesList(st) {
    const f = ui.filter, q = ui.search.toLowerCase(), who = ui.person;
    const list = st.memories.filter((m) => (f === 'shelf' ? false : f === 'retired' ? m.retired : (!m.retired && (f === 'all' || m.type === f)))
        && (!who || (m.about || []).includes(who))
        && (!q || `${C.current(m)} ${(m.about || []).join(' ')} ${(m.keys || []).join(' ')}`.toLowerCase().includes(q)));
    const counts = Object.fromEntries(C.TYPES.map((t) => [t, st.memories.filter((m) => !m.retired && m.type === t && (!who || (m.about || []).includes(who))).length]));
    const total = st.memories.filter((m) => !m.retired && (!who || (m.about || []).includes(who))).length;
    const archived = C.archivedOnly(st, app.archive(), 'memories');
    const shownArch = f !== 'retired' ? [] : archived.filter((m) => (!who || (m.about || []).includes(who))
        && (!q || `${C.current(m)} ${(m.about || []).join(' ')} ${(m.keys || []).join(' ')}`.toLowerCase().includes(q)));
    const shelf = C.shelfOf(st, app.archive()), shownShelf = f !== 'shelf' ? [] : shelf.filter((m) => (!who || (m.about || []).includes(who))
        && (!q || `${C.current(m)} ${(m.about || []).join(' ')} ${(m.keys || []).join(' ')}`.toLowerCase().includes(q)));
    const archNote = f === 'shelf' ? `<p class="chr-muted chr-small">${st.shelf.length && !app.archive() ? 'Loading the shelf…' : 'Small memories from earlier chapters. They cost nothing until a scene is about them, then they are recalled, with who knows them. Click one to put it back in the active list.'}</p>` : f === 'retired' ? `<p class="chr-muted chr-small">${app.archiveLoading() ? 'Loading the archive…' : archived.length ? `Older retired memories are kept in this story's archive (out of the chat file, shared by all its chapters). Click one to open it; "Bring back" puts it back in the memory.` : ''}</p>` : '';
    const chips = [['all', 'All', total], ...C.TYPES.map((t) => [t, C.TYPE_LABEL[t], counts[t]]), ['shelf', 'Shelf', shelf.length], ['retired', 'Retired', st.memories.filter((m) => m.retired).length + archived.length]]
        .filter(([k, , n]) => n || k === 'all' || k === f)
        .map(([k, l, n]) => `<button type="button" class="chr-chip ${f === k ? 'on' : ''}" data-filter="${k}" style="--tone: ${C.TYPES.includes(k) ? TONE(k) : 'var(--chr-faint)'}"><span class="chr-dot"></span>${l} <small>${n}</small></button>`).join('');
    return `<div class="chr-head-row">
            <h2>${who ? `<span class="chr-avatar chr-lg" style="background: ${personColor(who)}">${esc(initial(who))}</span> ${esc(who)}` : 'Memories'}</h2>
            ${who ? `<button type="button" class="chr-link" data-person="">${icon('fa-xmark')} everyone</button>` : ''}
            <div class="chr-grow"></div>
            <label class="chr-search">${icon('fa-magnifying-glass')}<input type="search" data-search placeholder="Search names, places, words…" value="${esc(ui.search)}" aria-label="Search memories"></label>
            ${f === 'retired' || f === 'shelf' || ui.picking ? '' : `<button type="button" class="chr-btn" data-act="pickb" title="Put several memories about one thing together">${icon('fa-layer-group')}<span>Bundle</span></button>`}
            <button type="button" class="chr-btn" data-act="addm">${icon('fa-plus')}<span>Memory</span></button>
        </div>
        <div class="chr-chips">${chips}</div>${archNote}${f === 'retired' || f === 'shelf' ? '' : bundleBar(st)}
        <div class="chr-list">${[...bundled(st, list, q, who, f), ...shownArch.slice(0, 300).map((m) => memCard(m, { archived: true })), ...shownShelf.slice().reverse().map((m) => memCard(m, { archived: true }))].join('') || '<div class="chr-empty-sm">Nothing here yet.</div>'}</div>`;
}

/** 1.12: the list with each bundle as one card, placed where its newest detail would be. */
function bundled(st, list, q, who, f) {
    const out = [], seen = new Set();
    for (const m of list.slice().reverse()) {
        const b = f === 'retired' ? null : C.bundleOf(st, m);
        if (!b) { out.push(memRow(m)); continue; }
        if (!seen.has(b.id)) { seen.add(b.id); out.push(bundleCard(st, b, list, q)); }
    }
    // a title found by the search, or a bundle with nothing in it yet
    for (const b of st.bundles) if (!seen.has(b.id) && f === 'all' && !who && (q ? b.title.toLowerCase().includes(q) : !C.bundleParts(st, b).length)) out.unshift(bundleCard(st, b, list, q));
    return out;
}
function bundleCard(st, b, list, q) {
    const all = C.bundleParts(st, b), named = q && b.title.toLowerCase().includes(q);
    const ms = named ? all : all.filter((m) => list.includes(m));
    const open = ui.openB.has(b.id) || (!!q && !named) || !!ui.picking;
    const about = [...new Set(all.flatMap((m) => m.about || []))].slice(0, 4);
    return `<div class="chr-bundle ${b.pin ? 'is-pin' : ''}">
        <div class="chr-card-head"><button type="button" class="chr-bundle-title" data-bundle="${b.id}" data-op="fold" aria-expanded="${open}">${icon('fa-layer-group')}<b>${esc(b.title)}</b><small>${ms.length === all.length ? all.length : `${ms.length} of ${all.length}`} detail${all.length === 1 ? '' : 's'}</small>${icon(open ? 'fa-chevron-up' : 'fa-chevron-down')}</button><div class="chr-grow"></div>
            <span class="chr-tools"><button type="button" data-bundle="${b.id}" data-op="pin" class="${b.pin ? 'is-on' : ''}" title="${b.pin ? 'Pinned: always in the prompt. Click to unpin.' : 'Pin: the whole bundle is always in the prompt'}" aria-label="${b.pin ? 'Unpin' : 'Pin'}">${icon('fa-thumbtack')}</button><button type="button" data-bundle="${b.id}" data-op="edit" title="Edit the name and keywords" aria-label="Edit">${icon('fa-pen')}</button><button type="button" data-bundle="${b.id}" data-op="un" title="Unbundle: the details go back to being separate memories" aria-label="Unbundle">${icon('fa-object-ungroup')}</button></span></div>
        ${open ? `<div class="chr-list">${ms.slice().reverse().map((m) => memRow(m)).join('') || '<div class="chr-faint chr-small">Nothing in it yet.</div>'}</div>` : `<span class="chr-meta">${about.length ? `<span>${esc(about.join(', '))}</span>` : ''}${b.pin ? `<span>${icon('fa-thumbtack')} pinned</span>` : ''}</span>`}
    </div>`;
}
function bundleBar() {
    if (!ui.picking) return '';
    const n = ui.picking.size;
    return `<div class="chr-pickbar"><span>${n ? `<b>${n}</b> picked` : 'Pick the memories that are about one thing.'}</span><div class="chr-grow"></div>
        <button type="button" class="chr-btn chr-sm" data-act="suggestb">${icon('fa-wand-magic-sparkles')}<span>Suggest</span></button>
        <button type="button" class="chr-btn chr-sm chr-primary" data-act="makeb" ${n ? '' : 'disabled'}>${icon('fa-layer-group')}<span>Bundle them</span></button>
        <button type="button" class="chr-btn chr-sm" data-act="pickoff"><span>Cancel</span></button></div>`;
}

function threadsList(st) {
    const row = (t, archived = false) => {
        const r = t.due ? relWords(C.whenAt(t, 'due', 'dueAt')) : '';
        const late = t.status === 'open' && r.endsWith(' ago');
        const tools = archived
            ? `<button type="button" data-arch-thread="${esc(C.uidOf(t))}" title="Bring it back from the archive and reopen it">${icon('fa-rotate-left')}</button>`
            : `<button type="button" data-thread="${t.id}" data-op="toggle" title="${t.status === 'open' ? 'Mark resolved' : 'Reopen'}">${icon(t.status === 'open' ? 'fa-check' : 'fa-rotate-left')}</button><button type="button" data-thread="${t.id}" data-op="edit" title="Edit">${icon('fa-pen')}</button><button type="button" data-thread="${t.id}" data-op="del" title="Delete">${icon('fa-trash')}</button>`;
        return `<div class="chr-card is-static ${t.status === 'closed' ? 'is-off' : ''}" style="--tone: var(--chr-t-promise)">
            <div class="chr-card-head"><span class="chr-card-title">${t.plan ? `${icon('fa-calendar-check')} Plan: ` : ''}${esc(t.title)}</span><div class="chr-grow"></div>
                <span class="chr-tools">${tools}</span></div>
            <span class="chr-card-text">${esc(C.current(t))}</span>
            ${t.status === 'closed' ? `<span class="chr-card-text chr-muted"><b>Resolved:</b> ${esc(t.resolution || '')}</span>` : ''}
            <span class="chr-meta">${t.due ? `<span class="${late ? 'chr-late' : 'chr-due'}">${icon('fa-regular fa-calendar')} ${late ? 'was due' : 'due'} ${esc(shortDate(t.due))}${r ? ` · ${r}` : ''}</span>` : ''}${t.opened ? `<span>opened ${esc(shortDate(t.opened))}</span>` : ''}${t.closed ? `<span>resolved ${esc(shortDate(t.closed))}</span>` : ''}${t.status === 'open' && t.keep ? `<span title="You opened this again, so Chronicle won't close it by itself">${icon('fa-lock-open')} open until you resolve it</span>` : ''}${t.status === 'open' ? whoChip(t) : ''}</span>
        </div>`;
    };
    const open = sortedOpen(st), closed = st.threads.filter((t) => t.status === 'closed');
    const archived = C.archivedOnly(st, app.archive(), 'threads');
    return `<div class="chr-head-row"><h2>Threads</h2><span class="chr-muted">Story arcs and open questions, soonest first. Open ones are always in the prompt.</span><div class="chr-grow"></div><button type="button" class="chr-btn" data-act="addt">${icon('fa-plus')}<span>Thread</span></button></div>
        <div class="chr-list">${open.map((t) => row(t)).join('') || '<div class="chr-empty-sm">No open threads.</div>'}</div>
        ${closed.length || archived.length ? `<details class="chr-fold"><summary>Resolved (${closed.length + archived.length})</summary><div class="chr-list">${closed.slice().reverse().map((t) => row(t)).join('')}${archived.map((t) => row(t, true)).join('')}</div></details>` : ''}`;
}

function timelineList(st) {
    const origin = { story: 'From the story', tracker: "From Tracker's Milestones field", import: 'From the milestone lorebook', manual: 'Added by you' };
    const hiddenN = st.timeline.filter((e) => e.hidden).length;
    const rows = st.timeline.filter((e) => ui.showHidden || !e.hidden).slice().reverse().map((e) => `<div class="chr-card is-static ${e.hidden ? 'is-off' : ''}" style="--tone: var(--chr-t-event)">
        <div class="chr-card-head"><span class="chr-when-big">${esc(e.when || 'no date')}<span class="chr-muted">${rel(C.whenAt(e))}</span></span><div class="chr-grow"></div>
            <span class="chr-tools"><button type="button" data-event="${e.id}" data-op="hide" title="${e.hidden ? 'Show again' : 'Hide (keeps it out of the prompt)'}">${icon(e.hidden ? 'fa-eye' : 'fa-eye-slash')}</button><button type="button" data-event="${e.id}" data-op="edit" title="Edit">${icon('fa-pen')}</button><button type="button" data-event="${e.id}" data-op="del" title="Delete">${icon('fa-trash')}</button></span></div>
        <span class="chr-card-text">${esc(e.event)}</span>
        <span class="chr-meta"><span>${origin[e.origin] || ''}</span>${Number.isFinite(e.msg) ? `<span>#${e.msg}</span>` : ''}${whoChip(e)}</span>
    </div>`).join('');
    return `<div class="chr-head-row"><h2>Timeline</h2><span class="chr-muted">Turning points by in-story date, newest first.${app.cfg().trackerTimeline && app.cfg().trackerMilestones ? " Tracker's Milestones field adds to this too." : ''}</span><div class="chr-grow"></div>
            ${hiddenN ? `<button type="button" class="chr-btn" data-act="showhidden">${ui.showHidden ? 'Hide' : 'Show'} ${hiddenN} hidden</button>` : ''}
            ${hiddenN ? `<button type="button" class="chr-btn" data-act="unhideall" title="Put every hidden entry back on the timeline (Tidy can merge them again, more gently now)">${icon('fa-eye')}<span>Bring all back</span></button>` : ''}
            <button type="button" class="chr-btn" data-act="adde">${icon('fa-plus')}<span>Event</span></button></div>
        <div class="chr-list">${rows || '<div class="chr-empty-sm">No events yet.</div>'}</div>`;
}

function scenesList(st) {
    const rows = st.scenes.slice().reverse().map((s) => `<div class="chr-card is-static" style="--tone: var(--chr-t-object)">
        <div class="chr-card-head"><span class="chr-card-title">${esc(s.title)}${s.where ? ` <span class="chr-muted">· ${esc(s.where)}</span>` : ''}</span><div class="chr-grow"></div>
            <span class="chr-tools"><button type="button" data-scene="${s.id}" data-op="edit" title="Edit">${icon('fa-pen')}</button><button type="button" data-scene="${s.id}" data-op="del" title="Delete (it will be written again)">${icon('fa-trash')}</button></span></div>
        <span class="chr-card-text">${esc(s.text)}</span>
        <span class="chr-meta">${s.from ? `<span>${esc(shortDate(s.from))}${s.to && s.to !== s.from ? ` → ${esc(clock(s.to) || shortDate(s.to))}` : ''}${rel(C.whenAt(s, 'from', 'fromAt'))}</span>` : ''}${Number.isFinite(s.start) ? `<span>#${s.start}–#${s.end}</span>` : ''}${s.settled ? '<span>earlier chapter</span>' : ''}${whoChip(s)}</span>
    </div>`).join('');
    const archived = C.archivedOnly(st, app.archive(), 'scenes').sort((a, b) => (C.whenAt(b, 'from', 'fromAt') ?? 0) - (C.whenAt(a, 'from', 'fromAt') ?? 0));
    const archRows = archived.map((s) => `<div class="chr-card is-static is-off" style="--tone: var(--chr-t-object)">
        <div class="chr-card-head"><span class="chr-card-title">${esc(s.title)}${s.where ? ` <span class="chr-muted">· ${esc(s.where)}</span>` : ''}</span></div>
        <span class="chr-card-text">${esc(s.text)}</span>
        <span class="chr-meta">${s.from ? `<span>${esc(shortDate(s.from))}</span>` : ''}<span>${icon('fa-box-archive')} archive</span></span></div>`).join('');
    return `<div class="chr-head-row"><h2>Scenes</h2><span class="chr-muted">${app.cfg().scenes ? 'Written when a scene ends: a time jump, a move somewhere new, or New scene.' : 'Scene histories are switched off in the settings.'}</span></div>
        <div class="chr-list">${rows || '<div class="chr-empty-sm">No finished scenes yet.</div>'}</div>
        ${archived.length ? `<details class="chr-fold"><summary>Older scenes in the archive (${archived.length})</summary><div class="chr-list">${archRows}</div></details>` : ''}`;
}

function ownersTable() {
    const opts = (cur) => Object.entries(C.OWNERS).map(([k, l]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${l}</option>`).join('');
    return `<div class="chr-head-row"><h2>Who owns what</h2></div>
        <p class="chr-muted chr-explain">The tracker keeps the present; Chronicle keeps the past. Chronicle's reader records only what's marked Chronicle or Both, and the story model is told to trust the tracker for anything marked Tracker. When something the tracker keeps changes in a way that matters (an injury), Chronicle still notes <i>that it happened</i> on the timeline.</p>
        <div class="chr-owners">${app.ownership().map((r, i) => `<div class="chr-own" data-i="${i}"><input class="chr-input" data-own="topic" value="${esc(r.topic)}" aria-label="Topic"><select class="chr-input" data-own="owner" aria-label="Kept by">${opts(r.owner)}</select><button type="button" class="chr-icon-btn chr-sm" data-own-del="${i}" aria-label="Remove">${icon('fa-trash')}</button></div>`).join('')}</div>
        <div class="chr-row-btns"><button type="button" class="chr-btn" data-act="addown">${icon('fa-plus')}<span>Row</span></button><button type="button" class="chr-btn" data-act="resetown">${icon('fa-rotate-left')}<span>Defaults</span></button></div>`;
}

/** The right-hand pane: the selected memory's editor, or what the story model sees. */
const whenLine = (m) => (m.when ? `${esc(shortDate(m.when))}${rel(C.whenAt(m))}${m.whenHand ? ' (set by you)' : ''}` : 'No date');
function sidePane(st, sheet = false) {
    const m = st.memories.find((x) => x.id === ui.sel);
    if (!m) {
        const story = app.storyText(st);
        return `<div class="chr-side-head"><span class="chr-kicker">${icon('fa-eye')} What the story model sees</span></div>
            <p class="chr-muted chr-small">Select a memory to edit it. Until then, this is the story memory as it goes into the prompt${app.cfg().storyWhere === 'chat' ? `, inside the chat at depth ${app.cfg().storyDepth}` : ', with the character description'}.</p>
            <pre class="chr-pre">${esc(story || '(empty)')}</pre>`;
    }
    const versions = m.v.slice(0, -1).reverse();
    return `<div class="chr-side-head" style="--tone: ${TONE(m.type)}"><span class="chr-dot"></span><select class="chr-input chr-type-sel" data-edit="type" aria-label="Type">${C.TYPES.map((t) => `<option value="${t}" ${m.type === t ? 'selected' : ''}>${C.TYPE_LABEL[t]}</option>`).join('')}</select><div class="chr-grow"></div><span class="chr-faint">${m.id}</span>${sheet ? `<button type="button" class="chr-btn chr-sm chr-primary" data-act="unselect">${icon('fa-check')}<span>Done</span></button>` : `<button type="button" class="chr-icon-btn chr-sm" data-act="unselect" aria-label="Close editor">${icon('fa-xmark')}</button>`}</div>
        <label class="chr-field"><span>Memory</span><textarea class="chr-input" rows="5" data-edit="text">${esc(C.current(m))}</textarea></label>
        <div class="chr-two">
            <label class="chr-field"><span>About</span><input class="chr-input" data-edit="about" value="${esc((m.about || []).join(', '))}"></label>
            <label class="chr-field"><span>Brings it back</span><input class="chr-input" data-edit="keys" value="${esc((m.keys || []).join(', '))}"></label>
        </div>
        <label class="chr-field"><span>Importance</span><select class="chr-input" data-edit="imp">${[1, 2, 3].map((n) => `<option value="${n}" ${(m.imp || 1) === n ? 'selected' : ''}>${['Small detail', 'Matters for a while', 'Shapes the story'][n - 1]}</option>`).join('')}</select></label>
        ${st.bundles.length && C.canBundle(m) ? `<label class="chr-field"><span>Bundle</span><select class="chr-input" data-edit="bundle"><option value="">None</option>${st.bundles.map((b) => `<option value="${b.id}" ${m?.bundle === b.id ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}</select></label>` : ''}
        <label class="chr-field"><span>Known by</span><input class="chr-input" data-edit="who" value="${esc(whoList(m))}" placeholder="not recorded" title="${esc(WHO_NOTE)}"></label>
        <label class="chr-field"><span>When</span><input class="chr-input" data-edit="when" value="${esc(m.when || '')}" placeholder="${WHEN_HINT}" title="${esc(WHEN_NOTE)}"></label>
        <label class="chr-field"><span>Until (if it ends)</span><input class="chr-input" data-edit="until" value="${esc(m.until || '')}" placeholder="No end date" title="A deadline, or when this stops being true. Two story days after it, the memory retires by itself (pinned and story-shaping ones stay)."></label>
        ${m.retired && m.done ? `<div class="chr-faint chr-small">Finished${m.done.when ? ` ${esc(shortDate(m.done.when))}` : ''}: ${esc(m.done.how)}</div>` : ''}
        ${m.told?.length ? `<div class="chr-faint chr-small">Found out later: ${esc(m.told.map((x) => `${x.n} (${x.how}${x.from ? `, ${x.from}` : ''})`).join(', '))}</div>` : ''}
        <div class="chr-facts">
            ${m.when ? `<div>${icon('fa-clock')}<span data-whenline>${whenLine(m)}</span></div>` : ''}
            <div>${icon('fa-reply')}<span>${Number.isFinite(m.msg) ? `From message #${m.msg}${m.v[m.v.length - 1].k == null ? ' (earlier chapter or edited by you)' : ''}` : 'Added by you'}</span></div>
            <div>${icon('fa-arrow-right-to-bracket')}<span>${m.pin || m.type === 'relationship' || m.type === 'promise' || (m.type === 'fact' && m.imp >= 3) ? 'Always in the prompt' : 'In the prompt when its names or keywords come up'}</span></div>
        </div>
        <div class="chr-field"><span>Earlier versions</span>${versions.length ? versions.map((x) => `<div class="chr-version">${esc(x.text)}</div>`).join('') : '<div class="chr-faint chr-small">None: this is the first version.</div>'}</div>
        <div class="chr-grow"></div>
        <div class="chr-row-btns chr-split">
            <button type="button" class="chr-btn" data-mem-op="pin">${icon('fa-thumbtack')}<span>${m.pin ? 'Unpin' : 'Pin'}</span></button>
            <button type="button" class="chr-btn" data-mem-op="dup" title="Make a copy of this memory">${icon('fa-clone')}<span>Duplicate</span></button>
            <button type="button" class="chr-btn" data-mem-op="retire">${icon(m.retired ? 'fa-rotate-left' : 'fa-box-archive')}<span>${m.retired ? 'Bring back' : 'Retire'}</span></button>
            <button type="button" class="chr-btn chr-danger" data-mem-op="del">${icon('fa-trash')}<span>Delete</span></button>
        </div>`;
}

// ───────────────────────────── Journal ─────────────────────────────

/** The calendar day of a written time ("Friday, December 13, 2024"), as a comparable number, or null. */
function dayKey(when) { const t = C.storyMinutes(when); return t == null ? null : Math.floor(t / 1440); }
function dayLabel(key, when, nowKey) {
    const d = nowKey == null || key == null ? null : nowKey - key;
    const date = String(when).match(/^(?:[A-Za-z]+,\s*)?[A-Za-z]+\.?\s+\d{1,2}(?:,\s*\d{4})?/)?.[0] || when;
    return { title: d === 0 ? 'Today' : d === 1 ? 'Yesterday' : d === -1 ? 'Tomorrow' : date.replace(/,\s*\d{4}$/, ''), sub: d === 0 || d === 1 || d === -1 ? date : (relWords(C.storyMinutes(when) == null ? when : (key * 1440 + 720)) || '') };
}

function journalView(st) {
    const now = app.storyNow(), nowKey = dayKey(now), float = isWin();
    const open = sortedOpen(st);
    const pend = open.slice(0, float ? 3 : 4).map((t) => {
        const r = t.due ? relWords(C.whenAt(t, 'due', 'dueAt')) : '';
        const soon = r && (r === 'tomorrow' || r.includes('hour') || r.includes('minute') || r.endsWith('ago'));
        return `<div class="chr-pend ${soon ? 'is-soon' : ''}"><span class="chr-pend-due">${t.due ? `${esc(r ? r[0].toUpperCase() + r.slice(1) : '')}${clock(t.due) ? ` · ${esc(clock(t.due))}` : ''}` : 'Open'}</span><span class="chr-pend-title">${esc(t.title)}</span><span class="chr-pend-note">${esc(C.current(t))}</span></div>`;
    }).join('');
    // the story's entries: scenes and turning points, newest first; memories hang off the scene they happened in
    const entries = [
        ...st.scenes.map((s) => ({ kind: 'scene', when: s.from, t: C.whenAt(s, 'from', 'fromAt'), s })),
        ...C.visibleTimeline(st).map((e) => ({ kind: 'event', when: e.when, t: C.whenAt(e), e })),
    ].sort((a, b) => (b.t ?? -Infinity) - (a.t ?? -Infinity));
    const mems = C.activeMemories(st).filter((m) => m.type !== 'relationship');
    const inScene = (s) => {
        const a = C.whenAt(s, 'from', 'fromAt'), b = C.whenAt(s, 'to', 'toAt') ?? a;
        // a scene from this chapter: memories whose source message is one of the scene's (message numbers repeat across chapters)
        if (Array.isArray(s.keys) && s.keys.length && !s.settled) { const ks = new Set(s.keys); return mems.filter((m) => m.v.some((x) => x.k && ks.has(x.k))); }
        if (a == null) return [];
        return mems.filter((m) => { const t = C.whenAt(m); return t != null && t >= a - 5 && t <= b + 5; });
    };
    let lastKey, html = '';
    const nowInfo = app.info().filter((x) => x.time).pop();
    const nowPlace = app.info().filter((x) => x.place).pop()?.place || '';
    html += `<div class="chr-day"><span class="chr-day-title">Now</span><span class="chr-muted">${esc(now || 'no tracker time yet')}${nowPlace ? ` · ${esc(nowPlace)}` : ''}</span></div>
        <div class="chr-entry is-now"><span class="chr-time">${esc(clock(now))}</span><span class="chr-spine"><span class="chr-node is-now"></span></span><div class="chr-entry-body"><span class="chr-entry-kind">In progress</span><span class="chr-muted">The current scene. Its history is written when it ends.</span></div></div>`;
    let lastOff = nowInfo?.off ?? null;
    for (const x of entries) {
        // a time-zone change between this entry and the newer one above it: say so, so "7:50 PM" above "10:25 PM" makes sense
        const local = C.storyMinutes(x.when), off = x.t != null && local != null ? Math.round((x.t - local) / 30) * 30 : null;
        if (off != null && lastOff != null && off !== lastOff) {
            const h = Math.abs(lastOff - off) / 60;
            html += `<div class="chr-zone">${icon('fa-earth-americas')}<span>Time-zone change: clocks above this line are ${h % 1 ? h.toFixed(1) : h} hour${h === 1 ? '' : 's'} ${lastOff > off ? 'behind' : 'ahead of'} the ones below</span></div>`;
        }
        if (off != null) lastOff = off;
        const k = x.t == null ? 'undated' : (dayKey(x.when) ?? Math.floor(x.t / 1440));
        if (k !== lastKey) {
            const l = k === 'undated' ? { title: 'Undated', sub: '' } : dayLabel(k, x.when, nowKey);
            html += `<div class="chr-day"><span class="chr-day-title">${esc(l.title)}</span><span class="chr-muted">${esc(l.sub)}</span></div>`;
            lastKey = k;
        }
        if (x.kind === 'scene') {
            const chips = inScene(x.s).slice(0, 5);
            html += `<div class="chr-entry"><span class="chr-time">${esc(clock(x.s.from))}</span><span class="chr-spine"><span class="chr-node"></span></span><div class="chr-entry-body">
                <span class="chr-entry-kind">Scene · ${esc(x.s.title)}${x.s.where ? ` · ${esc(x.s.where)}` : ''}</span>
                <span class="chr-entry-text">${esc(x.s.text)}</span>
                ${chips.length ? `<span class="chr-chips">${chips.map((m) => `<button type="button" class="chr-chip is-mini" style="--tone: ${TONE(m.type)}" data-mem="${m.id}" title="${esc(C.current(m))}"><span class="chr-dot"></span>${esc(chipLabel(m))}</button>`).join('')}</span>` : ''}
            </div></div>`;
        } else {
            html += `<div class="chr-entry is-turn"><span class="chr-time">${esc(clock(x.e.when))}</span><span class="chr-spine"><span class="chr-node is-turn"></span></span><div class="chr-entry-body"><span class="chr-entry-kind is-turn">Turning point</span><span class="chr-entry-text is-turn">${esc(x.e.event)}</span></div></div>`;
        }
    }
    if (!entries.length) html += '<div class="chr-empty-sm">No scenes or turning points yet. They appear as the story is read.</div>';
    const index = float ? '' : `<aside class="chr-index chr-scroll">${['person', 'group', 'place', 'object'].map((type) => {
        const items = C.activeMemories(st).filter((m) => m.type === type).slice(-10).reverse();
        if (!items.length) return '';
        return `<div class="chr-index-group"><span class="chr-section">${{ person: 'People', group: 'Organizations', place: 'Places', object: 'Objects' }[type]}</span>${items.map((m) => `<button type="button" class="chr-index-item" data-mem="${m.id}" style="--tone: ${TONE(type)}"><span class="chr-dot"></span><b>${esc(chipLabel(m))}</b><span class="chr-faint">${esc(C.current(m))}</span></button>`).join('')}</div>`;
    }).join('') || '<span class="chr-faint chr-small">People, organizations, places and objects appear here as they are recorded.</span>'}</aside>`;
    return `${float ? '' : `<div class="chr-journal-head"><h2>${esc(dayLabel(nowKey, now, nowKey).sub || 'Journal')}</h2><span class="chr-muted">${esc(clock(now))}${nowPlace ? ` · ${esc(nowPlace)}` : ''}</span></div>`}
        ${open.length ? `<div class="chr-pending"><span class="chr-pending-label">Pending</span>${pend}${open.length > (float ? 3 : 4) ? `<button type="button" class="chr-pend chr-pend-more" data-section="threads">+${open.length - (float ? 3 : 4)} more</button>` : ''}</div>` : ''}
        <div class="chr-journal"><div class="chr-scroll chr-pad"><div class="chr-journal-col">${html}</div></div>${index}</div>`;
}
/** A recalled memory or bundle as a chip; a bundle opens it in the list. */
const unitChip = ({ b, m, ms }) => (b
    ? `<button type="button" class="chr-chip is-mini" style="--tone: var(--chr-t-fact)" data-bundle="${b.id}" data-op="show" title="${esc(ms.map(C.current).join('\n'))}">${icon('fa-layer-group')} ${esc(b.title)} <small>${ms.length}</small></button>`
    : `<button type="button" class="chr-chip is-mini" style="--tone: ${TONE(m.type)}" data-mem="${m.id}" title="${esc(C.current(m))}"><span class="chr-dot"></span>${esc(chipLabel(m))}</button>`);
const chipLabel = (m) => { const n = thingLabel(m); if (n) return n; const t = C.current(m); return t.length > 34 ? `${t.slice(0, 32)}…` : t; };

// ───────────────────────────── Cast ─────────────────────────────

function castView(st) {
    const float = isWin();
    const act = C.activeMemories(st);
    const rels = act.filter((m) => m.type === 'relationship' && (m.about || []).length >= 2);
    const people = peopleOf(st).map(([n]) => n).filter((n) => act.some((m) => m.type !== 'place' && m.type !== 'object' && m.type !== 'group' && (m.about || []).includes(n)));
    const bonds = rels.map((m) => `<button type="button" class="chr-bond" data-mem="${m.id}"><span class="chr-pair"><span class="chr-avatar" style="background: ${personColor(m.about[0])}">${esc(initial(m.about[0]))}</span><span class="chr-avatar" style="background: ${personColor(m.about[1])}">${esc(initial(m.about[1]))}</span></span><span class="chr-bond-text"><b>${esc(m.about.join(' & '))}</b><span>${esc(C.current(m))}</span></span></button>`).join('');
    const group = (label, type, items) => (items.length ? `<span class="chr-col-label" style="--tone: ${TONE(type)}">${label}</span>${items.slice(0, 4).map((m) => `<div class="chr-tile" draggable="true" data-drag="${m.id}" data-mem="${m.id}" style="--tone: ${TONE(type)}">${esc(C.current(m))}<span class="chr-meta">${m.when ? `${esc(shortDate(m.when))}${rel(C.whenAt(m))}` : ''}</span></div>`).join('')}${items.length > 4 ? `<button type="button" class="chr-link" data-person-type="${type}">+${items.length - 4} more</button>` : ''}` : '');
    const column = (name) => {
        const mine = act.filter((m) => (m.about || []).includes(name) && m.type !== 'relationship');
        const small = mine.filter((m) => m.type === 'object' || m.type === 'place' || m.type === 'group').map((m) => chipLabel(m));
        return `<section class="chr-col" data-drop="${esc(name)}">
            <div class="chr-col-head"><span class="chr-avatar chr-lg" style="background: ${personColor(name)}">${esc(initial(name))}</span><button type="button" class="chr-col-name" data-person="${esc(name)}">${esc(name)}</button><div class="chr-grow"></div><small class="chr-faint">${mine.length}</small></div>
            ${group('Promises', 'promise', mine.filter((m) => m.type === 'promise'))}
            ${group('Facts', 'fact', mine.filter((m) => m.type === 'fact'))}
            ${group('Moments', 'event', mine.filter((m) => m.type === 'event'))}
            ${group('People around them', 'person', mine.filter((m) => m.type === 'person'))}
            ${small.length ? `<span class="chr-col-label">Small details</span><div class="chr-chips">${small.slice(0, 8).map((s) => `<span class="chr-chip is-mini is-static">${esc(s)}</span>`).join('')}</div>` : ''}
        </section>`;
    };
    const world = () => {
        const items = act.filter((m) => m.type === 'place' || m.type === 'object' || m.type === 'group');
        if (!items.length) return '';
        return `<section class="chr-col is-world"><div class="chr-col-head"><span class="chr-avatar chr-lg" style="background: var(--chr-t-place)">${icon('fa-earth-americas')}</span><span class="chr-col-name">World</span><div class="chr-grow"></div><small class="chr-faint">${items.length}</small></div>
            ${group('Organizations', 'group', items.filter((m) => m.type === 'group'))}${group('Places', 'place', items.filter((m) => m.type === 'place'))}${group('Objects', 'object', items.filter((m) => m.type === 'object'))}</section>`;
    };
    if (float) {
        const who = ui.castPerson && people.includes(ui.castPerson) ? ui.castPerson : people[0];
        return `${bonds ? `<div class="chr-bonds is-stack">${bonds}</div>` : ''}
            <div class="chr-subnav chr-scroll-x">${people.slice(0, 12).map((n) => `<button type="button" class="${n === who ? 'on' : ''}" data-cast="${esc(n)}"><span class="chr-avatar" style="background: ${personColor(n)}">${esc(initial(n))}</span><span>${esc(n)}</span></button>`).join('')}${act.some((m) => m.type === 'place' || m.type === 'object' || m.type === 'group') ? `<button type="button" class="${ui.castPerson === '__world' ? 'on' : ''}" data-cast="__world">${icon('fa-earth-americas')}<span>World</span></button>` : ''}</div>
            <div class="chr-scroll chr-pad">${ui.castPerson === '__world' ? world() : who ? column(who) : '<div class="chr-empty-sm">No people recorded yet.</div>'}</div>`;
    }
    return `${bonds ? `<div class="chr-bonds">${bonds}</div>` : ''}
        <div class="chr-hint-row"><span class="chr-faint">${icon('fa-hand-pointer')} Drag a card onto another person to re-file it. Click a name for everything about them.</span></div>
        <div class="chr-cols chr-scroll">${people.slice(0, 8).map(column).join('')}${world()}${people.length ? '' : '<div class="chr-empty-sm">No people recorded yet.</div>'}</div>`;
}

// ───────────────────────────── Now (window) ─────────────────────────────

function nowView(st) {
    if (isDock()) return '<div class="chr-scroll chr-docknow" data-dockbody></div><footer class="chr-foot chr-dockfoot" data-dockfoot></footer>';
    const now = app.storyNow();
    const open = sortedOpen(st).slice(0, 4);
    const fresh = recentChanges(st, 60).slice(0, 6);
    const recalled = C.pickUnits(st, app.recentText(), app.cfg().recallMax, undefined, new Set(C.carriedPicks(st, app.carryNow())));
    const freshRow = (x) => {
        if (x.m) return `<div class="chr-card is-static" style="--tone: ${TONE(x.m.type)}"><span class="chr-card-text">${esc(C.current(x.m))}</span><span class="chr-meta"><b class="chr-type">${C.TYPE_LABEL[x.m.type]}</b><span>${x.kind === 'new' ? 'new' : 'updated'}${Number.isFinite(x.m.msg) ? ` · #${x.m.msg}` : ''}</span><span>${ago(x.at)}</span><div class="chr-grow"></div><button type="button" class="chr-link" data-mem="${x.m.id}">Edit</button><button type="button" class="chr-link" data-undo="${x.m.id}" data-undo-kind="${x.kind}">Undo</button></span></div>`;
        if (x.t) return `<div class="chr-card is-static" style="--tone: var(--chr-t-promise)"><span class="chr-card-text">${esc(x.t.title)}${x.kind === 'resolved' && x.t.resolution ? `: ${esc(x.t.resolution)}` : ''}</span><span class="chr-meta"><b class="chr-type">Thread</b><span>${x.kind}</span><span>${ago(x.at)}</span></span></div>`;
        return `<div class="chr-card is-static" style="--tone: var(--chr-t-event)"><span class="chr-card-text">${esc(x.e.event)}</span><span class="chr-meta"><b class="chr-type">Timeline</b><span>${esc(clock(x.e.when) || shortDate(x.e.when))}</span><span>${ago(x.at)}</span></span></div>`;
    };
    return `<div class="chr-scroll chr-pad chr-now">
        <span class="chr-section">Coming up</span>
        ${open.length ? open.map((t) => { const r = t.due ? relWords(C.whenAt(t, 'due', 'dueAt')) : ''; return `<div class="chr-due-row"><span class="chr-due-when ${r && (r === 'tomorrow' || r.includes('hour') || r.includes('minute') || r.endsWith('ago')) ? 'is-soon' : ''}">${t.due ? esc(r || shortDate(t.due)) : 'Open'}</span><span class="chr-due-title">${esc(t.title)}</span><button type="button" class="chr-icon-btn chr-sm" data-thread="${t.id}" data-op="toggle" aria-label="Mark resolved" title="Mark resolved">${icon('fa-check')}</button></div>`; }).join('') : '<div class="chr-faint chr-small">Nothing pending.</div>'}
        <span class="chr-section">Just recorded · last hour</span>
        ${fresh.length ? fresh.map(freshRow).join('') : '<div class="chr-faint chr-small">Nothing in the last hour.</div>'}
        <span class="chr-section">Recalled for the next reply</span>
        <div class="chr-recalled">${recalled.length ? recalled.map(unitChip).join('') : '<span class="chr-faint chr-small">Nothing mentioned in the last few messages matches a small memory.</span>'}</div>
    </div>
    <footer class="chr-foot"><span class="chr-faint">${esc(shortDate(now) || 'No tracker time')}</span><div class="chr-grow"></div><button type="button" class="chr-btn chr-sm" data-act="addm">${icon('fa-plus')}<span>Memory</span></button></footer>`;
}

// ───────────────────────────── editing ─────────────────────────────

async function textPopup(title, value, rows = 4) {
    const r = await app.ctx().Popup.show.input(title, '', value, { rows });
    return r == null ? null : String(r).trim();
}

async function memoryForm(m = null) {
    const c = app.ctx(), st = app.getState();
    const html = `<div class="chr-form">
        <label>Type<select class="text_pole" id="chr_f_type">${C.TYPES.map((t) => `<option value="${t}" ${m?.type === t ? 'selected' : ''}>${C.TYPE_LABEL[t]}</option>`).join('')}</select></label>
        <label>About (names, comma-separated)<input class="text_pole" id="chr_f_about" value="${esc((m?.about || (ui.person ? [ui.person] : [])).join(', '))}"></label>
        <label>Memory<textarea class="text_pole" id="chr_f_text" rows="4">${esc(m ? C.current(m) : '')}</textarea></label>
        <label>Keywords that bring it back (comma-separated)<input class="text_pole" id="chr_f_keys" value="${esc((m?.keys || []).join(', '))}"></label>
        ${st?.bundles.length ? `<label>Bundle<select class="text_pole" id="chr_f_bundle"><option value="">None</option>${st.bundles.map((b) => `<option value="${b.id}" ${m?.bundle === b.id ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}</select></label>` : ''}
        <label>When<input class="text_pole" id="chr_f_when" value="${esc(m ? m.when || '' : app.storyNow() || '')}" placeholder="${WHEN_HINT}"><small class="chr-faint">${esc(WHEN_NOTE)}</small></label>
        <label>Known by (names, comma-separated)<input class="text_pole" id="chr_f_who" value="${esc(m ? whoList(m) : '')}"><small class="chr-faint">${esc(WHO_NOTE)}</small></label>
        <label>Importance<select class="text_pole" id="chr_f_imp">${[1, 2, 3].map((n) => `<option value="${n}" ${(m?.imp || 1) === n ? 'selected' : ''}>${['Small detail', 'Matters for a while', 'Shapes the story'][n - 1]}</option>`).join('')}</select></label>
    </div>`;
    let out = null;
    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        okButton: 'Save', cancelButton: 'Cancel',
        onClosing: (pp) => {
            if (pp.result !== c.POPUP_RESULT.AFFIRMATIVE) return true;
            const d = pp.dlg, val = (sel) => d.querySelector(sel)?.value ?? '';
            const split = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
            out = { type: val('#chr_f_type'), about: split(val('#chr_f_about')), text: String(val('#chr_f_text')).trim(), keys: split(val('#chr_f_keys')).slice(0, 6), imp: Number(val('#chr_f_imp')) || 1, who: val('#chr_f_who'), bundle: val('#chr_f_bundle'), when: String(val('#chr_f_when')).trim() };
            if (badWhen(out.when)) { toastr.warning(badWhen(out.when), 'Chronicle'); return false; }
            if (!out.text) { toastr.warning('The memory needs some text.', 'Chronicle'); return false; }
            return true;
        },
    });
    await p.show();
    return out;
}

/**
 * 1.8: one window for a thread, an event or a scene (as for memories), in place of a popup per field.
 * fields: [{ id, label, value, rows }] (rows 1 = one line). Returns { id: value } or null when cancelled.
 */
async function formPopup(title, fields, { need = null, ok = 'Save' } = {}) {
    const c = app.ctx();
    const html = `<div class="chr-form"><h3 class="chr-form-title">${esc(title)}</h3>${fields.map((f) => `<label>${esc(f.label)}${f.rows > 1
        ? `<textarea class="text_pole" data-f="${f.id}" rows="${f.rows}">${esc(f.value || '')}</textarea>`
        : `<input class="text_pole" data-f="${f.id}" value="${esc(f.value || '')}" placeholder="${esc(f.hint || '')}">`}${f.note ? `<small class="chr-faint">${esc(f.note)}</small>` : ''}</label>`).join('')}</div>`;
    let out = null;
    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        okButton: ok, cancelButton: 'Cancel',
        onClosing: (pp) => {
            if (pp.result !== c.POPUP_RESULT.AFFIRMATIVE) return true;
            const v = {};
            for (const f of fields) v[f.id] = String(pp.dlg.querySelector(`[data-f="${f.id}"]`)?.value ?? '').trim();
            if (need && !v[need]) { toastr.warning(`${fields.find((f) => f.id === need)?.label || 'That'} can't be empty.`, 'Chronicle'); return false; }
            out = v;
            return true;
        },
    });
    await p.show();
    return out;
}
const dueFields = (due) => ({ id: 'due', label: 'When is it due?', value: due || '', hint: 'Sunday, December 15, 2024, 10:00 PM', note: 'In-story date and time, the way the tracker writes it. Leave it empty for none.' });
const dueAtOf = (due) => { const w = C.storyMinutes(due); const off = (app.info().filter((x) => x.time).pop()?.off) || 0; return w == null ? null : w + off; };

// 1.13.2: an entry's in-story date, set by hand. A date that can't be read isn't taken.
const WHEN_HINT = 'Sunday, December 15, 2024, 9:24 PM';
const WHEN_NOTE = "In-story date and time. Left alone, it follows the tracker when you correct a date there; once you change it, yours stays. Empty it for none.";
const badWhen = (v) => { const t = String(v ?? '').trim(); return t && C.storyMinutes(t) == null ? `That isn't a date Chronicle can read. Write it like ${WHEN_HINT}.` : ''; };
/** @returns {boolean} whether it changed */
function setWhen(x, v, f = 'when', af = 'at') {
    const t = String(v ?? '').trim();
    if (t === (x[f] || '')) return false;
    const bad = badWhen(t);
    if (bad) { toastr.warning(bad, 'Chronicle'); return false; }
    const w = C.storyMinutes(t), inf = app.info().filter((y) => y.time);
    const src = inf.find((y) => y.key === (x.k ?? x.v?.[0]?.k)) || inf[inf.length - 1];
    x[f] = t; x.whenHand = true;
    if (w == null) delete x[af]; else x[af] = w + (src?.off || 0);
    return true;
}

// 1.11: who knows an entry, as an editable list. Left as it was, the automatic list stays; changed, yours counts; emptied, it goes back to automatic.
const WHO_NOTE = 'Filled in by itself from who was there and who was told. Change it to set it yourself; empty it to go back to automatic. "nobody" is a list too.';
const whoList = (x) => { const k = C.knowersOf(x, C.castOf(app.info())); return !k ? '' : k.length ? k.join(', ') : 'nobody'; };
function setWho(x, v, shown = whoList(x)) {
    const t = String(v ?? '').trim();
    if (t === shown) return false;
    if (!t) delete x.whoHand;
    else x.whoHand = /^(nobody|no one|none)$/i.test(t) ? [] : split(t);
    return true;
}
const whoChip = (x) => { if (!app.cfg().whoKnows) return ''; const k = C.knowersOf(x, C.castOf(app.info())); return k ? `<span title="Who was there for it or has been told${x.part?.length ? `. There for part of it: ${esc(x.part.join(', '))}` : ''}">${icon('fa-ear-listen')} ${esc(k.slice(0, 5).join(', ') || 'nobody')}${k.length > 5 ? ` +${k.length - 5}` : ''}${x.whoHand ? ' (set by you)' : ''}</span>` : ''; };
const done = () => { app.save(); app.changed(); };
const split = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

function onInput(e) {
    const s = e.target.closest('[data-search]');
    if (!s) return;
    ui.search = s.value;
    clearTimeout(ui.searchT);
    ui.searchT = setTimeout(() => {
        const caret = s.selectionStart;
        render();
        const el = ui.root.querySelector('[data-search]');
        if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch { /* ok */ } }
    }, 180);
}

function onChange(e) {
    const st = app.getState();
    if (!st) return;
    const ed = e.target.closest('[data-edit]');
    if (ed) {
        const m = st.memories.find((x) => x.id === ui.sel);
        if (!m) return;
        const k = ed.dataset.edit, v = ed.value;
        // 1.10.1: an editor left open elsewhere must not put back an older wording: only a real edit counts
        if (k === 'text') { const t = v.trim(); if (t && t !== C.current(m) && t !== String(ed.defaultValue || '').trim()) m.v.push({ text: t, k: null }); }
        else if (k === 'about') m.about = split(v);
        else if (k === 'keys') m.keys = split(v).slice(0, 6);
        else if (k === 'bundle') C.fileInto(st, v || null, [m.id]);
        else if (k === 'who') { setWho(m, v, String(ed.defaultValue || '').trim()); ed.defaultValue = v; }
        else if (k === 'when') { if (!setWhen(m, v)) ed.value = m.when || ''; const l = ui.root.querySelector('[data-whenline]'); if (l) l.innerHTML = whenLine(m); }
        else if (k === 'until') {
            const t = v.trim();
            if (!t) { delete m.until; delete m.untilAt; m.v[m.v.length - 1].cd = 1; }
            else if (t !== m.until && !C.setUntil(m, t)) { toastr.warning(badWhen(t) || 'Write a full date, like "Saturday, December 12, 2026".', 'Chronicle'); ed.value = m.until || ''; }
        }
        else if (k === 'imp') m.imp = Number(v) || 1;
        else if (k === 'type' && C.TYPES.includes(v)) m.type = v;
        m.updated = Date.now();
        ui.pending = true; // re-render once focus leaves the editor
        app.save(); app.changed({ quiet: true });
        if (k === 'type' && !C.canBundle(m)) delete m.bundle;
        if (k === 'type' || k === 'imp' || k === 'bundle') { ui.pending = false; render(); }
        return;
    }
    const own = e.target.closest('[data-own]');
    if (own) {
        const i = Number(own.closest('.chr-own').dataset.i);
        const c = app.cfg();
        c.ownership = app.ownership().map((r) => ({ ...r }));
        c.ownership[i][own.dataset.own] = own.value;
        app.saveCfg(); app.changed({ quiet: true });
    }
}

async function onClick(e) {
    const t = e.target;
    const more = t.closest('.chr-more');
    // a choice in the menu closes it, like a click anywhere else
    if (!more || t.closest('.chr-menu button')) ui.root.querySelectorAll('.chr-more[open]').forEach((d) => d.removeAttribute('open'));
    const st = app.getState();
    const q = (sel) => t.closest(sel);
    let el;
    if ((el = q('[data-view]'))) { setView(el.dataset.view); render(); return; }
    if ((el = q('[data-section]'))) { if (currentView() !== 'all') setView('all'); ui.section = el.dataset.section; if (ui.section !== 'memories') ui.person = ''; render(); return; }
    if ((el = q('[data-person]'))) { if (currentView() !== 'all') setView('all'); ui.section = 'memories'; ui.person = el.dataset.person; ui.filter = 'all'; render(); return; }
    if ((el = q('[data-person-type]'))) { const col = el.closest('[data-drop]'); if (currentView() !== 'all') setView('all'); ui.section = 'memories'; ui.person = col?.dataset.drop || ''; ui.filter = el.dataset.personType; render(); return; }
    if ((el = q('[data-filter]'))) { ui.filter = el.dataset.filter; render(); return; }
    if ((el = q('[data-cast]'))) { ui.castPerson = el.dataset.cast; render(); return; }
    if ((el = q('[data-pick]'))) {
        const m = st?.memories.find((x) => x.id === el.dataset.pick);
        if (!m || !ui.picking) return;
        if (!C.canBundle(m)) { toastr.info('Relationships and promises stay on their own: they are always in the prompt already.', 'Chronicle'); return; }
        if (!ui.picking.delete(m.id)) ui.picking.add(m.id);
        render();
        return;
    }
    if ((el = q('[data-bundle]'))) return bundleOp(st, el.dataset.bundle, el.dataset.op);
    if ((el = q('[data-mem]'))) {
        ui.sel = el.dataset.mem;
        if (compact()) { render(); ui.root.querySelector('.chr-sheet')?.scrollTo?.(0, 0); return; }
        if (currentView() !== 'all') { setView('all'); ui.section = 'memories'; const m = st?.memories.find((x) => x.id === ui.sel); if (m?.retired) ui.filter = 'retired'; }
        render();
        return;
    }
    if ((el = q('[data-arch-mem]'))) {
        const m = st ? app.unarchive('memories', el.dataset.archMem) : null;
        if (!m) return;
        ui.sel = m.id;
        app.changed({ quiet: true });
        render();
        return;
    }
    if ((el = q('[data-shelf-mem]'))) {
        const m = st ? app.unshelve(el.dataset.shelfMem) : null;
        if (!m) return;
        ui.sel = m.id;
        ui.filter = 'all';
        toastr.success('Back in the active list.', 'Chronicle');
        app.changed({ quiet: true });
        render();
        return;
    }
    if ((el = q('[data-arch-thread]'))) {
        const th = st ? app.unarchive('threads', el.dataset.archThread) : null;
        if (!th) return;
        C.reopenThread(th);
        done();
        return;
    }
    if ((el = q('[data-dup]'))) return duplicate(st, el.dataset.dup);
    if ((el = q('[data-mem-op]'))) return memOp(st, el.dataset.memOp);
    if ((el = q('[data-thread]'))) return threadOp(st, el.dataset.thread, el.dataset.op);
    if ((el = q('[data-event]'))) return eventOp(st, el.dataset.event, el.dataset.op);
    if ((el = q('[data-scene]'))) return sceneOp(st, el.dataset.scene, el.dataset.op);
    if ((el = q('[data-undo]'))) return undo(st, el.dataset.undo, el.dataset.undoKind);
    if ((el = q('[data-own-del]'))) { const c = app.cfg(); c.ownership = app.ownership().map((r) => ({ ...r })); c.ownership.splice(Number(el.dataset.ownDel), 1); app.saveCfg(); app.changed(); return; }
    if ((el = q('[data-act]'))) return act(el.dataset.act, st);
}

const words2 = (v) => split(v).slice(0, 6);
async function bundleOp(st, id, op) {
    const b = st?.bundles.find((x) => x.id === id);
    if (!b) return;
    if (op === 'fold') { if (!ui.openB.delete(id)) ui.openB.add(id); render(); return; }
    if (op === 'show') { ui.openB.add(id); setView('all'); Object.assign(ui, { section: 'memories', person: '', search: '', filter: 'all' }); render(); return; }
    if (op === 'pin') b.pin = !b.pin;
    else if (op === 'un') {
        const n = C.bundleParts(st, b).length;
        if (!(await app.ctx().Popup.show.confirm(`Unbundle "${esc(b.title)}"?`, `Its ${n} detail${n === 1 ? ' goes' : 's go'} back to being separate memories. Nothing is deleted.`))) return;
        C.unbundle(app.getState(), id);
    } else if (op === 'edit') {
        const f = await formPopup('Bundle', [{ id: 'title', label: 'Name', value: b.title }, { id: 'keys', label: 'Keywords that bring it back (comma-separated)', value: (b.keys || []).join(', '), note: 'New memories that use the name or a keyword of two or more words are filed here.' }], { need: 'title' });
        if (!f) return;
        Object.assign(b, { title: f.title, keys: words2(f.keys) });
    }
    b.updated = Date.now();
    done();
}
/** The picked memories become a bundle, or join one. */
async function makeBundle() {
    const st = app.getState(), c = app.ctx();
    const ids = [...(ui.picking || [])].filter((id) => C.canBundle(st?.memories.find((m) => m.id === id)));
    if (!ids.length) return;
    let out = null;
    const p = new c.Popup(`<div class="chr-form"><h3 class="chr-form-title">Bundle ${ids.length} ${ids.length === 1 ? 'memory' : 'memories'}</h3>
        ${st.bundles.length ? `<label>Put them in<select class="text_pole" data-f="into"><option value="">A new bundle</option>${st.bundles.map((b) => `<option value="${b.id}">${esc(b.title)}</option>`).join('')}</select></label>` : ''}
        <label>Name of the new bundle<input class="text_pole" data-f="title" placeholder="The marriage contract"></label>
        <label>Keywords that bring it back (comma-separated, optional)<input class="text_pole" data-f="keys" placeholder="marriage contract, marriage agreement"></label></div>`, c.POPUP_TYPE.CONFIRM, '', {
        okButton: 'Bundle', cancelButton: 'Cancel',
        onClosing: (pp) => {
            if (pp.result !== c.POPUP_RESULT.AFFIRMATIVE) return true;
            const v = (k) => String(pp.dlg.querySelector(`[data-f="${k}"]`)?.value ?? '').trim();
            if (!v('into') && !v('title')) { toastr.warning('Give the bundle a name.', 'Chronicle'); return false; }
            out = { into: v('into'), title: v('title'), keys: words2(v('keys')) };
            return true;
        },
    });
    await p.show();
    if (!out || !app.getState()) return;
    const s2 = app.getState();
    if (out.into) { C.fileInto(s2, out.into, ids); ui.openB.add(out.into); }
    else ui.openB.add(C.addBundle(s2, { title: out.title, keys: out.keys, ids }).id);
    ui.picking = null;
    done();
}
/** The reading model proposes bundles; you tick what's right and can rename each one. */
export async function suggest() {
    const st = app.getState(), c = app.ctx();
    if (!st) { toastr.info("Chronicle hasn't started in this chat.", 'Chronicle'); return; }
    const list = await app.suggestBundles();
    if (!list) return;
    if (!list.length) { toastr.info('It found nothing that clearly belongs together. You can still pick memories yourself.', 'Chronicle'); return; }
    const s1 = app.getState(), text = (id) => { const m = s1.memories.find((x) => x.id === id); return m ? C.current(m) : ''; };
    const html = `<div class="chr-form"><h3 class="chr-form-title">Memories that seem to belong together</h3><small class="chr-faint">Untick what doesn't fit. Nothing is reworded, and you can unbundle later.</small>
        ${list.map((g, i) => `<fieldset class="chr-sugg" data-g="${i}"><label class="checkbox_label"><input type="checkbox" data-on checked><span>${g.into ? `Add to <b>${esc(g.title)}</b>` : 'New bundle'}</span></label>
            ${g.into ? '' : `<input class="text_pole" data-title value="${esc(g.title)}" aria-label="Name">`}
            ${g.ids.map((id) => { const rep = g.repeats.find((x) => x.drop === id); return `<label class="checkbox_label"><input type="checkbox" data-id="${id}" checked><span>${esc(text(id))}</span></label>${rep ? `<label class="checkbox_label chr-sugg-rep"><input type="checkbox" data-rep="${id}" checked><span>Same as "${esc(text(rep.keep))}": keep only that one</span></label>` : ''}`; }).join('')}</fieldset>`).join('')}</div>`;
    let picks = null;
    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        okButton: 'Bundle', cancelButton: 'Cancel', wide: true, allowVerticalScrolling: true,
        onClosing: (pp) => {
            if (pp.result !== c.POPUP_RESULT.AFFIRMATIVE) return true;
            picks = [...pp.dlg.querySelectorAll('[data-g]')].filter((el) => el.querySelector('[data-on]').checked).map((el) => {
                const g = list[Number(el.dataset.g)], on = (sel) => [...el.querySelectorAll(sel)].filter((x) => x.checked);
                const ids = on('[data-id]').map((x) => x.dataset.id), reps = on('[data-rep]').map((x) => x.dataset.rep);
                return { ...g, title: String(el.querySelector('[data-title]')?.value ?? g.title).trim() || g.title, ids, repeats: g.repeats.filter((x) => reps.includes(x.drop) && ids.includes(x.drop) && (ids.includes(x.keep) || !g.ids.includes(x.keep))) };
            }).filter((g) => g.ids.length);
            return true;
        },
    });
    await p.show();
    const s2 = app.getState();
    if (!picks?.length || s2 !== s1) return;
    let n = 0;
    for (const g of picks) {
        const id = g.into && s2.bundles.some((b) => b.id === g.into) ? g.into : C.addBundle(s2, { title: g.title, keys: g.keys })?.id;
        if (!id) continue;
        n += C.fileInto(s2, id, g.ids);
        for (const x of g.repeats) C.foldRepeat(s2, x.keep, x.drop);
    }
    ui.picking = null;
    done();
    toastr.success(`Filed ${n} memories in ${picks.length} bundle${picks.length === 1 ? '' : 's'}.`, 'Chronicle');
}

async function editMemoryPopup(m) {
    const shown = C.current(m), knew = whoList(m);
    const f = await memoryForm(m);
    if (!f) return;
    setWho(m, f.who, knew);
    setWhen(m, f.when);
    if (m.retired !== true) C.fileInto(app.getState(), C.canBundle({ type: f.type }) ? f.bundle || null : null, [m.id]);
    Object.assign(m, { type: f.type, about: f.about, keys: f.keys, imp: f.imp, updated: Date.now() });
    if (f.text !== C.current(m) && f.text !== shown) m.v.push({ text: f.text, k: null });
    done();
}

/** 1.12.1: a copy of a memory, opened for editing. It's yours: not tied to a message, so an edit or swipe there leaves it alone. */
function duplicate(st, id) {
    const m = st?.memories.find((x) => x.id === id);
    if (!m) return;
    const copy = C.duplicateMemory(st, m);
    Object.assign(ui, { sel: copy.id, picking: null });
    if (copy.bundle) ui.openB.add(copy.bundle);
    // where the editor can be seen
    if (!compact() && currentView() !== 'all') setView('all');
    if (!compact()) ui.section = 'memories';
    if (ui.filter === 'retired' || ui.filter === 'shelf') ui.filter = 'all';
    done();
    render();
    const box = ui.root?.querySelector('[data-edit="text"]');
    if (box) { box.focus(); box.setSelectionRange?.(box.value.length, box.value.length); }
    toastr.info('Copied. Change what should be different: Tidy merges copies that stay the same.', 'Chronicle');
}

async function memOp(st, op) {
    const m = st?.memories.find((x) => x.id === ui.sel);
    if (!m) return;
    if (op === 'dup') return duplicate(st, m.id);
    if (op === 'pin') m.pin = !m.pin;
    else if (op === 'retire') { m.retired = !m.retired; if (!m.retired) { delete m.tidied; delete m.mergedInto; delete m.done; delete m.doneK; if (m.expired) { delete m.expired; delete m.until; delete m.untilAt; m.v[m.v.length - 1].cd = 1; } } }
    else if (op === 'del') {
        if (!(await app.ctx().Popup.show.confirm('Delete this memory?', 'It will be gone for good. (Retire keeps it out of the prompt but lets you bring it back.)'))) return;
        st.memories.splice(st.memories.indexOf(m), 1);
        ui.sel = null;
    }
    m.updated = Date.now();
    done();
}

async function undo(st, id, kind) {
    const m = st?.memories.find((x) => x.id === id);
    if (!m) return;
    if (kind === 'new') st.memories.splice(st.memories.indexOf(m), 1);
    else if (m.v.length > 1) { m.v.pop(); m.updated = 0; }
    toastr.info(kind === 'new' ? 'Removed.' : 'Back to the previous version.', 'Chronicle');
    done();
}

async function threadOp(st, id, op) {
    const th = st?.threads.find((x) => x.id === id);
    if (!th) return;
    if (op === 'del') { if (!(await app.ctx().Popup.show.confirm('Delete this thread?', 'It will be gone for good.'))) return; st.threads.splice(st.threads.indexOf(th), 1); }
    else if (op === 'toggle') {
        if (th.status === 'open') {
            const res = await textPopup('How did it resolve?', '', 3);
            if (res == null) return;
            Object.assign(th, { status: 'closed', resolution: res, closed: app.storyNow(), closeK: null, updated: Date.now() });
            delete th.keep;
        } else C.reopenThread(th);
    } else if (op === 'edit') {
        const f = await formPopup('Thread', [
            { id: 'title', label: 'Name', value: th.title },
            { id: 'text', label: th.status === 'open' ? "What's pending" : 'What it was', value: C.current(th), rows: 4 },
            dueFields(th.due),
            { id: 'who', label: 'Known by', value: whoList(th), hint: 'Loki, Cass', note: WHO_NOTE },
            ...(th.status === 'closed' ? [{ id: 'res', label: 'How it resolved', value: th.resolution || '', rows: 2 }] : []),
        ], { need: 'title' });
        if (!f) return;
        setWho(th, f.who);
        th.title = f.title || th.title;
        if (f.due !== (th.due || '')) { th.due = f.due; th.dueAt = f.due ? dueAtOf(f.due) : null; th.dueHand = !!f.due; }
        if (f.text && f.text !== C.current(th)) th.v.push({ text: f.text, k: null });
        if (th.status === 'closed' && f.res != null) th.resolution = f.res;
    }
    th.updated = Date.now();
    done();
}

async function eventOp(st, id, op) {
    const ev = st?.timeline.find((x) => x.id === id);
    if (!ev) return;
    if (op === 'del') { if (!(await app.ctx().Popup.show.confirm('Delete this event?', 'It will be gone for good. (Hide keeps it out of the prompt but lets you show it again.)'))) return; st.timeline.splice(st.timeline.indexOf(ev), 1); }
    else if (op === 'hide') ev.hidden = !ev.hidden;
    else if (op === 'edit') {
        const f = await formPopup('Timeline event', [
            { id: 'event', label: 'What happened', value: ev.event, rows: 3 },
            { id: 'when', label: 'When', value: ev.when, hint: 'Sunday, December 15, 2024, 9:24 PM', note: 'In-story date and time.' },
            { id: 'who', label: 'Known by', value: whoList(ev), hint: 'Loki, Cass', note: WHO_NOTE },
        ], { need: 'event' });
        if (!f) return;
        setWho(ev, f.who);
        setWhen(ev, f.when);
        // your wording stays as it is; a changed date alone keeps the entry tied to its message, so it can still get its details
        if (f.event !== ev.event) Object.assign(ev, { event: f.event, k: null, hand: true });
        st.timeline = C.sortTimeline(st.timeline);
    }
    done();
}

async function sceneOp(st, id, op) {
    const s = st?.scenes.find((x) => x.id === id);
    if (!s) return;
    if (op === 'del') { if (!(await app.ctx().Popup.show.confirm('Delete this scene history?', 'It will be written again once the scene is read.'))) return; st.scenes.splice(st.scenes.indexOf(s), 1); }
    else if (op === 'edit') {
        const f = await formPopup('Scene history', [
            { id: 'title', label: 'Title', value: s.title },
            { id: 'where', label: 'Where', value: s.where || '' },
            { id: 'from', label: 'From', value: s.from || '', hint: WHEN_HINT },
            { id: 'to', label: 'To', value: s.to || '', hint: WHEN_HINT, note: WHEN_NOTE },
            { id: 'text', label: 'What happened', value: s.text, rows: 7 },
            { id: 'who', label: 'Known by', value: whoList(s), hint: 'Loki, Cass', note: WHO_NOTE },
        ], { need: 'text' });
        if (!f) return;
        setWho(s, f.who);
        setWhen(s, f.from, 'from', 'fromAt'); setWhen(s, f.to, 'to', 'toAt');
        Object.assign(s, { title: f.title || s.title, where: f.where, text: f.text, settled: true });
    }
    done();
}

async function act(a, st) {
    const c = app.ctx();
    if (a === 'close') return close();
    if (a === 'minimize') return minimize();
    if (a === 'mode-float' || a === 'mode-full' || a === 'mode-dock') { const c = uiCfg(); c.prevMode = a === 'mode-full' && c.mode !== 'full' ? c.mode : null; c.mode = a.slice(5); c.dockOpen = c.mode === 'dock'; ui.view = null; if (compact()) ui.sel = null; app.saveCfg(); applyMode(); render(); return; }
    if (a === 'unselect') { ui.sel = null; render(); return; }
    if (a === 'morepeople') { ui.morePeople = !ui.morePeople; render(); return; }
    if (a === 'showhidden') { ui.showHidden = !ui.showHidden; render(); return; }
    if (a === 'unhideall') {
        const n = st ? st.timeline.filter((e) => e.hidden).length : 0;
        if (!n || !(await app.ctx().Popup.show.confirm(`Bring back ${n} hidden timeline entries?`, 'They go back on the timeline and into the story block. Tidy can merge the duplicates again.'))) return;
        for (const e of st.timeline) if (e.hidden) { e.hidden = false; delete e.tidied; }
        done(); return;
    }
    if (a === 'owners') { setView('all'); ui.section = 'owners'; render(); return; }
    if (a === 'run') return app.run();
    if (a === 'stop') return app.stop();
    if (a === 'tidy') return app.tidyAll();
    if (a === 'readall') return app.readWholeChat();
    if (a === 'pickb') { ui.picking = new Set(); render(); return; }
    if (a === 'pickoff') { ui.picking = null; render(); return; }
    if (a === 'makeb') return makeBundle();
    if (a === 'suggestb') return suggest();
    if (a === 'whoall') return app.checkWhoAll();
    if (a === 'ends') return app.checkEndsNow();
    if (a === 'nextch') return app.chapters.openNext();
    if (a === 'prevch') return app.chapters.goTo('prev');
    if (a === 'fwdch') return app.chapters.goTo('next');
    if (a === 'sumch') return app.chapters.summarizeEarlier();
    if (a === 'leaks') return app.checkLeaksNow();
    if (a === 'clear') return app.clearMemory();
    if (a === 'restore') return app.restoreCleared();
    if (a === 'readearlier') return app.readEarlierChapters();
    if (a === 'start') { await app.start(); return; }
    if (a === 'scene') return app.newScene();
    if (a === 'importbook') { if (st) { await app.importBook(st); done(); } return; }
    if (a === 'preview') {
        const story = st ? app.storyText(st) : '', recall = st ? app.recallText(st) : '', who = st ? app.whoText(st) : '';
        await c.Popup.show.text('What the story model sees', `<div class="chr-preview"><h4>Story memory</h4><pre>${esc(story || '(empty)')}</pre><h4>Recalled details</h4><pre>${esc(recall || '(nothing mentioned right now)')}</pre>${who ? `<h4>Who knows what</h4><pre>${esc(who)}</pre><h4>The reminder at the end</h4><pre>${esc(app.reminderText() || '(off)')}</pre>${app.sceneNoteText() ? `<h4>Notes placed in the chat</h4><pre>${esc(app.sceneNoteText())}</pre>` : ''}` : ''}</div>`, { wide: true, large: true });
        return;
    }
    if (a === 'addown' || a === 'resetown') {
        const cfg = app.cfg();
        cfg.ownership = a === 'resetown' ? null : [...app.ownership().map((r) => ({ ...r })), { topic: 'New topic', owner: 'chronicle' }];
        app.saveCfg(); app.changed();
        return;
    }
    if (!st) return;
    if (a === 'addm') {
        const f = await memoryForm();
        if (!f) return;
        const s2 = app.getState();
        const m = { id: `m${s2.nextId.m++}`, origin: 'manual', type: f.type, about: f.about, keys: f.keys, imp: f.imp, when: app.storyNow(), at: app.storyNowAt(), msg: null, v: [{ text: f.text, k: null }], created: Date.now(), updated: Date.now() };
        setWho(m, f.who, '');
        setWhen(m, f.when);
        s2.memories.push(m);
        if (f.bundle) C.fileInto(s2, f.bundle, [m.id]);
        ui.sel = compact() ? null : m.id;
        done();
    } else if (a === 'addt') {
        const f = await formPopup('New thread', [{ id: 'title', label: 'Name', value: '' }, { id: 'text', label: "What's pending", value: '', rows: 4 }, dueFields('')], { need: 'title', ok: 'Add' });
        if (!f) return;
        const s2 = app.getState();
        s2.threads.push({ id: `t${s2.nextId.t++}`, origin: 'manual', title: f.title, status: 'open', opened: app.storyNow(), due: f.due, dueAt: f.due ? dueAtOf(f.due) : null, v: [{ text: f.text || f.title, k: null }], created: Date.now(), updated: Date.now() });
        done();
    } else if (a === 'adde') {
        const now = app.storyNow();
        const f = await formPopup('New timeline event', [{ id: 'event', label: 'What happened', value: '', rows: 3 }, { id: 'when', label: 'When', value: now, note: 'In-story date and time.' }], { need: 'event', ok: 'Add' });
        if (!f) return;
        C.addEvent(app.getState(), { event: f.event, when: f.when, origin: 'manual', k: null, at: f.when === now ? app.storyNowAt() : null });
        done();
    }
}

// dragging a card onto another person (Cast)
document.addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.chr-ws [data-drag]');
    if (!card) return;
    e.dataTransfer.setData('text/chronicle', card.dataset.drag);
    e.dataTransfer.setData('text/chronicle-from', card.closest('[data-drop]')?.dataset.drop || '');
    e.dataTransfer.effectAllowed = 'move';
});
document.addEventListener('dragover', (e) => {
    const col = e.target.closest?.('.chr-ws [data-drop]');
    if (!col || !e.dataTransfer.types.includes('text/chronicle')) return;
    e.preventDefault();
    col.classList.add('is-drop');
});
document.addEventListener('dragleave', (e) => { e.target.closest?.('.chr-ws [data-drop]')?.classList.remove('is-drop'); });
document.addEventListener('drop', (e) => {
    const col = e.target.closest?.('.chr-ws [data-drop]');
    if (!col) return;
    const id = e.dataTransfer.getData('text/chronicle'), from = e.dataTransfer.getData('text/chronicle-from'), to = col.dataset.drop;
    col.classList.remove('is-drop');
    if (!id || !to || from === to) return;
    e.preventDefault();
    const m = app.getState()?.memories.find((x) => x.id === id);
    if (!m) return;
    m.about = [...new Set([...(m.about || []).filter((a) => a !== from), to])];
    m.updated = Date.now();
    toastr.info(`Moved to ${to}.`, 'Chronicle');
    done();
});

// ───────────────────────────── the story column (Tracker Styles' Story column) ─────────────────────────────
// Tracker Styles draws the scene and the cast; Chronicle draws its part under them and keeps it current:
// coming up, what's in play for the next reply, what was just recorded, the timeline, and a quick-add bar.

const col = { body: null, foot: null, now: '', edit: null };
// 1.6.2: the same sections in Chronicle's own column beside the chat (with the recalled details as chips)
const dockCol = { body: null, foot: null, now: '', edit: null, dock: true };
const dockOpen = () => { const c = uiCfg(); c.dockSec = Object.assign({ up: true, play: true, fresh: true, recall: true, line: true }, c.dockSec); return c.dockSec; };
const colOpen = () => { const c = uiCfg(); c.col = Object.assign({ up: true, play: true, fresh: false, line: false }, c.col); return c.col; };
const colNowAt = (c = col) => { const n = c.now ? app.clockOf(c.now) : null; return n ?? app.storyNowAt(); };
const colRel = (w, c = col) => { const now = colNowAt(c); return now == null || w == null ? '' : C.relativeTime(w, now); };

/** Draws Chronicle's part of the column into `body` (sections) and `foot` (quick add). True when drawn. */
export function mountColumn({ body = null, foot = null, now = '' } = {}) {
    if (!app || !body) return false;
    col.body = body; col.foot = foot; col.now = now;
    body.classList.add('chr-colpart');
    foot?.classList.add('chr-colpart', 'chr-colfoot');
    bindColumn(body); if (foot) bindColumn(foot);
    renderColumn();
    return true;
}
/** Redraws the column when Chronicle changes (not while you're typing in it). */
function refreshColumn() {
    if (!col.body?.isConnected) return;
    const a = document.activeElement;
    if (a && (col.body.contains(a) || col.foot?.contains(a)) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    renderColumn();
}

function renderColumn(c = col) {
    const st = app.hasChat() ? app.getState() : null;
    if (!st) {
        c.body.innerHTML = `<div class="chr-col-empty"><span>${icon('fa-book-open')} Chronicle isn't keeping this chat yet.</span><button type="button" class="chr-btn chr-sm" data-col="start">${icon('fa-play')}<span>Start</span></button></div>`;
        if (c.foot) { c.foot.innerHTML = ''; c.foot.hidden = true; }
        return;
    }
    const open = c.dock ? dockOpen() : colOpen();
    const sec = (key, title, hint, inner) => `<section class="chr-colsec${open[key] ? ' is-open' : ''}">
        <button type="button" class="chr-colsec-head" data-col="fold" data-key="${key}" aria-expanded="${!!open[key]}"><span class="chr-colsec-title">${title}</span><span class="chr-colsec-hint">${hint}</span><span class="chr-grow"></span>${icon('fa-chevron-down')}</button>
        ${open[key] ? `<div class="chr-colsec-body">${inner}</div>` : ''}</section>`;
    // coming up
    const threads = sortedOpen(st);
    const upMax = c.dock ? 4 : 6;
    const up = threads.slice(0, upMax).map((t) => {
        const r = t.due ? colRel(C.whenAt(t, 'due', 'dueAt'), c) : '';
        const soon = r && (r === 'any minute now' || r === 'tomorrow' || /minute|hour/.test(r));
        const late = r.endsWith(' ago');
        return `<div class="chr-colrow"><span class="chr-colrow-lead ${late ? 'is-late' : soon ? 'is-soon' : ''}">${t.due ? esc(late ? `was due ${r}` : r || shortDate(t.due)) : 'Open'}</span><span class="chr-colrow-text" title="${esc(C.current(t))}">${esc(t.title)}${c.dock && C.current(t) && C.current(t) !== t.title ? `<span class="chr-colrow-note">${esc(C.current(t))}</span>` : ''}</span><button type="button" class="chr-icon-btn chr-sm" data-col="thread" data-id="${t.id}" aria-label="Mark resolved: ${esc(t.title)}" title="Mark resolved">${icon('fa-check')}</button></div>`;
    }).join('') + (threads.length > upMax ? `<button type="button" class="chr-link chr-colmore" data-col="open" data-section="threads">${threads.length - upMax} more in Chronicle</button>` : '');
    // in play: pinned first, then what the last messages bring back
    const pinned = [...st.bundles.filter((b) => b.pin).map((b) => ({ b, ms: C.bundleParts(st, b) })), ...C.activeMemories(st).filter((m) => m.pin && !C.bundleOf(st, m)?.pin).map((m) => ({ m, ms: [m] }))];
    const recalled = C.pickUnits(st, app.recentText(), app.cfg().recallMax, undefined, new Set(C.carriedPicks(st, app.carryNow())));
    const play = (c.dock ? pinned : [...pinned, ...recalled])
        .slice(0, 10).map(({ b, m, ms }) => {
        if (b) return `<div class="chr-colmem" style="--tone: var(--chr-t-fact)">
            <div class="chr-colmem-meta"><span class="chr-dot"></span><b>Bundle</b><span>${ms.length} details</span><span class="chr-grow"></span><button type="button" class="chr-link ${b.pin ? 'is-on' : ''}" data-col="pinb" data-id="${b.id}">${b.pin ? 'Pinned' : 'Pin'}</button></div>
            <details><summary class="chr-colmem-text">${esc(b.title)}</summary><ul class="chr-bundle-ul">${ms.map((x) => `<li>${esc(C.current(x))}</li>`).join('')}</ul></details></div>`;
        const editing = c.edit === m.id;
        return `<div class="chr-colmem${editing ? ' is-editing' : ''}" style="--tone: ${TONE(m.type)}">
            <div class="chr-colmem-meta"><span class="chr-dot"></span><b>${C.TYPE_LABEL[m.type]}</b>${(m.about || []).length ? `<span>${esc(m.about.join(', '))}</span>` : ''}<span class="chr-grow"></span>
              <button type="button" class="chr-link" data-col="${editing ? 'edit-cancel' : 'edit'}" data-id="${m.id}">${editing ? 'Cancel' : 'Edit'}</button>
              <button type="button" class="chr-link ${m.pin ? 'is-on' : ''}" data-col="pin" data-id="${m.id}" title="${m.pin ? 'Pinned: always in the prompt. Click to unpin.' : 'Pin: always in the prompt'}">${m.pin ? 'Pinned' : 'Pin'}</button></div>
            ${editing ? `<form class="chr-colmem-form" data-col-form="edit" data-id="${m.id}"><textarea class="text_pole" rows="3" aria-label="Edit memory">${esc(C.current(m))}</textarea><div class="chr-colmem-btns"><button type="submit" class="chr-btn chr-sm is-primary">Save</button></div></form>` : `<div class="chr-colmem-text">${esc(C.current(m))}</div>`}
          </div>`;
    }).join('');
    // just recorded (the last hour of real time)
    const fresh = recentChanges(st, 60).slice(0, 6).map((x) => {
        if (x.m) return `<div class="chr-colrow"><span class="chr-colrow-lead" style="color: ${TONE(x.m.type)}">${C.TYPE_LABEL[x.m.type]}</span><span class="chr-colrow-text">${esc(C.current(x.m))}</span><button type="button" class="chr-link" data-col="editmem" data-id="${x.m.id}">Edit</button><button type="button" class="chr-link" data-col="undo" data-id="${x.m.id}" data-kind="${x.kind}">Undo</button></div>`;
        if (x.t) return `<div class="chr-colrow"><span class="chr-colrow-lead" style="color: var(--chr-t-promise)">Thread</span><span class="chr-colrow-text">${esc(x.t.title)} · ${x.kind}</span></div>`;
        return `<div class="chr-colrow"><span class="chr-colrow-lead" style="color: var(--chr-t-event)">Timeline</span><span class="chr-colrow-text">${esc(x.e.event)}</span></div>`;
    });
    // the timeline, newest first, up to the tracker being shown
    const nowAt = colNowAt(c);
    const tl = C.visibleTimeline(st).map((e) => ({ e, at: C.whenAt(e) })).filter((x) => nowAt == null || x.at == null || x.at <= nowAt + 1).sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
    const line = tl.slice(0, 8).map(({ e, at }) => `<div class="chr-colrow"><span class="chr-colrow-lead" title="${esc(e.when || '')}">${esc(colRel(at, c) || clock(e.when) || shortDate(e.when) || '—')}</span><span class="chr-colrow-text">${esc(e.event)}</span><span class="chr-colrow-when">${esc(clock(e.when))}</span></div>`).join('')
        + (tl.length > 8 ? `<button type="button" class="chr-link chr-colmore" data-col="open" data-section="timeline">All ${tl.length} in Chronicle</button>` : '');
    const busy = app.isBusy() ? `<div class="chr-colbusy">${icon('fa-feather-pointed fa-beat-fade')} ${esc(app.progress() || 'Reading…')}</div>` : '';
    const chips = recalled.map(unitChip).join('');
    if (c.dock) {
        c.body.innerHTML = busy
            + sec('up', 'Coming up', threads.length ? String(threads.length) : 'nothing pending', up || '<div class="chr-faint chr-small">No open threads.</div>')
            + sec('play', 'In play', pinned.length ? 'pinned, always in the prompt' : 'pin a memory to keep it here', play || '<div class="chr-faint chr-small">Nothing pinned. Pin a memory to keep it in every reply.</div>')
            + sec('fresh', 'Just recorded', fresh.length ? `${fresh.length} in the last hour` : 'nothing new', fresh.join('') || '<div class="chr-faint chr-small">Nothing in the last hour.</div>')
            + sec('recall', 'Recalled for this reply', recalled.length ? String(recalled.length) : 'nothing', chips ? `<div class="chr-recalled">${chips}</div>` : '<div class="chr-faint chr-small">Nothing in the last few messages brings back a small memory.</div>')
            + sec('line', 'Timeline', tl.length ? `${tl.length} events` : 'empty', line || '<div class="chr-faint chr-small">No events yet.</div>');
    } else c.body.innerHTML = busy
        + sec('up', 'Coming up', threads.length ? String(threads.length) : 'nothing pending', up || '<div class="chr-faint chr-small">No open threads.</div>')
        + sec('play', 'In play', 'for the next reply', play || '<div class="chr-faint chr-small">Nothing in the last few messages brings back a small memory.</div>')
        + sec('fresh', 'Just recorded', fresh.length ? `${fresh.length} in the last hour` : 'nothing new', fresh.join('') || '<div class="chr-faint chr-small">Nothing in the last hour.</div>')
        + sec('line', 'Timeline', tl.length ? `${tl.length} events` : 'empty', line || '<div class="chr-faint chr-small">No events yet.</div>');
    if (c.foot) {
        c.foot.hidden = false;
        const type = app.cfg().colAddType || 'fact';
        c.foot.innerHTML = `<form class="chr-coladd" data-col-form="add">
            <label class="chr-sr" for="chr_col_type">Memory type</label><select id="chr_col_type" class="text_pole" data-col-type>${C.TYPES.map((t) => `<option value="${t}" ${t === type ? 'selected' : ''}>${C.TYPE_LABEL[t]}</option>`).join('')}</select>
            <input type="text" class="text_pole" placeholder="Remember something…" aria-label="New memory" autocomplete="off">
            <button type="submit" class="chr-btn chr-sm is-primary">Add</button></form>`;
    }
}

function bindColumn(el, c = col) {
    if (el.dataset.chrBound) return;
    el.dataset.chrBound = '1';
    el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-col]');
        if (!b) return;
        const st = app.getState();
        const k = b.dataset.col;
        if (k === 'start') { await app.start(); return; }
        if (k === 'fold') { const o = c.dock ? dockOpen() : colOpen(); o[b.dataset.key] = !o[b.dataset.key]; app.saveCfg(); renderColumn(c); return; }
        if (k === 'open') { if (c.dock) { setView('all'); ui.section = b.dataset.section; render(); } else open({ mode: 'float', view: 'all', section: b.dataset.section }); return; }
        if (!st) return;
        const m = st.memories.find((x) => x.id === b.dataset.id);
        if (k === 'editmem' && m) { if (c.dock) { ui.sel = m.id; render(); } else await editMemoryPopup(m); return; }
        if (k === 'edit') { c.edit = b.dataset.id; renderColumn(c); c.body.querySelector('.chr-colmem-form textarea')?.focus(); return; }
        if (k === 'edit-cancel') { c.edit = null; renderColumn(c); return; }
        if (k === 'pin' && m) { m.pin = !m.pin; m.updated = Date.now(); done(); return; }
        if (k === 'pinb') { const x = st.bundles.find((y) => y.id === b.dataset.id); if (x) { x.pin = !x.pin; done(); } return; }
        if (k === 'undo') { await undo(st, b.dataset.id, b.dataset.kind); return; }
        if (k === 'thread') { await threadOp(st, b.dataset.id, 'toggle'); }
    });
    el.addEventListener('change', (e) => { if (e.target.matches('[data-col-type]')) { app.cfg().colAddType = e.target.value; app.saveCfg(); } });
    el.addEventListener('submit', (e) => {
        const f = e.target.closest('[data-col-form]');
        if (!f) return;
        e.preventDefault();
        const st = app.getState();
        if (!st) return;
        if (f.dataset.colForm === 'edit') {
            const m = st.memories.find((x) => x.id === f.dataset.id);
            const ta = f.querySelector('textarea');
            const t = ta.value.trim();
            c.edit = null;
            if (m && t && t !== C.current(m) && t !== String(ta.defaultValue || '').trim()) { m.v.push({ text: t, k: null }); m.updated = Date.now(); }
            done();
            renderColumn(c);
        } else {
            const inp = f.querySelector('input');
            const text = inp.value.trim();
            if (!text) return;
            const type = f.querySelector('[data-col-type]').value || 'fact';
            const about = C.knownNames(st).filter((n) => C.mentions(text, n)).slice(0, 4);
            st.memories.push({ id: `m${st.nextId.m++}`, type, about, keys: [], imp: 1, when: app.storyNow(), at: app.storyNowAt(), msg: null, v: [{ text, k: null }], created: Date.now(), updated: Date.now() });
            inp.value = '';
            done();
            toastr.success('Remembered.', 'Chronicle', { timeOut: 1500 });
        }
    });
    el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && c.edit) { e.stopPropagation(); c.edit = null; renderColumn(c); }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.matches('.chr-colmem-form textarea')) { e.preventDefault(); e.target.form.requestSubmit(); }
    });
}
