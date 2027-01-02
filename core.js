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
        nextId: { m: 1, t: 1, e: 1, s: 1, b: 1 },
        done: {}, breaks: {}, leaks: {},
        bundles: [], // 1.12: { id, title, keys, pin }; the details are memories with `bundle`
        memories: [], threads: [], timeline: [], scenes: [],
        held: [], // tracker milestones for messages that are still settling (see holdReported)
        shelf: [], // 1.18: uids of this chat's shelved memories; the memories themselves are in the story's archive file
        lastRun: null, lastError: null, imported: [],
    };
}

/** Fills in anything missing (older saves, hand edits). */
export function normalizeState(st) {
    // fills in place, so every holder of the object sees the same state
    const out = st && typeof st === 'object' ? st : {};
    for (const [k, v] of Object.entries(emptyState())) if (!(k in out)) out[k] = v;
    out.nextId = Object.assign({ m: 1, t: 1, e: 1, s: 1, b: 1 }, out.nextId);
    for (const k of ['done', 'breaks', 'leaks']) if (!out[k] || typeof out[k] !== 'object' || Array.isArray(out[k])) out[k] = {};
    for (const k of ['memories', 'threads', 'timeline', 'scenes', 'imported', 'held', 'bundles', 'shelf']) if (!Array.isArray(out[k])) out[k] = [];
    const bids = new Set(out.bundles.map((b) => b.id));
    for (const m of out.memories) if (m.bundle && !bids.has(m.bundle)) delete m.bundle;
    // 1.10.1: a list shape copied into the text ("due Monday… | …") is cut off where it's already stored
    for (const x of [...out.threads, ...out.memories]) {
        const cur = x?.v?.[x.v.length - 1];
        if (cur && typeof cur.text === 'string' && cur.text.includes('|')) cur.text = stripEcho(cur.text, { title: x.title, about: x.about }) || cur.text;
    }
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
const KEY_DATE = fnv('').length;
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
    return addCallers(addLeavers(fillPresence(storyClock((chat || []).map((m, i) => {
        // 2026-12-24: through Scribe when it's there (same shape), else Tracker Enhanced's message.tracker
        const raw = globalThis.Scribe?.trackerOf ? globalThis.Scribe.trackerOf(m) : m?.tracker;
        const t = raw && typeof raw === 'object' ? raw : {};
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
            here: presentIn(t),
            elapsedText: typeof t.TimeElapsed === 'string' ? t.TimeElapsed : '',
            elapsed: parseElapsed(t.TimeElapsed),
        };
    })))), userName);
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
/**
 * 1.19.3: wording changed by hand belongs to the message the entry came from, as the wording before it did: delete the
 * message and the corrected version goes too. Without a source (added by hand, carried over) there's none to inherit.
 */
export function pushHand(item, text) {
    const k = item.v[item.v.length - 1]?.k ?? null;
    item.v.push({ text, k, hand: true });
    return item;
}
/** The message a key names, when only its text was changed since (the key is its send date and its text). */
const sameMessage = (k, info) => { const d = k.slice(0, KEY_DATE); return info.find((x) => x.date != null && x.key.slice(0, KEY_DATE) === d) || null; };
/**
 * 1.19.3, before reconcile:
 *  - a correction stays when its message was only edited, not deleted;
 *  - corrections from before 1.19.3 lost their source: they get it back, or, when that message is gone, are retired.
 * @returns {{linked: number, gone: number}}
 */
export function fixHandLinks(st, info) {
    const r = { linked: 0, gone: 0 }, live = new Set(info.map((x) => x.key));
    // in later chapters, and with earlier ones read in, message numbers and missing sources mean something else
    const own = !(st.chapterN > 1) && !st.imported.length;
    /** @returns {string|null|undefined} the key; null: that message is gone; undefined: can't tell */
    const source = (o, when) => {
        if (!own || o.goneOnce || o.carried || o.origin === 'manual' || o.origin === 'import' || !Number.isFinite(o.msg) || !o.created) return undefined;
        const x = info[o.msg];
        if (!x || (x.date && x.date > o.created)) return null; // what's there now was written after this was recorded
        return x.usable && when && x.time === when ? x.key : undefined;
    };
    for (const o of [...st.memories, ...st.threads]) {
        for (let i = 0; i < o.v.length; i++) {
            const v = o.v[i];
            if (v.k && v.hand && !live.has(v.k)) { const x = sameMessage(v.k, info); if (x) { v.k = x.key; r.linked++; } }
            if (v.k != null || v.k0 || v.pf || i === 0 || !o.v[i - 1].k) continue;
            v.k = o.v[i - 1].k; v.hand = true; r.linked++;
        }
        const v = o.v[o.v.length - 1];
        if (o.v.some((y) => y.k != null || y.k0 || y.pf) || o.retired || o.status === 'closed') continue;
        const k = source(o, o.when || o.opened);
        if (k) { v.k = k; v.hand = true; r.linked++; }
        else if (k === null) {
            r.gone++;
            o.goneOnce = true; // brought back by the user, it stays
            o.updated = Date.now();
            if (o.status) Object.assign(o, { status: 'closed', resolution: 'The message this came from was deleted.', closeK: null });
            else Object.assign(o, { retired: true, tidied: 'gone' });
        }
    }
    for (const e of st.timeline) {
        if (!e.hand) continue;
        if (e.k) { if (!live.has(e.k)) { const x = sameMessage(e.k, info); if (x) { e.k = x.key; r.linked++; } } continue; }
        if (e.hidden || e.pf) continue;
        const k = source(e, e.when);
        if (k) { e.k = k; r.linked++; }
        else if (k === null) { e.hidden = true; e.tidied = 'gone'; e.goneOnce = true; r.gone++; }
    }
    return r;
}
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
        if (t.status === 'closed' && !ok(t.closeK)) { t.status = 'open'; t.resolution = ''; t.closed = ''; t.closeK = null; delete t.merged; changed++; }
        return t.v.length > 0;
    });
    // 1.16: finished because of a message that's gone: not finished after all
    for (const m of st.memories) if (m.done && !ok(m.doneK)) { m.retired = false; delete m.done; delete m.doneK; changed++; }
    const tl = st.timeline.length;
    st.timeline = st.timeline.filter((e) => ok(e.k));
    changed += tl - st.timeline.length;
    const sc = st.scenes.length;
    st.scenes = st.scenes.filter((s) => s.settled || (s.keys || []).every((k) => live.has(k)));
    changed += sc - st.scenes.length;

    // 1.11: what someone was told (or missed) in a message that's gone goes too
    for (const x of [...st.memories, ...st.threads, ...st.timeline, ...st.scenes]) for (const f of ['told', 'missed']) {
        if (!Array.isArray(x[f])) continue;
        const n = x[f].length;
        x[f] = x[f].filter((y) => ok(y.k));
        changed += n - x[f].length;
        if (!x[f].length) delete x[f];
    }
    for (const k of Object.keys(st.whoDone || {})) if (!live.has(k)) delete st.whoDone[k];

    const hd = st.held.length;
    st.held = st.held.filter((h) => live.has(h.k));
    changed += hd - st.held.length;
    for (const k of Object.keys(st.done)) if (!live.has(k)) delete st.done[k];
    for (const k of Object.keys(st.breaks)) if (!live.has(k)) delete st.breaks[k];
    return changed;
}

/** 1.15: chapters begun before memories were marked `carried`: the ones without a message in this chat came from earlier. @returns how many */
export function markCarried(st) {
    if (st.carriedV || !(st.chapterN > 1)) return 0;
    st.carriedV = 1;
    let n = 0;
    for (const m of st.memories) if (!m.carried && m.v[0]?.k == null) { m.carried = true; n++; }
    return n;
}
/**
 * 1.15: the carried-over memories sent with every reply. In the chapter they come from, the story model could still read
 * the messages; here a memory is all it has, so the important ones can't wait to be mentioned. Most important, then newest.
 */
export function carriedPicks(st, max = 24) {
    if (!(max > 0)) return [];
    const pinnedB = new Set((st.bundles || []).filter((b) => b.pin).map((b) => b.id));
    const all = activeMemories(st).map((m, i) => ({ m, i })).filter(({ m }) => m.carried && !m.shelved && (m.imp || 1) >= 2 && !ALWAYS(m) && !pinnedB.has(m.bundle));
    return all.sort((a, b) => b.m.imp - a.m.imp || b.i - a.i).slice(0, max).sort((a, b) => a.i - b.i).map((x) => x.m);
}

/** Makes everything permanent: used when a new chapter starts and the old messages are no longer in the chat. */
export function settleAll(st) {
    // milestones still settling are kept: their messages were copied into the new chapter as read
    for (const h of st.held.splice(0)) addReported(st, h.reported, null, h.msg, h.off, h.zone);
    for (const m of st.memories) { m.carried = true; if (m.doneK) m.doneK = null; for (const x of m.v) { if (x.k) x.k0 = x.k; x.k = null; } }
    st.carriedV = 1;
    // 1.18: which chapter each entry comes from, and who was met in it (shelved memories no longer say)
    const ch = st.chapterN ?? 1;
    for (const x of [...st.memories, ...st.threads, ...st.timeline, ...st.scenes]) x.ch ??= ch;
    st.chV = 1;
    st.met = unionWho(st.met || [], ...st.memories.flatMap((m) => m.v.map((v) => v.p || [])));
    for (const t of st.threads) { for (const x of t.v) { if (x.k) x.k0 = x.k; x.k = null; } if (t.closeK) t.closeK = null; }
    for (const e of st.timeline) e.k = null;
    for (const s of st.scenes) s.settled = true;
    for (const x of [...st.memories, ...st.threads, ...st.timeline, ...st.scenes]) for (const y of [...(x.told || []), ...(x.missed || [])]) y.k = null;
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
export function buildBatch(info, st, { holdBack = true, buffer = 0, budget = 14000, context = 2, perMessage = 9000, perContext = 1500 } = {}) {
    const pending = new Set(pendingIndices(info, st, holdBack, buffer));
    if (!pending.size) return null;
    const usable = info.filter((x) => x.usable);
    const out = [], newKeys = [], byNum = {};
    const pieceOf = (x, isNew) => {
        // 1.10.1: a new message is read whole (long replies used to lose everything after 4000 characters);
        // a context message only needs its end, the part leading into the new ones
        const body = isNew
            ? (x.text.length > perMessage ? `${x.text.slice(0, perMessage)} […]` : x.text)
            : (x.text.length > perContext ? `[…] ${x.text.slice(-perContext)}` : x.text);
        return `#${x.i} · ${x.name}${x.time ? ` · ${x.time}` : ''}${x.place ? ` · ${x.place}` : ''}${isNew ? '' : ' · (context, already recorded)'}\n${body}`;
    };
    // 1.11.1: each unread message brings at most `context` messages before it. An edit far back leaves one unread
    // message there; everything between it and the next unread one used to be sent along, whatever its size.
    let used = 0, lastJ = -1;
    for (let j = 0; j < usable.length; j++) {
        if (!pending.has(usable[j].i)) continue;
        const from = Math.max(lastJ + 1, j - context);
        const group = usable.slice(from, j + 1).map((x) => ({ x, isNew: x.i === usable[j].i }));
        const pieces = group.map((g) => pieceOf(g.x, g.isNew));
        const size = pieces.reduce((n, p) => n + p.length, 0);
        if (newKeys.length && used + size > budget) break;
        if (lastJ >= 0 && from > lastJ + 1) out.push(`[… #${usable[lastJ + 1].i}–#${usable[from - 1].i} left out: already recorded …]`);
        out.push(...pieces);
        for (const g of group) byNum[g.x.i] = g.x.key;
        newKeys.push(usable[j].key);
        used += size;
        lastJ = j;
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
/** "has not told her", "doesn't know": what somebody is unaware of is never a small detail. */
export const UNTOLD_RE = /\b(?:has|have|had|does|do|did)(?:n['’]t| not| never)(?: yet| ever| actually)? (?:tell|told|know|known|learn|learned|realize|realized|reveal|revealed)\b|\b(?:is|are|was|were) (?:unaware|not aware)\b/i;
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

/** A word's plain form, near enough to match "claws" with "claw". */
const stemOf = (w) => w.replace(/['’]s$/, '').replace(/(?<=\p{L}{3})(?<!s)s$/u, '');
// words any message has: sharing them means nothing
const PLAIN = new Set('noted note looked look looking year name someone something held hold stand standing remain away hand door front back once never ever still even way man woman people person time day night morning evening took take came come went going made make put set turned turn asked told said know known knew thing place house room home whether while until upon rather almost already another against toward two three four five first last long little left right old new'.split(' '));
const stems = (s) => new Set([...words(s)].map(stemOf).filter((w) => w.length > 2 && !PLAIN.has(w)));

/**
 * 1.11: the small memories worth sending for `text` (recent messages). A match counts for more the rarer it is:
 * the main characters' names are in most memories and in every message, so on their own they bring back nothing,
 * while a name, keyword or pair of words few memories share does. Newer and more important ones win ties, close
 * repeats of one already picked count for less, and the list ends where the matches get weak instead of being filled up.
 */
export function pickUnits(st, text, max = 12, skip = ALWAYS, sent = null) {
    // 1.12: a bundle is one thing: its details are looked at together, take one place, and come back together
    const pinnedB = new Set((st.bundles || []).filter((b) => b.pin).map((b) => b.id));
    const docs = [], byB = new Map();
    for (const m of activeMemories(st)) {
        if ((skip && skip(m)) || (skip && pinnedB.has(m.bundle)) || sent?.has(m)) continue;
        const b = m.bundle ? bundleOf(st, m) : null;
        if (!b) { docs.push({ m, ms: [m], imp: m.imp || 1 }); continue; }
        let u = byB.get(b.id);
        if (!u) { u = { b, ms: [], imp: 1 }; byB.set(b.id, u); docs.push(u); }
        u.ms.push(m); u.imp = Math.max(u.imp, m.imp || 1);
    }
    const N = docs.length;
    if (!N || !(max > 0)) return [];
    const q = stems(text);
    const toks = docs.map((d) => stems([d.b?.title || '', ...d.ms.map(current)].join(' ')));
    const df = new Map(), pf = new Map();
    for (const d of toks) for (const w of d) df.set(w, (df.get(w) || 0) + 1);
    const phrases = docs.map((d) => [...new Set([...(d.b ? [bundleCore(d.b), ...(d.b.keys || [])] : []), ...d.ms.flatMap((m) => [...(m.about || []), ...(m.keys || [])])].map((x) => String(x).toLowerCase().trim()).filter(Boolean))]);
    // how many memories a name or keyword belongs to: filed under it, or (one word) saying it
    for (const p of new Set(phrases.flat())) pf.set(p, docs.filter((m, i) => phrases[i].includes(p) || toks[i].has(stemOf(p))).length);
    const idf = (n) => Math.log(1 + N / Math.max(1, n));
    const rareName = Math.max(2, N * 0.2), rareWord = Math.max(2, N * 0.1);
    const hit = new Map();
    const said = (p) => { if (!hit.has(p)) hit.set(p, mentions(text, p)); return hit.get(p); };
    const nameWords = new Set(docs.flatMap((d) => d.ms.flatMap((m) => (m.about || []).flatMap((x) => [...stems(x)]))));
    // what a bundle is about, in single words: those of its name and keywords, and the ones several details share
    const people = new Set(docs.flatMap((d) => d.ms.flatMap((m) => (m.about || []).filter(isName).flatMap((x) => [...stems(x)]))));
    const subject = (d) => {
        const c = new Map();
        for (const m of d.ms) for (const w of stems([current(m), ...(m.keys || [])].join(' '))) c.set(w, (c.get(w) || 0) + 1);
        const min = Math.max(d.ms.length > 5 ? 3 : 2, d.ms.length * 0.25);
        return new Set([...stems([d.b.title, ...(d.b.keys || [])].join(' ')), ...[...c].filter(([, n]) => n >= min).map(([w]) => w)].filter((w) => w.length > 3 && !people.has(w)));
    };
    const rows = docs.map((m, i) => {
        let wd = 0, strong = false, shared = 0;
        const hits = [];
        let rare = 0;
        for (const p of phrases[i]) if (said(p)) { hits.push(idf(pf.get(p))); if (pf.get(p) <= rareName) rare++; }
        // one detail's keyword isn't enough to bring a whole bundle back: its own name or keywords are, or several of the details'
        strong = m.b ? rare >= 3 || [bundleCore(m.b), ...(m.b.keys || [])].some((p) => p && said(p.toLowerCase())) : rare > 0;
        // a bundle has many keywords: only its best few count, so size alone doesn't win
        const ph = hits.sort((x, y) => y - x).slice(0, 4).reduce((x, y) => x + y, 0);
        for (const w of toks[i]) if (q.has(w) && !nameWords.has(w)) { wd += idf(df.get(w)); if (df.get(w) <= rareWord) shared++; }
        return { m, i, ph, wd: wd / Math.sqrt(Math.max(6, toks[i].size)), ok: strong || (m.b ? [...subject(m)].filter((w) => q.has(w)).length >= 2 : shared >= 4) };
    }).filter((x) => x.ok);
    if (!rows.length) return [];
    const P = Math.max(...rows.map((x) => x.ph)) || 1, W = Math.max(...rows.map((x) => x.wd)) || 1;
    for (const x of rows) {
        x.base = x.ph / P + 0.8 * (x.wd / W);
        x.s = x.base + 0.15 * (x.m.imp - 1) + 0.25 * Math.pow(0.5, (N - 1 - x.i) / 25);
    }
    const top = Math.max(...rows.map((x) => x.base));
    const left = rows.filter((x) => x.base >= top * 0.35), out = [];
    while (left.length && out.length < max) {
        let best = null, bs = -Infinity;
        for (const x of left) {
            const near = out.reduce((n, y) => Math.max(n, overlap(toks[x.i], toks[y.i])), 0);
            const v = x.s - 0.6 * near;
            if (v > bs) { bs = v; best = x; }
        }
        left.splice(left.indexOf(best), 1);
        out.push(best);
    }
    return out.map((x) => x.m);
}
/** The same, as a flat list of memories. */
export const pickFor = (st, text, max = 12, skip = ALWAYS) => pickUnits(st, text, max, skip).flatMap((u) => u.ms);

// ─────────────────────────────── bundles (1.12) ───────────────────────────────
// Several memories that are really one thing (the terms of one contract). A bundle is a title and some keywords;
// its details stay memories of their own (`m.bundle`), so each keeps its versions, its message and who knows it.

/** Relationships and promises have their own place in the prompt, one line each: they stay out of bundles. */
export const canBundle = (m) => !!m && !m.retired && m.type !== 'relationship' && m.type !== 'promise';
export const bundleOf = (st, m) => (m?.bundle ? (st.bundles || []).find((b) => b.id === m.bundle) || null : null);
export const bundleParts = (st, b) => activeMemories(st).filter((m) => m.bundle === b.id);
const bundleCore = (b) => String(b.title || '').replace(/^(the|a|an)\s+/i, '').trim();

export function addBundle(st, { title, keys = [], ids = [] }) {
    const t = str(title, 80);
    if (!t) return null;
    const b = { id: newId(st, 'b'), title: t, keys: names(keys).slice(0, 6), created: Date.now(), updated: Date.now() };
    st.bundles.push(b);
    fileInto(st, b.id, ids);
    return b;
}
/** Puts memories into a bundle (`id` null takes them out). @returns how many moved */
export function fileInto(st, id, ids) {
    const b = id ? st.bundles.find((x) => x.id === id) : null;
    let n = 0;
    for (const m of st.memories) {
        if (!ids.includes(m.id) || (id && (!b || !canBundle(m))) || (m.bundle || null) === (id || null)) continue;
        if (id) m.bundle = id; else delete m.bundle;
        n++;
    }
    if (b && n) b.updated = Date.now();
    return n;
}
/** 1.12.1: a copy with the current wording and who knows it, but no message of its own; it stands right after the original. */
export function duplicateMemory(st, m) {
    const k = knowersOf(m, []), now = Date.now();
    const copy = {
        id: newId(st, 'm'), origin: 'manual', ...(m.whenHand ? { whenHand: true } : {}), type: m.type, about: [...(m.about || [])], keys: [...(m.keys || [])], imp: m.imp || 1,
        when: m.when || '', at: m.at ?? null, msg: null, ...(m.bundle ? { bundle: m.bundle } : {}),
        ...(Array.isArray(m.whoHand) ? { whoHand: [...m.whoHand] } : {}),
        v: [{ text: current(m), k: null, ...(k ? { p: [...k], pf: 1 } : {}) }], created: now, updated: now,
    };
    st.memories.splice(st.memories.indexOf(m) + 1, 0, copy);
    return copy;
}
/** The details go back to being separate memories. */
export function unbundle(st, id) {
    for (const m of st.memories) if (m.bundle === id) delete m.bundle;
    st.bundles = st.bundles.filter((b) => b.id !== id);
}
/** A new memory that names a bundle's subject outright belongs to it, also when the reader didn't say so. */
function bundleNamed(st, text) {
    return (st.bundles || []).find((b) => [bundleCore(b), ...(b.keys || [])].some((p) => /\s/.test(p.trim()) && mentions(text, p))) || null;
}
/** One detail said twice: the first stays, the repeat is retired, and whoever knew either knows it. */
export function foldRepeat(st, keepId, dropId) {
    const a = activeMemories(st).find((m) => m.id === keepId), d = activeMemories(st).find((m) => m.id === dropId);
    if (!a || !d || a === d || d.pin) return false;
    const ka = knowersOf(a, []), kd = knowersOf(d, []);
    if (!Array.isArray(a.whoHand) && ka && kd) {
        const cur = a.v[a.v.length - 1];
        cur.p = unionWho(ka, kd); cur.pf = 1;
    }
    a.keys = names([...(a.keys || []), ...(d.keys || [])]);
    a.imp = Math.max(a.imp || 1, d.imp || 1);
    Object.assign(d, { retired: true, tidied: 'merged', mergedInto: a.id, updated: Date.now() });
    a.updated = Date.now();
    return true;
}

/** Asks which loose memories are really details of one thing. */
export function bundleRequest(st, { user, char, max = 160 } = {}) {
    const loose = activeMemories(st).filter((m) => canBundle(m) && !m.bundle).slice(-max);
    const list = loose.map((m) => `${m.id} | ${m.type} | ${(m.about || []).join(', ')} | ${current(m)}`).join('\n');
    const have = st.bundles.map((b) => `${b.id} | ${b.title}\n${bundleParts(st, b).map((m) => `  - ${m.id} | ${current(m)}`).join('\n')}`).join('\n');
    const system = `You organize the memory notes of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). Some notes are really details of ONE specific thing, split over several lines. Find those groups, so they can be kept together under one title.

A good group is one concrete subject: the terms of one contract, one person's powers and how they work, the rules of one institution, what is known about one house, one plan and its parts.
- At least 3 notes per group. Every note in it must be a detail OF that subject, not just mention it or involve the same people.
- NOT a group: "facts about ${char}", a whole character, a relationship, a day, a scene, "miscellaneous", or notes that only share a name.
- A note goes in one group at most. Leave out every note you're unsure about; most notes belong to no group.
- "title": 2 to 5 plain words naming the subject ("The marriage contract"). "keys": 1 to 4 short phrases the story uses for it.
- "repeats": pairs in the group that say the same thing twice, the better note first. Only true repeats.
- Notes that belong to an existing bundle: give its id as "into" (any number of notes) and leave out the title.
Change no wording. Finding no group is a fine answer.

Return ONLY JSON: {"bundles": [{"title": "<subject>", "keys": ["<phrase>"], "ids": ["m3", "m9", "m12"], "repeats": [["m3", "m12"]]}, {"into": "b1", "ids": ["m20"], "repeats": []}]}`;
    return { loose, messages: [{ role: 'system', content: system }, { role: 'user', content: `${have ? `# Existing bundles\n${have}\n\n` : ''}# Notes\n${list}\n\nReturn only the JSON object.` }] };
}
/** The usable proposals from the answer, or null when it can't be read. `cast`: names that can't be a subject by themselves. */
export function readBundles(st, data, loose, cast = []) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.bundles)) return null;
    const free = new Set(loose.map((m) => m.id)), out = [];
    for (const g of data.bundles) {
        const into = st.bundles.find((b) => b.id === g?.into) || null;
        const title = into ? into.title : str(g?.title, 80);
        if (!title || (!into && cast.some((n) => sameWho(n, title)))) continue;
        const ids = [...new Set(asList(g.ids).map(String))].filter((id) => free.has(id));
        if (ids.length < (into ? 1 : 3)) continue;
        ids.forEach((id) => free.delete(id));
        const inGroup = new Set([...ids, ...(into ? bundleParts(st, into).map((m) => m.id) : [])]), gone = new Set(), repeats = [];
        for (const p of asList(g.repeats)) {
            const [a, d] = asList(p).map(String);
            // only a new note can be the repeat, and never one that something else was folded into
            if (!inGroup.has(a) || !ids.includes(d) || a === d || gone.has(a) || gone.has(d) || repeats.some((x) => x.keep === d)) continue;
            gone.add(d); repeats.push({ keep: a, drop: d });
        }
        out.push({ into: into?.id || null, title, keys: names(g.keys).slice(0, 4), ids, repeats });
    }
    return out;
}

/** A bundle's lines for the prompt; one shared "known by" goes on the title instead of on every line. */
function bundleLines(b, ms, cast) {
    const tags = ms.map((m) => (cast ? whoTag(m, cast) : ''));
    const same = tags.every((t) => t === tags[0]);
    return [`- ${b.title}${same ? tags[0] : ''}:`, ...ms.map((m, i) => `  - ${current(m)}${same ? '' : tags[i]}`)];
}

// ─────────────────────────────── the reading request ───────────────────────────────

/**
 * Threads whose time came and went long ago (by the story clock) without being closed: closed as lapsed.
 * The reader is asked about past-due threads first; this catches the ones it never settles.
 * @returns {number} how many were closed
 */
/**
 * 1.18.1: a due date that lies before the thread even began was misread ("until the equinox" became last September).
 * The date goes; a thread it had closed opens again. A date set by hand is left alone.
 */
export function fixDueDates(st) {
    let n = 0;
    for (const t of st.threads) {
        if (!t.due || t.dueHand || (t.status !== 'open' && !t.lapsed)) continue;
        const due = storyMinutes(t.due), began = storyMinutes(t.opened);
        if (due == null || began == null || due >= began - 1440) continue;
        Object.assign(t, { due: '', dueAt: null, updated: Date.now() });
        if (t.status === 'closed') Object.assign(t, { status: 'open', resolution: '', closed: '', closeK: null, lapsed: false });
        n++;
    }
    return n;
}
/** 1.18.1: opened again by the user: from here on only the user closes it. */
export function reopenThread(t) {
    Object.assign(t, { status: 'open', resolution: '', closed: '', closeK: null, lapsed: false, keep: true, updated: Date.now() });
    delete t.merged; delete t.tidied;
    return t;
}
export function lapseThreads(st, nowAt, hours = 48) {
    if (nowAt == null) return 0;
    let n = 0;
    for (const t of st.threads) {
        if (t.status !== 'open' || t.keep || t.dueAt == null || nowAt - t.dueAt < hours * 60) continue;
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
            if (text && pushVersion(t, stripEcho(text, { title: t.title }), k)) { t.updated = now; r.updated++; }
        }
    }
    for (const x of data.threads) {
        const t = open.get(x?.id);
        if (!t || t.status !== 'open') continue;
        const action = String(x.action || '').toLowerCase();
        if (action === 'close') {
            if (t.keep || !(Number(x.msg) >= 0) || x.msg === null || x.msg === '') continue;   // no evidence, no close
            Object.assign(t, { status: 'closed', resolution: clampText(str(x.resolution, 2000), LIMITS.resolution) || 'Settled.', closed: when, closeK: k, updated: now });
            r.closed++;
        } else if (action === 'merge') {
            const into = open.get(x.into);
            if (t.keep || !into || into === t || into.status !== 'open') continue;
            mergeWho(into, [into, t]);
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

Find entries that are about the same moment or the same development (the same decision, the same challenge, the same first), however they're worded, and merge each such group into one entry: 12–40 words, past tense, saying what it actually was (the terms of a deal, what was decided, what was revealed), not just that it happened, no date in the text, keeping every specific from the group, with the most accurate time from the group copied exactly.

Leave everything else alone. Don't merge things that merely happened on the same day, and don't drop anything.

Return ONLY JSON: {"merge": [{"ids": ["e12", "e15"], "event": "<12–40 words>", "when": "<one of the group's times>"}]}
Return {"merge": []} when there's nothing to merge.`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# The newest timeline entries\n${list}\n\nReturn only the JSON object.` }];
}

/**
 * 1.17.0: the checks after a reading as one request. Each check keeps its own instructions and its own answer
 * shape; the messages they all read are sent once, at the end. `checkPart` turns one check's request (built with
 * BATCH_MARK as its messages) into a part: its instructions, with "Return ONLY JSON:" pointed at its key, and its
 * data, with the messages taken out. Plans stay a request of their own: in 1.16.1, as the last part of the
 * loose-ends request, they came back empty.
 */
export const BATCH_MARK = '\u0001BATCH\u0001';
export function checkPart(key, messages, empty) {
    const sys = String(messages[0]?.content || ''), usr = String(messages[1]?.content || '');
    const system = sys.replace(/Return ONLY JSON:\s*/, `Your answer for this check goes under "${key}": `);
    const data = usr.replace(/\s*Return only the JSON object\.\s*$/, '').replace(/\s*# The (?:latest )?messages\n\u0001BATCH\u0001/, '').trim();
    return { key, system, data, empty };
}
export function combinedCheckRequest(parts, { user, char, batch }) {
    const n = parts.length, keys = parts.map((p) => `"${p.key}"`).join(', ');
    const skeleton = `{${parts.map((p) => `"${p.key}": ${JSON.stringify(p.empty)}`).join(', ')}}`;
    const system = `You do ${n} separate checks on the records of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). The checks share the same messages, given once at the end. Do each check by its own rules, as if it were the only one, and answer every one.

${parts.map((p, i) => `=== Check ${i + 1} of ${n}: "${p.key}" ===\n${p.system}`).join('\n\n')}

=== How to answer ===
Return ONLY one JSON object with exactly these ${n} keys, in this order: ${keys}. Each holds that check's answer, in the shape its check asks for. Give every key, even when a check finds nothing; then its answer is the empty one: ${skeleton}`;
    const userMsg = `${parts.map((p, i) => `=== For check ${i + 1}: "${p.key}" ===\n${p.data || '(nothing)'}`).join('\n\n')}\n\n=== The messages (for every check) ===\n${batch || '(none)'}\n\nReturn only the JSON object, with all ${n} keys: ${keys}.`;
    return [{ role: 'system', content: system }, { role: 'user', content: userMsg }];
}
/** A part's answer from the combined reply: the object itself, or a bare list put back under its list key. */
export function partAnswer(data, part) {
    if (!data || typeof data !== 'object' || !(part.key in data)) return null;
    const v = data[part.key];
    if (Array.isArray(v)) { const k = Object.keys(part.empty)[0]; return k ? { [k]: v } : null; }
    return v && typeof v === 'object' ? v : null;
}

/**
 * 1.10.1: the memory check. A small local reader gets the doer of a deed wrong ("'You sang,' Loki said" filed as
 * Loki singing) and files one moment twice (an event and a fact, or the timeline again). After each reading, a
 * separate request sees only the memories that reading wrote, the messages they came from and what was already
 * there, and fixes or drops them.
 * `items` = [{ id, type, about, text, isNew }], `others` = lines of what was already recorded.
 */
export function memoryCheckRequest({ user, char, items, others, batch }) {
    const list = items.map((m) => `${m.id} | ${m.type}${(m.about || []).length ? ` | about ${m.about.join(', ')}` : ''} | ${m.text}`).join('\n');
    const system = `You check the memory notes of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). Another reader just wrote the notes under "To check" from the messages below. It often gets the doer wrong and writes the same thing twice. Check each note against the messages:

- Who did it? The note must name the one who acted, not the one who speaks about it. In '"You sang all night," Loki said' it was the listener who sang, not Loki. Look through every message for where it actually happened.
- Did it happen? Something only suggested, offered, planned or joked about is not a done thing.
- Is it already recorded? If it says the same as anything under "Already recorded" (another memory, a timeline entry or an open thread), even in other words or as another type (an event and a fact about the same moment), it's a duplicate. Two notes under "To check" about the same moment are duplicates of each other: keep the better one.

For each note give one action:
- "ok": correct and new.
- "fix": the right facts are in the messages but the note gets them wrong. Give "text": the corrected note, one sentence, no date in it.
- "drop": a duplicate (give "dupOf": the id or line it repeats), or not supported by the messages at all.

Return ONLY JSON: {"check": [{"id": "m24", "action": "fix", "text": "<corrected note>"}, {"id": "m12", "action": "drop", "dupOf": "m11"}, {"id": "m9", "action": "ok"}]}`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# Already recorded\n${others || '(nothing yet)'}\n\n# To check\n${list}\n\n# The messages\n${batch}\n\nReturn only the JSON object.` }];
}

/** What a memory check sees as already recorded: other memories about the same people, recent timeline, open threads. */
export function memoryCheckContext(st, items, { timeline = 15 } = {}) {
    const ids = new Set(items.map((m) => m.id));
    const names = new Set(items.flatMap((m) => lowerAll(m.about)));
    const mems = activeMemories(st).filter((m) => !ids.has(m.id) && (!(m.about || []).length || lowerAll(m.about).some((a) => names.has(a)) || ALWAYS(m)));
    const lines = mems.slice(-60).map((m) => `${m.id} | ${m.type} | ${current(m)}`);
    lines.push(...visibleTimeline(st).slice(-timeline).map((e) => `${e.id} | timeline | ${e.event}`));
    lines.push(...openThreads(st).map((t) => `${t.id} | open thread | ${t.title}: ${current(t)}`));
    return lines.join('\n');
}

/**
 * Applies a memory check. `touched`: Map id → { isNew, before } (versions before the reading).
 * A dropped new memory is removed; a dropped update goes back to what it said before; a fix becomes the
 * current wording. Pinned memories and ones not written by this reading are left alone.
 */
export function applyMemoryCheck(st, data, touched) {
    if (!data || !Array.isArray(data.check)) return null;
    const r = { fixed: 0, dropped: 0 };
    for (const x of data.check) {
        const t = touched.get(String(x?.id || ''));
        const m = t && st.memories.find((y) => y.id === x.id);
        if (!m || m.pin || m.retired) continue;
        const action = String(x.action || '').toLowerCase();
        if (action === 'fix') {
            const text = clampText(stripEcho(str(x.text, 600), { about: m.about }), m.type === 'relationship' ? LIMITS.relationship : LIMITS.memory);
            if (!text || text === current(m)) continue;
            // the fixed wording replaces the reader's (same message), so an undo goes back past both
            m.v[m.v.length - 1] = { ...m.v[m.v.length - 1], text };
            m.checked = 'fixed'; m.updated = Date.now(); r.fixed++;
        } else if (action === 'drop') {
            if (t.isNew) { st.memories.splice(st.memories.indexOf(m), 1); r.dropped++; }
            else {
                if (m.v.length > t.before) m.v.length = Math.max(1, t.before);
                if (t.wasRetired) m.retired = true; // a revived one goes back to retired
                m.updated = Date.now(); r.dropped++;
            }
        }
    }
    return r;
}

/**
 * 1.10.3: timeline details. Entries (mostly the Tracker's Milestones) say that something happened ("Loki agrees to
 * Tony's workshop terms") but not what. While the messages they came from are still in the chat, a small request
 * rewrites them with the substance. `entries` = timeline entries, `messages` = those messages as text.
 */
export function timelineDetailRequest({ user, char, entries, messages }) {
    const list = entries.map((e) => `${e.id} | ${e.when || 'no date'} | ${e.event}`).join('\n');
    const system = `You add the details to timeline entries of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). Each entry below says THAT something happened, often as a bare title; the messages say WHAT. Long after these messages are gone, the entry is all that's left, so rewrite each one into a sentence that still makes sense to someone who never read them:

- A deal or agreement: who agreed to what, the terms, any date ("Loki agreed to meet Tony in the workshop on Wednesday to review press coverage of Evie's upbringing").
- A confession, secret or revelation: what it actually was.
- A decision, plan, gift, message or news: what exactly, from or to whom.

Say who did what to whom, the terms or the exact content, and why, when the messages give it.
Useless: "Loki's Proposition", "Ana's Pledge", "The Ring Returned", "A deal is struck".
Useful: "Ana offered Tom 5,000 crowns to pose as her fiancé until spring, so her uncle would release her inheritance."

12–40 words, past tense, names instead of pronouns, no date in the text. The entry's own title can be wrong about who did it: go by the messages. Messages marked (before) only show what led up to it. Use only what the messages say. A bare title must always be rewritten; leave out only entries that already say everything the messages do.

Return ONLY JSON: {"detail": [{"id": "e43", "event": "<12–40 words>"}]}`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# Timeline entries\n${list}\n\n# The messages they came from\n${messages}\n\nReturn only the JSON object.` }];
}
/** A bare title ("Loki's Proposition"): says that something happened, not what. */
export const isLabel = (t) => (String(t || '').match(/[\p{L}\p{N}'’-]+/gu) || []).length <= 6;
/**
 * 1.12.2: titles that lost the link to their message (editing an entry's date used to cut it) get it back, so they
 * can still be given their details. The message has to be at the entry's place and time. @returns how many
 */
export function relinkTimeline(st, info) {
    let n = 0;
    for (const e of st.timeline) {
        if (e.k || e.hidden || e.detailed || e.hand || !Number.isFinite(e.msg) || !['tracker', 'story'].includes(e.origin) || !isLabel(e.event)) continue;
        const x = info[e.msg], a = storyMinutes(e.when), b = storyMinutes(x?.time);
        if (!x?.usable || a == null || b == null || Math.abs(a - b) > 60) continue;
        e.k = x.key; n++;
    }
    return n;
}
/** Visible timeline entries still waiting for their details (and not written by hand). `keys`: only from these messages. */
export function detailTargets(st, keys = null) {
    return visibleTimeline(st).filter((e) => !e.detailed && !e.hand && e.origin !== 'manual' && e.k && (!keys || keys.has(e.k)));
}
/** Applies timeline details. `ids`: the entries that were asked about (all of them count as checked). */
export function applyTimelineDetail(st, data, ids) {
    if (!data || !Array.isArray(data.detail)) return null;
    const pool = new Map(st.timeline.filter((e) => ids.includes(e.id)).map((e) => [e.id, e]));
    let n = 0;
    for (const x of data.detail) {
        const e = pool.get(String(x?.id || ''));
        if (!e || e.origin === 'manual') continue;
        const text = clampText(stripEcho(splitLeadingWhen(str(x.event, 400)).text), LIMITS.event);
        if (text && !isLabel(text) && text.length > e.event.length * 0.8 && text !== e.event) { e.short = e.short || e.event; e.event = text; n++; }
    }
    // a bare title the model skipped is asked about again, a few times
    for (const e of pool.values()) { if (isLabel(e.event) && (e.tries = (e.tries || 0) + 1) < 3) continue; e.detailed = true; delete e.tries; }
    return { detailed: n };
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
        mergeWho(main, group);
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
    // a bundle that comes up is shown whole, so its details get updated instead of repeated
    const hot = new Set(recall.map((m) => m.bundle).filter(Boolean));
    for (const m of act) if (hot.has(m.bundle) && !recall.includes(m) && !always.includes(m)) recall.push(m);
    const fmt = (m) => `${m.id} [${m.type}]${m.bundle ? ` {${m.bundle}}` : ''} ${(m.about || []).join(', ')}${m.keys?.length ? ` (keys: ${m.keys.join(', ')})` : ''}: ${current(m)}${m.until ? ` (until ${m.until})` : ''}`;
    if (always.length || recall.length) lines.push('## Memories', ...always.map(fmt), ...recall.filter((m) => !always.includes(m)).map(fmt));
    if (st.bundles?.length) lines.push('', '## Bundles (memories marked {b…} are details of one subject)', ...st.bundles.map((b) => `${b.id} ${b.title}`), 'A new detail of one of these subjects: add it as its own memory with "bundle": "<id>" on it. A detail that changed: update that memory by its id. Anything that isn\'t a detail of the subject itself gets no "bundle".');
    const open = st.threads.filter((t) => t.status === 'open');
    const late = (t) => nowAt != null && t.dueAt != null && nowAt > t.dueAt + 60;
    if (open.length) lines.push('', '## Open threads (close the ones the new messages settle)', ...open.map((t) => `${t.id} ${t.plan ? '[plan] ' : ''}${t.title}${t.due ? ` (due ${t.due})` : ''}${late(t) ? ' [PAST DUE: if it happened, was done or was dropped, close it]' : ''}: ${current(t)}`));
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
    {"op": "add", "type": "<type>", "about": ["<names>"], "text": "<one sentence>", "keys": ["<words that should bring it back>"], "importance": 1, "until": "<only if it stops being true on a known date>", "msg": <message number>},
    {"op": "update", "id": "<existing id>", "text": "<the full new version>", "msg": <message number>},
    {"op": "retire", "id": "<existing id>", "msg": <message number>}
  ],
  "threads": [
    {"op": "open", "title": "<short name>", "text": "<what's pending and why it matters>", "due": "<when it's due or scheduled, if the story says>", "msg": <n>},
    {"op": "update", "id": "<existing id>", "text": "<the full new version>", "due": "<only if it changed>", "msg": <n>},
    {"op": "close", "id": "<existing id>", "resolution": "<how it ended>", "msg": <n>}
  ],
  "timeline": [{"event": "<12–40 words, past tense, with the specifics>", "msg": <n>}],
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
- A memory must make sense on its own to someone who never read the scene: name who, what exactly, and why it matters (the terms, the reason, the condition), not a title or a hint ("Loki keeps his written confession in a leather case and offered it to Cass as leverage against him", not "Loki has a leather case").
- No dates or times inside the text; the date is recorded separately.
- Never write a countdown ("has twenty days left"): it's wrong a day later. Write what the deadline is for ("Loki must be married by the end of his parole term") and put the date in "until", worked out from the message's own date and written in full ("Saturday, December 12, 2026"). "until" is also for anything else with a known end: a visit, a ban, a loan. Leave it out otherwise.
- No play-by-play ("then he said…, then she…"), no quotes longer than a few words, no recaps of a whole conversation.
- Skip descriptive color: smells, decor, food, how a room looks, gestures, outfits, moods of the moment.
- Record only what the messages actually say. No guesses, no interpretation of feelings that weren't shown.
- Something only suggested, offered, planned, imagined or joked about did not happen: record it as that ("Loki suggested…"), or as a thread, never as a done event, gift or fact.
- Name the one who DID it, not the one who talks about it. In dialogue, '"You sang all night," Loki said to Thor' means Thor sang. When a message only mentions something done earlier, check who did it before writing it down.
- An event is one moment; a fact is something that stays true. Never write the same moment as both, and don't add an event or fact that only repeats an existing memory, the timeline or an open thread in other words.
- Small named things matter: the restaurant's name, the waiter's name, the title of the book. Record them.
- Prefer "update" over "add" when an existing memory covers the same thing. Use the ids from "What's already recorded". Never add a duplicate, and never file the same thing under two types.
- "about" uses the name the story calls them by (usually the first name). "keys" are 1–4 short words or names likely to appear when it becomes relevant again.
- importance: 3 = shapes the whole story, 2 = matters for a while, 1 = small detail. What somebody hasn't been told, or doesn't know, is at least 2.
- Name the thing itself. Never "the truth", "his identity", "her secret", "the conditions": say which truth, which conditions ("Loki hasn't told Cass he was born a Frost Giant; she does know about New York"). Say whose it is, and who said it to whom.
- Most batches add 0–4 memories. Many add none.
- Threads are story arcs and open questions: plans, deadlines, upcoming events, mysteries, unresolved conflicts. Most batches open none.
- Before opening a thread, look at the open ones: if one already covers the same arc (the same conflict, plan, mystery or event), update that one instead. Never open a second thread for the same thing.
- Check every open thread against the new messages. Close it ("op": "close", with a one-line resolution) when it happened, was carried out, was called off, was answered, or stopped mattering. A scheduled event that takes place in these messages is closed, not updated.
- Update a thread only when something about it changed. Never update one just to say nothing happened.
- A thread's "due": when it's scheduled or due, if the story says (a dinner at 7, a holiday starting the 21st, "by Saturday"). Write it as a full date in the same format as the message times (e.g. "Saturday, December 21, 2024, 8:00 AM"), worked out from the message's own date. Leave it out when there's no date.
- Timeline: this is the only record of WHEN things happened, so don't miss a turning point: a first (meeting, kiss, fight), a deal or an offer that starts something, a confession or secret revealed, a decision, a move or departure, an injury, a death, a gift or object that changes hands and matters. Ask: would they still speak of this day months later? Usually one to three per batch when the story moves, never more than four, none when nothing turned. One entry per moment: an offer and its terms are one entry, not two. 12–40 words, past tense, saying what it actually was (the terms of a deal, what was decided, what was revealed), not just that it happened ("Loki agreed to meet Tony in the workshop on Wednesday to review the press coverage", not "Loki agreed to Tony's terms"). No date in the text. Never add one that's already on the timeline.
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

export const LIMITS = { relationship: 320, memory: 220, event: 280, thread: 260, resolution: 200 };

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

/**
 * Models sometimes copy the shape of the list they were shown into the text they write back
 * ("t4 | due Monday… | Evie asked…", "Evie | importance 2 | …"). Leading pieces like that are cut off.
 */
export function stripEcho(text, { title = '', about = [] } = {}) {
    let t = String(text ?? '').trim();
    const extra = new Set([title, (about || []).join(', ')].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean));
    for (let n = 0; n < 5; n++) {
        const m = t.match(/^([^|]{1,90})\|\s*/);
        if (!m) break;
        const head = m[1].trim(), low = head.toLowerCase();
        const echo = /^[mtes]\d+$/i.test(head) || /^\(?due\b/i.test(head) || /^importance\s*\d$/i.test(head) || low === 'no date' || extra.has(low)
            || /^(mon|tues|wednes|thurs|fri|satur|sun)day\b/i.test(head);
        if (!echo || t.length - m[0].length < 8) break;
        t = t.slice(m[0].length).trim();
    }
    return t.replace(/^\(?due [^)]*\)\s*[:\-–]\s*/i, '').trim();
}

/** A stored piece's lasting identity (ids can repeat across branches, so the creation time goes with it). */
export const uidOf = (x) => `${x.id}@${x.created || 0}`;
const lowerAll = (list) => (list || []).map((x) => String(x).toLowerCase());
const shareName = (a, b) => { const B = new Set(lowerAll(b)); return lowerAll(a).some((x) => B.has(x)); };
/** The words of a memory without the names it's about (names alone make every Loki-and-Evie memory look alike). */
function plainWords(text, about) {
    const w = words(text);
    for (const a of about || []) for (const x of words(a)) w.delete(x);
    return w;
}
const NAMED = new Set(['person', 'group', 'place', 'object']);
/** Does memory `m` say the same thing as a new one (type, about, plain words)? */
function similar(m, type, about, w) {
    const mw = plainWords(current(m), m.about);
    if (Math.min(mw.size, w.size) < 2) return evNorm(current(m)) === evNorm([...w].join(' ')) && m.type === type;
    const o = overlap(mw, w);
    if (o >= 0.8) return true; // the same thing filed under another type
    if (m.type !== type || o < 0.6) return false;
    // a person, group, place or object is only the same when it's about the same one
    if (NAMED.has(type)) return !!(m.about?.[0] && about[0] && m.about[0].toLowerCase() === about[0].toLowerCase());
    return !(m.about || []).length || !about.length || shareName(m.about, about);
}
/** Same thing said twice: an active memory saying the same. */
function duplicateOf(st, type, about, text) {
    const w = plainWords(text, about);
    return activeMemories(st).find((m) => similar(m, type, about, w));
}
/**
 * A retired memory (here, or in the archive) saying what the reader is adding again: it's needed after all,
 * so it comes back instead of a copy being added. `archived` = the archive's memories.
 */
export function retiredMatch(st, type, about, text, archived = []) {
    const w = plainWords(text, about);
    const live = new Set(st.memories.map(uidOf));
    return st.memories.find((m) => m.retired && similar(m, type, about, w))
        || archived.find((m) => !live.has(uidOf(m)) && similar(m, type, about, w)) || null;
}
/** Two relationship memories about the same pair: they share at least two names. */
export const samePairOf = (a, b) => { const B = new Set(lowerAll(b)); return lowerAll(a).filter((x) => B.has(x)).length >= 2; };
/** Drops the oldest version; the next one becomes permanent and keeps who was there for the dropped one (1.11). */
function dropOldest(item) {
    const old = item.v.shift(), next = item.v[0];
    next.k = null;
    if (old.p || next.p) next.p = unionWho(old.p, next.p);
}
function pushVersion(item, text, k, max = MAX_VERSIONS) {
    if (current(item) === text) return false;
    item.v.push({ text, k });
    while (item.v.length > max) dropOldest(item); // the oldest kept version can't fall back any further, so it stays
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
    const lim = Object.assign({ adds: 6, events: 4, threads: 1 }, at.limits || {});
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
            if (type === 'relationship' && about.length >= 2) {
                // one per pair: an "add" for a pair that already has one becomes an update
                const same = activeMemories(st).find((m) => m.type === 'relationship' && samePairOf(m.about, about));
                if (same) { if (pushVersion(same, text, keyOf(x.msg))) { same.updated = now; r.updated++; } continue; }
            }
            const dup = duplicateOf(st, type, about, text);
            if (dup) {
                // 1.11: said again in front of someone new: now they know it too
                const k = keyOf(x.msg);
                for (const n of at.hereOf?.(numOf(x.msg)) || []) if (knowersOf(dup) && !knows(dup, n)) addTold(dup, { n, k, how: 'heard' });
                continue;
            }
            // retired (or archived) earlier and needed again: it comes back, with the new wording on top
            const old = retiredMatch(st, type, about, text, at.archived || []);
            if (old) {
                let m = st.memories.find((y) => uidOf(y) === uidOf(old));
                if (!m) {
                    m = structuredClone(old);
                    if (st.memories.some((y) => y.id === m.id)) m.id = newId(st, 'm');
                    st.memories.push(m);
                }
                m.retired = false; delete m.tidied; delete m.mergedInto; m.revived = (m.revived || 0) + 1;
                pushVersion(m, text, keyOf(x.msg));
                m.updated = now;
                adds++; r.revived = (r.revived || 0) + 1;
                continue;
            }
            adds++;
            const into = canBundle({ type }) ? st.bundles.find((b) => b.id === String(x.bundle || '')) || bundleNamed(st, text) : null;
            st.memories.push({
                id: newId(st, 'm'), type, about, keys: names(x.keys).slice(0, 4), ...(into ? { bundle: into.id } : {}),
                imp: Math.max([1, 2, 3].includes(Number(x.importance)) ? Number(x.importance) : 1, UNTOLD_RE.test(text) ? 2 : 1),
                when: pickWhen(split.when, at.timeOf(numOf(x.msg))) || str(x.when, 80),
                at: atFor(pickWhen(split.when, at.timeOf(numOf(x.msg))), numOf(x.msg)),
                msg: numOf(x.msg), v: [{ text, k: keyOf(x.msg) }], created: now, updated: now,
            });
            setUntil(st.memories[st.memories.length - 1], str(x.until, 80), atFor(str(x.until, 80), numOf(x.msg)));
            r.added++;
        } else if (op === 'update') {
            const m = st.memories.find((y) => y.id === x.id);
            const text = m ? clampText(splitLeadingWhen(str(x.text, 2000)).text, m.type === 'relationship' ? LIMITS.relationship : LIMITS.memory) : '';
            if (m && text && pushVersion(m, text, keyOf(x.msg))) { m.updated = now; m.retired = false; delete m.done; delete m.doneK; delete m.expired; r.updated++; if (x.until) setUntil(m, str(x.until, 80), atFor(str(x.until, 80), numOf(x.msg))); }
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
            if (t && text && pushVersion(t, stripEcho(text, { title: t.title }), keyOf(x.msg))) { t.updated = now; r.updated++; }
        } else if (op === 'close') {
            const t = st.threads.find((y) => y.id === x.id);
            if (t && t.status === 'open' && !t.keep) {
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
    // 1.12.2: also against the title an entry had before its details, within the same day
    const dup = st.timeline.find((x) => sameEvent(x, e) || (x.short && evNorm(x.short) === evNorm(e.event) && Math.abs((whenAt(x) ?? Infinity) - (whenAt(e) ?? -Infinity)) <= 1440));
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
export function addReported(st, reported, k, msg, off = 0, msgZone = null, msgTime = '') {
    // a regenerated or swiped message replaces its own report; without a key (message not found) nothing is replaced
    if (k != null) st.timeline = st.timeline.filter((e) => !(e.origin === 'tracker' && e.k === k));
    const fresh = [];
    for (const r0 of reported || []) {
        // 1.12.2: a milestone is something that just happened, so a date far from its message's is the tracker's slip
        const mt = storyMinutes(msgTime), rt = storyMinutes(r0.when);
        const r = mt != null && (rt == null || Math.abs(rt - mt) > 720) ? { ...r0, when: msgTime } : r0;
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
export function foldHeld(st, liveKeys, settling, timeOf = null) {
    let n = 0;
    st.held = st.held.filter((h) => {
        if (!liveKeys.has(h.k)) return false;
        if (settling.has(h.k)) return true;
        addReported(st, h.reported, h.k, h.msg, h.off, h.zone, timeOf?.(h.k) || '');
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

export function sceneRequest({ user, char, transcript, words: n = 160 }) {
    const system = `You write short scene histories for a long roleplay between ${user} (played by the user) and ${char} (played by the AI). A writer continuing the story will read them to remember what happened. Use only what the messages say. Don't add objects, gifts, vows or events that no message states outright, and don't turn what was only talked about, suggested or planned into something that happened; a wrong detail here gets repeated in the story.

Return ONLY a JSON object:
{"title": "<3–7 words>", "where": "<the place, short>", "summary": "<3–6 sentences, at most ${n} words>", "gist": "<one sentence, at most 25 words: the one thing to remember about this scene>"}

The summary is what remains once these messages are gone, so it must hold the substance, not just the topic:
- An agreement or deal: what each side agreed to, the terms, any date.
- A decision or plan: what exactly, who, when.
- A secret, confession or revelation: what it actually was.
- A gift, message, call or news: what it was, from whom, what it said.
- Names of new people, places and things, and numbers that matter.
Never write "they discussed their plans" or "a deal was struck" without saying which plans or what deal.`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# The scene\n${transcript}\n\nReturn only the JSON object.` }];
}

/** The scene's messages as one transcript, trimmed from the middle if it's long. */
export function sceneTranscript(info, scene, budget = 24000, perMessage = 7000) {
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
        text: str(data?.summary, 1400),
        gist: str(data?.gist, 220),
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
    const { scenes = 5, olderScenes = 12, timeline = 40, header = true, ownership = null, now = '', nowAt = null, zones = false, who = null, carried = 0, summed = null, cover = null } = o;
    // 1.19: what the characters' pages and the chapter summaries already say isn't said again
    const said = cover ? sentencesOf(cover) : null;
    const covered = (x) => !!said && x.ch != null && !x.pin && isCovered(x.event ?? current(x), said);
    // 1.18: a chapter with its summary in the lorebook isn't told a second time here
    const told = (x) => !!(summed && x.ch != null && summed.has(x.ch));
    const tag = (x) => (who ? whoTag(x, who) : '');
    const clockNow = nowAt ?? (now || null);
    const out = [];
    const act = activeMemories(st);
    const open = st.threads.filter((t) => t.status === 'open' && (t.keep || !covered(t)));
    const line = (m) => `${current(m)}${untilNote(m, clockNow)}`;
    const due = (t) => {
        if (!t.due) return '';
        const r = clockNow != null ? relativeTime(whenAt(t, 'due', 'dueAt'), clockNow) : '';
        const late = r && r.endsWith(' ago');
        return ` (${late ? 'was due' : 'due'} ${t.due}${r ? `, ${r}` : ''})`;
    };
    // soonest deadline first, then the ones without one
    const byDue = open.slice().sort((a, b) => (whenAt(a, 'due', 'dueAt') ?? Infinity) - (whenAt(b, 'due', 'dueAt') ?? Infinity));
    const arcs = byDue.filter((t) => !t.plan), plans = byDue.filter((t) => t.plan);
    if (arcs.length) out.push('### Open threads', ...arcs.map((t) => `- ${t.title}${due(t)}: ${current(t)}${tag(t)}`));
    const past = (t) => { const w = whenAt(t, 'due', 'dueAt'); const n = typeof clockNow === 'number' ? clockNow : storyMinutes(clockNow); return w != null && n != null && n > w; };
    if (plans.length) out.push('', '### Planned, not done yet', ...plans.map((t) => `- ${current(t)}${t.due ? ` (${past(t) ? 'was planned for' : 'planned for'} ${t.due}${rel(whenAt(t, 'due', 'dueAt'), clockNow)}${past(t) ? '; that time has passed, so it has probably happened out of sight' : ''})` : ''}${tag(t)}`));
    const rels = act.filter((m) => m.type === 'relationship' && !covered(m));
    if (rels.length) out.push('', '### Relationships', ...rels.map((m) => `- ${(m.about || []).join(' & ')}: ${current(m)}`));
    const promises = act.filter((m) => m.type === 'promise' && !covered(m));
    if (promises.length) out.push('', '### Promises not yet kept', ...promises.map((m) => `- ${line(m)}${tag(m)}`));
    const key = act.filter((m) => m.type !== 'relationship' && m.type !== 'promise' && (m.pin || (m.type === 'fact' && m.imp >= 3)) && !bundleOf(st, m)?.pin && !covered(m));
    const pinnedB = (st.bundles || []).filter((b) => b.pin).map((b) => ({ b, ms: act.filter((m) => m.bundle === b.id) })).filter((x) => x.ms.length);
    if (key.length || pinnedB.length) out.push('', '### Key facts', ...key.map((m) => `- ${line(m)}${tag(m)}`), ...pinnedB.flatMap((x) => bundleLines(x.b, x.ms, who)));
    const from = carriedPicks(st, carried);
    if (from.length) {
        const inB = (st.bundles || []).map((b) => ({ b, ms: from.filter((m) => m.bundle === b.id) })).filter((x) => x.ms.length);
        out.push('', '### Established in earlier chapters', ...from.filter((m) => !bundleOf(st, m)).map((m) => `- ${line(m)}${tag(m)}`), ...inB.flatMap((x) => bundleLines(x.b, x.ms, who)));
    }
    // the end of the last chapter stays in view until this one has something of its own
    const fresh = (xs, k) => { const own = xs.filter((x) => !told(x)); return own.length >= k ? own : xs.filter((x) => !told(x) || xs.filter(told).slice(-(k - own.length)).includes(x)); };
    const vtl = fresh(st.timeline.filter((e) => !e.hidden && !covered(e)), cover ? 0 : 6);
    if (vtl.length) {
        const tl = vtl.slice(-timeline);
        out.push('', '### Timeline');
        if (vtl.length > tl.length) out.push(`- (${vtl.length - tl.length} earlier events not shown)`);
        out.push(...tl.map((e) => `- ${e.when ? `${e.when}${rel(whenAt(e), clockNow)}: ` : ''}${e.event}${tag(e)}`));
    }
    const scs = cover ? st.scenes.filter((x) => !told(x)) : fresh(st.scenes, 2);
    if (scs.length) {
        const recent = scs.slice(-scenes);
        const older = scs.slice(0, -scenes).slice(-olderScenes);
        out.push('', '### Earlier scenes');
        // 1.10.3: an older scene is one line of substance (its gist) when it has one, not just its title
        if (older.length) out.push(...older.map((s) => `- ${s.from ? `${shortWhen(s.from)}${rel(whenAt(s, 'from', 'fromAt'), clockNow)} · ` : ''}${s.gist || s.title}${s.where ? ` (${s.where})` : ''}${tag(s)}`));
        out.push(...recent.map((s) => `- ${s.from ? `${span(s.from, s.to)}${rel(whenAt(s, 'from', 'fromAt'), clockNow)} · ` : ''}${s.where ? `${s.where}: ` : ''}${s.text}${tag(s)}`));
    }
    if (!out.length) return '';
    const own = header ? ownershipForStory(ownership) : '';
    const counted = now && storyMinutes(now) != null ? `; "ago" and "in" are counted from the current story time, ${now}` : '';
    const zoneNote = zones ? ' Times are local to where each thing happened (with their time zone where known); "ago" and "in" already account for time-zone changes.' : '';
    const whoNote = who ? ' These notes are for you as the narrator, not for the characters: "[known by …]" lists who was there or has been told; anyone else has no way of knowing it, unless it is part of their own past.' : '';
    const intro = `[Story memory: what has happened and what is still pending. Stay consistent with it. Times are in-story${counted}.${zoneNote}${whoNote}]`;
    return (header ? [intro, ...(own ? [own] : []), ''] : []).concat(out).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
}

/** The part that changes every turn: small memories the recent messages mention. */
export function recallBlock(st, text, max = 12, now = '', who = null, carried = 0) {
    const items = pickUnits(st, text, max, ALWAYS, new Set(carriedPicks(st, carried)));
    if (!items.length) return '';
    const ago = (m) => ((m.type === 'event' || m.type === 'promise') && m.when ? rel(whenAt(m), now === '' ? null : now) : '');
    return ['[Details from earlier in the story that matter right now:]', ...items.flatMap(({ b, ms, m }) => (b ? bundleLines(b, ms, who) : [`- ${TYPE_LABEL[m.type]}${(m.about || []).length ? ` · ${m.about.join(', ')}` : ''}${ago(m)}: ${current(m)}${untilNote(m, now === '' ? null : now)}${who ? whoTag(m, who) : ''}`]))].join('\n');
}

/** Everything, for a "previously" recap or a quick look. */
export function fullText(st, archive = null) {
    const block = storyBlock(st, { scenes: 999, olderScenes: 0, timeline: 999, header: false });
    const rest = activeMemories(st).filter((m) => !ALWAYS(m));
    const more = rest.length ? ['', '### Other details', ...rest.map((m) => `- ${TYPE_LABEL[m.type]}${(m.about || []).length ? ` · ${m.about.join(', ')}` : ''}: ${current(m)}`)] : [];
    const closed = [...archivedOnly(st, archive, 'threads').reverse(), ...st.threads.filter((t) => t.status === 'closed')];
    const done = closed.length ? ['', '### Resolved threads', ...closed.map((t) => `- ${t.title}: ${t.resolution || current(t)}`)] : [];
    return [block, ...more, ...done].join('\n').trim();
}

// ─────────────────────────────── dates that were corrected (1.13.2) ───────────────────────────────
/**
 * An entry's date is its message's tracker Time. When that Time is corrected later, the entry follows, unless its
 * date was set by hand (`whenHand`) or was a different one to begin with. `st.times` remembers each message's Time
 * as last seen; for entries from before 1.13.2 the same clock time on another date counts as a correction.
 * @returns how many entries moved
 */
export function syncTimes(st, info) {
    const by = new Map(info.map((x) => [x.key, x])), seen = st.times || {}, next = {};
    const clockOf = (t) => (String(t || '').match(/\b\d{1,2}:\d{2}\s*(?:[AP]M)?/i) || [''])[0].toUpperCase().replace(/\s+/g, '');
    let n = 0;
    const follow = (o, f, af, keys) => {
        const xs = keys.map((k) => by.get(k)).filter((x) => x?.time);
        for (const x of xs) next[x.key] = x.time;
        if (!o[f] || o.whenHand) return;
        for (const x of xs) {
            if (o[f] === x.time) return;
            const was = seen[x.key];
            if (was ? was !== o[f] : !clockOf(o[f]) || clockOf(o[f]) !== clockOf(x.time)) continue;
            o[f] = x.time;
            if (af) { if (x.abs != null) o[af] = x.abs; else delete o[af]; }
            n++;
            return;
        }
    };
    for (const m of st.memories) follow(m, 'when', 'at', m.v.map((v) => v.k).filter(Boolean));
    for (const t of st.threads) follow(t, 'opened', null, t.v.map((v) => v.k).filter(Boolean));
    for (const e of st.timeline) follow(e, 'when', 'at', e.k ? [e.k] : []);
    for (const s of st.scenes) if (s.keys?.length) { follow(s, 'from', 'fromAt', [s.keys[0]]); follow(s, 'to', 'toAt', [s.keys[s.keys.length - 1]]); }
    if (n) {
        st.timeline = sortTimeline(st.timeline);
        st.scenes.sort((a, b) => (whenAt(a, 'from', 'fromAt') ?? 0) - (whenAt(b, 'from', 'fromAt') ?? 0));
    }
    st.times = next;
    return n;
}

// ─────────────────────────────── who knows what (1.11) ───────────────────────────────
// Every entry remembers who was there when it happened: the tracker's CharactersPresent for the message it came
// from, kept on the version (`p`), the event or the scene. Being told later is found by the knowledge check and
// kept in `told`; someone listed as present who slept through it or was out of earshot goes in `missed`. A list
// you write yourself (`whoHand`) replaces all of it. Entries with none of these are "not known" (null): untagged.

const TITLES = new Set('mr mrs ms miss dr doctor prof professor sir lady lord king queen prince princess agent captain director general the'.split(' '));
const nameParts = (n) => { const w = String(n || '').toLowerCase().match(/[\p{L}\p{N}'’-]+/gu) || []; const c = w.filter((x) => !TITLES.has(x)); return (c.length ? c : w).map((x) => aka.get(x) ?? x); };
let aka = new Map();
/** Other names the user's character has gone by in this chat, close to the current one ("Cass" for "Cassie"). */
export function otherNames(info, user, had = []) {
    const u = String(user || '').toLowerCase().trim(), out = new Set((had || []).filter((x) => x !== u));
    if (!/^[\p{L}'’-]{3,}$/u.test(u)) return [];
    for (const x of info) { const n = x.user ? String(x.name || '').toLowerCase().trim() : ''; if (n.length > 2 && n !== u && /^[\p{L}'’-]+$/u.test(n) && (n.startsWith(u) || u.startsWith(n))) out.add(n); }
    return [...out];
}
export function setAka(user, others) { const u = String(user || '').toLowerCase().trim(); aka = new Map((others || []).map((x) => [x, u])); }
/** "Xavier", "Professor Xavier" and "Charles Xavier" are one person; "Tony Stark" and "Howard Stark" aren't. */
export function sameWho(a, b) {
    const A = nameParts(a), B = nameParts(b);
    if (!A.length || !B.length) return false;
    const [s, l] = A.length <= B.length ? [A, B] : [B, A];
    return s.every((x) => l.includes(x));
}
const hasWho = (list, n) => (list || []).some((x) => sameWho(x, n));
function unionWho(...lists) {
    const out = [];
    for (const l of lists) for (const n of l || []) if (n && !hasWho(out, n)) out.push(n);
    return out;
}

/** Who the tracker says is in the scene, as a list of names, or null when it doesn't say. */
function presentIn(t) {
    const v = t.CharactersPresent ?? t.charactersPresent;
    const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\n]/) : null;
    if (!list) return null;
    const out = list.map((x) => String(typeof x === 'string' ? x : x?.name ?? '').replace(/\s*\(.*?\)\s*/g, ' ').trim()).filter((x) => x && x.length <= 60 && !/^(none|n\/a|unknown|nobody|no one|<.*>)$/i.test(x));
    return out.length ? out : null;
}
/** A message without a tracker counts the same people as the one before it. */
function fillPresence(info) {
    let last = null;
    for (const x of info) { if (x.here) last = x.here; else if (x.usable) x.here = last; }
    return info;
}

// ── people on a call (1.13.1) ──
// The tracker lists who is in the room, so somebody on the phone was nobody to the who-knows-what list: the story
// model got no word about them and let them know every scene in the chat. They're found by how they're narrated
// ("Natasha's voice had gone flat", "said Yelena") while a call is going on, never by being talked about.
const CALL_RE = /\b(?:phones?|cell(?:phone)?|dial(?:s|ed|led|ing)?|rang|rings? twice|ringing|voicemail|(?:silence|quiet|voice|breath|static|nothing|laugh|sigh)(?: \w+)? (?:on|down|over) the line|the line (?:rustled|hummed|crackled|settled|clicked|hissed|went|goes|was (?:quiet|silent|dead)|held|filled|stayed|fell)|other end|speakerphone|on speaker|video call|facetime|comms?|earpiece|radio)\b/i;
const HANGUP_RE = /\b(?:hung up|hangs up|hang up|ended the call|ends the call|call ended|disconnected|the line went dead|the line clicked|put the phone away|pocketed (?:the|her|his|their) phone)\b/i;
// 1.15.2: calls by magic mirror, scrying, hologram… Read from the narration only ("you told me on the mirror" is talk about one)
const SIGHT_RE = /(?<!\b(?:rear-?view|wing|side|bathroom|hall|dressing|vanity|full-length) )\bmirror\b|\bscry(?:s|ing)?\b|\bhologram\b|\bastral (?:form|projection)\b|\bvideo call\b|\bfacetime\b/i;
/** The moment such a call connects: from here on the other side hears what's said. */
const CONNECT_RE = /\bvoice (?:came|comes|carried|drifted|rose|spilled) (?:through|from|out of)\b|\b(?:glass|mirror|surface|image) (?:rippled|cleared|fogged)\b/i;
const SIGHT_END_RE = /\b(?:mirror|glass|surface|hologram|image|projection)(?: \p{Ll}+,? and)? (?:went|goes|turned) (?:dark|blank|black|dull|still)\b|\b(?:closed|pocketed|lowered|put away|tucked away|covered) (?:the|his|her|their) mirror\b|\bput (?:the|his|her|their) mirror away\b|\b(?:image|connection|hologram|projection) (?:faded|dissolved|vanished|broke|winked out)\b/iu;
const BODY = 'voice|tone|gaze|eyes|face|mouth|lips|smile|expression|brow|brows|head|hand|hands|jaw|attention|laugh';
const DOES = 'studied|studies|looked|looks|smiled|smiles|nodded|nods|tilted|tilts|leaned|leans|inclined|inclines|waited|waits|regarded|regards|watched|watches|paused|pauses|raised|raises|frowned|frowns|considered|considers|turned|turns';
const narrationOf = (t) => String(t || '').replace(/"[^"\n]*(?:"|$)|“[^”\n]*(?:”|$)/gm, ' " ');
const SAY = 'said|says|asked|asks|replied|answered|murmured|muttered|snapped|sighed|laughed|continued|added|called|cut in|announced|repeated|warned|told|drawled|whispered|exhaled|hummed';
const NM = "\\p{Lu}[\\p{L}’'-]*\\p{Ll}(?:\\s\\p{Lu}[\\p{L}’'-]*\\p{Ll}){0,2}";
const VOICE_RE = new RegExp(`(${NM})['’]s (?:\\p{Ll}+ )?(?:voice|tone)\\b|(${NM}) (?:${SAY})\\b|\\b(?:${SAY}) (${NM})`, 'gu');
/** On a call you can see, people are also shown looking, nodding, waiting: "Frigga studied Cass through the mirror". */
const SEEN_RE = new RegExp(`(${NM})['’]s (?:\\p{Ll}+ )?(?:${BODY})\\b|(${NM}) (?:${SAY}|${DOES})\\b|\\b(?:${SAY}) (${NM})`, 'gu');
const NOT_NAME = new Set('he she they it we you i his her their its my your our the a an this that these those then and but when as once finally even only still somewhere behind over across after before while someone everyone nobody nothing something another both neither who what where why how if so yes no not now there here for from in on at to with of or avenger avengers god'.split(' '));
/** 1.19.1: is this word written in lower case anywhere in the chat? Each word is looked for once per chat text. */
let lowerIn = null, lowerSeen = new Map();
function seenLower(w, all) {
    if (lowerIn !== all) { lowerIn = all; lowerSeen = new Map(); }
    if (!lowerSeen.has(w)) lowerSeen.set(w, new RegExp(`(^|[^\\p{L}])${escRe(w)}(?=$|[^\\p{L}])`, 'u').test(all));
    return lowerSeen.get(w);
}
/** Who speaks in the narration of a message (what's inside quotes is only talk about people). */
function voicesIn(text, all = text, re = VOICE_RE) {
    const t = narrationOf(text);
    const out = [];
    for (const m of t.matchAll(re)) {
        const w = (m[1] || m[2] || m[3] || '').split(/\s+/).map((x) => x.replace(/['’]s$/, ''));
        while (w.length && NOT_NAME.has(w[0].toLowerCase())) w.shift();
        const n = w.join(' ');
        // "at the Compound warned", "Rain whispered": a place or a thing, not a person
        const before = t.slice(Math.max(0, m.index - 6), m.index + m[0].indexOf(w[0] || ''));
        if (n.length <= 2 || /\b(?:the|a|an)\s+$/i.test(before) || seenLower(w[0].toLowerCase(), all)) continue;
        if (!hasWho(out, n)) out.push(n);
    }
    return out;
}
// 1.16: the tracker says who's there at the END of a message. Whoever acts in it and walks out before that ("Thor
// leaned over and read the line… the door closed behind him") was there for it too.
const ACTS = `${SAY}|${DOES}|sat|stood|took|went|put|got|gave|came|left|rose|held|set|drew|let|shook|spoke|began|caught|bent|threw|read|wrote|met|kept|made|found|felt|heard|saw|slid|\\p{Ll}{2,}ed`;
const actsIn = (nar, n) => nameWordsOf(n).some((w) => new RegExp(`(^|[^\\p{L}])${escRe(w)}(?:\\s\\p{Lu}[\\p{L}’'-]+){0,2}(?:\\s\\p{Ll}+ly)?\\s(?:${ACTS})(?=$|[^\\p{L}])`, 'u').test(nar));
/** Anyone the narration shows doing something, known or not: "Bucky Barnes crossed the mess hall", "Bucky's fork stopped". */
const ACTOR_RE = new RegExp(`(${NM})['’]s \\p{Ll}+|(${NM}) (?:\\p{Ll}+ly )?(?:${ACTS})\\b|\\b(?:${SAY}) (${NM})`, 'gu');
function addLeavers(info) {
    const was = info.map((x) => x.here);
    let p = -1;
    for (let i = 0; i < info.length; i++) {
        const x = info[i];
        if (!x.usable) continue;
        if (p >= 0 && x.here && was[p]) {
            const left = was[p].filter((n) => !hasWho(x.here, n));
            const nar = left.length ? narrationOf(x.text) : '';
            const out = left.filter((n) => actsIn(nar, n));
            if (out.length) x.here = unionWho(x.here, out);
        }
        p = i;
    }
    return info;
}

/** Adds the people on a call to who was there (`here`), and marks them (`far`). */
function addCallers(info, user = '') {
    const all = info.map((x) => x.text || '').join('\n');
    let on = [], lastCue = -99, lastVoice = new Map(), sight = -99;
    for (let i = 0; i < info.length; i++) {
        const x = info[i];
        if (!x.usable) continue;
        if (CALL_RE.test(x.text)) lastCue = i;
        const nar = narrationOf(x.text);
        if (SIGHT_RE.test(nar)) lastCue = sight = i;
        if (i - lastCue > 4) { on = []; continue; }
        const seen = i - sight <= 4;
        for (const n of x.here ? voicesIn(x.text, all, seen ? SEEN_RE : VOICE_RE) : []) {
            if (hasWho(x.here, n) || sameWho(n, user)) continue;
            // in the room a message ago: walking out while talking, not calling
            if (!hasWho(on, n) && info[i - 1]?.usable && hasWho(info[i - 1].here, n)) continue;
            // the message before is usually the one that made the call: they heard that one too, when it names them
            const nick = (y) => new RegExp(`(^|[^\\p{L}])${escRe(n.slice(0, 3))}\\p{L}*`, 'u').test(y.text);
            const p = info[i - 1];
            if (!hasWho(on, n) && seen) for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
                // they've been there since it connected, even if nobody had named them yet ("a woman's voice came through")
                const y = info[j], t = narrationOf(y.text);
                if (!y.usable || !y.here || SIGHT_END_RE.test(t)) break;
                if (!CONNECT_RE.test(t)) continue;
                for (let k = j; k < i; k++) if (info[k].usable && info[k].here && !hasWho(info[k].here, n)) info[k].far = unionWho(info[k].far, [n]);
                break;
            }
            if (!hasWho(on, n)) { on.push(n); if (p?.usable && p.here && CALL_RE.test(p.text) && nick(p) && !hasWho(p.here, n)) p.far = unionWho(p.far, [n]); }
            lastVoice.set(n, i);
        }
        on = on.filter((n) => i - (lastVoice.get(n) ?? -99) <= 2 && !hasWho(x.here, n));
        if (on.length && x.here) x.far = unionWho(x.far, on);
        if (HANGUP_RE.test(x.text) || (seen && SIGHT_END_RE.test(nar))) { on = []; lastCue = sight = -99; }
    }
    // 1.14: quiet for a few messages in the middle of a call and then talking again: they were on the line throughout
    for (let i = 0; i < info.length; i++) for (const n of info[i].far || []) {
        for (let j = i + 1; j <= i + 5 && j < info.length; j++) {
            if (HANGUP_RE.test(info[j - 1].text || '') || SIGHT_END_RE.test(narrationOf(info[j - 1].text))) break;
            if (!hasWho(info[j].far, n)) continue;
            for (let k = i + 1; k < j; k++) if (info[k].usable && info[k].here && !hasWho(info[k].here, n)) info[k].far = unionWho(info[k].far, [n]);
            break;
        }
    }
    for (const x of info) if (x.far?.length) x.here = unionWho(x.here, x.far);
    return info;
}

/** Everyone the tracker has ever listed in this chat, most present first. */
export function castOf(info) {
    const c = [];
    for (const x of info) for (const n of x.here || []) {
        const e = c.find((y) => sameWho(y.n, n));
        if (e) e.c++; else c.push({ n, c: 1 });
    }
    return c.sort((a, b) => b.c - a.c).map((x) => x.n);
}

/**
 * 1.16.2: the reader often leaves out which message something came from, and it was filed under the last one it read:
 * a trip talked over by the river became known to whoever stood near at lunch. Where that message says none of it and
 * one shortly before clearly does, the entry moves there (with its time). Looked at once per wording. @returns how many moved
 */
export function findSources(st, info, back = 12) {
    const at = new Map(info.map((x) => [x.key, x]));
    const nm = new Set(castOf(info).flatMap((n) => [...stems(n)]));
    const has = (x) => x.st || (x.st = stems(x.text));
    let n = 0;
    const look = (v, text) => {
        const x = at.get(v.k);
        if (v.src || !x) return null;
        v.src = 1;
        const w = [...stems(text)].filter((y) => !nm.has(y));
        if (w.length < 3 || v.pf) return null;
        const cov = (y) => w.filter((z) => has(y).has(z)).length / w.length;
        const c = cov(x);
        if (c > 0.25) return null;
        let best = null;
        for (let i = x.i - 1; i >= Math.max(0, x.i - back); i--) { const y = info[i]; if (!y.usable) continue; const d = cov(y); if (!best || d > best.d) best = { y, d }; }
        if (!best || best.d < 0.33 || best.d < c + 0.25) return null;
        v.k = best.y.key; n++;
        return { from: x, to: best.y };
    };
    const move = (o, r, f, af) => { if (r && !o.whenHand && o[f] === r.from.time && r.to.time) { o[f] = r.to.time; if (af && o[af] != null) o[af] = r.to.abs ?? o[af]; } if (r && 'msg' in o) o.msg = r.to.i; };
    for (const m of st.memories) m.v.forEach((v, i) => { const r = look(v, v.text); if (i === 0) move(m, r, 'when', 'at'); });
    for (const t of st.threads) t.v.forEach((v, i) => { const r = look(v, v.text); if (i === 0) move(t, r, 'opened'); });
    let moved = false;
    for (const e of st.timeline) { const r = look(e, e.event); if (r) { move(e, r, 'when', 'at'); moved = true; } }
    if (moved) st.timeline = sortTimeline(st.timeline);
    return n;
}

/** Notes on every entry who was there for it. Cheap; run whenever the chat or the memory changes. @returns how many changed */
export function stampWho(st, info) {
    const byKey = new Map(info.map((x) => [x.key, x]));
    // settled or hand-edited wordings have no message left: the message with the very same in-story time stands in
    const byTime = new Map();
    for (const x of info) if (x.time && x.here && !byTime.has(x.time)) byTime.set(x.time, x);
    let n = 0;
    const cast = castOf(info);
    const put = (o, p) => { if (p && JSON.stringify(o.p) !== JSON.stringify(p)) { o.p = p.slice(); n++; } };
    for (const m of [...st.memories, ...st.threads]) for (const v of m.v) {
        if (v.pf) { // settled by a merge
            // 1.12: merges used to count what a memory is about ("marriage contract") among the people who know it
            const p = (v.p || []).filter((x) => isName(x) || hasWho(cast, x));
            if (p.length && p.length !== v.p?.length) { v.p = p; n++; }
            continue;
        }
        if (v.k != null) put(v, byKey.get(v.k)?.here);
        else if (!v.p && m.origin !== 'manual' && !m.v.some((y) => y.p || y.k != null)) put(v, byTime.get(m.when || m.opened)?.here);
    }
    for (const e of st.timeline) {
        if (e.pf) continue;
        if (e.k != null) put(e, byKey.get(e.k)?.here);
        else if (!e.p && e.when) put(e, byTime.get(e.when)?.here);
    }
    for (const s of st.scenes) {
        const xs = (s.keys || []).map((k) => byKey.get(k)).filter((x) => x?.here);
        if (!xs.length || xs.length < (s.keys || []).length * 0.5) continue;
        const cnt = castOf(xs).map((name) => ({ name, c: xs.filter((x) => hasWho(x.here, name)).length }));
        put(s, cnt.filter((x) => x.c >= xs.length * 0.8).map((x) => x.name));
        const part = cnt.filter((x) => x.c < xs.length * 0.8).map((x) => x.name);
        if (JSON.stringify(s.part || []) !== JSON.stringify(part)) { if (part.length) s.part = part; else delete s.part; n++; }
    }
    return n;
}

/** These concern the people they're about, who know it without a scene for it (`cast`: only actual characters count). */
const OWN = new Set(['relationship', 'promise', 'fact', 'person']);
/** Who knows an entry, or null when that isn't recorded. */
/** One of `cast` a name in a text stands for: "Natasha Romanoff", "Cassandra Iris Cain" for Cass, "Nat". */
function inCast(raw, cast) {
    const full = (cast || []).find((y) => sameWho(y, raw));
    if (full) return full;
    const a = nameParts(raw)[0] || '';
    const near = (cast || []).filter((y) => { const b = nameParts(y); return b.length === 1 && Math.min(a.length, b[0].length) >= 3 && (a.startsWith(b[0]) || b[0].startsWith(a)); });
    return near.length === 1 ? near[0] : null;
}
const NAME_LIST = new RegExp(`^(${NM}(?:(?:,\\s+and\\s+|,\\s+|\\s+and\\s+)${NM})*)\\s+(?!(?:is|was|were|are)\\s+(?:secretly|unaware|unknowingly))(?:\\p{Ll}+ly\\s+)?\\p{Ll}+`, 'u');
const TOLD_RE = new RegExp(`\\b(?:told|informed|asked|warned|confronted|reminded|assured|promised|thanked|persuaded|convinced|(?:revealed|confessed|explained|admitted|apologized|proposed) to)\\s+(${NM})`, 'u');
const doerCache = new Map();
/** 1.16: who an event's own sentence shows doing it, or being told in it: they know it, whatever the tracker said. */
export function doersOf(text, cast) {
    const key = `${(cast || []).join('|')}\n${text}`;
    if (doerCache.has(key)) return doerCache.get(key);
    const t = String(text || '').replace(/^(?:While|After|As|When|During|Following|Before|Upon|In|At|On)\b[^,]{0,120},\s+/, '');
    const head = t.match(NAME_LIST)?.[1] || '';
    const out = unionWho(head.split(/,\s+and\s+|,\s+|\s+and\s+/).filter(Boolean).map((n) => inCast(n, cast)), head ? [inCast(t.match(TOLD_RE)?.[1] || '', cast)] : []);
    if (doerCache.size > 3000) doerCache.clear();
    doerCache.set(key, out);
    return out;
}
export function knowersOf(x, cast = null) {
    if (Array.isArray(x.whoHand)) return x.whoHand;
    const lists = x.v ? x.v.map((y) => y.p).filter(Boolean) : x.p ? [x.p] : [];
    if (!lists.length) return null; // who was there isn't known, so being told says nothing about the others
    const own = OWN.has(x.type) ? (x.about || []).filter((a) => !cast || hasWho(cast, a)) : [];
    const did = cast && (x.event != null || x.v?.length) ? doersOf(x.event ?? current(x), cast) : []; // (a scene has neither: its own list counts)
    const there = unionWho(...lists, own, did).filter((n) => !(x.missed || []).some((y) => sameWho(y.n, n)));
    return unionWho(there, (x.told || []).map((y) => y.n));
}
const knows = (x, n) => hasWho(knowersOf(x), n);
function addTold(x, { n, k, how = 'told', from = '' }) {
    x.told = [...(x.told || []), { n, k, how, ...(from ? { from } : {}) }];
    if (x.told.length > 20) x.told = x.told.slice(-20);
}
/** After a merge the text holds everything from the group, so only those who knew every part know it (or, when nobody did, anyone who knew some). */
function mergeWho(main, group) {
    const lists = group.map((x) => knowersOf(x, [])).filter(Boolean); // [] = only who was there or told, not what it's about
    if (!lists.length || group.some((x) => Array.isArray(x.whoHand))) return;
    let all = lists[0].filter((n) => lists.every((l) => hasWho(l, n)));
    if (!all.length) all = unionWho(...lists);
    delete main.told; delete main.missed;
    if (main.v) for (const v of main.v) { v.p = all.slice(); v.pf = 1; }
    else { main.p = all; main.pf = 1; }
}

/**
 * 1.14: notes to put INTO the chat the story model reads, around the parts that somebody now in the scene wasn't
 * there for. A list at the end of the prompt has to be matched to a scene fifty messages up; these stand right at it.
 * @returns {{before: number, text: string}[]} `before`: the chat index the note goes in front of
 */
export function sceneNotes(info, user = '', people = 5) {
    const xs = info.filter((x) => x.usable && x.here), last = xs[xs.length - 1];
    if (!last) return [];
    const now = last.here.filter((n) => !sameWho(n, user)).slice(0, people);
    const join = (l) => (l.length > 2 ? `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}` : l.join(' and '));
    const narr = (t) => String(t || '').replace(/"[^"\n]*(?:"|$)|“[^”\n]*(?:”|$)/gm, ' ');
    const away = xs.map((x) => now.filter((n) => !hasWho(x.here, n)));
    // one message where the tracker dropped somebody the narration still shows is a slip, not an absence
    away.forEach((a, i) => { away[i] = a.filter((n) => away[i - 1]?.includes(n) || away[i + 1]?.includes(n) || !nameWordsOf(n).some((w) => mentions(narr(xs[i].text), w))); });
    const out = [];
    let was = [];
    for (let i = 0; i < xs.length; i++) {
        const a = away[i];
        if (a.join('|') === was.join('|')) continue;
        const back = was.filter((n) => !a.includes(n)), bits = [];
        if (back.length) bits.push(`${join(back)} ${back.length > 1 ? 'are' : 'is'} here from this point, and ${back.length > 1 ? 'know' : 'knows'} nothing of what was said, done or thought in the part above, unless it's told on the page.`);
        if (a.length) {
            let j = i; while (j + 1 < xs.length && away[j + 1].join('|') === a.join('|')) j++;
            const part = xs.slice(i, j + 1), who = unionWho(...part.map((x) => x.here)), far = unionWho(...part.map((x) => x.far));
            const near = who.filter((n) => !hasWho(far, n));
            bits.push(`The next part happens without ${join(a)}. In it: ${join(near) || 'nobody'}${far.length ? `, with ${join(far)} on a call` : ''}. ${join(a)} ${a.length > 1 ? "don't" : "doesn't"} see, hear or learn any of it.`);
        }
        out.push({ before: xs[i].i, text: `[${bits.join(' ')}]` });
        was = a;
    }
    return out;
}
/** For the very end of the prompt: who in the scene missed what lately, and the check that catches a false "you said". */
export function awayLine(info, user = '', recent = 80, known = []) {
    const xs = info.filter((x) => x.usable && x.here), last = xs[xs.length - 1];
    if (!last) return '';
    const list = last.here.filter((n) => !sameWho(n, user)).slice(0, 4).map((n) => ({ n, g: absences(info, n, known).gaps.filter((g) => last.i - g.last <= recent).slice(-2) })).filter((x) => x.g.length);
    if (!list.length) return '';
    const names = list.map((x) => x.n);
    return `[${list.map((x) => `${x.n} missed ${x.g.map((g) => `${span(g.from, g.to)}${g.place ? ` at ${g.place.split(',')[0]}` : ''} (${g.with.join(', ')})`).join(' and ')}.`).join(' ')} Before ${names.join(' or ')} brings something up, or says "you said" or "you told me", find the line where it was said to them. If it was only said in a part they missed, they don't know it: leave it out or let them ask.]`;
}

/** For the very end of the prompt: the people who joined in the last few messages, by name. '' when there are none. */
export function newcomerLine(info, user = '', recent = 12, known = []) {
    const xs = info.filter((x) => x.usable && x.here), last = xs[xs.length - 1];
    if (!last) return '';
    const list = last.here.filter((n) => !sameWho(n, user) && !hasWho(known, n)).map((n) => ({ n, at: xs.findIndex((x) => hasWho(x.here, n)) })).filter((x) => x.at > 0 && xs.length - x.at <= recent);
    if (!list.length) {
        // a call was just made and nobody has spoken on it yet
        // (a mirror or the like stays open for a few messages before the other side is named)
        const us = info.filter((x) => x.usable), nar = (x) => narrationOf(x.text), end = us.findLastIndex((x) => HANGUP_RE.test(x.text) || SIGHT_END_RE.test(nar(x)));
        const cue = !last.far?.length && end < us.length - 1 && (CALL_RE.test(us[us.length - 1]?.text || '') || us.slice(Math.max(end + 1, us.length - 3)).some((x) => SIGHT_RE.test(nar(x))));
        return cue ? "[If someone is reached by phone, mirror or the like here: they weren't there for the earlier scenes. They know only what is said to them on the call, and ask about the rest.]" : '';
    }
    const ns = list.map((x) => x.n), who = ns.length > 2 ? `${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}` : ns.join(' and ');
    return `[${who} ${list.length > 1 ? 'were' : 'was'} not there for the earlier scenes. Before ${who} ${list.length > 1 ? 'mention' : 'mentions'} any phrase, offer, object, time or place from them, check that someone said it to ${list.length > 1 ? 'them' : 'this person'} in the latest messages. If nobody did, they ask about it instead.]`;
}

/** " [known by Loki, Cass]" for a line of the story memory ('' when not recorded). */
export function whoTag(x, cast = null) {
    const k = knowersOf(x, Array.isArray(cast) && cast.length ? cast : null);
    if (!k) return '';
    const part = (x.part || []).filter((n) => !hasWho(k, n));
    if (!k.length && !part.length) return ' [known by nobody yet]';
    return ` [known by ${k.slice(0, 8).join(', ') || 'nobody fully'}${k.length > 8 ? ` and ${k.length - 8} more` : ''}${part.length ? `; ${part.join(', ')} there for part of it` : ''}]`;
}

/** The stretches of the chat (2+ messages) that `name` wasn't there for, after first turning up. */
export function absences(info, name, known = []) {
    const xs = info.filter((x) => x.usable && x.here);
    const was = hasWho(known, name), at = xs.findIndex((x) => hasWho(x.here, name));
    // somebody from an earlier chapter isn't new: the part of this one before they appear is time away, like any other
    const first = was && at >= 0 ? 0 : at;
    if (first < 0) return { first: null, gaps: [] };
    const gaps = [];
    let g = null;
    for (const x of xs.slice(first)) {
        if (hasWho(x.here, name)) { g = null; continue; }
        if (!g) { g = { n: 0, from: x.time, to: x.time, place: x.place, with: [], keys: [], last: x.i }; gaps.push(g); }
        g.keys.push(x.key); g.last = x.i;
        g.n++; g.to = x.time || g.to; g.with = unionWho(g.with, x.here);
    }
    return { first: first === 0 ? null : xs[first], gaps: gaps.filter((y) => y.n >= 2) };
}

/** 1.15.2: people the carried-over memories show in an earlier chapter (this chat no longer has those scenes). */
export const earlierPeople = (st) => (st?.chapterN > 1 ? unionWho(st.met || [], ...st.memories.filter((m) => m.carried).flatMap((m) => m.v.map((v) => v.p || []))) : []);

/** A real name ("Charles Xavier"), not a description ("Woman in heavy coat", "MTA worker"). */
const isName = (n) => String(n).split(/\s+/).every((w) => /^\p{Lu}/u.test(w)) && !/^(teenager|waiter|waitress|guard|student|driver|man|woman|boy|girl|server|stranger)s?$/i.test(n);
const nameWordsOf = (n) => String(n).split(/\s+/).filter((w) => w.length > 2 && !TITLES.has(w.toLowerCase()));

/**
 * What the people in the scene know and don't, for the end of the prompt: since when they've been around, what
 * went on without them, what they were told, and the nearby things nobody has told them. The persona is left out
 * (the user writes them).
 */
export function whoBlock(st, info, { user = '', text = '', items = [], gaps = 3, told = 5, unknown = 5, people = 6 } = {}) {
    const last = info.filter((x) => x.usable && x.here).pop();
    if (!last) return '';
    const cast = castOf(info);
    const here = last.here.filter((n) => !sameWho(n, user));
    // people away from the scene but just mentioned (a phone call, someone about to walk in)
    const near = cast.filter((n) => !hasWho(last.here, n) && !sameWho(n, user) && isName(n) && nameWordsOf(n).some((w) => new RegExp(`(^|[^\\p{L}])${escRe(w)}(?=$|[^\\p{L}])`, 'u').test(text)));
    const list = unionWho(here, near).slice(0, people);
    if (!list.length) return '';
    const q = stems(text);
    // what could slip out: the entries closest to what's going on, then the ones that matter most
    const pool = [...new Set([...items.filter((m) => m.imp >= 2 || m.pin), ...activeMemories(st).filter((m) => m.type === 'promise' || (m.type === 'event' && m.imp >= 2)), ...st.threads.filter((t) => t.status === 'open'), ...visibleTimeline(st).slice(-20)])]
        .map((x, i) => { const w = x.event ?? current(x); return { x, w, s: overlap(stems(w), q) + (items.includes(x) ? 0.4 : 0) + 0.1 * (x.imp || 1) + i * 0.001 }; })
        .sort((a, b) => b.s - a.s);
    const all = [...activeMemories(st), ...visibleTimeline(st)];
    const lines = [], told0 = new Map(), known = earlierPeople(st);
    for (const n of list) {
        const { first, gaps: away } = absences(info, n, known);
        const bits = [];
        // someone who only just joined: what's been said since then, which the recorded lists don't have yet
        const since = first ? info.filter((x) => x.usable && hasWho(x.here, n)) : [];
        const said = since.length && since.length <= 15 ? stems(since.map((x) => x.text).join('\n')) : null;
        const names = new Set(cast.flatMap((c) => [...stems(c)]));
        const heardNow = (w) => { if (!said) return false; const ws = [...stems(w)].filter((y) => !names.has(y)); return ws.length > 0 && ws.filter((y) => said.has(y)).length / ws.length >= 0.55; };
        const call = hasWho(last.far, n);
        if (first && call) bits.push(`on a call since ${shortWhen(first.time) || `message #${first.i}`}, and in no scene before that. Saw and heard none of it. Knows only what has been said to them on the call, not the wording, offers, times, places or details of what happened, and nothing anybody only thought.`);
        else if (first) bits.push(`first turns up ${shortWhen(first.time) || `at message #${first.i}`}; wasn't there for anything before that.`);
        if (away.length) bits.push(`Away for: ${away.slice(-gaps).map((g) => `${span(g.from, g.to)}${g.place ? ` at ${g.place.split(',')[0]}` : ''} (${g.with.join(', ')})`).join('; ')}.`);
        const heard = all.filter((x) => (x.told || []).some((y) => sameWho(y.n, n))).slice(-told);
        if (heard.length) bits.push(`Has since learned: ${heard.map((x) => short(x.event ?? current(x))).join('; ')}.`);
        // 1.14: what was recorded in the parts they missed, so "away" says what of
        const missedKeys = new Set(away.slice(-gaps).flatMap((g) => g.keys));
        const inGap = all.filter((x) => (x.v ? x.v.some((v) => missedKeys.has(v.k)) : missedKeys.has(x.k)) && knowersOf(x, cast) && !hasWho(knowersOf(x, cast), n) && !nameWordsOf(n).some((w) => mentions(x.event ?? current(x), w)))
            .sort((a, b) => (b.imp || 2) - (a.imp || 2)).slice(0, unknown).map((x) => x.event ?? current(x));
        if (inGap.length) bits.push(`Said or done there, and unknown to ${n}: ${inGap.map((w) => short(w)).join('; ')}.`);
        const seen = [...inGap], dont = [], bs = new Set();
        for (const { x, w } of pool) {
            // someone who knows none of a bundle gets one line for it, not one per detail
            const b = x.bundle ? bundleOf(st, x) : null;
            if (b) {
                if (bs.has(b.id)) continue;
                const ks = bundleParts(st, b).map((m) => knowersOf(m, cast)).filter(Boolean);
                if (ks.length > 1 && !ks.some((y) => hasWho(y, n))) {
                    bs.add(b.id); dont.push(`anything about ${lowerThe(b.title)}`);
                    if (dont.length >= unknown) break;
                    continue;
                }
            }
            const k = knowersOf(x, cast);
            // what names them is part of their own life: they may well know it
            if (!k || hasWho(k, n) || hasWho(x.part, n) || nameWordsOf(n).some((y) => mentions(w, y)) || seen.some((y) => overlap(y, w) >= 0.6) || heardNow(w)) continue;
            seen.push(w); dont.push(short(w));
            if (dont.length >= unknown) break;
        }
        // two people on the same call are missing the same things: said once
        const key = dont.join('; ');
        if (dont.length) bits.push(told0.has(key) ? `Hasn't been told the same things as ${told0.get(key)}.` : `Hasn't been told: ${key}.`);
        if (dont.length && !told0.has(key)) told0.set(key, n);
        if (bits.length) lines.push(`- ${n}${hasWho(last.far, n) ? ' (on a call, not in the scene)' : hasWho(here, n) ? '' : ' (not in the scene)'}: ${bits.join(' ')}`);
    }
    const head = '[Who knows what. The chat above includes scenes these people were not in. Each of them knows only what they saw, heard or were told, plus their own life, work and friendships from before the story. "Hasn\'t been told" means the story never shows it; this list can run behind: if the chat shows someone finding something out, they know it from then on. Anyone who walks in new, or is reached by phone or message, knows none of it until it is said to them.]';
    return [head, ...lines].join('\n');
}
const lowerThe = (t) => String(t).replace(/^(The|A|An)\s/, (x) => x.toLowerCase());
const short = (t, n = 110) => clampText(t, n).replace(/[.…]+$/, '');

// ── the knowledge check: who found out later ──

/** The entries a stretch of chat could have taught someone: recorded by then, touched on in it, and new to somebody there. */
export function whoCandidates(st, info, b, { max = 30, events = 12 } = {}) {
    const at = new Map(info.map((x) => [x.key, x.i]));
    const xs = info.filter((x) => b.byNum[x.i] === x.key);
    const people = unionWho(...xs.map((x) => x.here));
    const text = xs.map((x) => x.text).join('\n');
    const cast = castOf(info);
    const fresh = new Set(b.newKeys);
    const startOf = (x) => { const ks = (x.v ? x.v.map((y) => y.k) : [x.k]).filter((k) => k != null && at.has(k)); return ks.length ? Math.min(...ks.map((k) => at.get(k))) : (Number.isFinite(x.msg) && x.when && info[x.msg]?.time === x.when ? x.msg : -1); };
    const useful = (x) => {
        if (Array.isArray(x.whoHand) || startOf(x) > b.lastNew) return false;
        const k = knowersOf(x, cast);
        if (!k) return false;
        return people.some((n) => !hasWho(k, n)) || (x.v ? x.v.some((y) => fresh.has(y.k)) : fresh.has(x.k));
    };
    const mems = [...activeMemories(st).filter((m) => m.type !== 'relationship' && m.type !== 'place'), ...st.threads.filter((t) => t.status === 'open' && t.plan)].filter(useful);
    const q = stems(text);
    const picked = mems.map((m) => ({ m, s: overlap(stems(current(m)), q) + (m.imp || 1) * 0.05 })).sort((a, c) => c.s - a.s).slice(0, max).map((x) => x.m);
    const tls = visibleTimeline(st).filter(useful);
    // the ones the messages touch on (however old), and the latest few
    const tl = [...new Set([...tls.map((e) => ({ e, s: overlap(stems(e.event), q) })).sort((x, y) => y.s - x.s).slice(0, events).map((x) => x.e), ...tls.slice(-4)])];
    return { items: [...picked, ...tl], people, text: xs.map((x) => `#${x.i} · ${x.name}${x.time ? ` · ${x.time}` : ''}${x.here ? ` · in the scene: ${x.here.join(', ')}` : ''}${fresh.has(x.key) ? '' : ' · (context)'}\n${x.text.length > 9000 ? `${x.text.slice(0, 9000)} […]` : x.text}`).join('\n\n') };
}

export function whoRequest({ user, char, items, batch, cast = [] }) {
    const list = items.map((x) => `${x.id} | known by ${(knowersOf(x, cast) || []).join(', ') || 'nobody'} | ${x.event ?? current(x)}`).join('\n');
    const system = `You keep track of who knows what in a long roleplay between ${user} (played by the user) and ${char} (played by the AI, along with everyone else). Below are recorded facts with who knows each one, and a stretch of the story.

Find two things, and nothing else:
- "learned": someone who is NOT in a fact's "known by" list finds that fact out in these messages: another person says it to them or in front of them, they read it, overhear it, or see it happen. The messages must show it. Give the message number and copy the few words (4 to 15) that tell them, exactly as written.
- "missed": someone who IS in a fact's "known by" list was in the scene for it but could not have noticed: asleep, unconscious, out of earshot, in another room (two people step out to talk: those who stay behind don't hear it), or it was only another person's private thought, or a thing done secretly. Only for facts that come from these messages. Copy the few words that show it.

Rules:
- Narration is for the reader. A character doesn't learn something because the narrator mentions it.
- Learning part of a fact, or that a topic exists, is not learning the fact. "I marked up fourteen clauses" doesn't tell anyone what the clauses say.
- Someone already acting as if they knew it is not proof that they were told.
- Being in the same building, or being a clever or well-informed person, is not finding out.
- Most stretches have few or none. When in doubt, leave it out.

Return ONLY JSON: {"learned": [{"id": "m12", "who": ["<name>"], "from": "<who told them, or empty>", "how": "told|overheard|read|saw", "msg": 41, "words": "<copied words>"}], "missed": [{"id": "m15", "who": ["<name>"], "msg": 43, "words": "<copied words>"}]}`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# Recorded facts\n${list}\n\n# The messages\n${batch}\n\nReturn only the JSON object.` }];
}

/**
 * Applies a knowledge check. Each claim needs its proof: the copied words must be in that message, and the person
 * must be there (or named in it, for a call or a letter). @returns {{learned, missed, refused}} or null
 */
export function applyWho(st, data, { info, b, ids }) {
    if (!data || typeof data !== 'object' || (!Array.isArray(data.learned) && !Array.isArray(data.missed))) return null;
    const r = { learned: 0, missed: 0, refused: 0 };
    const cast = castOf(info), allowed = new Set(ids);
    const find = (id) => (allowed.has(id) ? st.memories.find((m) => m.id === id) || st.timeline.find((e) => e.id === id) || st.threads.find((t) => t.id === id) : null);
    const flat = (t) => (String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');
    const proof = (c) => {
        const x = info[Number(c?.msg)];
        if (!x || b.byNum[x.i] !== x.key || !b.newKeys.includes(x.key)) return null;
        const w = flat(c.words);
        return w.split(' ').length >= 3 && flat(x.text).includes(w) ? x : null;
    };
    const each = (list, fn) => {
        for (const c of asList(list)) {
            const x = find(String(c?.id || '')), msg = x && !Array.isArray(x.whoHand) ? proof(c) : null;
            if (!msg) { r.refused++; continue; }
            for (const raw of names(c.who)) {
                // "Nat" for Natasha, when only one person's name starts that way
                const nick = nameParts(raw).length === 1 && raw.trim().length >= 3 ? cast.filter((y) => nameParts(y)[0].startsWith(nameParts(raw)[0])) : [];
                const n = cast.find((y) => sameWho(y, raw)) || (nick.length === 1 ? nick[0] : null);
                if (!n || !(hasWho(msg.here, n) || mentions(msg.text, n) || mentions(msg.text, raw))) { r.refused++; continue; }
                fn(x, n, msg, c);
            }
        }
    };
    each(data.missed, (x, n, msg) => {
        const own = x.v ? x.v.some((v) => v.k === msg.key) : x.k === msg.key;
        if (!own || !knows(x, n) || (x.told || []).some((y) => sameWho(y.n, n)) || (OWN.has(x.type) && hasWho(x.about, n))) { r.refused++; return; }
        x.missed = [...(x.missed || []), { n, k: msg.key }]; r.missed++;
    });
    each(data.learned, (x, n, msg, c) => {
        if (hasWho(knowersOf(x, cast), n)) return;
        const how = ['told', 'overheard', 'read', 'saw'].includes(String(c.how).toLowerCase()) ? String(c.how).toLowerCase() : 'told';
        addTold(x, { n, k: msg.key, how, from: str(c.from, 60) }); r.learned++;
    });
    return r;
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
        if (e.retired) continue; // retired ones stay where they were (and in the story's archive)
        if (e.type === 'relationship') {
            const cur = st.memories.find((m) => m.type === 'relationship' && !m.retired && samePairOf(m.about, e.about));
            if (cur) {
                cur.v = [...e.v, ...cur.v];
                while (cur.v.length > MAX_VERSIONS) dropOldest(cur);
                continue;
            }
        }
        if (duplicateOf(st, e.type, e.about || [], current(e))) continue;
        const c = { ...e, id: newId(st, 'm') };
        const b = bundleOf(early, e);
        delete c.bundle;
        if (b) {
            const here = st.bundles.find((x) => bundleCore(x).toLowerCase() === bundleCore(b).toLowerCase()) || addBundle(st, { title: b.title, keys: b.keys });
            if (b.pin) here.pin = true;
            c.bundle = here.id;
        }
        mem.push(c);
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

    for (const e of early.timeline) {
        const x = addEvent(st, { event: e.event, when: e.when, origin: e.origin || 'story', k: null, msg: null });
        if (!x) continue;
        for (const f of ['p', 'told', 'missed', 'whoHand']) if (e[f]) x[f] = structuredClone(e[f]);
        r.events++;
    }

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

/**
 * When a list is longer than this, it gets tidied. Since 1.10 a memory tidy merges duplicates and drops only
 * plain trivia (no number to reach), and a list isn't tidied again until it has grown by TIDY_AGAIN since.
 */
export const TIDY_AT = { event: 30, fact: 60, person: 40, group: 25, place: 35, object: 35, promise: 15, timeline: 40, threads: 8 };
export const TIDY_AGAIN = { timeline: 8, threads: 3, other: 10 };
export const visibleTimeline = (st) => st.timeline.filter((e) => !e.hidden);
const openThreads = (st) => st.threads.filter((t) => t.status === 'open' && !t.plan); // 1.16: a plan isn't an arc to be merged or tidied
const tidyable = (st, type) => activeMemories(st).filter((m) => m.type === type && !m.pin && !m.bundle); // a bundle's details are kept as they are
const tlTidyable = (st) => visibleTimeline(st).filter((e) => e.origin !== 'manual' && e.origin !== 'import');

/** How long a list is, as the tidy counts it. */
export const tidyCount = (st, kind) => (kind === 'timeline' ? tlTidyable(st).length : kind === 'threads' ? openThreads(st).length : tidyable(st, kind).length);
/** Relationship memories about the same pair (should be one). */
const relDoubles = (st) => {
    const rels = tidyable(st, 'relationship');
    return rels.some((a, i) => rels.some((b, j) => j > i && samePairOf(a.about, b.about)));
};

/** Lists over their limit (or every list worth tidying when `all`), biggest first. */
export function tidyTargets(st, all = false) {
    const out = [];
    const mark = st.tidyMark || {};
    for (const [type, at] of Object.entries(TIDY_AT)) {
        const n = tidyCount(st, type);
        // tidied already: not again until it has grown by a few since
        const again = mark[type] != null && n < mark[type] + (TIDY_AGAIN[type] || TIDY_AGAIN.other);
        if ((n > at && !again) || (all && n >= (type === 'threads' ? 3 : 6))) out.push({ kind: type, n, target: type === 'timeline' ? Math.max(4, Math.round(n * 0.8)) : type === 'threads' ? Math.max(3, Math.round(n * 0.75)) : n });
    }
    if (!out.some((x) => x.kind === 'relationship') && relDoubles(st)) { const n = tidyCount(st, 'relationship'); out.push({ kind: 'relationship', n, target: n }); }
    // lists with entries far over the length limit get shortened even when they aren't long
    for (const type of TYPES) {
        if (out.some((x) => x.kind === type)) continue;
        const items = tidyable(st, type);
        const max = (type === 'relationship' ? LIMITS.relationship : LIMITS.memory) * 1.4;
        if (items.some((m) => current(m).length > max)) out.push({ kind: type, n: items.length, target: Math.max(items.length, 1) });
    }
    return out.sort((a, b) => b.n / (TIDY_AT[b.kind] || 1) - a.n / (TIDY_AT[a.kind] || 1));
}
/** After a tidy: remember how long the list was, so it isn't tidied again right away. */
export function markTidied(st, kind) { st.tidyMark = Object.assign({}, st.tidyMark, { [kind]: tidyCount(st, kind) }); }

export function tidyRequest(st, kind, target, { user, char, ownership }) {
    if (kind === 'threads') {
        const list = openThreads(st).map((t) => `${t.id} | ${t.title}${t.due ? ` | due ${t.due}` : ''} | ${current(t)}`).join('\n');
        const recent = visibleTimeline(st).slice(-15).map((e) => `- ${e.when ? `${e.when}: ` : ''}${e.event}`).join('\n');
        const scenes = st.scenes.slice(-3).map((x) => `- ${x.title}${x.to ? ` (to ${x.to})` : ''}: ${x.text}`).join('\n');
        const system = `You tidy the open story threads of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). A thread is an arc or open question still in play: a plan, a deadline, an upcoming event, a mystery, an unresolved conflict.

- Merge threads about the same arc (the same conflict, plan, mystery or event, however they're worded) into one: give it a short title and one up-to-date sentence or two of what's pending.
- Never close a thread or say it's settled: another check does that, with proof. Use the recent events and scenes below only to word a merged thread correctly.
- Keep the rest as they are (list them in "keep" alone). Two threads that only share a person or a place are two threads.
- Keep a due date only if one of the merged threads has it; copy it exactly.

Return ONLY JSON:
{"keep": [{"ids": ["t3", "t9"], "title": "<short name>", "text": "<what's pending>", "due": "<copied, or empty>"}]}
Every id must appear exactly once in "keep", alone or merged.`;
        return [{ role: 'system', content: system }, { role: 'user', content: `# Open threads\n${list}\n\n# Recent events\n${recent || '(none)'}\n\n# Recent scenes\n${scenes || '(none)'}\n\nReturn only the JSON object.` }];
    }
    if (kind === 'timeline') {
        const list = tlTidyable(st).map((e) => `${e.id} | ${e.when || 'no date'} | ${e.event}`).join('\n');
        const fixed = visibleTimeline(st).filter((e) => e.origin === 'manual' || e.origin === 'import').map((e) => `- ${e.when}: ${e.event}`).join('\n');
        const system = `You tidy the timeline of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). A timeline holds only the story's real turning points and firsts (first meeting, first kiss, a confession, a move, an injury, a big decision), not everything that happened.

- Merge entries about the same moment or the same development into one, even when they're worded differently ("Legal challenge to the courtship" and "First legal objection lodged" are one event), keeping the most accurate time from among them.
- Drop only small moments (messages sent, errands, meals, conversations that changed nothing). Keep every first and every turning point. Keep about ${target} events.
- Each kept event: 12–40 words, past tense, saying what it actually was (the terms of a deal, what was decided, what was revealed), not just that it happened, no date in the text. Keep the specifics of every entry you merge.
${fixed ? `- These are on the timeline already and stay; don't repeat them:\n${fixed}\n` : ''}
Return ONLY JSON: {"keep": [{"ids": ["e3", "e7"], "event": "<12–40 words>", "when": "<one of the given times, copied exactly>"}]}
Anything you don't keep is hidden.`;
        return [{ role: 'system', content: system }, { role: 'user', content: `# Timeline\n${list}\n\nReturn only the JSON object.` }];
    }
    const items = tidyable(st, kind);
    const list = items.map((m) => `${m.id} | ${(m.about || []).join(', ')} | importance ${m.imp || 1} | ${current(m)}`).join('\n');
    const system = `You tidy part of the memory of a long roleplay between ${user} (played by the user) and ${char} (played by the AI). Below are all its "${kind}" memories. Your main job is merging duplicates; dropping is the exception.

- Merge memories that say the same thing, or are parts of one thing, into one, keeping every name and specific from them (titles, places, numbers, who knows what).${kind === 'relationship' ? '\n- Keep ONE memory per pair of characters: merge every memory about the same two people into one that says how they stand with each other now.' : ''}
- Drop only plain trivia nobody will bring up again: descriptive color, a one-off errand, play-by-play of what happened (the scene histories cover that), and anything another tool keeps:
${rowsFor(ownership)}
- Never drop: a named person, place, group or object; a secret or who knows it; a first; a decision, plan, promise or deadline; anything with importance 2 or 3.
- When in doubt, keep it. Keeping everything is fine; there is no number to reach.
- Each kept memory: ONE sentence of at most ${kind === 'relationship' ? '50 words, saying how the two stand with each other now (not the story of how they got there)' : '30 words'}.
- If one is filed under the wrong type, give it the right one (${TYPES.join(', ')}).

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
            if (ids.length === 1) { r.kept++; continue; } // nothing to merge: its wording stays
            const group = ids.map((id) => pool.get(id));
            if (group.some((t) => t.keep)) { r.kept++; continue; } // one the user opened again isn't merged away
            const main = group[0];
            const title = str(g.title, 120), text = clampText(str(g.text, 2000), LIMITS.thread);
            if (title) main.title = title;
            const clean = stripEcho(text, { title: main.title });
            if (clean && clean !== current(main)) pushVersion(main, clean, group.map((t) => t.v[t.v.length - 1]?.k).filter(Boolean).pop() ?? null);
            const due = str(g.due, 80);
            const src = group.find((t) => t.due && t.due === due);
            if (src && src !== main) Object.assign(main, { due: src.due, dueAt: src.dueAt });
            mergeWho(main, group);
            main.updated = now;
            for (const t of group.slice(1)) { Object.assign(t, { status: 'closed', merged: main.id, resolution: `Merged into "${main.title}".`, closeK: null, updated: now }); r.merged++; }
            r.kept++;
        }
        // 1.16.1: a tidy closed "Asgard Travel" on a wrong guess; closing needs proof, which only the loose-ends check asks for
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
            // an entry kept alone keeps its wording: rewriting what was fine only brought in slips ("of her her own free will")
            if (ids.length > 1 || main.event.length > LIMITS.event) main.event = clampText(splitLeadingWhen(str(g.event, 400)).text || main.event, LIMITS.event);
            if (g.when && whens.includes(String(g.when))) main.when = String(g.when);
            mergeWho(main, ids.map((id) => pool.get(id)));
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
        let ids = asList(g?.ids).filter((id) => pool.has(id) && !used.has(id));
        if (!ids.length) continue;
        ids.forEach((id) => used.add(id));
        // 1.16.1: a memory whose content isn't in the merged sentence isn't part of it: it stays as it was
        if (ids.length > 1) {
            const into = stems(str(g.text, 2000));
            const own = (m) => { const nm = new Set((m.about || []).flatMap((a) => [...stems(a)])); return [...stems(current(m))].filter((w) => !nm.has(w)); };
            ids = ids.filter((id) => { const w = own(pool.get(id)); return !w.length || w.filter((x) => into.has(x)).length / w.length >= 0.3; });
            if (ids.length < 2) { r.kept++; continue; }
        } else if (current(pool.get(ids[0])).length <= (pool.get(ids[0]).type === 'relationship' ? LIMITS.relationship : LIMITS.memory)) { r.kept++; continue; }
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
        const clean = stripEcho(text, { about: main.about });
        if (clean && clean !== current(main)) main.v.push({ text: clean, k: newestK });
        while (main.v.length > MAX_VERSIONS) dropOldest(main);
        const dated = group.filter((m) => m.until).sort((a, b) => (a.untilAt ?? 0) - (b.untilAt ?? 0))[0];
        if (dated && !main.until) { main.until = dated.until; main.untilAt = dated.untilAt; }
        mergeWho(main, group);
        main.updated = now;
        for (const m of group) if (m !== main) { m.retired = true; m.tidied = 'merged'; m.mergedInto = main.id; m.updated = now; r.merged++; }
        r.kept++;
    }
    // dropping is the exception: never something that matters, and at most a fifth of the list in one go
    const maxDrop = Math.max(2, Math.floor(pool.size * 0.2));
    for (const id of asList(data.drop)) {
        const m = pool.get(id);
        if (!m || used.has(id) || (m.imp || 1) >= 2 || r.dropped >= maxDrop) continue;
        m.retired = true; m.tidied = 'dropped'; m.updated = now; used.add(id); r.dropped++;
    }
    return used.size ? r : null;
}

// ─────────────────────────────── the archive (1.10) ───────────────────────────────
// Retired memories, long-resolved threads and old scenes from earlier chapters are kept out of the chat file
// (which SillyTavern rewrites on every save, and copies into every chapter, checkpoint and branch). They go to
// one archive file per story, shared by all its chapters and branches. Nothing is ever removed from it: an
// entry brought back into a chat is simply live there again (live entries hide their archived copy).

export const ARCHIVE_KEEP = { closedThreads: 10, scenes: 20 };

/** The story this memory belongs to: the same for every chapter, checkpoint and branch made from it. */
export function storyIdOf(st) {
    if (!st.storyId) st.storyId = `s${fnv(String(st.startedAt ?? st.chatId ?? 'chronicle'))}`;
    return st.storyId;
}
export const emptyArchive = (storyId = null) => ({ v: 1, storyId, memories: [], threads: [], scenes: [], shelf: [] });

/** What can leave the chat file now. `skip`: ids not to move (the memory open in the editor). */
export function archiveCandidates(st, { skip = new Set(), keep = ARCHIVE_KEEP } = {}) {
    const memories = st.memories.filter((m) => m.retired && !m.pin && !skip.has(m.id));
    const closed = st.threads.filter((t) => t.status === 'closed').sort((a, b) => (b.updated || 0) - (a.updated || 0));
    const threads = closed.slice(keep.closedThreads).filter((t) => !skip.has(t.id));
    const scenes = st.scenes.slice(0, Math.max(0, st.scenes.length - keep.scenes)).filter((x) => x.settled && !skip.has(x.id));
    return { memories, threads, scenes, count: memories.length + threads.length + scenes.length };
}

/** Adds entries to an archive (newer edits win). @returns a new archive */
export function mergeArchive(cur, add, storyId = null) {
    const out = emptyArchive(storyId ?? cur?.storyId ?? null);
    for (const kind of ['memories', 'threads', 'scenes', 'shelf']) {
        const map = new Map();
        for (const x of asList(cur?.[kind])) map.set(uidOf(x), x);
        for (const x of asList(add?.[kind])) {
            const was = map.get(uidOf(x));
            if (!was || (x.updated || 0) >= (was.updated || 0)) map.set(uidOf(x), structuredClone(x));
        }
        out[kind] = [...map.values()];
    }
    return out;
}

/** Takes archived entries out of the chat's memory (only those still eligible: still retired, still resolved). */
export function dropArchived(st, moved) {
    const has = (list) => new Set(asList(list).map(uidOf));
    const m = has(moved.memories), t = has(moved.threads), sc = has(moved.scenes);
    const before = st.memories.length + st.threads.length + st.scenes.length;
    st.memories = st.memories.filter((x) => !(m.has(uidOf(x)) && x.retired && !x.pin));
    st.threads = st.threads.filter((x) => !(t.has(uidOf(x)) && x.status === 'closed'));
    st.scenes = st.scenes.filter((x) => !(sc.has(uidOf(x)) && x.settled));
    return before - (st.memories.length + st.threads.length + st.scenes.length);
}

/** The archive's entries of one kind that aren't live in this chat (newest first). */
export function archivedOnly(st, archive, kind) {
    const live = new Set(asList(st?.[kind]).map(uidOf));
    return asList(archive?.[kind]).filter((x) => !live.has(uidOf(x))).sort((a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0));
}

/** Brings one archived entry back into the chat's memory (as it was: a retired memory stays retired until you bring it back). */
export function unarchive(st, archive, kind, uid) {
    const x = asList(archive?.[kind]).find((y) => uidOf(y) === uid);
    if (!x) return null;
    const live = st[kind].find((y) => uidOf(y) === uid);
    if (live) return live;
    const copy = structuredClone(x);
    const prefix = kind === 'memories' ? 'm' : kind === 'threads' ? 't' : 's';
    if (st[kind].some((y) => y.id === copy.id)) { copy.id = newId(st, prefix); copy.created = copy.created || Date.now(); }
    if (copy.bundle && !bundleOf(st, copy)) delete copy.bundle;
    if (kind === 'scenes') { st.scenes.push(copy); st.scenes.sort((a, b) => (whenAt(a, 'from', 'fromAt') ?? 0) - (whenAt(b, 'from', 'fromAt') ?? 0)); }
    else st[kind].push(copy);
    return copy;
}


// ───────────────────────────── 1.16: end dates, finished things, plans ─────────────────────────────

const NUM = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
function numberOf(w) {
    const t = String(w || '').toLowerCase();
    if (/^\d+$/.test(t)) return Number(t);
    if (NUM.includes(t)) return NUM.indexOf(t) + 1;
    if (t === 'a' || t === 'an') return 1;
    const [a, b] = t.split(/[-\s]/);
    return TENS[a] ? TENS[a] + (b && NUM.indexOf(b) >= 0 && NUM.indexOf(b) < 9 ? NUM.indexOf(b) + 1 : 0) : null;
}
const NW = `\\d{1,3}|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|${NUM.slice(0, 19).join('|')}|an?`;
const LEFT_RE = new RegExp(`\\b(${NW})\\s+(?:more\\s+)?(hour|day|week|month)s?\\s+(?:left|remaining|remain|to go|from now)\\b|\\b(?:have|has|had|got)\\s+(${NW})\\s+(?:more\\s+)?(hour|day|week|month)s?\\s+(?:left\\s+)?to\\b|\\b(?:in|within) the next\\s+(${NW})\\s+(hour|day|week|month)s?\\b`, 'i');
const UNIT = { hour: 60, day: 1440, week: 10080, month: 43830 };
/** "twenty days remaining", said at `at`: the story minute that runs out, or null. */
export function countdownOf(text, at) {
    const m = String(text || '').match(LEFT_RE);
    if (!m || at == null) return null;
    const n = numberOf(m[1] || m[3] || m[5]), u = UNIT[(m[2] || m[4] || m[6]).toLowerCase()];
    return n == null || !u ? null : at + n * u;
}
/** Story minutes as a date in the tracker's wording. */
export function dateText(min, withTime = false) {
    const d = new Date(min * 60000), DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const h = d.getUTCHours();
    return `${DAYS[d.getUTCDay()]}, ${M[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}${withTime ? `, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}` : ''}`;
}
/** A date without a clock time runs to the end of that day. */
const endOf = (when) => { const w = storyMinutes(when); return w == null ? null : /\d:\d\d/.test(when) ? w : w + 1439; };
export function setUntil(m, when, at = null) {
    const w = endOf(when);
    if (w == null) return false;
    m.until = when;
    const plain = storyMinutes(when);
    m.untilAt = at != null ? at + (w - plain) : w;
    return true;
}
const untilNote = (m, clock) => {
    if (!m.until) return '';
    const n = typeof clock === 'number' ? clock : storyMinutes(clock);
    return ` (${n != null && m.untilAt != null && n > m.untilAt ? 'ended' : 'until'} ${shortWhen(m.until)}${rel(m.untilAt, clock)})`;
};
/** A countdown in a memory's own text ("twenty days remaining") gets the date it runs out. Once per wording. @returns how many */
export function dateCountdowns(st) {
    let n = 0;
    for (const m of st.memories) {
        const cur = m.v[m.v.length - 1];
        if (m.retired || !cur || cur.cd) continue;
        const end = !m.until && m.v.length === 1 ? countdownOf(cur.text, whenAt(m)) : null;
        if (end == null) continue;
        cur.cd = 1;
        if (setUntil(m, dateText(storyMinutes(m.when) != null ? countdownOf(cur.text, storyMinutes(m.when)) : end))) n++;
    }
    return n;
}
/** What ended two story days ago leaves the prompt (pinned and story-shaping ones stay); set back before its date, it returns. */
export function expireFacts(st, nowAt, hours = 48) {
    if (nowAt == null) return 0;
    let n = 0;
    for (const m of st.memories) {
        if (m.untilAt == null) continue;
        if (!m.retired && !m.pin && (m.imp || 1) < 3 && nowAt - m.untilAt >= hours * 60) { m.retired = true; m.expired = true; m.updated = Date.now(); n++; }
        else if (m.retired && m.expired && nowAt < m.untilAt) { m.retired = false; delete m.expired; n++; }
    }
    return n;
}

const PENDING_RE = /\b(?:intends?|plans?|promised|agreed to|needs? to|must|has to|have to|requires?|remaining|pending|currently|awaiting|waiting|will|until|deadline|within)\b/i;
/** Everything that can be finished or go out of date: open threads and plans, promises, dated facts, and facts about something still to come. */
export function looseEnds(st, max = 14) {
    const facts = activeMemories(st).filter((m) => m.type !== 'relationship' && !m.pin && (m.type === 'promise' || m.until || (m.type === 'fact' && PENDING_RE.test(current(m)))));
    const rank = (m) => (m.type === 'promise' ? 4 : 0) + (m.until ? 4 : 0) + (m.imp || 1);
    const mems = facts.map((m, i) => ({ m, i })).sort((a, b) => rank(b.m) - rank(a.m) || b.i - a.i).slice(0, max).map((x) => x.m);
    return { threads: st.threads.filter((t) => t.status === 'open'), mems };
}
/** Sentences anywhere in the chat that count down to something, newest first, with the date they work out to. */
export function timeLines(info, max = 6) {
    const out = [];
    for (let i = info.length - 1; i >= 0 && out.length < max; i--) {
        const x = info[i];
        if (!x.usable || !LEFT_RE.test(x.text)) continue;
        const s = (x.text.match(/[^.!?\n]+[.!?]?/g) || []).find((y) => LEFT_RE.test(y));
        if (!s) continue;
        const end = countdownOf(s, storyMinutes(x.time));
        out.push({ i: x.i, text: `#${x.i}${x.time ? ` · ${x.time}` : ''} · ${clampText(s.replace(/\s+/g, ' ').trim(), 220)}${end != null ? ` (counts to ${dateText(end)})` : ''}` });
    }
    return out;
}
export function looseEndsRequest(st, { user, char, batch, now = '', lines = [], events = 20 } = {}) {
    const { threads, mems } = looseEnds(st);
    const ev = visibleTimeline(st).slice(-events);
    const list = [...threads.map((t) => `${t.id} | ${t.plan ? 'plan' : 'thread'} | ${t.opened || ''} | ${t.title}: ${current(t)}${t.due ? ` | due ${t.due}` : ''}`),
        ...mems.map((m) => `${m.id} | ${m.type} | ${m.when || ''} | ${current(m)}${m.until ? ` | until ${m.until}` : ''}`)];
    const pairs = [];
    for (let i = 0; i < threads.length; i++) for (let j = i + 1; j < threads.length; j++) {
        if (overlap(words(`${threads[i].title} ${current(threads[i])}`), words(`${threads[j].title} ${current(threads[j])}`)) >= 0.25) pairs.push(`${threads[i].id} and ${threads[j].id}`);
    }
    const closed = st.threads.filter((t) => t.status === 'closed' && !t.merged).slice(-6).map((t) => `- ${t.title}: ${t.resolution || 'settled'}`);
    const system = `You keep the list of loose ends for a long roleplay between ${user} (played by the user) and ${char} (played by the AI): open threads, plans, promises, and facts that can go out of date. Your only job is to keep that list true at the story's current time. You never write story text.

For each item, decide one action:
- "keep": still open or still true exactly as written. This is the usual answer; you may leave those out.
- "done": it's finished: it happened, was carried out, was kept or broken, was answered or called off, or it stopped being true. Say how in one line ("how").
- "update": still open, but its text is out of date: part of it has been done, a term or a date changed. Give the full new "text" (one or two sentences; leave out what's already done), and "date" when the due or end date changed.
- "merge" (threads and plans only): the same arc as another one. Give "into", the id to keep, and give that one an "update" that covers both.

"done" and "update" need proof: "msg" (a message number shown below) or "event" (the id of an event below) that shows it. Without proof they're ignored. Compare every item with the events, not only with the messages: something listed as still to do may have happened long ago.

Careful:
- A promise about something that may come later ("if it ends, he will…") isn't done until it comes up.
- Something scheduled for later than the current time isn't done because it was agreed on.
- Two items that give different dates or numbers for the same thing: find which is right from the messages and lines below, and update the wrong one.
${pairs.length ? `\nThese pairs may be the same arc: ${pairs.join('; ')}.` : ''}
The story's current time: ${now || 'unknown'}.

Return ONLY JSON: {"items": [{"id": "t3", "action": "done", "event": "e71", "how": "<one line>"}, {"id": "m12", "action": "update", "text": "<new text>", "date": "<full date, only if it changed>", "msg": 73}, {"id": "t4", "action": "merge", "into": "t7"}]}`;
    const userMsg = `# The list\n${list.join('\n') || '(empty)'}\n\n# Recent events\n${ev.map((e) => `${e.id} | ${e.when || ''} | ${e.event}`).join('\n') || '(none)'}${closed.length ? `\n\n# Already finished (don't list these again)\n${closed.join('\n')}` : ''}${lines.length ? `\n\n# Lines from the story that count time\n${lines.map((x) => x.text).join('\n')}` : ''}\n\n# The latest messages\n${batch || '(none)'}\n\nReturn only the JSON object.`;
    return [{ role: 'system', content: system }, { role: 'user', content: userMsg }];
}
const AHEAD_RE = /\b(?:tonight|tomorrow|sundown|sunset|dusk|dawn|midnight|noon|this (?:afternoon|evening|weekend)|next (?:week|month|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in (?:an?|one|two|three|four|five|six|seven|\d+) (?:hours?|days?|weeks?|months?)|(?:on|by|until) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i;
const WILL_RE = /(?:\bwill\b|\bshall\b|['’]ll\b|\bgoing to\b|\bintends? to\b|\bplans? to\b|\bpromised? to\b)/i;
/** What people said is ahead, from the last messages: spoken sentences with a time in them first, then ones with a "will". */
export function planLines(info, { back = 45, max = 16 } = {}) {
    const xs = info.filter((x) => x.usable).slice(-back), out = [];
    for (const x of xs) for (const q of x.text.match(/"[^"\n]+"?|“[^”\n]+”?/g) || []) for (const s of q.replace(/\.{2,}|…/g, ' ').match(/[^.!?]+[.!?]?/g) || []) {
        const t = AHEAD_RE.test(s), w = WILL_RE.test(s);
        if ((t || w) && s.length > 18) out.push({ i: x.i, s: (t ? 2 : 0) + (w ? 1 : 0), text: `#${x.i}${x.time ? ` · ${x.time}` : ''} · ${clampText(s.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim(), 200)}` });
    }
    return out.map((x, n) => ({ ...x, n })).sort((a, b) => b.s - a.s || b.n - a.n).slice(0, max).sort((a, b) => a.n - b.n);
}
/** 1.16.1: asked by itself; as the last part of the loose-ends request it came back empty. */
export function plansRequest(st, { user, char, batch, now = '', lines = [], events = 12 } = {}) {
    const ev = visibleTimeline(st).slice(-events);
    const open = st.threads.filter((t) => t.status === 'open').map((t) => `- ${t.title}: ${current(t)}${t.due ? ` (${t.due})` : ''}`);
    const closed = st.threads.filter((t) => t.status === 'closed' && !t.merged).slice(-6).map((t) => `- ${t.title}: ${t.resolution || 'settled'}`);
    const system = `You list what is planned next in a long roleplay between ${user} (played by the user) and ${char} (played by the AI). Your only job: find things that are definitely going to happen after the story's current time, so a writer doesn't forget them.

A plan is something a named person said they will do, or an event that is arranged: a departure, a visit, a meeting, telling somebody something, a party, a delivery. Look through all three parts below: the events, the lines and the messages.

- One sentence each: who will do what, and why it matters if it does ("Thor leaves for Asgard at sundown to tell Odin about the marriage").
- "when": a full date and time like "Friday, December 4, 2026, 5:00 PM", worked out from the date it was said: "tonight" is about 8:00 PM that day, "sundown" about 4:30 PM in winter and 8:00 PM in summer, "in two weeks" is fourteen days later. Leave it empty when nothing says when.
- "msg" (a message number) or "event" (an event id) where it was said. Without one it's ignored.
- Leave out wishes, offers, jokes, "someday", what's under "Already listed", and anything that has already happened by the current time or in the later messages.
- If a later line changes who does it or when, give only the latest version.
- At most four, the ones that matter most. An empty list is right when nothing is planned.

The story's current time: ${now || 'unknown'}.

Return ONLY JSON: {"plans": [{"what": "<one sentence>", "who": ["<name>"], "when": "<full date and time, or empty>", "msg": 63}]}`;
    return [{ role: 'system', content: system }, { role: 'user', content: `# Already listed\n${[...open, ...closed].join('\n') || '(nothing)'}\n\n# Recent events\n${ev.map((e) => `${e.id} | ${e.when || ''} | ${e.event}`).join('\n') || '(none)'}\n\n# Lines about what's ahead\n${lines.map((x) => x.text).join('\n') || '(none)'}\n\n# The latest messages\n${batch || '(none)'}\n\nReturn only the JSON object.` }];
}
/**
 * @param o.shown Set of message numbers the model saw; o.nowAt the story's current minute
 * @returns {{closed:number, merged:number, updated:number, done:number, plans:number, refused:number}|null}
 */
export function applyLooseEnds(st, data, { info, shown, nowAt = null }) {
    if (!data || typeof data !== 'object' || (!Array.isArray(data.items) && !Array.isArray(data.plans))) return null;
    const r = { closed: 0, merged: 0, updated: 0, done: 0, plans: 0, refused: 0 };
    const now = Date.now();
    const proof = (x) => {
        const n = x?.msg === null || x?.msg === '' || x?.msg === undefined ? NaN : Number(String(x.msg).replace(/^#/, ''));
        const m = Number.isInteger(n) && shown.has(n) ? info[n] : null;
        if (m?.usable) return { k: m.key, when: m.time || '', at: m.abs ?? storyMinutes(m.time), p: m.here, msg: m.i, off: m.off || 0 };
        const e = x?.event ? visibleTimeline(st).find((y) => y.id === String(x.event)) : null;
        return e ? { k: e.k, when: e.when || '', at: whenAt(e), p: knowersOf(e, castOf(info)), msg: e.msg, off: e.at != null && storyMinutes(e.when) != null ? e.at - storyMinutes(e.when) : 0 } : null;
    };
    const open = new Map(st.threads.filter((t) => t.status === 'open').map((t) => [t.id, t]));
    const mems = new Map(looseEnds(st, 999).mems.map((m) => [m.id, m]));
    const dateFor = (d, p) => { const w = storyMinutes(d); return w == null ? null : w + (p?.off || 0); };
    const act = (x) => String(x?.action || '').toLowerCase();
    const items = asList(data.items);
    for (const x of items) {
        if (act(x) !== 'update') continue;
        const t = open.get(x.id), m = mems.get(x.id), it = t || m, p = proof(x);
        // a thread kept by a merge gets its joint text without a message of its own
        if (!it || (!p && !(t && items.some((y) => act(y) === 'merge' && y.into === x.id)))) { r.refused++; continue; }
        const text = stripEcho(clampText(splitLeadingWhen(str(x.text, 2000)).text, t ? LIMITS.thread : LIMITS.memory), { title: it.title, about: it.about });
        const d = str(x.date, 80), at = dateFor(d, p);
        let hit = false;
        if (at != null) {
            if (t && d !== t.due) { t.due = d; t.dueAt = at; hit = true; }
            else if (m && d !== m.until) hit = setUntil(m, d, at);
        }
        if (text) { const was = it.v.length, before = current(it); if (pushVersion(it, text, p?.k ?? null)) { hit = true; if (p?.p && p.k == null) it.v[it.v.length - 1].p = p.p.slice(); } if (m && before !== current(it) && at == null && countdownOf(before, 0) != null && was) { delete m.until; delete m.untilAt; } }
        if (hit) { it.updated = now; r.updated++; }
    }
    for (const x of items) {
        const t = open.get(x?.id), m = mems.get(x?.id);
        if (act(x) === 'merge') {
            const into = open.get(x.into);
            if (!t || t.keep || t.status !== 'open' || !into || into === t || into.status !== 'open') continue;
            mergeWho(into, [into, t]);
            if (!into.due && t.due) Object.assign(into, { due: t.due, dueAt: t.dueAt });
            if (into.plan && !t.plan) delete into.plan;
            Object.assign(t, { status: 'closed', merged: into.id, resolution: `Merged into "${into.title}".`, closed: '', closeK: null, updated: now });
            r.merged++;
        } else if (act(x) === 'done') {
            const it = t || m, p = it ? proof(x) : null, how = clampText(str(x.how ?? x.resolution, 2000), LIMITS.resolution);
            // nothing can finish before it began
            const began = it ? (t ? storyMinutes(t.opened) : whenAt(m)) : null;
            if (!it || !p || !how || (p.at != null && began != null && p.at < began - 1)) { r.refused++; continue; }
            if (t) { if (t.status !== 'open' || t.keep) continue; Object.assign(t, { status: 'closed', resolution: how, closed: p.when, closeK: p.k, updated: now }); r.closed++; }
            else if (!m.retired) { Object.assign(m, { retired: true, done: { how, when: p.when }, doneK: p.k, updated: now }); r.done++; }
        }
    }
    for (const x of asList(data.plans).slice(0, 4)) {
        const p = proof(x), text = clampText(str(x?.what ?? x?.text, 2000), LIMITS.thread);
        if (!p || !text) { r.refused++; continue; }
        const d = str(x.when, 80), at = dateFor(d, p), w = stems(text);
        const same = (t) => overlap(stems(`${t.title} ${current(t)} ${t.resolution || ''}`), w) >= 0.6;
        if (st.threads.some((t) => !t.merged && same(t) && (t.status === 'open' || p.at == null || (storyMinutes(t.closed) ?? Infinity) >= p.at))) { r.refused++; continue; }
        // its time is long past, or lies before it was even said: not a plan any more
        if (at != null && ((nowAt != null && nowAt - at > 2880) || (p.at != null && at < p.at - 60))) { r.refused++; continue; }
        const v = { text: at != null ? text.replace(/,?\s+(?:tonight|today|tomorrow|this (?:evening|afternoon)|in (?:an?|one|two|three|four|five|six|\d+) (?:hours?|days?|weeks?|months?))(?=[.!]?$)/i, '') : text, k: p.k };
        if (p.k == null && p.p) v.p = p.p.slice();
        st.threads.push({ id: newId(st, 't'), title: planTitle(v.text), plan: true, who: names(x.who), status: 'open', opened: p.when, due: at != null ? d : '', dueAt: at, v: [v], created: now, updated: now });
        r.plans++;
    }
    return r;
}
/** "Frigga will personally present the compact to Odin before Thor arrives" → its first few words. */
function planTitle(t) { const w = t.replace(/[.!]+$/, '').split(/\s+/); return w.length <= 12 ? w.join(' ') : `${w.slice(0, 10).join(' ').replace(/[,;:]$/, '')}…`; }

// ───────────────────────────── 1.16: the leak check ─────────────────────────────

/**
 * What a reply might be giving away: for each person in it, the parts of the story they weren't there for that share
 * words with the reply which they never heard anywhere. Null when there's nothing to ask (most replies).
 */
/** Words anybody says: sharing these with a scene gives nothing away. */
const EVERYDAY = stems('able actually afford again ago all almost alone along already also always another answer any anyone anything arm around arrive ask away back bad bag bed behind believe below beside better big bit both bottle boy break bring brought build building call called came can\'t cannot care carry chair change check choice clean clear close closed come cool corner cost couldn\'t cut dark day deal decide decided deserve did didn\'t different doesn\'t doing don\'t done door down drink drive drop each early easy eat edge eight else end enough even ever every everybody everyone everything exactly eyes face fact fair fall far feel felt few fight file fill find fine first five floor follow food foot forget forty four free front full gave get getting girl give given glad glass goes going gone good got great grew ground guess guy hadn\'t half hand handle hands happen hard hasn\'t hate haven\'t head hear heard help her here him hold home honest hope hour house however hung hurt i\'d i\'ll i\'m i\'ve idea immediately instead isn\'t it\'ll it\'s itself job just keep kept kid kind knee knew know large last late later learn learned least leave leaving left leg less let light like line listen little live long look lost lot low make man matter may mean mind mine minute moment more morning most move much must myself name near need never new next nice night nine none nothing notice now number off often okay old once one only open opened opinion order other our out outside over own part pay people perhaps person pick picked picture piece place plan play please point properly promise purpose put question quick quiet quite real really reason remember rest right room round row run said same saw say saying second see seem seen send sense sensible sent set seven she\'ll she\'s short should shouldn\'t show side simple sit six sleep slow small smart someone something sometimes somewhere soon sorry sort speak spoke stand start state stay still stood stop story strange stuff such sure take taken talk tell ten than thank that that\'s their them then there they they\'ll they\'re thick thing think third this those thought three through time today together told tomorrow tonight too took top touch tree true trust try trying turn twelve twenty twice two under understand until upon use used usually very voice wait waiting walk want wanted warm was wasn\'t watch water way we\'ll we\'re we\'ve wear week well went were weren\'t what whatever when where whether which while who whoever whole why wife will wish without woman women won\'t word work world worse worst worth would wouldn\'t write writing written wrong wrote year yes yesterday yet you you\'d you\'ll you\'re you\'ve young your yours');
export function leakContext(st, info, i, user = '', { back = 120, budget = 13000, people = 4 } = {}) {
    const x = info[i];
    if (!x?.usable || x.user) return null;
    const all = info.map((y) => y.text || '').join('\n');
    const cast = castOf(info);
    const nar = narrationOf(x.text);
    // somebody who walks in for the first time in this reply isn't in any list yet, and has missed everything
    const acts = voicesIn(x.text, all, ACTOR_RE).map((n) => inCast(n, cast) || n);
    const fresh = acts.filter((n) => !hasWho(cast, n) && isName(n) && (nar.match(new RegExp(`(^|[^\\p{L}])${escRe(nameWordsOf(n)[0] || n)}(?=$|[^\\p{L}])`, 'gu')) || []).length >= 2);
    const who = unionWho(fresh, x.here || [], acts.filter((n) => hasWho(cast, n))).filter((n) => !sameWho(n, user) && (actsIn(nar, n) || nameWordsOf(n).some((w) => mentions(nar, w))));
    if (!who.length) return null;
    const nm = new Set(cast.flatMap((c) => [...stems(c)]));
    // what's said out loud (or thought, in italics) gives things away; the scenery around it doesn't
    const names = unionWho(cast, fresh), ps = x.text.split(/\n+/).filter((p) => p.trim());
    const quotes = ps.map((p, j) => ({ t: (p.match(/"[^"\n]+"?|“[^”\n]+”?|\*[^*\n]+\*/g) || []).join('\n'), by: null, j })).filter((q) => q.t);
    for (const q of quotes) q.by = speakerAt(ps, q.j, names, x.text);
    let reply, proper;
    const enough = (ws) => ws.length >= 2 || ws.some((w) => proper.has(w));
    const prior = info.filter((y) => y.usable && y.i < i && y.here);
    const df = new Map();
    for (const y of prior) for (const w of y.st || (y.st = stems(y.text))) df.set(w, (df.get(w) || 0) + 1);
    const rare = Math.max(4, prior.length * 0.12);
    const facts = [...activeMemories(st), ...visibleTimeline(st)];
    const out = [];
    for (const n of who.slice(0, people)) {
        // the lines that are, or could be, theirs
        const said = quotes.filter((q) => !q.by || sameWho(q.by, n)).map((q) => q.t).join('\n');
        if (!said) continue;
        reply = new Set([...stems(said)].filter((w) => !nm.has(w)));
        proper = new Set([...stems((said.match(/(?<=[\p{Ll},;] )\p{Lu}[\p{L}’'-]{2,}/gu) || []).join(' '))]);
        const heard = prior.filter((y) => hasWho(y.here, n)), missed = prior.filter((y) => y.i >= i - back && !hasWho(y.here, n));
        const known = new Set(heard.flatMap((y) => [...y.st]));
        for (const f of facts) if (hasWho(knowersOf(f, cast), n)) for (const w of stems(f.event ?? current(f))) known.add(w);
        const novel = (set) => [...reply].filter((w) => set.has(w) && !known.has(w) && !EVERYDAY.has(w) && (df.get(w) || 0) <= rare);
        const ms = missed.map((y) => ({ y, w: novel(y.st) })).filter((z) => z.w.length);
        const fs = facts.map((f) => { const k = knowersOf(f, cast), w = f.event ?? current(f); return { f, w: k && !hasWho(k, n) && !hasWho(f.about, n) ? novel(stems(w)) : [], text: w }; }).filter((z) => z.w.length);
        if (!enough([...new Set([...ms, ...fs].flatMap((z) => z.w))])) continue;
        const score = (z) => z.w.length + (z.y ? 1.5 * Math.max(0, 1 - (i - z.y.i) / 25) : 0);
        // the messages that between them hold the most of these words, recent ones first
        const top = [], got = new Set();
        while (top.length < 5) {
            const z = ms.filter((y) => !top.includes(y)).map((y) => ({ y, s: y.w.filter((w) => !got.has(w)).length ? score({ ...y, w: y.w.filter((w) => !got.has(w)) }) : 0 })).sort((a, b) => b.s - a.s)[0];
            if (!z || !z.s) break;
            top.push(z.y); for (const w of z.y.w) got.add(w);
        }
        const picked = top.map((z) => z.y).sort((a, b) => a.i - b.i);
        const near = heard.map((y) => ({ y, s: [...reply].filter((w) => y.st.has(w) && (df.get(w) || 0) <= rare).length })).filter((z) => z.s).sort((a, b) => b.s - a.s || b.y.i - a.y.i).slice(0, 3).map((z) => z.y);
        out.push({ n, words: [...new Set([...ms, ...fs].flatMap((z) => z.w))].slice(0, 14), missed: picked, facts: fs.sort((a, b) => score(b) - score(a)).slice(0, 6).map((z) => z.f), heard: [...new Set([...near, ...heard.slice(-2)])].sort((a, b) => a.i - b.i) });
    }
    if (!out.length) return null;
    const total = out.reduce((a, p) => a + p.missed.length + p.heard.length, 0) || 1;
    return { i, key: x.key, reply: x.text, all: names, people: out, cut: Math.max(500, Math.min(3000, Math.floor(budget / total))) };
}
export function leakRequest(c, { user, char }) {
    // the part of a long message around the words that matter
    const cut = (t, ws) => {
        if (t.length <= c.cut) return t;
        const low = t.toLowerCase(), at = Math.min(...ws.map((w) => low.indexOf(w.slice(0, 5))).filter((n) => n >= 0), t.length);
        const from = Math.max(0, Math.min(t.length - c.cut, (at === t.length ? 0 : at) - Math.floor(c.cut / 3)));
        return `${from ? '[…] ' : ''}${t.slice(from, from + c.cut)}${from + c.cut < t.length ? ' […]' : ''}`;
    };
    const system = `You check one new reply in a roleplay between ${user} (played by the user) and ${char} (played by the AI, along with everyone else) for one kind of mistake: a character knowing something they have no way of knowing.

For each person below you get what they were NOT there for, and what they did hear. Find the lines of the reply where that person says, thinks or acts on something specific from a part they missed, and that nobody told them in what they heard.

First work out who says or thinks the line. When it only says "he" or "she", look at whose action comes just before it. Everyone in this reply: ${c.all.filter((n) => nameWordsOf(n).some((w) => mentions(c.reply, w))).join(', ')}. If it's somebody you got no list for, leave the line out.

Not a mistake:
- They say where they have it from (a file, a report, another person), and that source could well have it.
- They were told it, or it was said in front of them, in what they heard or earlier in the reply itself.
- They ask about it, guess, or infer it from what's in front of them.
- It's their own past, work, family or opinion.
- The narrator mentions it to the reader, without the person saying or thinking it.
- The same word turns up in both ("comforting", "speaker", a dish on a menu). It has to be the same specific fact, not the same word.

Most replies have no mistake: then return an empty list. Copy "line" (3 to 20 words) from the reply exactly, and "words" (3 to 15 words) exactly from the missed message or recorded fact it gives away, with its number in "msg" or its id in "id".

Return ONLY JSON: {"leaks": [{"who": "<name>", "line": "<copied from the reply>", "what": "<what they shouldn't know, under 15 words>", "msg": 61, "words": "<copied from the missed part>"}]}`;
    const parts = c.people.map((p) => `# ${p.n}

## ${p.n} was NOT there for
${p.missed.map((y) => `#${y.i} · ${y.name}\n${cut(y.text, p.words)}`).join('\n\n') || '(see the facts)'}${p.facts.length ? `\n\n## Recorded facts ${p.n} doesn't know\n${p.facts.map((f) => `${f.id} | ${f.event ?? current(f)}`).join('\n')}` : ''}

## ${p.n} did hear
${p.heard.map((y) => `#${y.i} · ${y.name}\n${cut(y.text, p.words)}`).join('\n\n') || '(nothing before this reply)'}`);
    return [{ role: 'system', content: system }, { role: 'user', content: `${parts.join('\n\n')}\n\n# The new reply (#${c.i})\n${c.reply}\n\nReturn only the JSON object.` }];
}
/**
 * 1.17.1: is a claimed leak worth showing? Of the first 16 shown, none was one: a shared word ("comforting", "speaker"),
 * a dinner menu, lines somebody else said. The page itself has to show this person saying it, and the line has to share
 * two telling words with the very passage it's said to give away.
 */
export function leakStrict(who, line, source, reply, names) {
    const flat = (t) => (String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');
    const by = speakerOf({ reply, all: names }, flat(line), flat);
    const nm = new Set(names.flatMap((n) => [...stems(n)])), src = stems(source);
    const shared = [...stems(line)].filter((w) => src.has(w) && !nm.has(w));
    return { by, shared, ok: !!by && sameWho(by, who) && shared.length >= 2 && shared.some((w) => !EVERYDAY.has(w)) };
}
/** Whose line it is: the one acting in its paragraph, or else in the nearest paragraph before it. Null when the page doesn't show. */
function speakerOf(c, line, flat) {
    const ps = c.reply.split(/\n+/).filter((p) => p.trim());
    const i = ps.findIndex((p) => flat(p).includes(line));
    return i < 0 ? null : speakerAt(ps, i, c.all, c.reply);
}
function speakerAt(ps, i, names, all) {
    for (let j = i; j >= Math.max(0, i - 2); j--) {
        const who = unionWho(voicesIn(ps[j], all, ACTOR_RE).map((n) => inCast(n, names)).filter(Boolean));
        if (who.length === 1) return who[0];
        if (who.length) return null; // several: the model's reading stands
    }
    return null;
}
/** Keeps what can be checked: the line is in the reply, the source is in something that person missed. @returns list, or null when unreadable */
export function readLeaks(c, data) {
    if (!data || !Array.isArray(data.leaks)) return null;
    const flat = (t) => (String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');
    const reply = flat(c.reply), out = [];
    for (const x of data.leaks) {
        const line = flat(x?.line), w = flat(x?.words), by = line ? speakerOf(c, line, flat) : null;
        // the page says who's speaking: that counts over the model's guess
        const p = c.people.find((y) => sameWho(y.n, by || x?.who || ''));
        if (!p || line.split(' ').length < 2 || !reply.includes(line) || w.split(' ').length < 2) continue;
        const m = p.missed.find((y) => y.i === Number(String(x.msg ?? '').replace(/^#/, '') || NaN) && flat(y.text).includes(w)) || p.missed.find((y) => flat(y.text).includes(w));
        const f = m ? null : p.facts.find((y) => (!x.id || y.id === String(x.id)) && flat(y.event ?? current(y)).includes(w));
        if (!m && !f) continue;
        if (!leakStrict(p.n, x.line, m ? m.text : f.event ?? current(f), c.reply, c.all).ok) continue;
        if (p.heard.some((y) => flat(y.text).includes(w)) || out.some((y) => y.who === p.n && (flat(y.line).includes(line) || line.includes(flat(y.line))))) continue;
        out.push({ strict: 1, who: p.n, line: str(x.line, 200), what: str(x.what, 160), ...(m ? { msg: m.i } : { id: f.id }) });
    }
    return out.slice(0, 5);
}


// ───────────────────────────── 1.18: chapters, the shelf, scenes somebody missed ─────────────────────────────

export const chapterNow = (st) => st?.chapterN ?? 1;
/** Entries from before 1.18 get their chapter: made before this chapter's chat began, they're from the one before. Once. */
export function tagChapters(st, began) {
    if (st.chV) return 0;
    st.chV = 1;
    const n = chapterNow(st);
    if (!(n > 1) || !began) return 0;
    let c = 0;
    for (const x of [...st.memories, ...st.threads, ...st.timeline, ...st.scenes]) if (x.ch == null && x.created && x.created < began) { x.ch = n - 1; c++; }
    return c;
}

/** This chat's shelved memories. The archive file is shared by the story's chapters and branches; the list of uids is this chat's own. */
let viewCache = {};
export function shelfOf(st, archive) {
    if (!st?.shelf?.length || !archive) return [];
    const live = st.memories.map(uidOf).join();
    const c = viewCache;
    if (c.a === archive.shelf && c.n === st.shelf.length && c.live === live && c.last === st.shelf[st.shelf.length - 1]) return c.v;
    const want = new Set(st.shelf);
    for (const m of st.memories) want.delete(uidOf(m));
    const v = asList(archive.shelf).filter((m) => want.has(uidOf(m))).map((m) => ({ ...m, shelved: true, retired: false }));
    viewCache = { a: archive.shelf, n: st.shelf.length, live, last: st.shelf[st.shelf.length - 1], v };
    return v;
}
/** The memory as recall sees it: what's in the chat, and what's on the shelf (first: it's older). Not for changing. */
export function withShelf(st, archive) {
    const s = shelfOf(st, archive);
    return s.length ? { ...st, memories: [...s, ...st.memories] } : st;
}
/** What a chapter change puts on the shelf: small enough, not pinned, and not one of the kinds that always count. */
export function shelfCandidates(st, level = 1) {
    if (!(level > 0)) return [];
    const pinnedB = new Set(st.bundles.filter((b) => b.pin).map((b) => b.id));
    return activeMemories(st).filter((m) => !m.pin && !ALWAYS(m) && !pinnedB.has(m.bundle) && !m.until && (m.imp || 1) <= level);
}
/** Takes these out of the memory and onto the shelf list. @returns the memories, for the archive file */
export function shelve(st, ids) {
    const want = new Set(ids), out = [];
    st.memories = st.memories.filter((m) => { if (!want.has(m.id) || m.retired) return true; out.push(structuredClone(m)); return false; });
    st.shelf = [...new Set([...st.shelf, ...out.map(uidOf)])];
    return out;
}
export function unshelve(st, archive, uid) {
    const x = asList(archive?.shelf).find((y) => uidOf(y) === uid);
    if (!x || !st.shelf.includes(uid)) return null;
    st.shelf = st.shelf.filter((u) => u !== uid);
    const live = st.memories.find((y) => uidOf(y) === uid);
    if (live) return live;
    const copy = structuredClone(x);
    if (st.memories.some((y) => y.id === copy.id)) copy.id = newId(st, 'm');
    if (copy.bundle && !bundleOf(st, copy)) delete copy.bundle;
    copy.updated = Date.now();
    st.memories.push(copy);
    return copy;
}
/** What a carried chat no longer needs: the bookkeeping of messages that stayed in the old chapter. */
export function pruneKeys(st, keys) {
    for (const f of ['done', 'breaks', 'whoDone', 'times']) if (st[f] && typeof st[f] === 'object') st[f] = Object.fromEntries(Object.entries(st[f]).filter(([k]) => keys.has(k)));
    st.leaks = {};
    // 1.19.2: what couldn't be read stayed behind; the new chapter starts without the old one's failures
    st.skipped = asList(st.skipped).filter((k) => keys.has(k));
    st.retry = null; st.skippedLast = false;
}

/** Everything recorded about chapter `n`, for its summary: scenes, events, what was settled. */
export function chapterMaterial(st, archive, n, info, { max = 36000, tail = 6000, began = 0, ended = Infinity, bare = max } = {}) {
    const here = (x) => (x.ch ?? chapterNow(st)) === n;
    const who = castOf(info), live = new Set(st.scenes.map(uidOf));
    const old = asList(archive?.scenes).filter((s) => !live.has(uidOf(s)) && (s.ch != null ? s.ch === n : n === chapterNow(st) && began && s.created >= began && s.created <= (ended || Infinity) + 6e5));
    const scenes = [...old, ...st.scenes.filter(here)].sort((a, b) => (whenAt(a, 'from', 'fromAt') ?? 0) - (whenAt(b, 'from', 'fromAt') ?? 0));
    const events = visibleTimeline(st).filter(here);
    const closed = st.threads.filter((t) => t.status === 'closed' && !t.merged && t.resolution && here(t));
    const line = (s, full) => `- ${s.from ? `${span(s.from, s.to)} · ` : ''}${s.where ? `${s.where}: ` : ''}${full ? s.text : s.gist || clampText(s.text, 300)}${whoTag(s, who)}`;
    let full = scenes.length, sc = scenes.map((s) => line(s, true));
    // too long for the model: the oldest scenes go down to one line each
    for (let i = 0; i < scenes.length && sc.join('\n').length > max * 0.7; i++) { sc[i] = line(scenes[i], false); full--; }
    const parts = [];
    if (sc.length) parts.push(`# Scenes of this chapter, in order\n${sc.join('\n')}`);
    if (events.length) parts.push(`# Events of this chapter\n${events.map((e) => `- ${e.when ? `${e.when}: ` : ''}${e.event}${whoTag(e, who)}`).join('\n')}`);
    if (closed.length) parts.push(`# Settled in this chapter\n${closed.map((t) => `- ${t.title}: ${t.resolution}`).join('\n')}`);
    let last = '';
    const room = sc.length ? tail : bare - 2000; // nothing recorded: the chat itself is all there is
    for (let i = info.length - 1; i >= 0; i--) {
        const x = info[i];
        if (!x.usable) continue;
        const t = `${x.name}: ${x.text}`;
        if (last.length + t.length > room) { if (!last) last = t.slice(-room); break; }
        last = `${t}\n\n${last}`;
    }
    if (last) parts.push(`# How the chapter ends, word for word\n${last.trim()}`);
    return { text: parts.join('\n\n').slice(0, max + room), scenes: scenes.length, events: events.length, detailed: full };
}
/** People who are around all the time: their names would bring a summary back in every scene. */
export function mainPeople(info, extra = []) {
    const xs = info.filter((x) => x.usable && x.here), cut = Math.max(3, xs.length * 0.12);
    return unionWho(extra, castOf(info).filter((n) => xs.filter((x) => hasWho(x.here, n)).length >= cut));
}
export function chapterRequest({ user, char, n, material, before = [], note = '' }) {
    const system = `You write the summary of one chapter of a long roleplay between ${user} (played by the user) and ${char} (played by the AI, along with everyone else). It goes in a lorebook, so that later chapters remember what happened in this one. Details are kept somewhere else: this is the general picture.

"summary": 150 to 250 words, past tense, plain prose, one or two paragraphs. What happened in this chapter, in order: the turning points, what changed between people, what was agreed or found out, with names, places and dates where they matter. End with how the chapter closes. Someone who never read it should understand what later scenes refer to.
- Only this chapter. What came before it gets half a sentence at most, when the chapter makes no sense without it.
- Leave out small talk, meals, clothes, and lists of open plans or promises (those are tracked elsewhere and will change).
- Only what the material says. Don't invent, judge or soften. When two parts disagree, the word-for-word ending counts, then the later one.

"title": three to six words naming what this chapter was about.

"secrets": things in this chapter that some of the people don't know, one line each: "Only Loki and Cass know that …". Use the [known by …] notes. At most four, the ones that would matter if they slipped. An empty list is fine.

"keys": four to eight words or short phrases a later scene would use when it comes back to this chapter: a place, an object, an event, a person met only here ("mirror call", "Avengers Compound", "the compact"). Never a main character's name alone, never an everyday word.

Return ONLY JSON: {"title": "…", "summary": "…", "secrets": ["…"], "keys": ["…"]}`;
    const u = `This is chapter ${n}.${before.length ? `\n\n# Earlier chapters (already summarized; don't repeat them)\n${before.map((b) => `- ${b}`).join('\n')}` : ''}\n\n${material}\n\n${note ? `An earlier try wasn't right. This time: ${note}\n\n` : ''}Return only the JSON object.`;
    return [{ role: 'system', content: system }, { role: 'user', content: u }];
}
/** Keywords that are safe to keep: not a main character, not an everyday word, not a fragment. */
export function goodKeys(list, main = []) {
    const mainW = new Set(main.flatMap((x) => String(x).toLowerCase().split(/\s+/)));
    const seen = new Set(), out = [];
    for (const raw of asList(list)) {
        const k = str(raw, 40).replace(/^["'“”]+|["'“”.,]+$/g, '').replace(/^(?:the|a|an)\s+/i, '').trim(), low = k.toLowerCase();
        const ws = low.split(/\s+/).filter(Boolean);
        if (k.length < 4 || seen.has(low) || ws.every((w) => mainW.has(w.replace(/['’]s$/, ''))) || (ws.length === 1 && k === low && k.length < 6) || (ws.length === 1 && [...stems(low)].every((w) => EVERYDAY.has(w)))) continue;
        seen.add(low); out.push(k);
    }
    return out.slice(0, 8);
}
/** @returns {{title, text, keys}|null} `text` is the summary with its line of secrets, ready to edit */
export function readChapter(data, main = []) {
    const sum = str(data?.summary, 3000);
    if (sum.length < 120) return null;
    const secrets = asList(data.secrets).map((x) => str(x, 240)).filter(Boolean).slice(0, 4);
    return { title: str(data.title, 80).replace(/^chapter\s*\d+\s*[:·-]\s*/i, '') || 'Untitled', text: secrets.length ? `${sum}\n\nNot everyone knows: ${secrets.map((x) => (/[.!?]$/.test(x) ? x : `${x}.`)).join(' ')}` : sum, keys: goodKeys(data.keys, main) };
}
/** The lorebook entry's content for a chapter. */
export const chapterContent = (n, title, text) => `[Chapter ${n}: ${title}. A summary of what happened then, for the narrator, not for the characters: each of them knows only what they were there for or have been told.]\n${text.trim()}`;
/**
 * Writes a chapter's summary into a lorebook's data (replacing that chapter's earlier one), and sets which are always on:
 * the newest `always`; older ones come back on their keywords. `make` gives a blank entry.
 */
export function putChapter(data, { n, title, text, keys }, make) {
    let e = Object.values(data.entries).find((x) => x.chronicleChapter === n);
    if (!e) e = make(data);
    if (!e) return null;
    Object.assign(e, { comment: `Chapter ${n} · ${title}`, key: keys.length ? keys.slice() : [title], keysecondary: [], content: chapterContent(n, title, text), disable: false, addMemo: true, selective: true, excludeRecursion: true, preventRecursion: true, order: 80 + Math.min(n, 15), position: 0, chronicleChapter: n });
    return e;
}
export function setAlways(data, always = 3) {
    const es = Object.values(data.entries).filter((x) => x.chronicleChapter && !x.disable).sort((a, b) => b.chronicleChapter - a.chronicleChapter);
    es.forEach((e, i) => { e.constant = i < Math.max(0, always); });
    return es.map((e) => e.chronicleChapter);
}
export const chaptersIn = (data) => Object.values(data?.entries || {}).filter((x) => x.chronicleChapter && !x.disable && String(x.content || '').trim());

/**
 * 1.18: older parts of the chat that nobody in the scene (but the user's character) was there for, with what to put in
 * their place: Chronicle's own record of them. Only read parts, only ones it has a record of, never the newest `keep`.
 * @returns {{from: number, to: number, count: number, text: string}[]} chat indices, both included
 */
export function missedParts(st, info, user = '', { keep = 12, min = 3 } = {}) {
    const xs = info.filter((x) => x.usable), last = xs[xs.length - 1];
    if (!last?.here) return [];
    const now = last.here.filter((n) => !sameWho(n, user));
    if (!now.length) return [];
    const who = castOf(info), out = [];
    const gone = xs.map((x, i) => i < xs.length - keep && !!x.here && !!st.done[x.key] && now.every((n) => !hasWho(x.here, n)) && !now.some((n) => actsIn(narrationOf(x.text), n)));
    for (let i = 0; i < xs.length; i++) {
        if (!gone[i]) continue;
        let j = i; while (j + 1 < xs.length && gone[j + 1]) j++;
        const part = xs.slice(i, j + 1);
        i = j;
        if (part.length < min) continue;
        const keys = new Set(part.map((x) => x.key));
        const scenes = st.scenes.filter((s) => (s.keys || []).filter((k) => keys.has(k)).length >= Math.max(2, (s.keys || []).length * 0.6));
        const events = visibleTimeline(st).filter((e) => keys.has(e.k));
        const facts = activeMemories(st).filter((m) => m.type !== 'relationship' && m.v.some((v) => keys.has(v.k)));
        // a part Chronicle has hardly anything on stays as it is: leaving it out would lose it
        const inScenes = new Set(scenes.flatMap((s) => s.keys));
        if (part.filter((x) => inScenes.has(x.key)).length < part.length * 0.6 && events.length < 2) continue;
        const names = now.length > 2 ? `${now.slice(0, -1).join(', ')} and ${now[now.length - 1]}` : now.join(' and ');
        const lines = [...scenes.map((s) => `- ${s.text}${whoTag(s, who)}`), ...events.map((e) => `- ${e.event}${whoTag(e, who)}`), ...facts.map((m) => `- ${current(m)}${whoTag(m, who)}`)];
        const from = part[0], to = part[part.length - 1];
        out.push({ from: from.i, to: to.i, count: part.length, text: `[${part.length} messages are left out here${from.time ? ` (${span(from.time, to.time)}${from.place ? `, ${from.place}` : ''})` : ''}: ${names} ${now.length > 1 ? "weren't" : "wasn't"} there. For the narrator only, what happened in them:\n${lines.join('\n')}\nNone of it is known to ${names} unless it's told on the page.]` });
    }
    return out;
}

/** Shelved memories the reading model named by id come back into the active list, so the change has something to land on. */
export function bringBack(st, archive, ids) {
    const want = new Set(asList(ids).map(String));
    let n = 0;
    if (want.size) for (const m of shelfOf(st, archive)) if (want.has(m.id) && unshelve(st, archive, uidOf(m))) n++;
    return n;
}


// ───────────────────────────── 1.19: the whole chapter read, a page per main character, key scenes, original passages ─────────────────────────────

const sentencesOf = (t) => String(t || '').split(/\n+|(?<=[.!?;])\s+/).map(stems).filter((x) => x.size >= 3);
/** Does one line (or two in a row) of what's already sent say this too? */
const isCovered = (text, said) => {
    const w = stems(text);
    if (w.size < 3) return false;
    const share = (b) => { let n = 0; for (const x of w) if (b.has(x)) n++; return n / w.size; };
    return said.some((b, i) => share(b) >= 0.6 || (said[i + 1] && share(new Set([...b, ...said[i + 1]])) >= 0.7));
};

/** The chapter as a script: every message whole, numbered; when, where and who's there whenever that changes. */
export function chapterScript(info, user = 'User') {
    let was = '';
    return info.filter((x) => x.usable).map((x) => {
        const at = [x.time, x.place, x.here?.length ? `there: ${x.here.join(', ')}` : ''].filter(Boolean).join(' · ');
        const head = at && at !== was ? `[${at}]\n` : '';
        if (at) was = at;
        return { i: x.i, text: `${head}#${x.i} ${x.user ? user : x.name}: ${x.text}` };
    });
}
/** Cut into parts of at most `room` characters, between messages. */
export function scriptParts(script, room) {
    const out = [];
    let cur = [], n = 0;
    for (const s of script) {
        const t = s.text.length > room ? { ...s, text: `${s.text.slice(0, room - 20)} […]` } : s;
        if (cur.length && n + t.text.length > room) { out.push(cur); cur = []; n = 0; }
        cur.push(t); n += t.text.length + 2;
    }
    if (cur.length) out.push(cur);
    return out.map((p) => ({ from: p[0].i, to: p[p.length - 1].i, text: p.map((x) => x.text).join('\n\n') }));
}
/** How many of the newest messages the next chapter opens with: the whole last scene, within `budget` characters, at least `min`. */
export function lastSceneCount(info, st, { min = 5, budget = 32000, gapMin = 90 } = {}) {
    const xs = info.filter((x) => x.usable);
    const sc = scenesOf(info, st, { gapMin, maxLen: 9999 }).pop(), start = sc ? sc.start : 0;
    let n = 0, size = 0;
    for (let i = xs.length - 1; i >= 0; i--) {
        size += xs[i].text.length;
        if (n >= min && (xs[i].i < start || size > budget)) break;
        n++;
    }
    return n;
}

export const PAGE_KINDS = [['knows', 'Knows'], ['unaware', "Doesn't know"], ['hides', 'Is keeping back'], ['revealed', 'Has revealed'], ['agreed', 'Has agreed to or promised'], ['stands', 'Where things stand']];
export function handoverRequest({ user, char, n, people, material, whole = true, pages = [], before = [], note = '' }) {
    const system = `You prepare the handover from one chapter of a long roleplay to the next. ${user} is played by the user (earlier in the text the same character can go by a slightly different name). ${char} and everyone else are played by an AI that will NOT see this chapter any more, only what you write. What you get wrong or leave vague will go wrong in the story.

You write two things.

1. "summary": what happened in this chapter, 150 to 250 words, past tense, plain prose, in order. The turning points, where and when each one happened, what was agreed or found out, how the chapter closes. Only this chapter. No small talk, no clothes, no meals. "title": three to six words. "keys": four to eight specific words or phrases a later scene would use when it comes back to this chapter (a place, an object, an event), never a main character's name alone.

2. "pages": one page for each of: ${people.join(', ')}. A page says how things stand for that person at the END of the chapter. It doesn't retell events. Each line has a "kind":
- "knows": what they know that matters: what they were told, saw or worked out about the others.
- "unaware": what they do NOT know yet, although it matters. Before you write one, look through the whole chapter for a place where they were told. If they know part of it, say which part they know and which part is missing.
- "hides": what they are keeping back, and from whom.
- "revealed": what they have told about themselves, and to whom.
- "agreed": what they agreed to, promised, or were ordered to do. The exact terms: who set them, for whom, by when, and what happens otherwise.
- "stands": where they stand with the others now, and what's still open for them.
Rules for the lines:
- Name the thing itself. Never "the truth about himself", "her secret", "his identity", "the conditions". Write what it is: "Doesn't know he was born a Frost Giant. Does know he led the invasion of New York and spent twelve years in the dungeons."
- One fact per line, at most 30 words, names instead of "he" and "she" where it could be read two ways. At most 14 lines a page, the ones that would do damage if somebody got them wrong.
- "msg" is the number of the message that shows it. For a line kept from the page as it was, null.
- ${user}'s page holds only facts that were said or shown. Not what ${user} feels, wants or will do: that's the user's to decide.
- When two places disagree, the later one counts.${pages.length ? '\n- You get each page as it stood before this chapter. Keep the lines that are still true, change the ones that changed, drop the ones that no longer matter or are no longer true.' : ''}

Return ONLY JSON: {"title": "…", "summary": "…", "keys": ["…"], "pages": [{"name": "${people[0]}", "lines": [{"kind": "knows", "text": "…", "msg": 12}]}]}`;
    const u = [`This is chapter ${n}.`,
        before.length ? `# Earlier chapters (already summarized)\n${before.map((b) => `- ${b}`).join('\n')}` : '',
        ...pages.map((p) => `# ${p.name}'s page as it stood before this chapter\n${p.text}`),
        whole ? `# The whole chapter, word for word\n${material}` : material,
        note ? `An earlier try wasn't right. This time: ${note}` : '',
        'Return only the JSON object.'].filter(Boolean).join('\n\n');
    return [{ role: 'system', content: system }, { role: 'user', content: u }];
}
/** @returns {{title, text, keys, pages: {name, text, from: {text, msg}[]}[]}|null} `from`: which message each line rests on, for checking */
export function readHandover(data, { people, main = [], shown = null }) {
    const text = str(data?.summary, 3000);
    if (text.length < 120) return null;
    const pages = [];
    for (const name of people) {
        const p = asList(data.pages).find((x) => sameWho(x?.name, name));
        const lines = asList(p?.lines).map((x) => ({ kind: PAGE_KINDS.some(([k]) => k === x?.kind) ? x.kind : 'stands', text: str(x?.text, 300).replace(/^[-•]\s*/, ''), msg: Number.isInteger(Number(x?.msg)) && x.msg !== null && x.msg !== '' && (!shown || shown.has(Number(x.msg))) ? Number(x.msg) : null })).filter((x) => x.text).slice(0, 18);
        if (!lines.length) continue;
        const parts = PAGE_KINDS.map(([k, l]) => [l, lines.filter((x) => x.kind === k)]).filter(([, xs]) => xs.length);
        pages.push({ name, text: parts.map(([l, xs]) => `${l}:\n${xs.map((x) => `- ${x.text}`).join('\n')}`).join('\n'), from: lines.map(({ text: t, msg }) => ({ text: t, msg })) });
    }
    return { title: str(data.title, 80).replace(/^chapter\s*\d+\s*[:·-]\s*/i, '') || 'Untitled', text, keys: goodKeys(data.keys, main), pages };
}
export function keyScenesRequest({ user, char, n, material, count = [4, 8], note = '' }) {
    const system = `You pick out the scenes of one chapter of a roleplay that later chapters will come back to, and write a note on each. ${user} is played by the user; ${char} and everyone else by an AI that won't see this chapter any more. A note is only shown when one of its keywords comes up, so each has to make sense by itself.

Pick ${count[0]} to ${count[1]} scenes, fewer if the text is short: where something was told, promised, decided, given, found out, or happened for the first time. Not every scene.

For each:
- "title": what people would call it later ("the walk home", "the hearing").
- "text": 80 to 140 words, past tense. What happened and, above all, the details somebody could get wrong later: who said what to whom, the exact terms, what was handed over, what was admitted and what was left out. You may give one short line of dialogue word for word if it mattered. No mood, no scenery.
- "when" and "where", as the text gives them.
- "there": everyone who was present or on the call.
- "keys": three to six specific words or short phrases that would come up when somebody refers back to it (a place, an object, a name used only here, an event). Never a main character's name, never an everyday word.
- "from" and "to": the first and last message number.

Return ONLY JSON: {"scenes": [{"title": "…", "text": "…", "when": "…", "where": "…", "there": ["…"], "keys": ["…"], "from": 1, "to": 9}]}`;
    return [{ role: 'system', content: system }, { role: 'user', content: `This is chapter ${n}.\n\n${material}\n\n${note ? `An earlier try wasn't right. This time: ${note}\n\n` : ''}Return only the JSON object.` }];
}
export function readKeyScenes(data, main = [], max = 8) {
    return asList(data?.scenes).map((x) => ({
        title: str(x?.title, 80), text: str(x?.text, 1400), when: str(x?.when, 80), where: str(x?.where, 80),
        there: names(x?.there).slice(0, 12), keys: goodKeys(x?.keys, main), from: Number(x?.from), to: Number(x?.to),
    })).filter((x) => x.title && x.text.length >= 60).map((x) => (x.keys.length ? x : { ...x, keys: goodKeys([x.title], main) })).slice(0, max);
}

const BOOK_BASE = { keysecondary: [], disable: false, addMemo: true, selective: true, excludeRecursion: true, preventRecursion: true, position: 0 };
/** One page per person; the page from before this chapter stays in the book, switched off. */
export function putPage(data, { n, name, text }, make) {
    const mine = Object.values(data.entries).filter((x) => x.chroniclePage && sameWho(x.chroniclePage, name));
    let e = mine.find((x) => x.chronicleUpTo === n);
    for (const x of mine) if (x !== e) { x.disable = true; x.chronicleOff = true; }
    if (!e) e = make(data);
    if (!e) return null;
    delete e.chronicleOff;
    return Object.assign(e, BOOK_BASE, { comment: `${name} · how things stand after chapter ${n}`, key: [name], constant: true, order: 96, chroniclePage: name, chronicleUpTo: n,
        content: `[${name}, as things stood at the end of chapter ${n}. For the narrator: keep to it exactly; it counts over anything vaguer in the story memory. If the chat shows something changed since, the chat counts.]\n${text.trim()}` });
}
/** The chapter's key scenes; the ones from an earlier try at the same chapter are switched off. */
export function putScenes(data, n, list, make) {
    for (const x of Object.values(data.entries)) if (x.chronicleScene === n) { x.disable = true; delete x.chronicleScene; x.chronicleOld = n; x.comment = `(replaced) ${x.comment}`; }
    let c = 0;
    for (const s of list) {
        const e = make(data);
        if (!e) continue;
        const at = [s.when, s.where].filter(Boolean).join(', ');
        Object.assign(e, BOOK_BASE, { comment: `Chapter ${n} · scene · ${s.title}`, key: s.keys.length ? s.keys.slice() : [s.title], constant: false, order: 70, chronicleScene: n,
            content: `[From chapter ${n}, ${s.title}${at ? ` (${at})` : ''}.${s.there.length ? ` There: ${s.there.join(', ')}; nobody else knows it unless they were told.` : ''}]\n${s.text.trim()}` });
        c++;
    }
    return c;
}
export const pageText = (e) => String(e?.content || '').replace(/^\[[^\]]*\]\n/, '');
/** The page of each person as it stood when chapter `n` began: the newest one from before it. */
export function pagesFor(entries, n) {
    const best = new Map();
    for (const e of entries) {
        if (!e.chroniclePage || !(e.chronicleUpTo < n) || (e.disable && !e.chronicleOff)) continue;
        const k = [...best.keys()].find((x) => sameWho(x, e.chroniclePage)) ?? e.chroniclePage;
        if (!best.has(k) || best.get(k).chronicleUpTo < e.chronicleUpTo) best.set(k, e);
    }
    return [...best.values()];
}
/**
 * The chapters share one lorebook, so an earlier chapter opened again would read how it ends. This is what chapter `n` may see:
 * nothing about itself or later ones, the pages as they stood when it began, and the newest `always` summaries before it.
 */
export function entriesForChapter(entries, n, always = 3) {
    const pages = new Set(pagesFor(entries, n)), sums = entries.filter((e) => e.chronicleChapter && e.chronicleChapter < n && !e.disable).sort((a, b) => b.chronicleChapter - a.chronicleChapter);
    const on = new Set(sums.slice(0, Math.max(0, always)));
    return entries.filter((e) => (e.chroniclePage ? pages.has(e) : e.chronicleChapter ? e.chronicleChapter < n : e.chronicleScene ? e.chronicleScene < n : true))
        .map((e) => (e.chroniclePage ? { ...e, disable: false, constant: true } : e.chronicleChapter ? { ...e, constant: on.has(e) } : e));
}

/** Earlier chapters cut into passages, for looking up what was really said. chapters: [{ n, info }] */
export function passageIndex(chapters, size = 700) {
    const list = [], df = new Map(), seen = new Set();
    for (const { n, info } of chapters) {
        for (const x of info) {
            // the first messages of a chapter are copies of the last ones of the one before
            if (!x.usable || seen.has(x.key)) continue;
            seen.add(x.key);
            let cur = '', at = 0;
            const push = () => { const t = cur.trim(); cur = ''; if (t.length < 60) return; const w = stems(t); for (const y of w) df.set(y, (df.get(y) || 0) + 1); list.push({ n, i: x.i, at: at++, k: x.key, name: x.name, time: x.time, place: x.place, here: x.here, text: t, w }); };
            for (const p of x.text.split(/\n{1,}/)) {
                if (!p.trim() || /^[\s\-*_]+$/.test(p)) continue;
                if (cur && cur.length + p.length > size) push();
                cur += `${cur ? '\n' : ''}${p.trim().slice(0, size * 1.6)}`;
            }
            push();
        }
    }
    const names0 = new Set(chapters.flatMap(({ info }) => castOf(info)).flatMap((n) => [...stems(n)]));
    return { list, df, names: names0, N: list.length };
}
/**
 * The passages this moment refers back to. ask: the newest message (what's being referred to); near: the one before it;
 * hot: keys of messages the recalled memories come from; skip: keys of messages still in the chat.
 */
export function findPassages(ix, { ask = '', near = '', hot = new Set(), skip = new Set(), max = 3, budget = 2400 } = {}) {
    if (!ix?.N) return [];
    // what's said counts; scenery is alike everywhere ("the light", "his hand on the rail")
    const spoken = (t) => (t.match(/["“][^"”]{2,}["”]|\*[^*\n]{8,}\*/g) || []).join('\n');
    const askT = spoken(ask) || (ask.length > 350 ? '' : ask), A = stems(askT), B = stems(spoken(near).slice(-700));
    const rare = (w) => { const d = ix.df.get(w) || 0; return d && !ix.names.has(w) && !EVERYDAY.has(w) ? Math.max(0, Math.log(ix.N / d) - 1.4) : 0; };
    const back = PASSAGE_BACK.test(askT);
    // "sling ring", "lava cake", "New York": two words side by side that only a few passages share
    const pairs = wordPairs(askT).filter((x) => { const ws = x.split(' '); return !ws.some((w) => [...stems(w)].some((y) => ix.names.has(y) || EVERYDAY.has(y))) && ws.every((w) => stems(w).size) && (() => { let d = 0; for (const p of ix.list) if (p.text.toLowerCase().includes(x)) d++; return d && d <= Math.max(3, ix.N * 0.03); })(); });
    const scored = [];
    for (const p of ix.list) {
        if (skip.has(p.k)) continue;
        let s = 0, hits = 0;
        for (const w of p.w) { const r = rare(w); if (!r) continue; if (A.has(w)) { s += r; hits++; } else if (B.has(w)) { s += r * 0.3; hits += 0.3; } }
        if (!s) continue;
        const low = p.text.toLowerCase(), two = pairs.filter((x) => low.includes(x)).length;
        // single shared words are chance: it takes a phrase, or two telling words when the line is plainly about the past
        if (!two && !(back && hits >= 2) && !(hot.has(p.k) && hits >= 1.3)) continue;
        s += two * 2 + (hot.has(p.k) ? 2 : 0) + (/["“]/.test(p.text) ? 0.5 : 0);
        scored.push({ p, s });
    }
    scored.sort((a, b) => b.s - a.s);
    const out = [];
    let used = 0;
    const floor = Math.max(3.5, (scored[0]?.s || 0) * 0.65);
    for (const { p, s } of scored) {
        if (s < floor || out.length >= max) break;
        if (out.some((y) => y.n === p.n && y.i === p.i) || used + p.text.length > budget) continue;
        out.push(p); used += p.text.length;
    }
    return out.sort((a, b) => a.n - b.n || a.i - b.i);
}
const wordPairs = (t) => { const w = String(t).toLowerCase().match(/[\p{L}\p{N}'’-]+|[.,!?;:"“”*\n]/gu) || [], out = []; for (let i = 1; i < w.length; i++) if (w[i].length > 2 && w[i - 1].length > 2 && !STOP.has(w[i]) && !STOP.has(w[i - 1])) out.push(`${w[i - 1]} ${w[i]}`); return [...new Set(out)]; };
const PASSAGE_BACK = /\b(?:remember|you (?:said|told|promised|asked|mentioned)|i (?:said|told you|promised|mentioned)|last (?:night|time|week)|yesterday|the other (?:day|night)|earlier|back when|that (?:night|day|time)|when (?:we|you|i)|still have|did you mean)\b/i;
export const passagesBlock = (ps) => (ps.length ? ['[Word for word from earlier chapters, because this moment seems to touch on it. For the narrator: get the details right, don\'t repeat the lines. Only the people named were there.]',
    ...ps.map((p) => `- Chapter ${p.n}, #${p.i}${p.time ? ` · ${p.time}` : ''}${p.place ? ` · ${p.place}` : ''}${p.here?.length ? ` · there: ${p.here.join(', ')}` : ''}\n${p.name}: ${p.text}`)].join('\n') : '');
