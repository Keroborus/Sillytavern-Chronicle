/**
 * Chronicle: automatic, per-chat story memory for SillyTavern.
 *
 * Every few messages a cheap model reads what's new and records small memories (relationships, facts,
 * promises, minor people, places, objects, events), story threads, timeline events and, when a scene ends,
 * a short scene history. Everything lives in the chat's own metadata, so each chat (and each branch) has its
 * own. Delete, edit or swipe a message and whatever came from it goes too. Since 1.10, what's retired or long
 * settled moves to one archive file per story (user/files/chronicle-<story>.json), out of the chat file.
 *
 * The timeline also feeds Tracker's Milestones field (see the patch to Tracker's milestoneBook.js), and
 * Chapters reads Chronicle when it writes a recap.
 *
 * This file is the SillyTavern wiring; the engine is core.js, the workspace ui.js.
 */
import * as C from './core.js';
import * as UI from './ui.js';
import * as CH from './chapters.js';

const ID = 'chronicle';
const META = 'chronicle';
const LOG = '[Chronicle]';
const IN_PROMPT = 0, IN_CHAT = 1;
const KEY_STORY = 'chronicle_story', KEY_RECALL = 'chronicle_recall', KEY_WHO = 'chronicle_who', KEY_REMIND = 'chronicle_who_reminder';
const WHO_REMINDER = "[Before you write, check everyone who speaks or acts, not only {{char}}: each knows only what they saw, heard or were told. Story memory, the Author's Note, the tracker and scenes they weren't in are for the narrator. Someone who wasn't there asks, guesses or gets it wrong; they never quote or hint at what they missed.]";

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
    carryMax: 24,             // 1.15: important memories from earlier chapters sent with every reply (0 = only when mentioned)
    olderScenes: 6,           // earlier scenes listed by title (after the ones shown in full)
    timelineMax: 20,
    trackerTimeline: true,    // the tracker shows Chronicle's timeline (instead of keeping its own milestones in a lorebook)
    trackerMilestones: false, // 1.13: the tracker's Milestones field also adds to it; off = Chronicle writes the timeline alone
    takeOverBook: true,       // import the tracker's milestone lorebook entry and switch it off
    ownership: null,          // null = the defaults in core.js
    threadCheck: true,        // after each reading, a small request closes, merges and updates threads, promises and dated facts, and notes plans (1.16)
    leakCheck: false,          // 1.16: check every new reply for things its characters can't know (1.17.1: off, too many false alarms; ⋯ menu does one by hand)
    memoryCheck: true,        // 1.10.1: after each reading, check what it wrote (who did it, duplicates)
    combineChecks: true,      // 1.17: memory check, who knows what, loose ends and the timeline check in one request
    timelineDetail: true,     // 1.10.3: rewrite timeline entries with what actually happened, while their messages exist
    timelineCheck: true,      // after each reading, a small request merges timeline entries about the same moment
    autoTidy: true,           // tidy a list (merge, drop trivia, shorten) when it grows past its limit
    whoKnows: true,           // 1.11: say who knows each thing, and what the people in the scene don't know
    whoCheck: true,           // 1.11: after each reading, find who was told something later
    whoRemind: true,          // 1.11: a short reminder at the very end of the prompt
    whoReminder: WHO_REMINDER,
    whoScenes: true,          // 1.14: mark, inside the chat that's sent, the parts somebody in the scene wasn't there for
    swapMissed: false,        // 1.18: in the chat that's sent, older parts nobody in the scene was there for become Chronicle's notes of them
    shelfLevel: 1,            // 1.18: at a chapter change, unpinned memories up to this importance go to the shelf (0: none)
    chapterAlways: 3,         // 1.18: how many of the newest chapter summaries are always on
    chapterScene: true,       // 1.19: the next chapter opens with the whole last scene (up to about 8k tokens)
    passages: true,           // 1.19: when the newest message refers back to an earlier chapter, the original lines go along
    chapterKeep: 5,           // 1.18: messages copied into the next chapter
    chapterProfile: null,     // 1.18: who writes the summaries (null: what Chapters used)
    relativeTimes: true,      // "yesterday", "3 days ago", "in 2 days" next to dates, counted from the tracker's current time
};

const ctx = () => SillyTavern.getContext();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cfg() {
    const es = ctx().extensionSettings;
    es[ID] = Object.assign({}, DEFAULTS, es[ID]);
    const s = es[ID];
    // 1.10: the old default of 40 timeline events in the prompt becomes 20
    if ((s.cfgV || 1) < 2) { if (s.timelineMax === 40) s.timelineMax = 20; s.cfgV = 2; }
    // 1.17.1: none of the first 16 warnings was a real leak, so it no longer runs by itself
    if (s.cfgV < 3) { s.leakCheck = false; s.cfgV = 3; }
    return s;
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
/**
 * The chat as Chronicle reads it. Reading it means hashing every message, and one update asks for it many
 * times, so it's kept for a moment; any change to the messages (events below) throws it away.
 */
let infoCache = null;
function info() {
    const chat = ctx().chat || [];
    const last = chat[chat.length - 1];
    const c = infoCache;
    const lastT = globalThis.Scribe?.trackerOf ? globalThis.Scribe.trackerOf(last) : last?.tracker;   // 2026-12-24: Scribe
    if (c && c.chat === chat && c.n === chat.length && c.last === last?.mes && c.lastT === lastT && Date.now() - c.t < 1000) return c.v;
    const v = C.readChat(chat, ctx().name1);
    infoCache = { chat, n: chat.length, last: last?.mes, lastT, t: Date.now(), v };
    return v;
}
const freshInfo = () => { infoCache = null; };
const save = () => ctx().saveMetadataDebounced();
const saveNow = () => ctx().saveMetadata();

// ───────────────────────────── the archive file (1.10) ─────────────────────────────

const arch = { story: null, data: null, loading: null };
const archiveFile = (sid) => `chronicle-${String(sid).replace(/[^A-Za-z0-9_-]/g, '')}.json`;
function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}
/** The story's archive as it is on disk now (empty if there's none yet). Throws if it can't be read. */
async function fetchArchive(sid) {
    const c = ctx(), url = `user/files/${archiveFile(sid)}`;
    const v = await fetch('/api/files/verify', { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ urls: [url] }) });
    if (!v.ok) throw new Error(`couldn't check the archive (${v.status})`);
    if (!(await v.json())?.[url]) return C.emptyArchive(sid);
    const res = await fetch(`/${url}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`couldn't read the archive (${res.status})`);
    const data = await res.json();
    if (!data || typeof data !== 'object' || !Array.isArray(data.memories)) throw new Error('the archive file is not readable');
    return data;
}
async function uploadArchive(sid, data) {
    const res = await fetch('/api/files/upload', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ name: archiveFile(sid), data: toBase64(JSON.stringify(data)) }) });
    if (!res.ok) throw new Error(`couldn't write the archive (${res.status})`);
}
/** This story's archive (loaded once per story; null while loading or when it can't be read). */
function loadArchive() {
    const st = getState();
    if (!st) { arch.story = null; arch.data = null; return Promise.resolve(null); }
    const sid = C.storyIdOf(st);
    if (arch.story === sid && (arch.data || arch.loading)) return arch.loading || Promise.resolve(arch.data);
    arch.story = sid; arch.data = null;
    arch.loading = fetchArchive(sid)
        .then((d) => { if (arch.story === sid) arch.data = d; return d; })
        .catch((e) => { console.warn(LOG, 'archive not loaded', e); return null; })
        .finally(() => { arch.loading = null; changed({ quiet: false }); });
    return arch.loading;
}
/** 1.18: the memory with what's on the shelf, for finding what a scene is about. Read only. */
const withShelf = (st) => C.withShelf(st, archiveNow());
/** Adds to the story's archive file. Throws if it can't be written. */
async function addToArchive(st, add) {
    const sid = C.storyIdOf(st), next = C.mergeArchive(await fetchArchive(sid), add, sid);
    await uploadArchive(sid, next);
    arch.story = sid; arch.data = next;
}
const archiveNow = () => { const st = getState(); return st && arch.story === st.storyId ? arch.data : null; };

/**
 * Moves what's retired or long settled out of the chat file into the story's archive. The archive is written
 * (and read back first, so other chapters' and tabs' entries stay) before anything leaves the chat; if it
 * can't be written, everything stays where it was.
 */
let compacting = false;
async function compact() {
    if (compacting || busy || !hasChat()) return 0;
    const st = getState();
    if (!st) return 0;
    const cand = C.archiveCandidates(st, { skip: new Set([UI.selectedId?.()].filter(Boolean)) });
    if (!cand.count) return 0;
    compacting = true;
    const id = chatId();
    try {
        const sid = C.storyIdOf(st);
        const next = C.mergeArchive(await fetchArchive(sid), cand, sid);
        await uploadArchive(sid, next);
        if (chatId() !== id) return 0;
        arch.story = sid; arch.data = next;
        const n = C.dropArchived(getState(), cand);
        await saveNow();
        console.log(LOG, `archived ${n} (${cand.memories.length} memories, ${cand.threads.length} threads, ${cand.scenes.length} scenes) to ${archiveFile(sid)}`);
        changed();
        return n;
    } catch (e) {
        console.warn(LOG, 'archive not written; everything stays in the chat', e);
        return 0;
    } finally {
        compacting = false;
    }
}
let compactTimer = null;
const compactSoon = (ms = 3000) => { clearTimeout(compactTimer); compactTimer = setTimeout(() => { loadArchive().then(() => compact()).catch(() => {}); }, ms); };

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
    if (!st.chV) C.tagChapters(st, ctx().chat?.[0]?.name === 'Chapters' ? Date.parse(ctx().chat[0].send_date) : 0);
    // 1.19: the user's character under an earlier spelling (Cass, Cassie) is the same person
    st.aka = C.otherNames(inf, ctx().name1, st.aka);
    C.setAka(ctx().name1, st.aka);
    const hand = C.fixHandLinks(st, inf);
    if (hand.linked || hand.gone) { console.log(LOG, `hand-edited entries: ${hand.linked} linked to their message, ${hand.gone} retired (their message was deleted)`); save(); changed(); }
    const n = C.reconcile(st, live) + C.markCarried(st) + C.dateCountdowns(st) + C.fixDueDates(st);
    const sourced = C.findSources(st, inf);
    if (sourced) console.log(LOG, `${sourced} entr${sourced === 1 ? 'y' : 'ies'} filed under the message they came from`);
    if (C.stampWho(st, inf) || sourced) save();
    const folded = C.foldHeld(st, live, C.settlingKeys(inf, buf()), (k) => inf.find((x) => x.key === k)?.time);
    const linked = C.relinkTimeline(st, inf);
    const moved = C.syncTimes(st, inf); // a date corrected in the tracker
    if (moved) console.log(LOG, `${moved} date(s) followed the tracker`);
    if (n || carried || folded || linked || moved) { save(); changed(); }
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

/** 1.19.2: requests on their way, so that Stop (or leaving the chat) really cancels them. */
const flying = new Set();
const stoppedError = (left) => Object.assign(new Error(left ? 'The chat changed.' : 'Stopped.'), { stopped: true, left: !!left });
/** Cancels what's running. SillyTavern passes the cancel on, so the model stops writing too. */
function stopNow() {
    stopFlag = busy; // only what's running now
    const n = flying.size;
    for (const f of [...flying]) f.cancel(false);
    toastr.info(n || busy ? 'Stopped.' : 'Nothing is running.', 'Chronicle');
}
async function callModel(messages, tokens, o) {
    if (busy && stopFlag) throw stoppedError(false); // stopped between two requests
    const ac = new AbortController(), f = { id: chatId() };
    const cancelled = new Promise((_, no) => { f.cancel = (left) => { no(stoppedError(left)); ac.abort(); }; });
    flying.add(f);
    try {
        const asked = askModel(messages, tokens, { ...o, signal: ac.signal });
        asked.catch(() => {}); // after a cancel nobody is waiting for this one
        return await Promise.race([asked, cancelled]);
    } finally { flying.delete(f); }
}
async function askModel(messages, tokens, { profile = cfg().profile, preset = false, signal = null } = {}) {
    const c = ctx(), s = cfg();
    const all = profiles();
    const p = all.find((x) => x.id === profile) || null;
    if (p && c.ConnectionManagerRequestService) {
        // the profile's preset is left out (it would bring the roleplay's settings); Chronicle sends its own temperature
        const temp = Number(s.temperature);
        let res;
        try {
            res = await c.ConnectionManagerRequestService.sendRequest(p.id, messages, tokens, { extractData: true, includePreset: preset, stream: false, signal }, !preset && Number.isFinite(temp) ? { temperature: temp } : {});
        } catch (e) {
            // SillyTavern only says "API request failed"; the reason is underneath
            const why = e?.cause?.error?.message || e?.cause?.message || (typeof e?.cause === 'string' ? e.cause : '');
            const chars = messages.reduce((n, m) => n + String(m.content || '').length, 0);
            throw new Error(`${e?.message || e}${why && why !== e?.message ? `: ${why}` : ''} (${p.name}, about ${Math.round(chars / 4000)}k tokens sent)`, { cause: e });
        }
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
 * 1.19.1: the next stretch to read. After an unreadable answer (usually cut off for length) the same stretch is
 * asked again in a smaller piece: half, a quarter, an eighth.
 */
function nextBatch(inf, st, o) {
    if (st.retry) {
        const b = C.buildBatch(inf, st, { ...o, budget: Math.max(1500, Math.floor(o.budget / 2 ** Math.min(3, st.retry.n))) });
        if (b?.newKeys[0] === st.retry.k) return b;
        st.retry = null; // the messages changed: start fresh
    }
    return C.buildBatch(inf, st, o);
}
/**
 * Notes an unreadable answer for stretch b. The fourth in a row skips the (by then small) piece, so one bad stretch
 * doesn't hold up everything after it; "Read whole chat" tries skipped messages again. If nothing could be read
 * since the last skip, the model is the problem, not the messages: nothing more is skipped.
 * @returns {boolean} whether it's worth asking again right away
 */
function unreadable(st, b) {
    const k = b.newKeys[0], n = (st.retry?.k === k ? st.retry.n : 0) + 1, where = `#${b.from}–#${b.to}`;
    if (n < 4) {
        st.retry = { k, n };
        st.lastError = `The model's answer for ${where} wasn't readable JSON. It will try again with fewer messages at a time.`;
        return true;
    }
    if (st.skippedLast) {
        st.retry = { k, n: 4 };
        st.lastError = `The model's answers for ${where} still aren't readable. Check Chronicle's reading model and its response length; nothing more is skipped until an answer can be read.`;
        return false;
    }
    st.skipped = [...new Set([...(st.skipped || []), ...b.newKeys])];
    for (const x of b.newKeys) st.done[x] = 1;
    st.retry = null; st.skippedLast = true;
    st.lastError = `Skipped ${where}: four answers in a row weren't readable. "Read whole chat" tries them again.`;
    return true;
}

/**
 * Reads what's waiting. Normal runs read one batch once `everyN` messages are waiting; `all` keeps going
 * until everything is read (Read now, Read whole chat).
 */
async function run({ all = false, force = false, settle = false } = {}) {
    const s = cfg();
    // settle (Chapters, before a chapter ends): the newest messages are read too, without waiting to settle
    const B = settle ? 0 : buf(), HB = settle ? false : s.holdBack;
    if (leakJob) await leakJob.catch(() => {}); // the check of the newest reply goes first: it's short, and you're reading it now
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
    if (C.lapseThreads(st, storyNowAt()) + C.expireFacts(st, storyNowAt())) { save(); changed(); }
    const waiting = C.pendingIndices(info(), st, HB, B).length;
    if (!force && !all && waiting < s.everyN) {
        await writeScenes();
        // 1.12.2: a bare title doesn't wait for the next reading to get its details
        if (C.detailTargets(getState() || st).some((e) => C.isLabel(e.event))) await detailTimeline();
        return;
    }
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
            const b = nextBatch(inf, st, { holdBack: all ? false : HB, buffer: B, budget: s.budget });
            if (!b) break;
            progress.text = `Reading messages #${b.from}–#${b.to}…`;
            changed();
            const msgs = C.readRequest({ user: ctx().name1, char: ctx().name2, known: C.knownBlock(withShelf(st), b.text, 40, storyNowAt()), batch: b.text, ownership: ownership() });
            const raw = await callModel(msgs, s.tokens);
            if (chatId() !== id) throw new Error('The chat changed while reading; nothing was saved.');
            const data = C.parseJson(raw);
            st = getState();
            if (!data) {
                console.warn(LOG, 'unreadable answer', raw);
                const again = unreadable(st, b);
                save();
                if (all && again) continue;
                if (all) toastr.warning(st.lastError, 'Chronicle');
                break;
            }
            // messages deleted while the model was reading don't get memories
            const live = new Set(info().map((x) => x.key));
            const at = { byNum: b.byNum, newKeys: b.newKeys.filter((k) => live.has(k)), lastNew: b.lastNew, timeOf: (n) => inf[n]?.time || '', absOf: (n) => inf[n]?.abs ?? null, offOf: (n) => inf[n]?.off || 0, zoneOf: (n) => inf[n]?.zone ?? null, hereOf: (n) => inf[n]?.here || null, names: storyNames(), archived: [...(archiveNow()?.memories || []), ...(archiveNow()?.shelf || []).filter((m) => st.shelf.includes(C.uidOf(m)))] };
            C.bringBack(st, archiveNow(), (Array.isArray(data.memories) ? data.memories : []).filter((x) => x?.op === 'update' || x?.op === 'retire').map((x) => x.id));
            if (!at.newKeys.length) continue;
            if (!live.has(b.byNum[at.lastNew])) at.lastNew = Number(Object.keys(b.byNum).reverse().find((n) => at.newKeys.includes(b.byNum[n])));
            const before = new Map(st.memories.map((m) => [m.id, { len: m.v.length, retired: !!m.retired, created: m.created }]));
            const r = C.applyReading(st, data, at);
            C.unifyNames(st, storyNames());
            C.findSources(st, inf);
            C.stampWho(st, inf);
            // what this reading wrote: new memories, and ones it changed or brought back
            const touched = new Map();
            for (const m of st.memories) {
                if (m.retired) continue;
                const was = before.get(m.id);
                if (!was || was.created !== m.created) touched.set(m.id, { isNew: true });
                else if (m.v.length > was.len || was.retired) touched.set(m.id, { isNew: false, before: was.len, wasRetired: was.retired });
            }
            for (const k of at.newKeys) st.done[k] = 1;
            st.lastRun = Date.now();
            st.lastError = null;
            st.retry = null; st.skippedLast = false;
            save();
            console.log(LOG, `read #${b.from}–#${b.to}`, r);
            changed();
            await checksAfterReading(b, inf, at, touched);
            if (chatId() !== id) return;
            rounds++;
            await writeScenes();
        } while ((all || rounds < 2) && !stopFlag && C.pendingIndices(info(), getState(), all ? false : HB, B).length >= (all ? 1 : s.everyN));
    } catch (e) {
        // 1.19.1: another chat is open now: the error belongs to the one that was left, so it isn't written here
        if (chatId() !== id) console.log(LOG, 'reading dropped: the chat changed', e?.message || e);
        else if (e?.stopped) console.log(LOG, 'reading stopped');
        else {
            console.error(LOG, e);
            const st2 = getState();
            if (st2) { st2.lastError = e?.message || String(e); save(); }
            toastr.warning(`Chronicle couldn't read the latest messages: ${String(e?.message || e)}`, 'Chronicle');
        }
    } finally {
        busy = false; progress.text = '';
        updateInjection();
        changed();
    }
    if (s.autoTidy && !stopFlag) await tidy({ max: 1 });
    if (!stopFlag) compactSoon(1000);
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
            C.markTidied(getState(), t.kind);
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

/** 1.8.1, wider in 1.16: after a reading, everything still open (threads, plans, promises, dated facts) against the same messages and the timeline. */
async function checkThreads(b, inf, at, asked = false) {
    if ((!cfg().threadCheck && !asked) || stopFlag) return;
    const id = chatId();
    const st = getState();
    if (!st) return;
    try {
        progress.text = 'Checking what\'s finished and what\'s planned…';
        changed();
        const lines = C.timeLines(inf);
        // the story's time as these messages have it: a plan from them is still ahead even when the chat has moved on a little
        const raw = await callModel(C.looseEndsRequest(st, { user: ctx().name1, char: ctx().name2, batch: b.text, now: storyNow(), lines }), 2200);
        if (chatId() !== id) return;
        const shown = new Set([...Object.keys(b.byNum).map(Number), ...lines.map((x) => x.i)]);
        const r = C.applyLooseEnds(getState(), C.parseJson(raw), { info: info(), shown, nowAt: storyNowAt() });
        if (!r) { console.warn(LOG, 'loose ends unreadable', raw); return null; }
        // what's planned, asked by itself
        if (!stopFlag) {
            const p = await askPlans(b, id);
            if (p === undefined) return;
            if (p) { r.plans += p.plans; r.refused += p.refused; }
        }
        console.log(LOG, 'loose ends', r);
        if (r.closed || r.merged || r.updated || r.done || r.plans) { C.stampWho(getState(), info()); save(); changed(); }
        return r;
    } catch (e) {
        console.warn(LOG, 'loose ends check failed', e);
        return null;
    }
}
/** What's planned, asked by itself (1.16.1). Returns the result, null when unreadable, undefined when the chat changed. */
async function askPlans(b, id) {
    const ahead = C.planLines(info());
    const raw = await callModel(C.plansRequest(getState(), { user: ctx().name1, char: ctx().name2, batch: b.text, now: storyNow(), lines: ahead }), 1000);
    if (chatId() !== id) return undefined;
    const p = C.applyLooseEnds(getState(), C.parseJson(raw), { info: info(), shown: new Set([...Object.keys(b.byNum).map(Number), ...ahead.map((x) => x.i)]), nowAt: storyNowAt() });
    if (!p) console.warn(LOG, 'plans unreadable', raw);
    return p;
}

/**
 * 1.17.0: the checks after a reading. With combineChecks, the memory check, who knows what, loose ends and the
 * timeline check go in one request (the messages sent once); a check whose answer is missing or unusable is then
 * asked on its own, as before. Plans and the timeline details stay requests of their own.
 */
async function checksAfterReading(b, inf, at, touched) {
    const s = cfg();
    if (!s.combineChecks) {
        await checkMemories(b, touched);
        await checkThreads(b, inf, at);
        await detailTimeline();
        await checkTimeline();
        await checkWho(b);
        return;
    }
    if (stopFlag) return;
    const id = chatId(), u = ctx().name1, ch = ctx().name2;
    const st = getState();
    if (!st) return;
    const parts = [];
    let memItems = [], who = null, lines = [], sig = null;
    const markWho = () => { const s2 = getState(); s2.whoDone = s2.whoDone || {}; for (const k of b.newKeys) s2.whoDone[k] = 1; save(); };
    if (s.memoryCheck && touched.size) {
        memItems = st.memories.filter((m) => touched.has(m.id) && !m.pin).map((m) => ({ id: m.id, type: m.type, about: m.about || [], text: C.current(m) }));
        if (memItems.length) parts.push(C.checkPart('memories', C.memoryCheckRequest({ user: u, char: ch, items: memItems, others: C.memoryCheckContext(st, memItems), batch: C.BATCH_MARK }), { check: [] }));
    }
    if (s.whoKnows && s.whoCheck) {
        C.stampWho(st, inf);
        who = C.whoCandidates(withShelf(st), inf, b);
        if (!who.items.length) { markWho(); who = null; }
        else parts.push(C.checkPart('who', C.whoRequest({ user: u, char: ch, items: who.items, batch: C.BATCH_MARK, cast: C.castOf(inf) }), { learned: [], missed: [] }));
    }
    if (s.threadCheck) {
        lines = C.timeLines(inf);
        parts.push(C.checkPart('loose_ends', C.looseEndsRequest(st, { user: u, char: ch, batch: C.BATCH_MARK, now: storyNow(), lines }), { items: [] }));
    }
    if (s.timelineCheck) {
        const vis = C.visibleTimeline(st);
        sig = vis.slice(-25).map((e) => e.id).join(',');
        if (vis.length >= 2 && sig !== tlSeen) parts.push(C.checkPart('timeline', C.timelineCheckRequest(st, { user: u, char: ch }), { merge: [] }));
    }

    let data = null;
    const solo = new Set(parts.map((p) => p.key));
    if (parts.length >= 2) {
        try {
            progress.text = `Checking what this reading wrote (${parts.length} checks in one request)…`;
            changed();
            // who knows what needs the messages with who was in each scene; the others read them the same way
            const raw = await callModel(C.combinedCheckRequest(parts, { user: u, char: ch, batch: who ? who.text : b.text }), Math.min(6000, 1200 + parts.length * 1200));
            if (chatId() !== id) return;
            data = C.parseJson(raw);
            if (!data) console.warn(LOG, 'combined check unreadable', raw);
        } catch (e) {
            console.warn(LOG, 'combined check failed', e);
        }
    }
    const got = {};
    for (const p of parts) {
        const a = C.partAnswer(data, p);
        if (!a) continue;
        try {
            if (p.key === 'memories') {
                const r = C.applyMemoryCheck(getState(), a, touched);
                if (!r) continue;
                got.memories = r;
                if (r.fixed || r.dropped) { save(); changed(); }
            } else if (p.key === 'who') {
                C.bringBack(getState(), archiveNow(), (Array.isArray(a.learned) ? a.learned : []).map((x) => x?.id));
                const r = C.applyWho(getState(), a, { info: info(), b, ids: who.items.map((x) => x.id) });
                if (!r) continue;
                got.who = r;
                markWho();
                if (r.learned || r.missed) changed();
            } else if (p.key === 'loose_ends') {
                const shown = new Set([...Object.keys(b.byNum).map(Number), ...lines.map((x) => x.i)]);
                const r = C.applyLooseEnds(getState(), a, { info: info(), shown, nowAt: storyNowAt() });
                if (!r) continue;
                got.loose_ends = r;
                if (r.closed || r.merged || r.updated || r.done || r.plans) { C.stampWho(getState(), info()); save(); changed(); }
            } else if (p.key === 'timeline') {
                const r = C.applyTimelineCheck(getState(), a);
                if (!r) continue;
                got.timeline = r;
                tlSeen = C.visibleTimeline(getState()).slice(-25).map((e) => e.id).join(',');
                if (r.merged) { save(); changed(); }
            }
            solo.delete(p.key);
        } catch (e) {
            console.warn(LOG, `combined check: ${p.key} failed`, e);
        }
    }
    if (parts.length >= 2) console.log(LOG, 'combined check', got, solo.size ? `asked again on their own: ${[...solo].join(', ')}` : '');

    // anything missing (or a single check) is asked on its own, as before
    if (solo.has('memories')) await checkMemories(b, touched);
    if (solo.has('loose_ends')) await checkThreads(b, inf, at);
    else if (s.threadCheck && !stopFlag) {
        try {
            const p = await askPlans(b, id);
            if (p === undefined) return;
            if (p?.plans) { C.stampWho(getState(), info()); save(); changed(); }
        } catch (e) { console.warn(LOG, 'plans check failed', e); }
    }
    await detailTimeline();
    if (solo.has('timeline')) await checkTimeline();
    if (solo.has('who')) await checkWho(b);
}

/** The same check on demand (⋯ menu, /chronicle ends), against the newest messages. */
/** Closes what's finished, without a word (before a chapter ends). @returns {boolean} false: stopped */
async function closeFinished() {
    if (busy || !getState()) return true;
    busy = true; stopFlag = false;
    try { reconcileNow(); await endsRound(); return !stopFlag; } finally { busy = false; progress.text = ''; updateInjection(); changed(); }
}
function endsRound() {
    const inf = info(), xs = inf.filter((x) => x.usable).slice(-8);
    const b = { byNum: Object.fromEntries(xs.map((x) => [x.i, x.key])), text: xs.map((x) => `#${x.i} · ${x.name}${x.time ? ` · ${x.time}` : ''}\n${x.text.length > 3000 ? `${x.text.slice(0, 3000)} […]` : x.text}`).join('\n\n') };
    return checkThreads(b, inf, null, true);
}
async function checkEndsNow() {
    if (busy) return toastr.info('Chronicle is already reading.', 'Chronicle');
    if (!getState()) return toastr.info('Chronicle hasn\'t started in this chat.', 'Chronicle');
    busy = true; stopFlag = false;
    let r = null;
    try {
        reconcileNow();
        r = await endsRound();
    } finally { busy = false; progress.text = ''; updateInjection(); changed(); }
    if (stopFlag) return;
    if (!r) return toastr.warning('The reading model\'s answer couldn\'t be used. Nothing was changed.', 'Chronicle');
    const n = (k, w) => (k ? `${k} ${w}` : '');
    toastr.success([n(r.closed + r.done, 'finished'), n(r.updated, 'brought up to date'), n(r.merged, 'merged'), n(r.plans, r.plans === 1 ? 'new plan' : 'new plans')].filter(Boolean).join(', ') || 'Nothing to change.', 'Chronicle');
}

// ───────────────────────────── the leak check (1.16) ─────────────────────────────

let leakJob = null, leakTimer = null;
const leakSeen = new Set();
function leakSoon() {
    clearTimeout(leakTimer);
    leakTimer = setTimeout(() => { if (!leakJob) leakJob = checkLeaks().catch((e) => { console.warn(LOG, 'leak check failed', e); }).finally(() => { leakJob = null; }); }, 700);
}
/** The newest reply, against what its characters weren't there for. Flags lines under the message; never changes or swipes it. */
async function checkLeaks(asked = false) {
    const s = cfg();
    if (!s.enabled || !hasChat() || (!asked && (!s.leakCheck || !s.whoKnows))) return null;
    const id = chatId(), st = getState();
    freshInfo();
    const inf = info(), x = inf[inf.length - 1];
    if (!st || !x?.usable || x.user || x.text.length < 40) return null;
    if (!asked && (leakSeen.has(x.key) || st.leaks[x.key])) return null;
    leakSeen.add(x.key);
    C.stampWho(st, inf);
    const c = C.leakContext(st, inf, x.i, ctx().name1);
    if (!c) return [];
    const raw = await callModel(C.leakRequest(c, { user: ctx().name1, char: ctx().name2 }), 900);
    if (chatId() !== id || !info().some((y) => y.key === x.key)) return null;
    const found = C.readLeaks(c, C.parseJson(raw));
    if (!found) { console.warn(LOG, 'leak check unreadable', raw); return null; }
    console.log(LOG, `leak check of #${x.i}`, found);
    const st2 = getState();
    if (found.length) st2.leaks[x.key] = found; else delete st2.leaks[x.key];
    const keys = Object.keys(st2.leaks);
    for (const k of keys.slice(0, Math.max(0, keys.length - 30))) delete st2.leaks[k];
    save();
    renderLeaks();
    return found;
}
async function checkLeaksNow() {
    if (busy || leakJob) return toastr.info('Chronicle is busy; try again in a moment.', 'Chronicle');
    const x = info().slice(-1)[0];
    if (!x || x.user) return toastr.info('The newest message is yours. This checks the newest reply.', 'Chronicle');
    leakJob = checkLeaks(true);
    try {
        const r = await leakJob;
        if (!r) toastr.warning('The reading model\'s answer couldn\'t be used.', 'Chronicle');
        else if (!r.length) toastr.success('Nothing in the newest reply looks like a leak.', 'Chronicle');
    } catch (e) { if (!e?.stopped) toastr.warning(`Couldn't check the reply: ${String(e?.message || e)}`, 'Chronicle'); } finally { leakJob = null; }
}
/** The note under a flagged reply. Belongs to that exact text: another swipe or an edit doesn't carry it. */
function renderLeaks() {
    $('#chat .chr-leak').remove();
    const st = getState();
    if (!st || !cfg().enabled || !Object.keys(st.leaks || {}).length) return;
    for (const x of info()) {
        const list = st.leaks[x.key]?.filter((y) => y.strict), m = ctx().chat?.[x.i];
        // a new swipe is on its way: until it's written, the chat still holds the text of the one before
        if (!list?.length || (Array.isArray(m?.swipes) && m.swipe_id >= m.swipes.length)) continue;
        const $m = $(`#chat .mes[mesid="${x.i}"] .mes_block`);
        if (!$m.length) continue;
        const why = (y) => (y.msg != null ? `${esc(y.who)} wasn't there for <button type="button" class="chr-leak-go" data-go="${Number(y.msg)}">#${Number(y.msg)}</button>` : `${esc(y.who)} hasn't been told`);
        $m.append(`<div class="chr-leak" data-key="${esc(x.key)}"><i class="fa-solid fa-user-secret" aria-hidden="true"></i><div class="chr-leak-list">${list.map((y) => `<div><b>${esc(y.who)}</b> may not know this: <q>${esc(y.line)}</q><small>${y.what ? `${esc(y.what)}. ` : ''}${why(y)}.</small></div>`).join('')}</div><button type="button" class="chr-leak-ok" title="Hide this note">It's fine</button></div>`);
    }
}
$(document).on('click', '#chat .chr-leak-ok', function () { const st = getState(); if (!st) return; delete st.leaks[this.closest('.chr-leak').dataset.key]; save(); renderLeaks(); });
$(document).on('click', '#chat .chr-leak-go', function () {
    const el = document.querySelector(`#chat .mes[mesid="${Number(this.dataset.go)}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else toastr.info(`Message #${Number(this.dataset.go)} isn't loaded. Scroll up and choose "Show more messages" first.`, 'Chronicle');
});

/** 1.10.1: after a reading, the memories it wrote, against the same messages: right doer, really new. */
async function checkMemories(b, touched) {
    if (!cfg().memoryCheck || stopFlag || !touched.size) return;
    const id = chatId();
    const st = getState();
    const items = st.memories.filter((m) => touched.has(m.id) && !m.pin).map((m) => ({ id: m.id, type: m.type, about: m.about || [], text: C.current(m) }));
    if (!items.length) return;
    try {
        progress.text = `Checking ${items.length} new memor${items.length === 1 ? 'y' : 'ies'}…`;
        changed();
        const raw = await callModel(C.memoryCheckRequest({ user: ctx().name1, char: ctx().name2, items, others: C.memoryCheckContext(st, items), batch: b.text }), 1500);
        if (chatId() !== id) return;
        const r = C.applyMemoryCheck(getState(), C.parseJson(raw), touched);
        if (!r) { console.warn(LOG, 'memory check unreadable', raw); return; }
        console.log(LOG, 'memory check', r);
        if (r.fixed || r.dropped) { save(); changed(); }
    } catch (e) {
        console.warn(LOG, 'memory check failed', e);
    }
}

/**
 * 1.10.3: timeline entries that only say THAT something happened get WHAT happened, from the messages they came
 * from (one request, up to ~14,000 characters of messages; the rest wait for the next reading).
 */
let detailing = false;
async function detailTimeline() {
    if (!cfg().timelineDetail || stopFlag || detailing) return;
    const id = chatId();
    const st = getState();
    if (!st) return;
    const list = info().filter((x) => x.usable), byKey = new Map(list.map((x) => [x.key, x]));
    const targets = C.detailTargets(st).filter((e) => byKey.has(e.k));
    if (!targets.length) return;
    const msgs = new Map(), pick = [];
    let size = 0;
    for (const e of targets) {
        if (!msgs.has(e.k)) {
            const x = byKey.get(e.k);
            const t = x.text.length > 7000 ? `${x.text.slice(0, 7000)} […]` : x.text;
            if (size && size + t.length > 14000) continue;
            // the two before it: the offer an answer is about is often a message earlier
            const j = list.indexOf(x);
            for (const y of list.slice(Math.max(0, j - 2), j)) {
                if (msgs.has(y.key) || targets.some((o) => o.k === y.key)) continue;
                const b = y.text.length > 2500 ? `[…] ${y.text.slice(-2500)}` : y.text;
                msgs.set(y.key, `#${y.i} · ${y.name} (before)\n${b}`);
                size += b.length;
            }
            msgs.set(e.k, `#${x.i} · ${x.name}${x.time ? ` · ${x.time}` : ''}\n${t}`);
            size += t.length;
        }
        pick.push(e);
        if (pick.length >= 12) break;
    }
    detailing = true;
    try {
        progress.text = `Adding details to ${pick.length} timeline entr${pick.length === 1 ? 'y' : 'ies'}…`;
        changed();
        const raw = await callModel(C.timelineDetailRequest({ user: ctx().name1, char: ctx().name2, entries: pick, messages: [...msgs.values()].join('\n\n') }), 1600);
        if (chatId() !== id) return;
        const r = C.applyTimelineDetail(getState(), C.parseJson(raw), pick.map((e) => e.id));
        if (!r) { console.warn(LOG, 'timeline details unreadable', raw); return; }
        console.log(LOG, 'timeline details', r);
        save(); changed();
    } catch (e) {
        console.warn(LOG, 'timeline details failed', e);
    } finally {
        detailing = false;
        if (!busy && progress.text) { progress.text = ''; changed(); }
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

/**
 * 1.11: after a reading, who found out about something they weren't there for (and who slept through something).
 * @returns {boolean} whether the stretch was checked
 */
async function checkWho(b) {
    if (!cfg().whoKnows || !cfg().whoCheck || stopFlag) return false;
    const id = chatId();
    const st = getState(), inf = info();
    if (!st) return false;
    C.stampWho(st, inf);
    const mark = () => { const s2 = getState(); s2.whoDone = s2.whoDone || {}; for (const k of b.newKeys) s2.whoDone[k] = 1; save(); };
    const w = C.whoCandidates(withShelf(st), inf, b);
    if (!w.items.length) { mark(); return true; }
    try {
        progress.text = `Checking who knows what in #${b.from}–#${b.to}…`;
        changed();
        const raw = await callModel(C.whoRequest({ user: ctx().name1, char: ctx().name2, items: w.items, batch: w.text, cast: C.castOf(inf) }), 1500);
        if (chatId() !== id) return false;
        const said = C.parseJson(raw);
        C.bringBack(getState(), archiveNow(), (Array.isArray(said?.learned) ? said.learned : []).map((x) => x?.id));
        const r = C.applyWho(getState(), said, { info: info(), b, ids: w.items.map((x) => x.id) });
        if (!r) { console.warn(LOG, 'knowledge check unreadable', raw); return false; }
        console.log(LOG, 'knowledge check', r);
        mark();
        if (r.learned || r.missed) changed();
        return true;
    } catch (e) {
        console.warn(LOG, 'knowledge check failed', e);
        return false;
    }
}
/** Stretches of read messages the knowledge check hasn't seen (from before 1.11, or that failed). */
function nextWhoBatch() {
    const st = getState(), inf = info();
    if (!st) return null;
    const skip = { ...(st.whoDone || {}) };
    for (const x of inf) if (!st.done[x.key]) skip[x.key] = 1;
    return C.buildBatch(inf, { done: skip }, { holdBack: false, budget: cfg().budget });
}
/** Menu: goes through the messages already read and works out who was told what. */
async function checkWhoAll() {
    if (busy) return toastr.info('Chronicle is already reading.', 'Chronicle');
    const st = getState();
    if (!st) return toastr.info('Chronicle hasn\'t started in this chat.', 'Chronicle');
    if (!cfg().whoKnows || !cfg().whoCheck) return toastr.info('Switch on "who knows what" and its check in Chronicle\'s settings first.', 'Chronicle');
    const n = info().filter((x) => x.usable && st.done[x.key] && !st.whoDone?.[x.key]).length;
    const again = !n;
    const total = n || info().filter((x) => x.usable && st.done[x.key]).length;
    if (!total) return toastr.info('Nothing has been read yet.', 'Chronicle');
    const chars = info().filter((x) => x.usable && st.done[x.key] && (again || !st.whoDone?.[x.key])).reduce((a, x) => a + x.text.length, 0);
    const ok = await ctx().Popup.show.confirm('Work out who was told what?', `${again ? 'Every message was checked already; this checks them again. ' : ''}Who was in each scene is already filled in from the tracker. This goes through ${total} messages (about ${Math.max(1, Math.ceil(chars * 1.35 / cfg().budget))} requests to the reading model) to find who was told, read or overheard something later. Memories aren't changed. You can keep chatting meanwhile.`);
    if (!ok) return;
    if (again) st.whoDone = {};
    busy = true; stopFlag = false;
    const id = chatId();
    let done = 0, failed = 0;
    try {
        let b;
        while (!stopFlag && (b = nextWhoBatch())) {
            const good = await checkWho(b);
            if (chatId() !== id) return;
            if (good) { done++; failed = 0; continue; }
            if (++failed >= 2) break;
        }
    } finally {
        busy = false; progress.text = '';
        changed();
    }
    if (failed && !stopFlag) toastr.warning("The reading model's answers couldn't be used. What was found so far is kept; run it again to go on from there.", 'Chronicle');
    else if (!stopFlag) toastr.success('Worked out who was told what.', 'Chronicle');
}

/** 1.12: asks the reading model which loose memories are details of one thing. @returns proposals, or null */
async function suggestBundles() {
    if (busy) { toastr.info('Chronicle is already reading.', 'Chronicle'); return null; }
    const st = getState();
    if (!st) return null;
    const { loose, messages } = C.bundleRequest(st, { user: ctx().name1, char: ctx().name2 });
    if (loose.length < 3) { toastr.info('There are too few loose memories to bundle.', 'Chronicle'); return null; }
    busy = true; stopFlag = false;
    const id = chatId();
    progress.text = 'Looking for memories that belong together…';
    changed();
    try {
        const raw = await callModel(messages, 2500);
        if (chatId() !== id || stopFlag) return null;
        const out = C.readBundles(getState(), C.parseJson(raw), loose, C.castOf(info()));
        if (!out) { console.warn(LOG, 'bundle answer unreadable', raw); toastr.warning("The reading model's answer couldn't be used. Try again, or pick the memories yourself.", 'Chronicle'); return null; }
        console.log(LOG, 'bundle proposals', out);
        return out;
    } catch (e) {
        if (e?.stopped) return null;
        console.warn(LOG, 'bundle request failed', e);
        toastr.warning(`Couldn't ask for bundles: ${String(e?.message || e)}`, 'Chronicle');
        return null;
    } finally {
        busy = false; progress.text = '';
        changed();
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
            const raw = await callModel(C.sceneRequest({ user: ctx().name1, char: ctx().name2, transcript: C.sceneTranscript(inf, sc) }), 1400);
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
        if (ch.meta?.chronicle) {
            const old = C.normalizeState(structuredClone(ch.meta.chronicle));
            // its shelf belongs to its own story file: those memories come along as ordinary ones
            if (old.shelf.length && old.storyId) { const a = await fetchArchive(old.storyId); for (const m of C.shelfOf(old, a)) C.unshelve(old, a, C.uidOf(m)); }
            C.mergeEarlier(acc, old);
            continue;
        }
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
                const raw = await callModel(C.sceneRequest({ user: ctx().name1, char: ctx().name2, transcript: C.sceneTranscript(inf, sc) }), 1400);
                if (chatId() !== id) throw new Error('The chat changed while reading; nothing was saved.');
                const data = C.parseJson(raw);
                if (data) C.addScene(acc, sc, inf, data);
            }
        }
        C.stampWho(acc, inf);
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
    try { chapters = await earlierChapters(); } catch (e) { toastr.warning(String(e?.message || e), 'Chronicle'); return false; }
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
        // 1.10: no tidy round here (it used to cut the fresh memory down hard); duplicates were skipped while merging
        toastr.success(`Brought in from ${chapters.map((x) => x.name).join(', ')}: ${r.memories} memories, ${r.threads} threads, ${r.events} timeline events, ${r.scenes} scenes.`, 'Chronicle', { timeOut: 10000 });
        return true;
    } catch (e) {
        if (e?.stopped) { toastr.info("Nothing from the earlier chapters was saved; run it again when you're ready.", 'Chronicle'); return false; }
        console.error(LOG, e);
        toastr.warning(String(e?.message || e), 'Chronicle');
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
    for (const k of st.skipped || []) delete st.done[k]; // 1.19.1: stretches that couldn't be read get another go
    st.skipped = []; st.retry = null; st.skippedLast = false;
    save();
    await run({ all: true, force: true });
    if (!stopFlag) toastr.success('Chronicle finished reading this chat.', 'Chronicle');
}

// ───────────────────────────── clear and start over (1.10.4) ─────────────────────────────

const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

/**
 * Empties this chat's memory (optionally keeping what you made yourself and the Tracker's timeline entries,
 * which can't be read again) and reads the chat again. The old memory is saved to a file first, so the clear
 * can be undone. The cleared chat starts a new archive: the old one stays for other chapters and branches.
 */
async function clearMemory() {
    if (busy) return toastr.info('Stop the reading first.', 'Chronicle');
    if (!hasChat()) return toastr.warning('Open a one-on-one chat first.', 'Chronicle');
    const st0 = getState();
    if (!st0) return toastr.info('There is nothing to clear in this chat.', 'Chronicle');
    const c = ctx();
    const isMine = { m: (m) => m.pin || m.origin === 'manual', t: (t) => t.origin === 'manual', e: (e) => e.origin === 'manual' || e.origin === 'import' };
    const mine = st0.memories.filter(isMine.m).length + st0.threads.filter(isMine.t).length + st0.timeline.filter(isMine.e).length;
    const trk = st0.timeline.filter((e) => e.origin === 'tracker').length;
    const ch = c.chatMetadata.chapters;
    const earlierCh = ch?.n > 1 && ch?.prev;
    const n = info().filter((x) => x.usable).length;
    const html = `<h3>Clear Chronicle's memory for this chat?</h3>
        <p>This removes all ${st0.memories.length} memories, ${st0.threads.length} threads, ${st0.timeline.length} timeline entries and ${st0.scenes.length} scenes${earlierCh ? ', including what was carried over from earlier chapters' : ''}. A copy is saved first, so you can undo it from the menu.</p>
        <label class="checkbox_label"><input type="checkbox" id="chr_cl_mine" checked><span>Keep what I made myself (${mine}: pinned memories, threads and timeline entries I added)</span></label>
        <label class="checkbox_label"><input type="checkbox" id="chr_cl_trk" checked><span>Keep the timeline entries from Tracker's Milestones (${trk}; they can't be read again)</span></label>
        ${earlierCh ? `<label class="checkbox_label"><input type="checkbox" id="chr_cl_earlier" checked><span>Read the earlier chapters again first, so their memory comes back</span></label>` : ''}
        <label class="checkbox_label"><input type="checkbox" id="chr_cl_read" checked><span>Then read the whole chat again (${n} messages, about ${Math.ceil((n * 1500) / cfg().budget)} requests)</span></label>`;
    const opt = {};
    const p = new c.Popup(html, c.POPUP_TYPE.CONFIRM, '', {
        okButton: 'Clear', cancelButton: 'Cancel',
        onClosing: (pp) => { const $d = $(pp.dlg); for (const k of ['mine', 'trk', 'earlier', 'read']) opt[k] = !!$d.find(`#chr_cl_${k}`).prop('checked'); return true; },
    });
    if ((await p.show()) !== c.POPUP_RESULT.AFFIRMATIVE) return;

    // the copy first: no copy, no clear
    const backup = `chronicle-backup-${C.storyIdOf(st0)}-${stamp()}.json`;
    try {
        const res = await fetch('/api/files/upload', { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ name: backup, data: toBase64(JSON.stringify(st0)) }) });
        if (!res.ok) throw new Error(String(res.status));
    } catch (e) {
        console.warn(LOG, 'backup failed', e);
        return toastr.error("Couldn't save a copy of the memory first, so nothing was cleared.", 'Chronicle');
    }

    const st = C.emptyState();
    Object.assign(st, { chatId: chatId(), chapterN: ch?.n ?? null, startedAt: Date.now(), backup });
    st.nextId = { ...st0.nextId };            // new ids never reuse old ones (the copy still has those)
    st.breaks = { ...(st0.breaks || {}) };    // scene breaks you set by hand
    st.bundles = (st0.bundles || []).map((b) => ({ ...b })); // the subjects stay, so what's read again is filed under them
    if (opt.mine) {
        st.memories = st0.memories.filter(isMine.m).map((m) => ({ ...m, retired: false }));
        st.threads = st0.threads.filter(isMine.t);
        st.timeline = st0.timeline.filter(isMine.e);
    }
    if (opt.trk) {
        st.timeline = C.sortTimeline([...st.timeline, ...st0.timeline.filter((e) => e.origin === 'tracker' && !e.hidden)]);
        st.held = st0.held || [];
    }
    st.imported = st0.imported || [];
    c.chatMetadata[META] = st;
    arch.story = null; arch.data = null;
    freshInfo();
    await saveNow();
    changed();
    toastr.success('Memory cleared. "Undo the last clear" in the menu brings it back.', 'Chronicle');
    if (opt.earlier && !(await readEarlierChapters({ ask: false }))) return;
    if (opt.read) {
        const s2 = getState();
        s2.startKey = null; s2.startTime = null;
        save();
        await run({ all: true, force: true });
        if (!stopFlag) toastr.success('Chronicle finished reading this chat again.', 'Chronicle');
    }
}

/** Puts back the memory as it was before the last clear (from the copy saved then). */
async function restoreCleared() {
    if (busy) return toastr.info('Stop the reading first.', 'Chronicle');
    const st = getState();
    if (!st?.backup) return toastr.info('There is no clear to undo in this chat.', 'Chronicle');
    const c = ctx();
    const p = new c.Popup('<h3>Undo the last clear?</h3><p>The memory goes back to how it was before you cleared it. Anything read since then is replaced.</p>', c.POPUP_TYPE.CONFIRM, '', { okButton: 'Undo the clear', cancelButton: 'Cancel' });
    if ((await p.show()) !== c.POPUP_RESULT.AFFIRMATIVE) return;
    try {
        const res = await fetch(`/user/files/${st.backup}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        const old = C.normalizeState(await res.json());
        c.chatMetadata[META] = old;
        arch.story = null; arch.data = null;
        freshInfo();
        await saveNow();
        changed();
        loadArchive();
        toastr.success('The memory is back as it was before the clear.', 'Chronicle');
    } catch (e) {
        console.warn(LOG, 'restore failed', e);
        toastr.error(`Couldn't read the saved copy (${st.backup}).`, 'Chronicle');
    }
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
    return C.storyBlock(st, { summed: CH.summedChapters(), cover: CH.coverText(), carried: carryNow(), scenes: s.sceneCount, olderScenes: Number(s.olderScenes) || 0, timeline: s.timelineMax, ownership: ownership(), now: s.relativeTimes ? (last?.time || '') : '', nowAt: s.relativeTimes ? (last?.abs ?? null) : null, zones: s.relativeTimes && zones, who: s.whoKnows ? C.castOf(inf) : null });
}
/** 1.19: with a page per character, important carried memories are recalled like any other instead of always sent. */
const carryNow = () => (CH.coverText() ? 0 : Number(cfg().carryMax) || 0);
function recallText(st) {
    const v = withShelf(st), text = recentText(cfg().recallScan);
    const mem = C.recallBlock(v, text, cfg().recallMax, cfg().relativeTimes ? storyNowAt() : '', cfg().whoKnows ? C.castOf(info()) : null, carryNow());
    const hot = new Set(cfg().passages ? C.pickFor(v, text, 6).flatMap((m) => m.v.map((x) => x.k0).filter(Boolean)) : []);
    return [mem, CH.passageText(hot)].filter(Boolean).join('\n\n');
}
/** 1.11: what the people in the scene know and don't. */
function whoText(st) {
    if (!cfg().whoKnows) return '';
    const text = recentText(cfg().recallScan);
    return C.whoBlock(st, info(), { user: ctx().name1, text, items: C.pickFor(withShelf(st), text, cfg().recallMax) });
}
/**
 * 1.14: SillyTavern calls this with its copy of the chat just before a prompt is built (manifest `generate_interceptor`).
 * Adds the scene notes as narrator lines; the chat itself isn't touched.
 */
globalThis.chronicle_sceneNotes = function (core) {
    // 1.19.1: your new message is only in the chat from here on (GENERATION_AFTER_COMMANDS comes before it's added), and
    // Scribe has made its tracker by now: what's recalled and who's in the scene are worked out again with both
    try { if (cfg().enabled) { freshInfo(); reconcileNow(); updateInjection(); } } catch (e) { console.warn(LOG, 'memory not refreshed before the reply', e); }
    try {
        const s = cfg();
        if (!s.enabled || !s.whoKnows || !(s.whoScenes || s.swapMissed) || !Array.isArray(core) || !getState()) return;
        // the copy leaves out hidden messages (and the one being swiped): find each one's place in the chat
        const chat = ctx().chat, at = [];
        let j = 0;
        for (const x of core) {
            let k = j;
            while (k < chat.length && !(chat[k].send_date === x.send_date && chat[k].name === x.name && !!chat[k].is_user === !!x.is_user)) k++;
            at.push(k < chat.length ? k : -1);
            if (k < chat.length) j = k + 1;
        }
        const max = Math.max(-1, ...at);
        const sent = info().filter((x) => x.i <= max), line = (mes) => ({ name: 'System', is_user: false, is_system: false, send_date: '', mes, extra: { type: 'narrator' } });
        const swaps = s.swapMissed ? C.missedParts(getState(), sent, ctx().name1) : [];
        const put = [...swaps.map((x) => ({ ...x, before: x.from })), ...(s.whoScenes ? C.sceneNotes(sent, ctx().name1) : []).filter((n) => !swaps.some((x) => n.before >= x.from && n.before <= x.to))];
        for (const n of put.sort((a, b) => b.before - a.before)) {
            const p = at.findIndex((k) => k >= n.before);
            if (p < 0) continue;
            let q = p;
            if (n.to != null) while (q < at.length && at[q] >= 0 && at[q] <= n.to) q++;
            if (n.to != null && q === p) continue; // none of it is in this prompt
            core.splice(p, q - p, line(n.text));
            at.splice(p, q - p, n.before);
        }
    } catch (e) { console.warn(LOG, 'scene notes failed', e); }
};
const sceneNoteText = () => (!cfg().whoKnows ? '' : [...(cfg().swapMissed && getState() ? C.missedParts(getState(), info(), ctx().name1).map((n) => `instead of #${n.from}–#${n.to}: ${n.text}`) : []), ...(cfg().whoScenes ? C.sceneNotes(info(), ctx().name1).map((n) => `before #${n.before}: ${n.text}`) : [])].join('\n'));
function reminderText() {
    const s = cfg(), t = s.whoKnows && s.whoRemind ? String(s.whoReminder || '').trim() : '';
    const names = t ? C.newcomerLine(info(), ctx().name1, 12, C.earlierPeople(getState())) : '', away = t ? C.awayLine(info(), ctx().name1, 80, C.earlierPeople(getState())) : '';
    return t ? [ctx().substituteParams?.(t) ?? t, names, away].filter(Boolean).join('\n') : '';
}
function updateInjection() {
    const c = ctx(), s = cfg();
    const st = s.enabled ? getState() : null;
    if (!st) {
        c.setExtensionPrompt(KEY_WHO, '', IN_CHAT, 0, false, 0);
        c.setExtensionPrompt(KEY_REMIND, '', IN_CHAT, 0, false, 0);
        c.setExtensionPrompt(KEY_STORY, '', IN_PROMPT, 0, false, 0);
        c.setExtensionPrompt(KEY_RECALL, '', IN_CHAT, 0, false, 0);
        return;
    }
    C.stampWho(st, info());
    const who = whoText(st);
    c.setExtensionPrompt(KEY_WHO, who, IN_CHAT, 1, false, 0);
    c.setExtensionPrompt(KEY_REMIND, who ? reminderText() : '', IN_CHAT, 0, false, 0);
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
    compactSoon(500);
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
    isBusy: () => busy, progress: () => progress.text, stop: () => stopNow(),
    run: () => run({ force: true }), tidyAll, readWholeChat, checkWhoAll, checkEndsNow, checkLeaksNow, suggestBundles, whoText, reminderText, sceneNoteText, clearMemory, restoreCleared, readEarlierChapters, earlierPending, newScene,
    start: async () => { await startState({ fresh: true }); changed(); },
    carryNow: () => carryNow(),
    archive: () => archiveNow(),
    unshelve: (uid) => { const st = getState(), x = st ? C.unshelve(st, archiveNow(), uid) : null; if (x) save(); return x; },
    chapters: CH,
    archiveLoading: () => !!arch.loading,
    unarchive: (kind, uid) => { const st = getState(), a = archiveNow(); if (!st || !a) return null; const x = C.unarchive(st, a, kind, uid); if (x) save(); return x; },
    importBook: (st) => importMilestoneBook(st), reconcile: () => reconcileNow(), changed,
};
/** Reads everything, the newest messages too: a chapter is ending. */
async function readForChapter() {
    for (let i = 0; busy && i < 1200; i++) await sleep(500);
    const st0 = getState();
    if (!st0) return { unread: 0, error: null };
    // milestones waiting on settling messages go onto the timeline now: the next chapter only has a few of those messages
    const inf = info(), live = new Set(inf.map((x) => x.key));
    if (C.foldHeld(st0, live, new Set(), (k) => inf.find((x) => x.key === k)?.time)) { save(); changed(); }
    // 1.19.2: stretches that were skipped as unreadable get one more go before the chapter ends
    if (st0.skipped?.length) {
        for (const k of st0.skipped) delete st0.done[k];
        st0.skipped = []; st0.retry = null; st0.skippedLast = false;
        save();
    }
    stopFlag = false;
    await run({ all: true, force: true, settle: true });
    const st = getState();
    if (!st) return { unread: 0, error: null, stopped: stopFlag };
    // skipped again: those count as read for the reader, but nothing from them is remembered
    const now = info(), gone = new Set(st.skipped || []);
    const left = [...C.pendingIndices(now, st, false, 0).map((x) => (typeof x === 'object' ? x.i : x)), ...now.filter((x) => x.usable && gone.has(x.key)).map((x) => x.i)].sort((a, b) => a - b);
    return { unread: left.length, from: left[0], to: left[left.length - 1], error: st.lastError || null, stopped: stopFlag };
}

const openPanel = (o) => UI.open(o);

const api = {
    version: 2,
    /** Tracker: is the timeline here (instead of the milestone lorebook) for this chat? */
    timelineActive: () => cfg().enabled && cfg().trackerTimeline && !!getState(),
    /** Tracker: will a reported milestone go to the timeline (Chronicle running here, or about to start)? */
    takesTimeline: () => cfg().enabled && cfg().trackerTimeline && hasChat() && (!!getState() || cfg().autoStart),
    /** Tracker (1.13): does Chronicle find the timeline's entries itself here, so the tracker needn't be asked? */
    writesTimeline: () => api.takesTimeline() && !cfg().trackerMilestones,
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
            : C.addReported(st, reported, k, mesNum, inf[mesNum]?.off || 0, inf[mesNum]?.zone ?? null, inf[mesNum]?.time || '');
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
    /** Chapters, before a chapter ends: reads everything, the settling newest messages too. Returns { unread, error }. */
    readForChapter: () => readForChapter(),
    recapMaterial: () => { const st = getState(); return st ? C.fullText(st, archiveNow()) : ''; },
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
            <small>Nothing from them is remembered yet: they're still in the story model's view, and a swipe, edit or delete there leaves no trace.</small>
            <label class="checkbox_label"><input type="checkbox" data-chr="holdBack"><span>With no settling: wait until you answer the newest reply</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="scenes"><span>Write a short history when a scene ends</span></label>
            <label>A time jump of this many in-story minutes starts a new scene<input class="text_pole" type="number" min="15" max="1440" data-chr="sceneGap"></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="relativeTimes"><span>Show "yesterday", "3 days ago", "in 2 days" next to dates (counted from the tracker's current time)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="timelineCheck"><span>After each reading, merge timeline entries about the same moment</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="timelineDetail"><span>Add the details to timeline entries (what the deal, secret or decision was) while their messages are still in the chat</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="memoryCheck"><span>After each reading, check the new memories (who did it, already recorded)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="combineChecks"><span>Do the checks after a reading in one request (memories, who knows what, what's finished, timeline doubles). Off: one request each</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="threadCheck"><span>After each reading, check what's finished or out of date (threads, promises, dated facts) and note new plans</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="whoKnows"><span>Keep track of who knows what (who was there comes from the tracker), and tell the story model what the people in the scene don't know</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="whoCheck"><span>After each reading, find who was told something later (one small request)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="leakCheck"><span>Check each new reply for things its characters can't know, and flag the line under it (experimental: often wrong; ⋯ → Check the last reply for leaks does one by hand)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="whoScenes"><span>Mark, in the chat that's sent, the parts somebody in the scene wasn't there for (your messages aren't changed)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="passages"><span>When a message refers back to an earlier chapter, send the original lines along (up to about 600 tokens, only when something matches)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="swapMissed"><span>In the chat that's sent, replace older parts nobody in the scene was there for with Chronicle's notes of them (your messages aren't changed; anything Chronicle didn't write down is out of the story model's sight while it's on)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="whoRemind"><span>Remind the story model at the end of the prompt</span></label>
            <label>The reminder<textarea class="text_pole" rows="4" data-chr="whoReminder"></textarea></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="autoTidy"><span>Tidy up by itself when a list gets long (merge duplicates, drop trivia, shorten)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="trackerTimeline"><span>The tracker shows Chronicle's timeline (off: it keeps its own milestones in a lorebook)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="trackerMilestones"><span>Also let the tracker's Milestones field add entries (off: Chronicle writes the timeline by itself)</span></label>
            <label class="checkbox_label"><input type="checkbox" data-chr="takeOverBook"><span>When starting in a chat, move its milestone lorebook entry onto the timeline (the entry is switched off, not deleted)</span></label>
            <details><summary>What the story model sees</summary>
                <label>Story memory goes<select class="text_pole" data-chr="storyWhere"><option value="prompt">With the character description</option><option value="chat">Inside the chat, at a depth</option></select></label>
                <label>Depth (when inside the chat)<input class="text_pole" type="number" min="0" max="50" data-chr="storyDepth"></label>
                <label>Recent scenes shown in full<input class="text_pole" type="number" min="0" max="30" data-chr="sceneCount"></label>
                <label>Important memories from earlier chapters, always sent (0: only when mentioned)<input class="text_pole" type="number" min="0" max="80" data-chr="carryMax"></label>
                <label>Newest chapter summaries that are always on (older ones: by keyword)<input class="text_pole" type="number" min="0" max="10" data-chr="chapterAlways"></label>
                <label>Earlier scenes listed by title<input class="text_pole" type="number" min="0" max="20" data-chr="olderScenes"></label>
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
            else if (cmd === 'chapter') await CH.openNext();
            else if (cmd === 'prev' || cmd === 'next') await CH.goTo(cmd);
            else if (cmd === 'summaries') await CH.summarizeEarlier();
            else if (cmd === 'who') await checkWhoAll();
            else if (cmd === 'ends') await checkEndsNow();
            else if (cmd === 'leaks') await checkLeaksNow();
            else if (cmd === 'bundles') await UI.suggest();
            else if (cmd === 'scene') newScene();
            else if (cmd === 'window') openPanel({ mode: 'float' });
            else if (cmd === 'full') openPanel({ mode: 'full' });
            else if (cmd === 'stop') stopNow();
            else if (cmd === 'status') { const st = getState(); return st ? storyText(st) : ''; }
            return '';
        },
        unnamedArgumentList: [c.SlashCommandArgument.fromProps({ description: 'open, window, full, read, all, earlier, chapter, prev, next, summaries, who, ends, leaks, bundles, scene, stop or status', typeList: [c.ARGUMENT_TYPE.STRING], isRequired: false })],
        helpString: 'Chronicle. <code>/chronicle</code> opens it, <code>/chronicle window</code> opens it as a window beside the chat, <code>/chronicle full</code> full screen, <code>/chronicle read</code> reads the waiting messages now, <code>/chronicle all</code> reads the whole chat, <code>/chronicle earlier</code> reads the earlier chapters into this one, <code>/chronicle who</code> works out who was told what, <code>/chronicle ends</code> checks what is finished and planned, <code>/chronicle leaks</code> checks the newest reply for things its characters cannot know, <code>/chronicle scene</code> starts a new scene at the latest message, <code>/chronicle stop</code> stops reading, <code>/chronicle status</code> returns what the story model sees.',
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
        CH.init({ ctx, esc, cfg, saveCfg, chatId, getState, callModel, profiles, archiveNow, info, fetchArchive, addToArchive, loadChatFile, readForChapter, closeFinished, stop: stopNow, changed, isBusy: () => busy });
        registerCommand();
        registerMacros();
        $('#extensionsMenu').append($('<div id="chronicle_menu" class="list-group-item flex-container flexGap5 interactable" tabindex="0"><div class="fa-solid fa-book-journal-whills extensionsMenuExtensionButton"></div><span>Chronicle</span></div>').on('click', () => openPanel()));
        const ev = c.eventTypes;
        c.eventSource.on(ev.MESSAGE_RECEIVED, () => schedule(1500));
        c.eventSource.on(ev.MESSAGE_SENT, () => schedule(3000));
        // a streamed swipe may only announce its end
        for (const e of [ev.MESSAGE_RECEIVED, ev.GENERATION_ENDED]) if (e) c.eventSource.on(e, () => { freshInfo(); leakSoon(); });
        if (ev.GENERATION_STARTED) c.eventSource.on(ev.GENERATION_STARTED, (type, _o, dry) => { if (!dry && ['swipe', 'regenerate', 'continue'].includes(type)) $('#chat .mes').last().find('.chr-leak').remove(); });
        for (const e of [ev.GENERATION_ENDED, ev.GENERATION_STOPPED]) if (e) c.eventSource.on(e, () => setTimeout(renderLeaks, 150));
        for (const e of [ev.CHARACTER_MESSAGE_RENDERED, ev.MESSAGE_SWIPED, ev.MESSAGE_UPDATED, ev.MESSAGE_EDITED, ev.MORE_MESSAGES_LOADED, ev.CHAT_CHANGED]) if (e) c.eventSource.on(e, () => setTimeout(renderLeaks, 150));
        for (const e of [ev.MESSAGE_DELETED, ev.MESSAGE_EDITED, ev.MESSAGE_SWIPED, ev.MESSAGE_UPDATED]) if (e) c.eventSource.on(e, () => { freshInfo(); reconcileSoon(); });
        for (const e of [ev.MESSAGE_RECEIVED, ev.MESSAGE_SENT]) if (e) c.eventSource.on(e, freshInfo);
        c.eventSource.on(ev.CHAT_CHANGED, () => {
            freshInfo();
            clearTimeout(timer);
            stopFlag = busy; // a reading for the old chat is thrown away when it comes back
            for (const f of [...flying]) if (f.id !== chatId()) f.cancel(true); // 1.19.2: and not waited for
            reconcileNow();
            updateInjection();
            UI.chatChanged();
            changed();
            loadArchive();
            compactSoon(4000);
        });
        if (ev.GENERATION_AFTER_COMMANDS) c.eventSource.on(ev.GENERATION_AFTER_COMMANDS, (_t, _o, dry) => { if (!dry) { freshInfo(); reconcileNow(); updateInjection(); } });
        updateInjection();
        console.log(LOG, 'ready');
    } catch (e) {
        console.error(LOG, 'failed to start', e);
    }
});
