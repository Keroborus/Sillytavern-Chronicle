/**
 * Chronicle 1.18: chapters. What the Chapters extension did, with Chronicle's memory in the middle of it:
 *  1. the last messages are read and finished things closed,
 *  2. a summary of this chapter only is written, for the chat's lorebook (the newest three stay on, older ones come back on their keywords),
 *  3. you see the summary and which small memories go to the shelf, and change either,
 *  4. the chat is renamed, and a new one opens with the last few messages, the settings and the memory carried over.
 * The finished chapter's file keeps its whole memory; the shelf is written to the story's archive before the new chat is made.
 */
import * as C from './core.js';

const LOG = '[Chronicle]';
let app, busy = false, summed = new Set(), summedFor = null, cover = '';
const ctx = () => app.ctx();
const esc = (s) => app.esc(s);
const cfg = () => app.cfg();
const say = (t, ms = 2500) => toastr.info(t, 'Chronicle', { timeOut: ms });
/** Shows what's being worked on, with a Stop button, for as long as `fn` runs. */
async function working(text, fn) {
    const $t = toastr.info(`${esc(text)}<br><button type="button" class="menu_button chr-ch-stop">Stop</button>`, 'Chronicle', { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false, escapeHtml: false });
    $t?.find?.('.chr-ch-stop').on('click', (e) => { e.stopPropagation(); app.stop(); });
    try { return await fn(); } finally { if ($t) try { toastr.clear($t, { force: true }); } catch { /* already gone */ } }
}
const stopped = () => Object.assign(new Error('Stopped.'), { stopped: true });

// ───────────────────────────── names (from Chapters) ─────────────────────────────

export const cleanName = (s) => String(s ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
const CH_RE = /^(.*?)(\b(?:part|chapter|ch\.?)\s*)(\d+)(.*)$/i;
export const numberIn = (name) => { const m = String(name || '').match(CH_RE); return m ? Number(m[3]) : null; };
export const suggestOldName = (name, n) => (numberIn(name) != null ? String(name) : `${name} - Chapter ${n}`);
export function suggestNewName(oldName, n) {
    const m = String(oldName || '').match(CH_RE);
    return m ? `${m[1]}${m[2]}${Number(m[3]) + 1}`.trim() : `${oldName} - Chapter ${(n || 1) + 1}`;
}

// ───────────────────────────── what moves to the new file (from Chapters) ─────────────────────────────

const visible = (m) => m && (!m.is_system || m.extra?.sc_ghosted);
export function carryMessages(chat, k) {
    const idx = [];
    for (let i = chat.length - 1; i >= 0 && idx.length < k; i--) if (visible(chat[i])) idx.unshift(i);
    const msgs = idx.map((i) => {
        const m = structuredClone(chat[i]);
        if (m.extra?.sc_ghosted) { m.is_system = false; delete m.extra.sc_ghosted; }
        return m;
    });
    return { msgs, from: idx[0] ?? chat.length, to: idx[idx.length - 1] ?? -1 };
}
const DROP = new Set(['integrity', 'chat_id_hash', 'tainted', 'timedWorldInfo', 'lastInContextMessageId', 'summaryception', 'chapters']);
export function carryMetadata(old, o) {
    const meta = {}, skip = new Set(o.skip || []);
    for (const [k, v] of Object.entries(old || {})) if (!DROP.has(k) && !skip.has(k)) meta[k] = structuredClone(v);
    const last = o.offset + o.count - 1;
    meta.integrity = o.integrity;
    if (o.book) meta.world_info = o.book;
    meta.chapters = o.chapter;
    if (!skip.has('summaryception')) meta.summaryception = { layers: [], summarizedUpTo: -1, ghostedIndices: [] };
    if (meta.smartMemory && typeof meta.smartMemory === 'object') {
        const s = meta.smartMemory;
        s.lastExtractCutoff = last; s.lastInjectionRefresh = last;
        s.summary = ''; delete s.summaryEnd; delete s.summaryUpdated;
        s.sceneHistory = []; s.lastActive = Date.now();
    }
    if (meta.livingWorld && typeof meta.livingWorld === 'object') Object.assign(meta.livingWorld, { lastCount: null, pending: [], catchUp: null });
    if (meta.STMemoryBooks && typeof meta.STMemoryBooks === 'object') {
        const b = meta.STMemoryBooks, h = Number(b.highestMemoryProcessed);
        b.sceneStart = null; b.sceneEnd = null;
        delete b.highestMemoryProcessed; delete b.highestMemoryProcessedManuallySet;
        if (Number.isFinite(h) && h >= o.from) b.highestMemoryProcessed = Math.min(last, o.offset + (h - o.from));
    }
    const worn = meta.wardrobe?.worn;
    if (worn && typeof worn === 'object') for (const r of Object.values(worn)) if (r && typeof r === 'object') r.at = last;
    return meta;
}
/** Chat settings of memory extensions that are switched off: they stay in the old chapter. */
async function offKeys() {
    let names = [];
    try { names = (await import('../../../extensions.js')).extensionNames || []; } catch { return []; }
    const dis = ctx().extensionSettings.disabledExtensions || [];
    const on = (f) => names.includes(`third-party/${f}`) && !dis.includes(`third-party/${f}`);
    return [['Extension-Summaryception', 'summaryception'], ['Smart-Memory', 'smartMemory'], ['Sillytavern-Living-World', 'livingWorld'], ['SillyTavern-MemoryBooks', 'STMemoryBooks']].filter(([f]) => !on(f)).map(([, k]) => k);
}

// ───────────────────────────── the lorebook ─────────────────────────────

const entries = (data) => Object.values(data?.entries || {});
const ownBookName = (id) => `~ Milestones · ${String(id || '').replace(/[<>:"/\\|?*]+/g, '_')}`.slice(0, 120).trim();
/** The chat's lorebook, or null. */
const boundBook = () => { const b = ctx().chatMetadata?.world_info; return b && ctx().getWorldInfoNames().includes(b) ? b : null; };
async function ensureBook() {
    const c = ctx(), have = boundBook();
    if (have) return have;
    const name = ownBookName(app.chatId());
    if (!c.getWorldInfoNames().includes(name)) { await c.saveWorldInfo(name, { entries: {} }, true); await c.updateWorldInfoList(); }
    c.chatMetadata.world_info = name;
    await c.saveChat();
    try { $('.chat_lorebook_button').addClass('world_set'); } catch { /* no button */ }
    return name;
}
/** Changes the lorebook's data and saves it. */
async function editBook(book, fn) {
    const c = ctx(), { createWorldInfoEntry } = await import('../../../world-info.js');
    const data = structuredClone(await c.loadWorldInfo(book));
    if (!data) throw new Error(`Couldn't open the lorebook "${book}".`);
    data.entries ||= {};
    const r = fn(data, (d) => createWorldInfoEntry(book, d));
    await c.saveWorldInfo(book, data, true);
    try { c.reloadWorldInfoEditor(book); } catch { /* editor closed */ }
    await refreshSummed(true);
    return r;
}
const recapOn = (data) => entries(data).some((e) => e.chaptersRecap && !e.disable);
const always = () => Math.max(0, Math.min(10, Number(cfg().chapterAlways) || 0));
/** Which chapters have their summary in this chat's lorebook. */
export async function refreshSummed(force = false) {
    const id = app.chatId(), book = boundBook();
    if (!force && summedFor === `${id}|${book}`) return;
    summedFor = `${id}|${book}`;
    let s = new Set(), said = '';
    try {
        if (book) {
            const es = C.entriesForChapter(entries(await ctx().loadWorldInfo(book)), chapterHere(), always());
            s = new Set(es.filter((e) => e.chronicleChapter && !e.disable).map((e) => e.chronicleChapter));
            const pages = es.filter((e) => e.chroniclePage);
            if (pages.length) said = [...pages, ...es.filter((e) => e.chronicleChapter && e.constant && !e.disable)].map((e) => C.pageText(e)).join('\n');
        }
    } catch (e) { console.warn(LOG, 'chapter summaries not read', e); }
    if (summedFor !== `${id}|${book}`) return;
    const was = [...summed].join() + cover;
    summed = s; cover = said;
    if (was !== [...s].join() + cover) app.changed({ quiet: true });
}
export const summedChapters = () => summed;
/** What the pages and the summaries that are on already say; '' when there are no pages. */
export const coverText = () => cover;

// ───────────────────────────── writing the handover ─────────────────────────────

const profileId = () => { const p = cfg().chapterProfile; return p === null || p === undefined ? ctx().extensionSettings.chapters?.profile || '' : p; };
/** What one request may hold, in characters. The reading model is the small local one; anything else gets the whole chapter. */
const roomFor = () => (profileId() && profileId() !== cfg().profile ? 480000 : 36000);
async function ask(msgs, what) {
    const raw = await app.callModel(msgs, roomFor() > 40000 ? 16000 : 4000, { profile: profileId(), preset: profileId() !== cfg().profile });
    const data = C.parseJson(raw);
    if (data) return data;
    console.warn(LOG, `${what} unreadable`, raw);
    throw new Error(`The model's answer for ${what} wasn't usable${String(raw || '').trim() ? '' : ' (it was empty; a thinking model may have run out of room)'}.`);
}
const range = (n, parts) => (parts > 1 ? [1, Math.max(2, Math.ceil(8 / parts))] : n < 25 ? [2, 4] : [4, 8]);
async function writeScenesOf(x, note) {
    const parts = C.scriptParts(x.script, roomFor()), out = [];
    for (const [i, p] of parts.entries()) {
        const count = range(x.script.length, parts.length);
        const data = await working(`Writing the key scenes of chapter ${x.n}${parts.length > 1 ? `, part ${i + 1} of ${parts.length}` : ''}…`, () => ask(C.keyScenesRequest({ user: ctx().name1, char: ctx().name2, n: x.n, material: `# ${parts.length > 1 ? `Part ${i + 1} of the chapter` : 'The chapter'}, word for word\n${p.text}`, count, note }), 'the key scenes'));
        out.push(...C.readKeyScenes(data, x.main, count[1]));
    }
    return out.slice(0, 12).map((s) => ({ ...s, on: true }));
}
async function writeHandover(x, scenes, note) {
    const parts = C.scriptParts(x.script, roomFor()), whole = parts.length === 1;
    // too long to read in one go: Chronicle's record and the scene notes stand in for the parts before the last
    const material = whole ? parts[0].text : [x.record, scenes.length ? `# Key scenes, written from the full text\n${scenes.map((s) => `- ${s.title}${s.when ? ` (${s.when})` : ''}, there: ${s.there.join(', ')}. ${s.text}`).join('\n')}` : '', `# The last part of the chapter, word for word\n${parts[parts.length - 1].text}`].filter(Boolean).join('\n\n');
    const data = await working(`Writing the summary and the pages of chapter ${x.n}…`, () => ask(C.handoverRequest({ user: ctx().name1, char: ctx().name2, n: x.n, people: x.people, material, whole, pages: x.pages, before: x.before, note }), 'the summary'));
    const r = C.readHandover(data, { people: x.people, main: x.main, shown: new Set(x.script.map((y) => y.i)) });
    if (!r) throw new Error("The model's answer had no usable summary.");
    return r;
}
const RETRY = 2;
/**
 * Writes chapter n's summary, pages and key scenes, and shows them. `shelf`: also show what would be shelved.
 * @returns {{title, text, keys, pages, scenes, ids, recapOff}|null} null: stopped, nothing changed
 */
async function getHandover(x) {
    const c = ctx();
    let d = null, note = '', keep = {}, what = 'all';
    for (;;) {
        try {
            const scenes = what === 'main' && d ? d.scenes : await writeScenesOf(x, note).catch((e) => { if (e?.stopped || roomFor() < 40000) throw e; console.warn(LOG, 'key scenes failed', e); toastr.warning(`The key scenes couldn't be written (${String(e?.message || e)}). You can try them again in the next window.`, 'Chronicle', { timeOut: 9000 }); return []; });
            const main = what === 'scenes' && d ? d : await writeHandover(x, scenes, note);
            d = { ...main, scenes };
        } catch (e) {
            // stopped while trying again: back to the version there was; otherwise the whole thing ends here
            if (e?.stopped) { if (!d || e.left) throw e; }
            else console.error(LOG, e);
            if (!e?.stopped && !(await c.Popup.show.confirm("That didn't work", `${esc(e?.message || e)}<br><br>Nothing has been changed yet.`, { okButton: 'Try again', cancelButton: d ? 'Back to the last version' : x.skip ? 'Skip this one' : 'Stop here' }))) { if (!d) return null; } else if (!e?.stopped) continue;
        }
        const out = await review(x, d, note, keep);
        if (out.action === 'use') return out;
        if (out.action === 'stop') return null;
        ({ note, keep, what, d } = out);
    }
}
const LEVELS = [[0, 'Nothing'], [1, 'Small details (no star)'], [2, 'Up to ★★ (nearly everything)'], [3, 'Everything not pinned']];
const splitKeys = (v) => String(v || '').split(',').map((k) => k.trim()).filter(Boolean).slice(0, 12);
async function review(x, d, note, was) {
    const c = ctx(), st = x.shelf, cap = `chapter ${x.n}`;
    let level = was.level ?? Number(cfg().shelfLevel ?? 1), off = new Set(was.off || []), out = { action: 'stop' };
    const list = () => (st ? C.shelfCandidates(st, level) : []);
    const row = (m) => `<label class="chr-ch-mem"><input type="checkbox" data-shelve="${esc(m.id)}" ${off.has(m.id) ? '' : 'checked'}><span>${m.imp >= 2 ? `<b>${'★'.repeat(m.imp)}</b> ` : ''}${esc(C.current(m))}<small>${esc([C.TYPE_LABEL[m.type], ...(m.about || [])].join(' · '))}</small></span></label>`;
    const said = (n) => { const m = x.inf.find((y) => y.i === n); return m ? `<b>#${n} ${esc(m.name)}</b> ${esc(m.text.replace(/\s+/g, ' ').slice(0, 260))}…` : ''; };
    const why = (p) => (p.from?.length ? `<details class="chr-ch-why"><summary>Check it against the chapter</summary>${p.from.map((l) => `<p>${esc(l.text)}<small>${l.msg != null ? said(l.msg) : 'No message given for this one: check it yourself.'}</small></p>`).join('')}</details>` : '');
    const html = `<div class="chr-ch">
        <h3><i class="fa-solid fa-scroll"></i> Chapter ${x.n}</h3>
        <p class="chr-ch-what">This is what the next chapter will know, besides Chronicle's memories. It goes in this chat's lorebook. Change anything that's wrong.</p>
        ${d.pages.map((p, i) => `<h4>${esc(p.name)} <small>always on</small></h4><textarea class="text_pole" data-page="${i}" rows="12" aria-label="${esc(p.name)}'s page">${esc(p.text)}</textarea>${why(p)}`).join('')}
        ${x.people.filter((n) => !d.pages.some((p) => C.sameWho(p.name, n))).map((n) => `<p class="chr-ch-what">No page came back for ${esc(n)}. Try again to have one written.</p>`).join('')}
        <h4>What happened <small>on for the next ${cfg().chapterAlways} chapters, then by keyword</small></h4>
        <label class="chr-ch-field"><span>Title</span><input class="text_pole" id="chr_ch_title" value="${esc(d.title)}"></label>
        <label class="chr-ch-field"><span>Summary</span><textarea class="text_pole" id="chr_ch_text" rows="11">${esc(d.text)}</textarea></label>
        <label class="chr-ch-field"><span>Keywords (comma between)</span><input class="text_pole" id="chr_ch_keys" value="${esc(d.keys.join(', '))}" placeholder="places, objects, events; not a main character's name"></label>
        <h4>Key scenes <small>each one only when a keyword comes up</small></h4>
        ${d.scenes.map((s, i) => `<div class="chr-ch-scene" data-scene="${i}"><input type="checkbox" data-on ${s.on ? 'checked' : ''} aria-label="Keep ${esc(s.title)}"><details><summary>${esc(s.title)}<small>${esc(s.keys.join(', '))}</small></summary>
            <label class="chr-ch-field"><span>Title</span><input class="text_pole" data-f="title" value="${esc(s.title)}"></label>
            <label class="chr-ch-field"><span>What happened</span><textarea class="text_pole" data-f="text" rows="7">${esc(s.text)}</textarea></label>
            <label class="chr-ch-field"><span>Who was there</span><input class="text_pole" data-f="there" value="${esc(s.there.join(', '))}"></label>
            <label class="chr-ch-field"><span>Keywords (comma between)</span><input class="text_pole" data-f="keys" value="${esc(s.keys.join(', '))}"></label></details></div>`).join('') || '<p class="chr-ch-what">None were written.</p>'}
        ${x.recap ? `<label class="checkbox_label"><input type="checkbox" id="chr_ch_recap" ${x.recapDone ? 'checked' : ''}><span>Turn off the old "previously" recap in the lorebook${x.recapDone ? ' (every chapter has its own summary now)' : ". Leave this off for now: earlier chapters don't have their own summary yet"}</span></label>` : ''}
        ${st ? `<h4>To the shelf <small id="chr_ch_n"></small></h4>
        <p class="chr-ch-what">These leave the active list and come back when a scene is about them, still with who knows them. Untick any you want to keep active. Pinned memories, relationships, promises and anything with an end date always stay.</p>
        <label class="chr-ch-field"><span>Shelve</span><select class="text_pole" id="chr_ch_level">${LEVELS.map(([v, l]) => `<option value="${v}" ${v === level ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <details><summary>See them</summary><div class="chr-ch-list" id="chr_ch_list"></div></details>` : ''}
        <h4>Not right?</h4>
        <label class="chr-ch-field"><span>What should change (optional)</span><input class="text_pole" id="chr_ch_note" value="${esc(note)}" placeholder="e.g. she already knows about New York; mention the dagger"></label>
        <label class="chr-ch-field"><span>Try again with</span><select class="text_pole" id="chr_ch_what"><option value="main">The pages and the summary</option><option value="scenes">The key scenes</option><option value="all">Everything</option></select></label>
    </div>`;
    const popup = new c.Popup(html, c.POPUP_TYPE.TEXT, '', {
        okButton: x.ok || 'Use it', cancelButton: x.skip ? 'Skip this one' : 'Stop here', wide: true, large: true, allowVerticalScrolling: true,
        customButtons: [{ text: 'Try again', result: RETRY, appendAtEnd: false }],
        onOpen: (p) => {
            if (!st) return;
            const $d = $(p.dlg);
            const count = () => $d.find('#chr_ch_n').text(`${list().filter((m) => !off.has(m.id)).length} of ${C.activeMemories(st).length} memories`);
            const draw = () => { $d.find('#chr_ch_list').html(list().map(row).join('') || '<p class="chr-ch-what">Nothing goes to the shelf.</p>'); count(); };
            $d.on('change', '[data-shelve]', function () { const id = this.dataset.shelve; if (this.checked) off.delete(id); else off.add(id); count(); });
            $d.find('#chr_ch_level').on('change', function () { level = Number(this.value); draw(); });
            draw();
        },
        onClosing: (p) => {
            const $d = $(p.dlg), v = (id) => String($d.find(id).val() || '').trim();
            // whatever was typed counts, also when only a part is written again
            const now = {
                title: v('#chr_ch_title').slice(0, 80) || 'Untitled', text: v('#chr_ch_text'), keys: splitKeys(v('#chr_ch_keys')),
                pages: d.pages.map((y, i) => ({ ...y, text: v(`[data-page="${i}"]`) })),
                scenes: d.scenes.map((s, i) => { const f = (k) => v(`[data-scene="${i}"] [data-f="${k}"]`); return { ...s, title: f('title') || s.title, text: f('text'), there: splitKeys(f('there')), keys: splitKeys(f('keys')), on: !!$d.find(`[data-scene="${i}"] [data-on]`).prop('checked') }; }),
            };
            if (p.result === c.POPUP_RESULT.AFFIRMATIVE) {
                if (now.text.length < 50) { toastr.warning('The summary is empty. Try again or stop.', 'Chronicle'); return false; }
                out = { action: 'use', ...now, pages: now.pages.filter((y) => y.text), scenes: now.scenes.filter((s) => s.on && s.text), level, ids: list().filter((m) => !off.has(m.id)).map((m) => m.id), recapOff: !!$d.find('#chr_ch_recap').prop('checked') };
            } else if (p.result === RETRY) out = { action: 'retry', note: v('#chr_ch_note').replace(/\s+/g, ' ').slice(0, 400), what: v('#chr_ch_what') || 'main', keep: { level, off }, d: now };
            else out = { action: 'stop' };
            return true;
        },
    });
    await popup.show();
    return out;
}
const titlesBefore = (data, n) => C.chaptersIn(data).filter((e) => e.chronicleChapter < n).sort((a, b) => a.chronicleChapter - b.chronicleChapter).map((e) => e.comment);
const date = (m) => { const t = Date.parse(m?.send_date ?? ''); return Number.isFinite(t) ? t : 0; };
const short = (n) => String(n || '').trim().split(/\s+/)[0];
/** Who gets a page: what was typed last time in this story, else the two main characters. */
const pagePeople = () => { const p = ctx().chatMetadata.chapters?.pages; return Array.isArray(p) && p.length ? p : [short(ctx().name2), ctx().name1].filter(Boolean); };
function materialOf(st, archive, n, msgs, book) {
    const inf = C.readChat(msgs, ctx().name1), people = pagePeople();
    const rec = C.chapterMaterial(st, archive, n, inf, { began: date(msgs[0]), ended: date(msgs[msgs.length - 1]), max: 14000, tail: 0 });
    return { n, inf, people, script: C.chapterScript(inf, ctx().name1), main: C.mainPeople(inf, [ctx().name1, ctx().name2, short(ctx().name2), ...people]), record: rec.text,
        pages: C.pagesFor(entries(book), n).filter((e) => people.some((p) => C.sameWho(p, e.chroniclePage))).map((e) => ({ name: e.chroniclePage, text: C.pageText(e) })), before: titlesBefore(book, n) };
}
function writeEntries(data, make, n, r) {
    if (!C.putChapter(data, { n, title: r.title, text: r.text, keys: r.keys }, make)) return false;
    C.setAlways(data, always());
    for (const p of r.pages) C.putPage(data, { n, name: p.name, text: p.text }, make);
    C.putScenes(data, n, r.scenes, make);
    return true;
}

// ───────────────────────────── what this chapter may see ─────────────────────────────

const chapterHere = () => Number(ctx().chatMetadata?.chapters?.n) || 1;
/** Before each reply: this chapter's own summary, and later ones, stay out; the pages are the ones from when it began. */
function filterLore(d) {
    const lore = d?.chatLore;
    if (!Array.isArray(lore) || !lore.some((e) => e.chronicleChapter || e.chroniclePage || e.chronicleScene)) return;
    lore.splice(0, lore.length, ...C.entriesForChapter(lore, chapterHere(), always()));
}
let passages = null, passagesFor = null;
/** The earlier chapters' messages, cut into passages. Read once per chat. */
async function loadPassages() {
    const id = app.chatId();
    if (passagesFor === id) return;
    passagesFor = id; passages = null;
    if (!cfg().passages || !links().prev) return;
    try {
        const list = await chaptersBefore();
        if (app.chatId() !== id) return;
        passages = C.passageIndex(list.map((x) => ({ n: x.n, info: C.readChat(x.messages, ctx().name1) })));
        console.log(LOG, `${passages.N} passages from ${list.length} earlier chapter(s) can be looked up`);
        app.changed({ quiet: true });
    } catch (e) { console.warn(LOG, 'earlier chapters not read', e); passagesFor = null; }
}
/** The original lines this moment refers back to. hot: messages the recalled memories come from. */
export function passageText(hot) {
    if (!cfg().passages || !passages?.N || passagesFor !== app.chatId()) return '';
    const inf = app.info().filter((x) => x.usable), last = inf[inf.length - 1];
    if (!last) return '';
    return C.passagesBlock(C.findPassages(passages, { ask: last.text, near: inf[inf.length - 2]?.text || '', hot, skip: new Set(inf.map((x) => x.key)) }));
}

// ───────────────────────────── files ─────────────────────────────

const me = () => ctx().characters?.[ctx().characterId];
async function fileExists(name) {
    const res = await fetch('/api/characters/chats', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ avatar_url: me().avatar }) });
    if (!res.ok) throw new Error(`Couldn't list this character's chats (${res.status}).`);
    return Object.values(await res.json()).some((x) => String(x?.file_name || '').replace(/\.jsonl$/, '').toLowerCase() === name.toLowerCase());
}
async function writeChatFile(name, meta, messages) {
    const res = await fetch('/api/chats/save', {
        method: 'POST', headers: ctx().getRequestHeaders(),
        body: JSON.stringify({ ch_name: me().name, file_name: name, chat: [{ chat_metadata: meta, user_name: 'unused', character_name: 'unused' }, ...messages], avatar_url: me().avatar, force: false }),
    });
    if (!res.ok) throw new Error(`SillyTavern wouldn't save the new chat (${res.status}).`);
}
const note = (mes) => ({ name: 'Chapters', is_user: false, is_system: true, send_date: new Date().toISOString(), mes, extra: { type: 'narrator', isSmallSys: true } });

// ───────────────────────────── the move ─────────────────────────────

/** The memory the new chapter starts with: a copy, with everything filed under its chapter and the shelved ones taken out. */
export function carriedState(st, ids, msgs, user) {
    const next = structuredClone(st);
    C.settleAll(next);
    for (const m of next.memories) if (m.v[0]?.k == null) m.carried = true;
    const out = C.shelve(next, ids);
    C.pruneKeys(next, new Set(C.readChat(msgs, user).map((x) => x.key)));
    return { next, out };
}
async function move(o) {
    const c = ctx(), id0 = app.chatId();
    const read = await working('Reading the last messages…', () => app.readForChapter());
    if (read.stopped) throw stopped();
    if (read.unread > 0 && !(await c.Popup.show.confirm('Some messages couldn\'t be read', `Chronicle couldn't read ${read.unread} message${read.unread === 1 ? '' : 's'} (${read.from === read.to ? `#${read.from}` : `between #${read.from} and #${read.to}`})${read.error ? `: ${esc(read.error)}` : '.'}<br><br>Its own memories won't have anything from ${read.unread === 1 ? 'it' : 'them'}. The summary, the pages and the key scenes still will: they're written from the whole chapter. Start the next chapter anyway?`, { okButton: 'Continue', cancelButton: 'Stop here' }))) return say('Stopped. Nothing was moved.');
    if (!(await working('Closing what\'s finished…', () => app.closeFinished()))) throw stopped();
    if (app.chatId() !== id0) throw new Error('The chat changed. Nothing was moved.');
    const st = app.getState();
    const n = Number(ctx().chatMetadata.chapters?.n) || numberIn(o.oldName) || 1;
    if (st.chapterN == null) st.chapterN = n;
    const book0 = boundBook(), data0 = book0 ? await c.loadWorldInfo(book0) : null;
    ctx().chatMetadata.chapters = { ...(ctx().chatMetadata.chapters || {}), pages: o.people };
    const mat = materialOf(st, app.archiveNow(), n, ctx().chat, data0);
    if (!mat.script.length) throw new Error('There is nothing in this chat to write a summary from.');
    const have = new Set(C.chaptersIn(data0).map((e) => e.chronicleChapter));
    const sum = await getHandover({ ...mat, shelf: st, ok: 'Start the next chapter', recap: recapOn(data0), recapDone: Array.from({ length: n - 1 }, (_, i) => i + 1).every((k) => have.has(k)) });
    if (!sum) return say('Stopped. Nothing was moved.');
    if (app.chatId() !== id0) throw new Error('The chat changed. Nothing was moved.');
    const live0 = app.getState();
    const { msgs, from, to } = carryMessages(ctx().chat, o.scene ? Math.max(o.keep, C.lastSceneCount(C.readChat(ctx().chat, c.name1), live0, { min: o.keep, gapMin: cfg().sceneGap })) : o.keep);
    if (!msgs.length) throw new Error('There are no messages to carry over.');
    if (sum.level !== cfg().shelfLevel) { cfg().shelfLevel = sum.level; app.saveCfg(); }

    // the shelf is safe on disk before anything else changes
    const live = app.getState(), { next, out } = carriedState(live, sum.ids, msgs, c.name1);
    if (out.length) { say('Putting memories on the shelf…'); try { await app.addToArchive(live, { shelf: out }); } catch (e) { throw new Error(`The shelf couldn't be saved, so nothing was moved (${e?.message || e}).`); } }
    const book = await ensureBook();
    await editBook(book, (data, make) => {
        if (!writeEntries(data, make, n, sum)) throw new Error(`Couldn't add the summary to "${book}".`);
        if (sum.recapOff) for (const e of entries(data)) if (e.chaptersRecap) e.disable = true;
    });
    await ctx().saveMetadata();
    const oldMeta = structuredClone(ctx().chatMetadata);
    oldMeta.chronicle = next;
    await ctx().saveChat();

    let finished = id0;
    if (o.oldName !== id0) {
        say('Renaming this chapter…');
        await ctx().renameChat(id0, o.oldName);
        finished = app.chatId();
        if (finished === id0) throw new Error(`Couldn't rename the chat. The summary is saved in "${book}"; nothing else was changed, and this chat still has its whole memory.`);
    }
    const c2 = ctx();
    c2.chatMetadata.chapters = { ...(c2.chatMetadata.chapters || {}), n, title: finished, next: o.newName };
    const fwd = note(`**${finished}** ends here. Continued in **${o.newName}**.`);
    c2.chat.push(fwd);
    c2.addOneMessage(fwd);
    await c2.saveChat();

    say('Opening the next chapter…');
    const intro = note(`**${o.newName}** continues from **${finished}**. The summary, the characters' pages and the key scenes are in the **${book}** lorebook.`);
    const meta = carryMetadata(oldMeta, { book, integrity: c2.uuidv4(), offset: 1, count: msgs.length, from, skip: await offKeys(), chapter: { n: n + 1, title: o.newName, prev: finished, pages: o.people } });
    await writeChatFile(o.newName, meta, [intro, ...msgs]);
    await ctx().openCharacterChat(o.newName);
    updateMenu();
    toastr.success(`Chapter ${n + 1} is open, carrying ${msgs.length} message${msgs.length === 1 ? '' : 's'} (old #${from}–${to}). ${out.length} memories are on the shelf, ${C.activeMemories(next).length} stay active.`, 'Chronicle', { timeOut: 9000 });
}

const profileSelect = () => { const cur = profileId(); return `<label class="chr-ch-field"><span>Model that reads the chapter and writes this (it needs a large context: the whole chapter goes in at once)</span><select class="text_pole" id="chr_ch_profile"><option value="">The one selected now</option>${app.profiles().map((p) => `<option value="${esc(p.id)}" ${p.id === cur ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`; };
async function guarded(title, fn) {
    if (busy) return say('A chapter is already being worked on.');
    if (app.isBusy()) return say('Chronicle is reading. Try again when it\'s done.');
    busy = true;
    try { await fn(); } catch (e) {
        if (e?.stopped) { say(e.left ? 'The chat changed, so writing the chapter stopped. Nothing more was changed.' : 'Stopped. Nothing more was changed.', 6000); return; }
        console.error(LOG, e);
        await ctx().Popup.show.text(title, esc(e?.message || String(e)));
    } finally { busy = false; }
}
export async function openNext() {
    const c = ctx();
    if (c.groupId || !app.chatId()) return toastr.warning('Open a one-on-one chat first.', 'Chronicle');
    if (!app.getState()) return toastr.warning('Start Chronicle in this chat first.', 'Chronicle');
    if (c.chat.length < 2) return toastr.warning('This chat is too short to start a new chapter from.', 'Chronicle');
    return guarded('Next chapter stopped', async () => {
        const id = app.chatId(), ch = c.chatMetadata.chapters || {}, n = Number(ch.n) || numberIn(id) || 1;
        if (ch.next && !(await c.Popup.show.confirm('This chapter already continues', `It was continued in "${esc(ch.next)}". Start another next chapter from here anyway?`))) return;
        const old = suggestOldName(id, n);
        let picked = null;
        const popup = new c.Popup(`<div class="chr-ch">
            <h3><i class="fa-solid fa-book-open"></i> Next chapter</h3>
            <label class="chr-ch-field"><span>Name the chapter you're finishing</span><input class="text_pole" id="chr_ch_old" value="${esc(old)}"></label>
            <label class="chr-ch-field"><span>Name the new chapter</span><input class="text_pole" id="chr_ch_new" value="${esc(suggestNewName(old, n))}"></label>
            <p class="chr-ch-what">The whole chapter is read once and summed up: a page for each main character, what happened, and the key scenes. You check all of it before anything moves. This can take a few minutes.</p>
            <label class="chr-ch-field"><span>A page for (comma between)</span><input class="text_pole" id="chr_ch_people" value="${esc(pagePeople().join(', '))}"></label>
            <label class="checkbox_label"><input type="checkbox" id="chr_ch_scene" ${cfg().chapterScene ? 'checked' : ''}><span>Copy the whole last scene into the new chapter (${C.lastSceneCount(app.info(), app.getState(), { min: Number(cfg().chapterKeep) || 5, gapMin: cfg().sceneGap })} messages)</span></label>
            <details><summary>More options</summary>
                <label class="chr-ch-field"><span>Copy at least this many messages</span><input class="text_pole" id="chr_ch_keep" type="number" min="1" max="20" value="${esc(cfg().chapterKeep)}"></label>${profileSelect()}</details>
        </div>`, c.POPUP_TYPE.CONFIRM, '', {
            okButton: 'Write it', cancelButton: 'Cancel',
            onOpen: (p) => {
                const $d = $(p.dlg), $new = $d.find('#chr_ch_new');
                let touched = false;
                $new.on('input', () => { touched = true; });
                $d.find('#chr_ch_old').on('input', function () { if (!touched) $new.val(suggestNewName(String(this.value), n)); });
            },
            onClosing: async (p) => {
                if (p.result !== c.POPUP_RESULT.AFFIRMATIVE) return true;
                const $d = $(p.dlg), oldName = cleanName($d.find('#chr_ch_old').val()), newName = cleanName($d.find('#chr_ch_new').val());
                const no = (t) => { toastr.warning(t, 'Chronicle'); return false; };
                if (!oldName || !newName) return no('Both chapters need a name.');
                if (oldName.toLowerCase() === newName.toLowerCase()) return no('The two chapters need different names.');
                try {
                    if (oldName.toLowerCase() !== id.toLowerCase() && await fileExists(oldName)) return no(`There's already a chat called "${String(oldName)}".`);
                    if (await fileExists(newName)) return no(`There's already a chat called "${String(newName)}".`);
                } catch (e) { return no(String(e.message)); }
                const people = splitKeys($d.find('#chr_ch_people').val()).slice(0, 5);
                if (!people.length) return no('Name at least one character to write a page for.');
                picked = { oldName, newName, people, scene: !!$d.find('#chr_ch_scene').prop('checked'), keep: Math.max(1, Math.min(20, Number($d.find('#chr_ch_keep').val()) || 5)), profile: String($d.find('#chr_ch_profile').val() || '') };
                return true;
            },
        });
        await popup.show();
        if (!picked) return;
        Object.assign(cfg(), { chapterKeep: picked.keep, chapterProfile: picked.profile, chapterScene: picked.scene });
        app.saveCfg();
        await move(picked);
    });
}

// ───────────────────────────── summaries for chapters that ended before 1.18 ─────────────────────────────

/** The chapters before this one: [{ n, name, meta, messages }], oldest first. */
async function chaptersBefore() {
    const out = [], seen = new Set([app.chatId()]), ch = ctx().chatMetadata.chapters || {};
    let prev = ch.prev, n = (Number(ch.n) || 1) - 1, until = ctx().chat?.[0]?.name === 'Chapters' ? date(ctx().chat[0]) : 0;
    while (prev && !seen.has(prev) && out.length < 40) {
        seen.add(prev);
        const f = await app.loadChatFile(prev);
        if (!f) break;
        // the old chat may have been played on since: only what came before the chapter after it counts
        if (until) f.messages = f.messages.filter((m) => !date(m) || date(m) <= until);
        out.unshift({ n: Number(f.meta?.chapters?.n) || Math.max(1, n), name: prev, ...f });
        until = f.messages[0]?.name === 'Chapters' ? date(f.messages[0]) : 0;
        n = out[0].n - 1;
        prev = f.meta?.chapters?.prev;
    }
    return out;
}
export async function summarizeEarlier() {
    if (!app.chatId() || !ctx().chatMetadata.chapters?.prev) return toastr.info('This chat has no earlier chapter.', 'Chronicle');
    return guarded('Chapter summaries stopped', async () => {
        const c = ctx(), id0 = app.chatId();
        const list = await chaptersBefore();
        if (!list.length) return toastr.warning("Couldn't open the earlier chapters' chats. They may have been renamed.", 'Chronicle');
        const book0 = boundBook(), have = new Set(C.chaptersIn(book0 ? await c.loadWorldInfo(book0) : null).map((e) => e.chronicleChapter));
        let pick = null;
        const popup = new c.Popup(`<div class="chr-ch"><h3><i class="fa-solid fa-scroll"></i> Summaries for earlier chapters</h3>
            <p class="chr-ch-what">Reads each old chapter and writes its summary, key scenes and character pages into this chat's lorebook. You check each one first. The old chats aren't changed.</p>
            ${list.map((x) => `<label class="checkbox_label"><input type="checkbox" data-ch="${x.n}" ${have.has(x.n) ? '' : 'checked'}><span>Chapter ${x.n}: ${esc(x.name)}${have.has(x.n) ? ' (has one; tick to write it again)' : ''}</span></label>`).join('')}${profileSelect()}</div>`,
        c.POPUP_TYPE.CONFIRM, '', { okButton: 'Write them', cancelButton: 'Cancel', onClosing: (p) => {
            if (p.result === c.POPUP_RESULT.AFFIRMATIVE) pick = { ns: new Set($(p.dlg).find('[data-ch]:checked').get().map((e) => Number(e.dataset.ch))), profile: String($(p.dlg).find('#chr_ch_profile').val() || '') };
            return true;
        } });
        await popup.show();
        if (!pick?.ns.size) return;
        cfg().chapterProfile = pick.profile; app.saveCfg();
        let done = 0;
        for (const x of list) {
            if (!pick.ns.has(x.n)) continue;
            const old = C.normalizeState(structuredClone(x.meta?.chronicle || {}));
            old.chapterN = x.n;
            C.tagChapters(old, date(x.messages[0]));
            let archive = null;
            if (old.storyId) try { archive = await app.fetchArchive(old.storyId); } catch (e) { console.warn(LOG, 'archive not read', e); }
            const book = boundBook(), mat = materialOf(old, archive, x.n, x.messages, book ? await c.loadWorldInfo(book) : null);
            const r = await getHandover({ ...mat, skip: true });
            if (app.chatId() !== id0) throw new Error(`The chat changed. ${done} summar${done === 1 ? 'y was' : 'ies were'} saved.`);
            if (!r) continue;
            await editBook(await ensureBook(), (data, make) => writeEntries(data, make, x.n, r));
            done++;
        }
        if (!done) return;
        toastr.success(`${done} chapter summar${done === 1 ? 'y is' : 'ies are'} in the lorebook.`, 'Chronicle');
        const book = boundBook(), data = await c.loadWorldInfo(book), now = new Set(C.chaptersIn(data).map((e) => e.chronicleChapter));
        if (recapOn(data) && list.every((x) => now.has(x.n)) && await c.Popup.show.confirm('Turn off the old recap?', 'Every earlier chapter has its own summary now, so the old "previously" recap says the same things a second time. It\'s only switched off, not deleted: you can turn it on again in the lorebook.', { okButton: 'Turn it off', cancelButton: 'Keep both for now' })) {
            await editBook(book, (d) => { for (const e of entries(d)) if (e.chaptersRecap) e.disable = true; });
        }
    });
}

// ───────────────────────────── moving between chapters, the menu ─────────────────────────────

export async function goTo(which) {
    const name = ctx().chatMetadata.chapters?.[which];
    if (!name) return toastr.info(`This chat has no ${which === 'prev' ? 'previous' : 'next'} chapter.`, 'Chronicle');
    if (busy) return say('A chapter is already being worked on.');
    if (!(await fileExists(name))) return toastr.warning(`Couldn't find the chat "${String(name)}". It may have been renamed.`, 'Chronicle');
    await ctx().openCharacterChat(name);
}
export const links = () => ctx().chatMetadata?.chapters || {};
/** While the Chapters extension is still on, its own items do the moving about; Chronicle only adds its Next chapter. */
function updateMenu() {
    const ch = links(), other = !!document.getElementById('chapters_start');
    $('#chronicle_next span').text(other ? 'Next chapter (Chronicle)…' : 'Next chapter…');
    $('#chronicle_prev').toggle(!other && !!ch.prev).attr('title', ch.prev || '');
    $('#chronicle_fwd').toggle(!other && !!ch.next).attr('title', ch.next || '');
}
export function init(a) {
    app = a;
    const item = (id, icon, label, fn) => $(`<div id="${id}" class="list-group-item flex-container flexGap5 interactable" tabindex="0"><div class="fa-solid ${icon} extensionsMenuExtensionButton"></div><span>${label}</span></div>`).on('click', fn);
    $('#extensionsMenu').append(item('chronicle_next', 'fa-book-open', 'Next chapter…', () => openNext()), item('chronicle_prev', 'fa-backward-step', 'Previous chapter', () => goTo('prev')), item('chronicle_fwd', 'fa-forward-step', 'Go to next chapter', () => goTo('next')));
    const c = ctx(), ev = c.eventTypes, again = (force) => { updateMenu(); refreshSummed(force).catch(() => {}); };
    c.eventSource.on(ev.CHAT_CHANGED, () => setTimeout(() => again(true), 50));
    // an entry switched off or edited by hand
    if (ev.WORLDINFO_UPDATED) c.eventSource.on(ev.WORLDINFO_UPDATED, () => refreshSummed(true).catch(() => {}));
    if (ev.WORLDINFO_ENTRIES_LOADED) c.eventSource.on(ev.WORLDINFO_ENTRIES_LOADED, (d) => { try { filterLore(d); } catch (e) { console.warn(LOG, 'chapter entries not filtered', e); } });
    c.eventSource.on(ev.CHAT_CHANGED, () => { passagesFor = null; passages = null; setTimeout(loadPassages, 1500); });
    setTimeout(() => { again(true); loadPassages(); }, 0);
}
