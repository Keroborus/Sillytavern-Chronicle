/**
 * Chronicle: automatic, per-chat story memory for SillyTavern.
 *
 * Every few messages a cheap model reads what's new and records small memories (relationships, facts,
 * promises, minor people, places, objects, events), story threads, timeline events and, when a scene ends,
 * a short scene history. Everything lives in the chat's own metadata, so each chat (and each branch) has its
 * own. Delete, edit or swipe a message and whatever came from it goes too.
 *
 * The timeline also feeds Tracker's Milestones field (see the patch to Tracker's milestoneBook.js), and
 * Chapters reads Chronicle when it writes a recap.
 *
 * This file is the SillyTavern wiring; the engine is core.js, the workspace ui.js.
 */
import * as C from './core.js';
import * as UI from './ui.js';

const ID = 'chronicle';
const META = 'chronicle';
const LOG = '[Chronicle]';
const IN_PROMPT = 0, IN_CHAT = 1;
const KEY_STORY = 'chronicle_story', KEY_RECALL = 'chronicle_recall';

const DEFAULTS = {
    enabled: true,
    autoStart: true,          // start keeping memory in a chat the first time a reply arrives there
    profile: '',              // connection profile for reading; '' = the one selected now
    tokens: 3000,
    temperature: 0.3,         // the reading model's temperature: low keeps it to what the messages say
    everyN: 4,                // read once this many messages are waiting
    buffer: 10,               // the newest this many messages settle before anything from them is remembered (0 = off)
    holdBack: true,           // with no buffer: the newest AI reply waits until you answer it (swipes don't cost anything)
    budget: 14000,            // characters of chat per reading
    scenes: true,
    sceneGap: 90,             // minutes of in-story time that start a new scene
    sceneMax: 30,             // messages before a long scene is split
    storyWhere: 'prompt',     // 'prompt' (with the character description) or 'chat' (at storyDepth)
    storyDepth: 6,
    recallDepth: 2,
    recallMax: 12,
    recallScan: 4,            // recent messages searched for names and keywords
    sceneCount: 5,
    timelineMax: 40,
    trackerTimeline: true,    // Tracker's Milestones field reads and writes the timeline
    takeOverBook: true,       // import the tracker's milestone lorebook entry and switch it off
    ownership: null,          // null = the defaults in core.js
    threadCheck: true,
    timelineCheck: true,      // after each reading, a small request merges timeline entries about the same moment        // after each reading, a small request closes, merges and updates the open threads
    autoTidy: true,           // tidy a list (merge, drop trivia, shorten) when it grows past its limit
    relativeTimes: true,      // "yesterday", "3 days ago", "in 2 days" next to dates, counted from the tracker's current time
};

const ctx = () => SillyTavern.getContext();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cfg() {
    const es = ctx().extensionSettings;
    es[ID] = Object.assign({}, DEFAULTS, es[ID]);
    return es[ID];
}
const saveCfg = () => ctx().saveSettingsDebounced();
/** How many of the newest messages are still settling. */
const buf = () => Math.max(0, Math.min(60, Math.round(Number(cfg().buffer) || 0)));
const ownership = () => (Array.isArray(cfg().ownership) && cfg().ownership.length ? cfg().ownership : C.DEFAULT_OWNERSHIP);

// ───────────────────────────── chat state ─────────────────────────────

const chatId = () => ctx().getCurrentChatId?.() || null;
const hasChat = () => !!chatId() && !ctx().groupId;

/** This chat's memory, or null if Chronicle hasn't started here. */
function getState() {
    if (!hasChat()) return null;
    const meta = ctx().chatMetadata;
    if (!meta?.[META]) return null;
    const before = meta[META].v;
    meta[META] = C.normalizeState(meta[META]);
    if (before !== meta[META].v) { C.unifyNames(meta[META], storyNames()); save(); }
    if (meta[META].clockV !== 1) { C.backfillClock(meta[META], info()); meta[META].clockV = 1; save(); }
    return meta[META];
}
const info = () => C.readChat(ctx().chat, ctx().name1);
const save = () => ctx().saveMetadataDebounced();
const saveNow = () => ctx().saveMetadata();

/** Starts Chronicle in this chat. Fresh: everything already in the chat counts as read. */
async function startState({ fresh = true } = {}) {
    if (!hasChat()) return null;
    const meta = ctx().chatMetadata;
    const st = C.emptyState();
    const inf = info();
    st.chatId = chatId();
    st.chapterN = meta.chapters?.n ?? null;
    st.startedAt = Date.now();
    if (fresh) {
        // everything already in the chat is skipped (not marked read: "Read whole chat" can still read it)
        const usable = inf.filter((x) => x.usable);
        const last = usable[usable.length - 1];
        if (last) { st.startKey = last.key; st.startTime = last.date; }
    }
    meta[META] = st;
    if (cfg().takeOverBook) await importMilestoneBook(st, true);
    await saveNow();
    return st;
}

/** Where scenes start: after the message Chronicle started from (nothing before it gets a scene history). */
const sceneFrom = (st, inf) => C.startIndex(inf, st) + 1;

/** A new chapter (Chapters) carries the memory over: the old chapter's messages aren't here, so it all stays. */
function checkCarried(st) {
    const id = chatId();
    if (!st || st.chatId === id) return false;
    const n = ctx().chatMetadata.chapters?.n ?? null;
    if (n != null && n !== st.chapterN) {
        C.settleAll(st);
        st.chapterN = n;
        st.startKey = null; st.startTime = null;
        // copied messages are already read; scenes start after them
        const usable = info().filter((x) => x.usable);
        const last = usable[usable.length - 1];
        if (last) { st.startKey = last.key; st.startTime = last.date; }
        console.log(LOG, `carried into chapter ${n}`);
    }
    st.chatId = id; // a renamed chat or a branch: the reconcile below sorts out what's still here
    return true;
}

/** Brings the memory in step with the chat after deletes, edits and swipes. */
function reconcileNow() {
    const st = getState();
    if (!st) return 0;
    const carried = checkCarried(st);
    const inf = info();
    const live = new Set(inf.map((x) => x.key));
    const n = C.reconcile(st, live);
    const folded = C.foldHeld(st, live, C.settlingKeys(inf, buf()));
    if (n || carried || folded) { save(); changed(); }
    return n;
}

// ───────────────────────────── the milestone lorebook (Tracker's old home for the timeline) ─────────────────────────────

async function milestoneEntry() {
    const c = ctx();
    const book = c.chatMetadata?.world_info;
    if (!book || !(c.getWorldInfoNames?.() || []).includes(book)) return null;
    const data = structuredClone(await c.loadWorldInfo(book));
    const entries = Object.values(data?.entries || {});
    const e = entries.find((x) => x?.trackerMilestones === true) || entries.find((x) => String(x?.comment || '').trim().toLowerCase() === 'milestones');
    return e ? { book, data, e } : null;
}

/** Copies the milestone lines into the timeline (settled) and switches the lorebook entry off. */
async function importMilestoneBook(st, quiet = false) {
    try {
        const found = await milestoneEntry();
        if (!found) { if (!quiet) toastr.info('This chat has no milestone lorebook entry.', 'Chronicle'); return 0; }
        let n = 0;
        for (const m of C.parseMilestoneLines(found.e.content)) if (C.addEvent(st, { ...m, origin: 'import', k: null })) n++;
        if (!found.e.disable) {
            found.e.disable = true;
            found.e.chronicleTookOver = true;
            await ctx().saveWorldInfo(found.book, found.data, true);
        }
        if (n || !quiet) toastr.info(`${n} milestone${n === 1 ? '' : 's'} moved onto Chronicle's timeline. The lorebook entry is switched off (not deleted).`, 'Chronicle');
        return n;
    } catch (e) {
        console.warn(LOG, 'milestone import failed', e);
        return 0;
    }
}

// ───────────────────────────── calling the model ─────────────────────────────

const profiles = () => ctx().extensionSettings.connectionManager?.profiles || [];

async function callModel(messages, tokens) {
    const c = ctx(), s = cfg();
    const all = profiles();
    const p = all.find((x) => x.id === s.profile) || null;
    if (p && c.ConnectionManagerRequestService) {
        // the profile's preset is left out (it would bring the roleplay's settings); Chronicle sends its own temperature
        const temp = Number(s.temperature);
        const res = await c.ConnectionManagerRequestService.sendRequest(p.id, messages, tokens, { extractData: true, includePreset: false, stream: false }, Number.isFinite(temp) ? { temperature: temp } : {});
        return typeof res === 'string' ? res : (res?.content ?? res?.text ?? '');
    }
    const system = messages.find((m) => m.role === 'system')?.content || '';
    const prompt = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n\n');
    return c.generateRaw({ prompt, systemPrompt: system, responseLength: tokens, trimNames: false });
}

// ───────────────────────────── reading ─────────────────────────────

let busy = false, stopFlag = false, timer = null;
const progress = { text: '' };

function schedule(ms = 1500) {
    clearTimeout(timer);
    timer = setTimeout(() => run().catch((e) => console.error(LOG, e)), ms);
}

/**
 * Reads what's waiting. Normal runs read one batch once `everyN` messages are waiting; `all` keeps going
 * until everything is read (Read now, Read whole chat).
 */
async function run({ all = false, force = false } = {}) {
    const s = cfg();
    if (busy || !s.enabled || !hasChat()) return;
    let st = getState();
    if (!st) {
        if (!s.autoStart && !force) return;
        st = await startState({ fresh: true });
        if (!st) return;
        toastr.info('Chronicle is keeping memory for this chat from here on. To have it read the earlier messages too, open Chronicle and choose "Read whole chat".', 'Chronicle', { timeOut: 9000 });
        changed();
        return; // the messages already here count as read
    }
    reconcileNow();
    if (C.lapseThreads(st, storyNowAt())) { save(); changed(); }
    const waiting = C.pendingIndices(info(), st, s.holdBack, buf()).length;
    if (!force && !all && waiting < s.everyN) { await writeScenes(); return; }
    if (!waiting && force && !all) {
        toastr.info(buf() ? `Nothing to read yet. The newest ${buf()} messages are settling; they're read once newer ones push them back.` : 'Nothing new to read.', 'Chronicle');
        return;
    }
    busy = true; stopFlag = false;
    const id = chatId();
    try {
        let rounds = 0;
        do {
            const inf = info();
            st = getState();
            const b = C.buildBatch(inf, st, { holdBack: all ? false : s.holdBack, buffer: buf(), budget: s.budget });
            if (!b) break;
            progress.text = `Reading messages #${b.from}–#${b.to}…`;
            changed();
            const msgs = C.readRequest({ user: ctx().name1, char: ctx().name2, known: C.knownBlock(st, b.text, 40, storyNowAt()), batch: b.text, ownership: ownership() });
            const raw = await callModel(msgs, s.tokens);
            if (chatId() !== id) throw new Error('The chat changed while reading; nothing was saved.');
            const data = C.parseJson(raw);
            st = getState();
            if (!data) {
                st.lastError = `The model's answer for #${b.from}–#${b.to} wasn't readable JSON. It will try again next time.`;
                console.warn(LOG, 'unreadable answer', raw);
                save();
                if (all) toastr.warning(st.lastError, 'Chronicle');
                break;
            }
            // messages deleted while the model was reading don't get memories
            const live = new Set(info().map((x) => x.key));
            const at = { byNum: b.byNum, newKeys: b.newKeys.filter((k) => live.has(k)), lastNew: b.lastNew, timeOf: (n) => inf[n]?.time || '', absOf: (n) => inf[n]?.abs ?? null, offOf: (n) => inf[n]?.off || 0, zoneOf: (n) => inf[n]?.zone ?? null, names: storyNames() };
            if (!at.newKeys.length) continue;
            if (!live.has(b.byNum[at.lastNew])) at.lastNew = Number(Object.keys(b.byNum).reverse().find((n) => at.newKeys.includes(b.byNum[n])));
            const r = C.applyReading(st, data, at);
            C.unifyNames(st, storyNames());
            for (const k of at.newKeys) st.done[k] = 1;
            st.lastRun = Date.now();
            st.lastError = null;
            save();
            console.log(LOG, `read #${b.from}–#${b.to}`, r);
            changed();
            await checkThreads(b, inf, at);
            await checkTimeline();
            rounds++;
            await writeScenes();
        } while ((all || rounds < 2) && !stopFlag && C.pendingIndices(info(), getState(), all ? false : s.holdBack, buf()).length >= (all ? 1 : s.everyN));
    } catch (e) {
        console.error(LOG, e);
        const st2 = getState();
        if (st2) { st2.lastError = e?.message || String(e); save(); }
        toastr.warning(`Chronicle couldn't read the latest messages: ${esc(e?.message || e)}`, 'Chronicle');
    } finally {
        busy = false; progress.text = '';
        updateInjection();
        changed();
    }
    if (s.autoTidy && !stopFlag) await tidy({ max: 1 });
}

// ───────────────────────────── tidying ─────────────────────────────

/** Names as the story uses them: the persona and the character's first name count as known. */
function storyNames() {
    const c = ctx();
    const char = String(c.name2 || '').trim();
    return [c.name1, char.split(/\s+/)[0]].filter(Boolean);
}

/**
 * Tidies lists that have grown past their limit (or, with `all`, every list worth tidying): the reading model
 * merges duplicates, drops trivia and shortens. Retired and hidden, never deleted.
 */
async function tidy({ max = 1, all = false, inside = false } = {}) {
    if ((busy && !inside) || !hasChat()) return 0;
    const id = chatId();
    let st = getState();
    if (!st) return 0;
    const targets = C.tidyTargets(st, all).slice(0, max);
    if (!targets.length) return 0;
    if (!inside) busy = true;
    let done = 0;
    try {
        for (const t of targets) {
            if (stopFlag) break;
            progress.text = `Tidying ${t.kind === 'timeline' ? 'the timeline' : t.kind === 'threads' ? 'the open threads' : `${t.kind} memories`} (${t.n} → about ${t.target})…`;
            changed();
            st = getState();
            const raw = await callModel(C.tidyRequest(st, t.kind, t.target, { user: ctx().name1, char: ctx().name2, ownership: ownership() }), Math.max(cfg().tokens, 4000));
            if (chatId() !== id) return done;
            const r = C.applyTidy(getState(), t.kind, C.parseJson(raw));
            if (!r) { console.warn(LOG, `tidy of ${t.kind} unreadable`, raw); continue; }
            console.log(LOG, `tidied ${t.kind}`, r);
            save();
            done++;
        }
    } catch (e) {
        console.warn(LOG, 'tidy failed', e);
    } finally {
        if (!inside) busy = false;
        progress.text = '';
        updateInjection();
        changed();
    }
    return done;
}

/** 1.8.1: after a reading, the open threads alone against the same messages: close, merge, update. */
async function checkThreads(b, inf, at) {
    if (!cfg().threadCheck || stopFlag) return;
    const id = chatId();
    const st = getState();
    const open = st?.threads.filter((t) => t.status === 'open') || [];
    if (!open.length) return;
    try {
        progress.text = `Checking ${open.length} open thread${open.length === 1 ? '' : 's'}…`;
        changed();
        const recent = C.visibleTimeline(st).slice(-12).map((e) => `- ${e.when ? `${e.when}: ` : ''}${e.event}`).join('\n');
        const raw = await callModel(C.threadCheckRequest({ user: ctx().name1, char: ctx().name2, threads: open, batch: b.text, recent, now: storyNow() }), 1500);
        if (chatId() !== id) return;
        const last = at.lastNew;
        const r = C.applyThreadCheck(getState(), C.parseJson(raw), b.byNum[last] ?? null, inf[last]?.time || '');
        if (!r) { console.warn(LOG, 'thread check unreadable', raw); return; }
        console.log(LOG, 'thread check', r);
        if (r.closed || r.merged || r.updated) { save(); changed(); }
    } catch (e) {
        console.warn(LOG, 'thread check failed', e);
    }
}

/** 1.9: after a reading, the newest timeline entries alone: merge the ones about the same moment. */
let tlSeen = '';
async function checkTimeline() {
    if (!cfg().timelineCheck || stopFlag) return;
    const id = chatId();
    const st = getState();
    const vis = st ? C.visibleTimeline(st) : [];
    if (vis.length < 2) return;
    const sig = vis.slice(-25).map((e) => e.id).join(',');
    if (sig === tlSeen) return;   // nothing new since the last check
    try {
        progress.text = 'Checking the timeline for doubles…';
        changed();
        const raw = await callModel(C.timelineCheckRequest(st, { user: ctx().name1, char: ctx().name2 }), 800);
        if (chatId() !== id) return;
        const r = C.applyTimelineCheck(getState(), C.parseJson(raw));
        if (!r) { console.warn(LOG, 'timeline check unreadable', raw); return; }
        tlSeen = C.visibleTimeline(getState()).slice(-25).map((e) => e.id).join(',');
        console.log(LOG, 'timeline check', r);
        if (r.merged) { save(); changed(); }
    } catch (e) {
        console.warn(LOG, 'timeline check failed', e);
    }
}

/** Writes histories for finished scenes (a few at a time). */
async function writeScenes(max = 3) {
    const s = cfg();
    if (!s.scenes) return;
    const id = chatId();
    for (let n = 0; n < max; n++) {
        const st = getState();
        if (!st || stopFlag) return;
        const inf = info();
        const scenes = C.scenesOf(inf, st, { fromIdx: sceneFrom(st, inf), gapMin: s.sceneGap, maxLen: s.sceneMax });
        const todo = C.scenesToWrite(scenes, st);
        if (!todo.length) return;
        const sc = todo[0];
        progress.text = `Writing the scene history for #${sc.start}–#${sc.end}…`;
        changed();
        try {
            const raw = await callModel(C.sceneRequest({ user: ctx().name1, char: ctx().name2, transcript: C.sceneTranscript(inf, sc) }), 800);
            if (chatId() !== id) return;
            const data = C.parseJson(raw);
            const st2 = getState();
            if (!data || !C.addScene(st2, sc, inf, data)) {
                console.warn(LOG, 'scene history unreadable', raw);
                return;
            }
            save();
            changed();
        } catch (e) {
            console.warn(LOG, 'scene history failed', e);
            return;
        }
    }
}

// ───────────────────────────── earlier chapters ─────────────────────────────

/** One of this character's chat files: { meta, messages }. */
async function loadChatFile(name) {
    const c = ctx();
    const ch = c.characters?.[c.characterId];
    if (!ch) throw new Error('No character is open.');
    const res = await fetch('/api/chats/get', {
        method: 'POST', headers: c.getRequestHeaders(), cache: 'no-cache',
        body: JSON.stringify({ ch_name: ch.name, file_name: String(name).replace(/\.jsonl$/i, ''), avatar_url: ch.avatar }),
    });
    if (!res.ok) throw new Error(`Couldn't open the chat "${name}" (${res.status}).`);
    const arr = await res.json();
    if (!Array.isArray(arr) || !arr.length) return null;
    const head = arr[0] && typeof arr[0] === 'object' && 'chat_metadata' in arr[0] ? arr[0] : null;
    return { meta: head?.chat_metadata || {}, messages: head ? arr.slice(1) : arr };
}

/** The chapters before this one, oldest first, following Chapters' links. Stops at one that has its own Chronicle memory (it already holds the ones before it). */
async function earlierChapters() {
    const out = [], seen = new Set([chatId()]);
    let prev = ctx().chatMetadata.chapters?.prev;
    while (prev && !seen.has(prev) && out.length < 30) {
        seen.add(prev);
        const f = await loadChatFile(prev);
        if (!f) break;
        out.unshift({ name: prev, ...f });
        if (f.meta?.chronicle) break;
        prev = f.meta?.chapters?.prev;
    }
    return out;
}

/** Reads the earlier chapters into a separate memory, oldest first. Nothing is saved if it's stopped. */
async function readEarlier(chapters, id) {
    const s = cfg(), acc = C.emptyState();
    for (const ch of chapters) {
        if (ch.meta?.chronicle) { C.mergeEarlier(acc, C.normalizeState(structuredClone(ch.meta.chronicle))); continue; }
        const inf = C.readChat(ch.messages, ctx().name1);
        acc.done = {}; acc.breaks = {};
        let b, fails = 0;
        while (!stopFlag && (b = C.buildBatch(inf, acc, { holdBack: false, budget: s.budget }))) {
            progress.text = `Reading ${ch.name}: messages #${b.from}–#${b.to} of ${inf.length - 1}…`;
            changed();
            const raw = await callModel(C.readRequest({ user: ctx().name1, char: ctx().name2, known: C.knownBlock(acc, b.text), batch: b.text, ownership: ownership() }), s.tokens);
            if (chatId() !== id) throw new Error('The chat changed while reading; nothing was saved.');
            const data = C.parseJson(raw);
            if (!data && ++fails < 2) continue; // one more try for the same stretch
            if (data) { C.applyReading(acc, data, { byNum: b.byNum, newKeys: b.newKeys, lastNew: b.lastNew, timeOf: (n) => inf[n]?.time || '', absOf: (n) => inf[n]?.abs ?? null, offOf: (n) => inf[n]?.off || 0, zoneOf: (n) => inf[n]?.zone ?? null, names: storyNames() }); C.unifyNames(acc, storyNames()); }
            else console.warn(LOG, `skipped #${b.from}–#${b.to} of ${ch.name}: unreadable answer`, raw);
            fails = 0;
            for (const k of b.newKeys) acc.done[k] = 1;
        }
        if (s.scenes && !stopFlag) {
            const scenes = C.scenesOf(inf, acc, { fromIdx: 0, gapMin: s.sceneGap, maxLen: s.sceneMax });
            for (const sc of C.scenesToWriteFinished(scenes, acc)) {
                if (stopFlag) break;
                progress.text = `Writing scene histories for ${ch.name}: #${sc.start}–#${sc.end}…`;
                changed();
                const raw = await callModel(C.sceneRequest({ user: ctx().name1, char: ctx().name2, transcript: C.sceneTranscript(inf, sc) }), 800);
                if (chatId() !== id) throw new Error('The chat changed while reading; nothing was saved.');
                const data = C.parseJson(raw);
                if (data) C.addScene(acc, sc, inf, data);
            }
        }
        C.settleAll(acc);
    }
    if (stopFlag) throw new Error("Stopped. Nothing from the earlier chapters was saved; run it again when you're ready.");
    return acc;
}

async function readEarlierChapters({ ask = true } = {}) {
    if (busy) { toastr.info('Chronicle is already reading.', 'Chronicle'); return false; }
    if (!hasChat()) return false;
    const c = ctx();
    let chapters;
    try { chapters = await earlierChapters(); } catch (e) { toastr.warning(esc(e?.message || e), 'Chronicle'); return false; }
    if (!chapters.length) { toastr.info('This chat has no earlier chapter.', 'Chronicle'); return false; }
    const toRead = chapters.filter((x) => !x.meta?.chronicle);
    const chars = toRead.reduce((n, x) => n + x.messages.reduce((m, y) => m + (y?.is_system ? 0 : String(y?.mes || '').length), 0), 0);
    const requests = Math.ceil(chars / cfg().budget) + toRead.reduce((n, x) => n + Math.ceil(x.messages.length / 25), 0);
    if (ask) {
        const names = chapters.map((x) => `<b>${esc(x.name)}</b>${x.meta?.chronicle ? ' (already has Chronicle memory: copied, not read)' : ''}`).join('<br>');
        const ok = await c.Popup.show.confirm('Read earlier chapters', `Chronicle will bring these into this chapter's memory, oldest first:<br><br>${names}<br><br>${toRead.length ? `That's about ${requests} requests to the reading model. ` : ''}What's found becomes permanent here: deleting messages in this chapter won't remove it. You can keep chatting meanwhile.`);
        if (!ok) return false;
    }
    busy = true; stopFlag = false;
    const id = chatId();
    try {
        const acc = await readEarlier(chapters, id);
        const st = getState() || (await startState({ fresh: true }));
        const r = C.mergeEarlier(st, acc);
        C.unifyNames(st, storyNames());
        st.imported = [...new Set([...(st.imported || []), ...chapters.map((x) => x.name)])];
        await saveNow();
        if (cfg().autoTidy) await tidy({ max: 8, inside: true });
        toastr.success(`Brought in from ${chapters.map((x) => x.name).join(', ')}: ${r.memories} memories, ${r.threads} threads, ${r.events} timeline events, ${r.scenes} scenes.`, 'Chronicle', { timeOut: 10000 });
        return true;
    } catch (e) {
        console.error(LOG, e);
        toastr.warning(esc(e?.message || e), 'Chronicle');
        return false;
    } finally {
        busy = false; progress.text = '';
        updateInjection();
        changed();
    }
}
const earlierPending = (st) => { const prev = ctx().chatMetadata?.chapters?.prev; return !!prev && !(st?.imported || []).includes(prev); };

async function readWholeChat() {
    if (busy) return toastr.info('Chronicle is already reading.', 'Chronicle');
    if (!hasChat()) return toastr.warning('Open a one-on-one chat first.', 'Chronicle');
    const c = ctx();
    const n = info().filter((x) => x.usable).length;
    const st0 = getState();
    const earlier = earlierPending(st0);
    const html = `<p>Chronicle will read all ${n} messages of this chat from the start, about ${Math.ceil((n * 1500) / cfg().budget)} requests to the reading model.${st0 ? " What it has recorded so far is kept; messages it has already read are skipped." : ''}</p>
        ${earlier ? `<label class="checkbox_label"><input type="checkbox" id="chr_rw_earlier" checked><span>First read the earlier chapter${ctx().chatMetadata.chapters?.n > 2 ? 's' : ''} (starting with <b>${esc(ctx().chatMetadata.chapters.prev)}</b>), so their memory comes over too</span></label>` : ''}
        <p>You can keep chatting while it works, and stop it from Chronicle's top bar.</p>`;
    let withEarlier = false;
    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', { okButton: 'Read', cancelButton: 'Cancel', onClosing: (pp) => { withEarlier = !!$(pp.dlg).find('#chr_rw_earlier').prop('checked'); return true; } });
    if ((await p.show()) !== c.POPUP_RESULT.AFFIRMATIVE) return;
    if (withEarlier && !(await readEarlierChapters({ ask: false }))) return;
    const st = getState() || (await startState({ fresh: false }));
    st.startKey = null; st.startTime = null; // from the very first message
    save();
    await run({ all: true, force: true });
    if (!stopFlag) toastr.success('Chronicle finished reading this chat.', 'Chronicle');
}

// ───────────────────────────── what the story model sees ─────────────────────────────

function recentText(n) {
    return (ctx().chat || []).filter((m) => m && !m.is_system && m.mes).slice(-n).map((m) => m.mes).join('\n');
}
/** The current in-story time: the newest tracker time in the chat. Relative times ("yesterday") count from it. */
const latestTimed = () => info().filter((x) => x.time).pop() || null;
/** The running-clock time of a tracker Time (see api.clockOf). */
function clockOf(nowText) {
    const inf = info();
    if (!nowText) return inf.filter((x) => x.time).pop()?.abs ?? null;
    for (let i = inf.length - 1; i >= 0; i--) if (inf[i].time === nowText && inf[i].abs != null) return inf[i].abs;
    const w = C.storyMinutes(nowText);
    return w == null ? null : w + (inf.filter((x) => x.time).pop()?.off || 0);
}
/** The zone offset of the message showing this Time (minutes to the chat's first zone), or the current one. */
function zoneOffAt(nowText) {
    const inf = info();
    for (let i = inf.length - 1; i >= 0; i--) if ((!nowText || inf[i].time === nowText) && inf[i].time) return inf[i].off || 0;
    return inf.filter((x) => x.time).pop()?.off ?? null;
}
/** An entry's zone offset: how far its running-clock time is from its written time (in half hours). */
const entryOff = (when, at) => { const w = C.storyMinutes(when); return w == null || at == null ? null : Math.round((at - w) / 30) * 30; };
/** "Fri, Dec 13 · 6:48 PM" */
function shortWhen(when) {
    const t = String(when || '');
    const m = t.match(/^(?:(\w{3})\w*,\s*)?(\w{3})\w*\.?\s+(\d{1,2})(?:,\s*\d{4})?(?:,\s*(.+))?$/);
    return m ? `${m[1] ? `${m[1]}, ` : ''}${m[2]} ${m[3]}${m[4] ? ` · ${m[4]}` : ''}` : t;
}
const storyNow = () => latestTimed()?.time || '';
/** The current time on the running clock (comparable across time-zone changes). */
const storyNowAt = () => latestTimed()?.abs ?? null;
function storyText(st) {
    const s = cfg();
    const inf = info();
    const last = inf.filter((x) => x.time).pop();
    const zones = inf.some((x) => x.zoneShift);
    return C.storyBlock(st, { scenes: s.sceneCount, timeline: s.timelineMax, ownership: ownership(), now: s.relativeTimes ? (last?.time || '') : '', nowAt: s.relativeTimes ? (last?.abs ?? null) : null, zones: s.relativeTimes && zones });
}
const recallText = (st) => C.recallBlock(st, recentText(cfg().recallScan), cfg().recallMax, cfg().relativeTimes ? storyNowAt() : '');
function updateInjection() {
    const c = ctx(), s = cfg();
    const st = s.enabled ? getState() : null;
    if (!st) {
        c.setExtensionPrompt(KEY_STORY, '', IN_PROMPT, 0, false, 0);
        c.setExtensionPrompt(KEY_RECALL, '', IN_CHAT, 0, false, 0);
        return;
    }
    const story = storyText(st);
    if (s.storyWhere === 'chat') c.setExtensionPrompt(KEY_STORY, story, IN_CHAT, Number(s.storyDepth) || 6, false, 0);
    else c.setExtensionPrompt(KEY_STORY, story, IN_PROMPT, 0, false, 0);
    c.setExtensionPrompt(KEY_RECALL, recallText(st), IN_CHAT, Number(s.recallDepth) || 2, false, 0);
}

// ───────────────────────────── the API other extensions use ─────────────────────────────

function changed({ quiet = false } = {}) {
    try { document.dispatchEvent(new CustomEvent('chronicle-changed')); } catch { /* no browser */ }
    updateInjection();
    if (!quiet) UI.refresh();
    renderSettingsStatus();
}

// ───────────────────────────── what the workspace needs (ui.js) ─────────────────────────────

/** "The latest message starts a new scene." */
function newScene() {
    const st = getState();
    if (!st) return;
    const last = info().filter((x) => x.usable).pop();
    if (!last) return;
    st.breaks[last.key] = 1;
    save(); changed();
    toastr.info(`A new scene starts at message #${last.i}. The one before it gets its history once it's read.`, 'Chronicle');
    schedule(500);
}
async function tidyAll() {
    if (!getState()) return;
    const n = await tidy({ max: 10, all: true });
    toastr.info(n ? `Tidied ${n} list${n === 1 ? '' : 's'}. Tidied-away memories are under "Retired", merged and settled threads under "Resolved", and hidden timeline entries can be shown from the Timeline.` : 'Nothing needed tidying.', 'Chronicle');
}
function chatTitle() {
    const c = ctx();
    const id = chatId() || '';
    const chapter = c.chatMetadata?.chapters?.n;
    const name = id.replace(/\s*-\s*\d{4}-\d{2}-\d{2}@[\dhms]+(\s*-\s*)?/i, ' · ').replace(/\s*·\s*$/, '').trim();
    return name || (chapter ? `${c.name2} · Part ${chapter}` : c.name2 || 'Chronicle');
}
const uiApp = {
    ctx, cfg, saveCfg, buf, ownership, getState, save, info, hasChat, chatTitle,
    storyNow, storyNowAt, storyText, recallText, recentText: () => recentText(cfg().recallScan), clockOf: (t) => clockOf(t),
    isBusy: () => busy, progress: () => progress.text, stop: () => { stopFlag = true; toastr.info('Stopping after the current request…', 'Chronicle'); },
    run: () => run({ force: true }), tidyAll, readWholeChat, readEarlierChapters, earlierPending, newScene,
    start: async () => { await startState({ fresh: true }); changed(); },
    importBook: (st) => importMilestoneBook(st), reconcile: () => reconcileNow(), changed,
};
const openPanel = (o) => UI.open(o);

const api = {
    version: 2,
    /** Tracker: is the timeline here (instead of the milestone lorebook) for this chat? */
    timelineActive: () => cfg().enabled && cfg().trackerTimeline && !!getState(),
    /** Tracker: will a reported milestone go to the timeline (Chronicle running here, or about to start)? */
    takesTimeline: () => cfg().enabled && cfg().trackerTimeline && hasChat() && (!!getState() || cfg().autoStart),
    timeline: () => {
        const st = getState();
        if (!st) return [];
        // milestones still settling count too, so the tracker doesn't report them again
        const held = st.held.flatMap((h) => h.reported.map((r) => ({ event: r.event, when: r.when, at: C.storyMinutes(r.when) })));
        return [...st.timeline.filter((e) => !e.hidden).map((e) => ({ event: e.event, when: e.when, at: C.whenAt(e) })), ...held];
    },
    /** Tracker: what its Milestones field reported for message `mesNum`. Starts Chronicle in the chat if needed. */
    addReported: async (reported, mesNum) => {
        if (!cfg().enabled || !cfg().trackerTimeline || !hasChat()) return null;
        const st = getState() || (cfg().autoStart ? await startState({ fresh: true }) : null);
        if (!st) return null;
        const m = ctx().chat?.[mesNum];
        const inf = info();
        const k = m ? C.messageKey(m) : null;
        // a message that's still settling holds its milestones until it's old enough (a swipe replaces them)
        const r = k != null && C.settlingKeys(inf, buf()).has(k)
            ? C.holdReported(st, reported, k, mesNum, inf[mesNum]?.off || 0, inf[mesNum]?.zone ?? null)
            : C.addReported(st, reported, k, mesNum, inf[mesNum]?.off || 0, inf[mesNum]?.zone ?? null);
        save();
        updateInjection();
        changed();
        return r;
    },
    /**
     * The running-clock time of a tracker Time (or of the newest one): the latest message with that exact Time,
     * else that time read in the current place's time zone. Comparable across time-zone changes.
     */
    clockOf: (nowText = '') => clockOf(nowText),
    /**
     * Tracker Styles: the timeline, ready to draw. Chronicle does the time math (order, "ago", time zones).
     * `now` = the Time of the tracker being drawn (an older tracker sees only its own past); `limit` = latest N.
     * @returns {{rows: {event, when, date, ago, at, zoneNote}[], more: number, now: string} | null}
     */
    timelineRows: ({ now = '', limit = 0 } = {}) => {
        const st = getState();
        if (!st) return null;
        const nowAt = clockOf(now);
        let rows = C.visibleTimeline(st).map((e) => ({ e, at: C.whenAt(e) }));
        if (nowAt != null) rows = rows.filter((r) => r.at == null || r.at <= nowAt + 1);
        rows.sort((a, b) => (a.at ?? -Infinity) - (b.at ?? -Infinity));
        const more = limit > 0 && rows.length > limit ? rows.length - limit : 0;
        if (more) rows = rows.slice(-limit);
        const hereOff = zoneOffAt(now);
        return {
            now, more,
            rows: rows.map(({ e, at }) => {
                const off = entryOff(e.when, at);
                const diff = off != null && hereOff != null && !C.zoneLabel(e.when) ? off - hereOff : 0;
                return {
                    event: e.event, when: e.when, at, date: shortWhen(e.when),
                    ago: nowAt != null && at != null ? C.relativeTime(at, nowAt) : '',
                    zoneNote: diff ? `Local time where it happened: ${Math.abs(diff) / 60} h ${diff > 0 ? 'ahead of' : 'behind'} the current scene` : '',
                };
            }),
        };
    },
    /** Tracker Styles: open threads, soonest due first, with "in 2 days" / "was due" worked out by Chronicle. */
    comingUp: ({ now = '', max = 4 } = {}) => {
        const st = getState();
        if (!st) return null;
        const nowAt = clockOf(now);
        const open = st.threads.filter((t) => t.status === 'open')
            .map((t) => ({ t, at: C.whenAt(t, 'due', 'dueAt') }))
            .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
        return {
            total: open.length,
            rows: open.slice(0, max).map(({ t, at }) => {
                const rel = t.due && at != null && nowAt != null ? C.relativeTime(at, nowAt) : '';
                return { id: t.id, title: t.title, text: C.current(t), due: t.due || '', rel, late: !!rel && rel.endsWith(' ago') };
            }),
        };
    },
    /** Chapters: everything worth carrying into a recap. */
    readEarlierChapters: () => readEarlierChapters(),
    recapMaterial: () => { const st = getState(); return st ? C.fullText(st) : ''; },
    /** Tracker Styles' Story column: Chronicle draws its sections into `body` and its quick-add bar into `foot`, and keeps them current. */
    mountColumn: (o) => UI.mountColumn(o || {}),
    state: getState, open: (o) => openPanel(o || {}), run: () => run({ force: true }), injection: () => { const st = getState(); return st ? storyText(st) : ''; },
};

// ───────────────────────────── settings ─────────────────────────────

function renderSettingsStatus() {
    const st = getState();
    $('#chr_set_status').text(!hasChat() ? 'No chat open.' : !st ? 'Not started in this chat.' : `${st.memories.filter((m) => !m.retired).length} memories · ${st.threads.filter((t) => t.status === 'open').length} open threads · ${st.timeline.filter((e) => !e.hidden).length} events · ${st.scenes.length} scenes${busy ? ' · reading…' : ''}`);
}

function addSettings() {
    const s = cfg();
    const profileOpts = () => `<option value="">The one selected now</option>${profiles().map((p) => `<option value="${esc(p.id)}" ${p.id === s.profile ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}`;
    const html = `<div class="chronicle-settings inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header"><b>Chronicle</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
        <div class="inline-drawer-content">
            <div class="chr-set-row"><span id="chr_set_status"></span><button class="menu_button" id="chr_open"><i class="fa-solid fa-book-journal-whills"></i> Open</button><button class="menu_button" id="chr_open_win" title="Open as a window over the chat"><i class="fa-solid fa-up-right-from-square"></i> Window</button><button class="menu_button" id="chr_open_dock" title="Open as a column beside the chat (it stays open from chat to chat)"><i class="fa-solid fa-table-columns"></i> Column</button></div>
            <label class="checkbox_label"><input type="checkbox" data-chr="enabled"><span>On</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="autoStart"><span>Start by itself in a chat when the next reply arrives (from that point on)</span></label>
            <label>Model that reads the chat<select class="text_pole" data-chr="profile" id="chr_profile">${profileOpts()}</select></label>
            <small>A fast, cheap model is best (the one your tracker uses works well). It reads in the background and never writes story text.</small>
            <hr>
            <label>Read once this many messages are waiting<input class="text_pole" type="number" min="1" max="40" data-chr="everyN"></label>
            <label>Let the newest this many messages settle first (0 = off)<input class="text_pole" type="number" min="0" max="60" data-chr="buffer"></label>
            <small>Nothing from them is remembered yet: they're still in the story model's view, and a swipe, edit or delete there leaves no trace. This includes milestones from the tracker.</small>
            <label class="checkbox_label"><input type="checkbox" data-chr="holdBack"><span>With no settling: wait until you answer the newest reply</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="scenes"><span>Write a short history when a scene ends</span></label>
            <label>A time jump of this many in-story minutes starts a new scene<input class="text_pole" type="number" min="15" max="1440" data-chr="sceneGap"></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="relativeTimes"><span>Show "yesterday", "3 days ago", "in 2 days" next to dates (counted from the tracker's current time)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="timelineCheck"><span>After each reading, merge timeline entries about the same moment</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="threadCheck"><span>After each reading, check the open threads (close what's settled, merge duplicates)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="autoTidy"><span>Tidy up by itself when a list gets long (merge duplicates, drop trivia, shorten)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="trackerTimeline"><span>Tracker's Milestones field reads and adds to Chronicle's timeline</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="takeOverBook"><span>When starting in a chat, move its milestone lorebook entry onto the timeline (the entry is switched off, not deleted)</span></label>
            <details><summary>What the story model sees</summary>
                <label>Story memory goes<select class="text_pole" data-chr="storyWhere"><option value="prompt">With the character description</option><option value="chat">Inside the chat, at a depth</option></select></label>
                <label>Depth (when inside the chat)<input class="text_pole" type="number" min="0" max="50" data-chr="storyDepth"></label>
                <label>Recent scenes shown in full<input class="text_pole" type="number" min="0" max="30" data-chr="sceneCount"></label>
                <label>Timeline events shown<input class="text_pole" type="number" min="0" max="200" data-chr="timelineMax"></label>
                <label>Recalled details: depth<input class="text_pole" type="number" min="0" max="20" data-chr="recallDepth"></label>
                <label>Recalled details: at most<input class="text_pole" type="number" min="0" max="40" data-chr="recallMax"></label>
                <label>Recalled details: look for names in the last … messages<input class="text_pole" type="number" min="1" max="20" data-chr="recallScan"></label>
            </details>
            <details><summary>Reading</summary>
                <label>Characters of chat per request<input class="text_pole" type="number" min="3000" max="60000" step="1000" data-chr="budget"></label>
                <label>Answer length (tokens)<input class="text_pole" type="number" min="500" max="16000" step="100" data-chr="tokens"></label>
                <label>Temperature (low keeps it to what the messages say)<input class="text_pole" type="number" min="0" max="1.5" step="0.05" data-chr="temperature"></label>
                <label>Split a scene after this many messages<input class="text_pole" type="number" min="6" max="200" data-chr="sceneMax"></label>
            </details>
        </div></div>`;
    $('#extensions_settings2').append(html);
    const $r = $('.chronicle-settings');
    $r.find('[data-chr]').each(function () {
        const v = s[this.dataset.chr];
        if (this.type === 'checkbox') this.checked = !!v; else this.value = String(v ?? '');
    });
    $r.on('change', '[data-chr]', function () {
        const k = this.dataset.chr;
        let v = this.type === 'checkbox' ? this.checked : this.value;
        if (this.type === 'number') { v = Number(v); if (!Number.isFinite(v)) v = DEFAULTS[k]; v = Math.min(Number(this.max || v), Math.max(Number(this.min || v), v)); this.value = String(v); }
        cfg()[k] = v;
        saveCfg();
        updateInjection();
        if (k === 'enabled' && v) schedule(500);
    });
    $r.find('.inline-drawer-toggle').on('click', () => { $('#chr_profile').html(profileOpts()).val(cfg().profile); renderSettingsStatus(); });
    $('#chr_open').on('click', () => openPanel());
    $('#chr_open_win').on('click', () => openPanel({ mode: 'float' }));
    $('#chr_open_dock').on('click', () => openPanel({ mode: 'dock' }));
    renderSettingsStatus();
}

// ───────────────────────────── boot ─────────────────────────────

function registerCommand() {
    const c = ctx();
    if (!c.SlashCommandParser || !c.SlashCommand) return;
    c.SlashCommandParser.addCommandObject(c.SlashCommand.fromProps({
        name: 'chronicle',
        callback: async (_a, value) => {
            const cmd = String(value || '').trim().toLowerCase();
            if (!cmd || cmd === 'open') openPanel();
            else if (cmd === 'run' || cmd === 'read') await run({ force: true });
            else if (cmd === 'all') await readWholeChat();
            else if (cmd === 'earlier') await readEarlierChapters();
            else if (cmd === 'scene') newScene();
            else if (cmd === 'window') openPanel({ mode: 'float' });
            else if (cmd === 'full') openPanel({ mode: 'full' });
            else if (cmd === 'stop') stopFlag = true;
            else if (cmd === 'status') { const st = getState(); return st ? storyText(st) : ''; }
            return '';
        },
        unnamedArgumentList: [c.SlashCommandArgument.fromProps({ description: 'open, window, full, read, all, earlier, scene, stop or status', typeList: [c.ARGUMENT_TYPE.STRING], isRequired: false })],
        helpString: 'Chronicle. <code>/chronicle</code> opens it, <code>/chronicle window</code> opens it as a window beside the chat, <code>/chronicle full</code> full screen, <code>/chronicle read</code> reads the waiting messages now, <code>/chronicle all</code> reads the whole chat, <code>/chronicle earlier</code> reads the earlier chapters into this one, <code>/chronicle scene</code> starts a new scene at the latest message, <code>/chronicle stop</code> stops reading, <code>/chronicle status</code> returns what the story model sees.',
    }));
}

function registerMacros() {
    const c = ctx();
    const story = () => { const st = getState(); return st ? storyText(st) : ''; };
    const tl = () => (getState()?.timeline || []).filter((e) => !e.hidden).map((e) => `- ${e.when ? `${e.when}: ` : ''}${e.event}`).join('\n');
    try {
        if (c.macros?.register) {
            c.macros.register('chronicle', { handler: story, description: "Chronicle's story memory for this chat." });
            c.macros.register('chronicle_timeline', { handler: tl, description: "Chronicle's timeline for this chat." });
        } else {
            c.registerMacro('chronicle', story);
            c.registerMacro('chronicle_timeline', tl);
        }
    } catch (e) { console.warn(LOG, 'macros not registered', e); }
}

let reconTimer = null;
const reconcileSoon = () => { clearTimeout(reconTimer); reconTimer = setTimeout(() => { reconcileNow(); updateInjection(); }, 400); };

jQuery(() => {
    try {
        const c = ctx();
        cfg();
        globalThis.Chronicle = api;
        UI.initUI(uiApp);
        addSettings();
        registerCommand();
        registerMacros();
        $('#extensionsMenu').append($('<div id="chronicle_menu" class="list-group-item flex-container flexGap5 interactable" tabindex="0"><div class="fa-solid fa-book-journal-whills extensionsMenuExtensionButton"></div><span>Chronicle</span></div>').on('click', () => openPanel()));
        const ev = c.eventTypes;
        c.eventSource.on(ev.MESSAGE_RECEIVED, () => schedule(1500));
        c.eventSource.on(ev.MESSAGE_SENT, () => schedule(3000));
        for (const e of [ev.MESSAGE_DELETED, ev.MESSAGE_EDITED, ev.MESSAGE_SWIPED, ev.MESSAGE_UPDATED]) if (e) c.eventSource.on(e, reconcileSoon);
        c.eventSource.on(ev.CHAT_CHANGED, () => {
            clearTimeout(timer);
            stopFlag = busy; // a reading for the old chat is thrown away when it comes back
            reconcileNow();
            updateInjection();
            UI.chatChanged();
            changed();
        });
        if (ev.GENERATION_AFTER_COMMANDS) c.eventSource.on(ev.GENERATION_AFTER_COMMANDS, (_t, _o, dry) => { if (!dry) { reconcileNow(); updateInjection(); } });
        updateInjection();
        console.log(LOG, 'ready');
    } catch (e) {
        console.error(LOG, 'failed to start', e);
    }
});
