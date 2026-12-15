/**
 * Chronicle: the engine. Pure functions, no SillyTavern imports, so it can be tested in Node.
 *
 * What's kept per chat (chat_metadata.chronicle):
 *   memories  small facts, each tied to who or what it's about (relationship, fact, promise, person, place, object, event)
 *   threads   story arcs still in play, opened and closed as the story moves
 *   timeline  dated key events (also fed to Tracker's Milestones field)
 *   scenes    a short history of each finished scene
 *
 * Every piece remembers the message it came from (a key made of the message's send date and text). When a
 * message is deleted, edited or swiped, its key disappears from the chat, and whatever came from it goes too:
 * see reconcile(). Pieces carried over from an earlier chapter are "settled" (key null) and never removed.
 */

export const TYPES = ['relationship', 'fact', 'promise', 'person', 'group', 'place', 'object', 'event'];
export const TYPE_LABEL = { relationship: 'Relationship', fact: 'Fact', promise: 'Promise', person: 'Person', group: 'Organization', place: 'Place', object: 'Object', event: 'Event' };
export const TYPE_ICON = { relationship: 'fa-heart', fact: 'fa-circle-info', promise: 'fa-handshake', person: 'fa-user', place: 'fa-location-dot', object: 'fa-gem', event: 'fa-bolt' };
const MAX_VERSIONS = 4;

// ─────────────────────────────── who owns what ───────────────────────────────
// The tracker owns the present (what's true at this moment); Chronicle owns the past (what happened, what was
// said, what's still pending). Each row says which one keeps a kind of information. Editable in the panel.
export const OWNERS = { tracker: 'Tracker', chronicle: 'Chronicle', both: 'Both', other: 'Something else' };
export const DEFAULT_OWNERSHIP = [
    { topic: 'Current date and time', owner: 'tracker' },
    { topic: 'Current location', owner: 'tracker' },
    { topic: 'Weather', owner: 'tracker' },
    { topic: 'Clothing and state of dress', owner: 'tracker' },
    { topic: 'Grooming and appearance right now', owner: 'tracker' },
    { topic: 'Posture, position and what someone is doing right now', owner: 'tracker' },
    { topic: 'Injuries and health: current condition', owner: 'tracker' },
    { topic: "Who's present and where everyone else is", owner: 'tracker' },
    { topic: 'Timeline of key events, with in-story dates (including when an injury happened)', owner: 'chronicle' },
    { topic: 'Relationships between characters', owner: 'chronicle' },
    { topic: 'Facts, secrets and who knows what', owner: 'chronicle' },
    { topic: 'Promises and commitments', owner: 'chronicle' },
    { topic: 'Minor characters: names and who they are', owner: 'chronicle' },
    { topic: 'Named places and meaningful objects', owner: 'chronicle' },
    { topic: 'Story threads: plans, deadlines, open questions', owner: 'chronicle' },
    { topic: 'Scene histories', owner: 'chronicle' },
];
const rows = (o) => (Array.isArray(o) && o.length ? o : DEFAULT_OWNERSHIP).filter((r) => r && String(r.topic || '').trim());

/** The ownership rules as the reader sees them. */
export function ownershipForReader(ownership) {
    const mine = rows(ownership).filter((r) => r.owner === 'chronicle' || r.owner === 'both').map((r) => `- ${r.topic}`);
    const theirs = rows(ownership).filter((r) => r.owner === 'tracker' || r.owner === 'other').map((r) => `- ${r.topic} (${r.owner === 'tracker' ? 'kept by the scene tracker' : 'kept elsewhere'})`);
    return [
        mine.length ? `You keep:
${mine.join('\n')}` : '',
        theirs.length ? `Other tools keep these, so never record them as memories. The one exception: when one of them changes in a way the story will refer back to, add a timeline event or an "event" memory saying what happened and when (e.g. "Evie was injured in a car crash"), not the current state (e.g. not "Evie has bruised ribs").\n${theirs.join('\n')}` : '',
    ].filter(Boolean).join('\n\n');
}

/** One line for the story model: which source to trust for what. */
export function ownershipForStory(ownership) {
    const now = rows(ownership).filter((r) => r.owner === 'tracker').map((r) => r.topic.replace(/[:(].*$/, '').trim().toLowerCase());
    if (!now.length) return '';
    return `[For the present moment (${now.join('; ')}), the scene tracker is the authority. This memory covers what happened before and what is still pending.]`;
}

// ─────────────────────────────── state ───────────────────────────────

export function emptyState() {
    return {
        v: 2, chatId: null, chapterN: null, startKey: null, startedAt: null,
        nextId: { m: 1, t: 1, e: 1, s: 1 },
        done: {}, breaks: {},
        memories: [], threads: [], timeline: [], scenes: [],
        held: [], // tracker milestones for messages that are still settling (see holdReported)
        lastRun: null, lastError: null, imported: [],
    };
}

/** Fills in anything missing (older saves, hand edits). */
export function normalizeState(st) {
    // fills in place, so every holder of the object sees the same state
    const out = st && typeof st === 'object' ? st : {};
    for (const [k, v] of Object.entries(emptyState())) if (!(k in out)) out[k] = v;
    out.nextId = Object.assign({ m: 1, t: 1, e: 1, s: 1 }, out.nextId);
    for (const k of ['done', 'breaks']) if (!out[k] || typeof out[k] !== 'object' || Array.isArray(out[k])) out[k] = {};
    for (const k of ['memories', 'threads', 'timeline', 'scenes', 'imported', 'held']) if (!Array.isArray(out[k])) out[k] = [];
    if ((out.v || 1) < 2) {
        // v2: timeline entries lose the date pasted into their text (kept as the time when it's the better one)
        for (const e of out.timeline) {
            const sp = splitLeadingWhen(e.event);
            if (sp.when) { e.event = clampText(sp.text, LIMITS.event); e.when = pickWhen(sp.when, e.when); }
        }
        out.timeline = sortTimeline(out.timeline);
        for (const t of out.threads) { const cur = t.v?.[t.v.length - 1]; if (cur && cur.text.length > LIMITS.thread * 1.5) t.v.push({ text: clampText(cur.text, LIMITS.thread), k: cur.k }); }
        out.v = 2;
    }
    return out;
}

const newId = (st, kind) => `${kind}${st.nextId[kind]++}`;

// ─────────────────────────────── message keys ───────────────────────────────

function fnv(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36).padStart(7, '0');
}
const normText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Stable id of one message as it is now: changes when the message is edited or swiped. */
export const messageKey = (m) => fnv(String(m?.send_date ?? '')) + fnv(normText(m?.mes));

// ─────────────────────────────── time zones written by the tracker ("7:50 PM PST") ───────────────────────────────

const ZONES = {
    // North America (standard / daylight)
    est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420,
    akst: -540, akdt: -480, hst: -600, hast: -600, ast: -240, adt: -180, nst: -210, ndt: -150,
    // Europe, Africa
    gmt: 0, utc: 0, z: 0, wet: 0, west: 60, bst: 60, ist: 330, cet: 60, cest: 120, eet: 120, eest: 180, msk: 180, sast: 120, cat: 120, eat: 180, wat: 60,
    // Asia, Pacific
    gst: 240, pkt: 300, npt: 345, ict: 420, wib: 420, sgt: 480, hkt: 480, pht: 480, awst: 480, jst: 540, kst: 540,
    acst: 570, acdt: 630, aest: 600, aedt: 660, nzst: 720, nzdt: 780, chst: 600, sst: -660,
};
// "ET", "Eastern", "Pacific Time": standard or daylight by the date (US rule, near enough: second Sunday of March to first Sunday of November)
const GENERIC = { et: [-300, -240], eastern: [-300, -240], ct: [-360, -300], central: [-360, -300], mt: [-420, -360], mountain: [-420, -360], pt: [-480, -420], pacific: [-480, -420], akt: [-540, -480], alaska: [-540, -480], hawaii: [-600, -600] };
function usDaylight(text) {
    const t = String(text).toLowerCase();
    const mi = MONTHS.findIndex((m) => new RegExp(`\\b${m}`).test(t));
    const d = Number((t.match(new RegExp(`${MONTHS[mi] || 'x'}[a-z]*\\.?\\s+(\\d{1,2})`)) || [])[1]) || 15;
    if (mi < 0) return false;
    return (mi > 2 && mi < 10) || (mi === 2 && d >= 8) || (mi === 10 && d < 7);
}
/**
 * The UTC offset (minutes) of a time zone written after the clock: "7:50 PM PST", "9:15 AM (EDT)", "5:00 PM GMT+1",
 * "8 PM Pacific", "noon UTC". Null when there's none (or it's something we don't know).
 */
export function zoneOffset(when) {
    const t = String(when ?? '');
    const after = t.match(/\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?\s*\(?\s*([A-Za-z]{1,5}|[A-Za-z]+ (?:standard |daylight )?time|[A-Za-z]+)?\s*([+-−]\s*\d{1,2}(?::?\d{2})?)?\s*\)?\s*$/i);
    if (!after) return null;
    const word = (after[1] || '').toLowerCase().replace(/\s+(standard |daylight )?time$/, (m, sd) => (sd ? ` ${sd.trim()}` : ''));
    const plus = after[2] ? after[2].replace(/\s|−/g, (c) => (c === '−' ? '-' : '')) : '';
    const hm = plus ? (() => { const m = plus.match(/([+-])(\d{1,2}):?(\d{2})?/); return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : 0; })() : 0;
    if (!word) return null;
    if (word === 'gmt' || word === 'utc') return hm;
    const base = word.split(' ')[0];
    if (ZONES[base] != null) return ZONES[base] + hm;
    const g = GENERIC[base];
    if (g) return word.includes('daylight') ? g[1] : word.includes('standard') ? g[0] : g[usDaylight(t) ? 1 : 0];
    return null;
}
/** The zone abbreviation as written ("PST"), or ''. */
export const zoneLabel = (when) => (zoneOffset(when) == null ? '' : (String(when).match(/([A-Za-z]{2,5}(?:\s*[+-−]\s*\d{1,2}(?::?\d{2})?)?|[A-Za-z]+ (?:standard |daylight )?time|[A-Za-z]+)\s*\)?\s*$/i)?.[1] || ''));

/** "about 3 minutes", "2 hours 15 minutes", "30 seconds", "half an hour" → minutes, or null. */
export function parseElapsed(text) {
    const t = String(text ?? '').toLowerCase();
    if (!t.trim()) return null;
    if (/half an hour/.test(t)) return 30;
    let n = 0, found = false;
    for (const [re, k] of [[/(\d+(?:\.\d+)?)\s*(?:days?)\b/, 1440], [/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/, 60], [/(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b/, 1], [/(\d+(?:\.\d+)?)\s*(?:seconds?|secs?)\b/, 1 / 60]]) {
        const m = t.match(re);
        if (m) { n += Number(m[1]) * k; found = true; }
    }
    if (!found && /\b(a|an|one) (minute|moment)\b|few seconds|moments?\b/.test(t)) return 1;
    if (!found && /\ban hour\b/.test(t)) return 60;
    return found ? n : null;
}

/**
 * Adds a running story clock to the chat: `abs` = the message's time in the chat's FIRST time zone, so times
 * can be compared and sorted across a time-zone change. The tracker writes local time ("7:50 PM" in Malibu
 * after "10:47 PM" in New York); its Elapsed says how much time really passed ("3 minutes"). When the clock
 * moves by a whole number of hours more or less than that, it's a time-zone change, not time passing.
 * `off` = minutes to add to this message's local time to get `abs`.
 */
export function storyClock(info) {
    let off = 0, prev = null;
    for (const x of info) {
        const t = storyMinutes(x.time);
        if (t == null) { x.abs = null; x.off = off; continue; }
        x.zone = zoneOffset(x.time);
        if (prev) {
            const local = t - prev.t;
            const said = x.elapsed;
            const zoneWord = /time ?zone/i.test(x.elapsedText || '');
            let shift = 0;
            if (x.zone != null && prev.zone != null) {
                shift = prev.zone - x.zone;                                   // both written: exact ("10:47 PM EST" → "7:50 PM PST" = 3 hours)
            } else if (said != null) {
                const delta = said - local;                                  // positive: the clock went back (flew west)
                const halves = Math.round(delta / 30);
                const near = Math.abs(delta - halves * 30) <= 10;
                if (Math.abs(delta) >= 50 && Math.abs(delta) <= 14 * 60 && near) shift = halves * 30;
                else if (zoneWord && Math.abs(delta) >= 25 && Math.abs(delta) <= 14 * 60) shift = halves * 30;
            } else if (local < -50 && local > -14 * 60 && x.place && prev.place && overlap(x.place, prev.place) === 0) {
                shift = Math.round(-local / 60) * 60;                       // the clock ran backwards at a new place
            }
            off += shift;
            if (shift) x.zoneShift = shift;
        }
        x.off = off;
        x.abs = t + off;
        prev = { t, place: x.place, zone: x.zone ?? (prev?.zone != null && !x.zoneShift ? prev.zone : null) };
    }
    return info;
}

/** The chat as Chronicle reads it: one entry per message, with its key, tracker time and place. */
export function readChat(chat, userName = 'User') {
    return storyClock((chat || []).map((m, i) => {
        const t = m?.tracker && typeof m.tracker === 'object' ? m.tracker : {};
        const text = String(m?.mes ?? '');
        return {
            i, key: messageKey(m),
            name: m?.is_user ? (m?.name || userName) : (m?.name || 'Narrator'),
            user: !!m?.is_user,
            usable: !m?.is_system && !!text.trim(),
            text,
            time: clean(t.Time ?? t.time),
            date: Date.parse(m?.send_date) || null,
            place: clean(t.Location ?? t.location),
            elapsedText: typeof t.TimeElapsed === 'string' ? t.TimeElapsed : '',
            elapsed: parseElapsed(t.TimeElapsed),
        };
    }));
}
/** The running-clock time of a message (by its key), or null. */
export const absOfKey = (info, k) => (k == null ? null : info.find((x) => x.key === k)?.abs ?? null);
/** The running-clock time of anything with a time: its stored `at`, else its written time (as first-zone time). */
export const whenAt = (item, field = 'when', atField = 'at') => (item?.[atField] ?? storyMinutes(item?.[field]));
const clean = (v) => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s && !/^<.*>$/.test(s) && !/^(unknown|n\/a|none)$/i.test(s) ? s : '';
};

// ─────────────────────────────── keeping in step with the chat ───────────────────────────────

/**
 * Drops whatever came from messages that are gone or changed. Versions of a memory or thread fall back to the
 * previous one when only the update's message is gone. Settled pieces (key null) stay.
 * @returns {number} how many pieces changed
 */
export function reconcile(st, liveKeys) {
    const live = liveKeys instanceof Set ? liveKeys : new Set(liveKeys);
    const ok = (k) => k == null || live.has(k);
    let changed = 0;

    st.memories = st.memories.filter((m) => {
        const before = m.v.length;
        m.v = m.v.filter((x) => ok(x.k));
        if (m.v.length !== before) changed++;
        return m.v.length > 0;
    });
    st.threads = st.threads.filter((t) => {
        const before = t.v.length;
        t.v = t.v.filter((x) => ok(x.k));
        if (t.v.length !== before) changed++;
        if (t.status === 'closed' && !ok(t.closeK)) { t.status = 'open'; t.resolution = ''; t.closed = ''; t.closeK = null; changed++; }
        return t.v.length > 0;
    });
    const tl = st.timeline.length;
    st.timeline = st.timeline.filter((e) => ok(e.k));
    changed += tl - st.timeline.length;
    const sc = st.scenes.length;
    st.scenes = st.scenes.filter((s) => s.settled || (s.keys || []).every((k) => live.has(k)));
    changed += sc - st.scenes.length;

    const hd = st.held.length;
    st.held = st.held.filter((h) => live.has(h.k));
    changed += hd - st.held.length;
    for (const k of Object.keys(st.done)) if (!live.has(k)) delete st.done[k];
    for (const k of Object.keys(st.breaks)) if (!live.has(k)) delete st.breaks[k];
    return changed;
}

/** Makes everything permanent: used when a new chapter starts and the old messages are no longer in the chat. */
export function settleAll(st) {
    // milestones still settling are kept: their messages were copied into the new chapter as read
    for (const h of st.held.splice(0)) addReported(st, h.reported, null, h.msg, h.off, h.zone);
    for (const m of st.memories) for (const x of m.v) x.k = null;
    for (const t of st.threads) { for (const x of t.v) x.k = null; if (t.closeK) t.closeK = null; }
    for (const e of st.timeline) e.k = null;
    for (const s of st.scenes) s.settled = true;
}

// ─────────────────────────────── what still needs reading ───────────────────────────────

/** Index of the message Chronicle started after (-1 = the whole chat counts). */
export function startIndex(info, st) {
    if (st.startKey) { const at = info.find((x) => x.key === st.startKey); if (at) return at.i; }
    if (st.startTime) { let last = -1; for (const x of info) if (x.date && x.date <= st.startTime) last = x.i; return last; }
    return -1;
}

/**
 * Indices (into the chat) of usable messages not read yet. With `buffer`, the newest that many messages are still
 * settling (they're in the story model's context anyway, and a swipe, edit or delete there costs nothing). Without
 * a buffer, holdBack keeps a final AI reply waiting for the user's answer.
 */
export function pendingIndices(info, st, holdBack = true, buffer = 0) {
    const from = startIndex(info, st);
    const usable = info.filter((x) => x.usable && x.i > from);
    let last = usable.length;
    if (buffer > 0) last = Math.max(0, last - buffer);
    else if (holdBack && last && !usable[last - 1].user) last--;
    return usable.slice(0, last).filter((x) => !st.done[x.key]).map((x) => x.i);
}

/** Keys of the newest `buffer` usable messages: the ones still settling. */
export function settlingKeys(info, buffer = 0) {
    if (!(buffer > 0)) return new Set();
    return new Set(info.filter((x) => x.usable).slice(-buffer).map((x) => x.key));
}

/**
 * The next stretch of chat to send: a little already-read context, then unread messages, up to `budget`
 * characters. Message numbers are the chat's own (#0 is the greeting).
 */
export function buildBatch(info, st, { holdBack = true, buffer = 0, budget = 14000, context = 2, perMessage = 4000 } = {}) {
    const pending = new Set(pendingIndices(info, st, holdBack, buffer));
    if (!pending.size) return null;
    const usable = info.filter((x) => x.usable);
    const first = usable.findIndex((x) => pending.has(x.i));
    const out = [], newKeys = [], byNum = {};
    let used = 0;
    for (let j = Math.max(0, first - context); j < usable.length; j++) {
        const x = usable[j];
        const isNew = pending.has(x.i);
        if (j >= first && !isNew && !pending.size) break;
        const body = x.text.length > perMessage ? `${x.text.slice(0, perMessage)} […]` : x.text;
        const head = `#${x.i} · ${x.name}${x.time ? ` · ${x.time}` : ''}${x.place ? ` · ${x.place}` : ''}${isNew ? '' : ' · (context, already recorded)'}`;
        const piece = `${head}\n${body}`;
        if (isNew && newKeys.length && used + piece.length > budget) break;
        out.push(piece);
        used += piece.length;
        byNum[x.i] = x.key;
        if (isNew) { newKeys.push(x.key); pending.delete(x.i); }
        if (j > first && !pending.size) break;
    }
    if (!newKeys.length) return null;
    const nums = Object.keys(byNum).map(Number);
    return { text: out.join('\n\n'), newKeys, byNum, from: Math.min(...nums), to: Math.max(...nums), lastNew: Math.max(...nums.filter((n) => newKeys.includes(byNum[n]))) };
}

// ─────────────────────────────── relevance ───────────────────────────────

const STOP = new Set('the a an and or but of to in on at for with from by is are was were be been being has have had do does did it its this that these those their there they them his her he she him as into over after before about more most very just than then out up down off again your you our we us my me i not no yes so if when what which who whom how all any some can could would should will shall may might must also only such own same too'.split(' '));
export const words = (s) => new Set(String(s ?? '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]{2,}/gu)?.filter((w) => !STOP.has(w)) ?? []);
export function overlap(a, b) {
    const A = a instanceof Set ? a : words(a), B = b instanceof Set ? b : words(b);
    if (!A.size || !B.size) return 0;
    let n = 0;
    for (const w of A) if (B.has(w)) n++;
    return n / Math.min(A.size, B.size);
}
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Does `text` mention `phrase` as whole words (case ignored)? */
export function mentions(text, phrase) {
    const p = String(phrase ?? '').trim();
    if (p.length < 2) return false;
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(p)}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text);
}

export const current = (item) => item.v[item.v.length - 1]?.text ?? '';
export const activeMemories = (st) => st.memories.filter((m) => !m.retired);
const ALWAYS = (m) => m.pin || m.type === 'relationship' || m.type === 'promise' || (m.type === 'fact' && m.imp >= 3);

/**
 * Small memories worth recalling for `text` (recent messages): the ones whose names or keywords it mentions.
 * Names count less than keywords, since main characters are mentioned everywhere.
 */
export function recallFor(st, text, max = 12, skip = ALWAYS) {
    const scored = [];
    for (const m of activeMemories(st)) {
        if (skip && skip(m)) continue;
        let s = 0;
        for (const k of m.keys || []) if (mentions(text, k)) s += 3;
        for (const a of m.about || []) if (mentions(text, a)) s += (m.type === 'person' || m.type === 'group' || m.type === 'place' || m.type === 'object') ? 3 : 1;
        if (s >= 3 || (s > 0 && m.imp >= 2)) scored.push({ m, s: s + (m.imp || 1) });
    }
    return scored.sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.m);
}

// ─────────────────────────────── the reading request ───────────────────────────────

/**
 * Threads whose time came and went long ago (by the story clock) without being closed: closed as lapsed.
 * The reader is asked about past-due threads first; this catches the ones it never settles.
 * @returns {number} how many were closed
 */
export function lapseThreads(st, nowAt, hours = 48) {
    if (nowAt == null) return 0;
    let n = 0;
    for (const t of st.threads) {
        if (t.status !== 'open' || t.dueAt == null || nowAt - t.dueAt < hours * 60) continue;
        Object.assign(t, { status: 'closed', lapsed: true, resolution: 'Lapsed: its time passed without it coming up again.', closed: null, closeK: null, updated: Date.now() });
        n++;
    }
    return n;
}

/**
 * 1.8.1: the thread check. The reader, busy with everything else, almost never closes or merges a thread, so
 * after each reading a small separate request looks only at the open threads against the same messages.
 */
export function threadCheckRequest({ user, char, threads, batch, recent, now = '' }) {
    const list = threads.map((t) => `${t.id} | ${t.title}${t.due ? ` | due ${t.due}` : ''} | ${current(t)}`).join('\n');
    // pairs that share many words: likely the same arc, worth a look
    const pairs = [];
    for (let i = 0; i < threads.length; i++) for (let j = i + 1; j < threads.length; j++) {
        const a = words(`${threads[i].title} ${current(threads[i])}`), b = words(`${threads[j].title} ${current(threads[j])}`);
        if (overlap(a, b) >= 0.25) pairs.push(`${threads[i].id} and ${threads[j].id}`);
    }
    const system = `You keep the list of open story threads for a long roleplay between ${user} (played by the user) and ${char} (played by the AI). A thread is something still pending: a plan, a deadline, an upcoming event, a mystery, an unresolved conflict. Your only job is to keep that list honest.

For EVERY open thread, decide one action:
- "close": it's settled IN THESE MESSAGES: the event took place, the plan was carried out or dropped, the question was answered, the conflict ended. Give "msg" (the number of the message that settles it) and a one-line resolution saying what happened. Something due later than the story's current time is not settled just because it's planned or scheduled: keep it. A close without a message number is ignored.
- "merge": it's about the same arc as another open thread (the same conflict, plan, mystery or event, however it's worded). Give "into": the id of the thread to keep, and the kept one gets "update" with a text that covers both.
- "update": still pending, but what's pending changed. Give the full new text (one or two sentences).
- "keep": still pending and nothing changed.

Never keep two threads for the same thing; merge them.${pairs.length ? `\n\nThese pairs look like they might be the same arc; check them: ${pairs.join('; ')}.` : ''}
${now ? `\nThe story's current time: ${now}.` : ''}

Return ONLY JSON: {"threads": [{"id": "t3", "action": "close", "msg": 21, "resolution": "<one line>"}, {"id": "t4", "action": "merge", "into": "t7"}, {"id": "t7", "action": "update", "text": "<what's pending now>"}, {"id": "t9", "action": "keep"}]}`;
    const userMsg = `# Open threads\n${list}\n\n# Recent events\n${recent || '(none)'}\n\n# The latest messages\n${batch}\n\nReturn only the JSON object.`;
    return [{ role: 'system', content: system }, { role: 'user', content: userMsg }];
}

/** Applies a thread check. k: the key of the last message read (a delete or swipe there reopens what it closed). */
export function applyThreadCheck(st, data, k = null, when = '') {
    const r = { closed: 0, merged: 0, updated: 0 };
    if (!data || !Array.isArray(data.threads)) return null;
    const now = Date.now();
    const open = new Map(st.threads.filter((t) => t.status === 'open').map((t) => [t.id, t]));
    for (const x of data.threads) {
        const t = open.get(x?.id);
        if (!t) continue;
        const action = String(x.action || '').toLowerCase();
        if (action === 'update') {
            const text = clampText(str(x.text, 2000), LIMITS.thread);
            if (text && pushVersion(t, text, k)) { t.updated = now; r.updated++; }
        }
    }
    for (const x of data.threads) {
        const t = open.get(x?.id);
        if (!t || t.status !== 'open') continue;
        const action = String(x.action || '').toLowerCase();
        if (action === 'close') {
            if (!(Number(x.msg) >= 0) || x.msg === null || x.msg === '') continue;   // no evidence, no close
            Object.assign(t, { status: 'closed', resolution: clampText(str(x.resolution, 2000), LIMITS.resolution) || 'Settled.', closed: when, closeK: k, updated: now });
            r.closed++;
        } else if (action === 'merge') {
            const into = open.get(x.into);
            if (!into || into === t || into.status !== 'open') continue;
            if (!into.due && t.due) Object.assign(into, { due: t.due, dueAt: t.dueAt });
            Object.assign(t, { status: 'closed', merged: into.id, resolution: `Merged into "${into.title}".`, closed: when, closeK: k, updated: now });
            r.merged++;
        }
    }
    return r;
}

/**
 * 1.9: the timeline check. The tracker's Milestones field and the reader each name the same development in
 * their own words ("Legal challenge to the courtship", "First legal objection lodged"), so after a reading a
 * small request looks at the newest entries and merges the ones about the same moment. It only merges.
 */
export function timelineCheckRequest(st, { user, char, n = 25 }) {
    const list = visibleTimeline(st).slice(-n).map((e) => `${e.id} | ${e.when || 'no date'} | ${e.event}`).join('\n');
    const system = `You look after the timeline of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). Two sources add to it and often name the same development twice in different words.

Find entries that are about the same moment or the same development (the same decision, the same challenge, the same first), however they're worded, and merge each such group into one entry: 3–12 words, past tense, no date in the text, with the most accurate time from the group copied exactly.

Leave everything else alone. Don't merge things that merely happened on the same day, and don't drop anything.

Return ONLY JSON: {"merge": [{"ids": ["e12", "e15"], "event": "<3–12 words>", "when": "<one of the group's times>"}]}
Return {"merge": []} when there's nothing to merge.`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# The newest timeline entries\n${list}\n\nReturn only the JSON object.` }];
}

/** Applies a timeline check: each group becomes its first entry, the rest are hidden (shown again from the Timeline). */
export function applyTimelineCheck(st, data) {
    if (!data || !Array.isArray(data.merge)) return null;
    const pool = new Map(visibleTimeline(st).map((e) => [e.id, e]));
    let merged = 0;
    for (const g of data.merge) {
        const ids = asList(g?.ids).filter((id) => pool.has(id));
        if (ids.length < 2) continue;
        const group = ids.map((id) => pool.get(id));
        // a hand-written entry wins; otherwise the earliest one
        const main = group.find((e) => e.origin === 'manual') || group[0];
        const text = clampText(splitLeadingWhen(str(g.event, 400)).text, LIMITS.event);
        if (text && main.origin !== 'manual') main.event = text;
        const when = String(g.when || '');
        const src = group.find((e) => e.when === when);
        if (src && src !== main) Object.assign(main, { when: src.when, ...(src.at != null ? { at: src.at } : {}) });
        for (const e of group) if (e !== main) { Object.assign(e, { hidden: true, tidied: 'merged', mergedInto: main.id }); pool.delete(e.id); merged++; }
    }
    if (merged) st.timeline = sortTimeline(st.timeline);
    return { merged };
}

/** What the reader is shown of the memory so far: everything that always applies, and what the batch mentions. */
export function knownBlock(st, batchText, maxRecall = 40, nowAt = null) {
    const lines = [];
    const act = activeMemories(st);
    const always = act.filter(ALWAYS);
    const recall = recallFor(st, batchText, maxRecall);
    const fmt = (m) => `${m.id} [${m.type}] ${(m.about || []).join(', ')}${m.keys?.length ? ` (keys: ${m.keys.join(', ')})` : ''}: ${current(m)}`;
    if (always.length || recall.length) lines.push('## Memories', ...always.map(fmt), ...recall.filter((m) => !always.includes(m)).map(fmt));
    const open = st.threads.filter((t) => t.status === 'open');
    const late = (t) => nowAt != null && t.dueAt != null && nowAt > t.dueAt + 60;
    if (open.length) lines.push('', '## Open threads (close the ones the new messages settle)', ...open.map((t) => `${t.id} ${t.title}${t.due ? ` (due ${t.due})` : ''}${late(t) ? ' [PAST DUE: if it happened, was done or was dropped, close it]' : ''}: ${current(t)}`));
    const vtl = st.timeline.filter((e) => !e.hidden);
    if (vtl.length) lines.push('', '## Timeline (latest 15)', ...vtl.slice(-15).map((e) => `- ${e.when ? `${e.when}: ` : ''}${e.event}`));
    const hidden = act.length - always.length - recall.filter((m) => !always.includes(m)).length;
    if (hidden > 0) lines.push('', `(${hidden} other memories exist but aren't mentioned in these messages.)`);
    return lines.length ? lines.join('\n') : '(Nothing recorded yet.)';
}

export function readRequest({ user, char, known, batch, ownership }) {
    const system = `You keep the memory of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). You read new messages and record what a writer continuing the story would need to remember later. You never write story text.

Return ONLY a JSON object, no commentary:
{
  "memories": [
    {"op": "add", "type": "<type>", "about": ["<names>"], "text": "<one sentence>", "keys": ["<words that should bring it back>"], "importance": 1, "msg": <message number>},
    {"op": "update", "id": "<existing id>", "text": "<the full new version>", "msg": <message number>},
    {"op": "retire", "id": "<existing id>", "msg": <message number>}
  ],
  "threads": [
    {"op": "open", "title": "<short name>", "text": "<what's pending and why it matters>", "due": "<when it's due or scheduled, if the story says>", "msg": <n>},
    {"op": "update", "id": "<existing id>", "text": "<the full new version>", "due": "<only if it changed>", "msg": <n>},
    {"op": "close", "id": "<existing id>", "resolution": "<how it ended>", "msg": <n>}
  ],
  "timeline": [{"event": "<3–12 words, past tense>", "msg": <n>}],
  "scene_breaks": [<message numbers that start a new scene>]
}
Leave any list empty when nothing applies. Most batches add only a few things.

Memory types:
- relationship: how two characters stand with each other right now. Keep ONE per pair and update it as things change; "about" holds both names. Up to 50 words.
- fact: something established that stays true: a secret, a skill, a history, a preference, who knows what.
- promise: a commitment someone made that hasn't been kept or broken yet. Retire it when it's kept or broken.
- person: a minor character by name, with who they are (role, where they were met). Main characters don't need these.
- group: a named organization or group (a team, an agency, a council, a royal house, a company) and what it is or who leads it. "about" holds the group's name.
- place: a named place (a restaurant, a street, a room) and what it is.
- object: a specific object that matters (a gift, a weapon, a book with a story behind it).
- event: a specific moment characters are likely to bring up again ("Loki kept a copy of Evie's dissertation"). NOT a log of what happened: scene histories already cover that.

Rules:
- Each memory is ONE sentence of at most 30 words (a relationship: up to 50). One idea per memory: split, don't pile up.
- No dates or times inside the text; the date is recorded separately.
- No play-by-play ("then he said…, then she…"), no quotes longer than a few words, no recaps of a whole conversation.
- Skip descriptive color: smells, decor, food, how a room looks, gestures, outfits, moods of the moment.
- Record only what the messages actually say. No guesses, no interpretation of feelings that weren't shown.
- Something only suggested, offered, planned, imagined or joked about did not happen: record it as that ("Loki suggested…"), or as a thread, never as a done event, gift or fact.
- Small named things matter: the restaurant's name, the waiter's name, the title of the book. Record them.
- Prefer "update" over "add" when an existing memory covers the same thing. Use the ids from "What's already recorded". Never add a duplicate, and never file the same thing under two types.
- "about" uses the name the story calls them by (usually the first name). "keys" are 1–4 short words or names likely to appear when it becomes relevant again.
- importance: 3 = shapes the whole story, 2 = matters for a while, 1 = small detail.
- Most batches add 0–4 memories. Many add none.
- Threads are story arcs and open questions: plans, deadlines, upcoming events, mysteries, unresolved conflicts. Most batches open none.
- Before opening a thread, look at the open ones: if one already covers the same arc (the same conflict, plan, mystery or event), update that one instead. Never open a second thread for the same thing.
- Check every open thread against the new messages. Close it ("op": "close", with a one-line resolution) when it happened, was carried out, was called off, was answered, or stopped mattering. A scheduled event that takes place in these messages is closed, not updated.
- Update a thread only when something about it changed. Never update one just to say nothing happened.
- A thread's "due": when it's scheduled or due, if the story says (a dinner at 7, a holiday starting the 21st, "by Saturday"). Write it as a full date in the same format as the message times (e.g. "Saturday, December 21, 2024, 8:00 AM"), worked out from the message's own date. Leave it out when there's no date.
- Timeline: only real turning points or firsts (first meeting, first kiss, a confession, a move, an injury, a big decision). At most one per batch, usually none. 3–12 words, no date in the text. Never add one that's already on the timeline.
- scene_breaks: a message that clearly starts a new scene (a time skip, a move to a different place). Usually empty.
- "msg" is the number of the message the information comes from. Only use numbers of NEW messages, never context ones.
- Write plainly, with names instead of pronouns.`;
    const userMsg = `# What's already recorded\n${known}\n\n# Messages\n${batch}\n\nRecord what's new in the NEW messages (not the ones marked context). Return only the JSON object.`;
    return [{ role: 'system', content: system }, { role: 'user', content: userMsg }];
}

/** Reads the model's JSON, forgiving code fences, prose around it and trailing commas. */
export function parseJson(text) {
    let s = String(text ?? '').trim();
    s = s.replace(/^[\s\S]*?<\/think>/i, '').trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1];
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    s = s.slice(a, b + 1);
    for (const attempt of [s, s.replace(/,\s*([}\]])/g, '$1')]) {
        try { return JSON.parse(attempt); } catch { /* next */ }
    }
    return null;
}

const asList = (v) => (Array.isArray(v) ? v : []);
const str = (v, max = 600) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const names = (v) => [...new Set(asList(typeof v === 'string' ? [v] : v).map((x) => str(x, 60)).filter(Boolean))].slice(0, 6);

export const LIMITS = { relationship: 320, memory: 220, event: 120, thread: 260, resolution: 200 };

/** Cuts to `max` characters at a sentence end if there is one, else at a word. */
export function clampText(text, max) {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (t.length <= max) return t;
    const cut = t.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    if (end > max * 0.5) return cut.slice(0, end + 1);
    return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).replace(/[,;:\s]+$/, '')}…`;
}

const DAY = '(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)';
const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const CLOCK = '~?\\d{1,2}:\\d{2}\\s*(?:[ap]\\.?m\\.?)?';
const LEAD_COLON = new RegExp(`^\\s*((?:on\\s+)?(?:${DAY}|${MON}|${CLOCK}|\\d{4}|early|late|that|this|the next|next)(?:[^:]|(?<=\\d):(?=\\d\\d)){0,48}?)\\s*:\\s+`, 'i');
const LEAD_AT = new RegExp(`^\\s*(?:at|around|by|just before|just after)\\s+(${CLOCK}(?:\\s+on\\s+${DAY}(?:,\\s*${MON}\\.?\\s+\\d{1,2}(?:,\\s*\\d{4})?)?)?)\\s*,?\\s+`, 'i');
const LEAD_ON = new RegExp(`^\\s*on\\s+(${DAY}(?:,\\s*${MON}\\.?\\s+\\d{1,2}(?:,\\s*\\d{4})?)?(?:\\s+(?:morning|afternoon|evening|night))?(?:,?\\s+(?:at\\s+)?${CLOCK})?)\\s*,\\s*`, 'i');
/**
 * Splits a date or time written at the start of a text off it: "Monday, December 9, 2024, 3:26 PM: Loki sent…"
 * → { when: "Monday, December 9, 2024, 3:26 PM", text: "Loki sent…" }. Readers love to start with one.
 */
export function splitLeadingWhen(text) {
    let t = String(text ?? '').trim(), when = '';
    for (const re of [LEAD_COLON, LEAD_AT, LEAD_ON]) {
        const m = t.match(re);
        if (m && /\d|day|night|morning|evening|afternoon/i.test(m[1])) { when = m[1].replace(/^on\s+/i, '').trim(); t = t.slice(m[0].length); break; }
    }
    return { when, text: t ? t[0].toUpperCase() + t.slice(1) : t };
}
/** The time to keep for something: the one written in it if that's a full date (or a day that isn't the message's), else the message's. */
export function pickWhen(written, messageTime) {
    if (!written) return messageTime || '';
    if (storyMinutes(written) != null) return written;
    if (!messageTime) return written;
    // "Tuesday night" inside a Thursday message: the event happened Tuesday
    const wd = written.toLowerCase().match(new RegExp(DAY))?.[0];
    if (wd && !messageTime.toLowerCase().includes(wd)) return written;
    return messageTime;
}

/** "Loki" and "Loki Laufeyson" are the same person: the shorter name already in use wins. */
export function canonicalName(name, known) {
    const n = String(name || '').trim();
    const low = n.toLowerCase();
    let best = n;
    for (const k of known) {
        const kl = k.toLowerCase();
        if (kl === low) return k;
        if (kl.startsWith(`${low} `) || low.startsWith(`${kl} `)) { if (k.length < best.length || best === n) best = k.length <= n.length ? k : n; }
    }
    return best;
}
export function knownNames(st, extra = []) {
    const c = new Map();
    for (const m of st.memories) for (const a of m.about || []) c.set(a, (c.get(a) || 0) + 1);
    for (const x of extra) if (x) c.set(x, (c.get(x) || 0) + 1);
    return [...c.keys()];
}
/** Folds long and short forms of the same name together across the whole memory. @returns how many changed */
export function unifyNames(st, extra = []) {
    const all = knownNames(st, extra);
    const first = new Map();
    for (const n of all) {
        const f = n.toLowerCase().split(/\s+/)[0];
        if (!first.has(f)) first.set(f, []);
        first.get(f).push(n);
    }
    const map = new Map();
    for (const group of first.values()) {
        if (group.length < 2) continue;
        for (const n of group) {
            // only when one name is the other plus more words ("Loki" / "Loki Laufeyson"), never "Tony Stark" / "Tony Rossi"
            const shorter = group.filter((g) => g !== n && n.toLowerCase().startsWith(`${g.toLowerCase()} `)).sort((a, b) => a.length - b.length)[0];
            if (shorter) map.set(n, shorter);
        }
    }
    let changed = 0;
    for (const m of st.memories) {
        const next = [...new Set((m.about || []).map((a) => map.get(a) || a))];
        if (next.join('|') !== (m.about || []).join('|')) { m.about = next; changed++; }
    }
    return changed;
}

/** Same thing said twice: same type, shared subject, mostly the same words. */
function duplicateOf(st, type, about, text) {
    const w = words(text);
    return activeMemories(st).find((m) => {
        const o = overlap(words(current(m)), w);
        if (o >= 0.75) return true; // the same thing filed under another type
        return m.type === type && o >= 0.6
            && (!(m.about || []).length || !about.length || m.about.some((a) => about.some((b) => a.toLowerCase() === b.toLowerCase())));
    });
}
function pushVersion(item, text, k, max = MAX_VERSIONS) {
    if (current(item) === text) return false;
    item.v.push({ text, k });
    while (item.v.length > max) {
        item.v.shift();
        item.v[0].k = null; // the oldest kept version can't fall back any further, so it stays
    }
    return true;
}

/**
 * Applies one reading. `at` = { byNum: {num: key}, newKeys, timeOf(num) → tracker time, lastNew }.
 * @returns {{added, updated, retired, opened, closed, events, breaks}}
 */
export function applyReading(st, data, at) {
    const r = { added: 0, updated: 0, retired: 0, opened: 0, closed: 0, events: 0, breaks: 0 };
    if (!data || typeof data !== 'object') return r;
    const newSet = new Set(at.newKeys);
    const keyOf = (n) => { const k = at.byNum[Number(n)]; return k && newSet.has(k) ? k : at.byNum[at.lastNew]; };
    const numOf = (n) => (newSet.has(at.byNum[Number(n)]) ? Number(n) : at.lastNew);
    const now = Date.now();
    const lim = Object.assign({ adds: 6, events: 2, threads: 1 }, at.limits || {});
    // running-clock time for a written time seen in message n: its local time plus that message's zone offset
    const atFor = (when, n) => {
        const w = storyMinutes(when);
        if (w == null) return at.absOf ? at.absOf(n) ?? null : null;
        let off = at.offOf ? at.offOf(n) || 0 : 0;
        // "8:00 PM PST" read in a message written in EST: shift by the difference
        const wz = zoneOffset(when), mz = at.zoneOf ? at.zoneOf(n) : null;
        if (wz != null && mz != null) off += mz - wz;
        return w + off;
    };
    const known = knownNames(st, at.names || []);
    const canon = (list) => [...new Set(list.map((n) => canonicalName(n, known)))];
    // the most important additions first, so the cap keeps those
    const mems = asList(data.memories).slice().sort((a, b) => (String(a?.op || 'add') === 'add' && String(b?.op || 'add') === 'add' ? (Number(b?.importance) || 1) - (Number(a?.importance) || 1) : 0));
    let adds = 0;

    for (const x of mems) {
        if (!x || typeof x !== 'object') continue;
        const op = String(x.op || 'add').toLowerCase();
        if (op === 'add') {
            const type = TYPES.includes(String(x.type).toLowerCase()) ? String(x.type).toLowerCase() : null;
            const split = splitLeadingWhen(str(x.text, 2000));
            const text = clampText(split.text, type === 'relationship' ? LIMITS.relationship : LIMITS.memory);
            if (!type || !text || adds >= lim.adds) continue;
            const about = canon(names(x.about));
            const dup = duplicateOf(st, type, about, text);
            if (dup) continue;
            if (type === 'relationship' && about.length >= 2) {
                // one per pair: an "add" for a pair that already has one becomes an update
                const same = activeMemories(st).find((m) => m.type === 'relationship' && about.every((a) => (m.about || []).some((b) => b.toLowerCase() === a.toLowerCase())));
                if (same) { if (pushVersion(same, text, keyOf(x.msg))) { same.updated = now; r.updated++; } continue; }
            }
            adds++;
            st.memories.push({
                id: newId(st, 'm'), type, about, keys: names(x.keys).slice(0, 4),
                imp: [1, 2, 3].includes(Number(x.importance)) ? Number(x.importance) : 1,
                when: pickWhen(split.when, at.timeOf(numOf(x.msg))) || str(x.when, 80),
                at: atFor(pickWhen(split.when, at.timeOf(numOf(x.msg))), numOf(x.msg)),
                msg: numOf(x.msg), v: [{ text, k: keyOf(x.msg) }], created: now, updated: now,
            });
            r.added++;
        } else if (op === 'update') {
            const m = st.memories.find((y) => y.id === x.id);
            const text = m ? clampText(splitLeadingWhen(str(x.text, 2000)).text, m.type === 'relationship' ? LIMITS.relationship : LIMITS.memory) : '';
            if (m && text && pushVersion(m, text, keyOf(x.msg))) { m.updated = now; m.retired = false; r.updated++; }
        } else if (op === 'retire') {
            const m = st.memories.find((y) => y.id === x.id);
            if (m && !m.retired && !m.pin) { m.retired = true; m.updated = now; r.retired++; }
        }
    }

    for (const x of asList(data.threads)) {
        if (!x || typeof x !== 'object') continue;
        const op = String(x.op || 'open').toLowerCase();
        if (op === 'open') {
            const title = str(x.title, 80), text = clampText(str(x.text, 2000), LIMITS.thread);
            if ((!title && !text) || r.opened >= lim.threads) continue;
            const w = words(`${title} ${text}`);
            if (st.threads.some((t) => t.status === 'open' && overlap(words(`${t.title} ${current(t)}`), w) >= 0.7)) continue;
            const due = str(x.due, 80);
            st.threads.push({ id: newId(st, 't'), title: title || text.slice(0, 60), status: 'open', opened: at.timeOf(numOf(x.msg)), due, dueAt: due ? atFor(due, numOf(x.msg)) : null, v: [{ text: text || title, k: keyOf(x.msg) }], created: now, updated: now });
            r.opened++;
        } else if (op === 'update') {
            const t = st.threads.find((y) => y.id === x.id);
            const text = clampText(str(x.text, 2000), LIMITS.thread);
            if (t && x.due && str(x.due, 80) !== t.due) { t.due = str(x.due, 80); t.dueAt = atFor(t.due, numOf(x.msg)); t.updated = now; }
            if (t && text && pushVersion(t, text, keyOf(x.msg))) { t.updated = now; r.updated++; }
        } else if (op === 'close') {
            const t = st.threads.find((y) => y.id === x.id);
            if (t && t.status === 'open') {
                Object.assign(t, { status: 'closed', resolution: clampText(str(x.resolution, 2000), LIMITS.resolution), closed: at.timeOf(numOf(x.msg)), closeK: keyOf(x.msg), updated: now });
                r.closed++;
            }
        }
    }

    for (const x of asList(data.timeline)) {
        if (r.events >= lim.events) break;
        const split = splitLeadingWhen(str(x?.event ?? x, 2000));
        const event = clampText(split.text, LIMITS.event);
        if (!event) continue;
        const ew = pickWhen(split.when || str(x?.when, 80), at.timeOf(numOf(x?.msg)));
        if (addEvent(st, { event, when: ew, origin: 'story', k: keyOf(x?.msg), msg: numOf(x?.msg), at: atFor(ew, numOf(x?.msg)) })) r.events++;
    }

    for (const n of asList(data.scene_breaks)) {
        const k = at.byNum[Number(n)];
        if (k && newSet.has(k) && !st.breaks[k]) { st.breaks[k] = 1; r.breaks++; }
    }
    return r;
}

// ─────────────────────────────── timeline ───────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Minutes since 1970 for "Friday, March 15, 2024, 5:25 AM" (weekday optional, 24h clock allowed), or null. */
export function storyMinutes(when) {
    const t = String(when || '').toLowerCase();
    const mi = MONTHS.findIndex((m) => new RegExp(`\\b${m}[a-z]*\\.?\\s+\\d`).test(t) || new RegExp(`\\d(?:st|nd|rd|th)?\\s+(?:of\\s+)?${m}`).test(t));
    if (mi < 0) return null;
    const d = t.match(new RegExp(`\\b${MONTHS[mi]}[a-z]*\\.?\\s+(\\d{1,2})\\b`)) || t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTHS[mi]}`));
    const y = t.match(/\b(\d{4})\b/);
    if (!d || !y) return null;
    let h = 0, min = 0;
    const c = t.match(/(\d{1,2}):(\d{2})\s*([ap])?\.?m?/);
    if (c) {
        h = Number(c[1]); min = Number(c[2]);
        if (c[3] === 'p' && h < 12) h += 12;
        if (c[3] === 'a' && h === 12) h = 0;
    }
    return Date.UTC(Number(y[1]), mi, Number(d[1]), h, min) / 60000;
}

/**
 * How long before (or after) `now` something was, in words: "earlier today", "yesterday", "3 days ago",
 * "last week", "2 months ago", "tomorrow", "in 5 days". Both are in-story times like the tracker's.
 * @returns {string} '' when either time can't be read
 */
export function relativeTime(when, now) {
    const a = typeof when === 'number' ? when : storyMinutes(when), b = typeof now === 'number' ? now : storyMinutes(now);
    if (a == null || b == null) return '';
    const mins = b - a;                                         // > 0: in the past
    const day = (m) => Math.floor(m / 1440);
    const days = day(b) - day(a);                               // calendar days apart
    const n = (k, unit) => `${k} ${unit}${k === 1 ? '' : 's'}`;
    const past = mins >= 0;
    const ad = Math.abs(days), am = Math.abs(mins);
    if (ad === 0) {
        if (am < 10) return past ? 'just now' : 'any minute now';
        if (am < 60) return past ? `${n(am, 'minute')} ago` : `in ${n(am, 'minute')}`;
        const h = Math.round(am / 60);
        return past ? (h <= 1 ? 'an hour ago' : `${n(h, 'hour')} ago`) : (h <= 1 ? 'in an hour' : `in ${n(h, 'hour')}`);
    }
    if (ad === 1) return past ? 'yesterday' : 'tomorrow';
    if (ad < 7) return past ? `${ad} days ago` : `in ${ad} days`;
    if (ad < 14) return past ? 'last week' : 'next week';
    if (ad < 60) { const w = Math.round(ad / 7); return past ? `${n(w, 'week')} ago` : `in ${n(w, 'week')}`; }
    if (ad < 365) { const m = Math.round(ad / 30.44); return past ? `${n(m, 'month')} ago` : `in ${n(m, 'month')}`; }
    const y = Math.round(ad / 365.25 * 10) / 10;
    const ys = Number.isInteger(y) ? n(y, 'year') : `${y} years`;
    return past ? `${ys} ago` : `in ${ys}`;
}
const rel = (when, now) => { const r = now != null && now !== '' ? relativeTime(when, now) : ''; return r ? ` (${r})` : ''; };

const evNorm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The same event: same wording, or close in time with mostly the same words. */
export function sameEvent(a, b) {
    if (evNorm(a.event) === evNorm(b.event)) return true;
    const ta = whenAt(a), tb = whenAt(b);
    const near = ta != null && tb != null ? Math.abs(ta - tb) <= 30 : (a.when || '') === (b.when || '');
    return near && overlap(a.event, b.event) >= 0.6;
}

/** Oldest first. Events without a readable date keep their place after the dated one before them. */
export function sortTimeline(items) {
    const out = [];
    let lastT = -Infinity;
    const keyed = items.map((e, i) => {
        const t = whenAt(e);
        if (t != null) lastT = t;
        return { e, i, t: t ?? lastT };
    });
    keyed.sort((a, b) => a.t - b.t || a.i - b.i);
    for (const x of keyed) out.push(x.e);
    return out;
}

/** Adds an event unless it's already there. @returns the new event or null */
export function addEvent(st, { event, when = '', origin = 'story', k = null, msg = null, at = null }) {
    const split = splitLeadingWhen(str(event, 2000));
    const e = { event: clampText(split.text, LIMITS.event), when: str(split.when && !when ? split.when : when, 80) };
    // the running-clock time: the message's, shifted by any date written in the text that differs from the message's
    if (at != null) e.at = at;
    if (!e.event) return null;
    const dup = st.timeline.find((x) => sameEvent(x, e));
    if (dup) { if (dup.hidden && origin === 'manual') { dup.hidden = false; return dup; } return null; }
    const out = { id: newId(st, 'e'), ...e, origin, k, msg, created: Date.now() };
    if (e.at == null) delete out.at;
    st.timeline.push(out);
    st.timeline = sortTimeline(st.timeline);
    return out;
}

/**
 * What Tracker's Milestones field reported for one message. A regenerated or swiped message replaces its own
 * earlier report. @returns {{own: {event, when}[], added: number}}
 */
export function addReported(st, reported, k, msg, off = 0, msgZone = null) {
    // a regenerated or swiped message replaces its own report; without a key (message not found) nothing is replaced
    if (k != null) st.timeline = st.timeline.filter((e) => !(e.origin === 'tracker' && e.k === k));
    const fresh = [];
    for (const r of reported || []) {
        const w = storyMinutes(r.when), wz = zoneOffset(r.when);
        const at = w == null ? null : w + off + (wz != null && msgZone != null ? msgZone - wz : 0);
        const e = addEvent(st, { event: r.event, when: r.when, origin: 'tracker', k, msg, at });
        if (e) fresh.push(e);
    }
    const mine = k != null ? st.timeline.filter((e) => e.k === k && !e.hidden) : fresh;
    return { own: mine.map((e) => ({ event: e.event, when: e.when })), added: fresh.length };
}

/**
 * The same report for a message that's still settling: it waits beside the timeline (a swipe or regenerate
 * replaces it, a delete or edit drops it) and goes onto the timeline once the message is old enough.
 */
export function holdReported(st, reported, k, msg, off = 0, msgZone = null) {
    const list = (reported || []).map((r) => ({ event: str(r?.event, 2000), when: str(r?.when, 80) })).filter((r) => r.event);
    st.held = st.held.filter((h) => h.k !== k);
    // a swipe replaces its own earlier report on the timeline too (from before the message was settling)
    if (k != null) st.timeline = st.timeline.filter((e) => !(e.origin === 'tracker' && e.k === k));
    if (list.length) st.held.push({ k, msg, off, zone: msgZone, reported: list, created: Date.now() });
    return { own: list, added: list.length };
}

/** Moves held milestones whose messages have settled onto the timeline. @returns {number} how many messages */
export function foldHeld(st, liveKeys, settling) {
    let n = 0;
    st.held = st.held.filter((h) => {
        if (!liveKeys.has(h.k)) return false;
        if (settling.has(h.k)) return true;
        addReported(st, h.reported, h.k, h.msg, h.off, h.zone);
        n++;
        return false;
    });
    return n;
}

// ─────────────────────────────── scenes ───────────────────────────────

/**
 * Splits the chat (from `fromIdx`) into scenes: a new one starts at a marked break, a move to a clearly
 * different place, a time jump of `gapMin` minutes or more, or after `maxLen` messages.
 * @returns {{start, end, keys}[]} chat indices; the last scene is the open one
 */
export function scenesOf(info, st, { fromIdx = 0, gapMin = 90, maxLen = 30 } = {}) {
    const usable = info.filter((x) => x.usable && x.i >= fromIdx);
    const out = [];
    let cur = null, prev = null;
    for (const x of usable) {
        let br = !cur;
        if (cur && !br) {
            if (st.breaks[x.key]) br = true;
            else if (cur.keys.length >= maxLen) br = true;
            else if (cur.keys.length >= 2) {
                const tp = prev.abs ?? storyMinutes(prev.time), tx = x.abs ?? storyMinutes(x.time);
                if (tp != null && tx != null && tx - tp >= gapMin) br = true;
                else if (prev.place && x.place && overlap(placeWords(prev.place), placeWords(x.place)) === 0 && overlap(placeWords(cur.place0 || prev.place), placeWords(x.place)) === 0) br = true;
            }
        }
        if (br) { cur = { start: x.i, end: x.i, keys: [], place0: x.place }; out.push(cur); }
        cur.end = x.i;
        cur.keys.push(x.key);
        if (!cur.place0 && x.place) cur.place0 = x.place;
        prev = x;
    }
    return out.map(({ start, end, keys }) => ({ start, end, keys }));
}
const PLACE_STOP = new Set('room area side front back near inside outside the of at in on by north south east west upper lower main small large old new'.split(' '));
const placeWords = (s) => new Set([...words(s)].filter((w) => !PLACE_STOP.has(w)));

/** Finished scenes that are fully read and have no history yet. */
export function scenesToWrite(scenes, st) {
    const closed = scenes.slice(0, -1);
    return closed.filter((s) => s.keys.every((k) => st.done[k]) && !st.scenes.some((x) => x.keys?.[0] === s.keys[0] && x.keys?.[x.keys.length - 1] === s.keys[s.keys.length - 1]));
}

export function sceneRequest({ user, char, transcript, words: n = 90 }) {
    const system = `You write short scene histories for a long roleplay between ${user} (played by the user) and ${char} (played by the AI). A writer continuing the story will read them to remember what happened. Use only what the messages say. Don't add objects, gifts, vows or events that no message states outright, and don't turn what was only talked about, suggested or planned into something that happened; a wrong detail here gets repeated in the story.

Return ONLY a JSON object:
{"title": "<3–7 words>", "where": "<the place, short>", "summary": "<2–4 sentences, at most ${n} words: what happened, what changed between the characters, anything decided or revealed>"}`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# The scene\n${transcript}\n\nReturn only the JSON object.` }];
}

/** The scene's messages as one transcript, trimmed from the middle if it's long. */
export function sceneTranscript(info, scene, budget = 16000, perMessage = 2500) {
    const parts = info.filter((x) => x.usable && x.i >= scene.start && x.i <= scene.end)
        .map((x) => `#${x.i} · ${x.name}${x.time ? ` · ${x.time}` : ''}\n${x.text.length > perMessage ? `${x.text.slice(0, perMessage)} […]` : x.text}`);
    let text = parts.join('\n\n');
    if (text.length <= budget) return text;
    const head = [], tail = [];
    let used = 0, a = 0, b = parts.length - 1;
    while (a <= b) {
        if (used + parts[a].length > budget / 2 && head.length) break;
        head.push(parts[a]); used += parts[a++].length;
        if (a > b) break;
        if (used + parts[b].length > budget) break;
        tail.unshift(parts[b]); used += parts[b--].length;
    }
    return [...head, `[… ${b - a + 1} messages skipped …]`, ...tail].join('\n\n');
}

export function addScene(st, scene, info, data) {
    const at = (i) => info[i] || {};
    const s = {
        id: newId(st, 's'),
        title: str(data?.title, 80) || 'Untitled scene',
        where: str(data?.where, 80) || at(scene.start).place || '',
        from: at(scene.start).time || '', to: at(scene.end).time || '',
        fromAt: at(scene.start).abs ?? null, toAt: at(scene.end).abs ?? null,
        text: str(data?.summary, 900),
        keys: [...scene.keys], start: scene.start, end: scene.end, settled: false, created: Date.now(),
    };
    if (!s.text) return null;
    st.scenes.push(s);
    st.scenes.sort((a, b) => (whenAt(a, 'from', 'fromAt') ?? 0) - (whenAt(b, 'from', 'fromAt') ?? 0) || (a.start ?? 0) - (b.start ?? 0));
    return s;
}

// ─────────────────────────────── what the story model sees ───────────────────────────────

const shortWhen = (w) => String(w || '').replace(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday),\s*/i, '').replace(/,\s*\d{4}/, '');
/** "December 16, 8:05 AM to 8:10 AM" (the date isn't repeated on the same day). */
function span(from, to) {
    const a = shortWhen(from), b = shortWhen(to);
    if (!b || a === b) return a;
    const da = a.replace(/,?\s*\d{1,2}:\d{2}.*$/, ''), db = b.replace(/,?\s*\d{1,2}:\d{2}.*$/, '');
    return `${a} to ${da && da === db ? b.slice(db.length).replace(/^,\s*/, '') : b}`;
}

/** The part that changes slowly: threads, relationships, promises, key facts, timeline, recent scenes. */
export function storyBlock(st, o = {}) {
    const { scenes = 5, olderScenes = 12, timeline = 40, header = true, ownership = null, now = '', nowAt = null, zones = false } = o;
    const clockNow = nowAt ?? (now || null);
    const out = [];
    const act = activeMemories(st);
    const open = st.threads.filter((t) => t.status === 'open');
    const due = (t) => {
        if (!t.due) return '';
        const r = clockNow != null ? relativeTime(whenAt(t, 'due', 'dueAt'), clockNow) : '';
        const late = r && r.endsWith(' ago');
        return ` (${late ? 'was due' : 'due'} ${t.due}${r ? `, ${r}` : ''})`;
    };
    // soonest deadline first, then the ones without one
    const byDue = open.slice().sort((a, b) => (whenAt(a, 'due', 'dueAt') ?? Infinity) - (whenAt(b, 'due', 'dueAt') ?? Infinity));
    if (open.length) out.push('### Open threads', ...byDue.map((t) => `- ${t.title}${due(t)}: ${current(t)}`));
    const rels = act.filter((m) => m.type === 'relationship');
    if (rels.length) out.push('', '### Relationships', ...rels.map((m) => `- ${(m.about || []).join(' & ')}: ${current(m)}`));
    const promises = act.filter((m) => m.type === 'promise');
    if (promises.length) out.push('', '### Promises not yet kept', ...promises.map((m) => `- ${current(m)}`));
    const key = act.filter((m) => m.type !== 'relationship' && m.type !== 'promise' && (m.pin || (m.type === 'fact' && m.imp >= 3)));
    if (key.length) out.push('', '### Key facts', ...key.map((m) => `- ${current(m)}`));
    const vtl = st.timeline.filter((e) => !e.hidden);
    if (vtl.length) {
        const tl = vtl.slice(-timeline);
        out.push('', '### Timeline');
        if (vtl.length > tl.length) out.push(`- (${vtl.length - tl.length} earlier events not shown)`);
        out.push(...tl.map((e) => `- ${e.when ? `${e.when}${rel(whenAt(e), clockNow)}: ` : ''}${e.event}`));
    }
    if (st.scenes.length) {
        const recent = st.scenes.slice(-scenes);
        const older = st.scenes.slice(0, -scenes).slice(-olderScenes);
        out.push('', '### Earlier scenes');
        if (older.length) out.push(...older.map((s) => `- ${s.from ? `${shortWhen(s.from)}${rel(whenAt(s, 'from', 'fromAt'), clockNow)} · ` : ''}${s.title}${s.where ? ` (${s.where})` : ''}`));
        out.push(...recent.map((s) => `- ${s.from ? `${span(s.from, s.to)}${rel(whenAt(s, 'from', 'fromAt'), clockNow)} · ` : ''}${s.where ? `${s.where}: ` : ''}${s.text}`));
    }
    if (!out.length) return '';
    const own = header ? ownershipForStory(ownership) : '';
    const counted = now && storyMinutes(now) != null ? `; "ago" and "in" are counted from the current story time, ${now}` : '';
    const zoneNote = zones ? ' Times are local to where each thing happened (with their time zone where known); "ago" and "in" already account for time-zone changes.' : '';
    const intro = `[Story memory: what has happened and what is still pending. Stay consistent with it. Times are in-story${counted}.${zoneNote}]`;
    return (header ? [intro, ...(own ? [own] : []), ''] : []).concat(out).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
}

/** The part that changes every turn: small memories the recent messages mention. */
export function recallBlock(st, text, max = 12, now = '') {
    const items = recallFor(st, text, max);
    if (!items.length) return '';
    const ago = (m) => ((m.type === 'event' || m.type === 'promise') && m.when ? rel(whenAt(m), now === '' ? null : now) : '');
    return ['[Details from earlier in the story that matter right now:]', ...items.map((m) => `- ${TYPE_LABEL[m.type]}${(m.about || []).length ? ` · ${m.about.join(', ')}` : ''}${ago(m)}: ${current(m)}`)].join('\n');
}

/** Everything, for a "previously" recap or a quick look. */
export function fullText(st) {
    const block = storyBlock(st, { scenes: 999, olderScenes: 0, timeline: 999, header: false });
    const rest = activeMemories(st).filter((m) => !ALWAYS(m));
    const more = rest.length ? ['', '### Other details', ...rest.map((m) => `- ${TYPE_LABEL[m.type]}${(m.about || []).length ? ` · ${m.about.join(', ')}` : ''}: ${current(m)}`)] : [];
    const closed = st.threads.filter((t) => t.status === 'closed');
    const done = closed.length ? ['', '### Resolved threads', ...closed.map((t) => `- ${t.title}: ${t.resolution || current(t)}`)] : [];
    return [block, ...more, ...done].join('\n').trim();
}

// ─────────────────────────────── running-clock times for entries saved before 1.2 ───────────────────────────────

/**
 * Entries saved before the running clock have only their written time. Ones from this chapter get their
 * message's clock time; settled ones (earlier chapters) are taken as first-zone time.
 * @returns how many were filled in
 */
export function backfillClock(st, info) {
    let n = 0;
    const byKey = new Map(info.map((x) => [x.key, x]));
    const fill = (item, field, atField, k) => {
        if (item[atField] != null || !item[field]) return;
        const w = storyMinutes(item[field]);
        if (w == null) return;
        const x = k != null ? byKey.get(k) : null;
        item[atField] = w + (x ? x.off || 0 : 0);
        n++;
    };
    for (const m of st.memories) fill(m, 'when', 'at', m.v?.[0]?.k);
    for (const e of st.timeline) fill(e, 'when', 'at', e.k);
    for (const t of st.threads) fill(t, 'due', 'dueAt', t.v?.[t.v.length - 1]?.k);
    for (const s of st.scenes) { fill(s, 'from', 'fromAt', s.keys?.[0]); fill(s, 'to', 'toAt', s.keys?.[s.keys.length - 1]); }
    if (n) st.timeline = sortTimeline(st.timeline);
    return n;
}

// ─────────────────────────────── importing the old milestone lorebook ───────────────────────────────

/** "- Event: date" lines (or "Event: date; Event: date") → [{event, when}] */
export function parseMilestoneLines(text) {
    return String(text ?? '').split(/\s*(?:;|\n)\s*/)
        .map((x) => x.trim().replace(/^[-•*]\s+/, '').trim())
        .filter((x) => x && !/^\[.*\]$/.test(x) && !/^(none|n\/a)$/i.test(x))
        .map((x) => { const i = x.lastIndexOf(': '); return i > 0 ? { event: x.slice(0, i).trim(), when: x.slice(i + 2).trim() } : { event: x, when: '' }; })
        .filter((x) => evNorm(x.event));
}

// ─────────────────────────────── earlier chapters ───────────────────────────────

const samePair = (a, b) => (a || []).length >= 2 && (b || []).length >= 2
    && (a || []).every((x) => (b || []).some((y) => y.toLowerCase() === x.toLowerCase()));

/**
 * Merges what was read from earlier chapters (`early`) into this chat's memory, underneath what's already
 * here: this chapter's versions stay on top (a relationship keeps its current text, with the earlier ones as
 * history). Everything from `early` is settled, so deleting messages here never removes it.
 * @returns {{memories, threads, events, scenes}} how many were added
 */
export function mergeEarlier(st, early) {
    settleAll(early);
    const r = { memories: 0, threads: 0, events: 0, scenes: 0 };
    const mem = [];
    for (const e of early.memories) {
        if (e.type === 'relationship') {
            const cur = st.memories.find((m) => m.type === 'relationship' && samePair(m.about, e.about));
            if (cur) {
                cur.v = [...e.v, ...cur.v];
                while (cur.v.length > MAX_VERSIONS) { cur.v.shift(); cur.v[0].k = null; }
                continue;
            }
        }
        const w = words(current(e));
        if (st.memories.some((m) => m.type === e.type && overlap(words(current(m)), w) >= 0.7)) continue;
        mem.push({ ...e, id: newId(st, 'm') });
        r.memories++;
    }
    st.memories = [...mem, ...st.memories];

    const thr = [];
    for (const t of early.threads) {
        const w = words(`${t.title} ${current(t)}`);
        if (st.threads.some((x) => overlap(words(`${x.title} ${current(x)}`), w) >= 0.7)) continue;
        thr.push({ ...t, id: newId(st, 't') });
        r.threads++;
    }
    st.threads = [...thr, ...st.threads];

    for (const e of early.timeline) if (addEvent(st, { event: e.event, when: e.when, origin: e.origin || 'story', k: null, msg: null })) r.events++;

    const sc = [];
    for (const s of early.scenes) {
        if (st.scenes.some((x) => overlap(words(x.text), words(s.text)) >= 0.7)) continue;
        sc.push({ ...s, id: newId(st, 's'), settled: true, start: null, end: null });
        r.scenes++;
    }
    st.scenes = [...sc, ...st.scenes];
    return r;
}

/** Every scene of a finished chapter (the last one is finished too) that has no history yet. */
export function scenesToWriteFinished(scenes, st) {
    return scenes.filter((s) => s.keys.length >= 2 && !st.scenes.some((x) => x.keys?.[0] === s.keys[0] && x.keys?.[x.keys.length - 1] === s.keys[s.keys.length - 1]));
}

// ─────────────────────────────── tidying (consolidation) ───────────────────────────────

/** When a list is longer than this, it gets tidied; the tidy aims for about 60% of it. */
export const TIDY_AT = { event: 20, fact: 40, person: 30, group: 20, place: 25, object: 25, promise: 12, timeline: 40, threads: 8 };
export const visibleTimeline = (st) => st.timeline.filter((e) => !e.hidden);
const openThreads = (st) => st.threads.filter((t) => t.status === 'open');
const tidyable = (st, type) => activeMemories(st).filter((m) => m.type === type && !m.pin);
const tlTidyable = (st) => visibleTimeline(st).filter((e) => e.origin !== 'manual' && e.origin !== 'import');

/** Lists over their limit (or every list worth tidying when `all`), biggest first. */
export function tidyTargets(st, all = false) {
    const out = [];
    for (const [type, at] of Object.entries(TIDY_AT)) {
        const n = type === 'timeline' ? tlTidyable(st).length : type === 'threads' ? openThreads(st).length : tidyable(st, type).length;
        // the timeline and threads are only merged and settled, not cut down hard
        const share = type === 'timeline' ? 0.8 : type === 'threads' ? 0.75 : 0.6;
        if (n > at || (all && n >= (type === 'threads' ? 3 : 6))) out.push({ kind: type, n, target: Math.max(4, Math.round((type === 'timeline' || type === 'threads' ? n : Math.min(n, at)) * share)) });
    }
    // lists with entries far over the length limit get shortened even when they aren't long
    for (const type of TYPES) {
        if (out.some((x) => x.kind === type)) continue;
        const items = tidyable(st, type);
        const max = (type === 'relationship' ? LIMITS.relationship : LIMITS.memory) * 1.4;
        if (items.some((m) => current(m).length > max)) out.push({ kind: type, n: items.length, target: Math.max(items.length, 1) });
    }
    return out.sort((a, b) => b.n / (TIDY_AT[b.kind] || 1) - a.n / (TIDY_AT[a.kind] || 1));
}

export function tidyRequest(st, kind, target, { user, char, ownership }) {
    if (kind === 'threads') {
        const list = openThreads(st).map((t) => `${t.id} | ${t.title}${t.due ? ` | due ${t.due}` : ''} | ${current(t)}`).join('\n');
        const recent = visibleTimeline(st).slice(-15).map((e) => `- ${e.when ? `${e.when}: ` : ''}${e.event}`).join('\n');
        const scenes = st.scenes.slice(-3).map((x) => `- ${x.title}${x.to ? ` (to ${x.to})` : ''}: ${x.text}`).join('\n');
        const system = `You tidy the open story threads of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). A thread is an arc or open question still in play: a plan, a deadline, an upcoming event, a mystery, an unresolved conflict.

- Merge threads about the same arc (the same conflict, plan, mystery or event, however they're worded) into one: give it a short title and one up-to-date sentence or two of what's pending.
- Close threads the story has settled (it happened, was done, was called off, was answered) or that stopped mattering, with a one-line resolution. Use the recent events and scenes below to judge.
- Keep the rest as they are (list them in "keep" alone). Aim for at most ${target} open threads.
- Keep a due date only if one of the merged threads has it; copy it exactly.

Return ONLY JSON:
{"keep": [{"ids": ["t3", "t9"], "title": "<short name>", "text": "<what's pending>", "due": "<copied, or empty>"}], "close": [{"id": "t4", "resolution": "<how it ended>"}]}
Every id must appear exactly once, in "keep" (alone or merged) or in "close".`;
        return [{ role: 'system', content: system }, { role: 'user', content: `# Open threads\n${list}\n\n# Recent events\n${recent || '(none)'}\n\n# Recent scenes\n${scenes || '(none)'}\n\nReturn only the JSON object.` }];
    }
    if (kind === 'timeline') {
        const list = tlTidyable(st).map((e) => `${e.id} | ${e.when || 'no date'} | ${e.event}`).join('\n');
        const fixed = visibleTimeline(st).filter((e) => e.origin === 'manual' || e.origin === 'import').map((e) => `- ${e.when}: ${e.event}`).join('\n');
        const system = `You tidy the timeline of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). A timeline holds only the story's real turning points and firsts (first meeting, first kiss, a confession, a move, an injury, a big decision), not everything that happened.

- Merge entries about the same moment or the same development into one, even when they're worded differently ("Legal challenge to the courtship" and "First legal objection lodged" are one event), keeping the most accurate time from among them.
- Drop only small moments (messages sent, errands, meals, conversations that changed nothing). Keep every first and every turning point. Keep about ${target} events.
- Each kept event: 3–12 words, past tense, no date in the text.
${fixed ? `- These are on the timeline already and stay; don't repeat them:\n${fixed}\n` : ''}
Return ONLY JSON: {"keep": [{"ids": ["e3", "e7"], "event": "<3–12 words>", "when": "<one of the given times, copied exactly>"}]}
Anything you don't keep is hidden.`;
        return [{ role: 'system', content: system }, { role: 'user', content: `# Timeline\n${list}\n\nReturn only the JSON object.` }];
    }
    const items = tidyable(st, kind);
    const list = items.map((m) => `${m.id} | ${(m.about || []).join(', ')} | importance ${m.imp || 1} | ${current(m)}`).join('\n');
    const system = `You tidy part of the memory of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). Below are all its "${kind}" memories. Make the list shorter and cleaner:

- Merge memories that say the same thing, or are parts of one thing, into one.
- Drop memories nobody will need again: descriptive color, one-off actions, play-by-play of what happened (the scene histories cover that), and anything another tool keeps:
${rowsFor(ownership)}
- Each kept memory: ONE sentence of at most ${kind === 'relationship' ? '50 words, saying how the two stand with each other now (not the story of how they got there)' : '30 words'}, keeping names and specifics (titles, places, numbers).${kind === 'relationship' ? ' Keep one per pair of characters.' : ''}
- If one is filed under the wrong type, give it the right one (${TYPES.join(', ')}).
- Keep at most ${target}.

Return ONLY JSON:
{"keep": [{"ids": ["m3", "m9"], "type": "${kind}", "about": ["<names>"], "text": "<one sentence>", "keys": ["<1–4 words>"], "importance": 1}], "drop": ["m4"]}
Every id must appear exactly once, in "keep" (alone or merged) or in "drop".`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# ${kind} memories\n${list}\n\nReturn only the JSON object.` }];
}
const rowsFor = (ownership) => (Array.isArray(ownership) && ownership.length ? ownership : DEFAULT_OWNERSHIP).filter((r) => r.owner === 'tracker' || r.owner === 'other').map((r) => `  - ${r.topic}`).join('\n');

/**
 * Applies a tidy. Merged and dropped memories are retired (kept, out of the prompt); timeline entries left
 * out are hidden. Ids the model didn't mention are left alone.
 * @returns {{kept, merged, dropped}}
 */
export function applyTidy(st, kind, data) {
    const r = { kept: 0, merged: 0, dropped: 0 };
    if (!data || typeof data !== 'object' || !Array.isArray(data.keep)) return null;
    const now = Date.now();
    if (kind === 'threads') {
        const pool = new Map(openThreads(st).map((t) => [t.id, t]));
        const used = new Set();
        for (const g of data.keep) {
            const ids = asList(g?.ids).filter((id) => pool.has(id) && !used.has(id));
            if (!ids.length) continue;
            ids.forEach((id) => used.add(id));
            const group = ids.map((id) => pool.get(id));
            const main = group[0];
            const title = str(g.title, 120), text = clampText(str(g.text, 2000), LIMITS.thread);
            if (title) main.title = title;
            if (text && text !== current(main)) pushVersion(main, text, group.map((t) => t.v[t.v.length - 1]?.k).filter(Boolean).pop() ?? null);
            const due = str(g.due, 80);
            const src = group.find((t) => t.due && t.due === due);
            if (src && src !== main) Object.assign(main, { due: src.due, dueAt: src.dueAt });
            main.updated = now;
            for (const t of group.slice(1)) { Object.assign(t, { status: 'closed', merged: main.id, resolution: `Merged into "${main.title}".`, closeK: null, updated: now }); r.merged++; }
            r.kept++;
        }
        for (const x of asList(data.close)) {
            const t = pool.get(x?.id);
            if (!t || used.has(t.id)) continue;
            used.add(t.id);
            Object.assign(t, { status: 'closed', tidied: true, resolution: clampText(str(x.resolution, 2000), LIMITS.resolution) || 'Settled.', closeK: null, updated: now });
            r.dropped++;
        }
        return used.size ? r : null;
    }
    if (kind === 'timeline') {
        const pool = new Map(tlTidyable(st).map((e) => [e.id, e]));
        const used = new Set();
        for (const g of data.keep) {
            const ids = asList(g?.ids).filter((id) => pool.has(id) && !used.has(id));
            if (!ids.length) continue;
            ids.forEach((id) => used.add(id));
            const main = pool.get(ids[0]);
            const whens = ids.map((id) => pool.get(id).when);
            main.event = clampText(splitLeadingWhen(str(g.event, 400)).text || main.event, LIMITS.event);
            if (g.when && whens.includes(String(g.when))) main.when = String(g.when);
            for (const id of ids.slice(1)) { Object.assign(pool.get(id), { hidden: true, tidied: 'merged' }); r.merged++; }
            r.kept++;
        }
        if (!used.size) return null; // nothing usable came back: change nothing
        for (const [id, e] of pool) if (!used.has(id)) { Object.assign(e, { hidden: true, tidied: 'dropped' }); r.dropped++; }
        st.timeline = sortTimeline(st.timeline);
        return r;
    }
    const pool = new Map(tidyable(st, kind).map((m) => [m.id, m]));
    const used = new Set();
    for (const g of data.keep) {
        const ids = asList(g?.ids).filter((id) => pool.has(id) && !used.has(id));
        if (!ids.length) continue;
        ids.forEach((id) => used.add(id));
        const group = ids.map((id) => pool.get(id));
        const main = group.reduce((a, b) => ((b.imp || 1) > (a.imp || 1) ? b : a), group[0]);
        const type = TYPES.includes(String(g.type).toLowerCase()) ? String(g.type).toLowerCase() : main.type;
        const text = clampText(splitLeadingWhen(str(g.text, 2000)).text, type === 'relationship' ? LIMITS.relationship : LIMITS.memory);
        // a merged memory can still be removed by deleting its newest source message; one made only of settled memories stays
        const newestK = group.map((m) => m.v[m.v.length - 1]?.k).filter(Boolean).pop() ?? null;
        main.type = type;
        if (asList(g.about).length) main.about = names(g.about);
        if (asList(g.keys).length) main.keys = names(g.keys).slice(0, 4);
        if ([1, 2, 3].includes(Number(g.importance))) main.imp = Number(g.importance);
        if (text && text !== current(main)) main.v.push({ text, k: newestK });
        while (main.v.length > MAX_VERSIONS) { main.v.shift(); main.v[0].k = null; }
        main.updated = now;
        for (const m of group) if (m !== main) { m.retired = true; m.tidied = 'merged'; m.mergedInto = main.id; m.updated = now; r.merged++; }
        r.kept++;
    }
    for (const id of asList(data.drop)) {
        const m = pool.get(id);
        if (m && !used.has(id)) { m.retired = true; m.tidied = 'dropped'; m.updated = now; used.add(id); r.dropped++; }
    }
    return used.size ? r : null;
}
