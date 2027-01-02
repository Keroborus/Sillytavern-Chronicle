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
- **Timeline:** key events with in-story dates. Chronicle finds them itself (1.13); the tracker's panels show them.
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
- **One request for the checks (1.17).** The memory check, who knows what, what's finished (loose ends) and the timeline check used to be four requests after each reading, each sending the same messages again. Now they go as one request: each check keeps its own instructions and answers under its own key, and the messages are sent once. That's three fewer requests per reading on the same local model Scribe uses. Plans stay a request of their own, because in 1.16.1 they came back empty as the last part of the loose-ends request, and so do the timeline details and scene histories.
  - **Safety net:** a check whose answer is missing or unusable is asked again on its own, the old way. The console shows `combined check` with what each part did, and names any part asked again.
  - **The risk:** a small model may give a later part less care in a long combined request (the plans lesson). If the checks seem to miss things they used to catch (duplicates kept, threads not closing, nobody learning anything), switch off **Do the checks after a reading in one request** in the settings to go back to one request each.
  - **Calls per reading, about every 10 messages:** the reading, the combined check, plans, the timeline details when there are new entries, a scene history when a scene ended, and a tidy now and then. That's about 4–6 instead of 7–9. The leak check on new replies is separate, as before.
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
- **People on a call (1.13.1).** The tracker lists only who is in the room, so Chronicle finds the people on the line itself, from how they're narrated ("Natasha's voice…", "said Yelena") while a call is going on. They count as there for the call and for nothing before it, and the reminder at the end names anyone who joined in the last few messages.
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

## Chapters (1.18)

⋯ → *Next chapter…* (or `/chronicle chapter`) ends the chat and opens a new one. It does what the Chapters extension did, with the memory in the middle:

1. Chronicle reads the last messages and closes what's finished.
2. **The whole chapter is read once** by the model you pick (it needs a large context) and written up for the lorebook (1.19):
   - a **page for each main character**, always on: what they know, what they don't know yet, what they're keeping back, what they agreed to and on which terms. There's one page per character, brought up to date each chapter; the version before it stays in the lorebook, switched off.
   - a **summary** of this chapter only. The newest three are always on, older ones come back on their keywords.
   - **key scenes**, 4 to 8 longer notes. Each is only sent when one of its keywords comes up.
3. A review window shows all of it, with the message each line of a page rests on, and which memories go to the **shelf**. Change anything, have a part written again, or stop. Nothing has moved until you press *Start the next chapter*.
4. The new chat opens with the whole last scene (up to about 8,000 tokens), the same lorebook and settings, and the memory: pinned and important memories, relationships, promises, threads and plans.

**The shelf.** Small unpinned memories (importance 1, unless you pick another level) leave the active list and are kept in the story's archive file with their chapter. They cost nothing until a scene is about them. Then they're recalled like any other memory, with who knows them. If the story changes one, or somebody new is told about it, it comes back to the active list. Memories → *Shelf* lists them; click one to put it back yourself. The finished chapter's chat keeps its whole memory.

**Going back to redo a chapter.** The chapters share one lorebook, so Chronicle filters it for each chat: a chapter never sees its own summary or anything later, and gets the pages as they stood when it began. When you start the next chapter again, the new summary, pages and scenes replace the old ones.

**Original lines.** When a message refers back to something from an earlier chapter ("remember…", or a telling phrase like "sling ring"), up to three passages of the old chat are sent along word for word (about 600 tokens at most; nothing when nothing matches). Settings → *When a message refers back…* switches it off.

With pages in the lorebook, Chronicle's own notes leave out what they already say.

Scenes and timeline entries of a chapter that has its summary aren't sent a second time, except the last few at the start of a new chapter.

⋯ → *Write summaries for earlier chapters* (or `/chronicle summaries`) makes entries for chapters that ended before 1.18. The old chats aren't changed. The old "previously" recap stays on until you say otherwise.

**Scenes somebody missed (off by default).** Settings → *In the chat that's sent, replace older parts…*: when nobody in the scene but your character was there for an older part of the chat, the story model gets Chronicle's notes of it instead of the messages. Only parts Chronicle has read and has notes on, at least 3 messages long, and never the newest 12. Your messages aren't changed. What Chronicle didn't write down is out of the story model's sight while this is on.

**Threads you reopen (1.18.1).** Bring back or reopen a resolved thread and it stays open until you resolve it yourself. No check, tidy or passed date closes it. A due date that lies before the thread began is removed as a misreading.

## When a reading fails, and Stop (1.19.1, 1.19.2)

- An answer Chronicle can't read (usually cut off for length) is asked for again with fewer messages: half, a quarter, an eighth. After four failures in a row that small piece is skipped, so it can't hold up the rest. *Read whole chat* tries skipped messages again, and so does *Next chapter…*, which tells you if some still can't be read. If the model can't give a readable answer at all, nothing more is skipped; Chronicle asks you to check the reading model.
- **Stop** cancels the request that's running, and the model stops writing. What was already recorded stays; the messages that weren't finished are read next time. While a chapter is being written, the Stop button is on the message in the corner. Without a connection profile (the model selected now), Chronicle stops waiting but can't cancel the request itself.
- Leaving the chat cancels its requests too.
- What's recalled, and who's in the scene, is worked out once your new message is in the chat, so the first reply already has it.

**Deleting messages (1.19.3).** What was recorded from a message goes when you delete it, including entries whose wording you corrected by hand. If you only edit the message, your correction stays. Entries you added yourself stay until you remove them.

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

**Dates (1.13.2).** Correct a date in the tracker and the memories, timeline entries, threads and scenes from that message follow, at the latest with the next reply. The *When* field (memories, timeline) and *From* / *To* (scenes) set a date by hand; yours then stays as it is. A thread's due date isn't changed for you.

**Chronicle writes the timeline (1.13).** The tracker is no longer asked for milestones in chats Chronicle keeps: the reader finds the turning points itself, up to four per reading. The tracker's panels still show the timeline. To have the tracker's Milestones field add entries as well, as before, switch on "Also let the tracker's Milestones field add entries". Group chats, which Chronicle doesn't keep, still use the tracker's field.

**Timeline entries that say something (1.12.2).** A bare title from the tracker ("The Proposition") is rewritten into a full sentence from its message and the two before it, as soon as the message has settled. Titles that lost their message get it back when the place and time match. A sentence you wrote yourself is never rewritten; changing only an entry's date doesn't count as that. A milestone dated far from its message gets the message's time.

**Editing (1.12.1).** Every card in the memory list has Edit and Duplicate buttons. In the column, the window and on a phone the full editor opens inside the panel; changes save as you leave a field, and *Done* (or Esc) goes back. A duplicate opens for editing, stands beside the original and isn't tied to a message; Tidy merges copies that stay the same.

**The ⋯ menu** is the same in every mode: where Chronicle sits (column, window, full screen) at the top, then *Read*, *Organize*, *Look* and *Start over*.

## Commands

- `/chronicle` opens the workspace; `/chronicle window` opens it as a window beside the chat, `/chronicle full` full screen.
- `/chronicle read` reads the waiting messages now.
- `/chronicle all` reads the whole chat.
- `/chronicle earlier` reads the earlier chapters into this one.
- `/chronicle chapter` starts the next chapter; `/chronicle prev` and `/chronicle next` open the chapter before or after; `/chronicle summaries` writes summaries for earlier chapters.
- `/chronicle who` works out who was told what in the messages already read.
- `/chronicle scene` makes the latest message start a new scene.
- `/chronicle stop` stops reading.
- `/chronicle status` returns what the story model sees.

## Settings worth knowing

- **Model that reads the chat:** a connection profile. A fast, cheap model is best. The one your tracker uses works well.
- **Read once this many messages are waiting:** 4 by default, which is about two exchanges.
- **A time jump of this many minutes starts a new scene:** 90 by default.

- **Do the checks after a reading in one request:** on by default (1.17). See *One request for the checks* above.
- **Check each new reply for leaks:** off by default since 1.17.1 (experimental: its first warnings were all false alarms). When a reply shares telling words with a scene one of its characters missed, the reading model is asked whether they give something away. A line it finds is flagged under the reply, with the message it comes from. Nothing is changed or swiped; *It's fine* hides the note. ⋯ → *Check the last reply for leaks* does it by hand.
- **Check what's finished or out of date:** after each reading, open threads, plans, promises and dated facts are compared with the timeline and the newest messages. Finished ones close (a promise or fact moves to Retired, with how it ended). Plans ("Frigga tells Odin tonight") are listed as *Planned, not done yet*. A memory can have an *Until* date; two story days after it, it retires by itself. ⋯ → *Check what's finished* does it now.
- **Important memories from earlier chapters, always sent:** 24 by default. In a new chapter (Chapters) the story model can't read the old messages, so carried-over memories of importance 2 or 3 go with every reply instead of waiting to be mentioned.
- **Mark, in the chat that's sent, the parts somebody in the scene wasn't there for:** on by default. The story model still reads the whole chat, so a note goes in front of each part a present character missed, and another where they come back. Your messages aren't changed. ⋯ → *What the story model sees* lists the notes.

## Works with

- **Tracker:** small changes to `src/milestoneBook.js` and `src/generation.js`. When Chronicle runs in a chat, the Milestones field is left out of the tracker request and the panels show Chronicle's timeline. Without Chronicle, it works as before.
- **Chapters:** a small change to `index.js` and `core.js`, so Chronicle's memory goes into the recap.
- **Summaryception:** can keep running alongside Chronicle until you trust the scene histories, then be switched off.

## For other extensions

`globalThis.Chronicle` provides:

- `timelineRows({ now, limit })` and `comingUp({ now, max })`: the timeline and the open threads, ready to draw. Chronicle works out the order, "ago" and time zones, so other extensions (Tracker Styles) don't do their own time math. `now` is the Time of the tracker being drawn; an older tracker sees only its own past.
- `clockOf(timeText)`: a tracker Time on Chronicle's running clock (comparable across time-zone changes).

- `timelineActive()`, `takesTimeline()`, `timeline()`, `addReported(reported, mesNum)`
- `recapMaterial()`, `state()`, `open(options)`, `run()`, `injection()`. `open` takes `{ mode: 'float' | 'full', view: 'all' | 'journal' | 'cast' | 'now', section: 'memories' | 'threads' | 'timeline' | 'scenes' | 'owners', person }`, all optional; Tracker Styles uses `open({ mode: 'float', view: 'all', section: 'timeline' })`.

The document event `chronicle-changed` fires after every change.
