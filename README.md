# Chronicle

Automatic, per-chat story memory for SillyTavern. It replaces Smart Memory and Memory Books.

Every few messages a cheap model reads what's new in the background and records:

- **Memories:** small pieces, each tied to who or what it's about.
  - *Relationship:* one per pair, updated as things change.
  - *Fact:* secrets, histories, who knows what.
  - *Promise:* commitments not yet kept.
  - *Person:* minor characters, with their name and role.
  - *Place:* named places.
  - *Object:* objects that matter.
  - *Event:* things later replies may refer back to.
- **Threads:** story arcs and open questions. They open and close by themselves.
- **Timeline:** key events with in-story dates. Tracker's Milestones field reads and adds to it.
- **Scene histories:** 2 to 4 sentences, written when a scene ends (a time jump, a move somewhere new, or **New scene**).

## In Tracker Styles' Story column (1.4)

With Tracker Styles 1.20's **Story column**, Chronicle draws its part of the column under the scene and the cast (`Chronicle.mountColumn`), in the column's colours, and keeps it current:
- **Coming up:** open threads, soonest due first, with "any minute now" / "was due"; ✓ resolves one.
- **In play:** pinned memories and the ones the last few messages bring back for the next reply. **Edit** in place (saved as a new version), **Pin** to keep one always in the prompt.
- **Just recorded:** what changed in the last hour, with **Undo**.
- **Timeline:** newest first, "ago" by the running clock, up to the tracker being shown.
- **Quick add** at the foot: pick a type, type a memory, Enter. Names it mentions are filed under "about".

Each section folds; which are open is remembered.

## How it stays in step with the chat

- **Per chat.** Everything lives in the chat's own data. Each chat, branch and checkpoint has its own memory, and nothing carries between cards.
- **Delete, edit or swipe a message, and whatever came from it goes.** If only a later update came from that message, the memory goes back to its previous version. An edited message is read again.
- **Chapters.** Chronicle carries itself into the next chapter, and what came from the old chapter stays even though those messages aren't in the new chat. Chapters also puts Chronicle's memory into its recap.
- **Chapters made before Chronicle.** **Read earlier chapters** (in the panel, or `/chronicle earlier`) follows the chapter links back from the open chat, reads those chats without opening them, writes their scene histories, and merges everything in as permanent memory. This chapter's own versions stay on top. **Read whole chat** offers to do this first.
- **The newest messages settle first (1.5).** Nothing from the newest 10 messages is remembered yet: they're still in the story model's view, and a swipe, edit or delete there leaves no trace. That includes the tracker's milestones, which wait beside the timeline until their message is old enough. Set the number under Settings (0 turns it off; then only the newest AI reply waits until you answer it).

## Keeping it lean

- **Short by design.** Each memory is one sentence, up to about 30 words (a relationship: 50). The reader is told not to do play-by-play or descriptive color, and to keep dates out of the text. Anything longer is cut at a sentence end. At most 6 new memories, 2 timeline events and 2 threads per reading.
- **The timeline is for turning points:** firsts, confessions, injuries, moves, big decisions. Not every message sent.
- **Tidy** (Smart Memory calls it consolidation). When a list grows past its limit (30 events, 60 facts, 40 timeline entries…), when two relationship memories cover the same pair, or when an entry is far too long, the reading model merges duplicates and shortens. Since 1.10 it mostly merges: it drops only plain trivia, never anything of importance 2–3, and at most a fifth of a list in one go; there's no number to reach. A list isn't tidied again until it has grown by about ten since. It runs by itself after a reading (switch it off in the settings), or from **Tidy up** in the panel. Nothing is deleted: tidied-away memories go under **Retired** (bring any back with one click), and trimmed timeline entries are hidden (**Show hidden** on the Timeline tab).
- **No re-adding.** A new memory is compared with the active ones and with the retired and archived ones (by type, who it's about and its words, names left out). If it was retired before and the story needs it again, the old one comes back with the new wording instead of a copy being added. A relationship stays one per pair even when a third name is listed.
- **The archive (1.10).** Retired memories, threads resolved long ago (all but the latest 10) and settled scenes from earlier chapters (all but the latest 20) move out of the chat file into one archive file per story, `data/<user>/user/files/chronicle-<story>.json`, shared by all its chapters, checkpoints and branches. SillyTavern rewrites the whole chat file on every save and copies it into every new chapter, so this keeps saves small. The archive is written first; if that fails, nothing leaves the chat. Archived entries still show under **Retired**, **Resolved** and the Scenes tab, and open with one click. Nothing is ever removed from the archive.
- **The memory check (1.10.1).** After each reading, a second small request sees only the memories that reading wrote, the same messages and what was already recorded about those people (plus the recent timeline and open threads). It fixes who did what ('"You sang," Loki said' means the listener sang), drops what only repeats something already recorded (an event and a fact about the same moment, a timeline entry in other words) and drops what the messages don't support. A dropped new memory is removed; a dropped update goes back to the earlier wording. Switch it off under the reading settings.
- **Long messages are read whole** (up to 9,000 characters; before 1.10.1 everything after 4,000 was cut). The two context messages before a batch are sent as their last 1,500 characters.
- **Details that outlast the messages (1.10.3).** Timeline entries (mostly the Tracker's Milestones) used to say only that something happened ("Loki agrees to Tony's workshop terms"). After each reading, entries whose messages are still in the chat are rewritten with what it actually was (who agreed to what, the terms, the secret itself), up to 25 words; the original stays as `short`. Scene histories are now up to 160 words with the substance (deal terms, decisions, revelations, news), read from up to 7,000 characters per message, and each gets a one-line gist; earlier scenes go into the prompt as their gist instead of just their title.
- **Clear and read again (1.10.4).** In the menu. Empties this chat's memory, keeping (if ticked) what you made yourself and the timeline entries from Tracker's Milestones, which can't be read again; then reads the earlier chapters and the whole chat again. A copy is saved first to `user/files/chronicle-backup-<story>-<time>.json`, and **Undo the last clear** puts it back. Deleting messages only removes what still points at them; anything merged, tidied, carried from an earlier chapter or written by the checks doesn't, which is what this is for.
- **Names.** "Loki Laufeyson" and "Loki" are treated as the same person: the shorter name wins.

## Who knows what (1.11)

The story model reads the whole chat, so it tends to let everyone know everything. Chronicle now keeps track:

- **Who was there** comes from the tracker's CharactersPresent for the message an entry came from. No request needed, and entries from before 1.11 get it too. Someone there for only part of a scene is noted as that.
- **Who found out later** comes from the knowledge check, a small request after each reading. A claim only counts if the copied words really are in that message and the person was there or named in it. It also notes who slept through something. **Work out who was told what** in the menu (or `/chronicle who`) does this for messages read earlier.
- **What the story model gets:** `[known by …]` on each line of the story memory and the recalled details; a **Who knows what** block near the end (since when each person in the scene has been around, what went on without them, what they've learned since, what they haven't been told); and a short reminder at the very end, which you can edit in the settings.
- **Setting it yourself:** the *Known by* field on a memory, thread, event or scene. Your list replaces the automatic one; empty it to go back. Use it for people who find things out in ways the messages don't show (a telepath).
- After a merge, only those who knew every part count as knowing it. Delete or swipe the message where someone was told, and they don't know it any more.

**Picking recalled details (1.11).** A match counts for more the rarer it is, so the main characters' names no longer bring back everything filed under them, and the list stops when the matches get weak instead of filling up.

## Bundles (1.12)

Several memories that are really one thing (the terms of one contract, how one person's powers work) can be kept together under a title.

- **Make one:** *Memories → Bundle*, pick the memories, *Bundle them*. Or **Suggest bundles** (in the ⋯ menu, or `/chronicle bundles`): the reading model proposes groups and true repeats; you untick what doesn't fit.
- **Details stay memories of their own**, so each keeps its versions, its message and its own *Known by* list. Nothing is reworded.
- **In the prompt** a bundle takes one of the recall places and comes back whole, when its name or keywords come up or several of its subject words do. Pin it to keep it in every reply.
- **New details** are filed into it by the reader, or because they use the bundle's name (or a keyword of two or more words). Move or take out a memory with the *Bundle* field in its editor.
- Tidy leaves a bundle's details alone. Relationships and promises can't be bundled; they're always in the prompt already.
- **Unbundle** puts the details back as separate memories. A repeat that was folded in is under Retired.

## Relative times and deadlines

- **Relative times.** Every date the story model sees comes with how long ago it was, counted from the tracker's current time: "First kiss: Friday, December 13, 2024, 12:48 AM (21 hours ago)", "Frigga's parlor (yesterday)". The model never has to work out dates itself, which is where "a week ago" mistakes come from. Switch it off in the settings if you like.
- **Time zones in the tracker's Time.** If the tracker writes the zone ("Friday, December 13, 2024, 7:50 PM PST"), Chronicle reads it and converts exactly: US, European, Asian and Pacific abbreviations, "ET"/"Pacific Time" (standard or daylight by the date) and "GMT+1" style offsets. Without a zone (or for a fantasy place), it falls back to the Elapsed check below.
- **Time-zone changes.** The tracker writes local time, so a flight from New York to Malibu turns 10:47 PM into 7:50 PM. Chronicle keeps a running story clock: when the tracker's Elapsed says only a few minutes passed but its clock moved by whole hours, that's a time-zone change, not time passing. Every entry keeps its local time as written, but order and "ago" come from the running clock. The story model is told the times are local, and the Journal marks where the clocks change.
- **Deadlines.** Threads can have a due date ("Malibu holiday (due Saturday, December 21, 2024, next week)"). The reader fills it in when the story names one, or you can set it with the pencil. Open threads are listed soonest first, and one that's past due says "was due…". The panel shows due dates, in orange once they've passed.

## What the story model sees

- **Story memory** goes in with the character description (or inside the chat at a depth you choose). It holds open threads, relationships, promises not yet kept, key and pinned facts, the timeline, the latest scenes in full, and older scene titles.
- **Recalled details** go inside the chat near the end. These are the small memories (people, places, objects, facts) whose names or keywords appear in the last few messages. The restaurant's name comes back when someone mentions the restaurant.
- **Preview** in the panel shows both exactly. The macros `{{chronicle}}` and `{{chronicle_timeline}}` give the same text, if you'd rather place it yourself.

## Who owns what

The tracker keeps the present. Chronicle keeps the past. The **Who owns what** tab lists each kind of information and its owner:

- **Tracker:** time and date, location, weather, clothing, grooming, posture, current injuries, who's present.
- **Chronicle:** timeline, relationships, facts and secrets, promises, minor people, places and objects, threads, scenes.

Chronicle's reader skips anything marked Tracker. The story model is told to trust the tracker for the present moment. When something the tracker keeps changes in a way that matters, like an injury, Chronicle still records *that it happened* on the timeline ("Evie was injured in a car crash, Friday 9:33 PM"), but not the current condition.

## Starting

- **New messages only.** Chronicle starts by itself in a chat when the next reply arrives (you can switch auto-start off). Everything already in the chat counts as read.
- **Read whole chat.** Use this in the panel (or `/chronicle all`) to have it read an existing chat from the start, in batches. You can keep chatting meanwhile, and stop it from the panel.
- **Milestone lorebook.** When it starts, Chronicle moves the chat's milestone lorebook entry onto its timeline and switches the entry off. The entry isn't deleted; switch it back on in the lorebook if you ever need it.

## The workspace

**1.8.** Threads, timeline events and scene histories edit in one window (like memories). Tidy now also merges duplicate threads and closes settled ones, and merges timeline entries about the same development (gentler: it keeps every first and turning point); the Timeline's *Bring all back* returns hidden entries. Closing the full workspace goes back to the column or window it was opened from.

**As a column (1.6).** Choose *Column* (in Settings, or "Keep it as a column beside the chat" in the ⋯ menu) and Chronicle stays docked beside the chat with the Now view on top, the chat making room for it. It sits opposite Tracker Styles' dock (and moves when that switches sides), stays open from chat to chat and after a reload, folds to a small button, and its inner edge drags to resize. Below 1001px wide it's the window again.

On a phone (1.5), the sections are a strip under the top bar and a memory opens as a full-screen sheet with all its controls; the Now view is there too.

Open it from the wand menu (**Chronicle**), from **Open** or **Window** in the settings, or with `/chronicle`. It opens **full screen** over the chat, or as a **window** beside it that stays open while you roleplay: drag it by its top bar, resize it from the corner, shrink it to a small button with **–**. It remembers where it was. On a phone the window becomes a bottom sheet. Switch between the two with the pop-out button (full screen) or **⋯ → Full screen** (window).

Every view shares the top bar: chat name, status, the view switcher, **Read now**, **Tidy up**, and **⋯** for the rest (Read whole chat, Read earlier chapters, New scene, What the story model sees, Import milestones, Who owns what).

- **Everything:**
  - On the left, a rail with Memories, Threads, Timeline, Scenes and People (click a name for everything about them) and Who owns what.
  - In the middle, the list, with type filters and search.
  - On the right, the editor for the selected memory: text, who it's about, keywords, importance, where it came from, earlier versions, Pin, Retire, Delete. Changes save as you leave a field. With nothing selected, the right side shows what the story model sees.
- **Journal:** pending threads with due dates along the top. Below them is the story by day, newest first: the scene in progress, scene histories, and turning points, with what was recorded in each scene as small tags (click one to edit it). An index of people, places and objects sits on the side.
- **Cast:** relationships across the top, then a column per person (promises, facts, moments, people around them, small details) and one for the world (places and objects). Drag a card onto another person to re-file it; click a name for everything about them.
- **Now** (window only): what's coming up (mark threads done from here), what was recorded in the last hour (with Undo), and which details were recalled for the next reply.

The minimized button shows how many things are new since you minimized it, and the next deadline.

**Editing (1.12.1).** Every card in the memory list has Edit and Duplicate buttons. In the column, the window and on a phone the full editor opens inside the panel; changes save as you leave a field, and *Done* (or Esc) goes back. A duplicate opens for editing, stands beside the original and isn't tied to a message; Tidy merges copies that stay the same.

**The ⋯ menu** is the same in every mode: where Chronicle sits (column, window, full screen) at the top, then *Read*, *Organize*, *Look* and *Start over*.

## Commands

- `/chronicle` opens the workspace; `/chronicle window` opens it as a window beside the chat, `/chronicle full` full screen.
- `/chronicle read` reads the waiting messages now.
- `/chronicle all` reads the whole chat.
- `/chronicle earlier` reads the earlier chapters into this one.
- `/chronicle who` works out who was told what in the messages already read.
- `/chronicle scene` makes the latest message start a new scene.
- `/chronicle stop` stops reading.
- `/chronicle status` returns what the story model sees.

## Settings worth knowing

- **Model that reads the chat:** a connection profile. A fast, cheap model is best. The one your tracker uses works well.
- **Read once this many messages are waiting:** 4 by default, which is about two exchanges.
- **A time jump of this many minutes starts a new scene:** 90 by default.

## Works with

- **Tracker:** a small change to `src/milestoneBook.js`. When Chronicle runs in a chat, the Milestones field reads and writes Chronicle's timeline instead of the lorebook. Without Chronicle, it works as before.
- **Chapters:** a small change to `index.js` and `core.js`, so Chronicle's memory goes into the recap.
- **Summaryception:** can keep running alongside Chronicle until you trust the scene histories, then be switched off.

## For other extensions

`globalThis.Chronicle` provides:

- `timelineRows({ now, limit })` and `comingUp({ now, max })`: the timeline and the open threads, ready to draw. Chronicle works out the order, "ago" and time zones, so other extensions (Tracker Styles) don't do their own time math. `now` is the Time of the tracker being drawn; an older tracker sees only its own past.
- `clockOf(timeText)`: a tracker Time on Chronicle's running clock (comparable across time-zone changes).

- `timelineActive()`, `takesTimeline()`, `timeline()`, `addReported(reported, mesNum)`
- `recapMaterial()`, `state()`, `open(options)`, `run()`, `injection()`. `open` takes `{ mode: 'float' | 'full', view: 'all' | 'journal' | 'cast' | 'now', section: 'memories' | 'threads' | 'timeline' | 'scenes' | 'owners', person }`, all optional; Tracker Styles uses `open({ mode: 'float', view: 'all', section: 'timeline' })`.

The document event `chronicle-changed` fires after every change.
