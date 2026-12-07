# MyLife (Bishop) — Functional Specification

> **Purpose**: This document is the source of truth for the MyLife/Bishop application. It is written for developers, AI coding assistants, and power users. Each major section describes what a feature does and how it works. Shared features (photos, facts, activities, etc.) are described in depth in [Part 11: Shared Features](#part-11-shared-features) — individual sections above reference them and only expand on nuances.

---

## Table of Contents

1. [Architecture & Infrastructure](#part-1-architecture--infrastructure)
2. [Yard](#part-2-yard)
3. [House](#part-3-house)
4. [Garage](#part-4-garage)
5. [Structures](#part-5-structures)
6. [Vehicles](#part-6-vehicles)
7. [Collections](#part-7-collections)
8. [Life](#part-8-life)
9. [Places & Check-In](#part-9-places--check-in)
10. [AI / LLM Features](#part-10-ai--llm-features)
11. [Shared Features](#part-11-shared-features)
12. [Navigation & Routing](#part-12-navigation--routing)
13. [Testing](#part-13-testing)
14. [Deployment](#part-14-deployment)
15. [Firestore Data Model](#part-15-firestore-data-model)

---

## Part 1: Architecture & Infrastructure

### Firebase Project
- **Project ID**: `bishop-62d43`
- **Plan**: Spark (free tier) — no Firebase Storage, no Blaze upgrade required
- **Auth**: Firebase Auth, email/password only
- **Database**: Firestore in native mode
- **No server**: Static site + Firestore — zero backend cost

### Per-User Data Scoping
All Firestore reads and writes go through the `userCol(collectionName)` helper defined in `firebase-config.js`. It scopes all data under `/users/{uid}/{collection}`, so every user has a completely separate data namespace. **All JS modules use `userCol()` exclusively — no flat root-level collections exist.**

```js
// firebase-config.js
function userCol(collectionName) {
    return db.collection('users').doc(currentUid).collection(collectionName);
}
```

### Authentication (`auth.js`)
- Firebase Auth email/password
- On load: checks `auth.onAuthStateChanged` — if logged in, shows app; if not, shows login screen
- Login screen is a full-page overlay rendered before any app content
- `#changepassword` route allows password update
- No multi-user sharing or role-based access currently
- **Create Account**: login screen shows a "Create Account" section when the user has saved their own Firebase config (`usingCustomFirebase === true`). Calls `createUserWithEmailAndPassword`. After success, a one-time modal appears with instructions to disable new sign-ups in Firebase Console (Build → Authentication → Settings → User actions → uncheck "Enable create (sign-up)").

### Routing (`app.js`)
- **Hash-based SPA routing**: All navigation uses `window.location.hash` (e.g., `#zone/abc123`, `#plant/xyz`)
- `hashchange` event triggers the router, which reads the hash and calls the appropriate load function
- 40+ unique routes across yard, house, life, and shared pages
- **No page reloads** — all navigation is client-side

### Modal System (`zones.js`)
- `openModal(id)` — shows a `<dialog>` or overlay div, calls `history.pushState({modal: id}, '')`
- `closeModal(id)` — hides the modal, calls `history.back()` asynchronously
- **Critical pattern**: Navigation after `closeModal()` must be wrapped in `setTimeout(..., 50)` to let `history.back()` resolve before a new hash is set, or the navigation will be lost
- `dataset.mode` and `dataset.editId` on modals distinguish add vs. edit

### Global State
Key entities being viewed are stored on `window` for cross-module access:
- `window.currentZone`, `window.currentPlant`, `window.currentWeed`, `window.currentChemical`
- `window.currentThing`, `window.currentSubThing`, `window.currentItem`
- `window.currentRoom`, `window.currentFloor`
- `window.currentVehicle`, `window.currentCollection`, `window.currentCollectionItem`
- `window.currentPerson`, `window.currentNotebook`
- `window.currentPlace`

### Stale Event Listener Pattern
Many modals and buttons are re-wired every time a page loads. To avoid accumulating duplicate listeners, the pattern is:
```js
var newBtn = btn.cloneNode(true);
btn.parentNode.replaceChild(newBtn, btn);
newBtn.addEventListener('click', handler);
```

### Cache Busting
All `<script>` and `<link>` tags in `index.html` have a `?v=N` version query string. When any JS or CSS file is changed, **all tags must be bumped** to the same new version number. The CSS `<link>` tag is easy to forget — it must also be bumped.

- Current pattern: `<script src="js/app.js?v=316"></script>`
- CSS: `<link rel="stylesheet" href="css/styles.css?v=316">`

### Service Worker Update Behavior
When a new service worker activates (after a deploy), the app defers the page reload to avoid interrupting in-progress edits:

- **If no form field is being edited** (no user has typed into any `<input>` or `<textarea>` since the last navigation): the page reloads immediately when the new SW activates.
- **If the user is mid-edit** (dirty state): the reload is deferred. `window._bishopUpdatePending` is set to `true`. The page reloads automatically the next time the user navigates to a new hash route — i.e., when they finish what they're doing and move to another screen.
- `window._bishopDirty` resets to `false` on every `hashchange` event.
- This prevents data loss (e.g., a journal entry being wiped by a background update) while still ensuring users get the new version within one navigation.

### Share Target (phone share sheet → Bucket List / Workout Links / Web Links)
`manifest.json` declares a Web Share Target: `action: /SecondBrain/share-target`, `method: POST`, `enctype: multipart/form-data`, params `title`, `text`, `url` and `files` (field `images`, `image/*`). On Android Chrome the installed app then appears in the system share sheet; sharing a screenshot, text, or link from Instagram, Photos, Maps, etc. sends it to Bishop. (iOS Safari does not support Web Share Targets, so there is no equivalent on iPhone.)
- **Service worker** (`sw.js`): the `fetch` handler intercepts the POST (`handleShareTarget`) before the normal GET caching logic, reads the form, stores each shared image (`/SecondBrain/__share/file-N`, with `Content-Type` and `X-File-Name` headers) and the text fields (`/SecondBrain/__share/meta`, JSON: title, text, url, fileCount, savedAt) in a dedicated cache `bishop-share`, then answers with a 303 redirect to `/SecondBrain/?share=1#bucketlist`. It redirects even if saving fails so a share never lands on an error page. `bishop-share` is exempted from the activate step that deletes other caches (`CACHE_NAME` is the only versioned cache), and each new share clears any leftover entries first. The POST only works once a service worker controls the page, i.e. in the installed/visited app, not on a bare static host.
- **App** (`bucketShareCheck()` in `js/bucketlist-links.js`, called from `initApp()` in `app.js` after `handleRoute()`, so it runs only after sign-in): if the URL has `?share=1`, it removes the parameter immediately (a refresh won't replay), reads and deletes the stash from `bishop-share`, then: **images shared** → opens the Bucket List screenshot import with the images staged, the shared title/text (minus any URL, which the AI can't open) as the caption hint, and the shared link remembered so every item imported from that share gets it as a "Shared link" in `links[]`; the user taps **Read with AI** (nothing runs automatically, since that costs an AI call); **text/link only** → if the share contains a link, a **"Save this link to…"** chooser (`wlAskShareDestination` in `js/workout-links.js`, modal `#wlShareModal`) offers **🌐 Web Links** (opens `#web-link/new`), **🔗 Workout Links** (opens `#workout-link/new`) — both pre-filled with the link, name = title/first line, description = remaining text — or **🌎 Bucket List**; Bucket List (or a share with text but no link) opens the Bucket List **Add** form pre-filled (name from the title or first line, notes from the remaining text, the link under Other links). The chooser waits for `closeModal`'s history-back to finish before navigating (`_wlCloseModalThen`). The link is pulled out of the text with a URL pattern because Android usually puts it in `text`, not `url`. Nothing pending (or an empty share) does nothing.

### LLM Configuration (`settings.js`)
- Stored in `userCol('settings').doc('llm')` — behind auth, not in localStorage
- Fields: `provider` (openai / grok), `apiKey`, `model` (optional override), `models` (the user's model list: `[{id, label, provider}]`)
- Default models: `gpt-4o-mini` (OpenAI), `grok-3` (xAI)
- **Model list (Settings → General Settings → AI Chat)**: the Model dropdown shows the models saved for the chosen provider plus "(provider default)" (blank). **Manage models** opens an add/edit/delete panel (model ID, optional note, and **input / cached-input / output price in dollars per 1M tokens**, stored as `inputPrice`, `cachedPrice`, `outputPrice`; input and output must be entered together); each change saves to `settings/llm.models` immediately (merge, so key/provider are untouched). A saved `model` that is missing from the list is added automatically so it is never blanked. Seed list for a new account: `gpt-4o-mini`, `gpt-5.4-mini`. **Save AI Settings** now writes provider, key, chosen model and list with merge. The Test button uses the chosen model (Grok falls back to `grok-3-mini` when blank). **Browse available models** calls the provider's `GET /v1/models` with the key in the field, lists what the key can use (filter box, "Hide dated versions" and "Chat models only" checkboxes, already-added shown as Added), and **Add** saves the model with a price pre-filled from the built-in `LLM_KNOWN_PRICES` table (OpenAI published prices copied 2026-10-06; blank for unknown models, including all Grok models). Prices cannot be read from the API, so they are entered by hand or pre-filled from that table.
- **AI usage log (`js/llm-usage.js`)**: `window.fetch` is wrapped once; any successful JSON reply from OpenAI/xAI/OpenRouter chat-completions or Responses endpoints is logged to the per-user collection **`llmUsage`**: `createdAt`, `provider`, `model` (the requested model), `feature` (derived from the current route, e.g. "Trips (Life Projects)"), `inputTokens`, `cachedTokens`, `outputTokens`, `estCost` (dollars; `null` if the model had no price when the call was made). Cost = uncached input x input price + cached input x cached price (or input price when none) + output x output price. Price lookup matches the exact model ID, else the longest saved ID that prefixes the returned name. Logging is best-effort and never blocks or changes a call. Streaming replies are not logged. Web-search tool fees are not included. The collection is in the Backup list (Misc / Settings).
- **AI Usage & Cost (Settings → General Settings)**: accordion card with a range picker (Today / 7 / 30 / 90 days / All), totals, tables by model, by feature and the 25 most recent calls, **Refresh**, and **Clear log** (confirm, deletes the whole collection). Calls logged before their model had a price are estimated at view time with the current price. Shows at most the 3,000 newest calls in the range.
- **Prepaid credit balance (`js/llm-usage.js`)**: AI Usage & Cost has a *Prepaid credit* section per provider (OpenAI, Grok). **Set balance** stores `{amount, asOf, threshold}` in `settings/llmBalance.<provider>`; **Add funds** sets the new amount to max(estimated remaining, 0) + the added amount; **Warn below $** (default 1) saves the threshold. Remaining = amount minus the estimated cost (stored `estCost`, or current price when none) of `llmUsage` entries for that provider created on or after `asOf` (queried by `createdAt` only, filtered by provider in code, so no composite index; cached 60s). Every Set/Add also writes `llmBalanceLog` (`provider, mode, amount, added, previousEstimate`) so drift between the estimate and the real balance is visible; the last 5 are listed. Both `llmBalanceLog` and `settings` are in the backup list. **Home screen only**: `llmBalanceBannerRender()` (called from the `#main` route in `app.js`) shows a red banner (`#llmBalanceWarning`, all screen sizes, no snooze) when any provider's remaining is below its threshold, with an **Update balance** link to General Settings. Web-search fees are not counted, so re-enter the real balance occasionally.
- Import / Edit Day accepts provider `grok` (previously only `xai`, which the settings screen never saved).
- Both use the OpenAI-compatible API format (`/v1/chat/completions`)

---

## Part 2: Yard

**Plan document**: `plan.md`

The Yard section tracks outdoor spaces, plants, weeds, chemicals, and maintenance activities. It is the original core of the app.

### Zones (`zones.js`)
Zones are the organizational backbone of the yard. They form a hierarchy up to 3 levels deep.

**Firestore**: `zones` — `name`, `parentId`, `level` (1/2/3), `createdAt`

**Routes**: `#home` (root zone list), `#zone/{id}` (zone detail)

**Hierarchy**:
- Level 1: Major zones (e.g., "Front Yard", "Back Yard", "Creek")
- Level 2: Sub-zones (e.g., "By Mailbox", "Behind Garage")
- Level 3: Detail zones (e.g., "Left Flower Bed")

**Features on each zone**:
- Child zones (add/edit/delete — deleting a zone with children is blocked)
- Plants in zone (list with "View All Plants" option — see Plants)
- [Shared] Facts, Problems, Quick Task List, Activities, Photos, Calendar Events
- Life Projects — rich project management (itineraries, bookings, packing, to-dos)

**Zone detail page layout**: All sections are collapsible accordions (`.detail-acc`). Sub-zones and Calendar Events are expanded by default; all others start collapsed. Each accordion header shows an item count badge that populates after the section loads and updates whenever a task is added, edited, deleted, or completed. Sections: Sub-zones, Plants, Problems/Concerns, Facts, Quick Task List, Calendar Events, GPS Shape, Activity History, Photos.

**Zone Quick Task List display**: The Quick Task List accordion has two options — "Include sub-zones" (checkbox) and "Show completed" (checkbox). When "Include sub-zones" is checked, the list performs a recursive roll-up across all descendant zones. This zone's own tasks appear first; if there are also rollup tasks from sub-zones, a "From Sub-zones" divider separates the two groups. Rollup task cards display a "from: SubZoneName" label to identify their source.

**Edit/Delete modal**: The zone detail page has an Edit button that opens a modal pre-filled with the zone name. The Delete button is inside this edit modal (not on the detail page directly) — it appears only in edit mode, not when adding a new zone.

**Zone reassignment**: Plants and sub-zones can be moved to a different parent zone via a modal picker that shows the full hierarchy with indentation.

### Plants (`plants.js`)
Each plant is an individual physical instance — 3 azalea bushes = 3 records. Plants are tied to a single zone.

**Firestore**: `plants` — `name`, `alias?`, `zoneId`, `metadata{}`, `profilePhotoData?`, `createdAt`

**Common Name (alias)**: Optional informal name stored as `alias` on the plant doc. When set, zone screens and the detail page header show the common name instead of the formal name; the formal name appears as a small italic subtitle. The alias is included in the SecondBrain LLM context so AI commands can match plants by informal name (e.g. "trimmed the Japanese Maple" matches a plant named "Acer palmatum" with alias "Japanese Maple"). Set via the Common Name field at the top of the Plant Care Info section. The "Find from picture" LLM flow also suggests a common name pre-filled in the review modal.

**Metadata fields**: `heatTolerance`, `coldTolerance`, `sunShade`, `wateringNeeds`, `bloomMonth`, `dormantMonth` (all optional, set via dropdowns/pickers)

**Routes**: `#plant/{id}` (detail page)

**View All Plants**: From any zone, "View All Plants" shows a flat list of every plant in that zone and all sub-zones beneath it. Clicking a plant navigates to its detail page.

**Zone reassignment**: Modal picker with full zone hierarchy to move a plant.

**Plant detail page layout**: All sections are collapsible accordions (`.detail-acc`). Plant Care Info is expanded by default; all others start collapsed. Count badges populate after each section loads. Sections: Plant Care Info (no count — it's a form), Problems/Concerns, Facts, Quick Task List, Calendar Events, Activity History, Photos.

**[Shared]**: Facts, Problems, Quick Task List, Activities, Photos, Calendar Events — all available on plant detail.

**🤖 Ask AI** (header button, `askAiForPlant` in `js/askai.js`): opens the shared Ask AI dialog (`#askAiModal`) with a prompt saying the user wants to talk about this plant and ask questions, followed by everything recorded: name and common name, zone path, health status, care info and notes, the user's home (`settings/main.cityState`) and today's date, facts, open and resolved problems, quick tasks with checklist items, calendar events (with repeat and last-done), activity history newest first (up to 60, with product names), whole-zone activities for the zones it sits in (10 most recent per zone), weeds recorded in those zones, and a photo count with captions. It ends with how to help: summarize the plant and its condition, point out anything due for the season, then wait for questions and flag anything in the records that looks wrong. **Shared dialog** (`openAskAiModal(title, promptOrPromise)`): shows the prompt with Copy / Open in ChatGPT (`chatgpt.com/?q=`) / Open in Claude (`claude.ai/new?q=`) / Open in Google AI Mode (`google.com/search?udm=50&q=`); buttons are disabled until the prompt is built; opening an app also copies the prompt, and a prompt longer than 7,000 URL-encoded characters (`ASK_AI_MAX_URL_CHARS`) opens the app empty with a message to paste it. **Send picture** (checkbox, off by default each time the dialog opens; shown only when the record has a picture, with a thumbnail): a web link can only carry text, so when ticked, opening a chat app copies the record's picture to the clipboard instead of the prompt text (the question is already in the link) and tells the user to paste it into the chat. The picture is the record's main photo (`profilePhotoData`, set with "Use as Profile"), otherwise its newest photo by `takenAt` (for a Bucket List item, a screenshot shared from the same import also counts) — `askAiFirstPicture()`. It is converted to PNG (the format clipboards accept) and written with a promise-valued `ClipboardItem` so the copy still counts as part of the tap. A **📷 Copy picture** button (shown while ticked) copies it again — used when the prompt was too long for the link and had to be copied as text first. If the device can't copy images, the status line says to attach it from the record's photos. Reusable loaders: `askAiRelatedRecords(targetType, targetId)` / `askAiRelatedSections()`. The Bucket List's Ask AI button uses the same dialog.

### Weeds (`weeds.js`)
Weeds are tracked by type (not by zone instance). Each weed type stores its treatment and zone assignments.

**Firestore**: `weeds` — `name`, `treatmentMethod`, `applicationTiming`, `notes`, `zoneIds[]`, `profilePhotoData?`, `createdAt`

**Routes**: `#weeds` (list), `#weed/{id}` (detail)

**Zone assignment**: Checkbox modal showing all zones with indentation. A weed type can be assigned to multiple zones.

**LLM Identification** (if LLM configured):
- User takes/uploads a photo of the weed
- Before calling the LLM, all existing weeds (ID + name) are fetched and appended to the prompt
- LLM returns `existingWeedId` in the JSON if the photo matches an existing weed in the collection
- **Duplicate detection**: if `existingWeedId` is returned, a confirm dialog asks "Would you like to go to that weed?" — Yes navigates to `#weed/{id}`; No returns to `#weeds`. No new record is created.
- If no duplicate: result shown in a review modal (all fields editable)
- On save: creates weed record + a Fact (reference URL) + saves photo(s)
- If LLM cannot identify: shows "Could Not Identify" modal — user can still save manually
- Duplicate check applies to both the normal flow and the "show response" review modal path

**[Shared]**: Facts, Problems, Quick Task List, Activities, Photos, Calendar Events

**🤖 Ask AI** (header button, `askAiWeedPrompt` in `js/askai.js`): the shared Ask AI dialog with a prompt to talk about this weed: name, treatment method and timing, saved identification notes and link, notes, the zones it grows in (full paths), the user's home and today's date, and related records (logged treatments with products, facts, problems, calendar, photo count). It asks the AI to confirm the identification and look-alikes, judge the treatment and timing for the location and season (including the next window and pre-emergent timing), cover prevention and safety, then wait for questions.

### Chemicals / Products (`chemicals.js`)
A shared inventory of all chemicals, fertilizers, herbicides, and products used in the yard.

**Firestore**: `chemicals` — `name`, `notes`, `createdAt`

**Routes**: `#chemicals` (list), `#chemical/{id}` (detail)

**Used by**: Activities and Saved Actions link to chemicals via `chemicalIds[]` array. Multiple chemicals can be linked to a single activity.

**[Shared]**: Facts (URL values clickable as links), Photos

**🤖 Ask AI** (header button, `askAiChemicalPrompt` in `js/askai.js`): the shared Ask AI dialog with a prompt to talk about this product: name and notes, every activity that used it (newest first, up to 60, with what it was applied to — plant common name, zone, weed, etc. — and notes), saved actions that use it, facts, and photo count. It asks the AI to identify the active ingredient and use, compare the logged frequency and timing with typical label limits (reminding the user to follow the actual label), and cover safety and storage, then wait for questions.

### Activities & Saved Actions (`activities.js`)
See [Shared: Activities](#activities) for the full description. Nuances in the Yard context:
- Activities can target zones, plants, or weeds (`targetType` = `zone`/`plant`/`weed`)
- Multi-chemical selection: checklist of all chemicals, any number can be linked
- Saved Actions: reusable templates to pre-fill activity description + chemical selection

### Yard "More" Section (`#home`)
The yard main page has a **More** section below the zone list containing three panel cards:
- **Open Problems** — shows count of open problems across zones, plants, and weeds; clicking navigates to `#yard-problems`
- **All Quick Tasks** — shows count of all quick tasks across zones, plants, and weeds; clicking navigates to `#yard-projects`
- **Checklists** — shows count of active (incomplete) checklist runs whose `targetType` is `yard` or `zone`; clicking navigates to `#checklists/yard`

### Yard Problems Page (`projects.js`)
**Route**: `#yard-problems`

Lists all open problems (`status === 'open'`) across zones, plants, and weeds. Each card shows the problem description and a location label (for plants: "Zone › Plant Name"; for zones/weeds: the entity name). Clicking navigates to the owning entity's detail page.

**Breadcrumb**: Yard › Open Problems
**"Yard" breadcrumb link**: navigates to `#zones` (the yard zones list page), not `#home`/`#main`

### Yard Quick Tasks Page (`projects.js`)
**Route**: `#yard-projects`

Lists all quick tasks whose `targetType` is `zone`, `plant`, or `weed`. Each card is expandable and shows its title, target entity, and checklist.

**Breadcrumb**: Yard › All Quick Tasks
**"Yard" breadcrumb link**: navigates to `#zones` (the yard zones list page), not `#home`/`#main`

### Activity Reports (`activityreport.js`)
- **Route**: `#activityreport`
- Filter activities by date range, grouped by type and target entity
- Summary view of what was done and when across the entire yard

### Bulk Activity (`bulkactivity.js`)
- **Route**: `#bulkactivity`
- Log the same activity to multiple zones or plants in one action
- Avoids repetitive data entry for tasks done across many locations (e.g., "Watered everything")

---

## Part 3: House

**Plan document**: `HousePlan.md`

The House section tracks the interior of the home using a 4-level hierarchy: Floor → Room → Thing → Sub-Thing → Item.

**House page (`#house`)** shows: summary stats bar (upcoming calendar events only), **Open Problems** single panel card (shows count; clicking navigates to `#house-problems`), **All Quick Tasks** panel card, Floors section (clickable cards), a **More** section with a dynamic **Checklists** card (count of active runs for house/floor/room; navigates to `#checklists/house`) followed by static icon cards for Garage (`#garage`), Vehicles (`#vehicles`), and Collections (`#collections`), an Upcoming calendar rollup, and a Breaker Panels section. Garage, Vehicles, and Collections are no longer on the main landing page — they live under House → More. Room count removed from stats bar (visible per-floor already). The **events stat chip** (e.g. "1 upcoming calendar event") is a clickable link to `#house-calendar-events`.

**House Quick Tasks page (`#house-projects`)**: Lists all quick tasks from floors, rooms, and things. Each card shows the task title and location path. Clicking navigates to the owning entity. Breadcrumb: House › All Quick Tasks.

**House Problems page (`#house-problems`)**: Lists all open problems from floors, rooms, and things. Each card shows the problem description and a location path (Floor › Room › Thing). Clicking a card navigates to the owning entity. Breadcrumb: House › Open Problems.

**House Calendar Events page (`#house-calendar-events`)**: Lists all calendar events tied to house entities (floor, room, thing, subthing, item). Shows the next 3 months of occurrences plus any overdue uncompleted one-time events, sorted chronologically. Each event renders as a full calendar event card (Edit, Complete, Delete buttons). Reached by clicking the events stat chip on the house home page.

### Floors (`house.js`)
The top level of the house hierarchy.

**Firestore**: `floors` — `name`, `floorNumber`, `createdAt`

**Routes**: `#house` (floor list), `#floor/{id}` (floor detail)

**[Shared]**: Facts, Problems (roll-up from rooms/things/sub-things), Quick Task List (roll-up), Activities, Photos, Calendar Events

**Floor detail page layout**: All sections are collapsible accordions (`.detail-acc`). Rooms and Calendar Events are expanded by default; all others start collapsed. Each accordion header shows an item count badge (e.g. "Photos (3)") that populates after the section loads. `toggleDetailAcc(id)` in `app.js` handles expand/collapse. `_setDetailAccCount(countId, containerId)` in `house.js` updates the badge. This accordion pattern (`detail-acc`) is reusable across other entity detail pages.

### Rooms (`house.js`)
Each room belongs to one floor.

**Firestore**: `rooms` — `name`, `floorId`, `sortOrder`, `createdAt`

**Routes**: `#room/{id}` (room detail)

**Floor plan linkage**: Each room can be drawn as a polygon on the floor plan. The shape links back to the room record — clicking the shape navigates to the room detail page. Dimensions (e.g., "12 × 14 ft · 168 sq ft") are calculated from the polygon.

**Stairs**: A special room type marked as connecting two floors. Appears with a hatch pattern on the floor plan.

**Detail page layout**: All sections are collapsible accordions (`.detail-acc`), all collapsed by default. Item count badge shown in each header. Sections: Things, Problems/Concerns, Facts, Quick Task List, Calendar Events, Activity History, Photos, Floor Plan.

**[Shared]**: Facts, Problems (roll-up from things/sub-things), Quick Task List (roll-up), Activities, Photos, Calendar Events

### Things (`house.js`)
Items of significance in a room — furniture, appliances, fixtures.

**Firestore**: `things` — `name`, `category`, `roomId`, `description`, `worth`, `notes`, `beneficiaryContactId?`, `profilePhotoData?`, `createdAt`

**Routes**: `#thing/{id}` (detail)

**Categories**: Furniture, Appliance, Ceiling Fan, Ceiling Light, Electronics, Other. Category badges are color-coded and shown on the list card.

**Thumbnails**: `profilePhotoData` stored on the document; shown as a small image on the list card. Auto-set from the first photo added (LLM or manual). Can be overridden via "Use as Profile" button in the photo gallery.

**Detail page layout**: All sections are collapsible accordions (`.detail-acc`), all collapsed by default. Item count badge shown in each header. Sections: Sub-Things, Problems/Concerns, Facts, Quick Task List, Calendar Events, Activity History, Photos.

**[Shared]**: Facts, Problems, Quick Task List, Activities, Photos, Calendar Events

**🤖 Ask AI** (header button, `askAiForKind` in `js/askai.js`, wired by a shared click handler on any `.ask-ai-btn[data-askai]`): opens the shared Ask AI dialog (see Plants) with a prompt saying the user wants to talk about this item and ask questions, followed by its recorded fields (name, category, description, value, notes, tags, plus any other simple field such as a model number; internal links, images and bookkeeping are left out), where it is (walked up the hierarchy, e.g. "House > 1st Floor > Office > Desk"), what is inside it (child sub-things/items), its beneficiary if set, the user's home and today's date, and every related record (facts, problems, tasks, calendar, activity history, photo count). It asks the AI to identify the make/model if the notes give one and cover specs, maintenance, common problems, lifespan and whether the recorded value is reasonable, then wait for questions. Also on Sub-Things, Items, and garage and structure things/sub-things.

### Sub-Things (`house.js`)
Sub-items within a Thing — drawers in a dresser, shelves in a bookcase, compartments in a cabinet.

**Firestore**: `subThings` — `name`, `thingId`, `description`, `worth`, `notes`, `tags[]`, `beneficiaryContactId?`, `profilePhotoData?`, `createdAt`

**Routes**: `#subthing/{id}` (detail)

**Tags**: Optional free-form tags for grouping/filtering (e.g., "seasonal", "office supplies").

**Thumbnails**: Same pattern as Things — auto-set on first photo, overridable.

**Detail page layout**: All sections are collapsible accordions (`.detail-acc`), all collapsed by default. Item count badge shown in each header. Sections: Items, Problems/Concerns, Facts, Quick Task List, Calendar Events, Activity History, Photos.

**[Shared]**: Facts, Problems, Quick Task List, Activities, Photos, Calendar Events

### Items (`house.js`, `SubThingItems.md`)
The deepest level — individual items inside a Sub-Thing.

**Firestore**: `subThingItems` — `name`, `subThingId`, `description`, `worth`, `notes`, `tags[]`, `beneficiaryContactId?`, `profilePhotoData?`, `createdAt`

**Routes**: `#item/{id}` (detail)

**Thumbnails**: Same pattern as Things — auto-set on first photo, overridable.

**Detail page layout**: All sections are collapsible accordions (`.detail-acc`), all collapsed by default. Item count badge shown in each header. Sections: Problems/Concerns, Facts, Quick Task List, Calendar Events, Activity History, Photos.

**[Shared]**: Facts, Problems, Quick Task List, Activities, Photos, Calendar Events

### Who Gets What (`beneficiaries.js`)
Tracks beneficiary assignments across Things, Sub-Things, Items, Garage Things/Sub-Things, Structure Things/Sub-Things, Collections, and Collection Items.

**Field**: `beneficiaryContactId?` — optional reference to a `people` doc (Contacts). Stored directly on each entity document.

**Inheritance**: If an entity has no `beneficiaryContactId`, it inherits from its nearest ancestor that does. For example, a SubThing with no beneficiary set will display the Thing's beneficiary. A CollectionItem inherits from its Collection. Inheritance is computed in-memory during render — no extra Firestore reads.

**Display on detail pages**: A yellow "Goes to" row appears below the entity header. Shows the contact name as a link to their detail page. If inherited, shows "(inherited from [Parent Name])". If no beneficiary is set anywhere in the chain, the row is hidden.

**Editing**: The "Goes to (if I die)" contact picker appears in each entity's add/edit modal. Uses `buildContactPicker` from `contacts.js`. Supports search by name. Clear the field to remove the direct assignment (inheritance from parent still applies).

**Summary page** (`#beneficiaries`): Accessible from the House "More" section as "Who Gets What". The person dropdown is pre-populated with only people who have at least one direct assignment — no guessing needed. Select a specific person or "All People" to see everyone grouped by person. Results are single-line rows showing item name · path · direct/inherited badge. A "Show inherited" checkbox (default off) toggles display of inherited items. A "Print / PDF" button calls `window.print()` — the browser's print dialog allows saving as PDF. Single-person printouts include an "Items for: [Name]" heading. All-People printouts insert a page break between each person so each prints on their own page.

### LLM Photo Identification (House)
Things, Sub-Things, and Items can all be added via `+Photo` button:
- Opens photo staging modal
- Photo sent to LLM with a "identify this household item" prompt
- LLM returns name, description, estimated value
- Item saved immediately with photo and thumbnail auto-set
- If LLM cannot identify name: shows alert (item not saved)

### Floor Plan (`floorplan.js`)
An interactive SVG drawing tool for each floor. Accessed via `#floorplan/{floorId}`.

#### View / Edit Mode

The floor plan editor opens in **View mode** by default whenever an existing plan is loaded:
- **View mode**: all items are clickable and selectable regardless of the active layer mode (Layout / Electrical / Plumbing); dragging is disabled in all modes; the toolbar (Row 2) is hidden; the Dimensions button is hidden; the props bar shows "View Room" / "View Marker" buttons (modal opens with all inputs disabled and Save hidden); Delete button in props bar is hidden; keyboard Delete/Backspace and Ctrl+S are no-ops. Windows turn amber when selected (matching doors and other items).
- **Wall-plate slot focus**: clicking on a multi-slot wall plate highlights the specific slot that was clicked (amber tint) and shows "Slot 2/3 · Dimmer · Controls: Living Room Ceiling" in the props bar. Clicking a different slot on the same plate updates the focus. Clicking the same slot twice clears slot focus (keeps plate selected). Works in both view and edit modes. Single-slot plates show no slot breakdown.
- **Edit mode**: full editing — dragging, adding items, saving, deleting — exactly as before.
- The header shows an **Edit** button in view mode; clicking it switches to edit mode and shows the **Save** button.
- If **no plan exists yet**, the page opens directly in edit mode (nothing to protect) and the floor detail page shows **"Add Floor Plan"** instead of "View Floor Plan".
- On the floor detail page the button reads **"View Floor Plan"** when a plan exists, **"Add Floor Plan"** when it does not.

**Firestore**: `userCol('floorPlans').doc(floorId)` — same document ID as the parent floor. Fields: `widthFt`, `heightFt`, `rooms[]`, `doors[]`, `windows[]`, `plumbing[]`, `ceilingFixtures[]`, `recessedLights[]`, `wallPlates[]`, `fixtures[]`, `plumbingEndpoints[]`, `updatedAt`

---

#### Data Model — ID Relationships (critical)

Every fp room shape has **two** ID fields:
- `shape.id` — internal shape ID generated by `fpGenId()` (e.g. `"fp_r_abc123"`)
- `shape.roomId` — Firestore `rooms` document ID (the linked room record)

All other items (doors, windows, fixtures, etc.) store:
- `item.roomId = fpRoomShape.id` (the **shape** ID, NOT the Firestore room ID)
- `item.id` — unique ID for the item itself (used as `targetId` in cross-entity queries)

**Translation pattern** (used throughout `house.js` and `floorplanitem.js`):
- Room page → item: find shape where `shape.roomId === firestoreRoomId` → use `shape.id` → filter items by `item.roomId === shape.id`
- Item page → room: find shape where `shape.id === item.roomId` → use `shape.roomId` as Firestore room ID

**Item types and their `fpPlan` arrays**:

| `itemType` (URL/targetType) | `fpPlan` array | Notes |
|---|---|---|
| `door` | `doors[]` | has `subtype`, `width`, `inseamWidth`, `segmentIndex`, `position`, `swingInward`, `swingLeft`, `name` |
| `window` | `windows[]` | has `width`, `inseamWidth`, `segmentIndex`, `position`, `name` |
| `ceiling` | `ceilingFixtures[]` | has `subtype`, `x`, `y`, `name` |
| `recessedLight` | `recessedLights[]` | has `x`, `y`, `label`, `notes`, `name` |
| `wallplate` | `wallPlates[]` | has `slots[]`, `segmentIndex`, `position`, `targetIds[]`, `notes`, `name` |
| `fixture` | `fixtures[]` | has `fixtureType` (`toilet`/`sink`/`tub`), `orientation` (0–3), `x`, `y`, `name` |
| `plumbingEndpoint` | `plumbingEndpoints[]` | has `endpointType` (`spigot`/`stubout`), `subtype` (cold/hot/both), `x`, `y`, `name` |
| `plumbing` | `plumbing[]` | legacy generic plumbing markers |

`planId` in routes = `floorId` (the floors Firestore doc ID = floorPlans doc ID).

---

#### Canvas Features

- SVG-based canvas with optional grid overlay
- Snap-to-grid in 0.25 ft (3-inch) increments; grid displays 4 tiers: 5ft dark, 1ft medium, 0.5ft light, 0.25ft very faint
- **Coords bar**: always visible above canvas — shows live position + segment info during draw/drag/edit; blank when idle
- SVG cursor label also shows position + segment length near the cursor
- Rectilinear room polygons (all 90° angles; L/T/U shapes supported)
- **Room link modal**: fresh Firestore query on open; unplaced rooms listed first; "Create new room" option; new-name field only shown when "Create new" is selected
- **Re-linking an existing shape**: Edit Room modal has a **Linked Room** dropdown below the label field — fresh Firestore query on open, listing rooms on the floor not already used by another shape plus this shape's current room (so it isn't excluded from its own list) and a "— No linked room —" option to unlink entirely. Changing it and saving updates `shape.roomId`. The shape's `label` (display text) is independent and is not changed by re-linking.
- **Dimensions auto-save**: confirming the Dimensions modal immediately saves to Firestore
- Stairs shown with hatch pattern and label; connects-to floor shown in label

---

#### Item Placement and Auto-naming

Every item type has a default name assigned on placement. If the same default name already exists in the room, a suffix is appended ("Door", "Door 2", etc.):

| Type | Default name |
|---|---|
| Door (single) | "Door" |
| Door (french) | "French Door" |
| Door (sliding) | "Sliding Door" |
| Door (pocket) | "Pocket Door" |
| Window | "Window" |
| Toilet | "Toilet" |
| Sink | "Sink" |
| Tub/Shower | "Tub", "Shower", or "Tub/Shower" |
| Ceiling fixture | "Ceiling Fixture" |
| Recessed light | "Recessed Light" |
| Wall plate | "Plate" |
| Spigot | "Spigot" |
| Stub-out | "Stub-out" |

Items without a `name` field (placed before naming was added) fall back to the type label in all display contexts — never shown as blank.

---

#### Door Subtypes

Door `subtype` controls rendering:
- **`single`** (default): swing arc + hinge dot + jamb ticks; swing direction (inward/outward left/right) controls arc side
- **`french`**: center divider post; two short perpendicular panel indicators (≈10 inch) projecting inward or outward; dashed connecting line between tips; hinge dots at each end; "FR" label. **No arc** (arc was removed because arc radius < chord caused SVG to render a large incorrect arc)
- **`sliding`**: two overlapping offset panel rects side-by-side; no arc; "SL" label
- **`pocket`**: dashed rect inset into wall (pocket cavity); solid panel line; "PK" label

Door edit modal shows swing controls that vary by subtype:
- `single` / `pocket`: single swing-direction select (inward-left / inward-right / outward-left / outward-right)
- `french`: separate inward/outward select only (no left/right)
- `sliding`: swing group hidden (no swing for sliding doors)

---

#### Ceiling Fixture Subtypes

`subtype` controls symbol:
- `fan`: 4-blade fan wheel
- `fan-light`: fan wheel + small filled circle at center
- `drop-light`: circle with center dot (pendant)
- `chandelier`: circle + 4 arms with dots at tips
- `flush-mount`: concentric filled rings
- `solar`: 6-ray sun symbol + filled center circle — for solar lights on outdoor/yard floor plans
- `generic`: 8-ray starburst + bulb (default fallback)

Backward compat: `category === 'ceiling-fan'` maps to subtype `fan`.

---

#### Layout Fixtures (Toilet / Sink / Tub/Shower)

Placed via 🛁 **Fixtures flyout** in Layout mode Row 2. Click inside a room to drop immediately (no modal).

- `fixtureType`: `toilet` | `sink` | `tub`
- `orientation`: 0 = north, 1 = east, 2 = south, 3 = west (rotated 90° clockwise per step)
- Rotate button (⟳) in Row 3 cycles orientation 0→1→2→3→0 with silent-save
- Draggable in Layout/Select mode; Edit Marker opens modal with name/orientation/notes/delete
- Toilet: rounded rect (tank, against wall) + oval (bowl, into room)
- Sink: rectangle with circle (drain) inside
- Tub/Shower: tub = rect + inner oval; shower = rect with diagonal cross-hatch; combo = tub render + shower-head dot

---

#### Plumbing Endpoints

Placed in Plumbing mode. Click inside a room to drop (no modal for spigot; modal for stub-out).

- **Spigot** (`endpointType: 'spigot'`): blue circle with nozzle stub and "SP" label
- **Stub-out** (`endpointType: 'stubout'`): circle with letter — "C" (cold, blue), "H" (hot, red), "C/H" (both, purple)
- **Sprinkler head** (`endpointType: 'sprinkler'`): blue circle with spray arc above and "SPR" label — for outdoor/yard floor plans
- Draggable in Plumbing/Select mode; Edit Marker opens modal with name/subtype/notes/delete

---

#### Wall Plates

🔌 Plate tool in Electrical mode. Placed on room walls.

- 1–4 slots per plate; each slot: `type` (switch/outlet) + `subtype` (single-pole/3-way/dimmer/smart for switches; standard/GFCI/220V/USB for outlets)
- Plate width scales with slot count (14px per slot + padding); per-slot symbols and vertical dividers rendered
- Selected: orange stroke + light yellow fill
- Edit Marker modal: slot rows with add/remove (max 4), type/subtype pickers, controls field, breaker link, position-from-wall, notes, save/cancel/delete
- `targetIds[]`: list of ceiling fixture and recessed light IDs this plate controls (same-room wiring)

**External switch slots** — per slot, a switch can be marked "External" to document it controls items outside the current room:
- Checkbox "External (controls items outside this room)" on each switch slot
- When checked, an **External Targets** sub-section appears with target chips and an **Add External Target** button
- **Add External Target** opens a picker: Floor → Room → Item (any floor plan item in any room on any floor, including the Outside floor)
- Target name defaults to the item's display name; editable before saving
- Saved targets shown as removable chips (name + room/floor location)
- Slot symbol renders with `*` appended when external (e.g. S→S\*, 3S→3S\*, D→D\*)
- `slot.external: true` + `slot.externalTargets: [{id, name, floorId, floorName, roomId, roomName, planId, fpItemId}]` stored in Firestore inside the wall plate array

---

#### Recessed Lights

◎ Recessed tool in Electrical mode. Click inside room to drop immediately (no modal).

- Outer circle r=9px white fill, inner circle r=5px light grey
- Drag to reposition; Edit Marker for label/notes; supports Facts/Problems/Activities via `targetType: 'recessedLight'`

---

#### 3-Row Toolbar

**Row 1 — Mode bar** (dark navy): `Layout` | `Electrical` | `Plumbing` — exactly one active; Layout is default. Switching modes: clears selection, resets to Select tool, exits drawing/target-edit.

**Row 2 — Tool bar** (shows by active mode):
- Layout: Select, Room, Type (📐), Door, Window, Fixtures flyout (Toilet/Sink/Tub)
- Electrical: Select, Plate, Ceiling, Recessed, Dim toggle (checkbox)
- Plumbing: Select, Spigot, Stub-out, Dim toggle (checkbox)

**Row 3 — Properties bar** (amber tint): appears when any item is selected in Select mode.
- Shows item type label
- In **edit mode** for non-room items: **Edit Marker**, **Remove**, **Details →** (navigates to `#floorplanitem/{planId}/{itemType}/{itemId}`)
- In **view mode** for non-room items: **View Marker** (opens modal read-only), **Details →** only — Remove is hidden
- **Rotate** (⟳) button: fixtures only; edit mode only; cycles orientation
- **Edit Targets** button: wall plates in Electrical mode only; edit mode only; enters target-selection mode
- For rooms in edit mode: **Edit Room** button (no Remove, no Details); in view mode: **View Room**
- **Goto Room** button: rooms only, in both edit and view mode; shown only when the shape is linked to a Room record (`shape.roomId` set) — hidden for unlinked shapes. Auto-saves pending changes (if `fpDirty`) then navigates directly to `#room/{roomId}`, no confirmation prompt (unlike the double-click-to-navigate gesture on the shape itself, which still confirms first)

Layout items (rooms, doors, windows, fixtures) can only be interacted with in Layout mode. Electrical items only in Electrical mode. Plumbing items only in Plumbing mode.

---

#### Electrical Overlay

- **Dim toggle**: when checked (default), structural SVG group renders at 25% opacity
- **Wiring lines**: when a wall plate is selected, dashed colored lines draw from plate to each target fixture (blue/red/purple/cyan per slot)
- **Edit Targets**: Row 3 "Edit Targets" → target-selection mode; linked fixtures shown with amber ring + warm fill + center dot; available fixtures shown with dashed teal ring; click to toggle; Done/Escape exits and saves silently
- **3-way auto-detection**: two or more plates sharing the same target → both plates show a purple "3-way" badge (Electrical mode only)

---

#### Drag and Drop Behavior

- **Room drag**: moves entire polygon + all floating items in the room (ceiling fixtures, recessed lights, fixtures, plumbing, plumbingEndpoints). Wall-attached items (doors, windows, wall plates) move automatically since they use `segmentIndex + position` relative to the wall
- **Door / window drag**: slides along the item's current wall segment. **0.3 ft minimum movement threshold** before drag starts — prevents a tap-to-select from nudging the item (same guard as room drag's 0.15 ft threshold)
- **Ceiling fixture, recessed light, fixture, plumbing endpoint drag**: free-form reposition anywhere inside the room
- **Tap (no drag)**: selects the item without moving it; `fpSelectMarker` is called only if no drag occurred
- **Auto-select on add**: after placing any new item, tool auto-switches to Select and the new item is pre-selected
- **Silent-save on drag**: all drags call `fpSilentSave()` on mouseup — position persists without pressing Save

---

#### Drawing Modes

**Free Draw**: click corners; Enter key places a corner without an exact click; close-shape hit radius 20px.

**Type Numbers** (📐 Type): click canvas to set anchor → type command string (e.g. `14, R, 21, R, 14`) → live SVG preview → Save Room. Direction tokens: R/L/U/D. Status badge shows if shape closes cleanly.

---

#### Zoom

- Slider (25%–800%); mouse wheel; two-finger pinch (all centered on focal point)
- Double-click zoom label → reset to 100%
- Resets to 100% (fit-to-width) on every plan load

#### Pan

- **Mouse**: click-and-drag on empty canvas (background or grid, not a room/handle/marker) pans the view; holding **Space** pans by dragging from anywhere, including on top of rooms
- **Touch**: one-finger drag on empty canvas pans; two-finger pinch still zooms
- A drag beyond a small movement threshold suppresses the click that would otherwise follow (so panning doesn't also deselect or start drawing a room)
- Lets you reach any part of the floor plan after zooming in, regardless of where the viewport currently sits

---

#### Corner Editing

**Click a corner handle**: highlights the two adjacent wall segments (cyan/orange) and shows a read-only readout in the coords bar — corner number (1-based, matches point order in the room's `points` array) plus both segment lengths. Persists until the room is deselected, a different corner is clicked, or the tool is switched away from Select — not just while the mouse button is held down.

**Drag**: drag a corner handle dot; coords bar keeps showing the corner number and live cyan/orange wall lengths for the two adjacent segments while dragging.

**Double-click**: inline edit mode — two number inputs (cyan/orange) for the adjacent wall lengths, labeled with the corner number; Enter/Escape exits back to the read-only readout for that corner.

### Floor Plan Item Detail (`floorplanitem.js`)
A detail page for any individual floor plan object (door, window, fixture, recessed light, etc.).

**Route**: `#floorplanitem/{planId}/{itemType}/{itemId}`
- `planId` = Firestore `floorPlans` doc ID (same as the floor's Firestore ID)
- `itemType` = one of: `door`, `window`, `ceiling`, `recessedLight`, `wallplate`, `fixture`, `plumbingEndpoint`, `plumbing`
- `itemId` = the item's `id` field within the plan array

**Features**:
- Page header shows item display name (falls back to type label if no name set) with a **Rename** button
- Inline name-edit row (hidden until Rename clicked): text input + Save/Cancel; saves by updating the relevant array in the `floorPlans` doc
- Meta line: type badge (human-readable, e.g. "Ceiling Fan", "Pocket Door", "Tub/Shower") + room link + "Floor Plan" link
- Breadcrumb: House › Floor Name › Room Name › Item Name
- **Cross-entity sections**: Problems/Concerns, Facts, Quick Task List, Activity History, Photos — all wired via `targetType = itemType`, `targetId = itemId` using the existing cross-entity helpers
- Entry point from floor plan canvas: **"Details →"** button in the Row 3 Properties bar appears for all non-room selected items

**"Items in this Room" section on Room detail page**:
- Appears at the bottom of the room detail page (`page-room`)
- Loads `floorPlans` doc for the room's floor; collects all items across all arrays where `item.roomId === room.id`
- Grouped by: **Layout** (doors, windows, fixtures), **Electrical** (ceilingFixtures, recessedLights, wallPlates), **Plumbing** (plumbingEndpoints, plumbing)
- Each row shows: type icon + type label + item display name + "Details →" link to `#floorplanitem/{planId}/{itemType}/{itemId}`
- Empty state shown if no floor plan exists or room has no items

**Floor Plan Item Rollup — Open Concerns and Active Projects (Phase 4)**:
- Rendered by `loadFpItemRollup()` (room/floor scope) and `loadFpItemRollupForHouse()` (house scope) in `house.js`
- **Room detail page** (`page-room`): "Open Concerns — Items in this Room" + "Active Quick Tasks — Items in this Room"
- **Floor detail page** (`page-floor`): "Open Concerns — Items on this Floor" + "Active Quick Tasks — Items on this Floor" — appears below the floor plan thumbnail
- **House detail page** (`page-house`): "Open Concerns — Whole House" + "Active Quick Tasks — Whole House" — appears after the Projects panel
- Each section is **collapsed by default**; click header to expand. Section only renders if count > 0.
- Header shows a blue count badge; arrow rotates 90° when expanded.
- Expanded view: rows with type icon + item display name + concern/project title + "Details →" link to `#floorplanitem/{planId}/{itemType}/{itemId}`
- Data: queries `problems` where `targetType in FP_ITEM_TYPES` and `status == 'open'`; queries `projects` where `targetType in FP_ITEM_TYPES` then filters `status !== 'complete'` in-memory
- Room scope uses `shape.roomId === room.id` to find the fp shape, then filters items by `item.roomId === shape.id`
- House scope loads all floor plan docs in parallel via `Promise.all`

**Electrical Controls — Reverse Lookup (room detail page only)**:
- Section appears on `page-room` below the rollup, rendered by `loadRoomElectricalControls(roomId)` in `house.js`
- Scans all `floorPlans` docs; for each wall plate slot where `slot.external === true`, checks if any `slot.externalTargets[].roomId` matches the current room
- If matches found, renders an "⚡ Electrical Controls" section listing each target (name, location) and the controlling wall plate (floor plan link)
- Useful on "Outside" floor rooms (e.g. "Firepit Area") — shows which indoor switch controls the flood light or solar light placed there
- No dedicated Firestore collection; scan is O(floors × plates) which is acceptably small for a home

### Breaker Panel (`house.js`)
Tracks the electrical breaker panel as a grid of slots.

**Firestore**: `breakers` — per-slot records with `slotNumber`, `label`, `amperage`, `type`, `status`, `notes`

**UI**: Visual grid matching the physical panel layout; color-coded by status; add/edit each slot's label and details.

---

## Part 4: Garage

**Plan document**: `Garage.md`

The Garage section mirrors the House section structure but is separate. It pre-seeds two default garage rooms ("Garage" and "Attic") on first visit.

**Firestore collections**: `garageRooms`, `garageThings`, `garageSubThings`

**Routes**: `#garage` (room list), `#garageroom/{id}`, `#garagething/{id}`, `#garagesubthing/{id}`

**Features**: Same as House — Things, Sub-Things, and their cross-entity sections (Facts, Problems, Quick Task List, Activities, Photos, Calendar Events). LLM photo identification also available. Garage things and sub-things have the **🤖 Ask AI** button (see Things).

**Detail page layouts**: All three detail pages (garage room, garage thing, garage subthing) use collapsible `.detail-acc` accordions, all collapsed by default with item count badges. Garage room sections: Photos, Things, Activity History, Calendar Events, Problems/Concerns, Facts, Quick Task List. Thing and sub-thing pages follow the same pattern.

---

## Part 5: Structures

**Plan document**: `YardStructures.md`

Outdoor structures separate from the main house — sheds, decks, pergolas, gazebos, pools, etc.

**Firestore collections**: `structures`, `structureThings`, `structureSubThings`

**Routes**: `#structures` (list), `#structure/{id}`, `#structurething/{id}`, `#structuresubthing/{id}`

**Features**: Full feature set — Facts, Problems (roll-up), Quick Task List (roll-up), Activities, Photos, Calendar Events. Same hierarchy as House but without floor plans or breaker panels. Structure things and sub-things have the **🤖 Ask AI** button (see Things).

**Detail page layouts**: All three detail pages (structure, structure-thing, structure-subthing) use collapsible `.detail-acc` accordions, all collapsed by default with item count badges. Structure page sections: Photos, Things (hidden unless `isStorage=true`), Activity History, Calendar Events, Problems/Concerns, Facts, Quick Task List. Thing and Sub-thing pages follow the same pattern.

---

## Part 6: Vehicles

**Plan document**: `Vehicles.md`

Tracks vehicles with maintenance history, mileage, and documentation.

**Firestore**: `vehicles` — `year`, `make`, `model`, `trim`, `color`, `vin`, `licensePlate`, `purchaseDate`, `purchasePrice`, `notes`, `archived`, `archivedAt`, `archivedReason`, `profilePhotoData?`, `createdAt`

**Routes**: `#vehicles` (list), `#vehicle/{id}` (detail)

**🤖 Ask AI** (header button, `askAiVehiclePrompt` in `js/askai.js`): the shared Ask AI dialog with a prompt saying the user wants to talk about this vehicle, followed by year/make/model/trim, color, VIN (the license plate is deliberately left out), purchase date and price, latest odometer reading, notes, any other simple fields, the mileage log (newest first, up to 30), the user's home and today's date, and all related records (service activities, problems, tasks, calendar, facts, photo count). It asks the AI to identify the exact version from the VIN, say which maintenance is likely due or overdue given the mileage and service history, and mention known problems or recalls, then wait for questions.

**Archival**: Vehicles can be marked as sold/gone with an optional reason. Archived vehicles move to a collapsed "Archived" section on the list — they are not deleted, so their full history is preserved.

**Mileage Log**:
- **Firestore**: `mileageLogs` — `vehicleId`, `date`, `mileage`, `notes`, `createdAt`
- Add odometer reading entries; displayed newest-first with delete buttons
- Can be logged via SecondBrain ("Add 35K miles to the truck")

**Detail page layout**: All sections are collapsible accordions (`.detail-acc`). Vehicle Info is expanded by default; all others start collapsed. Count badges populate after each section loads (Vehicle Info has no count — it's a form). Sections: Vehicle Info, Mileage Log, Photos, Activity History, Calendar Events, Problems/Concerns, Facts, Quick Task List.

**[Shared]**: Facts, Problems, Quick Task List, Activities, Photos, Calendar Events

---

## Part 7: Collections

**Plan document**: `Collections.md`

Tracks physical collectible inventories. Each collection is a named list with a type; each item within it has type-specific fields.

**Firestore**:
- `collections` — `name`, `type`, `label1/2/3` (generic custom labels), `beneficiaryContactId?`, `createdAt`
- `collectionItems` — `collectionId`, `name`, `typeData{}`, `acquiredDate`, `pricePaid`, `estimatedValue`, `notes`, `locationRef{}`, `profilePhotoData?`, `beneficiaryContactId?`, `createdAt`

**Routes**: `#collections` (list), `#collection/{id}` (collection detail), `#collectionitem/{id}` (item detail)

### Collection Types

| Type | Type-Specific Fields | Sort Order | Filter Field |
|------|---------------------|------------|--------------|
| Comics | series, issueNumber, variant, publisher, year, writer, artist, colorer | Sort dropdown (Name) → issue # | series |
| Records/Albums | format, artist, album, label, year | Sort dropdown (Name / Artist) → year | artist |
| Hats | style, color, brand, year | Name A-Z | name |
| Hat Pins | description | Name A-Z | name |
| Beanie Babies | style, year, hasTags | Name A-Z | name |
| Ceramic Stadiums | team, year | Name A-Z | name |
| Books & Magazines | type (Book/Magazine), author, publisher, year, isbn, issueDate | Sort dropdown (Name / Author) → year | title + author |
| Baseball Cards | brand, year, cardNumber, position, team, jerseyNumber (item name = player name; price paid, est. value, notes, photos are the shared item fields) | Sort dropdown (Player / Team / Year) → year, card #, name | player name + team |
| Generic | label1/2/3 values (custom labels per collection) | Name A-Z | name |

### Collection List Page
- Shows all collections as cards with item count + total estimated worth
- Add Collection button

### Collection Detail Page
- Item count + total estimated worth in header
- **Sort by** dropdown above the filter bar for Comics (Name), Records/Albums (Name, Artist), Books & Magazines (Name, Author) and Baseball Cards (Player, Team, Year); defaults to Name, resets on each visit. Ties break by issue # (Comics) or year (Records, Books), then name; blank numbers sort last. Other types have no dropdown and sort by name. Changing it re-sorts in place and keeps the current filter text.
- Client-side filter bar (search field pre-labeled by type, e.g., "Filter by series…")
- Item rows with: 48×48 thumbnail (if set), name, key field (author/artist/etc.), estimated value
- Add item (manual) and `+Photo` (LLM identification) buttons
- Baseball Cards `+Photo`: staging title is "Front first, then Add Another for back"; the prompt treats image 1 as the front and image 2 as the back of one card. Both are saved; the front becomes the thumbnail

### Collection Item Detail Page
- Full type-specific fields in an info card
- Acquired date, price paid, estimated value
- Location reference (free-text, e.g., "Shelf 3, Box B")
- Photos (gallery, with thumbnail support)

### Thumbnails
- `profilePhotoData` stored on each `collectionItems` document
- Auto-set from the first photo added (LLM or manual `+Photo`)
- Multiple photos: "⭐ Use as Thumbnail" button in the photo gallery
- Shown as 48×48 image in the item list row

### Sharing a Collection (SharedSpacesBuildPlan.md S5)

- **Where the data lives.** A collection is either private (`users/{uid}/collections`, `collectionItems`, `photos`) or inside a share (`shares/{shareId}/collections`, `collectionItems`, `photos`, same document IDs). `window.currentShareId` / `currentShareRole` (`owner` for private data and for the owner of a share, `edit`, `view`) / `currentShareData` tell `collCol(name)` (= `dataCol(name, currentShareId)`) and `photos.js` (`_pCol`, `_pStamp`, only for target types `collection`/`collectionitem`) which place to use. The context is set on every page load: `loadCollectionPage(id)` / `loadCollectionItemPage(id)` first call `shResolveCollectionContext` / `shResolveItemContext` (private first, then the shares I own, then shares shared with me; a share document carries `collectionId` for this), and the list page and card Edit buttons set it themselves. Rapid repeat loads of the same page are collapsed (`_collPageSeq`).
- **List page**: private + shared collections merged, sorted by name. Badge next to the type (left side): **Shared** (mine), **Can edit · from Name**, **View only · from Name**. View-only cards have no Edit button.
- **Detail page**: a line under the title with a **Private / Shared / Can edit / View only** badge, "With: Family (can edit), …" for the owner or "Shared by Name", and the **Share… / Sharing…** button (owner only). View-only hides **+ Add Item** and **+ Photo**.
- **Share dialog** (`shareDialogModal`): one row per group of the person (name, people count, Not shared / View only / Can edit). Share needs at least one group. **Moving** (`shShareCollection`): read the collection, its items and its photos (`collection` and `collectionitem` photos for those IDs only) → download `Bishop_Collection_Backup_<name>_<date>.json` → create the `shares/{id}` document on its own (`ownerUid, kind:'collection', title, collectionId, shareGroups, viewerUids, editorUids, names`) → copy everything in with the same IDs in size-aware batches (≤400 writes and ≈6 MB each; photos are Base64) → re-read and compare counts → delete the private originals. A failure before the delete removes the copy again and leaves the original untouched. For an already-shared collection the dialog edits `shareGroups` (flat lists recomputed; nothing moves).
- **Access follows groups**: `shRecomputeShares()` re-derives `viewerUids/editorUids/names` of every share the person owns after any group change (add/remove a member, delete a group, a disconnect). Edit beats view if a person is in two groups.
- **Roles in the screens**: editor/owner can add, change, delete items, photos, thumbnails. View hides add/edit/delete and photo buttons on the item page. Only the owner sees **Delete Collection** (deletes contents, then the share). Only the owner changes **Goes to** (editors' saves never send `beneficiaryContactId`) and **Location** (the button is hidden for editors; a location that is not in the viewer's own data shows "Private location").
- **Stamps**: writes in a share add `createdBy/createdAt/updatedBy/updatedAt` (`shMaybeStamp`, `_pStamp`); items moved in keep their own `createdAt` and get the owner as `createdBy` when missing.
- **Stop sharing (S6)**: the **Sharing…** dialog of an already-shared collection has a red **Stop sharing** button (owner only; confirm first). `shUnshareCollection`: read the share's collection, items and photos (including anything others added) → download the same kind of backup file → copy back to the owner's private area with the same IDs (stamps kept) → compare counts → delete the share's contents, then the share document. A failure before the delete removes the private copies again and leaves the share as it was. Afterwards the page reloads as **Private**; people who had access lose it at once.
- **View only** (S6): the photo viewer on the item page shows only **View** (no Use as Thumbnail, Edit Caption, Delete Photo), and the lightbox has no Crop (`_pCanEditPhoto`). The rules still refuse any write.
- **Who added/modified labels** (S6): when **Show who added/modified** is on, a grey line under the title of the collection page and the item page reads "Added by Name · date" (+ "· Changed by Name · date" if changed more than a minute later); "you" for your own entries. Only for things in a share (`shWhoLabelHere`).
- **Other screens (S7)**: **Search** (`search.js`) also searches collections and items from every collection share (mine and shared with me; `shSharedDocs`). **Who Gets What** (`beneficiaries.js`, 3 read sites) uses `shPrivateAndOwnedSnap`, so collections I shared still count as mine; collections shared with me never appear (their "Goes to" points at someone else's contacts). SecondBrain / Ask-AI do not read collections. **Backup** (`settings.js` `runBackup`): the Data file gets an extra top-level `sharedCollections` list (per share I own: share info, collection records, items) and the Photos file `sharedPhotos`; shares owned by others are not included. **Restore** (`runRestore`, after the normal collections): `shRestoreSharedCollections` writes those collections back as **private** collections unless a share of mine still holds that `collectionId` (then it is left alone); `shRestoreSharedPhotos` restores their photos only if the private collection exists and is not shared (so Data before Photos). Old restore code ignores the extra keys.

### Sharing the Yard — plumbing, core screens and other readers (SharedYardPlan.md Y1–Y4)
- The Yard will be one share (`kind: 'yard'`). Helpers in `sharing.js`: `yardCol(name)` (the active yard's collection), `yTargetCol(name, targetType)` (yard rows for targetType zone/plant/weed/chemical, otherwise the person's own), `yStamp`, `yCanEdit`, `yIsOwner`, `shResolveYard`/`yardReady` (run at sign-in), globals `window.yardShareId` / `yardRole` / `yardShareData`.
- Active yard = the person's own (private, or the share it moved into) unless they picked a yard shared with them; the choice is kept in `localStorage` (`bishopYardChoice`).
- Yard home has a hidden "Yard: …" picker (`#yardSwitcher`) that appears only when more than one yard can be opened; its title (`#yardHomeTitle`) names the yard.
- `_pCol` / `_pStamp` / `_pCanEditPhoto` (photos) also route zone/plant/weed/chemical photos to the active yard's share.
- No yard share exists yet, so nothing behaves differently; the Share button arrives in Y4.
- **Y2 — core yard screens use the helpers** : Zones, Plants, Weeds, Chemicals, Saved Actions and the Yard Map shapes (`gpsShapes`) read and write through `yardCol(name)`. Facts, problems, quick tasks, activities and photos go through `yTargetCol(name, targetType)`, so yard targets (zone/plant/weed/chemical) land in the active yard and everything else (House, Garage, places …) stays private. Facts and photos on a *problem* follow the problem (`window.yardProblemOpen`, set when its dialog opens).
- Writes into a share are auto-stamped (`createdBy/At`, `updatedBy/At`) by `yardCol`'s wrapper; private yards are untouched. Detail pages (zone, plant, weed, chemical) show the "Added by … / Changed by …" line under the title when **Show who added/modified** is on.
- Deep links (`#plant/id` …) call `yardEnsureFor`, which switches to whichever of the person's yards holds that ID.
- Yard home shows a banner: "Shared yard — you are the owner." / "Can edit · shared by X" / "View only · shared by X".
- **View only**: `yApplyViewOnlyMode()` hides add/edit/delete-style buttons (matched by their words) on the yard pages and disables checklist boxes. This only tidies screens; the security rules enforce it.
- `yNameCol(name)` looks up "whatever this is" by collection name; `yReadAll(name, build)` reads across all yards.
- **Y3 — everything else that reads or writes yard data** : bulk activity, completing a calendar event (its activity is written into the yard), the activity report, search, tags, journal day summaries, checklists' zone pickers, Ask AI and SecondBrain. Screens that look across everything (search, activity report, tags, journal, chemical usage, Ask AI chemical usage) use `yReadAll(name, build)` / `yGetAll`, which read the person's private area plus every yard they can open (`yPlaces()`), so a shared yard shows up in search and reports without switching. Screens that act on one thing (bulk activity, calendar completion, SecondBrain, Ask AI prompts) use the active yard (`yardCol` / `yTargetCol`). Calendar events themselves stay private.
- **Y4 — Share and Stop sharing.** Yard home has a **Share…** button (**Sharing…** once shared) under the title, visible only to the owner of the active yard. It opens the shared share dialog (`_shShowShareDialog`, `_shDlg.kind = 'yard'`): groups with Not shared / View only / Can edit, and **Stop sharing** for an existing share. `shShareYard(shareGroups)` reads the yard (`shReadYardBundle`: zones, plants, weeds, chemicals, savedActions, gpsShapes whole; activities, photos, problems, facts, projects only for zone/plant/weed/chemical targets plus facts/photos on yard problems), downloads `Bishop_Yard_Backup_….json`, creates `shares/{id}` (kind `yard`, title `Yard`) in its own write, copies everything with the same IDs in size-aware batches, checks the per-collection counts, then deletes the private originals; any failure removes the copy and leaves the yard untouched. `shUnshareYard(shareId)` is the reverse (backup, copy back, verify, remove the share). Changing groups only updates the share document (`shUpdateShareGroups`). One yard share per owner. After any change `_shRefreshYardAfterChange()` re-picks the active yard.
- Verified with two real accounts: an editor adds/deletes inside the shared yard (stamped), cannot edit the share document; a viewer is refused every write and sees no edit buttons; Stop sharing returns what the editor added to the owner.
- **Y5 — Backup / Restore.** `runBackup` adds `sharedYard` (Data file: every yard collection except photos, `shBackupSharedYard`) and `sharedYardPhotos` (Photos file, `shBackupSharedYardPhotos`) when my yard is shared; `runRestore` calls `shRestoreSharedYard` / `shRestoreSharedYardPhotos`, which bring it back as my private yard unless it is still shared (then left alone). A yard shared with me is not in my backup.

### Sharing the House — plumbing and house screens (SharedHousePlan.md H1–H5)
- The House will be one share (`kind: 'house'`). Helpers in `sharing.js`, parallel to the Yard's: `houseCol(name)` (stamped in a share), `hCanEdit`, `hIsOwner`, `shResolveHouse` / `houseReady` (run at sign-in), globals `window.houseShareId` / `houseRole` / `houseShareData`, `houseEnsureFor` (deep links), `hPlaces` / `hReadAll` (read across every house the person can open).
- House target types (`HOUSE_TARGET_TYPES`): floor, room, thing, subthing, item, and the floor-plan item types (door, window, ceiling, recessedLight, wallplate, fixture, plumbingEndpoint, plumbing, switch, outlet, breaker, panel). Whole house collections (`HOUSE_WHOLE_COLLECTIONS`): floors, rooms, things, subThings, subThingItems, floorPlans, breakerPanels.
- `yTargetCol(name, targetType)` now routes yard targets to the yard, house targets to the house, and everything else to the person's own area; `yNameCol` does the same for whole collections; the photo helpers (`_pShareId`, `_pCanEditPhoto`) know house targets. Facts/photos on a *problem* follow it (`window.houseProblemOpen`, set with `yardProblemOpen` when the dialog opens).
- House home: hidden "House:" picker (`#houseSwitcher`), role banner (`#houseRoleBanner`) and title (`#houseHomeTitle`), shown only when a house is shared. The view-only tidy-up (`yApplyViewOnlyMode`) also covers the house pages (`HOUSE_PAGE_IDS`).
- No house share exists yet, so nothing behaves differently.
- **H2 — House screens use the helpers**: `house.js`, the floor plan editor (`floorplan.js`) and item pages (`floorplanitem.js`), breaker panels and Move Thing (`moveThings.js`) read and write the house through `houseCol(name)`; photos, facts, problems, tasks and activities on house targets go through `yTargetCol`. The House roll-ups (open problems, quick tasks, floor-plan item rollups) read the house's problems/projects. Deep links (`#floor/…`, `#room/…`, `#thing/…`, `#subthing/…`, `#item/…`, `#panel/…`, `#floorplan/…`, `#floorplanitem/…`) first call `houseEnsureFor`, which switches to whichever house holds that ID. Floor, room, thing, sub-thing and item pages show "Added by …" via `hShowWho`.
- **"Goes to (if I die)" is private to the owner of a shared house.** For anyone else in a shared house (`hHideBeneficiary()`): the yellow "Goes to" row is hidden (`_hRenderBeneficiaryRow`), the picker is hidden in the Thing / Sub-Thing / Item dialogs (`hToggleBenePicker`), and saving never sends `beneficiaryContactId`, so an editor can never clear or change it. Dollar values stay visible.
- **Move Thing while the House is shared:** only destinations on the same side are offered (`_mvAllow`): House things move to House rooms/things, Garage and Structure things only to Garage/Structures, because one side is shared and the other private.
- **H3 — everything else that reads the house**: **Who Gets What** (`beneficiaries.js`) and a collection item's **Location** picker/display (`collections.js`) read the person's OWN house (`hOwnCol` / `hOwnNameCol`: private, or the share it moved into) whichever house is open, and the House home hides the **Who Gets What** card for anyone looking at someone else's house. **Checklists** (floor/room names), **SecondBrain** (its house context, `ADD_THING`, `MOVE_THING`), **Ask AI**, **journal** day summaries, **search** (`hReadAll` across every house the person can open) and the activity report (`yReadAll`/`yPlaces`, which now include house shares) all read through the helpers. SecondBrain refuses to move things between a shared House and the Garage/Structures. Ask AI leaves "Set aside for (beneficiary)" out of the prompt for a house someone else owns.
- **H4 — Share and Stop sharing the House.** House home has a **Share…** button (**Sharing…** once shared) under the title, visible only to the owner of the active house. It opens the same share dialog as the Yard (`shOpenHouseShareDialog`, `_shDlg.kind = 'house'`). The Yard and House share one engine: `_shSpace(key)` describes a space (whole collections, target types, delete order), `shReadSpaceBundle`, `shShareSpace` and `shUnshareSpace` do the move (backup file `Bishop_House_Backup_….json`, create `shares/{id}` with kind `house` in its own write, copy with the same IDs in size-aware batches, check per-collection counts, delete the originals, roll back on failure); `shShareYard` / `shShareHouse` / `shUnshareYard` / `shUnshareHouse` are thin entry points. The House moves floors, rooms, things, subThings, subThingItems, floorPlans, breakerPanels whole, and activities / photos / problems / facts / projects only for house target types, plus the facts/photos on house problems; Garage, Vehicle and Structure rows stay private. One house share per owner; `_shRefreshHouseAfterChange()` re-picks the active house after any change.
- Verified with two real accounts: an editor adds floors and edits things inside the shared house (stamped), cannot see or change "Goes to" (an editor's edit keeps it), cannot edit the share document, and a link to a thing switches to the right house; a viewer is refused every write and sees no edit buttons or floor-plan Edit; Stop sharing returns everything, including the editor's change, to the owner.
- **H5 — Backup / Restore.** `runBackup` adds `sharedHouse` (Data file: every house collection except photos) and `sharedHousePhotos` (Photos file) when my house is shared, next to `sharedYard` / `sharedYardPhotos`; `runRestore` calls `shRestoreSharedHouse` / `shRestoreSharedHousePhotos`, which bring it back as my private house unless it is still shared (then left alone). The Yard and House use the same generic functions (`shBackupSharedSpace`, `shRestoreSharedSpace`, …). A house shared with me is not in my backup.
- **C1 — Credentials** are shared one at a time (not as a whole space): see Part 8b, "Sharing individual credentials". They use audience shares (kind `credentials`), `shMoveCredential`, and the `sharedCredentials` backup key.
- **F1 — Keys for sharing sensitive info (plumbing only, no screen uses it yet).** `js/sharekeys.js`. Financial sensitive fields are locked with a passphrase key that belongs to one person, so sharing them uses two layers (plan: `SharedFinancialPlan.md` §3): the shared info is locked once with a random AES-GCM **data key**, and the data key is stored in an **envelope** per person with access. Each person has an RSA-OAEP key pair (`users/{uid}/legacyMeta/keys`: `publicKey` in the clear, `privateKeyEnc` locked with the same passphrase key as Legacy/Financial via `legacyEncrypt`, so the passphrase they already use opens it); the public key is published in `publicKeys/{uid}` so an owner can make an envelope for anyone without knowing their passphrase. Envelopes: `shares/{shareId}/keyEnvelopes/{uid}` = `{forUid, wrappedKey, createdBy, createdAt}`; everyone in the share can read them, only the owner writes them. Functions: `skLoadMyKeyPair` (creates on first use; throws `SkLocked` when the passphrase is not unlocked; `skUnlockThen(fn)` prompts via `_legacyRequireUnlock`), `skEnsurePublished`, `skGetPublicKey`, `skNewDataKey`, `skEncrypt` / `skDecrypt` (same Base64 format as `legacyEncrypt`), `skWrapDataKey` / `skUnwrapDataKey`, `skCreateShareKey`, `skOpenShareKey` (null = "waiting": no envelope yet), `skGrantAccess` (returns `{ok, waiting}`; a person with no published key is "waiting"), `skRevokeAccess`, `skEnvelopeHolders`, and `skSelfTest()` (console crypto check). **Firestore rules published 2026-10-27 and verified with two accounts** (viewer opens her own envelope and reads holdings but cannot write them or any envelope; editor can write holdings but cannot touch envelopes; nobody can write another person's public key) (`firestore.rules`: `publicKeys`, owner-only `keyEnvelopes`, one extra nesting level inside a share for holdings; see `FirestoreRules.md`). There is no "change passphrase" flow in the app, so none for the sharing key either; a reset flow comes with F4.
- **F2 — Financial people in shares (plumbing; nothing changes until a person is shared).** `js/sharefin.js`. A shared person is one share of kind `financialPerson` (`personId` = the owner's contact ID, `personName`) holding `accounts` (with a `holdings` subcollection under each account, the extra nesting level the rules allow), `ssBenefits`, `investmentSnapshots`, `investmentGroups`, `investmentConfig`. investments.js calls the person a **namespace** (`ns`): `'self'` or a contact ID; there is now a third kind, `'share:<shareId>'` = a person someone else shared with me. For the owner the ns stays the contact ID and `finShareIdFor(ns)` points it at the share once shared (`_finOwn[personId]`), so the same code reads private or shared data. Helpers: `finLoad(force)` (loads my financialPerson shares and the ones shared with me; `finRefresh` after sharing/stopping), `finIsShareNs`, `finShareIdFor`, `finRoleFor` / `finCanEdit` / `finIsOwner`, `finAcctCol(ns)`, `finHoldingCol(ns, accountId)`, `finCol(ns, name)` (the share's copy of `ssBenefits` / `investmentSnapshots` / `investmentGroups` / `investmentConfig`, else the private one), `finSharedPeople()` (drop-down entries "Danielle (shared by Steve)"), `finSharedName(ns)`. In investments.js `_investCol()` and `_investHoldingCol()` use the helpers, `_investLoadAll()` loads the shares (and falls back to "Me" if a shared person is gone), and the Accounts page Person drop-down lists the people shared with me after my own. Verified with two accounts and a seeded share: the viewer's drop-down lists the shared person, selecting it lists the shared accounts and holdings, role is view / cannot edit. The remaining screens (edit/delete buttons, holdings page, Social Security, summary, snapshots, update prices, other person drop-downs) are switched in F3.
- **F3 — Financial screens read shared people (nothing changes until a person is shared).** `investments.js` + `sharefin.js`. Every account path goes through `finAcctCol(ns)` / `finHoldingCol` (`ns` = `'self'`, a contact ID, or `'share:<id>'`). **Groups:** `_investLoadGroups()` appends the groups that live in person shares (`finLoadSharedGroups`, each carries `_shareId` / `_role`); a group's snapshots (`_investSnapshotCol(groupId)`), all-time-high settings (`_investAthWrite` → the share's `investmentConfig/main`; `finMergeShareConfigs` copies them into `_investConfig`) and people (`finGroupNs(group, personId)` → `'share:<id>'` for the person of a group shared with me, `null` for anyone else) follow the group. Someone's `investmentConfig` ATH write is skipped for View only people (the value stays in memory). **Social Security:** `_ssBenefitsCol()` = `finCol(person, 'ssBenefits')`; rows use `finPersonIdOf(ns)` (the owner's person ID for a shared person); the SS person drop-down lists shared people. **View only (`finCanEdit(ns)` / `finGroupCanEdit(group)`):** Accounts page hides **+ Add Account** and each card's Edit / Archive / Restore (Positions stays); the account page hides Edit Account, Edit Qty / + Add Holding, row edit/delete, cash/pending editors and Update Prices; account form opens as "View only"; Snapshots page hides Import / + Capture / row Delete; SS page hides Create / Edit / Delete; summary and hub hide Update All Prices; Groups page shows shared groups with a "Shared with me" badge and no Edit/Delete (only the owner changes them). People who **can edit** may do all of that and run Update All Prices with **their own** price key (only accounts they may change are updated). **Not shown for someone else's person:** the Retire Estimate widget and Ask AI button (they use my own settings, budget and ages), and a shared group's SS contribution. *(F3 hid the sensitive boxes for accounts in a share; F4 below replaces that.)* An existing account in a share cannot be moved to another holder. The Account page URL decodes `share%3A<id>` (`#investments/account/{ns}/{id}`). Verified with two accounts and a seeded share: viewer sees accounts, holdings, snapshots, ATH, SS and groups without any edit controls, sees no retire widget or update button; editor edits the account (encrypted fields untouched), a holding, captures a snapshot into the share and raises the share's ATH (nothing written to the editor's private data); owner sees the group, retire widget and update button.
- **F4 — Sensitive info of a shared person (account number, username, password).** `sharefin.js` + `sharekeys.js`, used by `investments.js`. An account that lives in a share is locked with the share's **data key** (sharekeys.js); each person with access opens their own envelope with their own passphrase, and the envelope opens the one stored copy. Accounts not in a share stay locked with the owner's passphrase key. `finCipher(ns)` returns `{state, encrypt, decrypt}` for wherever an account lives (`'ok'`, `'locked'` = passphrase not unlocked, `'waiting'` = in the share but no envelope yet, `'stale'` = envelope does not open with my key); `finCipherMessage(state)` gives the plain-language text. The account card's **Reveal**, the account form's sensitive boxes and **Save** (`_investRevealAccount`, `_investRenderSensitiveFields`, `_investSaveForm`) all go through it; the form refuses to move an account between locks (private ↔ a share, or between two shares) unless the sensitive boxes are unlocked, so the fields are re-locked for the new holder. `finConvertFields(data, decryptFn, encryptFn)` re-locks an account document's sensitive fields (used when sharing/stopping and by key replacement). **Owner:** `finSyncAccess(shareId)` makes envelopes match who is in the share (owner + viewers + editors; a person with no published key is "waiting"); when someone has lost access it **replaces the data key**: new key, the owner's envelope keeps the old one as `prevWrappedKey` until every account is re-locked (so a failure cannot lose data; `finCipher` tries it for the owner), re-locked accounts written, envelopes re-made for who remains, removed people's envelopes deleted, `prevWrappedKey` dropped. `finRegrant(shareId, uid)` re-makes one person's envelope (after they made a new key with `skRegenerateKeyPair()`, which needs a passphrase reset flow the app does not have yet; that button comes with F5). `skOpenShareKeys` returns `{key, prev}` for the owner. Verified with two accounts (recipient side with a throwaway key pair, since the first test account's passphrase is unknown): owner and recipient read the same stored ciphertext, the recipient's form edit is read by the owner, removing a person replaces the key (the old key opens nothing afterwards, the owner still does, no `prevWrappedKey` left), a re-added person with a new key opens through `finRegrant`/sync and the old private key fails, a person with no key is "waiting", locked passphrase gives `'locked'`. Not wired yet: sharing/stopping a person (F5 calls `finSyncAccess` and `finConvertFields`), and calling `finSyncAccess` when groups change.
- **F5 — Share and Stop sharing a Financial person.** Accounts page: **Share…** button next to **+ Add Account** (shown for a tracked person that is not "Me" and not someone else's shared person; **Sharing…** once shared) opens the common share dialog (`shOpenFinanceShareDialog`, `_shDlg.kind = 'financialPerson'`). **`finSharePerson(personId, personName, shareGroups)`** (sharefin.js): needs the passphrase unlocked (the dialog asks first and reopens); reads the person's bundle (`finReadPersonBundle`: accounts + holdings, `ssBenefits` rows of that person, `investmentGroups` that hold ONLY that person, their `investmentSnapshots`, and their `allTimeHigh*_<groupId>` keys from `investmentConfig/main`); makes a data key and re-locks every account's sensitive fields with it IN MEMORY first (a field that cannot be opened aborts before anything is written); downloads `Bishop_Financial_<name>_Backup_….json`; creates `shares/{id}` (kind `financialPerson`, `personId`, `personName`, `title "Financial — <name>"`) in its own write; stores the owner's envelope (`skCreateShareKey(shareId, dk)`); copies everything with the same IDs in size-aware batches; checks the counts; `finSyncAccess` gives the members envelopes; deletes the private originals (and the moved all-time-high keys); undoes everything on failure. Joint accounts and groups with other people stay private. **`finUnsharePerson(shareId)`** reverses it: opens the sensitive fields with the owner's data key, locks them with the passphrase key again, writes everything (including what others added or changed) back to the private area, checks counts, then deletes the share contents and the share. **Access follows the groups:** `finAccessStatus(shareId)` reports `{missing, stale (their key changed after their envelope), removed}`; `finAccessNotice` turns it into the yellow notice above the owner's accounts with an **Update access** button (`_investUpdateAccess` → `finSyncAccess`, which re-sends stale ones, replaces the key when someone lost access, and reports people who still have no published key). Changing who a person is shared with in the dialog (`shUpdateShareGroups` + `finSyncAccess`) also syncs; an empty selection on an already shared person is refused ("use Stop sharing"). A recipient with an unlocked passphrase gets their sharing key made and published when they open Financial (`_investLoadAll`), so owners can then give them access. Verified with two real accounts through the real functions: share (waiting message for a person with no key), owner still opens the sensitive info (stored copy no longer opens with the passphrase key), recipient reveals it with their own key and edits through the form, removing the person from the group shows the notice and replaces the key, Stop sharing returns accounts, holdings, Social Security, group, snapshots, all-time highs and the recipient's edits and re-locks the sensitive info with the passphrase key. Not exercised: the failure rollbacks, a recipient who forgot their passphrase (no reset exists yet; see FutureEnhancements.md).
- **F6 — Budgets (one at a time) and the Household (joint accounts).**
  - **Per-budget sharing** (`js/sharebudget.js`, prefix `bg`): a budget is shared on its own as one share of kind `budget` (`budgetId`, `title` = the budget name). The budget document lives at `shares/{shareId}/budgets/{budgetId}` with its `categories` / `lineItems` / `incomeItems` / `nonMonthlyItems` subcollections under it (the nested level the deployed rules allow); the budget keeps its ID, so the default budget and the retire estimate's selected budget keep working for the owner. `bgLoad`, `bgRef(budgetId)` (private or share), `bgRoleFor` / `bgCanEdit` / `bgIsOwner`, `bgOwnDocs(archived)` (my private budgets plus the ones in my own shares), `bgSharedWithMeDocs()`. Engine: `bgShareBudget` (backup file `Bishop_Budget_<name>_Backup_….json`, share document in its own write, copy with the same IDs, per-subcollection count check, delete originals, undo on failure), `bgUnshareBudget` (reverse; includes what editors changed), `bgDeleteSharedBudget` (owner deletes: contents then the share), `bgBackupShared` / `bgRestoreShared` (Data backup key `sharedBudgets`; restored as private, skipping any still shared). **Budgets page** (`budgets.js`): all `userCol('budgets').doc(x)` go through `bgRef(x)`; the dropdown lists mine first ("(shared)" on ones I shared), then budgets shared with me ("(shared by Owner)"); only the owner sees Rename, **Share… / Sharing…**, Use as Default, Archive and Delete; **View only** disables every field and button (`bgApplyViewOnly`, Non-Monthly **Manage** stays so that page can be read, and it is view only too); **Can edit** people edit and Save. The Archives page lists my archived budgets including shared ones. `investments.js` (`_investLoadBudgets`, `_investLoadBudgetTotals`) and `investments-ai.js` read my budgets through `bgOwnDocs` / `bgRef`. Dialog: `shOpenBudgetShareDialog` (`_shDlg.kind = 'budget'`). The retire estimate and default budget are private settings and are not shared.
  - **Household (joint accounts)** (`sharefin.js` + `investments.js`): **Share joint accounts…** (the Accounts-page share button when "Me" is selected) shares ALL joint accounts stored under `self` (`ownerType: 'joint'`) with their holdings as one `financialPerson` share whose `personId` is `'household'` (`FIN_HOUSEHOLD`, title "Financial — Household"). It reuses `finSharePerson` / `finUnsharePerson`: `finReadPersonBundle('household', …)` reads the joint accounts under `self` (or the whole share) and nothing else (no Social Security rows, groups, snapshots or all-time highs); the sensitive fields are re-locked with the share's data key like a shared person. For the owner the namespace `'household'` maps to the share (`finShareIdFor`), so joint accounts still list under Joint Accounts for "Me" and for the co-owner's contact view (`_investHouseholdDocs()` in `_investLoadAccounts`, `_investLoadGroupAccounts`, the Stock Rollup); edit/Positions links keep the person filter unchanged for `'household'`; Archive/Restore use the account's own namespace; a new joint account (or one made joint) goes into the Household when it is shared; a Household account cannot be made personal while shared. Recipients see "Household (shared by Owner)" in their Person dropdown; the co-owner's contact ID is never shown to them. **Not shared:** the combined summary / snapshots / all-time highs of a group of several people (for example Me + spouse), and a spouse's own accounts (share that person separately).
  - Verified with two real accounts: budget shared View only (viewer sees everything with no controls and the rules refuse a write; Non-Monthly page view only), as Can edit (editor changes an amount and adds an income line and Saves; no rename/share/archive/delete controls), audience change, Stop sharing returns the budget with the editor's changes, owner deletes a shared budget, backup bundle and restore (skip while shared), the retire estimate's budget totals still work after sharing. Household shared with a recipient (owner's list unchanged, a new joint account lands in the share and decrypts with the data key, Archive/Restore work, recipient reveals with their own key, a recipient who made a new key is re-granted from the "made a new key" notice), Stop sharing returns everything re-locked with the passphrase key.
- **F7 — Backup and restore of shared Financial people and the Household.** `runBackup` adds `sharedFinancial` to the Data file (`finBackupShared()` in sharefin.js): one entry per person (or the Household, `personId 'household'`) I have shared, with the share document, accounts + holdings, Social Security rows, the person's own group with its snapshots and all-time highs (the bundle `finReadPersonBundle` reads). The sensitive fields are saved in one of two ways, recorded as `mode`: **`passphrase`** (my passphrase was unlocked: re-locked with my passphrase key, so a restore needs nothing) or **`shared-key`** (my passphrase was locked: saved as stored, locked with the share's data key, together with my own envelope `ownerEnvelope`; restoring needs my passphrase unlocked). When any entry was saved as `shared-key` the backup page says so after the download. `runRestore` calls `finRestoreShared(payload, log)`: restores each entry as PRIVATE data (accounts + holdings under `investments/{personId}` or, for the Household, `investments/self`; Social Security, group, snapshots, and the all-time highs merged into `investmentConfig/main`); skips anyone still shared; a `shared-key` entry with the passphrase locked is skipped with a message to unlock and restore again (lossless: the file keeps the data); with it unlocked it opens my saved envelope with my key pair (restored with the rest of the data) and re-locks the fields with the passphrase key. Things shared **with** me are not in my backup. Verified with the owner account: backup unlocked (decrypts with the passphrase key) and locked (envelope saved), restore skipped while still shared, restore from both modes after removing the shares and the private data (accounts, holdings, Social Security, group, snapshots and highs back; sensitive info decrypts with the passphrase key), locked restore skipped. Phone width (375px): Accounts page with the Share button and the Update-access notice, Credentials and Budgets pages have no horizontal scroll.
- **K1 — Share one checklist (Shared Checklists).** A running checklist (Life → Checklists) can be shared on its own with groups as View only or Can edit (`js/sharechecklist.js`, plan in `SharedChecklistContactsPlan.md`). One share per list: `shares/{shareId}` kind `checklist` (`runId`, `title`, `shareGroups`, `viewerUids`, `editorUids`, `names`), the list document at `shares/{shareId}/checklistRuns/{runId}` with the same ID. **Only the list is shared** — its template and the owner's other lists stay private; the recipient cannot start new lists. Moving in: `clShareRun` (download a backup JSON, create the share in its own write, copy the list, check the item count, delete the private copy, roll back on failure); stop sharing: `clUnshareRun` (reverse, including what others changed); owner deleting a shared list: `clDeleteSharedRun` (list first, then the share document). Every place that read or wrote a run uses `clRunRef(runId)` (private or in the share); `clOwnRunDocs(query, keep)` lists my private lists plus my own shared ones (active, completed, archived, and the House/Yard checklist counts). Recipients see lists shared with them in a **Shared with me** section above the board on the Life checklists page only (a shared list carries the owner's yard/house link, meaningless to them); each card shows "Shared by … · Can edit / View only". **Roles:** View only = checkboxes disabled, no edit button, notes read-only; Can edit = tick, add, edit, indent, reorder, remove items and notes; only the owner sees ★, ✓ Complete, 📦 Archive, 🗑️ Abandon and the new **👥 Share** button (the "add to template too?" prompt is owner-only). Owner cards show a "👥 Shared" badge. Completed or archived shared lists stay in the share and show in the owner's Completed/Archived lists; recipients stop seeing them. No rules change (the share rules are generic by collection name). K2 (safe item changes, live updates) is described next; K3 (backup) follows. Verified with both test accounts: share, owner badge/actions, recipient card (Can edit: tick and add item saved to the share; View only: boxes disabled, no action buttons, forced write refused by the rules), stop sharing (list and ticks back private, share removed), delete of a shared list, test data cleaned.
- **K2 — Safe item changes and live updates (Shared Checklists).** Every change to a list's items now runs in a Firestore **transaction** (`clChangeItems(runId, idx, fn)` in `js/sharechecklist.js`): it re-reads the stored items, changes only what the person did (tick, add, edit text, indent, note, remove, Enter-to-add-below, drag reorder) and writes back, retrying automatically if someone else saved in between — so two people ticking at the same moment both land. The item acted on is found by a stable **item `id`** (`clNewItemId()`; `clShareRun` gives every item one when sharing, every new item gets one, and any save adds missing ones; the drawn list is remembered in `_clRendered` to look the id up from the position). If another person removed that item meanwhile, the change is skipped and the card redraws (`clRefreshRunNow`). Drag-reorder applies the new order to what is stored now and keeps items others added in the meantime (appended); old lists without ids fall back to a plain rewrite. **Live updates:** `clStartLive()` (called after the page draws) puts a Firestore `onSnapshot` listener on each shared list on screen (mine, and the "Shared with me" ones); when the items differ from what is drawn, only that card's items and count are redrawn (`_clLiveApply`). If the person is typing in that card (item text, note or add-item box) the redraw waits (`pending`) until they click away (card `focusout`). A list that was completed, archived, deleted or is no longer shared (listener error) reloads the page's lists (`_clLiveReloadAll`, at most every 4 seconds). Listeners are replaced on every page load and dropped when their card leaves the page. Verified: three simultaneous ticks all saved (with and without the listener), a real checkbox click, an item removed by someone else while another acted on it (skipped, nothing corrupted), owner and recipient cards redrawing when the stored list changed (items and count), redraw deferred while typing and applied on click-away, shared-run delete, test data cleaned.
- **K3 — Backup and restore of shared checklists.** `runBackup` adds `sharedChecklists` to the Data file (`clBackupShared()` in `js/sharechecklist.js`): one entry per checklist I have shared, with the share document and the list (items with their ids, tags, dates). The private backup of `checklistRuns` misses them because the list lives in the share. `runRestore` calls `clRestoreShared(payload, log)`: restores each as a PRIVATE list (same id; share again if you want) and skips any that is still shared. Lists shared **with** me are not in my backup. Verified with the owner account: backup entry (ids present, JSON-serialisable), restore skipped while still shared, restore after deleting the shared list (items, ticks, notes and tags back), test data cleaned. The shared-checklists feature (K1–K3) is complete; contacts (P1–P3) are next.
- **P1 — Share one contact (Shared Contacts).** A contact (Life → Contacts) is shared with its family tree (family members/staff under it, and theirs) and everything on them: interactions, important dates, photos, facts (`js/sharecontact.js`). Share kind `contact` (`personId`, `title`); contents at `shares/{shareId}/people|peopleInteractions|peopleImportantDates|photos|facts/{id}` with the same ids. Engine: `cxSharePerson` (backup JSON, create share, copy, count check, delete private copies, rollback), `cxUnsharePerson`, `cxFinishDelete` (after the owner deletes a shared contact). **Routing:** ~75 reads/writes in 17 files that used `userCol('people'|'peopleInteractions'|'peopleImportantDates')` now use `pplCol(name)`: queries merge my private data with my own contact shares (and a share shared with me when the query is scoped by `parentPersonId`/`personId` to that contact); single documents go to wherever they live (`cxRef`, index built by `cxLoad`, cached ~60 s); new rows follow their parent/contact into its share (`cxNewRef` for batches). Photos/facts on the open contact follow its share (`_pShareId`, `yTargetCol`, `_pCanEditPhoto` in sharing.js). Contacts UI: Share… button (owner, top-level, not "Me"), badge "👥 Shared" / "👥 Shared by X · Can edit/View only", "Shared with me" section on the Contacts list, View only hides every button (CSS `.cx-viewonly`); editors cannot delete, share, or change "this is me"/quick mention; the edit form keeps a contact's own dropdown value even if it is not in the editor's lists. Not covered yet: search and Ask AI do not see shared contacts, shared contacts are not in the Data backup (P3), all contacts + Neighborhood is P2 (next item). Verified with both test accounts: share (counts match, private copy gone, rest of app still finds the contact), owner list/detail, recipient list/detail, editor edits/interaction/fact/family member land in the share, View only (no buttons, write refused), stop sharing round trip, owner delete clears share, test data cleaned.
- **P2 — Share all contacts and the Neighborhood (Shared Contacts).** One share of kind `allContacts` (title "All contacts") per owner, started from the **Share all…** button on the Contacts page (`shOpenAllContactsShareDialog`, `cxShareAll`, `cxUnshareAll` in `js/sharecontact.js`). It moves every private contact **except "Me"** with their interactions, important dates, photos and facts, plus the whole Neighborhood (`neighborhoods`, `neighborHouses`, `neighborHouseResidents`, `neighborHouseNotes`, `neighborArchivedFamilies`) into `shares/{shareId}/…` (same ids; backup JSON first, count check, rollback). Contacts already shared one at a time stay in their own shares. **Auto-join:** while the share exists, new contacts (not "Me") and new neighborhoods I add go straight into it, and new houses/residents/notes/archived families follow their neighborhood/house (`_cxShareForNew`, `cxOwnAllContactsShareId`). `pplCol` now also routes the five Neighborhood collections (neighbors.js reads/writes use it; the Neighbors list uses `pplColAll`, which also reads shares shared with me); queries scoped by `parentPersonId`/`personId`/`neighborhoodId`/`houseId` read the share that document lives in; a document the index does not know (added by someone else since the last load, index cached ~5 min) is looked up in private data then in each reachable share. Recipients see all top-level contacts under "Shared with me" on Contacts, and the neighborhoods in the Neighbors list; View only hides every edit control on contact and neighbor pages (`.cx-viewonly`, `_nbApplyRole`, `cxRoleOf`); editors can change everything but only the owner can delete contacts, share, or stop sharing. A recipient's own new contacts/neighbors stay private, **except** that an editor of someone's `allContacts` share gets a **+ New contact in Name's contacts** button on the Contacts list ("Shared with me" block; `openAddContactModal(null, shareId)` → `cxAddToShare()` in `sharecontact.js`): the new top-level contact is saved in the owner's share (`shStamp`ed, so "Added by" works), not the editor's own contacts; "This is me" and quick-mention are hidden/forced off there. Family members added under a shared contact already follow it into the share. Not covered: search and Ask AI do not see shared contacts; backup of shared contacts is in the next item (P3). Verified with both test accounts: share all (all counts match, "Me" stays private, rest of app still finds contacts/neighborhoods), new contact and house auto-join, recipient sees contacts and neighborhoods and an editor's new house note lands in the share, View only (no buttons, write refused), stop sharing (everything back private incl. later additions and the editor's note), test data cleaned.
- **P3 — Backup and restore of shared contacts.** `runBackup` adds `sharedContacts` to the Data file (`cxBackupShared()` in `js/sharecontact.js`): one entry per contact share I own (`kind` `contact` or `allContacts`), with the share document and every document in it by collection (people, interactions, important dates, photos, facts, and for all contacts also the five Neighborhood collections). The private backup of those collections misses them because they live in the share. `runRestore` calls `cxRestoreShared(payload, log)`: restores each as PRIVATE data (same ids; share again if you want) and skips any that is still shared (for all contacts: while my all-contacts share exists; for one contact: while that contact is shared). Contacts shared **with** me are not in my backup. Also fixed in this commit: a duplicate helper name (`_cxAllRefs`) introduced in P2 had broken sharing a single contact; the P1 helper is now `_cxBundleRefs`, the P2 one `_cxAllListRefs`. Verified with the owner account: backup entries for a one-contact share and an all-contacts share (counts right, JSON-serialisable), restore skipped while shared, restore after the share was removed (contacts, family member, interaction, fact, neighborhood and house back private), and sharing a single contact again after the fix; test data cleaned. Shared Checklists and Shared Contacts (K1–K3, P1–P3) are complete.
- **T1 — Share memories (Thoughts → Memories).** Plan: `SharedThoughtsPlan.md`. Code: `js/sharememory.js`; dialogs in `js/sharing.js` (`shOpenMemoryShareDialog`, `shOpenAllMemoriesShareDialog`, branches in `shSubmitShareDialog` / `shStopSharingFromDialog`). Two share kinds: `memory` (one memory; `memoryId`) and `allMemories` (every private memory, every `memoryLinks` doc whose two ends moved, the whole `memoryTags` list). Items live at `shares/{shareId}/memories|memoryLinks|memoryTags/{id}` (same ids); no rules change (generic by collection name). **Single**: the memory is moved into the share; copies of the tags it uses go in too (the private tag list is untouched); links to other memories stay private. **All**: everything moved; a link whose other end sits in another share stays private; memories already shared one at a time keep their own shares; new memories (create page) join the all-share automatically (`_mmShareForNew`). Move engine as for contacts: backup JSON download → create share (own write) → copy with same ids → verify counts → delete originals, roll back on failure; stop sharing is the reverse (tags created inside the share are added back unless a private tag has the same name). `memories.js` reads/writes through `memCol(name)` (facade like `pplCol`: merges private + shares I own; a link query about a memory shared with me also reads that share; single docs located through an index built by `mmLoad`, ~5 min cache, probing fallback). Same-place rule: sort order, date-blur re-sort, rebalance and the Link a Memory picker only look at memories in the same place (private, or the same share), so a link always lives where both memories live. Tags: pills = my tags + the tags of the share the open memory lives in; a new tag goes into that share. Roles (`mmRoleFor`): owner / edit / view; View only = page class `mm-viewonly` (buttons hidden, fields read-only, tag pills inert, saves guarded by `_memReadOnly`) and rules block writes; only the owner sees Share…/Delete. Memory page shows a "👥 Shared / Shared by X · Can edit|View only" badge and a Share…/Sharing… button (hidden for memories inside an all-share). List page: **Share all… / Sharing all…** button, 👥 on shared rows, and a **Shared with me** block (`mmRenderSharedWithMe`) above my list with owner name + role, plus "+ New memory in X's memories" for editors of an all-share. @mention chips for contacts the viewer cannot see are left out on shared memories (free-form ++ chips always show). Thoughts landing tile: "Memories (own + n shared)". Timeline and Search read my memories through `memCol` (so ones I shared still show); memories shared with me are not in Timeline. Backup: `sharedMemories` key in the Data file (`mmBackupShared`), restored as private by `mmRestoreShared`, skipping anything still shared. Verified with both test accounts: share/stop one memory (tags, recipient edits and new tag came back), view-only (read-only page, write blocked by rules), share/stop all (links, tags, new owner memory auto-joined, recipient created a memory and a link inside the share, all returned), delete of a singly shared memory removes its share, backup entry counts; test data cleaned. Search also finds memories shared with me (T3).
- **T2 — Share My Thoughts (Thoughts → My Thoughts).** Plan: `SharedThoughtsPlan.md`. Code: `js/sharethought.js`; dialogs in `js/sharing.js` (`shOpenThoughtShareDialog`, `shOpenAllThoughtsShareDialog`, branches in `shSubmitShareDialog` / `shStopSharingFromDialog`). Share kinds `thought` (one; `thoughtId`) and `allThoughts` (all four types together). Items live at `shares/{shareId}/views/{id}` with `history/{hid}` under each, and `viewCategories/{id}` with `subcategories/{sid}` under each (same ids; the share rules already allow one nested level, no rules change). **Single**: the thought and its history are moved; its category (with all its subcategories) is COPIED into the share so the recipient's dropdowns show real names (private category stays; a copy is a snapshot — renames afterwards are not carried over); on stop sharing the category copy only goes back if the private one is gone. **All**: every thought, history, category and subcategory is moved; new thoughts and new categories created later join the share automatically (`thNewRef`, `thCol().add`), and `seedViewCategories` reads through `thCol` so moved categories are not seeded again. Move engine as for memories/contacts (backup JSON → create share → copy with same ids → verify counts of thoughts/history/categories/subcategories → delete originals, roll back on failure; stop sharing is the reverse; purge deletes nested documents first). `views.js` reads queries through `thCol(name)` (private + shares I own, de-duplicated by id) and single documents with `thDocGet`; every `userCol('views'|'viewCategories').doc(id)` is now `thRef(name, id)` (real reference via an index built by `thLoad`, ~5 min cache, reload on a miss) so `.collection('history')` / `.collection('subcategories')` still work. Roles (`thRoleFor`): owner / edit / view; View only = container class `th-viewonly` (all buttons hidden, fields read-only, category selects disabled, saves guarded by `_viewReadOnly`; also on the earlier-version page) plus the rules; only the owner sees Share… / Delete. Detail page: **Share… / Sharing…** next to Delete and a "👥 Shared / Shared by X · Can edit|View only" badge. List page: **Share all… / Sharing all…** and a **Shared with me** block (current type tab, flat cards with owner + role, then "My thoughts") with "+ New thought in X's thoughts" for editors of an all-share — the new-thought page then loads that share's categories only and adds the thought to that share (`_viewNewShareId` → `_viewTargetShareId`). Thoughts landing tile: "My Thoughts (own + n shared)". Search reads my thoughts through `thCol`. Backup: `sharedThoughts` key in the Data file (`thBackupShared`, history and subcategories included with their `parentId`), restored as private by `thRestoreShared`, skipping anything still shared. Verified with both test accounts: share/stop one thought (history, category copy, recipient edit and archive came back), view-only (read-only page, buttons hidden, write blocked by rules), share/stop all (16 categories + 36 subcategories moved and back, no re-seeding, new owner thought auto-joined, recipient created a thought in the share with the share's categories), delete of a singly shared thought removes its share, backup counts; test data cleaned. Search also finds thoughts shared with me (T3). Known gap: a thought saved before types existed (no `thoughtType`) is not shown in any type tab (existing behaviour, untouched).
- **T3 — Search finds shared memories and thoughts.** `runSearch` in `js/search.js` adds the memories (`mmSharedWithMe()`) and thoughts (`thSharedWithMe()`) other people shared with me to the Memories / My Views groups, the same way shared collections are added; results open the shared memory / thought as usual. Shared memories and thoughts were already in the Data backup (T1/T2). Verified with both test accounts: the recipient found a shared memory and a shared thought by title; test data cleaned. Shared Thoughts (T1–T3) are complete.

### LLM Identification for Collections
- User taps `+Photo` → opens photo staging modal
- Photo sent to LLM with type-specific prompt (returns JSON matching the type's schema)
- Result shown in a review modal (`collectionShowResultModal`)
- On confirm: item saved to Firestore, thumbnail auto-set, photo stored
- "Add Another" button: resets modal for next item without leaving the page
- **Race condition handling**: `loadCollectionPage()` is deferred 100ms after `collectionShowResultModal()` updates the DOM, so the re-render doesn't race with the modal update

---

## Part 8: Life

**Plan document**: `PersonalPlan.md`

The Life section covers personal tracking — journal, people, health, notes, and major life events.

### Journal (`journal.js`)
Daily entry logging with optional tracking metrics.

**Firestore**:
- `journalEntries` — `date`, `entryTime` (HH:MM), `entryText`, `mentionedPersonIds[]`, `placeIds[]`, `photos[]` (each: `{imageData, caption}`), `isCheckin` (bool), `checkinCoords?` (`{lat, lng}` — only on a "Save Coordinates" check-in, in place of `placeIds`), `sourceEventId?`, `sourceVisitId?`, `sourceBucketId?` (set when the entry was started from a Bucket List item's "Log visit in journal"), `createdAt`, `updatedAt`
- `journalTrackingItems` — `date`, `category`, `value`, `createdAt`
- `journalCategories` — `name`, `createdAt`
- `lifeEventLogs` — `logDate`, `logTime`, `body`, `eventId`, `mentionedPersonIds[]`, `createdAt` (mini logs from Life Calendar)

**Routes**: `#journal` (list), `#journal-entry` (add/edit), `#journal-tracking` (tracking entries), `#journal-categories` (manage categories)

**@Mentions**: Typing `@` in the entry text triggers an autocomplete dropdown filtered to contacts marked "Include in quick mentions". Typing `@@` opens the full contact list. Quick-mention contacts are flagged via a checkbox on the contact add/edit modal (`quickMention` field in Firestore). This behavior applies in journal entries, memories, and life calendar mini-logs.

**Date range filter**: Sticky per-user preference (7/30/60/90 days or custom) saved to `userCol('settings').doc('journal')`.

**Tracking items**: Numeric values logged per category per day (e.g., weight, mood, blood pressure). A trend view shows all values for a selected category over time.

**Life Event Logs integration**: Mini log entries from Life Calendar events appear inline in the journal feed. Toggle "Show Event Notes" to show/hide them.

**Filter panel**: A panel on the right side of the journal page (stacks above the feed on mobile) containing three controls:
- **Category dropdown** — lists all tracking categories with the most recent logged date in parentheses (e.g. "Hair Cut (04/17/2026)"). Default is "No Filter". When a category is selected, the feed shows only tracking items for that category in the current date range. Empty state shows "No '[Category]' entries in this date range." Selection is persisted in `localStorage`.
- **Check-Ins Only** checkbox — hides all non-check-in journal entries from the feed. CSS-only via `journal-feed--checkins-only` class.
- **🌐 All Activity** toggle — see below.

**All Activity toggle** (`🌐 All Activity` checkbox in the filter panel): Replaces the normal journal feed with a unified timeline of everything logged across the entire app. Fires 21 parallel Firestore reads (9 entity-name map reads + 12 collection range queries) filtered to the same date range as the journal, capped at today (past-only). Collections covered: `journalEntries`, `journalTrackingItems`, `lifeEventLogs`, `activities`, `calendarEvents`, `healthVisits`, `healthAppointments`, `concernUpdates`, `healthConditionLogs`, `bloodWorkRecords`, `vitals`, `peopleInteractions`. Each result is normalized into `{ sortDate, sortTime, type, icon, typeLabel, typeBg, typeColor, title, subtitle, route }`, merged, and sorted date-desc → time-desc → createdAt-desc. Pagination: first 50 items render; a "Show 50 more (N remaining)" button appends the next page while preserving scroll position. Each card shows a colored type badge, title (clamped to 2 lines), optional subtitle (entity name), and a `›` arrow when tappable. Journal entries open their edit modal; all other types navigate to the relevant detail or list page. Toggle state persists in `localStorage`. The "Show Event Notes" toggle is dimmed while All Activity is active.

**Journal entry form — date field**: The date/time row shows the day of week (e.g., "Friday") inline between the date picker and time picker as a quick reference. Updates live as the date changes.

**Photos on journal entries**: The entry form has a Photos section with a **📷 Camera** button (opens camera on mobile), a **🖼️ Gallery** button (file picker, camera capture attribute removed so gallery opens), and **paste** support (pasting an image into the textarea captures it). Photos are compressed client-side via `compressImage()` (same as photos.js). Thumbnails appear in an 80×80px strip below the buttons; each has a ✕ remove button. Photos are stored as `photos: [{imageData, caption}]` on the `journalEntries` Firestore document. In the journal feed, photos render as 90×90px clickable thumbnails; tapping opens a full-screen lightbox overlay (click or Escape to close). Caption field is saved but not yet displayed.

**Trip tagging**: `journalEntries.tripId?` ties an entry (journal or check-in) to an Unplanned Trip (Part: Life Projects → Unplanned Trips). The entry form has a **🧭 Trip** row (hidden when no trips exist) — add mode defaults to the active trip (or the trip whose page the user came from; skipped for health-visit entries), edit mode shows the entry's trip and can retag to any trip; "None" clears it. Trip people appear as "With" checkboxes (default ticked, added to `mentionedPersonIds`; untick to leave out). The feed shows a 🧭 trip badge linking to the trip, and the journal page shows a "trip in progress" banner while one is active. Code: `trips.js` (`tripPickerInit`, `tripPickerValue`).

**Place linking**: Journal entries can be linked to one or more places (`placeIds[]`). When an entry was created via the Check-In flow (`isCheckin: true`), a check-in badge (📍 checked-in) is shown in the journal feed. The entry form shows a "Place" search field to attach a place; if none exists it auto-creates one via `placesSaveNew()`.

**Check-in flow**: The "📍 Check In" button (on the QuickLog screen and SecondBrain) opens the check-in picker modal. User selects a venue (GPS-based nearby list or name search) → navigates to a new journal entry pre-filled with that venue (`isCheckin: true`, place locked in). The **journal entry form also has a "📍 Check In" button** in the Places section header — it opens the same picker modal but applies the selected venue to the *current* entry instead of creating a new one (`_checkinPickerCallback` pattern). A "Change Location" button appears after check-in to re-open the picker. "Enter Manually" in the picker works in both flows.

**Tab key**: In the journal entry textarea, if the @mention dropdown is open, Tab selects the first name in the list (same as clicking it) and keeps focus in the textarea. If the dropdown is not open, Tab inserts 4 spaces (handled by `_initTabIndentTextareas` in `app.js`).

**📋 Copy button**: A small "📋 Copy" button appears below the entry textarea (above the @mentions chips row). Tapping it copies the full entry text to the clipboard and briefly shows "Copied!" on the button as confirmation.

**Clipboard safety copy**: When the user taps Save on a journal entry, the entry text is silently copied to the clipboard before the Firestore write is attempted. This is a silent background operation (no toast/confirmation shown) — it ensures the text is recoverable if the save fails due to a network error or Firestore issue.

**Voice-to-text** (`initVoiceToText` in `journal.js`): 🎤 Speak button uses the Web Speech API (`continuous: true`). Spoken punctuation words are converted by `applySpokenPunctuation()`. Editing commands are handled by `_applyVoiceEditCommand()` and execute on the textarea directly — they are never appended as text. Commands must be spoken as their own phrase (pause before and after): — **"new line"** → inserts `\n` — **"new paragraph"** → inserts `\n\n` — **"delete last word"** → removes the last word — **"delete last sentence"** → removes everything after the last `.` `!` or `?` (clears all if no sentence boundary found) — **"clear all"** → empties the textarea. Full punctuation command list: period, comma, question mark, exclamation point, colon, semicolon, dash, hyphen, ellipsis, dot dot dot, open/close paren.

### Contacts (`contacts.js`)

Renamed from "People". Tracks personal contacts and medical/service professionals and facilities.

**Firestore** (collection name unchanged: `people`):
- `people` — `name`, `nickname`, `category` (see below), `specialty?`, `personalType?`, `businessType?`, `ownerContactId?` (Pet only — FK to another `people` doc), `ownerName?` (Pet only — denormalized name for display), `phone`, `email`, `address`, `website?`, `facebookUrl`, `howKnown`, `notes`, `quickMention` (bool), `isMe` (bool — exclusive; only one contact may have `true` at a time; a "Me" contact is auto-created via `ensureMeContact()` on first Contacts page load; the Me contact cannot be deleted or renamed; its name field is read-only in the edit modal and the delete button is hidden; saving a different contact with `isMe=true` clears the flag on all others via batch write; shown as a green "✓ This is me" badge on the detail page; used by Investments and Health as the default subject), `profilePhotoData?`, `parentPersonId?`, `createdAt`
- `peopleImportantDates` — `personId`, `label`, `month`, `day`, `year?`, `recurrence`, `createdAt`. The `label` input is a datalist combobox with built-in suggestions (Birthday, Wedding Anniversary, Graduation, Work Anniversary); any free-form text is also accepted.
- `peopleInteractions` — `personId`, `date`, `text`, `sourceType`, `createdAt`
- `lookups/serviceTrades` — `{ values: [...] }` full list of trades (defaults: Plumber, Electrician, HVAC, Pest Control, Handyman)
- `lookups/personalContactTypes` — `{ values: [...] }` full list of relationship types (defaults: Friend, Family, Neighbor, Coworker, Acquaintance)
- `lookups/businessTypes` — `{ values: [...] }` full list of business categories (defaults: Electronics Store, Garden Store, Restaurant, Hardware Store, Grocery Store)

**Contact type categories** (stored in `category` field):
- **Personal** — shows `personalType` dropdown (Friend, Family, Neighbor, Coworker, Acquaintance + user-defined); types stored in `lookups/personalContactTypes`; on-the-fly add in modal
- **Medical Professional** — shows `specialty` text input with datalist (~35 built-in options); custom specialties saved to `lookups/specialties`
- **Medical Facility** — clinic, hospital, lab, pharmacy
- **Service Professional** — shows `trade` dropdown (Plumber, Electrician, HVAC, Pest Control, Handyman + user-defined); trades stored in `lookups/serviceTrades`; on-the-fly add in modal
- **Business** — shows `businessType` dropdown (Electronics Store, Garden Store, Restaurant, Hardware Store, Grocery Store + user-defined); types stored in `lookups/businessTypes`; on-the-fly add in modal
- **Pet** — shows `ownerContactId` ContactPicker (links to any other contact as the owner); `ownerName` is denormalized for display; owner shown as a tappable link on the pet's contact detail page
- **Other**

**Contact Types settings page** (`#settings-contact-lists`): Accessible from Settings hub (tile renamed from "Contact Lists" to "Contact Types"). Three cards — "Service Trades", "Personal Contact Types", and "Business Types". Each shows a list of all items with Rename and Delete buttons per item. An "Add" input at the bottom adds new items. Changes are saved immediately to Firestore.

**Routes**: `#contacts` (list), `#contact/{id}` (detail). Legacy `#people` / `#person/{id}` redirect to the new routes.

**Neighbors entry point**: A **🏘 Neighbors** link appears below the "Contacts" heading on the contacts list page. Tapping it navigates to the Neighborhoods list (`#neighbors`). See the Neighbors section below for full detail.

**Hierarchy**: Sub-contacts (`parentPersonId`) allow grouping (e.g., family members under a parent record). **The Contacts list also shows family members that have a phone number** (sub-contacts whose parent is not a Medical Facility; no phone = not listed), with a "Family of {parent}" subline; facility staff are not listed (they appear only under their facility). Family members remain listed under their parent's detail page. **Family nests to any depth**: every contact's detail page (including a family member's) has its own Family Members/Staff section with + Add; the breadcrumb shows the full ancestor chain; deleting a contact deletes all descendants; the "Family of" label names the immediate parent. The sub-contacts section heading dynamically adapts: **"Family Members"** for Personal/other categories, **"Staff"** for Medical Facility contacts. The empty-state text also adapts accordingly.

**Contact detail sections**:
- Contact info: specialty (Medical Professional only), phone (tel: link), email (mailto: link), address (Google Maps link), website (external link), Facebook, how known, notes
- Important dates: birthdays, anniversaries — shown on contact detail and referenced in calendar
- Photos: full gallery, profile photo support
- Interactions: log of meetings/conversations
- Shared life events: Life Calendar events tagged with this contact
- Facts

**ContactPicker component** (`buildContactPicker(containerId, options)`): Reusable searchable dropdown that filters contacts by category. Used by Care Team (Phase 2), Appointments (Phase 3), and other health features. Supports inline contact creation via `allowCreate: true`. When `filterCategory` is set, queries all contacts with that category (including sub-contacts like staff under a Medical Facility) — a staff member with `category: 'Medical Professional'` will appear in the provider picker even if they have a `parentPersonId`. Supports `facilityPickerId` option: when the provider field is focused with an empty query and a facility is already selected, the dropdown immediately shows all staff sub-contacts of that facility (filtered by category) under a "Staff at [Facility]" header — single tap to select.

**List view**: Category badge with color coding (green = Personal, blue = Medical Professional, purple = Medical Facility, orange = Service Professional, grey = Other). Specialty shown as subline for Medical Professionals; address shown for Medical Facilities.

### Neighbors (`neighbors.js`)

**Plan document**: `NeighborsPlan.md`

Track the people who live near you, organized by named neighborhoods, with a visual map and pins.

**Firestore collections**:
- `neighborhoods` — `name`, `notes`, `imageData` (Base64 compressed image), `imageWidth`, `imageHeight`, `createdAt`
- `neighborHouses` — `neighborhoodId`, `nickname`, `address`, `notes`, `pinX` (0.0–1.0 fraction of image width), `pinY` (0.0–1.0 fraction of image height), `lastInteractionAt` (denormalized timestamp; updated when any current resident logs an interaction), `archivedFamilies[]` (array of archived family snapshots), `createdAt`

**Routes**: `#neighbors` (neighborhoods list), `#neighborhood/{id}` (map view), `#neighborhouse/{id}` (house detail), `#neighborarchive/{id}` (archived family view)

**Neighborhoods list** (`#neighbors`): Cards showing each neighborhood's name, notes snippet, and house count. **+ Add Neighborhood** button opens a modal to enter name, notes, and upload a map image (static screenshot — e.g. from Google Maps). Save is disabled until an image is uploaded. Editing a neighborhood allows name/notes changes; image can be replaced. Deleting a neighborhood removes it and all its houses.

**Map view** (`#neighborhood/{id}`): Uses **Leaflet.js CRS.Simple** (no geo-tiles) — the uploaded image is rendered as an `L.imageOverlay` in pixel coordinate space. Pins are `L.divIcon` custom markers positioned via `pinX`/`pinY` fractions converted to Leaflet lat/lng (`lat = (1 − pinY) × h`, `lng = pinX × w`). The map fills the viewport and supports pan/zoom; pins scale and stay in correct position relative to the image.

**Pin colors** (driven by `lastInteractionAt`):
- **Green** (`#16a34a`): last interaction ≤ 60 days ago
- **Amber** (`#d97706`): last interaction 61 days – 1 year ago
- **Gray** (`#6b7280`): never interacted or > 1 year ago

**Pin icon**: House-shaped SVG (color-filled circle with white house polygon), 24×24px. Nickname shown as a hover tooltip (dark pill above the pin) rather than a persistent label.

**Placement mode**: Tap **+ Add House** to enter placement mode (amber banner shown, crosshair cursor). Tapping the map places a new pin. A modal then prompts for nickname and address; saving writes to Firestore and renders the marker. Pins are draggable; drag-end updates `pinX`/`pinY` in Firestore.

**House detail page** (`#neighborhouse/{id}`):
- **Header**: nickname, address (if set), Edit and Delete buttons. Edit opens the same modal used for pin editing. Delete (Phase 2: hard-delete only) confirms and removes the pin, all resident links, and house notes — contacts are not deleted.
- **Residents section**: Lists current residents from `neighborHouseResidents` (where `archived = false`). Each card shows: initials/photo avatar, name, role badge, last interaction date. A **▼ Intel** button (shown only when facts or interactions exist) expands an inline panel showing the resident's last 2 facts and last 2 interactions. **Full Profile** navigates to `#contact/{personId}`. **×** unlinks the resident from the house (does not delete the contact).
  - **+ From Contacts**: Opens a two-step picker — search by name → select role → save to `neighborHouseResidents`.
  - **+ New Person**: Creates a new contact (`category: Personal`, `personalType: Neighbor`) and links them in one step.
- **House Notes section**: Chronological list (newest first) of free-form observations about the property (e.g., "Their landscaper is Green Thumb Co"). Add, edit (re-fetches note from Firestore), and delete with confirm.
- **`lastInteractionAt` sync**: When any interaction is saved via `contacts.js`, `_nbUpdateHouseLastInteraction(personId, date)` is called. It checks if that person is a current resident of any house and batch-updates `lastInteractionAt` on those house docs. This keeps map pin colors accurate without extra reads at map load time.

**Archive / delete flow**: Tapping **Delete** on a house detail page opens a two-option modal:
- **Archive — Family Moved Away** (default): Snapshots current residents into a `neighborArchivedFamilies` doc, marks all their `neighborHouseResidents` records as `archived = true` with the archive group ID, clears `lastInteractionAt` on the house (pin goes gray), and reloads the house page. The pin stays on the map; a new family can be added.
- **Hard Delete**: Removes the house doc, all resident links, house notes, and archived family records. Contacts are not deleted. Navigates back to the map.

**Previous Families section**: Shown on the house detail page when at least one `neighborArchivedFamilies` record exists. Each entry shows the archive date and optional move note. Tapping opens the archived family view.

**Archived family view** (`#neighborarchive/{id}`): Read-only page. Amber banner shows "This family no longer lives here — archived [date]". Move note displayed in italics if recorded. Resident cards show name, role, and a "View Contact" link to the live contact record. Breadcrumb: Neighborhoods › Map › [House name].

**Journal Mentions section**: Shown on the house detail page when any current resident has been @-mentioned in at least one journal entry. Queries `journalEntries` where `mentionedPersonIds array-contains-any [current resident person IDs]` (Firestore supports up to 10 values). Displays the 20 most recent matching entries, newest first. Each card shows the entry date and a 140-character preview of the text. Tapping navigates to `#journal-entry/{id}` to view/edit the full entry. Section is hidden if no residents exist or no mentions are found.

**Firestore collection `neighborArchivedFamilies`**: `houseId`, `address` (snapshot at archive time), `archivedAt` (timestamp), `notes` (optional move note). `neighborHouseResidents` records gain `archived: true` and `archivedGroupId` when archived.

### Health (`health.js`)

**Plan document**: `HealthEnhancements.md`

A comprehensive medical tracking hub. Health data can be tracked for any contact (family members, pets, etc.) via the **Track Health For** contact strip at the top of the hub.

**Track Health For strip** (CH4+CH5):
- Appears at the top of My Health hub, above the tile grid
- Shows contact cards for all tracked contacts; "Me" is always first and cannot be removed
- **Active contact** card has a blue border/tint + ✓ badge; tapping any card switches the active context
- `window.healthActiveContactId` — in-memory session state, **always resets to Me on every entry** to the health hub; preserved while navigating child pages within the session
- **+ Add Person** card opens a ContactPicker modal to add any contact to the tracked list
- **Remove button** on non-Me cards — confirms before removing (does not delete records)
- **Emergency Info and Care Team tiles are hidden** (not just grayed) when a non-Me contact is active
- Tracked contacts stored in `userCol('healthTrackedContacts').doc('default')` — field `contactIds: string[]`

**Sub-page scoping (CH6+CH7)**:
- All health sub-pages (allergies, supplements, vaccinations, eye, health visits, medications, conditions, concerns, blood work, vitals, insurance, appointments) filter Firestore reads by `contactId == window.healthActiveContactId`
- Each sub-page header shows " — PersonName" suffix when a non-Me contact is active (e.g., "Allergies — Max"). Additionally, a **context chip** (blue pill badge) is injected below the page header on all sub-screens (list and detail) showing icon (🐾 pet / 👤 person) + name + category. Hidden for Me. Chip is managed by `_healthInjectContextChip(pageId)` called from `_healthSetPageContext` (list pages) and each detail render function.
- Writes on all sub-pages stamp `contactId: window.healthActiveContactId || null`
- Records created via step-2 post-visit flow (concernUpdates, healthConditionLogs, new concerns, new conditions) inherit `contactId` from the parent visit/concern rather than from `window.healthActiveContactId`
- Page-refresh safety: if `window.healthActiveContactId` is null when a sub-page loads, `_healthEnsureActiveContact()` falls back to Me automatically

**My Health main page tile order** (2-column grid):
Row 1: Conditions, Concerns | Row 2: Appointments, Health Visits | Row 3: Medications, Supplements | Row 4: Blood Work, Vitals | Row 5: Insurance, Emergency Info (hidden for non-Me) | Row 6: Vaccinations, Allergies | Row 7: Eye / Glasses | Row 8: My Care Team (full-width, hidden for non-Me)

**My Care Team** (`#health-care-team`):
- Dedicated page listing the user's medical care team
- Data: `userCol('healthCareTeam').doc('default')` — single document with `members[]` array
- Each member: `{ role (free text), providerContactId?, facilityContactId? }`
- Member cards show role, provider (tappable link → `#contact/{id}`), facility (tappable link)
- "+ Add Member" button → modal with Role input + ContactPicker for provider (Medical Professional) + ContactPicker for facility (Medical Facility)
- Both provider and facility are optional per member
- Edit / Remove per member (Remove confirms before deleting)

**contactId on health records**: Every health record (except `emergencyInfo` and `healthCareTeam` which are Me-only) carries a `contactId` field linking the record to a contact (from the `people` collection). New records are stamped `contactId: null` at write time; a one-time migration (`runHealthContactMigration()`, triggered on health page load, guarded by `settings/appState.healthConverted`) back-fills existing null records with the Me contact's ID.

**Firestore collections** (all under `userCol`):

| Collection | Key Fields |
|------------|------------|
| `healthVisits` | contactId, date, type, facilityContactId, providerContactId, providerText, concernIds[], conditionIds[], reason, whatWasDone, outcome, cost, notes, linkedJournalEntryId? |
| `medications` | contactId, name, dosage, purpose, prescribedBy, startDate, endDate, status (active/completed), type (Ongoing/Short-term/As-needed), concernIds[], conditionIds[] |
| `concerns` | contactId, title, bodyArea, startDate, status (open/resolved/promoted), resolvedDate, summary, promotedToConditionId, promotedDate |
| `concernUpdates` | contactId, concernId, date, note, painScale?, type (manual/system/visit-note), visitId? |
| `conditions` | contactId, name, category, diagnosedDate, diagnosedBy, status (active/managed/resolved), managementNotes |
| `healthConditionLogs` | contactId, conditionId, date, note, painScale, type (manual/system/visit-note), visitId?, createdAt |
| `bloodWorkRecords` | contactId, date, lab, orderedBy, notes, markers[] (name/value/unit/referenceRange/flagged) |
| `vitals` | contactId, date, time, type (BP/HR/O2/Glucose/Temp/Other), value1, value2, unit, notes |
| `supplements` | contactId, name, dosage, brand, reason, frequency, startDate, endDate, status (active/stopped) |
| `vaccinations` | contactId, name, date, dateApproximate, provider, lotNumber, nextDueDate |
| `eyePrescriptions` | contactId, date, type (Distance/Reading), rightEye{}, leftEye{}, pd, provider |
| `insurancePolicies` | contactId, type, carrier, planName, memberId, groupNumber, policyNumber, startDate, endDate, premiumAmount, deductible, outOfPocketMax, beneficiaries, customerServicePhone, website, notes, status (active/inactive) |
| `allergies` | contactId, allergen, type, reaction, severity, dateDiscovered, notes |
| `emergencyInfo` | emergencyContacts[], allergies[], medicalAdvances, dnr, notes — **Me-only, no contactId** |
| `healthCareTeam` | members[] — **Me-only, no contactId** |
| `healthAppointments` | contactId, date, time, type, facilityContactId, providerContactId, concernIds[], conditionIds[], notes, status (scheduled/completed/cancelled/converted), linkedVisitId |
| `healthTrackedContacts` | Single doc `default` — `contactIds: string[]` (Me is always first; cannot be removed) |

**Appointments** (`#health-appointments`): List page shows Overdue / Upcoming / Past sections. Each card shows: type badge, date/time (tappable — opens edit modal, same as Edit button), Facility (tappable link to `#contact/{id}` if contactId set), Provider (tappable link or plain text), concern/condition chips, notes. Actions: Edit (hidden on converted), ✓ Mark Done (scheduled/overdue only), View Visit link (if linkedVisitId set). **Delete and Cancel Appointment are in the edit modal** (not the card). Edit modal bottom row: left side has Delete (always shown when editing) + Cancel Appt (shown only for active appointments — not cancelled/completed/converted); right side has Close + Save. "Cancel Appt" saves current notes field + sets `status: 'cancelled'` in one step, then closes modal. Add/Edit modal: date, time, type dropdown (Dr. Visit / Specialist / Follow-up / Physical or Annual / Urgent Care / Emergency / Dental / Eye Exam / Lab or Test / Procedure), status, Facility ContactPicker (Medical Facility, allowCreate), Provider ContactPicker (Medical Professional, allowCreate, optional), scrollable concern/condition checkbox list (open concerns + active/managed conditions), notes. Mark Done → opens `apptConvertModal` to create a Health Visit; on save sets `status: 'converted'` and `linkedVisitId`. Converted appointments show no Edit button and a "View Visit" link.

**Health Visits** (`#health-visits`, `#health-visit/{id}`): List page shows visits in reverse-chronological order grouped by year. Each card shows: date, provider (resolved via contactMap: `providerContactId` → contact name, then `providerText`, then legacy `provider`), type badge. Visit detail page header shows "[Type] — [formatted date]" (falls back to "Visit — [date]" if no type). Detail rows: Facility (tappable link to `#contact/{id}` if `facilityContactId` set, or plain text from `facilityText`, hidden if neither set), Provider (tappable link or plain text, falls back to `providerText` then legacy `provider` field), Provider Type, Reason for Visit, What Was Done, Outcome/Next Steps, Cost, Notes. **"Visit Notes"** section (hidden when none): loads `concernUpdates` + `healthConditionLogs` where `visitId == visit.id`, renders each as "⚠️/📋 Name — note text" — view-only. "This visit covered" section: tappable concern chips (→ `#health-concern/{id}`) and condition chips (→ `#health-condition/{id}`) from `concernIds[]` / `conditionIds[]`; section hidden if both arrays empty. **"Notes & Meds ›"** button in the "This visit covered" header navigates to `#health-visit-step2/{id}` — accessible any time (not only immediately after Mark Done). **Edit visit modal**: provider pre-fills from `providerText` (falling back to legacy `provider`); concern/condition field is a multi-select checkbox list (open concerns + active/managed conditions) replacing the old single-select dropdown; saves to `providerText`, `concernIds[]`, `conditionIds[]`. Provider Type dropdown removed from the modal — when `providerContactId` is set, the detail page auto-pulls `specialty` from the contact record instead.

**Create Journal / View Journal button** (visit detail page header): Links a journal entry to the visit via one-to-one relationship. `linkedJournalEntryId` on the visit doc; `sourceVisitId` on the journal entry. Button shows "Create Journal" when no entry is linked, "View Journal" when one is. **Create Journal flow**: Gathers visit data asynchronously (facility, provider, reason, what was done, outcome, cost, notes, covered concern/condition names, visit-level notes from `concernUpdates`/`healthConditionLogs`, medications from `prescribedAtVisitId`, blood work from `orderedAtVisitId`). If an LLM is configured (`userCol('settings').doc('llm')`), shows a `confirm("Have AI create entry?")` prompt. **AI path**: fetches full history for all addressed concerns (all `concernUpdates`) and conditions (all `healthConditionLogs`), blood work markers, builds a system+user prompt asking for a personal journal entry (not a clinical note), calls the LLM (supporting OpenAI, Anthropic, Grok, OpenRouter), and populates the journal textarea with the response. **Manual path**: assembles labeled lines (Facility, Provider, Reason, etc.) plus a blood work summary line, pre-fills the textarea. In both paths, the journal entry date is set to the visit's date; time is set to the visit's time if present, otherwise defaults to the current time and a back-link `sourceVisitId` is saved on the journal entry; `linkedJournalEntryId` is saved on the visit doc after creation. Cancelling from a visit-sourced journal entry returns to the visit page. Journal entry shows a "View Visit ›" button when `sourceVisitId` is set.

**Concern Detail** (`#health-concern/{id}`): Collapsible-section layout. Summary card at top shows: title, status badge (Open/Resolved/Promoted), body area, since date, summary text, resolved date (if resolved), Edit + Mark Resolved/Reopen buttons. Collapsed section headers show a muted count badge, e.g. "Medications (2)", so the user knows records exist without expanding. Six collapsible sections — **Journal Updates** (starts expanded; all others start collapsed): — chronological log entries (date, pain scale, note) sorted date DESC, then `createdAt` DESC within the same date; entries from a visit show a clickable **"Visit ›"** chip next to the date — clicking navigates to `#health-visit-step2/{visitId}` where notes can be reviewed/updated; each entry has **Edit** and **Delete** buttons; Edit opens `concernUpdateModal` pre-filled (date, note, pain scale; `concernId`/`contactId` are not changed on update); Add Entry button opens `concernUpdateModal` in add mode; **Linked Medications** — medications whose `concernIds[]` includes this concern's id; shows name + dosage, Unlink button; "Link Medications" button opens `medPickerModal`; **Appointments & Visits** — appointments from `appointments` where `concernIds array-contains` + visits from `healthVisits` where `concernIds array-contains` (plus legacy `concernId == id`); each row shows date (tappable link) + type/provider meta; **Photos** — photo gallery; **Facts** — key-value facts. Med Picker overlay (`medPickerModal`): lists all non-discontinued medications as checkboxes, pre-checked if already linked; "Add New Medication" opens med modal and returns to picker on save (via `window._medPickerCallback`); Save applies `arrayUnion`/`arrayRemove` diffs in a Firestore batch. **"↑ Promote to Condition" button** at bottom opens `promoteModal`; hidden once promoted. **Archived state** (when `status === 'promoted'`): purple "Promoted to Condition" banner with date + "View Condition →" link appears; all edit controls hidden via CSS class `concern-archived`; page is read-only.

**Promote to Condition** (`promoteModal`): Pre-filled with concern title → Condition Name, body area → Category. On "Promote": queries all conditions for a case-insensitive name match. No match → creates new condition (`active`, diagnosed date from concern start date) then runs migration. Match found → shows conflict section: "Create New" (creates second condition) or "Merge into existing" (appends to existing condition). Migration (`_doPromotionWork`): copies `concernUpdates` journal → `healthConditionLogs` (prefixed "Imported from concern: [title] — "); adds `conditionIds arrayUnion` to all linked meds/appointments/visits; re-points photos from `targetType: 'concern'` to `targetType: 'condition'`; sets concern `status: 'promoted'`, `promotedToConditionId`, `promotedDate`; adds first condition log: "Promoted/Merged from concern: [title] on [date]." All in a single Firestore batch. After: navigates to the condition detail page.

**Condition Detail** (`#health-condition/{id}`): Collapsible-section layout (mirrors concern detail). Summary card at top shows: name, status badge (Active/Managed/Resolved), category, diagnosed date, management notes, cycle-status button (Active → Managed → Resolved → Active), Edit + Delete buttons. Collapsed section headers show a muted count badge (e.g. "Medications (1)") loaded alongside the section data. Six collapsible sections — **Journal** (starts expanded): log entries from `healthConditionLogs` (date, pain scale, note, type) sorted date DESC, then `createdAt` DESC within the same date; entries from a visit show a clickable **"Visit ›"** chip — navigates to `#health-visit-step2/{visitId}`; each entry has **Edit** and **Delete** buttons; Edit opens `conditionUpdateModal` pre-filled (date, note, pain scale; `conditionId`/`contactId`/`type` are not changed on update); Add Note button opens `conditionUpdateModal` in add mode; **Medications** (collapsed): medications whose `conditionIds[]` includes this id; Unlink button, "+ Add Med" → `openMedPicker('condition', id)`; **Appointments & Visits** (collapsed): queries `appointments` + `healthVisits` where `conditionIds array-contains id`; **Photos** (collapsed): targetType `condition`; **Facts** (collapsed): targetType `condition`; **Projects** (collapsed): targetType `condition`. Condition cards on the list page are tappable (click navigates to detail; button clicks do not bubble).

**Mark Done 2-Step Flow**: When an appointment is marked Done, the convert modal (Step 1) opens pre-filled from the appointment: date (today), time, visit type (from `appointment.type`), facility display (tappable link if `facilityContactId` set, or plain text from `facilityText`), "Who did you see?" text input (pre-filled from `providerText` or contact name), **Reason for Visit** (auto-filled with the names of all linked concerns and conditions from the appointment, comma-separated; editable before saving). Legacy Provider/ProviderType fields replaced. Single concern dropdown removed — concern/condition linking carried forward from appointment. After saving the visit record (which copies `concernIds[]`, `conditionIds[]`, `type`, `facilityContactId`, `providerContactId` from the appointment), navigates to Step 2 (`#health-visit-step2/{visitId}`). Step 2 page: accordion list of all linked concerns/conditions (tagged ⚠️ Concern / 📋 Condition); each item has a **🎤 Speak** button next to the Notes label (voice-to-text via Web Speech API); if a note was previously saved for this concern/condition from this same visit, it is pre-loaded into the textarea for editing; saving updates the existing note rather than creating a duplicate. Medications sub-section: existing linked meds with ✕ unlink; **"+ New Med"** opens the Add Medication modal (visit pre-selected) — after save the med is auto-linked and the list refreshes; **"+ Link Existing"** opens the med picker overlay. Each type has two buttons: **"+ New Concern/Condition"** (inline stacked form — inputs are full-width for easy mobile typing; creates a new record + links it) and **"+ Add Existing Concern/Condition"** (inline select — loads open concerns / active conditions not already on the visit; selecting one links it via `arrayUnion` and adds it to the accordion). "Done → Visit" saves any non-empty notes as `concernUpdates` (type: 'visit-note', visitId) or `healthConditionLogs` (same) then navigates to `#health-visit/{id}`. Skipping notes is valid.

**Routes**: `#health`, `#health-visits`, `#health-visit/{id}`, `#health-visit-step2/{id}`, `#health-medications`, `#health-conditions`, `#health-condition/{id}`, `#health-concerns`, `#health-concern/{id}`, `#health-bloodwork`, `#health-bloodwork-detail/{id}`, `#health-vitals`, `#health-supplements`, `#health-vaccinations`, `#health-eye`, `#health-insurance`, `#health-insurance-detail/{id}`, `#health-emergency`, `#health-appointments`, `#health-allergies`

**Blood Work LLM Import**: User pastes lab report text → LLM extracts structured markers (name, value, unit, reference range, flagged status) → editable preview before save.

**Medication Photos**: Each medication card has a "Photos" button that opens a dedicated photo modal with Camera / Gallery / Paste upload options. Photos stored in `photos` collection with `targetType: 'medication'`.

**Scan Rx Label (LLM Vision)**: The Add/Edit Medication modal has a "📷 Scan Rx Label" button. User selects a photo of their prescription receipt; the app compresses it and sends it to the configured LLM (gpt-4o / grok-2-vision) with a structured extraction prompt. LLM returns JSON: name, dosage, prescribedBy, startDate, type (Ongoing/Short-term/As-needed), notes (Rx#, NDC, qty, refills, insurance savings). Fields are auto-populated for review before saving. The scanned image is automatically saved as a photo on the medication after save.

**Vitals trend**: Select a vital type, see all readings over time in a table.

### Notes / Notebooks (`notes.js`)

**Plan document**: `Notes.md`

A notebook-organized note-taking system.

**Firestore**:
- `notebooks` — `name`, `color` (gradient CSS string), `noteCount`, `createdAt`, `updatedAt`
- `notes` — `notebookId`, `body`, `createdAt`, `updatedAt`

**Routes**: `#notes` (notebook list), `#notebook/{id}` (note list), `#note/{id}` (view/edit)

**Color swatches**: 8 preset gradient colors for notebooks. Rendered as colored cards.

**Default notebook (built-in)**: Auto-created "Default" gray notebook on first visit; cannot be deleted.

**Default notebook (user-configured)**: Any notebook can be designated as the user's default via a toggle on the notebook detail page header (star icon + "Default" label). Only one notebook can be the default at a time; toggling another notebook sets the new one and clears the old. Stored in `userCol('settings').doc('main').defaultNotebookId`. The SecondBrain `ADD_NOTE` action uses this setting as a fallback when no notebook name is specified, before falling back to the built-in "Default" notebook.

**Move to Notebook**: While editing an existing note, a "Move to Notebook" row appears below the text area showing a dropdown of all other notebooks. Selecting one and saving moves the note (updates `notebookId`, adjusts `noteCount` on both notebooks) and navigates to the destination notebook. The row is hidden for new notes.

**Search**: Global search across all note body text.

**Export notebook**: On the notebook detail page, an **Export** button downloads the entire notebook as a JSON file. The file contains the notebook metadata and all notes with their full body text and attached photos (photos stored as their Base64 `imageData` strings). File is named `{NotebookName}-{YYYY-MM-DD}.json` (spaces and special characters in the name are replaced with underscores). The JSON structure is: `{ notebook: { id, name, color, exportedAt }, notes: [{ id, body, createdAt, updatedAt, photos: [{ id, imageData, caption, createdAt }] }] }`. Photos are sorted oldest-first per note. The export button shows "Exporting…" while running and restores on completion or error.

**New note save**: After saving a new note, the app navigates back to the notebook list (not to the note's edit page).

**Tab key**: In the note body textarea, pressing Tab inserts 4 spaces instead of moving focus to the next field.

**Photos**: While editing a note, Camera / Gallery / Paste buttons add photos (`targetType: 'note'`). Uses the shared [Photos](#part-11-shared-features) system (`triggerCameraUpload`, `triggerGalleryUpload`, `triggerPasteUpload`); the Paste button is wired via the shared `.paste-photo-btn` / `data-entity="note"` delegated handler in `photos.js`, mapped to `window.currentNote`.

### Life Main Page (`#life`)

Landing page showing a **3-column grid** of tile shortcuts: Journal, Contacts, Health, Notes, Calendar, Projects, Checklists, **My Legacy**, and **Private** (hidden until vault is activated). The Checklists tile navigates to `#checklists/life`. The My Legacy tile navigates to `#legacy`. The Private tile (`#private`) is hidden until the user activates the Private vault in General Settings. Below the tiles, a **"Coming Up"** section (hidden when empty) shows events within the next 30 days, sorted by date; under it, a separate **"Bucket List — coming up"** section (Part 8g) lists bucket list items in season now or starting within 30 days. Two sources are merged:
- **Annual contact dates** (`peopleImportantDates` where `recurrence == annual`) — shows label, person name (tappable link to `#contact/{id}`), and "turns N" age badge if a birth year is set
- **Upcoming life calendar events** (`lifeEvents` where `startDate` in next 30 days, excluding attended/missed/didntgo) — shows event title as a tappable link to `#life-event/{id}`. For **today's events**, also shows a clickable 📍 address (opens Google Maps) and 📞 phone number. Address/phone come from the linked location contact (`locationContactId` → `people` doc) if set, or from the plain-text `location` field (as address only).

Each item shows a relative time label: "Today!", "Tomorrow", or "In N days".

### My Legacy (`legacy.js`, `legacy-crypto.js`)

**Plan document**: `DeathPlan.md`

End-of-life information hub — private information for the user's loved ones if the user passes away. Accessible from the Life landing page via the My Legacy tile (🕊️).

**Route**: `#legacy` — landing page with a 3-column tile grid of 12 sub-sections.

**Sub-sections**:

| Route | Section | Status |
|-------|---------|--------|
| `#legacy/burial` | Burial & Remains — disposition type, wishes, reference links, pre-arrangement | ✅ Built |
| `#legacy/obituary` | My Obituary — planning notes, AI-assisted draft, writer instructions | ✅ Built |
| `#legacy/letters` | Letters to People — list + per-letter detail | ✅ Built |
| `#legacy/service` | Funeral / Memorial Service Wishes — type, location, officiant, music, wishes | ✅ Built |
| `#legacy/social` | Social Media & Digital Memorial Preferences 🔒 | Stub |
| `#legacy/accounts` | Financial hub → Accounts, Loans, Bills, Insurance, Financial Plan 🔒 | ✅ Built |
| `#legacy/documents` | Documents — online (URL) + physical, drag-to-reorder, accordion expand | ✅ Built |
| `#legacy/household` | Practical Household Instructions | Stub |
| `#legacy/pets` | Pets — accordion cards, inline editing | ✅ Built |
| `#legacy/notify` | People to Notify — list contacts + free-form entries, runtime lookup | ✅ Built |
| `#legacy/message` | Final Message — instructions + free-form message body | ✅ Built |

**Documents section** (`#legacy/documents`): Single unified list of document entries (online and physical). User drags ⠿ handle to reorder — most important docs at top. Clicking a row expands it (accordion) to show details; collapsed by default. Edit/Delete buttons inside expanded view.
- **Modal fields**: Kind (Physical/Online dropdown), Document Type (Will, Trust, Power of Attorney, Advance Directive/Living Will, Insurance Policy, Real Estate Deed, Vehicle Title, Financial Account, Medical Records, Other), Title (required), Why it matters (textarea). Online docs: URL field. Physical docs: Where is it (multi-line textarea — handles both "filing cabinet" and "Attorney name/address/phone").
- **Card display**: drag handle · type badge · title · Online/Physical badge · chevron. Expanded: Why it matters, URL (clickable) or Where is it, Edit/Delete.
- **Ordering**: `sortOrder` integer; batch-updated via Firestore after each drag. New docs append to end.
- **Firestore**: `legacyDocuments` — `isOnline`, `docType`, `title`, `whyMatters`, `url`, `whereIsIt`, `sortOrder`, `createdAt`.

**Final Message section** (`#legacy/message`): Two fields, both auto-saving to `legacyMeta/message` on blur. Instructions (rows=3) — when/how the message should be shared (read at service, emailed out, etc.). Message body (rows=20) — free-form text, written to whoever reads it. No AI, no print, no contacts.

**Pets section** (`#legacy/pets`): Accordion card list stored in `legacyPets` collection. Each card shows the pet's name as a collapsed preview; tap to expand and reveal inline-editable name input and instructions textarea. "+ Add Pet" creates a new Firestore doc and prepends an auto-expanded card. Auto-saves on blur. Delete button on each card with confirmation dialog. Empty state shown when no pets exist. Firestore fields: `name`, `instructions`, `createdAt`.

**Service Wishes section** (`#legacy/service`): Single form auto-saving to `legacyMeta/service`. Field order: Type of Service (dropdown: Traditional Funeral / Memorial Service / Celebration of Life / Graveside Only / No Service / Other), Location Preference (multi-line textarea, rows=3), Who Should Officiate (multi-line textarea, rows=3), My Wishes (large textarea, rows=16, with 🎙️ Speak voice-to-text button), Music (textarea, rows=5 — listed last). All fields save on blur/change.

**Letters section** (`#legacy/letters`, `#legacy/letter/:id`):
- **List page**: cards sorted newest-first, showing title and recipient name + date created. "+ Add Letter" button in the header creates a new blank `legacyLetters` document and immediately navigates to the detail page.
- **Detail page**: contact picker (searches the `people` collection), plus a "Not in contacts? Type the name" free-text fallback below it. If a contact is selected, the typed-name field is cleared and the contact name is used as `recipientName`. Title field (internal use only — not printed). Instructions textarea (delivery notes — not printed). Letter body textarea with 🎙️ Speak (voice-to-text via `initVoiceToText`) and 🖨️ Print buttons.
- **Print**: prints only recipient name, date created, and letter body — no title, no instructions, no app chrome. Uses `@media print` CSS that hides everything except `.legacy-print-area`.
- **Auto-save**: all fields save on blur.
- **Firestore**: `legacyLetters` collection — fields: `contactId` (nullable), `recipientName`, `title`, `instructions`, `body`, `createdAt`, `updatedAt`.

**People to Notify section** (`#legacy/notify`): List of people your family should contact after you die. Two add flows:
- **From Contacts**: shows an inline contact picker (searches the `people` collection). On selection, creates a `legacyNotify` doc with only `contactId` + `createdAt`. Contact name, phone, email, and "how I know them" (`howKnown`) are fetched at runtime from `people` — never duplicated in `legacyNotify`.
- **Add Manually**: opens a modal with fields: Name (required), Phone, Email, Address, How do I know them. Creates a `legacyNotify` doc with `contactId: null`.
- **List display**: each row shows name · phone · email on line 1, "how do I know them" on line 2 (identical layout for both types). Email addresses are rendered as clickable `mailto:` links. Free-form rows are clickable to re-open the edit modal (modal has a Delete button). Contact-linked rows show only a Delete button.
- **Notify All**: A **✉ Notify All** button appears in the header when at least one entry has an email address. Clicking it opens a compose modal with Subject and Body fields. Clicking **Open in Email** builds a `mailto:` URL with all email addresses in the To field and the subject/body pre-filled, then opens it via `window.location.href`.
- **Duplicate prevention**: adding a contact who is already in the list shows an alert instead of creating a duplicate.
- **Firestore**: `legacyNotify` collection — `contactId` (nullable), `name`, `phone`, `email`, `address`, `howDoIKnowThem`, `createdAt`. Contact-linked docs store only `contactId` and `createdAt`; all other fields are empty strings or absent.

**Financial Accounts section** (`#legacy/accounts` and sub-tabs 🔒): Full-featured hub gated by the Legacy Passphrase. Organized into 5 tabs via a card hub page:

| Route | Tab | Status |
|-------|-----|--------|
| `#legacy/accounts` | Hub — 5 card tiles | ✅ Built |
| `#legacy/accounts/accounts` | Accounts — reads from `investments/{personId}/accounts` | ✅ Built |
| `#legacy/accounts/loans` | Loans — mortgages, car loans, credit cards, other debt | ✅ Built |
| `#legacy/accounts/bills` | Bills — recurring expenses, auto-pay items | ✅ Built |
| `#legacy/accounts/insurance` | Insurance — life/health/other policies | ✅ Built |
| `#legacy/accounts/plan` | Financial Plan — 6 prompted narrative sections, auto-save per field | ✅ Built |

All Financial Accounts sub-tabs share:
- **Person switcher** — filters data to a specific enrolled person (IDs from `settings/investments.enrolledPersonIds`); person filter persists across tab navigations (`_legacyFinPersonFilter`)
- **Passphrase gate** — `_legacyRequireUnlock(callback)` prompts for passphrase once per session; encrypted fields use AES-GCM via `legacy-crypto.js`
- **Accordion list** — collapsed card shows key at-a-glance fields; expanded shows more; Edit/Archive buttons inside expanded card
- **Drag-to-reorder** — SortableJS handle (⠿); `sortOrder` batch-written on `onEnd`
- **Soft delete** — `archived: true`; Show Archived checkbox reveals archived items

**Loans tab** (`#legacy/accounts/loans`, `#legacy/accounts/loans/add`, `#legacy/accounts/loans/edit/:id`):
- **Collapsed card**: loan type badge (amber) · lender · balance · auto-pay badge (green Auto / yellow Manual)
- **Expanded card**: loan type, lender, balance, monthly payment, interest rate, payoff date, months left (calculated), est. remaining (months × payment, calculated), loan start date, account number, whose name, how paid, what to do upon my death, notes
- **Edit-only fields** (not shown in expanded card): URL, username (encrypted), password (encrypted)
- **Loan types** (combo — free-text or pick): Auto, Mortgage, Student, Personal, Credit Card, Medical, Business, Furniture, Other
- **How Paid**: Automatic (linked with badge) / Manual
- **Firestore**: `legacyFinancial/{personId}/loans` — fields: `loanType`, `lender`, `balance`, `monthlyPayment`, `interestRate`, `payoffDate`, `startDate`, `accountNumber`, `whoseName`, `howPaid`, `whatToDo`, `notes`, `url`, `usernameEnc`, `passwordEnc`, `sortOrder`, `archived`, `createdAt`

**Bills tab** (`#legacy/accounts/bills`, `#legacy/accounts/bills/add`, `#legacy/accounts/bills/edit/:id`):
- **Collapsed card**: category badge (teal) · payee · amount · frequency · due date
- **Expanded card**: category, payee, estimated amount, frequency, due date (free-form text: "15th", "March each year"), whose name, payment method, what credit card (if CC), notes
- **Edit-only fields**: URL, username (encrypted), password (encrypted), account number, address
- **Categories** (combo — free-text or pick): Mortgage/Rent, Utilities, Insurance, Subscriptions, Phone, Internet, Car Payment, Medical, Other
- **Frequencies**: Monthly, Quarterly, Annually, Weekly, Bi-weekly, Bi-monthly, As Needed
- **Firestore**: `legacyFinancial/{personId}/bills` — fields: `category`, `payee`, `estimatedAmount`, `frequency`, `dueDate`, `whoseName`, `paymentMethod`, `creditCard`, `notes`, `url`, `accountNumber`, `address`, `usernameEnc`, `passwordEnc`, `sortOrder`, `archived`, `createdAt`

**Insurance tab** (`#legacy/accounts/insurance`, `#legacy/accounts/insurance/add`, `#legacy/accounts/insurance/edit/:id`):
- **Collapsed card**: policy type badge (purple) · company name · coverage amount
- **Expanded card**: policy type, company name, policy number, coverage amount, beneficiary, agent name, agent phone, claims phone, where paper policy is, premium amount, premium frequency, what to do upon my death
- **Edit-only fields**: URL, username (encrypted), password (encrypted)
- **Policy types** (combo — free-text or pick): Term Life, Whole Life, Universal Life, Group / Employer, Other
- **Firestore**: `legacyFinancial/{personId}/insurance` — fields: `policyType`, `company`, `policyNumber`, `coverageAmount`, `beneficiary`, `agentName`, `agentPhone`, `claimsPhone`, `paperPolicyLocation`, `premium`, `premiumFrequency`, `whatToDo`, `url`, `usernameEnc`, `passwordEnc`, `sortOrder`, `archived`, `createdAt`

**Financial Plan tab** (`#legacy/accounts/plan`):
- Six predefined prompted sections, each a labeled textarea with a guiding prompt beneath the label and an auto-save-on-blur behavior
- 🎙️ Speak (voice-to-text) button on 4 of the 6 sections (Big Picture, First Things, Wishes, Anything Else)
- Saved status indicator per field ("Saving…" → "Saved" fades after 2s)
- Person-scoped: same person switcher as other tabs; switching person reloads all field values
- Not encrypted — narrative text, not credentials; still behind the passphrase gate

| Section | Field key | Voice |
|---------|-----------|-------|
| The Big Picture | `planBigPicture` | ✅ |
| First Things — What to Do | `planFirstThings` | ✅ |
| Key People to Call | `planKeyPeople` | — |
| Investments & Retirement | `planInvestments` | — |
| My Wishes for the Money | `planWishes` | ✅ |
| Anything Else | `planOther` | ✅ |

Stored as fields on `legacyFinancial/{personId}` (merged via `set({…}, {merge:true})`).

**Hub rename:** "Financial Accounts" → "Financial" — tile label on the My Legacy hub and hub page title updated to reflect the full scope of the section (not just accounts).

**Passphrase encryption** (🔒 sections): Financial and Social Media require a **Legacy Passphrase** before displaying content. This passphrase encrypts sensitive fields (passwords, account numbers, SSNs, PINs) using AES-GCM 256-bit via the browser Web Crypto API. Key derivation uses PBKDF2 with a random salt stored in `legacyMeta/crypto`. The passphrase is **never stored** — only the salt is in Firestore. Once entered, the session stays unlocked until the browser tab is closed. Implemented in `legacy-crypto.js`.

**Firestore collections**:
- `legacyMeta` — docs keyed by section (e.g. `obituary`, `burial`); `crypto` doc holds `pbkdf2Salt` and `verifyToken` ✅ active
- `legacyLetters` — `contactId`, `recipientName`, `title`, `instructions`, `body`, `createdAt`, `updatedAt` ✅ active
- `legacyDocuments` — `isOnline`, `docType`, `title`, `whyMatters`, `url`, `whereIsIt`, `sortOrder`, `createdAt` ✅ active
- `legacyNotify` — `contactId` (nullable), `name`, `phone`, `email`, `address`, `howDoIKnowThem`, `createdAt` ✅ active
- `legacyPets` — `name`, `instructions`, `createdAt` ✅ active
- `legacyFinancial/{personId}/loans` — loan records (see Loans tab above) ✅ active
- `legacyFinancial/{personId}/bills` — bill records (see Bills tab above) ✅ active
- `legacyFinancial/{personId}/insurance` — insurance policy records (see Insurance tab above) ✅ active
- `legacyFinancial/{personId}` (top-level doc) — Financial Plan fields: `planBigPicture`, `planFirstThings`, `planKeyPeople`, `planInvestments`, `planWishes`, `planOther` ✅ active

### Life Calendar (`lifecalendar.js`)

**Plan document**: `LifeCalendar.md`

Tracks major life events — trips, milestones, goals, relationships.

**Firestore**:
- `lifeEvents` — `title`, `description`, `startDate`, `endDate?`, `startTime?` (HH:MM), `endTime?` (HH:MM), `location?` (manual text), `locationContactId?` (people doc ID — mutually exclusive with `location`), `categoryId?`, `status` (upcoming/in-progress/completed/past), `peopleIds[]`, `notes?`, `miniLogEnabled`, `createdAt`
- `lifeCategories` — `name`, `color`, `createdAt`
- `lifeEventLogs` — `logDate`, `logTime`, `body`, `eventId`, `mentionedPersonIds[]`, `createdAt`

**Health Appointments in Calendar**: `healthAppointments` are loaded alongside `lifeEvents` and displayed in both list and grid views.
- Appointments are normalized to a common shape (`_kind: 'appt'`) with `startDate`, `startTime`, and a title built from `type` + provider name
- Shown in red (`linear-gradient(135deg,#ef4444,#f87171)`) with an **Appt** pill badge
- **List view**: filtered by status (scheduled = Upcoming, completed = Attended; missed filter excludes appointments); hidden when a category filter is active; subject to the "show past" date cutoff (see below)
- **Grid view**: all non-cancelled appointments always appear regardless of status filter (past appointments visible when browsing past months)
- Clicking an appointment card or grid bar navigates to `#health-appointments`

**Show Past 30 Days toggle** (list view only):
- Visible in list view; hidden in grid view
- Off by default; not sticky (resets on every page load and when switching back to list view from grid)
- When OFF: list view shows only events/appointments with `startDate >= today` (for "Upcoming" and "Upcoming + Attended" status filters)
- When ON: date cutoff extends to 30 days in the past; **attended and "didn't go" events within that window are also shown** — the status filter is relaxed for past events so nothing disappears after being marked
- Does not apply to "Attended", "Missed", or "All" status filters — those are already past-looking and keep their own filter
- **Grid view**: all life events are shown regardless of status filter (same as health appointments). Events on any date — past, today, or future — are always visible on the grid when an upcoming-style filter is active. This means an event marked "attended" (even if its scheduled date is today or in the future, e.g. user went early) remains visible on the grid.

**Routes**: `#life-calendar` (list), `#life-event/{id}` (detail/edit), `#life-event/new` (create)

**Event Form**:
- Title, start date, end date (with validation — end date cannot be before start date), optional start time, optional end time
- Category (color-coded), status dropdown, **location** (see below), people tags, description
- **Location field**: two radio buttons — **Contacts** and **Manual**
  - **Contacts** (default for new events): shows a dropdown of top-level contacts with a **"Show Personal"** checkbox (unchecked by default); Personal-category contacts are hidden unless checked; selecting a contact stores `locationContactId`; `location` is cleared
  - **Manual**: shows a free-text input ("City, venue, etc."); stores `location`; `locationContactId` is cleared; "Show Personal" checkbox is hidden
  - On edit: presence of `locationContactId` sets the radio to Contacts and pre-selects the contact; if the saved contact is a Personal contact, "Show Personal" is auto-checked so it appears in the list
  - Event cards show the **contact name** as the location badge when `locationContactId` is set
  - **Today's events**: if a life event has `locationContactId` and its `startDate` equals today, the card shows the contact's address (📍 link to Google Maps) and phone (📞 tel: link) — same as health appointments with `facilityContactId`
- Mini log textarea (journal-style notes attached to the event)
- Top-level Save button (next to title) and bottom Save button
- Saving a **new** event navigates to `#life-calendar` (not the event detail page)
- Saving an **edited** event navigates to `#life-calendar`

**Status**: Events auto-transition between upcoming/in-progress/completed/past based on dates.

**People linking**: Events can tag multiple people from the `people` collection. Linked events appear on each person's detail page.

**Mini logs**: Inline journal-style entries attached to a life event. Appear in the main journal feed (togglable).

---

## Part 8e: Exercise (shown in the app as **Fitness**)

**Plan documents**: `ExercisePlan.md` (activities/metrics/goals), `WorkoutsPlan.md` (Workouts — in progress; build status in `WorkoutsProgress.md`)

Exercise tracking lives in the Life section. The section is labeled **Fitness** on screen (Life tile, hub title, breadcrumbs); routes (`#exercise…`), files (`exercise.js`) and Firestore collections (`exercise…`) keep the original "exercise" names. Activities, Daily Metrics, Goals, and Summary are all built; Workouts is being built (see below).

### Fitness Hub (`#exercise`)
Eleven cards in **two columns** (placed explicitly so each reads top-down): **left** — **Daily Metrics** (`#exercise-metrics`), **Activities**, **Summary**, **Goals**, **Workout Links** (`#workout-links`), **Equipment** (`#equipment`); **right** — **Workouts** (`#workouts`), **Workout History** (`#workout-history`), **Muscle Balance** (`#workout-balance`), **Exercises** (`#workout-exercises` — the exercise library), and a greyed-out **Programs — Coming soon** card (multi-week programs, planned later).
Breadcrumb: Life › Fitness. No back button — use breadcrumb to navigate up.

### Workouts (`js/workouts.js`) — build in progress
Routes: `#workout-exercises`, `#workout-exercise/:id|new`, `#workouts`, `#workout/:id|new`, `#programs`, `#program-view/:id`, `#program/:id|new`, `#program-import`. Breadcrumbs: Life › Fitness › Exercises | Workouts › New/Edit. Library data goes through `woLibCol(name)` (currently `userCol`) so it can move to a shared space later (`SharedSpacesPlan.md`). Full feature description is written below as each chunk ships.

**Seed data (chunk 1.2)** — `woEnsureSeeded()` runs the first time a Workouts page loads and writes, in one batch: **19 muscles** into `workoutMuscles` (doc id = slug such as `calves`; fields `name`, `area` = cardio/upper/core/lower, `sortOrder`) and **20 starter exercises** into `workoutExercises` (fields `name`, `instructions` (cues, one per line), `measure` 'reps'|'time', `defaultAmount` (reps or seconds), `usesWeight`, `defaultWeight`, `eachSide`, `equipment[]`, `targets[]` {muscleId, main}, `pushPull` 'push'|'pull'|'both'|'neither', `videoUrl`, `archived`, `isSeeded`, `createdAt`) plus a flag doc `workoutMeta/seed`, so it happens exactly once (deleting exercises later does not re-seed). Area is looked up from the muscle, never stored on an exercise. Backup list includes `workoutMuscles`, `workoutExercises`, `workouts`, `workoutSessions`, `workoutMeta`.

#### Exercises list (`#workout-exercises`, chunk 1.3)
Breadcrumb Life › Fitness › Exercises. Header **+ New Exercise** → `#workout-exercise/new`. Toolbar: search box; **Area** (Cardio / Upper Body / Core / Lower Body); **Muscle** (grouped by area; narrows to the chosen area); **Push / Pull**; **Equipment** (built from the equipment actually used); **Show archived** checkbox. Filters combine. When an area/muscle is chosen, exercises are sorted **★ main-target matches first, then also-works, then A–Z** — so "what works my calves?" = pick Calves. Each card (tap → editor): thumbnail (🤸 placeholder until frames exist, chunk 1.5), name with the **Push / Pull / Both / Neither** badge right after it on the same line (and an Archived badge), amount line ("10 reps @ 25 lb · each side · equipment"), and muscle chips (★ main teal, also-works light). Archived cards are dimmed. Count line "N exercises". Data: reads `workoutMuscles` + `workoutExercises` via `woLibCol()`.

**Tags and the tag filter (`js/workout-tags.js`).** An exercise's tags are its own **`tags`** list (lower-case, up to 30 chars each) plus its **`source`** — so everything imported as "YAYOG" is automatically tagged `yayog` with no migration. The editor has a **Tags** box (comma-separated; the Source box counts as a tag too). Under the search box on the **Exercises list** (and in the **exercise picker** used by the workout builder, circuits and other screens) a row of **tag chips** (with counts) cycles on tap: neutral → **only** (green) → **hide** (red, struck through) → neutral. Rules: every "only" tag must be on the exercise (AND); any "hide" tag hides it; a **Clear tags** link resets. Each exercise **card** also shows its tags as small indigo labels next to the name. The filter is remembered on this device (`localStorage` `woTagFilter`, shared by list and picker) and the list count says "(tag filter on)". Archived exercises do not feed the chip counts. Tags are not used by the importer beyond `source`.

#### Exercise editor (`#workout-exercise/new`, `#workout-exercise/:id`, chunk 1.4)
A **body map** (front + back figure, `woBodyMapHtml`) sits right under the "What it works" accordion (`#woeBodyMap`) and redraws live as muscles are tapped (`_woRefreshAccAnswers`). Fields: **Name** (required); **Measured by** Reps | Time; **Default reps / time (seconds)**; **Resistance** dropdown — No weight | Weight | Resistance band (`resistType`; `usesWeight` is kept equal to `resistType==='weight'`; exercises saved before this fall back on `usesWeight`). Weight shows default weight (lb); Band shows **Kind of band** (`bandType`: flat loop / sleeved tube with center strap / hook-end tube / thin leg band — `WO_BAND_TYPES`) and **Default band color** (`defaultBandColor`, `WO_BAND_COLORS`). The exercises list shows the band color/kind. New workout steps copy `resistType/bandType/bandColor` from the exercise; the builder shows a band-color select instead of the weight box and the player's sub-line shows e.g. "Red flat loop band"; the player's self-paced **Did:** row has a band-color select (default the planned color) and set lines store `targetBand`/`actualBand`; the Finished Workout editor shows a band-color select per band line, and the saved-workout summary appends "[Red band]"; the Throughout-the-day checklist (`workout-day.js`) shows the same band-color select on each band set line (starts at `targetBand`; ticking saves it as `actualBand`, undo clears it); **How is it done?** (below); **Push / Pull** (Push, Pull, Both, Neither); **What it works** and **Equipment** are **collapsible panes** — closed they show only the current choices as chips (or "None selected"); click the pane header to open it and change them (the answers update as you tap). They are **open by default for a new exercise** and closed when editing an existing one. Inside **What it works**: muscle chips grouped by area, tap cycles off → ★ main → also works → off; **Equipment** chips (Chair, Bench, Mat, Dumbbell, Dumbbells, Kettlebell, Barbell, Resistance band, Pull-up bar + any already used) plus an "Other equipment" box; **How to do it / form cues** (one per line); **Video link**; **Pictures** (see below). Buttons: Add Exercise / Save, Cancel, and in edit mode **Archive/Unarchive** (hidden from pickers but kept in existing workouts) and **Delete** (confirm; blocked while a workout uses the exercise — see Workout builder). User-created exercises save with `isSeeded: false`. **Field sizes**: the default reps/seconds and default weight boxes are half the usual width (86 px), the video link box is double (346 px, never wider than the form), and **How to do it / form cues** is full width and resizable — the size you drag it to is remembered per device (`localStorage.woCuesSize`, width and height).

#### Rep ranges and to-failure sets (`js/workout-amounts.js`; plan `ExerciseAdditionsPlan.md`, chunk E1)
A set inside `step.sets[]` is still `{amount, weight}`; two optional fields add the book's styles: **`amountMax`** (top of a range; `amount` stays the minimum) and **`failure: true`** (as many as you can; `amount`, if any, means "at least"). A set with neither is the fixed set that existed before, so 3×10 and 10 / 5 / 3 are unchanged. Timed exercises support fixed and "as long as you can"; ranges are reps only. `woSetMode`, `woApplyAmountMode` (a new range starts 2 above the minimum), `woFmtSet` ("10 reps", "6–12 reps", "Max reps", "at least 5 reps (max)", "Max time"), `woFmtPhase`, `woBigAmount`, `woNeedsActual`, `woAmountEditorHtml`, `woFixRange` (a range top can't be below the minimum).
**Builder and Start screen:** every amount box has a small mode dropdown (**exactly / a range / to failure**, or *exactly / as long as you can* for timed) — in the quick row ("3 sets × …", `qamode`/`qamax`), in each custom set row (`amode`/`amax`) and for circuit items; range shows two boxes (min – max); to failure shows an optional "at least" box. Changing the mode re-draws the step. Sets are only "uniform" (quick row) when amount, range and failure all match. `_woCloneSets` and progression's `_woCloneSetList` carry the new fields. Estimates count a failure set as a typical set (12 reps / 30 s).
**Player:** work phases carry `amount` (min), `amountMax`, `failure`; the big number shows "6–12" or "MAX"; **ranges and failure sets always show a "Did:" box** (pre-filled with the minimum) and only the DONE button counts, in guided mode too, so history records the real number; timed failure sets wait for a tap instead of counting down. Voice: "6 to 12 reps", "as many as you can", "as long as you can" (`_woSayPhase`). Set lines add `targetMax` and `failure`; the Finished screen placeholders read "6–12" / "max" and the day checklist target uses `woFmtPhase`.
**Progression:** `_woStepResult` returns `{met, top}` — *met* = every set reached its minimum (1 for a to-failure set, plus the weight), *top* = every set reached the top of its range. The streak counts only when **top** is reached (same as met for fixed sets); `missStreak` (levels) counts when *met* is false. Level-up suggestions for ranges: unweighted → +1 on both ends ("6–12 reps → 7–13 reps"), weighted → +weight with the ranges unchanged; Comeback scales both ends.

#### Tempo and pauses on a step (`js/workout-amounts.js`; plan `ExerciseAdditionsPlan.md`, chunk E2)
`step.tempo = {down, pauseBottom, up, pauseTop}` in seconds on an exercise step or circuit item; every part is optional and an empty tempo is deleted (`woHasTempo`). **Builder:** a **▸/▾ chevron** to the left of the exercise name (after the step number; on each circuit item) shows/hides the **Tempo (optional)** row — collapsed by default, auto-open when the step already has a tempo (collapsed with a tempo set shows a small "tempo set" hint by the name); open/closed state is in-memory only (`_woTempoOpen` in `js/workouts.js`, reset when the builder loads or a step is moved/duplicated/removed), never saved. The row sits under the sets (four small boxes: lower · bottom pause · lift · top pause; for circuit items it sits on its own line inside the item) writes it through `_woStepInput` (`data-f="tempo"`, `data-t=key`). **Start screen:** shown read-only ("Tempo lower 3 s · pause at the bottom 1 s · lift 1 s"; circuit items show a small "tempo: …" hint). **Player:** work phases carry `tempo`; the sub-line adds "Tempo: lower 3 s · …". **Voice:** the first time an exercise comes up in a run it adds "Lower for three seconds, pause at the bottom for one second, lift for one second." (`woTempoSpoken`; `_woV.tempoSaid`, reset per run) — not repeated every set and not counted aloud. Copy-as-new keeps the tempo; Progression does not touch it.

#### Weaker side first and swap-the-start-side (`js/workout-sides.js`; plan `ExerciseAdditionsPlan.md`, chunk E3)
Exercise fields (copied onto each step by `woSyncSideModes` / `_woNewStep`, only for "One side, then the other" exercises): `startSide` is now **`'left' | 'right' | 'weaker'`** and **`swapStart`** (boolean) makes the starting side alternate every set (set 1 first side, set 2 the other, set 3 first side …; for circuit items it alternates by round). The editor's *Start with* dropdown gained **My weaker side** and a checkbox **Swap the starting side every set**; the list line reads "each side (weaker first), swapping", the step badge "Each side · weaker first · swaps" and the View card spells it out. **Which side is weaker** is the setting `settings/workouts.weakerSide` (`'left' | 'right'`), edited in **⚙ Progression → My weaker side**; if a workout has an each-side step set to weaker-first and the setting is empty, the Start screen shows a one-time card "Which side is your weaker side?" (Left/Right, default Left) that is saved when you tap Start. At Start the run copy of every each-side step is stamped with **`runStartSide`** (`woStartApplySides`), the timeline (`_woSetPhases` → `woStartSideForSet`) uses it for set 1 and flips it on odd sets when `swapStart`, so the guided player and the throughout-the-day checklist agree. `woSetNumbers` no longer assumes the first side ever seen starts each pair: a line closes a pair when it is the other side from the line that opened the set (works for left-first, right-first and swapped orders).

#### Picture captions (plan `ExerciseAdditionsPlan.md`, chunk E4)
Each exercise picture (`photos` doc, `targetType 'workoutExercise'`) already had a `caption` field; it is now used. **Editor:** a small **Caption (optional)** box under each picture in the strip (saves when you leave the box; per level, like the pictures themselves) and the flipbook preview shows the caption of the picture that is showing. **View card:** the caption of the current picture sits under the animation. **Guided/self-paced player:** `_woP.captions[key]` (parallel to `_woP.frames[key]`, built only when someone wrote at least one caption; a level that borrows another level's pictures borrows its captions) — the hero picture gets a caption line that changes as the flipbook flips (`wo-flip-cap--player`); the small UP NEXT picture shows no caption. Useful for multi-step moves ("Count 3: do a push-up").

#### Labels: category, source, precaution (plan `ExerciseAdditionsPlan.md`, chunk E5)
Three optional exercise fields: **`category`** (`'push' | 'pull' | 'core' | 'legs' | 'full'`; shown as Push, Pull, Core, Legs & glutes, Full body — separate from Push/Pull, e.g. a plank is Core), **`source`** (free text, up to 60 chars, e.g. "YAYOG" for imported exercises) and **`precaution`** (a safety note). `WO_CATEGORIES` / `woCategoryLabel` in `workout-amounts.js`. **Editor:** a Category dropdown, a Precaution box and a Source box (exercise-wide, under Push / Pull). **Exercises list:** a category chip next to the name and an **Any category** filter (combines with the others). **Start screen:** a ⚠ line under every step (inline for circuit items) whose exercise has a precaution — read live from the exercise, so edits show immediately. **View card:** the ⚠ precaution on top and a "Category · Source" row. **Describe-it** now also returns `category` and an optional one-line `precaution` (only when the move clearly needs one).

#### Import exercises (`#workout-import`, `js/workout-import.js`; plan `ImportPlan.md`)
**Fitness → Exercises → ⬆ Import** reads a JSON file from the person's own computer (format `bishop-exercises-v1`: `{format, source, exercises: [{name, category, pushPull, measure, amount, sideMode, startSide, swapStart, muscles[], equipment[] (strings or {name, description}), precaution, cues[], levels[{label, difficulty, cues[], equipment[], amount}]}]}`; a bare array also works). The file is never uploaded or stored; book-derived data files live in `import-data/` which is **gitignored** (the repo and site are public).
**Review before anything is written:** `_woImpBuild` turns each record into a ready exercise doc and the screen lists them with a checkbox each (exercises you already have by name are unticked), the muscles mapped to your list (`WO_IMPORT_MUSCLES`: pectorals → Chest, deltoids → Shoulders, quadriceps → Quads, core → Abs … ; the book's order is emphasis, so the **first two become ★ main**; unmappable names are listed as "skipped muscles"), a levels chip, **➕ new equipment** (names not in your Equipment list; the file's one-line description is kept), issue chips (no category / muscles / cues), and a **Preview** overlay (every level's cues, precaution, sides). Buttons: Tick all / Untick all / Tick only new ones; **Import N exercises (+ M new equipment)**. A record with several `levels` becomes a multi-level exercise (first level id `base`, top-level cues/equipment mirror the first level / the union, as in the level editor).
**Pictures:** a record may name pictures — `images` (list) and/or `image` on the exercise, and `image`/`images` on a level (file names only). Choose the folder that holds them with **Pictures folder**; files are matched by name (case-insensitive). The review row shows 🖼 *n* pictures (or "x of n — m missing" / "choose the folder"). On import each file is shrunk like an editor picture (`compressImage`, 720 px, ~110 KB) and saved as a `photos` doc (`targetType 'workoutExercise'`, `frameOrder` in list order, `levelId`). Placement: a level's own picture goes to that level; other pictures follow the nearest earlier level picture in the list (before any: the first level). The exercise thumbnail comes from the first level's first picture (or the first picture if that level has none). A named file that isn't in the folder is skipped; the rest still import.
**Writing:** new equipment items and exercises go in 400-op batches; each exercise is stamped `source` (the file's, max 60 chars) and `isSeeded:false`. **Remove an import:** for each source tag found on your exercises the screen offers *Remove all "X" (n)* — it loads every workout's `exerciseIds`, keeps exercises a workout uses, and deletes the rest with their pictures after a confirmation. Entry point is a **⬆ Import** button next to + New Exercise.

#### Ladders (`FormatsPlan.md`, chunk F5)
`step.ladder = {minutes, maxRung}` (default `WO_LADDER_DEFAULT` 7.5 min, rung 12) on a **reps** exercise step (timed exercises get no ladder row): 1 rep, rest, 2 reps, rest, 3 reps … up to a **peak you choose while doing it**, then back down to 1 without repeating the top rung; reaching 1 with time left starts another ladder. The rest after each rung **equals the time that rung took** (at least 3 s). The whole step is a time box enforced by F4's block deadline (`blockId 'l'+stepIndex`). Mutually exclusive with interval sets and timed rounds (turning one on turns the others off; turning a ladder off restores the default sets). The sets editor and *Rest between sets* are hidden for a ladder (a note replaces the sets); *Rest after exercise* stays. **🪜 Ladder format** (next to ⏱ / 🔥) makes every reps exercise a ladder after a confirmation.
**Timeline and clock:** `_woLadderSeq(cap, seconds, downFrom)` makes the rung order (up 1..cap, down cap−1..1, repeated to fill the time; ~2.5 s per rep for the estimate); `_woLadderPhases` builds each rung (work — both sides if each-side — flagged `rungStart`, then a rest `restKind 'ladder'`, `restFromRung`) with `rung`, `ladderDir`, `blockId`, `blockSecTotal` and a generator `ladderGen`. The runner records `R.rungStartedAt` on a rung's first work phase and, when a `restFromRung` rest starts, sets its length to the elapsed rung time (a pause doesn't count). **`R.ladderDown()`** ("Start coming down"): keeps the rest of the current rung (other side, its rest), then **re-plans** the not-yet-run phases of the block (`splice`): down from one below the current rung to 1, then fresh ladders for the time left; a second press is a no-op; hidden at rung 1 and when already coming down; `cb.onRePlan` redraws the screen. The cap (`maxRung`) is where each ladder turns by itself.
**Player:** sub-line "Rung 5 · going up" / "· coming down"; the block line "Ladder time left: 5:12 · End ladder" and a **⬇ Start coming down** button on work and rest screens; at the deadline it beeps and says "Time. Ladder complete." Voice at the start: "Ladder for 7 minutes 30 seconds. Go up one rep at a time, and tap Start coming down when you reach your peak." **Saving:** one set line per rung reached (target = the rung's reps), unreached rungs aren't logged; the session gets `blocks: [{type:'ladder', stepIndex, minutes, peak, rungs}]` and the Finished screen shows "🪜 Ladder: reached 7 reps, 13 rungs in 7.5 min"; records see the peak as "most reps in a set". Ladders (like Tabata) are skipped by the streak/level-up logic. **Start screen:** "Ladder — 7.5 min ladder — 1, 2, 3 … up to a peak you choose, then back down; rest = the time each set took", sets rows hidden. **Day checklist:** one small ladder 1–5–1 (add lines for more). `woBlockSummaries`/`woBlocksHtml` now cover Staplers and Ladders.

#### Stappers (`FormatsPlan.md`, chunk F4)
`circuit.stapper = {minutes}` (default `WO_STAPPER_DEFAULT` 20 min) on a **circuit**: go round the exercises, each with its own reps, **as many times as you can before time runs out**, no planned rest. It excludes the superset interval (turning one on turns the other off); the circuit's *rounds*, *rest between rounds* and *rest after circuit* aren't used (the rounds box is hidden), *rest between exercises* is set to 0.
**Clock — block deadline:** the timeline creates enough cycles up front to fill the time (`ceil(minutes × 60 / seconds per cycle) + 1`, estimating 1.5 s per rep, 2–80 cycles) and tags every phase `blockId`, `blockItems`, `blockSecTotal` (the first work phase also `blockStart`). The runner starts **one deadline** (`R.blockEndsAt`) when the block begins; on every tick, once it passes, `endBlock()` fires `cb.onBlockEnd` (beep + "Time. Stapper complete."), drops the exercise in progress (not counted) and jumps to the first phase after the block (or finishes). Pausing doesn't use up the deadline (`blockRemainingMs`). `R.blockSecondsLeft()`, `R.endBlock()` (the **End Stapper** link, with a confirmation), and `remainingEstimateSec` counts a block as the time left in it. If a fast person uses up the created cycles the workout simply ends.
**Player:** the work screen sub-line reads "Round 3" (no "of n") and a line shows "Stapper time left: 12:34 · cycles done: 5 · End Stapper". Voice: "Stapper. As many cycles as you can in 20 minutes. Go."
**Saving:** set lines are written only for phases that were reached (`woSetLinesFromRun`'s `keepUnreachedBlocks` flag is used only by the day checklist) — so a Stapper never produces dozens of fake "skipped" lines; the run summary counts attempted sets only. The session doc gets `blocks: [{type:'stapper', stepIndex, minutes, cycles, partial, items}]` (`woBlockSummaries`: cycles = rounds where every exercise was done, partial = exercises done in the cut-off round) and the Finished screen shows "🔁 Stapper: 7 full cycles + 2 exercises in 20 min". **Day checklist:** a Stapper is one cycle (add lines for more). **Builder/Start:** a **Stapper** row in each circuit card ("go round the exercises until time is up for [20] minutes"); the estimate is the whole time box; the Start screen shows "Stapper — as many cycles as you can in 20 min".

#### Timed rounds (formerly "Supersets"; `FormatsPlan.md`, chunk F3)
A superset is a **circuit whose rounds start on the interval clock**: `circuit.interval = {seconds, capSec: null}` (default `WO_SUPERSET_DEFAULT` = 4:00, 2 rounds). Per round the exercises run back to back (**Rest between exercises** is set to 0 when you turn it on) and then a rest phase (`restKind 'interval'`, `intervalUnit 'round'`) fills the rest of the interval, exactly like Interval Sets (F1) — the runner's interval clock is the same (`intervalStart` is flagged on each round's first exercise). The circuit's *Rest between rounds* and *Rest after circuit* are hidden and unused while the interval is on; the last round's rest is dropped as usual. Each exercise's phases show "Interval 4:00" in the sub-line. Estimate = `rounds × interval`.
**Builder:** a **Timed rounds** row in every circuit card (a **?** button next to the label opens a popup explaining it with a worked example — `_woTimedRoundsHelp`): checkbox "each round starts on a clock", *every* [4:00] (min:sec, ≥ 10 s) and an **Apply book format** link — the book's recipe after a confirmation: interval 4:00, 2 rounds, exercises back to back, the **first exercise 1–5 slow reps** (range, not to failure, with tempo lower 3 s / pause 1 s / lift 1 s / pause 1 s) and the **others 6–12 reps** (timed exercises keep their time); numbers are editable afterwards. Rep ranges, tempo, levels and sides all work on the exercises inside a superset. **Start screen:** shows "Superset — each round starts every 4:00" and each item's tempo. **Player/voice:** "Round 1 of 2 · Interval 4:00 · Tempo …", then "Rest. Next round in 2 minutes 10 seconds." and "Next round starts when the clock reaches zero".

#### Tabata and Timed Sets (`FormatsPlan.md`, chunk F2)
`step.timed = {workSec, restSec, rounds}` on an **exercise step**: repeat "work for workSec, rest for restSec" that many rounds. Presets `WO_TIMED_PRESETS`: **Tabata** (20 s on, 10 s off, 8 rounds) and **Timed sets** (20 s on, 40 s off, 20 rounds), or custom (work ≥ 5 s, rest 0–600 s, rounds 1–60). A timed step is mutually exclusive with an interval step (turning one on turns the other off; turning timed off restores the exercise's usual 3 default sets via `_woRestoreDefaultSets`). Helpers in `workout-amounts.js`: `woTimedText`, `woTimedPresetKey`, `woTimedRowHtml`.
**Builder:** a **Timed rounds** row (checkbox "Tabata / timed sets", a preset dropdown, and work / rest / rounds boxes); for a timed step the sets editor is replaced by a one-line note ("20 s on / 10 s off × 8 rounds (3:50) — as many reps as you can each round (you count them in the player)") and *Rest between sets* is hidden (*Rest after exercise* stays — the gap before the next exercise; the book suggests ~2 minutes between Tabatas). The **🔥 Tabata format** button (next to ⏱ Interval format) makes every exercise step a Tabata after a confirmation: 8 × 20/10, one "as many as you can" set (weight kept), 2:00 rest after. Estimate = `rounds × work + (rounds − 1) × rest + rest after`. **Start screen:** shows "Tabata — 20 s on / 10 s off × 8 rounds (3:50) — count your reps with +1" and hides the per-set rows.
**Timeline (`_woTimedWorkPhase`):** per round one work phase (`round`/`rounds` set so the screen reads "Round 3 of 8") + a rest phase (`restKind 'rounds'`); the last round's rest is dropped as usual and the step's *rest after* follows. A **reps** exercise gets a timed work phase with `countReps: true`, `failure: true` (as many as you can); a **timed** exercise (plank) is an ordinary timed hold of `workSec`. Each-side exercises alternate sides round by round (right/left/right…, starting from `woFirstSide`) with no switch phase.
**Player:** a counting round shows the countdown ring plus a big rep number, a **+1 rep** button, a **−1**, and "tap anywhere to count a rep" (`_woP.repCounts[phaseIndex]`, reset to 0 when the round starts). When the round ends (by the clock, or DONE) the runner asks `cb.getActual(phase, index)` and the counted reps become that round's set line (`actualAmount`, `failure: true`) — so history shows "Set 1 … Set 8" with reps per round; records/last time work as for any reps set. Voice: "Push-up. Round… as many as you can. For 20 seconds. Go." Timed steps are skipped by the streak/level-up logic (`woEvaluateProgression` and `woProgStepHtml` ignore `step.timed`). Day mode lists the rounds as checklist lines.

#### Interval Sets — the first of the book's workout formats (`FormatsPlan.md`, chunk F1)
`step.interval = {seconds, capSec|null}` on an **exercise step** (not circuits): every set starts on a fixed clock (e.g. every 3:00). The player goes to failure or up to the **work cap** (e.g. 1:30), then **rests for whatever is left of the interval**. Defaults `WO_INTERVAL_DEFAULT` = 3:00 / cap 1:30 (the book's). Helpers in `workout-amounts.js`: `woClockText` (180 → "3:00"), `woParseClock` ("3:00" → 180; a plain number = seconds), `woIntervalText`, `woSayClock`, `woIntervalRowHtml`.
**Builder:** an **Interval sets** row under the tempo row — checkbox "each set starts on a clock", then *every* [3:00] and *work cap* [1:30] (min:sec; a cap left blank = none; an interval under 10 s is ignored). For an interval step the step's *Rest between sets* and *Rest after exercise* rows are hidden (the interval replaces them). The **⏱ Interval format** button (next to + Add circuit) makes **every exercise step** an Interval Set after a confirmation: 3 sets of the range 6–12 reps (timed: 3 sets "as long as you can"), keeping the first set's weight, every 3:00, cap 1:30 — all editable afterwards. The estimate counts `sets × interval seconds`. **Start screen:** shows "Interval sets — every 3:00, work cap 1:30" read-only.
**Timeline:** per set, the work phase(s) (with the left/right pair and short switch as usual) carry `interval` and `capSec`; the first one is flagged `intervalStart`; after the set (including an exercise's last set) comes a **rest phase** `{restKind:'interval', untilIntervalEnd:true, intervalSec}` — the final rest of the whole workout is dropped as usual.
**Runner (`woCreateRunner`):** entering a work phase with `intervalStart` records `R.intervalStartedAt`; entering an `untilIntervalEnd` rest sets its `durationSec` to `intervalSec − time since the set began` (never below 0; a set that overruns the interval gives a zero rest and the next set starts at once); **pausing does not use up the interval** (resume shifts `intervalStartedAt`) or the cap (`capEndsAt` / `capRemainingMs`). `R.capSecondsLeft()` reads the cap.
**Player:** work screen sub-line adds "Interval 3:00"; a "Work time left: 1:23" line counts down and at zero turns red ("Time! Stop and enter your reps"), beeps once and the voice says "Time." — the cap **does not end the set**: you type your reps (the *Did* box from rep ranges) and tap DONE. The rest screen is the normal countdown with "Next set starts when the clock reaches zero". Voice: "Squat. Set 1 of 3. 6 to 12 reps. Up to 1 minute 30 seconds." and on the rest "Rest. Next set in 2 minutes 10 seconds. Up next: …". Day mode just lists the sets (clock features apply to the guided player only). Saved set lines are ordinary lines, so history, records, last time and progression are unchanged.

#### Exercise levels — data layer and editor (`js/workout-levels.js`, `js/workout-level-editor.js`; plan `ExerciseLevelsPlan.md`, chunks L1–L2 built)
An exercise can have a **ladder of levels** (easiest → hardest): `levels[] = {id, label, difficulty 1–4|null, instructions, equipment[], videoUrl, defaultAmount|null, defaultWeight|null, archived}` on the `workoutExercises` doc. An exercise **without** `levels` is read as one level `{id:'base'}` built from its own fields (`woLevelsOf`), so nothing is migrated and one-level exercises show **no** level UI anywhere. When there are levels the top-level `equipment` (union of levels), `instructions` and `videoUrl` (first level) are kept as mirrors so older readers and list filters still work. Pictures (`photos` docs) carry an optional `levelId`; a missing one means `'base'`. **My level** is personal: `userCol('workoutMyLevels')`, doc id = exerciseId, `{levelId, updatedAt}` (in the backup list; removed when the exercise is deleted); `woMyLevelId(ex)` falls back to the easiest active level. Helpers: `woLevelsOf`, `woActiveLevelsOf` (non-archived), `woIsMultiLevel`, `woLevelById`, `woLevelDisplay` ("Level N" when unnamed), `woFrameLevelId`, `woRecordKey` (exercise|level, old lines = base), `woLoadMyLevels/woSetMyLevel/woClearMyLevel/woNeedsMyLevel`, `woResolveLevel(step, ex)` (pinned → that level, or nearest easier if archived, or my level if gone; otherwise my level).
**Editor:** exercise-wide fields stay on top (name, measure, default reps/weight, sides, push/pull, muscles). Below them `#woeLevelGroup` (redrawn on its own, so typed top fields are never lost) holds equipment, cues, video and pictures for the **active level**. A one-level exercise shows those plus **＋ Easier version / ＋ Harder version**. Adding a version creates **tabs** ("1. Knees bent …"); each level then also has a **Level name**, **Difficulty** (1 easiest … 4 hardest), and optional **default reps/seconds** and **default weight** overrides (blank = the exercise's). New levels start with a copy of the active level's cues and equipment. **◀ ▶** move a level easier/harder; **Archive level** hides a saved level (kept for history; at least one stays active); **Remove level** is offered only for a level added in this editing session and not yet saved. A **My level** line (existing exercises) shows your level and **Make this level my level** saves it immediately. Pictures are per level (new pictures are stamped with the active level; reordering stays within the level; the list thumbnail is the first level's first picture). Renaming or deleting equipment in the equipment manager applies to every level. Saving writes `levels` only when there is more than one; collapsing back to one level deletes the field. The Exercises list shows an **N levels** chip.
**Workout steps (L3):** a step (and each circuit item) of a **multi-level** exercise carries `levelMode` — `'mine'` (default; a missing field means mine) or `'pinned'` plus `levelId`. One-level exercises never get these fields. In the builder a multi-level step shows a **Start at** dropdown (steps: its own row under the title; circuit items: inline) with **My level (current level)** and each active level; choosing a level pins it. New steps start as *My level* and take that level's default reps/weight (falling back to the exercise's). The exercise picker shows "· N levels" for such exercises. When a saved workout is opened, `woSyncLevelModes` moves any pinned level that was archived/removed to the nearest easier level and shows a banner ("N steps pointed at a level that was archived or removed… Save to keep the change"); steps of an exercise that is no longer multi-level lose their level fields. Copy-as-new keeps the settings. Until the player chunk (L5) the guided player only shows my level's pictures for such exercises.
**Start screen (L4, `js/workout-start-levels.js`):** for a workout with multi-level exercises, (1) a **"Which version can you do?"** card appears once for each such exercise that has a step following My level and no saved level — radio list of the active levels (easiest preselected) with each level's first picture and difficulty; the answer is saved to `workoutMyLevels` when you tap **Start** (an unanswered question counts as the easiest level; Cancel saves nothing). (2) Each multi-level step (circuit items inline) shows a **Level today** dropdown preselected to the level it will play — pinned → its level, otherwise the first-time answer or my level — with ★ on my level. Changing it applies to today only (`_woS.runLevels`, keyed by step path; the saved workout is never changed); **Make this my level** appears when the chosen level differs from my level and saves it immediately. (3) At Start, the **run copy** of the steps (guided/self-paced session and the throughout-the-day record) is stamped with `runLevelId` and `runLevelLabel` (`woStartApplyRunLevels`); one-level exercises get nothing. Saved pinned levels that were archived are quietly moved to the nearest easier level when the screen opens. The player does not use the stamp yet (chunk L5).
**Player and saving (L5):** timeline phases (work and switch) carry `levelId` / `levelLabel` from the step's `runLevelId` / `runLevelLabel` (workout-player.js `_woSetPhases`). The guided/self-paced player shows the level as the first item of the sub-line (and in the UP NEXT meta), loads pictures **per level** (`_woP.frames` keyed `exerciseId|levelId` for multi-level exercises, plain `exerciseId` otherwise; a level with no pictures borrows the nearest level that has some) and speaks "Push-up, Chair" (`woSpokenName`, also used by the "next" voice command). `woSetLinesFromRun` stores `levelId` and `levelLabel` on each set line (a snapshot, so history stays readable after renames; absent = one-level/base). Throughout-the-day lines are built the same way, and the checklist groups and labels by exercise **and** level. The Finished screen, the exercise-activity summary and manual "Add line" use `woLineName` ("Push-up · Chair") and the added line takes my level (`woLevelFieldsFor`). `woSetNumbers` now counts sets per exercise **and level** (`woRecordKey`; left/right pairing unchanged). Records, last-time and exercise history are per level (see below).
**Records, last time and history per level (L6):** `woComputePRs` keys prior and current bests by `woRecordKey` (exercise + level; a line with no level counts as `'base'`), so a Floor push-up is never compared with a Wall push-up; each PR carries `levelId`/`levelLabel` and the banner reads "ZZ Push-up · Floor — most reps: 8 reps (was 5 reps)". The Start screen's **Last time** line (`_woLastTimeMap` → `{byLevel, any}`, `_woLastTimeHtml(step, path)`) shows the most recent time **at the level the step will play today** and updates when you change *Level today*; if you have never done that level it shows the latest time at another level, labelled "Last time (at Wall): …". The exercise **History** page (`#workout-exercise-history/:id`) gets a **Level** selector for multi-level exercises — "All levels together" or one level (default = my level; archived levels appear only if they have history); stats, chart, records (🏆) and the sessions table are computed for the chosen level only (`woExerciseHistory(sessions, id, levelId)`).
**Progression with levels (L7, `js/workout-progress.js`):** for a step of a multi-level exercise the streak belongs to a level — `step.streakLevelId` is stamped from the level played; playing a different level restarts `successStreak` and `missStreak`. `missStreak` counts finished sessions below the Current numbers in a row (multi-level only). On the Start screen (`woSuggestLevelMove`): after `levelUpAfter` good sessions at the level the step will play today, a green card **⬆ Ready for the next level** offers *Current → next active level* (the old reps/weight suggestion is replaced while a harder level exists; at the top level it falls back to reps/weight); after `levelDownAfter` (setting, default 3, 0 = never) sessions below target a card **⬇ Maybe go easier** offers the previous active level. A suggestion is hidden if the streak belongs to another level. **Accept**: a step that follows *My level* moves my level (`workoutMyLevels`) and clears today's override; a *pinned* step moves its pin (saved to the workout); either way `successStreak`/`missStreak` reset, `streakLevelId` is the new level, and the sets keep their numbers (the card says so). **Not yet** hides it for this visit. The streak line reads "N of M good sessions toward the next level (at Chair)". The Progression settings overlay gains **Suggest an easier level after** (0 allowed). One-level exercises are unchanged.
**View card:** an exercise with levels shows one tab per active level (starting on your level, marked ★) with that level's pictures, default, equipment, cues and video; the "Level N of M · difficulty" line sits above the pictures.

#### View exercise (`js/workout-view.js`)
`woViewExercise(exerciseId)` opens a **read-only card** (`#woViewOverlay`, z-index above the picker so the picker underneath is untouched): name + Push/Pull badge, the pictures as a flipbook (frames loaded once per page visit, cached in `_woViewFrames`), default amount/weight, how it is done (both / one side then other with start side / alternating), muscles (★ main) followed by a **body map** (`woBodyMapHtml` in `js/workout-bodymap.js`: a stylised front and back figure, hand-drawn SVG, one shape per default muscle id in `WO_BODY_FRONT` / `WO_BODY_BACK`; main targets strong teal, also-works light teal, the rest grey; hover shows the muscle name; omitted when no target has a shape — e.g. only Cardio, or muscles you added yourself, which still show as chips), equipment, cues, video link, **Close** (also click outside / Esc) and **Edit exercise ↗** (opens `#workout-exercise/:id` in a new tab so unsaved builder edits are safe). Entry points: a **👁 View** chip on each row of the exercise picker (clicking it views; clicking elsewhere on the row still picks), a **👁** button on every exercise step and circuit item in the builder, and a **👁** on every step/circuit item on the Start screen (`data-view-ex`). Nothing is changed or saved.

#### Describe it — LLM exercise builder (`js/workout-ai.js`, New Exercise only)
A **✨ Describe it** box sits at the top of the New Exercise form: a free-text description plus **Fill in the form**. It reads the LLM settings (`settings/llm`, same provider/endpoint pattern as the Places import; `max_completion_tokens`) and sends the description with the person's muscle list (id/name/area), equipment list with descriptions (`woEquipmentForLLM()`) and existing exercise names. The reply is one JSON object (name, measure, amount, usesWeight/weight, sideMode, startSide, pushPull, equipment, newEquipment[{name,description}], muscles[{id,main}], cues[], guesses[], similarExercises[]). `_woAiApply` validates every value against the real lists (unknown muscle ids dropped, equipment matched case-insensitively to the list, enums defaulted); push/pull is lower-cased and trimmed, and if it is missing or unusable the form shows Neither plus a note "The AI did not say push or pull - choose it below" (the prompt marks pushPull as required with push/pull examples) and writes it into the working copy `_woEdit`; the form re-renders as the **preview** — nothing is saved until **Add Exercise**. Under the box: a **➕ Add new equipment** tick box per new item (on by default; ticking toggles it on the exercise), a **possible-duplicate** line listing exercises it thinks are the same, each with a 👁 View chip so you can compare (the prompt sends each existing exercise's name, equipment and first cues, and says a variation with different equipment or body position is NOT the same — e.g. bench dips vs parallel-bar dips) and the LLM's "Guess:" lines. **Levels:** the answer may include `levels[]` (2–6 items easiest → hardest: `label`, `difficulty` 1–4, `cues[]`, `equipment[]`, `amount`) — only when the description clearly names several versions of the same move (e.g. "against a wall, then on a chair, then on the floor"); otherwise the array is empty and the exercise is a normal one-level exercise. `_woAiApply` validates it (labels trimmed to 40 chars, difficulty clamped, equipment matched to the person's list, an `amount` equal to the main one dropped), builds `_woEdit.levels` (first level id `'base'`, new ids for the rest, `savedLevelIds` empty because nothing is saved yet), mirrors the first level into the top-level cues/equipment and adds a note "Created 3 levels (Wall → Chair → Floor) — check each tab." The editor then opens with the level tabs. New-equipment tick boxes work across levels: ticked = on any level (a tick adds it to the level being edited), unticked = removed from every level. On save, `woAiBeforeSave` adds any equipment name not yet on the list to `workoutEquipment`, with the LLM's one-line description. Errors (no provider, HTTP failure, unreadable answer) show next to the button and leave the form alone. Pictures are still added afterwards.

#### Equipment list (exercise editor → Equipment → Edit)
Equipment has its own list in the `workoutEquipment` collection (via `woLibCol`; fields `name`, `description`, `createdAt`; in the settings backup list). The first load fills it from the starter presets plus every name already used on an exercise (flag doc `workoutMeta/equipment`; a deleted item is never re-seeded). Exercises still store equipment **by name** in `equipment[]`. In the editor's Equipment pane the chips come from this list; **Add** adds a name to the list too, and **Edit** (next to Add) opens an overlay listing all equipment with an Edit button each, plus **+ Add equipment**. The edit form has **Name** and a large **Description** box (8 rows). **Rename** updates every exercise that used the old name (and the open editor). **Delete** asks first, naming how many exercises use it, then removes it from all of them (`_woChangeEquipmentOnExercises`) and deletes the item. Duplicate names (case-insensitive) are refused. `woEquipmentForLLM()` returns names + descriptions for the planned describe-an-exercise LLM builder. Workouts do not store equipment, so nothing else changes.

#### How an exercise is done — both / one side then the other / alternating
Each exercise has `sideMode` (with the older `eachSide` boolean kept in step: true only for "each") and `startSide`:
- **Both together** (`'both'`, default — push-up, squat): one set, no sides.
- **One side, then the other** (`'each'` — lunge, one-arm row, side plank): every set runs on one side, a 5-second **Switch sides**, then the other side; each side is its own set line (`side: 'left'|'right'`) but they share one set number. **Start with** Left or Right (`startSide`, default left) sets which side comes first in the player.
- **Alternating sides** (`'alternate'` — alternating curls): one continuous set, swapping every rep; the reps are per side. The timeline is the same as "both", but the player shows "↔ alternate sides" and says "Alternate sides.", and the builder/Start screen show an **Alternating** badge.
Badges: "Each side" (· "right first") and "Alternating" on exercise cards (meta line), builder steps and the Start screen. A workout step copies the setting when it is created, but it is **refreshed from the live exercise** whenever the builder or the Start screen opens the workout (`woSyncSideModes`), so changing an exercise's "How is it done?" carries into workouts that already use it. Set numbering on history records works whichever side came first.

#### Exercise pictures / frames (chunk 1.5)
A motion is shown by **2–4 frames** (start / middle / end). Each frame is a doc in `photos` (via `woLibCol('photos')`) with `targetType: 'workoutExercise'`, `targetId` = exercise id, `frameOrder` (display order), `imageData` (Base64 JPEG, longest side ≤720 px, ≈≤110 KB via `compressImage`), empty `caption`. The first frame is also copied to the exercise doc as `thumbData` (300 px thumb) so the list shows thumbnails without extra queries; it is re-synced whenever frames are added, deleted or reordered.
- **Editor → Pictures** (existing exercises only): a **flipbook preview** (cycles the frames every 0.8 s), a frame strip (number badge, ◀ ▶ to move earlier/later, ✕ to delete with confirm), and **📷 Camera** (forces the camera on phones), **🖼️ Gallery** (multi-select; a single image goes through the shared crop preview first), **📋 Paste** (Chrome "Copy image" → Paste; same clipboard handling as other photo sections).
- **✂ Crop** (button on each saved picture): opens the shared crop tool straight in crop mode; **Apply Crop** replaces the picture in place (same position in the sequence, recompressed to the frame size limits) and refreshes the list thumbnail if it was the first frame; Cancel leaves it unchanged.
- **New exercise**: after **Add Exercise** the app opens that exercise's editor (green "Exercise added" banner) so pictures can be added immediately.
- **Delete exercise** also deletes its frames. Reusable helper for the video/GIF grabber: `woAddFrameData(dataUrl)`.

#### Frames from video / GIF (chunk 1.6)
**🎞️ From video / GIF** button in the editor's Pictures section (label says "/ GIF" only when the browser has `ImageDecoder`, i.e. Chrome/Edge/Chromebook/Android Chrome; otherwise video only). Opens a **chooser overlay** with **📋 Paste from clipboard**, **📁 Choose a file** and Cancel. **Paste** works three ways: press **Ctrl+V** while the overlay is open (a copied GIF/video *file* from File Explorer arrives in `clipboardData.files`), tap the Paste button (`navigator.clipboard.read()` looking for `image/gif` or `video/*`, with permission), or paste a web address ending in .gif/.mp4/.webm/.mov — it is fetched (`_woGrabFromUrl`; sites that block cross-origin downloads show a "save the file, then choose it" message). Right-click → **Copy image** on a web GIF also works: Chrome puts the flattened still on the clipboard *and* `text/html` containing `<img src="…">`; `_woImgSrcFromHtml` extracts that address (checked before the still and before plain-text URLs, in both the Ctrl+V path and the Paste button) and `_woGrabFromUrl` fetches the animated original. It fails only when the host blocks cross-origin downloads (CORS), which shows a "Save image as…, then Choose a file" message. A pasted still with no usable address is refused with a pointer to the normal Paste button. The listener is removed when the overlay closes. Then the usual grabber opens. Nothing from the source file is stored — only the grabbed stills (same size/compression limits as other frames, saved via `woAddFrameData`, in order).
- **Video**: pick a clip (e.g. a phone video of one rep) → preview with a scrubber → **📸 Grab this frame** (repeat at start / middle / end) or **✨ Auto 3 frames** (at 5 %, 50 %, 95 % of the clip) → grabbed stills appear in order with **✕ Remove** → **Add frames**.
- **GIF**: pick a GIF → up to **4 evenly spaced stills** are decoded → tap a still to leave it out → **Add frames**. A GIF that can't be decoded shows "That GIF could not be read."
- Cancel closes the overlay without saving.

#### Workouts list (`#workouts`, chunk 1.7)
Breadcrumb Life › Fitness › Workouts. **+ New Workout** → `#workout/new`. Search box + **Show archived**. Cards (tap → builder; the **▶ Start** pill on the right of each non-archived card opens the Start screen): 🏋️ icon, name, optional Archived badge, a meta line "N exercises · ~X min · Push a · Pull b", area chips (Upper Body / Core / Lower Body / Cardio — from the ★ main targets of the workout's exercises, falling back to all targets), and the description. Empty state invites you to build the first workout. Loads `workouts`, `workoutExercises` and `workoutMuscles` via `woLibCol()`.

**Workout tags (Programs plan P1, `ProgramsPlan.md`).** Workouts have optional **`tags`** (and a **`source`**, set by imports) exactly like exercises: the builder has a **Tags** box (comma-separated, under Notes), the **Workouts list** shows each workout's tags as small labels and the same **tag chips** (only / hide, shared with the Exercises list — one filter, remembered on this device) under the search box. `woExTags`/`woTagPass`/`woTagChipsHtml` in `workout-tags.js` work on any record with `tags`/`source`/`archived`.

#### Programs (`#programs`, `#program/:id|new`, `js/programs.js`; plan `ProgramsPlan.md`, chunk P2)
A **program** is a template made of workouts you already have: **weeks → days → one workout or a rest day**. Doc `programs`: `name`, `description`, `source`, `tags[]`, `archived`, `weeks[{from, to, block, note, days[{label, workoutId|null}]}]`, `createdAt`, `updatedAt`. `from..to` lets one block cover several weeks (the same days repeat); `workoutId` null = rest day. In the backup list.
**Hub:** the Fitness hub's Programs tile (right column, last row) opens **#programs**. **List:** search, **Show archived**, the shared tag chips (`workout-tags.js`), cards with tag labels and "N weeks · N training/rest days"; **+ New Program**.
**Editor:** Name (required), Notes, Tags (comma-separated; a `source` counts as a tag), then **Weeks and days**. Each block card has **From week / to week**, a **Block name**, **↑ ↓ ⧉ ✕** (move, duplicate to the next free weeks, remove after a confirmation), and its day rows: a **day label** (default "Day N"), a **workout dropdown** (all your workouts A–Z, archived ones marked, or **— Rest day —**), **↑ ↓ ✕**, and **+ Add day**. **+ Add weeks** appends a block after the last week. A day pointing at a workout that no longer exists shows a warning banner. **Save** checks: a name, at least one block, each block has "to" ≥ "from" ≥ 1 and at least one day, and **no two blocks overlap**; it saves blocks in week order. Edit mode also has **Archive/Unarchive** and **Delete** (the workouts are not deleted). **Program overview (`#program-view/:id`, chunk P5).** A program card on `#programs` now opens this page (the editor is its **✏ Edit** button; the editor has a **📅 Overview** button back, and the run card's program name links here). It shows the name and notes, a **status box** (in progress / paused with the next-up day and **Open the run card**; or "not started" / "last run finished|ended — N of M days logged" with **▶ Start program / Start again**), a **progress bar** ("N of M days"), and the **weeks as rows** (`Wk 1 … Wk 10`) of **day chips** grouped under each block's name. The run shown is this program's active/paused run, otherwise its latest finished/ended one, otherwise none (all chips plain). Chip look: ✓ green = done or rest day done, struck-through grey = skipped, ▶ blue bold = next up, white = upcoming, dashed border = a rest day; status comes from the run's `log` by (week, day), next-up from `position`. **Tapping a chip** opens a read-only preview (`_progPreviewDay`): the day's workout name, ~time, notes, its exercises and circuits, **▶ Start this workout** (opens the start screen) and Close — or "Rest day" / "workout no longer exists".

**Finished card and next program (chunk P7).** Programs have an optional **`nextProgramId`** / **`nextProgramName`** (the editor's **After this program, suggest** dropdown of your other programs; the program import stamps `nextProgramName` for the book's chain: YAYOG Basic → 1st Class → Master → Chief, resolved by name when needed, so the order of importing doesn't matter). `_progNextFor(p, list)` finds it (id first, then name; archived ones ignored). When the last day is logged the run card shows "🎉 You finished <program>!" with the days done / skipped and about how many weeks it took, a hint that the book suggests a week or two of rest, and: **▶ Start <next program>** (only if one is set), **↻ Restart <this program>**, **Just finish** (closes the run, nothing starts) and **◀ Back one day**. Restart and Start-next close the run as `finished` first, then start the new run (so no "end the current run?" question). The program **overview** of a program whose last run finished offers **▶ Start <next>** next to **Start again**, with the rest hint. No automatic bumping of exercises: the four level programs do that job.

**Program import (`#program-import`, `js/program-import.js`, chunk P6).** **Programs → ⬆ Import** reads a `bishop-programs-v1` file from the person's own computer (`{format, source, programs[{name, description, weeks[{from, to, block, days[{label, workout}]}]}]}`; `workout = {name, format: 'ladder'|'interval'|'tabata'|'superset'|'stapper', items[] | pairs[] | cycle[]}`; an item is `{exercise, level?, levelFromBook?, pauseBottomSec?, pauseTopSec?, note}` or `{exerciseMissing, note}`). The prompts that produce these files are `import-data/PromptProgram-*.md` (local, gitignored, with `ProgramExerciseReference.md`). **Matching:** `exercise` is found by name in the person's library (case-insensitive, archived ignored) and `level` by label among the exercise's levels; an unmatched item is left out of its workout and listed as a problem. A level is **pinned** (`levelMode 'pinned'`, `levelId`) only when `levelFromBook` is true; otherwise the step follows **my level**. `pauseBottomSec`/`pauseTopSec` become the step's `tempo.pauseBottom`/`pauseTop`. **Formats** are built exactly like the builder's format buttons: *ladder* = a 7.5-minute ladder per reps exercise (timed exercises left as they are); *interval* = 3 sets × 6–12 reps (timed: failure) every 3:00 with a 1:30 cap; *tabata* = 20 s on / 10 s off × 8, one set counting reps, 2 min rest after; *superset* = **one circuit per pair** (rounds start every 4:00, 2 rounds; first exercise 1–5 reps with tempo 3-1-1-1 where a named pause replaces that part, second 6–12 reps); *stapper* = one circuit, `stapper.minutes` 20, rounds 1, each item's reps from the file. **Review:** one row per program (tick; unticked with "already have a program with this name" if the name exists), "N week blocks · N workouts · N exercises matched", a problems badge or "everything matched", and a **Preview** overlay (every week, day, format and exercise, ⚠ lines for problems; [brackets] mark pinned levels). **Import** writes each day as a workout (400-op batches; `source` = the file's, `tags []`, `description` = the format plus the book's own wording for the day, `estimatedSeconds`; a day with no buildable exercises becomes a rest day) and then the program pointing at them, both stamped with the source so the shared tag filter (`yayog`) can hide them. **Remove an import** lists each source with its program and workout counts and, after a confirmation, deletes every program and workout with that source and any run of those programs. Import the exercises first.

**Following a program (chunk P3).** A **run** is one pass through a program: `programRuns` doc `{programId, programName (snapshot), status 'active'|'paused'|'finished'|'ended', startedAt, updatedAt, finishedAt?, position {week, day}, log[{week, day, label, workoutId, kind 'done'|'skipped'|'rest', date, at}]}` (in the backup list). `_progSlots(p)` lays the program out day by day (a block covering weeks 1–2 with 4 days gives 8 slots); `position` is the **next-up** slot (week number + day index inside the block) and `_progIndexOf` finds it again even if the program was edited. **Starting:** a **▶ Start** pill on each non-archived program card and **▶ Start program** in the editor (saved version); if another run is active or paused it asks to end that one first (one run at a time). **Run card** at the top of `#programs`: "Next up: <day label> — <workout name | Rest day>", "Week W of N · block · day X of Y · last: trained/skipped <date>", and buttons **▶ Start workout** (opens `#workout-start/:id`), **✓ Mark done** (or **Rest day done**), **Skip**, **◀ Back** (undoes the last logged day and returns to it, also after the end), **⏸ Pause / ▶ Resume** (paused hides Start/Done/Skip) and **End** (confirmation; status `ended`). Done and Skip both advance `position`; after the last day the card becomes the **finished card** (chunk P7, below). **Fitness hub:** `progShowRunCard('page-exercise')` puts a small "📅 <program> — Week W · <day> — <workout>" card (link to `#programs`) under the heading, like the workout-in-progress card. **Finishing a workout marks the day done (chunk P4).** When a workout is saved — a guided or self-paced run (`woSaveFinishedWorkout`, workout-player.js) or a day checklist (`_woDayFinish`, workout-day.js) — `progMatchWorkout(workoutId)` checks whether it is the **next-up day of the active run** (a paused run does not count; starting it from the Workouts list or the run card makes no difference). If it matches, the saved session gets `programRunId`, `programName`, `programWeek` and `programDay` (the day label), and `progCompleteFromSession` logs the day (`kind 'done'`, with `sessionId`) and moves `position` to the next day. A workout that is not the next-up day, or any workout when no run is active, is saved as before. These calls are wrapped so a program problem can never stop a workout from saving. **History:** the Workout History cards show a `📅 <program> · Week W · <day>` label; the **Finished Workout** screen shows "Counted toward <program> — Week W · <day>. See what's next". Deleting a workout from History does **not** undo the program day — use **◀ Back** on the run card. **✓ Mark done** stays for days done another way. A run whose program was deleted shows "no longer exists" with **End this run**.

#### Workout builder (`#workout/new`, `#workout/:id`, chunk 1.7)
Fields: **Name** (required), **Notes** (a roomy box: up to 656 px wide, never wider than the form, and 64 px tall; still drag-resizable), then the **Exercises** list and **+ Add exercise** (the picker, `_woOpenExercisePicker`, has a checkbox on every row: tap rows to tick several — ticks survive changing the search/filters — then **Add selected (N)** adds them all in the order ticked, as steps, or as items when the picker was opened from a circuit's **+ Add exercise to circuit**; the Workout History "add a line" picker passes a callback and still picks one exercise per tap). A one-line hint under **+ Add exercise / + Add circuit** says what a circuit is (a group done one after another, repeated for rounds). A summary line under "Exercises" shows count, estimated time, Push/Pull tally and areas. **+ Add exercise** opens an overlay picker (search, area filter, **muscle** filter (grouped by area, narrows to the chosen area; ★ main-target matches listed first), Push/Pull filter, equipment filter (equipment used by your exercises); archived exercises hidden) — tapping an exercise appends a step using the exercise's defaults (3 sets of its default reps/seconds/weight).
Each **step** card shows: number, exercise name, Push/Pull badge, "Each side" badge, and buttons **↑ ↓** (reorder), **⧉** (duplicate) and **✕** (remove). Below: the **quick sets row** — `[N] sets × [amount] reps|sec @ [weight] lb` (weight only for weighted exercises) — which rewrites every set; and two rest editors, **Rest between sets** (default Timed 45 s) and **Rest after exercise** (default Timed 60 s), each **Timed** (seconds) or **Tap when ready**.
Buttons: **Create Workout / Save** (needs a name and ≥1 exercise), **Cancel**, and in edit mode **Copy as new** (creates "<name> (copy)" with Current reset to Base and no progression history, then opens it), **Archive/Unarchive**, **Delete** (confirm; Workout History is kept). Edits stay local until Save.
**Estimated time** = per set (seconds as set, or reps × 3 s; doubled for Each-side exercises) + rests (Tap-when-ready counted as 30 s); display only.
**Workout doc** (`workouts`): `name`, `description`, `steps[]`, `exerciseIds[]` (every exercise used — drives the "in use" check), `estimatedSeconds`, `archived`, `createdAt`, `updatedAt`. **Exercise step**: `type:'exercise'`, `exerciseId`, `exerciseName` (snapshot), `measure`, `eachSide`, `usesWeight`, `sets[{amount,weight}]` (**Current** numbers — what the player uses), `baseSets[]` (**Base** — as built), `restBetweenSets{mode,seconds}`, `restAfter{mode,seconds}`, plus progression fields `successStreak`, `lastDoneDate`, `previousBestSets`, `comeback` (unused until Phase 5). Editing the sets in the builder resets both Base and Current and the success streak; editing rests does not. Circuit steps are described below (chunk 1.8).
**Deleting an exercise that a workout uses** is blocked: the app lists the workouts and offers to **Archive** the exercise instead.

#### Builder additions (chunk 1.8)
- **Width**: the builder page (`#page-workout`) uses the full width of the content area instead of the generic 560 px form cap — `.app-main` for that page is capped at 1200 px (via `:has(#page-workout:not(.hidden))`) so steps and circuit rows grow and shrink with the window and don't wrap on a computer. The 👁 view-exercise button is a fixed 34 px wide (it no longer stretches to fill the row). **Circuit rows line up in invisible columns** on windows ≥ 900 px: the circuit's `.wo-items` container is a CSS grid and each `.wo-item` a subgrid (chevron · name · badges · 👁 · level · reps/weight · buttons), so every row shares column widths; optional pieces (👁, level dropdown) keep an empty slot so nothing shifts, a long name truncates with “…”, and the Tempo row spans the full row. Below 900 px (phone) rows wrap as before.
- **Customize sets**: under the quick row, **Customize sets** expands the step into one row per set — `Set n  [amount] reps|sec  [weight] lb  ✕` — plus **+ Add set** (copies the last set). The step stays in this per-set view whenever its sets differ (e.g. 10 @ 25 / 5 @ 45 / 3 @ 60) and shows "(sets differ)"; **Back to quick entry** appears only while all sets match. Editing any set rewrites Base and Current and resets the success streak. The expanded/collapsed view is a UI flag only (never saved).
- **Circuits** (**+ Add circuit**): a group of exercises done back-to-back and repeated for N **rounds** (1–20). Each exercise in a circuit has **one set per round** (amount [+ weight]) and no rests of its own; the circuit has three rest editors — **Rest between exercises** (default Timed 15 s), **Rest between rounds** (60 s), **Rest after circuit** (60 s) — each Timed or Tap when ready. Items have ↑ ↓ ✕; **+ Add exercise to circuit** opens the same picker. A circuit with no exercises can't be saved. Circuit doc: `{type:'circuit', section, rounds, items:[exercise steps], restBetweenItems, restBetweenRounds, restAfter}`. Time estimate per circuit = (work of one round + rests between exercises) × rounds + rests between rounds + rest after.
- **Warm-up / Main / Cool-down**: every top-level step and circuit has a **part** dropdown (stored as `section`, default Main). It labels the step; the player will announce it.
- **+ New exercise** (in the picker): quick form — name, Reps/Time, default amount, uses weight (+ default weight), each side, Push/Pull — creates a library exercise (no muscles, cues or pictures yet; add them later in Exercises) and immediately adds it to the workout (or the circuit).
- **Alternate hint**: a 💡 line under the summary appears when **3+ pushes (or pulls) in a row** work the same body area — "Exercises 1–3 are all pushes for Upper Body. Consider alternating with a pull (e.g. Pull-up, Bicep curl)." Suggestions are non-archived exercises of the opposite type in that area. Never blocks saving.
- Summary line, list cards, `exerciseIds[]` and the in-use delete guard all count circuit items too; list cards add "N circuits" when present.

#### Workout timeline engine (`js/workout-player.js`, chunk 2.1 — no screen yet)
Two layers the guided player (2.3) will sit on.
- **`woBuildTimeline(workout, {getReadySec})`** turns a workout doc into a flat list of **phases**: `getready` (10 s), `work`, `switch` (5 s), `rest`. Each work phase carries exercise, set n of N (or round n of N for circuits), reps/seconds, weight, side, section. Rules: a **timed** exercise counts down (`durationSec`), a **reps** exercise has `durationSec: null` and waits for Done; **Each side** exercises run the set twice (left → 5 s switch → right); rests use the step's Timed/Tap setting (a zero-second timed rest is skipped); rest-between-sets follows every non-final set and rest-after follows the last; circuits go round by round with rest-between-exercises, rest-between-rounds (not after the last round) and rest-after; **rests after the final exercise are dropped**. `woNextWork()` finds the "UP NEXT" exercise for rest screens.
- **`woCreateRunner(phases, {onPhase, onTick, onDone}, {now})`** is the clock: states idle → running ⇄ paused → done. A timed phase stores *when it ends* (not a ticking counter), so pausing, background tabs and throttled timers can't drift it. Controls: `start`, `tick` (called ~every 200 ms), `pause`, `resume`, `done` (finish a reps set / tap rest, or end a timed phase early — logged as done), `skip` (logged as skipped), `back` (re-runs the previous phase), `addTime(sec)` (+15 s / "more time"), `end` (finish the workout now). Records one result per work phase (`done` | `skipped`; re-running a phase after Back overwrites it). Helpers: `current`, `secondsLeft`, `nextWork`, `elapsedMs` (excludes paused time), `remainingEstimateSec`.

#### Start screen (`#workout-start/:id`, `loadWorkoutStartPage` in `js/workout-player.js`, chunk 2.2)
Breadcrumb Life › Fitness › Workouts › Start. Reached from the **▶ Start** button on each (non-archived) workout card and from **▶ Start** in the builder's button row (edit mode — it starts the *saved* version, not unsaved edits). Shows the workout name and "N exercises · about X min" (includes the 10 s get-ready). A bold red reminder under the workout name reads "Turn off Notifications and turn up volume" (the phone's mic chime for voice commands is on the notification volume and can drown out the app's beeps; a web page can't change phone volumes itself). Fields:
- **Date** — defaults to today; can be set to an earlier date to back-fill (max = today).
- **Mode** — **🎬 Guided** (selected), **✅ Self-paced** (chunk 3.1), and **🌤️ Throughout the day** (disabled, "coming soon").
- **Accidental-exit guards (player)**: `loadWorkoutRunPage` pushes an extra history entry (`{woGuard:true}`) so the first Back press only pops it; `_woP.popHandler` then pauses the runner and `confirm`s — OK = `R.end()` (saves the partial workout via the normal finish path), Cancel = re-push the guard and resume. A `beforeunload` handler warns on refresh/close. `window._woSession` is cleared when a run finishes so Back from the Finished screen can't restart it. In-app navigation away (links, `hashHandler`) calls `R.end()` with `_woP.leaving = true`: `_woPlayerOnDone` then saves the partial run silently via `woSaveFinishedWorkout` (only if at least one set was done) and does not open the Finished screen or speak.
- **Coming-up display & form (player)**: while working, a **NEXT** line lists the next 3 *different* exercises by name (`woNextExercises`; consecutive sets of one exercise count once); on rest/switch/get-ready screens the UP NEXT card also shows the band color (`bandLabel`) and a **THEN** line lists the 2 after it. The voice says band color wherever it says weight (`_woSayPhase`) and, once per visit to an exercise (`_woV.lastVisit`), "After this: <next exercise + target>" or "This is the last exercise." **📖 Form** button (`woShowFormOverlay`, `#woFormOverlay`) shows the exercise's (or current level's) `instructions` cues — of the current exercise, or the upcoming one on rest screens; it pauses a running timer and resumes on close; **🔊 Read aloud** speaks them (`woFormSpeech`). Voice command `describe` (also form / how / how to / instructions / explain / cues) speaks them with no pause.
- **Voice** — "Speak the exercise names and countdowns" and "Voice commands" checkboxes; remembered per device in `localStorage.woPlayerPrefs`. Voice commands are disabled with an explanation when the browser has no speech recognition (`woSpeechRecognitionCtor()` → `SpeechRecognition` / `webkitSpeechRecognition`; i.e. not iPhone Safari).
- **Body map** — under the "N exercises · about X min" line, one front + back figure showing every muscle the workout works (`woWorkoutTargets` in `js/workout-bodymap.js`: a muscle is dark/main if it is a ★ main target of ANY exercise in the workout, otherwise light/also-works); redrawn with the estimate whenever numbers change; hidden when no exercise has muscles with a shape.
- **Last time** (chunk 3.2) — under each exercise (and each circuit exercise) a teal line shows what you did the last time you did that exercise in **any** workout: "Last time: 3×12 @ 25 lb · Oct 17", or a pyramid as "10 @ 25 / 5 @ 45 / 3 @ 60 lb". Built from the newest `workoutSessions` record with a non-skipped set for it (a left/right pair counts once); nothing is shown for an exercise you haven't done.
- **Today's numbers** — every set's reps/seconds and weight (and a circuit's rounds and each circuit exercise's amount/weight) are editable **for this session only**; the estimate updates live. **Save these changes back to the workout** writes them into the workout like a builder edit: Base and Current set to the new numbers and the success streak reset **for each step that changed**, plus refreshed `exerciseIds` / `estimatedSeconds`.
- **▶ Start workout** stores the session in `window._woSession` = `{workoutId, workoutName, workout (steps with the edited numbers), date, mode:'guided', voiceCues, voiceCmds}` and opens `#workout-run`. **Cancel** → `#workouts`.

#### Guided player (`#workout-run`, `loadWorkoutRunPage` in `js/workout-player.js`, chunk 2.3)
Full-screen takeover (fixed, above the app header; the app's top banners are hidden while it is open via `body.wo-playing`), built from `window._woSession` (redirects to `#workouts` if there is none). Runs `woBuildTimeline` + `woCreateRunner` with a 200 ms tick. The **whole screen's colour shows the phase**: teal = work, blue = rest, amber = get ready, purple = switch sides, green = complete.
- **Top bar**: workout name (+ "· Warm-up/Cool-down" when not Main), "~N min left", **✕ End** (confirms; ends the workout — anything not done is left out); a progress bar beneath.
- **Work (timed)**: exercise name, "Set 2 of 3" (circuits: "Round 2 of 4"; each-side: "· Left side"/"Right side"), the exercise **flipbook** (its frames cycling every 0.8 s; 🤸 if it has none) and a big **countdown ring** with huge seconds.
- **Work (reps)**: big rep count with weight ("10 reps @ 25 lb"), a big **✓ DONE** button; **tapping anywhere on the screen** also means Done (Enter key on desktop).
- **Rest / Switch sides / Get ready**: big countdown plus an **UP NEXT** card (small flipbook, name, "Set x of y · Right side · 10 reps @ 25 lb"). A **Tap-when-ready** rest shows "REST — TAP WHEN READY" and an **I'M READY** button (or tap anywhere).
- **Controls**: ⏮ back, ⏸/▶ pause (dims the screen "PAUSED"), ⏭ skip, **+15s** (timed phases). Desktop keys: Space = pause/resume, ← back, → skip, Enter = done.
- **Layouts**: portrait stacks picture / countdown / controls; short landscape screens (phone propped sideways) put the picture on the left and the countdown on the right, fitting within ~375 px of height.
- **Completion**: "🎉 Workout complete" with minutes, "N of M sets done" (each side of an each-side set counts separately) and skipped count, then "Saving your workout…" — the run is saved automatically (see Saving a finished workout) and the app opens the Finished Workout screen. If saving fails, "Could not save the workout. Try again" keeps the run in `window._woFinished` so nothing is lost.
- Leaving the page (any navigation) stops the player and discards the run. Sound and screen-awake support live in `js/workout-voice.js` (below), reached through the hooks `woVoiceOnPhase / woVoiceOnTick / woVoiceOnEnd`, which the player calls if defined.

#### Throughout the day (`js/workout-day.js`, chunks 4.1–4.3)
Pick **🌤️ Throughout the day** on the Start screen (voice options don't apply). Instead of running a player, **▶ Start workout** creates an **open Workout History record** — `workoutSessions` with `status:'in-progress'`, `mode:'day'`, one **pending** set line per set (`skipped:false, actualAmount:null, doneAt:null`; each side is its own line) — and opens the checklist **`#workout-day/:id`** (breadcrumb Life › Fitness › Workouts › Today's workout).
- **Checklist**: a progress banner ("1 of 4 sets done", plus "· started Oct 19" if it is from an earlier day), then each exercise's name with its set rows: a round **tick button**, "Set n · side · target 10 reps @ 25 lb", editable reps/seconds and weight (start at the target — change them first if you did something different), and the time it was done. Ticking writes the record to Firestore immediately (so it works across devices); tapping a ticked set **undoes** it. The page **listens for changes**, so ticking a set on another device shows up here live.
- **Finish workout** — pending sets are logged as skipped (asks first, naming how many); personal records are checked (an open day workout is never counted as history); a **linked Activity** is created (duration blank — a day workout has no single duration; enter one on the Finished Workout screen if wanted); the record becomes `status:'done'` with `finishedAt`, then opens the Finished Workout screen. **Close (keep going later)** just leaves; **Discard** deletes the open record (confirm).
- **"Workout in progress" card** (🌤️ amber, "Workout in progress: <name> — 4 of 9 sets done · Continue ›") appears for every open day workout at the top of the **Fitness hub** and the **Workouts** list (`woShowInProgressCard`). In **Workout History** an open record shows an **"In progress"** badge and opens the checklist; opening an open record's `#workout-done` URL redirects to the checklist. (No push reminders — decision D18.) The Finished Workout screen keeps a blank duration blank.

#### Exercise history & records chart (`#workout-exercise-history/:id`, `loadWorkoutExerciseHistoryPage` in `js/workout-history.js`, chunk 5.4)
Breadcrumb Life › Fitness › Exercises › History; reached from **📈 History** in an exercise's editor (existing exercises). One point per **finished** workout that included the exercise (open day workouts and skipped sets are ignored). The metric follows the exercise: **weighted → heaviest weight**, **unweighted reps → most reps in a set**, **timed → longest time**. A session is a **record (🏆)** when it beats every earlier session (the first session and ties are not records). Shows four stat tiles (sessions, best + date, 🏆 records, last done), a **Chart.js line chart** (records drawn as larger gold points; tooltip says "🏆 new record"), and a table of every session newest-first (date, workout, sets as "10 @ 30 / 8 @ 30 lb", value with 🏆). An exercise with no finished sessions says so.

#### Muscle Balance (`#workout-balance`, `js/workout-balance.js`, chunk 5.5)
Breadcrumb Life › Fitness › Muscle Balance; the **Muscle Balance** tile on the Fitness hub. A **Period** dropdown (last 7 / 14 / 30 / 90 days; sticky for the session, default 7) over finished workouts only (open day workouts and skipped sets are ignored). Every done set is credited to the muscles its exercise works — **★ main target = 1, also-works = ½**; the left/right pair of an each-side set counts once — using the exercise's **current** muscle tags. Shows: workout and set counts; a banner naming the muscles **not worked** in the period (cardio excluded) or "✓ You worked every muscle group"; a **push vs pull** bar (push and pull set counts; "both" exercises count for each); and one card per body area (Cardio / Upper Body / Core / Lower Body) with a heat bar per muscle (none / light / medium / strong relative to your busiest muscle) and its credit total ("not worked" in orange when zero). A simple heat list rather than a body drawing.

#### Scheduling a workout on the Calendar (`woOpenScheduleDialog` in `js/workouts.js`, `js/calendar.js`, chunk 5.6)
**📅 Schedule** (in the builder's button row for saved workouts, and next to ▶ Start on the Start screen) opens a dialog: **First day** (default today), **Repeat** — Just once / Every week / Every X days (with a days box) — and **Schedule**, which adds a normal `calendarEvents` doc: `title: "Workout: <name>"`, `date`, `recurring` (`null`, `{type:'weekly'}` or `{type:'every_x_days', intervalDays}`), **`targetType: 'workout'`, `targetId: <workout id>`**, empty `zoneIds`/`tagIds`. It then shows "✓ Scheduled. See it on your Calendar." On the **Calendar** page these events behave like any other (Complete / Edit / Copy / Delete, recurring occurrences) and their cards also get a **▶ Start workout** button (uncompleted occurrences) that opens `#workout-start/:id`; completing the event only ticks it off — it does not create a workout record or Activity (finish the workout itself for that). The generic "Linked to…" lookup is skipped for `targetType 'workout'`.

#### Progression — getting stronger over time (`js/workout-progress.js`, chunks 5.1–5.3; decision D19)
Every exercise step (and circuit exercise) keeps **Base** (`baseSets` — as built, never changed by progression) and **Current** (`sets` — what the player uses), plus `successStreak`, `lastDoneDate`, `previousBestSets`, `comeback` and optional overrides `levelUpAfter` / `weightStep`. Progression is **per workout step**, not per exercise (curls in two workouts progress separately).
- **Success** (evaluated when a run is saved — guided, self-paced or day): the step counts as a success when **every set was done and hit Current** (reps/seconds ≥ and weight ≥; each side and every circuit round counts). A success adds 1 to `successStreak`; a miss, a lighter weight or a skipped set resets it to 0 (no penalty); a step you didn't attempt at all is left alone. `lastDoneDate` is stamped whenever any set was done. Set lines now carry `stepIndex`/`itemIndex` so they can be matched to the step (lines added by hand on the Finished screen are ignored).
- **⬆ Ready to level up** (Start screen, per step): once the streak reaches the level-up count (default **10**, per-step override) a green box offers a suggestion with **Accept** (writes the new Current to the workout and resets the streak) or **Not yet** (hides it for this visit; it comes back next time). Suggestions — **weighted, all sets equal**: +1 rep per set up to *base + 2* reps (default), then **+5 lb and back to base reps**; **weighted pyramid** (sets differ): **+5 lb on every set**; **bodyweight reps**: +1 rep; **timed**: +5 sec. Otherwise a grey line shows "4 of 10 good sessions toward the next level-up".
- **Welcome back** (Start screen, once per workout): if the newest `lastDoneDate` is **4+ weeks** old (and no step is mid-comeback) a gold box says "It has been about 4 months…" with three choices — **Comeback (recommended)**: Current drops to **60 %** of your weights (unweighted exercises drop reps/seconds) and the old numbers are remembered as `previousBestSets`; **Start at Base**; **Start at Current**. The numbers on screen change as you choose; **▶ Start** saves a Comeback/Base choice to the workout. During a **comeback**, each completed session that hit its numbers **climbs about 10 %** of your old numbers back toward them (rounded to 2.5 lb; no 10-session wait) and a blue "↗ Comeback — climbing back toward 10 reps @ 50 lb" note shows; when every set is back the comeback ends and the streak restarts.
- **Reset to base** link (per step, shown whenever Current ≠ Base or a comeback is active) sets Current back to Base and clears streak/comeback.
- **⚙ Progression** button on the Workouts list opens the settings (saved in `settings/workouts.progression`): level up after (10), weight step (5 lb), reps above base (2), time step (5 s), welcome-back after (4 weeks), comeback starts at (60 %), comeback climbs (10 %); **Defaults** restores them. The builder's step card has optional **Level-up after [ ] sessions · weight step [ ] lb** overrides (blank = default).
- Editing a step's sets in the builder (or on the Start screen with *Save these changes back*) still resets Base and Current and the streak for that step. Editing set lines afterwards on the Finished screen does not re-run progression.

#### Self-paced mode (chunk 3.1)
Chosen on the Start screen (`session.mode: 'self'`; saved on the history record as `mode:'self'`). Built with `woBuildTimeline(workout, {getReadySec: 0, allTap: true})`: **no get-ready phase and every exercise — timed ones too — waits for you to tap DONE** (`durationSec: null`), while **rests still count down on their own** (or wait for "I'm ready" if set to Tap when ready). The work screen shows the target in the big circle and an editable **"Did: [reps/sec] @ [weight] lb"** row pre-filled with the target; tapping **✓ DONE** records whatever is in the boxes as the actual numbers (stored on the run result as `actual`, then on the set line as `actualAmount` / `actualWeight`). Because the boxes are on screen, **only the DONE button advances** (tap-anywhere is guided-mode only); voice "done" and the Enter key record the target numbers. Back / skip / pause / +time (rests), spoken cues, voice commands, the full-screen layout and saving all work as in guided mode.

#### Spoken cues, beeps and wake lock (`js/workout-voice.js`, chunk 2.4)
- **Beeps** (Web Audio, always on — they cut through music, independent of voice): a **short high beep at 3-2-1** before every timed phase ends, and a **transition beep** when a phase starts (**high** = exercise/get-ready, **low** = rest/switch); a long beep at completion.
- **Spoken cues** (browser `speechSynthesis`, English voice preferred; only while the Start-screen "Speak…" box is on and the 🔊 button in the player's top bar isn't muted — tap 🔊/🔇 to toggle mid-workout; free, no key). Each new cue cuts off the previous one so they never pile up. Examples: "Warm-up. Get ready. First up: Jumping jacks." · "Plank. Set 2 of 3. 30 seconds. Go." · "Dumbbell row. Left side. 10 reps, 25 pounds." · "Round 2 of 4." (first exercise of a circuit round) · "Switch sides." · "Rest. Up next: Goblet squat, 10 reps, 25 pounds." (a Tap-when-ready rest adds "Say ready, or tap, when you are ready.") · "Ten seconds." (once, on timed phases of 20 s or more) · section changes "Main set." / "Cool-down." (not announced at the very start for a plain Main section) · "Workout complete. Nice work."
- **Screen stays on** during the workout via the Screen Wake Lock API (`navigator.wakeLock`); re-requested whenever the page becomes visible again; released when the workout ends or you leave. If the browser doesn't support it or refuses, the workout still runs (the screen may dim).
- `woIsSpeaking()` reports whether the app is talking (used by voice commands, chunk 2.5, so the mic ignores the app's own voice).

#### Voice commands (`js/workout-commands.js`, chunk 2.5)
Hands-free control of the guided player by speaking. Uses the browser's built-in speech recognition (`SpeechRecognition` / `webkitSpeechRecognition` — free, no key; **Chrome** on desktop/Chromebook/Android; Chrome sends the audio to Google to turn it into text, so it needs a connection; iPhone Safari is unreliable, so tapping is the fallback). Only runs when "Voice commands" is ticked on the Start screen and the browser supports it; first use asks for microphone permission.
- **Words** (each has synonyms; only a **short exact phrase** counts — up to 4 words, with "ok/hey/please/now" ignored around it; a command word inside a longer sentence or a lyric is ignored):
  | Say | Does |
  |---|---|
  | **done** · next · finished · I'm done | finish the set / tap rest, or end a timed phase early |
  | **pause** · stop · hold on · wait | pause the clock |
  | **go** · resume · start · continue | resume (only when paused) |
  | **ready** · I'm ready · let's go | end a rest / switch / get-ready early (ignored during an exercise) |
  | **skip** | skip this step (logged as skipped) |
  | **back** · previous · go back | previous phase |
  | **more time** · add time · plus fifteen | +15 seconds on a timed phase |
  | **repeat** · say again · what | repeats the current cue out loud |
  | **what's next** | says the next exercise |
  | **how long** · time left | says seconds left in this step and about how many minutes are left |
  | **end workout** · quit | asks "End the workout? Say yes or no." — **yes** ends it, **no** (or any other command, or 10 s of silence) carries on |
- **Feedback**: a chime and a big on-screen label ("DONE ✓", "PAUSE", "+15 SEC"…) flash for each recognised command. Spoken answers (repeat, what's next, how long, end-confirm) are said even when 🔊 spoken cues are muted.
- **Ignores itself**: results that arrive while the app is speaking (and for 0.6 s after) are discarded, so "Up next…" can't trigger "next". Duplicate results within 1.2 s are ignored.
- **Mic button** (🎙️) in the player's top bar: 🎙️ = on (highlighted while listening), 🎙️✕ = muted (tap to turn on), 🎙️⚠ = microphone blocked (tap to try again). Chrome stops listening after silence; the app silently restarts it. Hidden when voice commands are off or unsupported.
- Not built (plan stretch goal): "change weight 30" / "did 10".

#### Saving a finished workout (`woSaveFinishedWorkout` in `js/workout-player.js`, chunk 2.6)
Runs when a workout ends — all the way through **or** via ✕ End (or "end workout" by voice). Two writes, history first so a problem with the Activity can never lose the workout:
1. **Workout History record** — `workoutSessions` (personal, always `userCol`; never the shared library): `workoutId`, `workoutName` (snapshot), `date` (the Start-screen date), `mode:'guided'`, `status:'done'`, `startedAt`, `finishedAt` (ISO), `durationMinutes` (1 decimal, excludes paused time), `calories: null`, `notes: ''`, `rating: null`, `activityId`, `createdAt`, and **`sets[]`** — one line per work phase in timeline order: `{exerciseId, exerciseName, measure, section, side ('left'|'right'|null), targetAmount, targetWeight, actualAmount, actualWeight, doneAt, skipped, manual:false}`. A set marked Done logs actual = target; Skipped sets and sets never reached (ended early) are logged `skipped: true` with null actuals; each side of an each-side set is its own line. Set numbers are **not stored** — they are computed from line order when displayed.
2. **Linked Activity** — `exerciseActivities` entry of the built-in **Workout** type (created on the spot if the account hasn't got it yet): `typeId`, `activityDate` (Start-screen date; time = when the workout started, or 12:00 for a back-dated workout), `durationMinutes`, `calories: null`, `miles/runMiles: null`, `withDogs: null`, `comment: ''`, plus **`workoutSessionId`** and **`workoutName`**; its id is written back to the session as `activityId`. Calories start **blank** (enter the watch number on the Finished Workout screen).
3. **Personal records** (chunk 3.6) — `prs[]` on the history record, computed at save time by `woComputePRs` against every earlier record: one metric per exercise — **weighted** → heaviest weight, **unweighted reps** → most reps in a set, **timed** → longest time. A record needs a previous value to beat (the first time you do an exercise is not a record; ties don't count). Each entry: `{exerciseId, exerciseName, kind:'weight'|'reps'|'time', value, previous}`. The Finished Workout screen shows a gold **"🏆 New personal record(s)!"** banner ("Goblet squat — heaviest: 30 lb (was 25 lb)") and Workout History cards show a **"🏆 n PR(s)"** badge. (Editing set lines afterwards does not recompute records.)
After saving, the app opens `#workout-done/:sessionId`. (Leaving the player before the workout ends discards it — nothing is saved.) **Activities list**: workout-created activities show **"Workout: <name>"** in the Activity column (desktop table and mobile cards); the type grids/summaries still count them under the single "Workout" type.

#### Finished Workout screen (`#workout-done/:id`, `js/workout-history.js`, chunk 2.7)
Breadcrumb Life › Fitness › Workouts › Finished workout. The screen you land on right after a workout is saved, and the editor for a Workout History record (`workoutSessions`). Nothing is written until **Save**.
- **Top form**: **Calories burned** (from your watch — starts blank), **Date & time** (date max = today), **Duration (minutes)**, **How hard was it?** (1–5; tap the same number again to clear), **Notes**.
- **Sets**: a totals line ("5 of 5 sets done | 2 skipped | 40 reps | 740 lb lifted") and **one line per set**, in order: **↑ ↓** reorder, name + **"Set n · left/right"** (computed from order: each exercise counts its own sets; a left/right pair shares a number), a **skipped** tag (greyed) or **added** tag (manual), editable **reps/seconds** (placeholder = the target) and **weight** (when the exercise or line has one), and **🗑** delete. Typing a number into a skipped line marks it done; clearing a number marks it skipped. **+ Add line** opens the exercise picker (search/filters, and **+ New exercise**) → the chosen exercise is appended with its default reps/seconds/weight, `manual: true`; move it with ↑/↓.
- **Save** writes the record (`date`, `startedAt`, `finishedAt`, `durationMinutes`, `calories`, `notes`, `rating`, `sets`) and pushes **calories, duration and date/time to the linked Activity**, so the two never disagree (calories then count in Daily Metrics and the Summary grids). After a successful save the app goes back to the **Workouts list** (if the save fails, an alert appears and the page stays open). The **Notes** box spans the full width of the form and is 4 rows tall (96 px minimum); the small 🗑 button on each set line is content-sized (it no longer stretches across the row). **Back to Workouts** asks first if there are unsaved changes. **Create Activity** appears when the record has no (or a deleted) Activity and creates a fresh linked one.
- **Delete** — if an Activity is linked, a dialog asks: **Delete both** / **Only the workout record** / **Cancel**. "Only the workout record" deletes the history record and keeps the Activity as an ordinary, fully editable one (calories, duration, date and its "Workout: name" label stay; only the link `workoutSessionId` is removed). With no linked Activity it is a simple confirm.
- The exercise picker (`_woOpenExercisePicker(circuitIndex, onPick)`) now takes an optional callback so other screens can reuse it.

#### Workout History list (`#workout-history`, `loadWorkoutHistoryPage` in `js/workout-history.js`, chunk 3.3)
Breadcrumb Life › Fitness › Workout History; reached from the **Workout History** tile on the Fitness hub. Lists every `workoutSessions` record **newest first** under month headings, with a search box (by workout name) and a count. Each card (tap → `#workout-done/:id`, breadcrumb Life › Fitness › Workout History › Workout): 📋, workout name, left-aligned badges — **"N cal"** (blue) or **"No calories"** (orange reminder to enter the watch number) and **"Effort n/5"** when rated — and "Wed, Oct 21, 2026 · 20 min · 4 of 5 sets". Empty state explains how to create the first record.

#### Activity screen for a workout-created activity (`#exercise-activity/:id`, `woRenderActivityWorkoutSummary` in `js/workout-history.js`, chunks 3.4 + 3.5)
An Activity that carries `workoutSessionId` is **not edited** on the normal Activity form — the workout record is the source of truth for calories, duration and date. `loadExerciseActivityPage` instead shows (breadcrumb Life › Fitness › Activities › Workout): title "Workout: <name>", a note explaining this, read-only **Date**, **Duration**, **Calories** ("not entered yet" when blank), a compact **What you did** list (each exercise once, in order, with the sets done — "Dumbbell row — 10 reps @ 25 lb (left), 10 reps @ 25 lb (right)"; "skipped" when none), and buttons **Edit Workout** (→ `#workout-done/:sessionId`), **Back**, and **Delete**. **Delete** asks: **Delete both** / **Only the activity** / **Cancel**. "Only the activity" deletes the Activity and keeps the history record with `activityId: null` (the record's screen then offers **Create Activity**). If the linked record no longer exists, the Activity opens as a normal editable one.

### Workout Links (`js/workout-links.js`)
A list of web links (Instagram/Facebook reels, YouTube, TikTok, web pages) to workouts the user wants to try later. Routes: `#workout-links` (list), `#workout-link/new` and `#workout-link/:id` (add / edit), `#workout-link-tags` (manage tags). Breadcrumb Life › Fitness › Workout Links (› Add Link / Edit Link / Manage tags).

- **List** — header buttons **🏷️ Manage tags** and **+ Add Link**. A **search box** matches words in the name, description, or URL. **Tag chips**: **All**, one chip per tag in use ("cardio (3)"), and **No tags (n)** for links with no tags. Tapping tag chips toggles them; with two or more picked an **Any / All** switch appears (Any = links with at least one picked tag, All = links with every picked tag). **No tags** stands alone (picking it clears the others and vice versa). Search and tags work together. A count shows "n of N links". **Favorites (★) always sort first**; under them a sort menu: **Newest added** (default), **Name A–Z**, **Most done**, **Least recently done** (never-done first). Filters are kept while moving around the app (not saved across reloads).
- **Card** — an 80px square on the left showing the link's **picture** (cropped to fill) or, with none, a site icon (▶️ YouTube, 📸 Instagram, 🎵 TikTok, 📘 Facebook, 🔗 other), a tap-to-toggle ☆/★ favorite star, name, "site · Done 3× · last Oct 20" (or "Not done yet"), description, tag chips, and buttons **Open ↗** (opens the link in a new tab — does **not** count as doing it), **✓ Did it**, **Edit**.
- **Add / Edit** — **Link** (required; `https://` added if left off) with a **📋 Paste** button (reads the clipboard and pulls out the first URL), **Name** (required), **Picture**, **Description**, **Tags**, **★ Favorite** checkbox; Save / Cancel / Delete (edit only; the link's Fitness activities are kept). **Picture** (optional, one per link) — **🖼️ Gallery**, **📷 Camera**, **📋 Paste** (an image on the clipboard); every picture opens the shared crop tool (`showCropPreview` in `photos.js`: Use Photo, or ✂ Crop with a free or square box) and is saved as a small JPEG (max 240px, ~30KB) in the link's `thumb` field — only the thumbnail is kept, no full-size copy. With a picture, **✂ Crop** re-crops it and **✕ Remove** clears it; nothing is written until Save. Shared helpers `wlPicFieldHtml` / `wlPicFieldWire` / `wlThumbHtml` in `js/workout-links.js`. Tags: type one (or several separated by commas) and tap **Add** / press Enter; tags are trimmed and lowercased, so "Cardio" and "cardio" are the same. Existing tags show as **"+ tag"** suggestions (narrowed by what's typed) to tap-add; ✕ removes a tag. A tag typed but not added is still saved on Save. A new tag joins the list as soon as a link with it is saved — there is no separate tags collection; the tag list is every tag used on any link.
- **Times done** (edit page) — newest-first list of done entries (date · minutes, note) with **Delete** (also deletes the Fitness activity it created) and a **✓ Did it** button.
- **✓ Did it** dialog (`#wlDidModal`) — Date (default today), Minutes (optional), Note (optional). Saving adds a `doneLog` entry and creates a Fitness **Activity** of type **Workout** (`_woWorkoutTypeId`) with `durationMinutes`, `comment` = note, `workoutName` = the link name (the Activities list shows "Workout: <name>"), and `workoutLinkId`. If the activity can't be created the entry is still saved and the user is told.
- **Manage tags** — every tag with its link count, **Rename** (rewrites it on every link; renaming onto an existing tag merges them) and **Delete** (removes it from every link; the links stay).
- **Phone share sheet** — sharing a link to Bishop asks "Save this link to…" Web Links, Workout Links, or Bucket List (see Part 1 → Share Target).
- **Data** — `workoutLinks` (per-user `userCol`, in the backup list): `name`, `url`, `description`, `tags[]` (lowercase), `favorite`, `thumb` (JPEG data URL or ''), `doneLog[]` (`{id, date 'YYYY-MM-DD', minutes|null, note, activityId|null}`), `createdAt`. Linking a link to a built Workout is parked in `FutureEnhancements.md`.

### Equipment (`js/equipment.js`)
The gear the user owns (treadmill, bands, bike…). Routes: `#equipment` (list), `#equipment-item/new` and `#equipment-item/:id` (add / edit). Breadcrumb Life › Fitness › Equipment (› Add / Edit Equipment). Not the same as the Workouts "equipment list" (`workoutEquipment`, just names an exercise needs).

- **List** — header **+ Add Equipment**; search box (name, brand, model, description, used-for, location); **Show retired** checkbox (retired items hidden by default). Count line shows items and total spent (purchase prices + history costs). Card: picture (🏋️ if none), name (+ Retired chip), what it is used for, "Got <date> · $price", last history entry, and a warranty line (amber when it ends within 60 days; "Warranty ended" when past). Tap a card to edit. Sorted A–Z.
- **Add / Edit** — Name (required), Picture (list thumbnail, same shared picture box as Workout Links), Description, What it is used for, When I got it, What I paid, Bought from, Brand, Model, Serial number, Warranty ends, Where it is kept, Notes, Retired checkbox; Save / Cancel / Delete (edit only; removes links and history too).
- **More pictures** (edit page of an existing item; a new item shows "Save first") — the shared photo gallery (`photos.js`, `targetType 'equipment'`): + Camera / + Gallery / 📋 Paste, newest-first viewer with Newer/Older, captions, delete. The single Picture above is the list thumbnail; these are extra photos (receipt, serial plate, setup…). Deleting the item deletes its photos.
- **Links** — list of URL + description ("Setup video", "Manufacturer"…); shown as the description linking out. **History** — dated entries (date, kind: Maintenance / Repair / Battery / Support call / Cleaning / Part replaced / Other, optional text, optional cost), newest first. On an existing item links and history entries are saved the moment they are added/deleted; on a new item they are saved with Save.
- **Data** — `equipment` (per-user `userCol`, in the backup list): `name`, `description`, `usedFor`, `acquiredDate`, `price` (number|null), `boughtFrom`, `brand`, `model`, `serial`, `warrantyUntil`, `location`, `notes`, `status` ('active'|'retired'), `thumb`, `links[]` {id, url, description}, `log[]` {id, date, kind, text, cost}, `createdAt`.

### Exercise Goals (`#exercise-goals`, `#exercise-goals/:year`, `#exercise-goals/:year/:month`)
Yearly planning grid — one row per month (Jan–Dec). Dual purpose: set monthly exercise and weight targets, and define color thresholds that drive background colors on the Daily Metrics screen.

- **Year dropdown** at top — always defaults to current year on every visit. Includes "+ Add New Year" option.
- **Add New Year** opens a popup defaulting to next year; user can confirm or override. Creates a Firestore doc at `exerciseGoals/:year`.
- **Empty state** shown when no years exist — user must click "Add Year" to start.
- Years cannot be deleted once created.
- **Year Constants** section: Starting Weight (lbs), Base Daily Burn (cal), Calories Per Mile — entered once per year, saved on blur.
- **Tracked Exercises** section: add exercises from existing types (or create inline), enter avg cal/session, reorder with ↑/↓, remove. Stored in `trackedExercises[]` on the year doc.
- **Monthly Goals Grid**: 12-row inline-editing table (one row per month). Columns: Month (frozen, clickable — navigates to that month's Daily Metrics with a "Goals" back breadcrumb), Goal Weight, Weight Loss (calc), Daily Cal Loss Needed (calc), Miles/Day, one column per tracked exercise (session count), Copy Prev button. Saves on blur. Jan has no Copy Prev button.
- **Goal weight cascade**: entering a value propagates forward to all subsequent months that are still null. Months already set are not overridden.
- **Copy Prev**: copies all entered fields from the prior month (goal weight, miles, session counts) into the current month.
- Calculated cols update reactively: Weight Loss = prev effective weight − this month's weight; Daily Cal Loss = |Wt Loss| × 3500 ÷ days in month. Both round to whole numbers.
- **Color thresholds from Goals** (Phase 7): when the Daily Metrics list loads, the current year's `exerciseGoals` doc is fetched alongside metric defs. For each daily record, the matching month's thresholds are looked up and applied as background colors to: Body Battery, Daily Steps, Total Burn, Food Calories, and the +/- Diff column (calorie loss). Color scale: yellow / no color / green / blue — exact boundaries come from the Goals screen. Food "bad day" uses light yellow (`#fff2cc`). Miles and Exercise thresholds are captured in Goals but not yet wired to Metrics (deferred). If no goals exist for the year, no colors are shown.
- **Mobile view** (Phase 6): on screens ≤767px the grid is hidden and replaced with month summary cards. Each card shows goal weight, miles/day, and individual session counts (or total if >3 exercises). The month name on each card is clickable (navigates to that month's Daily Metrics with a "Goals" back breadcrumb). An "Edit" button on each card opens `#exercise-goals/:year/:month`.
- **Month edit screen** (`#exercise-goals/:year/:month`): full vertical form with all monthly fields grouped into 9 sections (Weight, Exercise Goals, Food, Battery, Steps, Burn, Exercise, Cal Loss, Miles). Each field saves on blur. "Copy Previous Month" button at top (hidden for January). "Back to [Year] Goals" button at bottom.
- **Projection columns** (Phase 5 — between exercise goals and thresholds): Daily Burn Miles (F = Miles/Day × Cal/Mile), Daily Burn Extra (G = sum of sessions×cal/session ÷ days), Total Ex Burn (H = F+G), Est Wt Loss (I = formula using baseBurn+H−avgFood×days/3500), Est Wt End of Month (J = rolling chain from previous month's J). All null-propagate if required inputs are missing. I shows red text if negative (weight gain). J shows light yellow background if J > goal weight for that month.
- **Threshold columns** (Phase 4): 18 color-coded input columns appended to the right of the grid, grouped by metric — Food (3), Battery (2), Steps (3), Burn (2), Exercise (2), Cal Loss (3), Miles (3). Column headers are color-coded yellow/green/blue to show which threshold tier each controls. Group separators (thicker border) visually divide the groups. All save on blur. Copy Prev includes threshold values. These drive Daily Metrics color coding (Phase 7).

### Daily Metrics (`#exercise-metrics`, `#exercise-metric/:date`, `#exercise-metric-defs`)
Daily health and habit journal — one record per date. Tracks 11 hardcoded standard metrics (Weight, Sleep Score, Body Battery, Daily Steps, Total Actual Burn, Food Calories, Protein g, Carbs g, Fiber g, Fat g, Water oz) plus unlimited user-defined custom metrics (boolean, number, or text). Full detail in `ExercisePlan.md` Section 3.

#### Daily Metrics List (`#exercise-metrics`)
- **Filter bar**: Two drop-down combos — **Month** (Year, Jan–Dec) and **Year** (2020–2070). Default on page load: current month + current year. Changing either combo immediately reloads the list.
  - **Month view** (Jan–Dec selected): loads all records for that month and year; shows standard table (desktop) or cards (mobile) with a summary row.
  - **Year view** ("Year" selected): loads all records for the selected year and displays them in a **collapsible monthly accordion** (12 sections, Jan–Dec). Each section header shows the month name + year and the record count. All sections default to **collapsed**. Sections with no records show "No records for this month." inside when expanded.
- **Top accordions** (single-month view only; both hidden in year view, both sticky-collapsed by default): rendered above the filter bar, `#dmSummaryCard` then `#dmMilesCard`.
  - **📊 Summary accordion** (`settings/exercisePrefs.dmSummaryOpen`): a weight-loss picture plus the full per-activity-type grid. Shown whenever the month has daily-metric records **or** exercise activities.
    - **Inputs row**: `Burned` (Σ Total Actual Burn), `Exercise` (Σ activity calories), `Eaten` (Σ Food Calories) — each summed over its own logged days; "—" when none.
    - **Weight-loss row** (pounds, positive = loss; **▼ green** loss / **▲ red** gain / neutral for ~0 / "—" when inputs missing):
      - **From exercise** = `ExBurn ÷ 3500` (2-decimal) — always a loss; equals the grid's Weight total.
      - **Diet alone** = `(TotalBurn − ExBurn − Food) ÷ 3500` (2-decimal) — what diet alone would do; often a gain.
      - **Projected total** = `(TotalBurn − Food) ÷ 3500` (2-decimal) — equals From exercise + Diet alone.
      - **Actual so far** = oldest − ending weigh-in (1-decimal), from `_dmComputeSummary().weightChange`. For a **past month** the ending weigh-in is the next month's first weigh-in (same basis as the Totals row and the desktop Ending Weight row), so it reconciles with them; for the current month it's the latest weigh-in so far.
    - A caveat note explains projected = calories ÷ 3500 over each metric's own logged days, so a day missing food/burn can skew the net.
    - **Activities grid**: the same table as the Activities-page Summary card (shared `_exSummaryTableHtml`) — Times / Total Time / Burned / **Weight** / **Cal/Hour** + conditional Walked/Ran/Total/Distance columns, with the footer Weight/Cal-Hour recomputed from totals. Shows "No exercise activities logged this month." when empty. `_exBuildSummary` reads the shared `_exTypes` map, which the Daily Metrics page now populates alongside `_dmTypeRoleMap`.
  - **🏃 Miles accordion** (`settings/exercisePrefs.dmMilesOpen`): the existing miles summary card (Total / Run / Walk / Dogs, daily avg, goal, pacing/est-month for the current month or final-vs-goal for past months), now wrapped in a collapsible accordion. The identical card on the Activities/Summary page (`exMilesCard`) stays a plain, always-open box.
- **📏 Miles toggle button**: in the filter bar; shows/hides the **Total Miles** extra column on the desktop table. State is sticky (`settings/exercisePrefs.dmExtraColsOpen`). When open the button highlights blue with a ▼; when closed it shows ▶.
- **🥗 Nutrition toggle button**: next to the Exercise toggle; shows/hides the five **nutrition columns** (Protein, Carbs, Fiber, Fat, Water) which sit after +/- Diff and before the custom metric columns. State is sticky (`settings/exercisePrefs.dmNutriColsOpen`). The toggle class lives on the list container, so it also covers the year-view accordion tables. Stat rows: Goals = blank (no nutrition goals yet), Averages = avg of logged days only, Totals = period sums. Nutrition values also appear as a row on the shared summary card (mobile monthly + Last 7 Days) when at least one value is logged.
- **Total Miles column** (extra/hidden): sums `miles + runMiles` from `exerciseActivities` for that date, filtered to types where `runWalkRole` is `'run'`, `'walk'`, or `'split'` (i.e. walking and running activities only — bikes, row machines, golf excluded). Uses the same activity data already loaded for the miles summary card — no extra query. The Totals stat row shows the period total.
- **Records label**: "N records" shown below the filter bar.
- **Desktop (≥700px)**: scrollable `<table>` with **three labeled stat rows** above the column headers, top to bottom: **Goals** (green tint), **Averages** (cream tint), **Totals** (blue tint). Row labels appear in the first column. Per-column contents:
  - **Weight**: Goals = goal weight as of today, prorated linearly from the month's first weigh-in toward the effective month-end goal weight (past months show the month-end goal); Averages = net change ÷ days between first and last weigh-in (loss/day, green/red); Totals = net change for the period (oldest → ending weigh-in, green if lost / red if gained). For a **past month** the ending weigh-in is the next month's first weigh-in (see the Ending Weight row below), so e.g. a July view uses Aug 1's weight, not July 31's.
  - **Sleep / Body Bat.**: average only — Goals and Totals are blank.
  - **Steps**: Goals = green steps threshold; Averages = avg/day; Totals = period sum.
  - **Total Mi.** (extra col): Goals = avgMilesPerDay × days elapsed ("where you should be"); Averages = period total ÷ calendar days elapsed (not logged days); Totals = period total. Walk/Run/Dogs Mi. show only period totals.
  - **Tracked exercise cols** (extra): Goals = goal session count; Averages = total calories ÷ sessions done; Totals = sessions done.
  - **Burn**: Goals = green burn threshold; Averages = avg; Totals = sum.
  - **Food Cal.**: Goals = average of the two yellow food thresholds; Averages = avg; Totals = sum.
  - **+/- Diff**: Goals = daily cal loss needed (|prev goal wt − this goal wt| × 3500 ÷ days in month); Averages = avg/day over logged days; Totals = period total + pound-equivalent (÷ 3500), e.g. `9,355 (2.7)`.
  - **Custom metrics**: Totals row only — "X / N" for booleans, sums for numbers.
  - Blank cells mean no goal is configured for that column. Days elapsed = today's day-of-month for the current month, full month length for past months. Year-view accordion tables get the same three rows with each month's own goals.
  A computed **+/- Diff** column appears after Food Cal. showing `burn − food` per row — yellow background/black text when negative (ate more than burned), normal otherwise. Each data row is clickable — navigates to `#exercise-metric/<date>`. Note icons (📝) appear inline with a hover tooltip.
  - **Ending Weight row** (past months only): a dimmed, italic row at the **top** of the data rows (its date — the next month's 1st weigh-in — is the newest) showing that date + an "ending wt" tag and the weight; all other columns blank. It's the same reading the chart plots as the month's final point and the one the Totals row uses, so the month's net loss reconciles with what's visible. Still clickable (opens that day's entry). Built from the `nextMonthRec` passed into `_dmBuildTable`; not shown in year-view accordion tables. Mobile shows the equivalent as a dimmed card at the top of the list labeled **Ending Weight** with the same "ending wt" tag.
- **Mobile (<700px)**: a tinted **summary card** appears above the individual records showing "AVERAGES / TOTALS (N records)" — same fields as the desktop summary row (weight avg + net change colored green/red, Sleep/Bat/Steps/Burn/Food averages, Diff total with lbs equivalent, custom metric totals). Below the summary card, one card per record — date header, row 1 = Wt/Sleep/Bat, row 2 = Steps/Burn/Diff/Food (Diff cell has yellow background when negative), then custom metrics. Note icons trigger a floating overlay with the note text and a close button; tapping outside also dismisses it.
- **⚖ Weight Chart accordion**: appears above Last 7 Days in month view. Contains a range dropdown (Last 7 Days / Last 2 Weeks / Last 30 Days / Last 60 Days / Selected Month / Last 90 Days / This Year / From date… / All Time), a **⚙ Settings** button (opens the shared Weight Chart Settings popup — see below), and a Chart.js line chart of weight over time. The chart width auto-scales to ~35px per data point, treated as a minimum of 7 points so early-month/sparse views (e.g. 1-3 days) don't render as a razor-thin sliver (capped at container width). Y-axis auto-scales with ±1 lb padding for all ranges. Gridline step is 1 lb for short ranges (≤31 days) and 5 lb for longer ranges. By default the x-axis contains one slot per weigh-in, so days with no weight entry are skipped and the line connects consecutive weigh-ins directly. Hover tooltip shows full date + weight + the N-Day Avg. Up to four datasets: blue line (actual weight, dots clickable → navigates to that day's entry form), orange line (**N-day trailing rolling average**, window size set by the **Rolling Days** setting, default 3 — early points use a partial window: pt0=itself, pt1=avg of first 2, etc.; the dataset is labeled "{N}-Day Avg"), **light-blue dotted line (Projected)** when Show Projected Weight is on, and **dashed green line (Goal)** when range is "Selected Month" and a goal weight is configured. Goal line: anchored at the first weigh-in of the month, slopes down linearly to the month's goal weight on the last day of the month. When the goal line is shown, Y min/max widen to 1 lb beyond the lowest/highest value across BOTH the actual weight line and the goal line (not just the first/last point), so no point on either line is clipped against the chart edge. **Projected line**: anchored at the first weigh-in **on or after the earliest in-range date that has `foodCalories` logged** (weigh-in points before that date are `null` so the line doesn't draw a useless flat run before any calorie data exists), then each weigh-in's projected value = anchorWeight − (cumulative `totalBurn − foodCalories` for all in-range days from the anchor up to the day before that weigh-in) ÷ 3500. Days missing burn or food count as 0 change (line carries flat across gaps); the Y range widens to include projected values (ignoring the leading nulls) so the line isn't clipped. A Chart.js **legend (key)** is displayed at the top (4 lines now warrant it); the tooltip labels each point with its dataset name. Weight rows whose stored `weight` isn't a finite number (a stray character, a whitespace-only value) are dropped before scaling, so one bad entry can't blank the whole chart. **From date…** reveals a date picker (max today) beside the dropdown; the chart runs from that date through today (no date picked yet = all time). Sticky open/closed, range, and picked date in `settings/exercisePrefs.dmWeightChartOpen` / `.dmWeightChartRange` / `.dmWeightChartFromDate`. Separate Firestore query independent of the monthly metrics table.
  - **Weight Chart Settings popup** (`weightChartSettingsModal`, shared by both the Daily Metrics and Summary charts, opened via `openWeightChartSettings('dm'|'sum')`): **Rolling Average Days** (number 2–60, default 3), **Show Projected Weight**, **Show Missing Days**, and **Reduce Width %**. Each control edits whichever chart is active (`_wcSettingsCtx`) and re-renders it live. **Rolling Days is per-chart** — the Daily Metrics and Summary charts keep separate values (`dmWeightChartRollDays` / `sumWeightChartRollDays`). **Show Projected** and **Show Missing** are shared sticky prefs across both screens (`dmWeightChartProjected` / `dmWeightChartShowMissing`, both default false). **Reduce Width %** shrinks the active chart's current width **cumulatively** (e.g. 10 → 90%, enter 10 again → 81%), resets to 0 after each entry, and is **not persisted** — changing the date range (a full re-render) restores natural width. Show Missing Days expands the x-axis to one slot per calendar day between the first and last plotted point: days without a weigh-in appear on the axis but get **no dot** (null value); all lines bridge those gaps via `spanGaps`.
- **Last 7 Days**: shown only when the selected month + year match the current month + year. Uses **two windows** because some metrics are filled same-day and others lag a day:
  - **Today-excluded window** (today−7 through yesterday) drives Steps, Burn, Food, +/- Diff, nutrition, Total Miles, and the boolean `X / 7` counts — watch-derived data isn't in until the next day.
  - **Today-included window** (last 7 calendar days through today) drives **Weight, Sleep, and Body Battery** — these are typically logged the same day, so the latest filled day counts. Weight net change uses this window's endpoints (e.g. most-recent 201.6 − oldest 202.4 = −0.8).
  - Both come from separate Firestore queries, independent of the monthly data, so cross-month days never affect the monthly count or summary. Boolean custom metrics show `X / 7` (always out of 7 regardless of how many records exist). Presentation differs by viewport:
  - **Desktop**: rendered as a **stat row at the top of the table, above the Goals row** (lavender tint, labeled "Last 7 Days"). Weight shows the net loss/gain (colored green/red); Total Mi. shows the window's total miles (separate `exerciseActivities` range query, since the window can span the previous month); Sleep/Body Bat/Steps/Burn/Food/nutrition show averages; +/- Diff shows avg per day; exercise-type and Walk/Run/Dogs columns are blank. Not collapsible.
  - **Mobile**: rendered as a **collapsible summary card** above the day cards (same fields as the monthly summary card). Open/closed state is sticky — saved to/loaded from `settings/exercisePrefs.dmLast7Expanded`.
- **"+ Entry"** button sits below the "Daily Metrics" heading (top left). When a specific month is selected, a **"Monthly Goals"** button also appears next to it — navigates to `#exercise-goals` with a breadcrumb that returns to Daily Metrics instead of the normal Exercise home path. **"Manage Custom Metrics"** link is in the top-right action area and navigates to `#exercise-metric-defs`.
- Clicking any row/card routes to `#exercise-metric/<date>` (entry form).

#### Daily Metric Entry Form (`#exercise-metric/new`, `#exercise-metric/<date>`)
Create or edit a single day's metric record. One record per date (date is the Firestore doc ID).

- **Date field**: Displayed inline (label + picker on one line). The day of the week (e.g. "Monday") appears beside the picker and updates as the date changes. **New entry**: defaults to today if today has no metric yet; if today already has a record the date is left blank and the user must choose a different day (duplicate guard). **Edit**: pre-filled with the date being edited. Changing the date on a new entry checks for an existing record: if one exists it reloads the form pre-filled with that record's data; if no record exists the in-progress form values are preserved (only the date changes). An inline warning appears if the selected date already has a record.
- **Sections**: **Body** (Weight decimal, Sleep Score, Body Battery) | **Activity** (Daily Steps, Total Actual Burn with helper text, Food Calories) | **Nutrition** (Protein g, Carbs g, Fiber g, Fat g, Water oz — total consumed for the day, typically entered at night or the next day) | **Habits & Custom** (custom metric defs **active on the entry's date** — i.e. the date falls within the metric's `[startDate, endDate]` window — in sort order). Changing the date rebuilds the form when the set of in-window custom fields differs.
- **Custom field types**: boolean → checkbox; number → text input with optional unit label; text → text input. If a custom metric has a tooltip defined, it appears as a hover title on the field label.
- **📝 note toggle** on every field: clicking the button opens/closes a 2-row textarea for that field. If a note already exists the button is highlighted yellow and the textarea opens pre-filled.
- **Buttons**: ‹ Previous | Save (primary) | Next › | Cancel → `#exercise-metrics` | Delete (danger — edit mode only, soft deletes and navigates back). The button row appears at both the top and bottom of the form.
- **Previous / Next**: save the current day (same write as Save) and then move one calendar day — **Previous** = one day back in time, **Next** = one day forward — landing on that day's entry form (its existing record if one exists, otherwise a blank form for that day). The save is **skipped** when the current day has no existing record *and* the form is unchanged since it was rendered, so paging through untouched new days never creates empty records. Both buttons are **disabled until a date is set** (a new entry whose date is blank has no anchor day to step from); they enable as soon as a date is chosen.
- **Save**: writes full document via `.set()` (safe overwrite since date = doc ID). Null for blank standard fields; boolean/number/null for custom values; only non-empty note strings stored.

#### Manage Metrics (`#exercise-metric-defs`)
Accessible via a "Manage Metrics" link on the Daily Metrics list screen. Manages user-defined custom metric definitions only — standard metrics are always present and not editable here.

**Active date range & lifecycle.** Each custom metric has an inclusive active window `[startDate, endDate]`:
- `startDate` null = active from the beginning of time; otherwise the first day the metric applies (rule: never after today). Defaults to **today** on Add; editable backward to log history.
- `endDate` null = active/ongoing. **`endDate` is the archived state** — a set end date means the metric is archived (stopped as of that day). There is no separate `archived` boolean.
- **Column visibility** on the grids: a metric shows a column in a given month/year when its window *overlaps* that displayed range (so an archived metric keeps its historical columns). **Cell/entry availability** is per-day: a specific day's cell/field is only present when that day is inside the window.

- **Add form**: Name (required), Type (YES/NO | Number | Text), and for Number type: Allow Decimals checkbox + optional Unit Label (e.g. "oz", "cal"). Optional **Tooltip** field (any type). **Start date** field defaults to today (max = today; blank = from the beginning). Saved to `exerciseMetricDefs` with `sortOrder` = max existing + 1, `startDate` set, `endDate: null`.
- **Show archived** checkbox: setup-list filter only (does not affect the grids). Off by default; when on, archived metrics appear in a separate "Archived" group with an "Archived {date}" badge.
- **Metric row (resting)**: Shows name, type badge (blue=YES/NO, green=Number, purple=Text), unit label in parentheses if set, ↑/↓ sort buttons (active metrics only), and an **Edit** action. Archive/Delete live inside edit mode.
- **Edit**: Inline form replaces the row — name editable, type shown as read-only badge (type cannot change after creation to preserve historical data), optional Tooltip, and **Start date** editable. Buttons: **Save | Cancel | Archive (or Re-activate) | Delete**.
- **Archive**: Confirms, then sets `endDate = today` (and clears any legacy `archived` flag). The metric drops off the daily form going forward and out of the active list, but its columns/history stay visible on the grids. Reversible.
- **Re-activate** (on an archived metric): clears `endDate` back to null — fully ongoing again, all history intact. Non-destructive inverse of Archive.
- **Delete**: Confirms, then **hard-deletes** the def document. This is the only action that removes the column from the grids everywhere; logged values in day records become harmless orphans.
- **Sort (↑/↓)**: Swaps `sortOrder` between adjacent **active** items via Firestore batch write. Re-renders after swap.
- **Seeding**: none — each user creates their own custom metrics.
- **Legacy migration** (one-time, on Manage Metrics load): defs still carrying `archived: true` with no `endDate` are folded into the model — `endDate` set from their `createdAt` (fallback today) and the `archived` flag removed.
- **Firestore collection**: `exerciseMetricDefs` — fields: `name`, `type` (boolean/number/text), `allowDecimal` (bool), `unitLabel` (string), `tooltip` (string), `sortOrder` (int), `startDate` (YYYY-MM-DD or null), `endDate` (YYYY-MM-DD or null — set = archived), `createdAt`.

### Summary (`#exercise-summary`, `exercise.js`)
Year-at-a-glance pivot of the Daily Metrics data — one row per month (Jan–Dec) for a selected year. Reuses the exact Daily Metrics footer-row math (`_dmStatCells` / `_dmStatRowHtml`, shared with the daily table), so every number matches what the user sees drilling into that month.

- **Year dropdown**: built from the range of years present in `exerciseDailyMetrics` (oldest→newest, derived from a first/last date query). Defaults to the most recent year. Changing it reloads that year's goals, daily records, and activities.
- **Columns**: identical set to the Daily Metrics grid — Weight, Sleep, Body Bat., Steps, the 📏 Exercise group (Total/Walk/Run/Dogs Mi. + one column per tracked exercise), Burn, Food Cal., +/- Diff, the 🥗 Nutrition group (Protein/Carbs/Fiber/Fat/Water), and each custom metric column whose active window overlaps the selected year. The 📏 Exercise and 🥗 Nutrition toggle buttons share the same sticky prefs (`dmExtraColsOpen`, `dmNutriColsOpen`) as Daily Metrics.
- **Per-month lines**: the **Totals** line always shows. Two checkboxes — **Show Avg line** and **Show Goal line** (sticky prefs `sumShowAvg` / `sumShowGoal`) — reveal stacked **Avg** and **Goal** lines beneath each month (up to 3 lines per month). Toggling flips a class on the container (no re-render). Avg/Goal lines render only for months that have data and are not in the future.
- **Weight**: the Totals weight is the month's 1st-to-1st loss/gain (green when losing, red when gaining); the Avg weight is per-day loss — same logic as Daily Metrics. Past months use the next month's first weigh-in as the ending weight (December pulls January of the next year, which the year query range includes).
- **Future / empty months**: all 12 rows always render; months with no data (including future months in the current year) show a single cleanly blank line.
- **Weight Chart**: collapsible accordion reusing the Daily Metrics chart component (`_dmRenderWeightChart` with unique element ids to avoid duplicate-id collisions). Range selector defaults to **Selected Year** (year-to-date for the current year, full calendar year for a past year); also offers Last 30/60/90 Days, This Year, **From date…** (date picker, own sticky `sumWeightChartFromDate`), All Time. A **⚙ Settings** button opens the same shared Weight Chart Settings popup as Daily Metrics (`openWeightChartSettings('sum')`) — Rolling Days here is the Summary-only `sumWeightChartRollDays` (separate from Daily Metrics), while Show Projected / Show Missing are the shared toggles. Sticky prefs `sumWeightChartOpen` / `sumWeightChartRange` / `sumWeightChartRollDays`; shares the `dmWeightChartProjected` projected-weight and `dmWeightChartShowMissing` show-missing-days toggles.
- **Exercise Summary**: collapsible accordion rendering the same per-activity-type grid as the Daily Metrics Summary card — built by the shared `_exBuildSummary` → `_exSummaryTableHtml` (columns: Activity, Times, Total Time, Burned, Weight [cal÷3500], Cal/Hour, plus Walked/Ran/Total/Distance when present, with a recomputed Total row). Reads the already-loaded year `allActs` (no extra query) filtered client-side by range. Range dropdown offers **Selected Year** (whole calendar year of the selected year) plus one entry per month (January–December of that year); an empty period shows a "No exercise activities for this period" message. Sticky prefs `sumExGridOpen` / `sumExGridRange`. Requires the full `_exTypes` map, which the Summary page now populates alongside `_dmTypeRoleMap`.
- **No new Firestore collections** — reads `exerciseDailyMetrics`, `exerciseActivities`, `exerciseGoals`, `exerciseMetricDefs`, `exerciseTypes`.

### Activities List (`#exercise-activities`, `exercise.js`)
Displays logged exercise activities in a filterable, sortable list.

**Filter bar:**
- **Month dropdown** + **Year dropdown** — picks which month to display; defaults to current month/year on every visit
- **Activities dropdown** (second row, below month/year): "All Activities" + every non-archived activity type sorted alphabetically. Defaults to All on every visit (not sticky). Filters the list client-side to the selected type; the Miles Summary Card stays month-wide regardless of the filter.
- **Averages / Totals rows** (desktop table, single type selected only): two labeled rows appear above the column headers. **Averages** (top, cream tint): avg duration, avg miles, avg pace (total duration ÷ total miles — per-500m for meter-based types), avg calories. **Totals** (blue tint): activity count (in the Day column), total duration, total miles, total calories. Averages divide by the number of activities that have a value for that field. Hidden when "All Activities" is selected.
- **Manage Types** link: navigates to `#exercise-types`
- **+ Activity** button: navigates to `#exercise-activity/new`
- **Miles Summary Card** (below filter bar): same card as Daily Metrics — Total / Run / Walk / Dogs miles, daily avg, goal, pacing (current month) or final vs goal (past month)
- **Period Summary Card** (collapsible, above the Miles Summary Card): a per-activity-type rollup for the selected month. Always covers all types regardless of the activity-type filter; starts collapsed on every visit (state `_exSummaryCollapsed`, default true). Header reads "Summary · {Month} {Year}". Built by `_exBuildSummary()`, rendered by `_exRenderSummaryCard()`, toggled by `_exToggleSummary()`. One row per type (sorted by total duration desc, then name) with columns: **Activity**, **Times** (count), **Total Time** (summed duration, H:MM:SS), **Burned** (summed calories), **Weight** (pounds-equivalent of the burn = calories ÷ 3500, 2-decimal), **Cal/Hour** (calories ÷ hours, 1-decimal), and conditional distance columns. Weight and Cal/Hour are blank when a row has no calories; Cal/Hour is also blank when a row has no duration. Split types (`runWalkRole: 'split'`) populate **Walked** (`miles`), **Ran** (`runMiles`), and **Total** (walked+ran); walk-role types fill **Walked**, run-role fill **Ran**; other distance-tracking types fill a single **Distance** column (meters types like Row Machine show a " m" suffix). Distance columns only render if at least one row uses them. A bold **Total** footer row sums Times/Total Time/Burned and the mileage columns. **Weight** and **Cal/Hour** are NOT summed in the footer — they are recomputed from the totals (total burn ÷ 3500, and total burn ÷ total hours) so each stays a true ratio for the whole period. The footer **Total** cell is the grand total of the entire Walked + Ran columns (all walking and running miles across every type — not just the split-type rows), even though the per-row **Total** stays blank for walk-only and run-only rows. The Distance column is left blank in the total (mixed units). Uses a dedicated `.ex-summary-wrap` (not `.ex-table-wrap`) so the table shows on mobile and scrolls horizontally inside the card.

**Display:**
- Ordered newest → oldest by `activityDate`
- Desktop: 8-column table — Date | Day | Type | Duration | Miles | Pace | Cal | Comment
- Mobile (< 640 px): two-line cards, max 3 items per line
  - Line 1: `Thu 5/8/26` | `Running 🐾` | `25:30`
  - Line 2: `3.1 mi @ 8:14/mi` | `310 cal` | comment text
- 🐾 paw icon shown inline on Type when "With Dogs" was logged
- Miles, Pace, and 🐾 blank for non-mileage types
- Pace blank if either miles or duration is missing
- Duration displayed as MM:SS (`25.5 → 25:30`, `90 → 1:30:00`); blank if not recorded
- Empty state: "No activities found for this period."
- Clicking any row navigates to `#exercise-activity/{id}` to edit

**Firestore**: loads up to 500 most-recent `exerciseActivities` docs, filtered client-side.

### New / Edit Activity (`#exercise-activity/:id`)
Route param is `new` for create, or a Firestore doc ID for edit. Breadcrumb: Life › Exercise › Activities › New/Edit Activity. Navigate back via breadcrumb or Cancel button.

**From Picture** (new mode only, shown when LLM is configured in Settings):
- A "📷 From Picture" button appears at the top of the form under a "— or fill from a photo —" divider
- User selects a screenshot from their fitness app (e.g. Samsung Health, Strava)
- The image is compressed and sent to the configured LLM with a prompt asking it to extract: activity type, duration, miles, and calories
- The LLM returns a JSON object; the form fields are pre-filled directly with no confirmation step
- Fields extracted: activity type, date (YYYY-MM-DD), time (HH:MM 24-hr), duration, miles, calories
- Date defaults to today and time defaults to now if the LLM cannot read them from the image
- The user reviews and edits as needed, then saves normally
- If the LLM cannot identify a field, it is left blank (except date/time which fall back to now); the LLM's note appears in a status line below the button

**Form fields:**
- **Activity Type** (required) — searchable dropdown; type to filter, click to select, or type a new name and click "➕ Add '[name]' as new type" to create on the fly
- **Date** (required, defaults today), **day-of-week label** (updates on date change), and **Time** (optional native time picker) — all on one row, matching the journal entry layout. Duration field uses `inputmode="text"` so the full keyboard (including colon) is available on mobile.
- **Duration** — accepts `MM:SS` (e.g. `45:26`), `H:MM:SS` (e.g. `1:15:00`), or decimal minutes (e.g. `45.5`); a friendly label (e.g. "45 min 26 sec" or "1 hr 15 min") appears to the right of the field as you type; stored as decimal minutes in Firestore
- **Miles / Walked Miles** — shown only when `tracksMiles: true`. For Trail Running, Mixed Run, and Treadmill the label reads "Walked Miles"; for all other types it reads "Miles"
- **Run Miles** — shown only for Trail Running, Mixed Run, and Treadmill; a separate field for the running portion of a split workout
- **Total Miles** — read-only calculated field (Walked Miles + Run Miles); shown only for the 3 split-miles types; used for pace calculation
- **Pace** — auto-calculated (min/mile) shown as a read-only preview; uses total miles for split-miles types, plain miles otherwise
- **Calories** — always shown
- **With Dogs** checkbox — shown only when the selected type has `withDogs: true`
- **Notes** — multi-line textarea

**Add-on-fly flow** (inline, no modal):
1. User types a name not in the list and picks "➕ Add … as new type"
2. Panel asks: "Track Miles for this type?" → Yes / No
3. Panel asks: "With Dogs option for this type?" → Yes / No
4. Type is saved to `exerciseTypes` and selected; inline panel disappears

**Save**: writes to `exerciseActivities`, navigates back to `#exercise-activities`.
**Delete** (edit mode only): confirm dialog → delete → navigate back.

**Firestore collections**: `exerciseActivities` (fields: `typeId`, `activityDate`, `durationMinutes`, `miles`, `runMiles`, `calories`, `withDogs`, `comment`), `exerciseTypes` (fields: `name`, `tracksMiles`, `withDogs`, `isDefault`, `archived`).

### Manage Activity Types (`#exercise-types`)
Lists all non-archived types, sorted built-ins first (alphabetical) then custom (alphabetical). Breadcrumb: Life › Exercise › Activities › Manage Types.

- **Built-in types** (13 defaults): shown with name + flag icons + "built-in" badge. No edit/delete buttons.
- **Custom types**: shown with name + flag icons + **Rename** and **Delete** buttons.
  - **Rename**: replaces name with an inline text input + Save / Cancel. Save updates the Firestore doc; existing activities automatically reflect the new name (they store `typeId`, not name).
  - **Delete**: confirm dialog → sets `archived: true` → type disappears from dropdown. Past activity history is unaffected.

Flag icons: 📏 = tracks miles, 📐 = tracks meters, 🏃 = run miles, 🚶 = walk miles, 🏃🚶 = split (walked + run separately), 🐾 = with-dogs option.

Seeded on first visit to any exercise page (16 built-in defaults, including **Workout** — used for activities created by Fitness → Workouts; accounts seeded earlier get it added once by `_exEnsureWorkoutType()`). Each type has:
- `name`, `tracksMiles` (bool), `distanceUnit` ('miles'|'meters'), `runWalkRole` ('run'|'walk'|'split'|null), `withDogs` (bool), `isDefault` (bool), `archived` (bool)

`distanceUnit` controls distance field label and pace display:
- `'miles'` — field labeled "Miles", pace shown as MM:SS/mi (default for all types)
- `'meters'` — field labeled "Meters", placeholder "e.g. 2000", pace shown as MM:SS/500m (Row Machine default). Meters types always have `runWalkRole: null` — they don't count toward goals.

`runWalkRole` controls how miles count toward goals:
- `'run'` — all miles count as run miles (Running)
- `'walk'` — all miles count as walk miles (Walking, Hiking, Mowing, Yard Work)
- `'split'` — `miles` field = walked portion, `runMiles` field = run portion, both tracked separately (Trail Running, Mixed Run, Treadmill)
- `null` — miles don't count toward run/walk goals (Golf, Bike, Row Machine, etc.)

Types with `tracksMiles = true`: Running, Trail Running, Mixed Run, Walking, Hiking, Treadmill, Golf, Mowing, Yard Work, Row Machine, Bike, Stationary Bike
Types with `distanceUnit = 'meters'`: Row Machine
Types with `withDogs = true`: Running, Trail Running, Walking, Hiking

Split-miles UI (Walked Miles + Run Miles fields) is shown when `runWalkRole === 'split'`.

### Data Model
**`exerciseActivities`** (per-user): `typeId`, `durationMinutes` (decimal, nullable), `miles` (nullable — stores meters for meter-unit types; "Walked Miles" for split-miles types), `runMiles` (nullable — "Run Miles", only for split-role types), `withDogs` (nullable bool), `calories` (nullable), `comment`, `activityDate` (ISO datetime), `createdAt` Workout-created activities also carry `workoutSessionId` and `workoutName` (Fitness → Workouts, chunk 2.6).

**`exerciseTypes`** (per-user): `name`, `tracksMiles`, `runWalkRole`, `withDogs`, `isDefault`, `archived`, `createdAt`

---

## Part 8b: Credentials

**Plan document**: `PWPlan.md`

**JS file**: `js/credentials.js`

Stores passwords, usernames, API keys, and other sensitive data. No encryption — Firebase Auth login is sufficient security.

### Life Page Tile
Simple tile labeled **Credentials** (🔑) always visible on the Life page.

### Data Model
| Collection | Key Fields |
|---|---|
| `credentials` | `personId` (null = "Me"), `categoryId` (null = Uncategorized), `name`, `url`, `username`, `credentialType`, `credentialValue`, `previousCredential`, `email`, `notes`, `secretQA`, `payForService` (bool), `paymentFrequency` (Monthly/Yearly/One Time/Other), `paymentAmount` (raw number, null when not paid), `paymentMethodId` (credential id of a Payment Methods item, or null), `order`, `updatedAt`, `createdAt` |
| `credentialCategories` | `name`, `order`, `createdAt`, `system` (e.g. `'paymentMethods'` for the protected category) |
| `settings/credentials` | `{ enrolledPersonIds: [contactId, …] }` |

**Credential types**: Password, API Key, Client Secret, Social Security Number, Code.

**Payment Methods (system category)**: A protected category (`system: 'paymentMethods'`) auto-seeded per account on first load, pinned to the top of the category list. It holds the user's cards/accounts and cannot be renamed, deleted, or drag-reordered. Otherwise it behaves like a normal category (holds credentials, has a [+] add button). Its items feed the "Payment Method" dropdown on the credential form (see below).

**Linked Payments roll-up**: The expanded detail of a Payment Methods item shows a collapsible **Linked Payments** accordion at the bottom, listing every credential (across all people) whose Payment Method points to it. Each row: name · frequency · amount, with the owner's name appended when it differs from the payment method's owner (e.g. `Apple TV (Danielle)`). Clicking a row opens that credential's Edit page. **One Time** charges are excluded entirely; **Other** charges are listed but not summed. The header shows the count of listed items and recurring totals: `$X/mo · $Y/yr` (Monthly counts as amount/mo and amount×12/yr; Yearly as amount/yr and amount÷12/mo). Totals are hidden when there are no recurring charges.

### Page: Credentials List (`#credentials`)
- **Person filter** (dropdown at top): Me (default) + enrolled contacts; filters all categories/counts. When other people have shared credentials with you, a last option **Shared with me (N)** lists those (see "Sharing individual credentials")
- **Search box**: searches `name` and `url` fields client-side; hides non-matching categories; updates count badge to "N of M" while active
- **Category accordions** (outer): shown in user-defined order; count badge reflects current person filter; empty categories always shown; each header has a **[+]** button to add a credential pre-filled with that category
- **Credential accordions** (inner): show credential name in header; drag-to-reorder within or across categories; collapsed by default
- **Expanded credential** shows: URL (clickable link), email, username + 📋 Copy, credential type + value (masked ••••••) + 👁 Reveal + 📋 Copy, **Payment** row (when `payForService` — e.g. "$100.00 / Monthly"), last updated, previous credential (masked) + 👁, secret Q&A, notes, **[Edit]** and **[Delete]** buttons
- **Copy behavior**: button shows "Copied!" for 2 s; clipboard auto-cleared after 60 s
- **Uncategorized** is a virtual category (credentials with `categoryId: null`) — always last, cannot be deleted
- **[Manage ▾]** dropdown: Manage Categories → `#credentials/categories`; Manage People → modal

### Page: Add Credential (`#credentials/add`)
Full-page form with all fields. No fields required. Person defaults to current page filter. Category can be picked from existing or a new one typed in line (creates on save). When navigated from a category's [+] button, that category is pre-filled.

**Pay For Service**: A checkbox; when checked, reveals a **Frequency** dropdown (Monthly / Yearly / One Time / Other), an **Amount** field, and a **Payment Method** dropdown. The amount is stored as a raw number and formatted to currency on blur (e.g. `100` → `$100.00`). The Payment Method dropdown lists **all** credentials in the Payment Methods category (any person), excluding the credential being edited; `— None —` is the default. A previously-selected method that has since left the category is preserved and labelled "(not in Payment Methods)". Unchecking clears frequency, amount, and payment method on save. The expanded credential shows a **Payment** row and, when a method is set, a **Paid With** row. (Roll-up totals across credentials are planned later.)

### Page: Edit Credential (`#credentials/edit/{id}`)
Same form as Add, pre-filled. Credential value shown **unmasked** in the form. On save: if credential value changed → old value auto-moves to Previous Credential and `updatedAt` is set to today.

### Page: Category Management (`#credentials/categories`)
- **Payment Methods** system category pinned at the **top** with a "System — cannot be renamed or deleted" label and no Rename/Delete/drag controls (rename/delete also hard-guarded in code)
- Drag-to-reorder list of all real categories; order saved to Firestore as `order` field
- Inline rename (Rename → input → Save/Cancel)
- Delete: moves all credentials in that category to Uncategorized (with confirmation), then deletes
- Add new category via text input at bottom
- Uncategorized row shown pinned at the bottom; cannot be deleted or reordered

### Sharing individual credentials (C1)
A credential can be shared one at a time with groups (Settings → Sharing), View only or Can edit per group. Plan: `SharedFinancialPlan.md`.
- **Mechanism — audience shares.** Credentials in a share live in `shares/{shareId}/credentials/{credId}` (same document ID and fields as private). One share of kind `credentials` exists per distinct audience (the same groups with the same roles, e.g. "Credentials — Family (view only)"); `_shAudienceKey` compares audiences. The **Share** button on an expanded credential (owner only; "Sharing…" once shared) opens the common share dialog (`shOpenCredentialShareDialog`, `_shDlg.kind = 'credential'`). Saving **moves** the one record (`shMoveCredential`): create the matching share if none exists (its own write, before anything goes inside), then one atomic batch (set in the new place + delete the old), then the old audience share is deleted when empty. Choosing "Not shared" for everything, or **Stop sharing**, moves it back to the private list. No security-rule change was needed; no backup file download (one small record).
- **One stored record.** The owner and the people it is shared with read and write the same document. The owner's category and person lists are private, so a shared record carries `sharedCategoryName` and `sharedPersonName` as plain text (refreshed whenever the owner edits it, drags it to another category or deletes the category), plus `createdBy` / `updatedBy` (uids).
- **Owner view.** Shared credentials stay in the normal list (`_credentials` rows carry `_shareId`), with a **Shared** badge next to the name; reordering and deleting write to the shared copy (`_credRef(item)`), and "Remove person" deletes theirs wherever they live.
- **Recipient view.** The Person drop-down gets **Shared with me (N)** (value `__shared`): credentials grouped as "{owner} — {category name}", each with a **View only** / **Can edit** badge and a **Shared by** row; no drag handle, no Payment Methods roll-up. View only: no buttons (and the edit page says "View only"; the rules refuse writes). Can edit: **Edit** and **Delete**; the edit form shows only the login fields (no Person, Category or Pay For Service, which belong to the owner's private lists) and save writes just those fields plus `updatedBy`. "History" row (`Added by … · Last changed by …`) appears when "Show who added/modified" is on. Editors cannot add credentials to someone else's share or change who it is shared with.
- **Backup / Restore.** `runBackup` adds `sharedCredentials` (Data file: for each of my credential shares, its rows, `shBackupSharedCredentials`); `runRestore` calls `shRestoreSharedCredentials`, which brings them back as private credentials, skipping any that are still shared. Credentials shared with me are not in my backup.
- Verified with two real accounts: View only is refused every write (rules) and has no buttons; Can edit changes the shared record and the owner sees it with the change label; changing the audience moves the record into the existing matching share and removes the emptied one; Stop sharing returns the record including the editor's change; backup bundle and restore (skip-if-shared) round trip.

### Manage People Modal
- Lists enrolled contacts with **Remove** button (removes from enrolled list and deletes their credentials)
- ContactPicker to add new contacts from the `people` collection
- "Me" (personId: null) is always available and cannot be removed

### Routes
| Hash | Page |
|---|---|
| `#credentials` | Credentials list |
| `#credentials/add` | Add new credential |
| `#credentials/edit/{id}` | Edit existing credential |
| `#credentials/categories` | Category management |

### Backup
`credentials` and `credentialCategories` included in `BACKUP_DATA_COLLECTIONS`.

### `people.parentPersonId` — REQUIRED on every write
The Contacts list, the `#people` list, and the unfiltered contact picker all select top-level contacts with `where('parentPersonId', '==', null)`.

**Firestore equality filters never match a document that is missing the field.** A person doc written without `parentPersonId` is therefore invisible in all three places, even though its `#contact/{id}` profile opens fine from elsewhere. Every creator must write an explicit `null` for a top-level person — omitting the field is a silent bug, not a default.

Creation sites (all now compliant): `contacts.js` `ensureMeContact()` / `savePerson()` / the facility-staff path, `people.js` `savePerson()`, `neighbors.js` `_nbSaveNewNeighbor()`, `investments.js` (auto-created "Me"), and both QuickLog new-person paths in `secondbrain.js`.

**One-time repair**: `backfillPeopleParentId()` in `contacts.js`, called fire-and-forget from `initApp()` after `initAppName()` resolves. Reads the `people` collection (the broken docs cannot be found by query — a filter on the field is what they fall out of), filters client-side for `parentPersonId === undefined`, and batch-writes `null` in chunks of 400. Guarded by `peopleParentBackfillDone` in `settings/main`, set only after a successful pass so a failure retries next session. Docs with a real parent ID are untouched.

---

## Part 8c: Investments

**Plan document**: `InvestmentPlan.md`

**JS file**: `js/investments.js`

Person-scoped financial account tracker. The **canonical storage** for financial accounts — the Legacy Financial Accounts tab reads from these same records rather than duplicating them. The Investments section is structured as a hub with sub-pages.

### Life Page Tile
Tile labeled **Financial** (📈), always visible on the Life landing page → navigates to `#investments` hub.

### Hub (`#investments`)
Live dashboard above a static nav-card grid.

**Dashboard card** (loads async after page renders):
- **Group selector**: dropdown shown only when >1 group exists; switching re-renders the dashboard for the selected group.
- **Heroes row**: Net Worth and Invested side-by-side in large type (computed live from holdings `lastPrice` × shares + cash balances, same as the Summary page).
Three collapsible accordions appear below the heroes row. Each has a toggle button (▾/▸ chevron) and persists its open/closed state to `localStorage` (default open). Shared builder: `_investBuildAccordion()`.

- **Performance accordion** (`investHubPerfOpen`, toggle: `_investToggleHubPerf()`): four stat cards (Day / Week / Month / YTD), all same `invest-hub-stat-cell` format on one row. Each shows label, $ gain/loss, and % change vs. the baseline snapshot of that type (see Period Performance for the baseline-selection rule). Shows "—" when no snapshot exists.
- **Retire Estimate accordion** (`investHubRetireOpen`, toggle: `_investToggleHubRetire()`): the full "If I Retire Today" widget (same as Summary page) including all six stat cards, ? help popups, gear settings panel, and SS/budget data. Retire widget data (SS, budgets, me-age) is loaded in parallel with period baselines in `_investRenderHubBody()`.
- **All-Time Highs accordion** (`investHubAthOpen`, toggle: `_investToggleHubAth()`): four ATH cards (Daily / Weekly / Monthly / Yearly) plus the "vs Daily ATH" companion card. Built by shared `_investBuildAthHtml(groupId, currentNetWorth)` (also used on Summary page).

**📡 Update All Prices bar**: Shown between the group switcher and the dashboard body. Button calls `_investUpdateHubAllPrices()`, which routes through `_investUpdateAllPrices()` using the hub's active group, then re-renders the dashboard. A formatted last-updated timestamp (e.g. "5/5 10:15am") appears beside the button and is populated on page load from `_investConfig.lastUpdateAllTimestamp`.

**Nav cards** (always visible below the dashboard):
- **Accounts** → `#investments/accounts`
- **Summary** → `#investments/summary`
- **Stock Rollup** → `#investments/stocks`
- **Snapshots** → `#investments/snapshots`
- **Budgets** → `#budget`
- **SS Benefits** → `#investments/ss-benefits`
- **Retirement Planner** (coming soon)
- **Retirement Projection** (coming soon)

Module state: `_investHubGroupId` persists the selected group across re-renders.

### Person Switcher (Accounts page)
- Dropdown at top: **Me** (personId = `'self'`) + enrolled contacts
- **Manage ▾** → **Manage People** → modal to add/remove contacts from the `people` collection
- Enrolled IDs stored in `settings/investments.enrolledPersonIds[]`
- Changing person reloads the account list

### Accounts (`#investments/accounts`)
Each account is a doc in `investments/{personId}/accounts/`.

**Account list grouping**:
- When viewing "Me": **My Accounts** group (non-joint) + **Joint Accounts** group (ownerType=joint)
- When viewing a contact: **[Name]'s Accounts** group (their namespace) + **Joint Accounts** group (self-namespace docs where ownerType=joint AND primaryContactId=contactId, loaded client-side)

**Collapsed card**: drag handle (⠿, personal accounts only) · tax category badge · Nickname — Institution · ····last4 · [Joint] badge (if joint and shown in contact view) · expand chevron

**Expanded card** shows: Type, Owner (Personal or "Joint with [Name]"), Cash Balance (if set), URL (clickable), Login Notes, Beneficiary, Sensitive box (Account Number, Username, Password), and **[Edit]** / **[Archive]** (or **[Restore]** if archived).

**Tax category badge** (derived from account type):
- Roth (green): Roth IRA, Roth 401k, HSA
- Pre-Tax (orange): Traditional IRA, Traditional 401k, Self-directed 401k, 403b, 529
- Brokerage (purple): Brokerage Individual, Brokerage Joint
- Cash (blue): Checking, Savings, Money Market, CD
- Other (gray): all other types

**Joint accounts**: stored under 'self' namespace with `ownerType='joint'` + `primaryContactId`. Appear in both "Me" view (Joint Accounts group) and the co-owner's contact view (loaded via second client-side query of self namespace).

**Archive vs. delete**: accounts are never hard-deleted. `archived: true` hides from default list; **Show Archived** toggle reveals them. Legacy Financial shows only active accounts.

**Drag-to-reorder**: SortableJS on personal (non-joint, self-namespace) accounts only; saves `sortOrder` via batch write.

### Encryption
Sensitive fields (`accountNumberEnc`, `usernameEnc`, `passwordEnc`) use AES-GCM via `legacy-crypto.js` — same passphrase and session key shared with Legacy section.

### Add / Edit Form Fields
Account Type (required), Nickname (required), Owner radio (Personal / Joint), Joint With contact select (shown when Joint), Institution, Last 4 Digits, Cash Balance ($), URL, Login Notes (textarea), Beneficiary, Account Number (sensitive), Username (sensitive), Password (sensitive).

**Account Holder field**: First field on the form. `<select id="investFormPersonNs">` populated with "Me" (`value="self"`) + each enrolled contact. Disabled (single option) when no contacts are enrolled. On add: defaults to `_investFormOriginalNs` (set from `_investPersonFilter` at page load). On edit: defaults to the account's current namespace. Preserved in `_investFormDraft.personNs` across passphrase unlock re-renders.

**Owner change / migration**: If the selected namespace differs from `_investFormOriginalNs` on save: creates a new account doc in the target namespace, batch-copies all holdings (preserving doc IDs), batch-deletes old holdings, deletes the old account doc, then sets `_investPersonFilter` to the new namespace so the Accounts list returns to the correct person.

**Cash Balance field**: `type="text"` with `inputmode="decimal"`. On blur formats to `$X,XXX.XX`; on focus strips to raw number for editing. Save functions strip `$`/`,` before parsing.

### Account Detail (`#investments/account/:ns/:id`)
`:ns` = person namespace (`'self'` or a contact ID); `:id` = account doc ID.

**Header**: Nickname, Edit Account button, institution, tax category badge, account type label, joint co-owner (if applicable).

**Total Value card**: Total = Σ(shares × lastPrice) + cashBalance + pendingActivity. Also shows Holdings subtotal and Cash Balance subtotal (for non-cash accounts).

**Cash Balance editor**: `type="text"` inline field + Save button. Displays formatted as `$X,XXX.XX`; click to edit raw number. For bank accounts labeled "Account Balance"; for investment accounts labeled "Uninvested Cash Balance". Writes directly to the account doc.

**Holdings section** (investment accounts only): Compact scrollable table — one row per holding. Columns: Symbol/Name · Qty · Price · Cost/sh · Gain $ · Gain % · Value · % Acct · ✏🗑 icon buttons. Totals footer row shows aggregate value and total gain (when all holdings have a cost basis). Holdings stored in `holdings` subcollection with fields: `ticker`, `companyName`, `shares`, `costBasis` (per share, optional), `lastPrice`, `lastPriceDate`, `createdAt`.

**Gain $ / Gain %**: (lastPrice − costBasis) × shares / (costBasis × shares). Shows "—" if costBasis or lastPrice is missing.

**% Acct**: holding value / (holdingsTotal + cashBalance + pendingActivity) × 100.

**Pending Activity row**: Always present in the holdings table for investment accounts. Ticker label `PEND`, name `Pending Activity`. Stored as `pendingActivity` (number, can be negative) on the account doc. Editable inline via ✏ button — `_investEditPendingInline` / `_investCommitPendingInline` / `_investCancelPendingInline`. Deletes the field (rather than storing 0) when set to zero. Rolls up into the `invCash` bucket in `_investComputeGroupTotals`. `_investFmtPending(val)` formats negative values as `-$X,XXX.XX`.

**Add/Edit Holding modal**: Ticker (auto-uppercased), Company/Fund Name (auto-fetched from Finnhub `/stock/profile2` on ticker blur if name is empty), Shares, Cost Basis/Share ($). Company name auto-fetch only triggers if the field is blank — never overwrites existing values.

**Holdings modal fields**: Ticker (auto-uppercased), Company/Fund Name, Shares (decimal).

**Update Prices button**: Fetches live prices for all holdings in this account using the two-phase approach (Finnhub → Yahoo Finance proxy fallback, see "Price Fetching Architecture"). Deduplicated — one fetch per unique ticker even if it appears multiple times. Button shows spinner + "Updating…" while in flight; on completion shows "✓ Updated just now" or lists failed tickers. If key is missing, shows a message directing the user to Settings. Prices stored as `lastPrice` (number) + `lastPriceDate` (ISO string) on each holding doc.

**Bank/cash accounts**: No holdings section shown; only the cash balance editor.

### Groups (`#investments/groups`)
Stored in `userCol('investmentGroups')`. Fields: `name`, `personIds[]` (always includes `'self'`), `snapshotFrequencies[]` (`daily`/`weekly`/`monthly`/`yearly`), `isDefault` (true for the auto-created Me group), `createdAt`.

**Auto-create**: On every visit to the hub (`loadInvestmentsPage()`), `_investEnsureMeGroup()` checks whether any group doc exists; if not, creates the Me group with all four frequencies.

**Manage Groups page**: Lists all groups as cards (name, people, frequency badges). **+ Add Group** navigates to `#investments/group/new`; **Edit** navigates to `#investments/group/edit/:id`. Both open the standalone Add/Edit Group page (`page-investments-group-edit`, loaded by `loadInvestmentsGroupEditPage`). Me is an optional checkbox (not always-included); non-default groups have a **Delete** button. Default group cannot be deleted.

**Add/Edit Group page** (`#investments/group/new`, `#investments/group/edit/:id`): Standalone form with Group Name field, People checkboxes (Me + enrolled contacts), and Snapshot Frequencies checkboxes (Daily/Weekly/Monthly/Yearly). **Save** writes to Firestore then navigates to `#investments/groups`. **Cancel** navigates to `#investments/groups`.

**Group switcher** (`_investRenderGroupSwitcher(containerId, selectedGroupId)`): Renders a labeled `<select>` into the given container element. Hidden (empty) when only one group exists. The `<select>` fires `_investOnGroupSwitch(groupId)`, which delegates to `_investGroupSwitchHandler` — a module-level variable set by each page that embeds the switcher.

**Group persistence across pages** (`_investActiveGroupId`): Shared module-level var. When a group is selected on any page (Hub, Summary, Snapshots), both the page-specific group var and `_investActiveGroupId` are updated. Child pages (Summary, Snapshots) initialize their group from `_investActiveGroupId` if their own page-level var is null, so the group selected on the Hub carries over automatically.

**Joint account rule**: Joint accounts only contribute to a group's totals when ALL parties of the joint account are members of that group.

### Finnhub API Key + Yahoo Worker URL + FMP API Key
Stored in `userCol('settings').doc('investments')`: `finnhubApiKey`, `yahooWorkerUrl`, and `fmpApiKey`.
Configured in Settings → General Settings → Investments (Finnhub) accordion; the FMP key has its own **Stock Analyzer (FMP)** accordion card (password input + Show toggle + Save + Test). The FMP **Test** button calls the profile endpoint (`/stable/profile?symbol=AAPL`, falling back to legacy `/api/v3/profile/AAPL`) directly from the browser — validating both the key and CORS, and reporting which API generation responded. The Stock Analyzer's data layer will prefer FMP when a key is present (Phase 3 integration — see `StockAnalyzerPlan.md`). **Dual-purpose (post-Phase-3)**: the same key also powers the FMP fallback tier in the price-update pipeline below (`_investFmpFallback`) — one key configured, two features benefit.
`_investInvalidateYahooWorkerUrl()` called by settings.js after saving, same pattern as Finnhub key.

The **Yahoo Worker** is a Cloudflare Worker the user deploys once. It accepts `?ticker=SYMBOL`, fetches `https://query1.finance.yahoo.com/v8/finance/chart/SYMBOL` server-side (no CORS), and returns the JSON with `Access-Control-Allow-Origin: *`. Help modal (`yahooWorkerHelpModal`) includes full setup instructions and the complete Worker code to paste.

### Finnhub API Key (legacy heading — see above)
Stored in `userCol('settings').doc('investments').finnhubApiKey`. Configured in Settings → General Settings → Investments (Finnhub) accordion. Help modal walks through free account signup at finnhub.io, copying the key from the dashboard, and testing it with a live AAPL quote. The module caches the key in `_investFinnhubApiKey`; saving a new key in Settings calls `_investInvalidateFinnhubKey()` to force a re-read.

### Price Fetching Architecture

**Three-phase price fetch** (FMP tier added post-Phase-3) — used by "Update Prices" (account detail), "Update All Prices" (summary page/hub), and Stock Rollup's "Update All Prices":

**Phase 1 — Finnhub** (`_investFetchPriceFinnhub(ticker, apiKey)`):
- Calls `https://finnhub.io/api/v1/quote?symbol=TICKER&token=KEY`
- Returns `data.c` (current price) or `data.pc` (previous close) if `c` is 0
- Returns `null` (not throws) for non-403 HTTP errors or when the API returns no data
- Throws only on HTTP 401 (invalid API key) — caller aborts immediately
- **Limitation**: Finnhub free tier returns HTTP 403 for mutual funds (FXAIX, VTTHX, etc.) — treated as `null`, not an error

**Phase 2 — FMP fallback** (`_investFmpFallback(tickers, priceMap)` → `_investFetchPriceFmp(ticker)`):
- Called for any ticker Finnhub missed, **before** the Yahoo phase. Reuses the Analyzer's FMP module — same per-user key (`settings/investments.fmpApiKey`), `anaFmpHistory(ticker, from, to)` over the trailing 10 days, latest close taken as "current price" (mutual funds price once/day, so this is correct).
- **No-op when no FMP key is configured** — every ticker passes through unchanged to Phase 3, so the free/no-key path is byte-identical to before this tier existed.
- **Direct browser call, no CORS proxy** — this is the actual reason this tier was added: mutual-fund/stock failures that only happen on some networks (corporate firewalls/security tools like Zscaler blocking the Phase 3 public proxy domains) bypass the block entirely, since FMP is called straight, the same way the Analyzer's own price fetches are.
- **Coverage is inconsistent for mutual funds** — verified live: FMP has FXAIX and VTTHX but not RDFTX. This is a fallback tier, not a Yahoo replacement; unresolved tickers still fall through to Phase 3.
- Mutates `priceMap` in place for resolved tickers; returns the still-unresolved list for Phase 3.

**Phase 3 — Yahoo Finance** (`_investFetchYahooBatch(tickers)`):
- Called for any ticker still unresolved after Phases 1–2
- Fetches per-ticker using `https://query1.finance.yahoo.com/v8/finance/chart/TICKER?interval=1d&range=1d`
- **CORS problem**: Yahoo Finance blocks direct browser requests from GitHub Pages domains.
- **If `yahooWorkerUrl` is configured** (Cloudflare Worker): fetches directly via `workerUrl?ticker=TICKER` — no delays, no proxy chain needed. The Worker runs server-side, so CORS is not an issue. Still the only tier that guarantees zero proxy-blocking failures regardless of network.
- **If not configured** (fallback): routes through a chain of free public CORS proxies with retry logic:
  1. `https://api.allorigins.win/raw?url=...` — most reliable; retried once after 1200ms (handles cold rate-limit on first ticker)
  2. `https://corsproxy.io/?...` — secondary
  3. `https://api.codetabs.com/v1/proxy?quest=...` — tertiary
  - 800ms delay between per-ticker calls in the proxy path
- Price extracted from `data.chart.result[0].meta.regularMarketPrice`
- Tickers still unresolved after all three phases land in the failure list/modal with `'not found in Finnhub, FMP, or Yahoo'` (account/stocks pages) or `'not found'` (summary page).

**Why Yahoo v8/chart instead of v7/quote?**
The v7/quote endpoint accepts multiple symbols in one call but returns empty results for mutual funds. The v8/chart endpoint is per-ticker but returns data for both stocks and mutual funds. The per-ticker approach with delay is the only reliable path.

**Why not use the AI/LLM API as a fallback?**
ChatGPT on the web can look up real-time stock prices because it has browsing tools. The raw `/v1/chat/completions` API used by this app is the language model only — it has a training data cutoff (months to years old) and no internet access. Prices returned by the LLM API would be stale and unreliable. This approach was implemented, confirmed stale, and removed. Finnhub + Yahoo is the correct solution.

**Deduplication in Update All Prices**:
`_investUpdateAllPrices()` collects all unique tickers across every account in the group before fetching — if FXAIX appears in 4 accounts, it fetches once and writes to all 4 holdings. This reduces API calls and avoids proxy rate limits.

**What was tried and failed (decision log)**:
- Yahoo Finance direct (no proxy): blocked by CORS for all GitHub Pages domains
- Yahoo v7/quote batch endpoint: returns empty for mutual funds even when proxy works
- Double-encoding bug: `encodeURIComponent(yahooTarget)` where `yahooTarget` already contained a comma resulted in `%252C` — Yahoo returned empty. Fixed by keeping tickers as plain `ticker` (no encoding in the target URL, encoding only in the proxy wrapper URL).
- LLM API fallback: implemented and removed — training data cutoff makes prices useless for financial tracking
- Rapid successive proxy calls (no delay): allorigins.win rate-limits; FXAIX would succeed, VTTHX immediately after would fail. Fixed with 800ms delay.
- **Cold rate-limit on first ticker**: Even with the 800ms inter-ticker delay, the very first ticker in a batch (e.g., FXAIX) was consistently failing all three proxies while the second ticker (VTTHX, 800ms later) succeeded via proxy 0. Diagnosed from console: proxy 0 and proxy 1 returned CORS errors (the proxy itself returned a non-CORS error response, which the browser blocks), and proxy 2 (codetabs.com) returned `"Edge: Too ..."` — a Cloudflare rate-limit page, not JSON. Root cause: the first cold call hits a short-window rate limit on allorigins.win; by 800ms later the window has cleared. Fix: proxy 0 now gets one automatic retry after a 1200ms pause before falling through to proxy 1. This gives allorigins.win time to clear its burst window on the first ticker without requiring the user to retry manually.

### Stock Rollup (`#investments/stocks`)
Cross-account ticker concentration analysis, filtered to the selected **investment group**. A group dropdown (`_investRenderGroupSwitcher('investStocksGroupSwitcher', …)`, same component as Summary; hidden when only one group exists) sits under the page header. Selection is `_investStocksGroupId`, defaulting to the shared `_investActiveGroupId` (localStorage `investActiveGroupId`); changing it re-renders and updates the shared active group. % NW is relative to the selected group's accounts.

**Data loading**: `_investLoadGroupAccountsForStocks(group)` — wraps `_investLoadGroupAccounts(group)` (same account set as the Summary page: each group person's non-joint accounts, plus joint accounts when a co-owner is in the group), loads holdings, and sets `_ownerName` ('Joint' for joint accounts, else the person's name). **Update All Prices** still uses `_investLoadAllAccountsForStocks()`, which covers ALL enrolled persons regardless of group.

**Aggregation**: `_investAggregateByTicker(accounts)` — iterates all investment-account holdings, groups by ticker symbol, sums shares and value. Holdings with no ticker, or with zero/missing quantity, are skipped (zero-qty holdings would corrupt the weighted-average cost calculation). Also sums `_totals.holdings` across all non-cash accounts to produce `totalInvested` and `overallNetWorth` (includes cash accounts). Bank/cash accounts are excluded from ticker aggregation. Returns `{ tickers[], totalInvested, overallNetWorth }`.

Per-ticker aggregated fields:
- `totalShares` — sum of shares across all holdings of this ticker
- `lastPrice` — most recent non-null `lastPrice` across holdings
- `totalValue` — totalShares × lastPrice
- `totalCostBasisAmount` — sum of `shares × costBasis` per holding (for weighted average)
- `hasCostBasis` — false if any holding is missing a costBasis
- `weightedAvgCost` — `totalCostBasisAmount / totalShares` (computed after aggregation, only when `hasCostBasis`)
- `accounts[]` — per-account breakdown: `{ ns, id, name, ownerLabel, shares, costBasis, lastPrice, value, accountTotal }`

**Summary strip** (above the sort bar): Unique Tickers, Holdings Value, plus Day $, Day %, Total Gain $, Total Gain % summed across the shown tickers. Day figures count only tickers with a `prevClose` (Day % = day gain ÷ prior-close value of those tickers); Total Gain counts only tickers with a full cost basis (% = gain ÷ their cost). Dashes when no ticker qualifies.

**Grid layout** (`_investStocksRowHtml`): 11-column CSS grid (`.ist-row`; `minmax(<fixed px>, Nfr)` tracks, row `min-width: 838px`, so columns line up across all rows and the table scrolls sideways on a phone; the Symbol cell clips long company/account names instead of widening) with columns: Symbol (narrow) · Qty · Price · Day $ · Day % · Cost · Gain $ · Gain % · Value · % NW · chevron. **Day $/Day %** = (lastPrice − prevClose) × shares and (lastPrice − prevClose) ÷ prevClose; sub-rows show the per-account Day $. `prevClose` is a field on each holding doc, written alongside `lastPrice` by all three price-update paths (account detail, Summary/hub Update All, Stock Rollup Update All) from `_investPrevCloseMap`, which the fetchers fill (Finnhub `pc`, FMP prior close, Yahoo `chartPreviousClose`). It reflects the latest price update's session, so it only shows today's move right after an update; blank (—) for holdings priced before this field existed until the next update. Main ticker rows (`.ist-main-row`) show aggregated totals. Gain columns are green (`.ist-gain`) or red (`.ist-loss`). Dashes when cost basis or price is missing.

**% NW**: Each ticker's total value as a percentage of `overallNetWorth` (all accounts, including cash). This is "% of your overall net worth", not just % of invested assets.

**Concentration badges**: `invest-conc-ok` (<10%, gray), `invest-conc-warn` (10–14.9%, orange), `invest-conc-high` (≥15%, red). Applied to the % NW cell.

**Expand/collapse**: Clicking a row toggles `_investStocksExpandIds[ticker]` and shows/hides per-account sub-rows (`.ist-sub-row`). Each sub-row shows: account name (clickable link) · shares · price · cost · gain $ · gain % · value · % of that account.

**🎯 Show dossier (Stage 3.5)**: A button (`.ist-dossier-row`, above the account sub-rows) in each expanded ticker's detail panel opens that ticker's Stock Analyzer dossier via `_investOpenDossier(ticker)` → `#analyzer/dossier/none/{ticker}/dipA`. The sentinel scanId `'none'` puts the dossier in its existing deep-link read-only mode (no real `analyzerScans` doc behind it, so no thesis/exit save and no trade-ticket section — same as any dossier opened without a matching scan). Detector defaults to `dipA` regardless of whether the stock is presently dipping, since that unlocks the broadest evidence (similar-dips history, 🏥 Quality, 🧮 Analyst view, 📰 news) with an honest "setup no longer active" badge when there's no live trigger. **Auto-fetch on demand**: `loadAnalyzerDossierPage` now retries via `_anaUpdateTicker(ticker)` (single-ticker FMP/Yahoo fetch + IndexedDB cache write) if the Analyzer's own price cache doesn't have this ticker yet — common for a holding that's never been through an Analyzer scan/update, since Stock Rollup's live quotes come from a separate provider path. Shows "Fetching price history for {ticker}…" during the attempt; if it still comes up short, an honest error names the likely cause (invalid ticker, too newly listed, or uncovered by the configured providers) rather than the old blanket "run Update price data on the hub first" message (which assumed the visitor came from the Analyzer, not Stock Rollup). Breadcrumb and the dossier's "← Back to…" link/read-only note are origin-aware: `scanId !== 'none'` → "Scan" / "← Back to scan"; sentinel → "Stock Rollup" / "← Back to Stock Rollup".

**Clickable account names**: Sub-row account names are `<a>` links that call `_investStocksNavToAccount(ns, id)`, which sets `_investAccountReturnTo = 'stocks'` then navigates to `#investments/account/:ns/:id`. The account detail breadcrumb detects `'stocks'` return and shows "← Stock Rollup" pointing to `#investments/stocks`.

**Sort**: `_investStocksSort` module var, chosen from a **Sort dropdown** (`#investStocksSortSel`): `'value'` (totalValue desc, default), `'ticker'` (A–Z), `'dayAmt'`, `'dayPct'`, `'gainAmt'`, `'gainPct'` (largest first; tickers lacking a prior close / cost basis sort last; figures from `_investStocksMetrics(t)`). Changing it re-renders the page.

**DOM ID safety**: Tickers like `BRK.B` have periods replaced with underscores for element IDs (`stocksDetail-BRK_B`); the toggle function maps back using `ticker.replace(/\./g, '_')`.

**CSS classes**: `.ist-table-wrap`, `.ist-row` (9-col grid), `.ist-header-row`, `.ist-cell`, `.ist-cell-sym`, `.ist-cell-num`, `.ist-cell-chev`, `.ist-main-row`, `.ist-sub-row`, `.ist-detail`, `.ist-sub-label`, `.ist-val`, `.ist-gain`, `.ist-loss`, `.ist-dim`, `.ist-pct-acct`, `.ist-acct-link`.

**📡 Update All Prices button**: In the page header (top right). Calls `_investUpdateStocksAllPrices()` — loads all accounts for ALL enrolled people via `_investLoadAllAccountsForStocks()` (not group-filtered), runs the three-phase Finnhub → FMP → Yahoo fetch, batch-writes results, saves `lastUpdateAllTimestamp`, re-renders the page, shows `_investShowPriceResultModal`, then updates the last-updated note (`investStocksUpdateNote`) beside the button.

**Hub card**: Added as 4th card on `#investments` hub.

**Routes**: `#investments/stocks` → `page-investments-stocks` → `loadInvestmentsStocksPage()`.

### Historical Snapshots (`#investments/snapshots`)
Point-in-time portfolio recordings used to compute period performance on the Summary page.

**Capture flow**: Tap **+ Capture** → modal opens with type selector (filtered to the current group's configured `snapshotFrequencies`) + optional notes field → tap **Capture** → app calls `_investLoadGroupAccounts()` and `_investComputeGroupTotals()` for current values → saves to `investmentSnapshots` collection → checks and updates ATH → closes modal → re-renders page. If prices haven't been updated today, a stale-price confirm dialog appears first; the OK/Capture button is disabled (shows "Updating…") while the price update runs, then re-enabled when complete.

**Snapshot doc fields**: `groupId`, `type` (daily/weekly/monthly/yearly), `date` (YYYY-MM-DD), `netWorth`, `invested`, `perAccount` (map: accountId → `{id, name, type, ns, holdings, cash, pending, total}`; plus `positions[]` of `{ticker, name, shares, price, costBasis}` when detailed), `perCategory` (roth/preTax/brokerage/cash/invCash), `detailed` (bool — set by the "Include holdings detail" checkbox in the Capture modal; unchecked by default), `notes` (nullable), `createdAt`. Detailed snapshots show a blue **Detailed** tag by the date, and the expanded row lists each account's holdings (ticker, shares @ price, cost/share, value). Older snapshots have no `detailed` field and show no tag.

**Detailed snapshot view** (expanded row): the **Accounts** section is a collapsible accordion on every snapshot (starts closed on Detailed snapshots, open otherwise); accounts with saved `positions` are collapsible (chevron; holdings start collapsed, the 📋 link still opens the live account). Each holding shows its snapshot price plus "Now $X +$/% " versus the **current `lastPrice` on file** (`_investSnapCurPrices`, loaded from the group's live holdings when the page has any detailed snapshot). A collapsed-by-default **Stock Rollup** section (`_investSnapRollupHtml`) groups the snapshot's holdings by ticker across accounts: shares, snapshot price, avg cost, value then and % of the snapshot's holdings, the move to current price, and a per-account expand. Its header and a summary line show the portfolio move: the snapshot's shares valued at current prices vs. their value then (tickers with no current price are left out and counted). A bar shows "Current prices as of <lastUpdateAllDate>" and an Update Prices button (`_investSnapUpdatePrices`, editors only) that runs `_investUpdateAllPrices()` for the snapshot group and re-renders. Price move is per share, so later buys/sells don't affect it.

**Snapshot list**: Grouped by type (Yearly → Monthly → Weekly → Daily), most recent first within each group. Each accordion section header shows the most-recent value and count (e.g. "$1,234,567 (12)"). Sections are collapsible; open/closed state persisted in localStorage as investSnapOpenSections. Default view is filtered to a recent window per type:
- **Yearly / Monthly**: current calendar year only
- **Weekly**: last 3 snapshots
- **Daily**: all since the most-recent Sunday (start of current week)

Each row shows date (daily rows also show day-of-week, e.g. "2026-05-05 · Tuesday"), notes (if any), Net Worth, and Invested. Tap to expand → shows category breakdown + per-account breakdown + Delete button.

**Show all card**: At the bottom of each expanded accordion section, a "Show all {type} snapshots (N) ›" card links to #investments/snapshots/{type} -- the dedicated full-history screen for that type.

**Snapshot type page** (#investments/snapshots/{type}): Dedicated screen with breadcrumbs (Financial > Snapshots > Monthly). Shows all snapshots for that type with filter controls:
- Default: last 25 snapshots
- "Show last N" number input to change count
- "Since date" date input to show all on or after a date (takes precedence over count); total count shown in hint
- Route: loadInvestmentsSnapshotTypePage(type) / _investRenderSnapshotTypePage(type). Reloads snapshot cache on entry.
- Delete from type page re-renders the type page in-place.

**Prices last updated**: `investmentConfig/main.lastUpdateAllDate` (YYYY-MM-DD) and `lastUpdateAllTimestamp` (ISO string) are written every time `_investUpdateAllPrices()` or `_investUpdateStocksAllPrices()` completes successfully. Displayed formatted as "M/D h:mmam/pm" (e.g. "5/5 10:15am") via `_investFmtUpdateTime()`. Shown on: Summary page status note, Snapshots page, Stock Rollup button area, and main hub update bar.

**Stale-price warning on capture**: When the user opens the Capture Snapshot modal, if `lastUpdateAllDate` is before today (or null), a confirm dialog asks whether to update prices first. Confirming runs `_investUpdateAllPrices()` before computing the snapshot values. Cancelling proceeds with current (potentially stale) prices.

**All-Time Highs**: One ATH per snapshot type per group, stored in `investmentConfig/main` as `allTimeHighDaily_<groupId>`, `allTimeHighWeekly_<groupId>`, etc. — each `{value, date}`. Updated automatically on each capture via `_investCheckAndUpdateATH(type, netWorth, date, groupId)` using a targeted `set({merge:true})`. Group-scoped so capturing a snapshot for one group never affects another group's ATH display. Shown as orange cards at the top of the page.

**Delete**: Confirm dialog (shows type and date, e.g. "Delete Monthly snapshot 2026-05-01?") → removes doc from Firestore → if on type page re-renders type page, else re-renders main snapshots page. Note: deleting a snapshot used as a period baseline causes the corresponding period row on Summary to revert to "—".

**Import button**: `↑ Import` button in the page header navigates to `#investments/import`.

**Firestore query**: All snapshots loaded with `.orderBy('date','desc')` (single-field index, no composite needed); groupId filtering done client-side.

### Import Snapshots (`#investments/import`)
Bulk-imports historical snapshots from a spreadsheet screenshot using AI vision.

**Flow**:
1. User selects group (if >1 group), snapshot type (weekly/monthly/yearly), and uploads a screenshot of their spreadsheet.
2. "Parse with AI" sends the screenshot + account list (id/name/type) to the configured LLM (OpenAI `gpt-4o` or Grok vision) with a structured prompt.
3. AI returns JSON: `{ columns: [{header, mapping, uncertain}], rows: [{date, values[]}] }`. Each column has a `mapping` (`netWorth`, `category:roth`, `account:{id}`, `ignore`) and an `uncertain` flag.
4. Review grid: rows = snapshot dates, columns = spreadsheet columns. Column headers show the original text and a dropdown pre-selected by AI. Uncertain columns highlighted yellow. Dates already having a snapshot for the same type tagged "overwrite".
5. User adjusts any mismatched dropdowns → clicks **Import N Snapshots**.
6. Existing snapshots for overwritten dates deleted via batch; new docs written to `investmentSnapshots`.

**Snapshot document**: Same structure as a captured snapshot — `groupId`, `type`, `date`, `netWorth`, `invested: 0`, `perCategory` (roth/preTax/brokerage/cash/invCash), `perAccount` (holdings/cash/pending = 0, total = spreadsheet value), `notes: null`, `createdAt`.

**Vision model**: If configured model is `gpt-4o-mini` (OpenAI) or non-vision Grok, import upgrades automatically to `gpt-4o` / `grok-2-vision-1212`.

**Route**: `#investments/import` → `page-investments-import` → `loadInvestmentsImportPage()` in `investments-import.js`.

**investmentSnapshots collection**: Added to `BACKUP_DATA_COLLECTIONS` in settings.js.

**Group switcher**: Same pattern as Summary page — `_investGroupSwitchHandler` set to re-render on change.

### Portfolio Summary (`#investments/summary`)
Dashboard page showing totals for the selected group.

**Hero row**: Net Worth card + Invested card (two columns).

**Layout**: The Retire Estimate and All-Time Highs sections are wrapped in sticky collapsible accordions (same `invest-hub-perf-accordion` style as hub). Toggle functions: `_investToggleSumRetire()` / `_investToggleSumAth()`. State keys: `investSumRetireOpen` / `investSumAthOpen` (both default open).

**If I retired today widget**: Green card with estimated Annual and Monthly retirement income. Full spec:

- **Title**: "If I retire today at age XX (after est. taxes)" — XX = self person's configured retirement age. Falls back to "If I retire today (after est. taxes)" if no age set.
- **Annual / Monthly stats**: Include both investment income and SS income. Formula: `Annual = (NetWorth × RoR × afterTaxPct) + (totalSSMonthly × afterTaxPct × 12)`. Monthly = Annual ÷ 12. Each value has a `title` tooltip showing the formula with actual percentages substituted (e.g. "Investments × 6% × 82% + (SS × 82%)").
- **Budget comparison stat**: Appears to the right of Monthly when a budget is selected in gear. If selected budget is the default budget → shows `totalIncome` labeled "Current Income". Otherwise → shows `totalExpenses` labeled with the budget name. Includes non-monthly reserve in expenses (consistent with the budget screen).
- **% To Goal stat**: Formula: `monthly / budgetValue × 100`. Label: "% To Goal". Green when ≥ 100%, amber otherwise.
- **NW Shortfall stat**: Shows how much more net worth is needed for investments (after SS) to cover 100% of the budget, in today's dollars. Formula: `investMonthlyNeeded = budgetVal − (totalSSMonthly × afterTaxPct)`; `nwNeeded = (investMonthlyNeeded × 12) / (RoR × afterTaxPct)`; `shortfall = max(0, nwNeeded − netWorth)`. Displays dollar amount in red, or "At Goal" in green when shortfall ≤ 0. Tooltip shows target NW and the formula. Only shown when a budget is selected. Card gets a red border tint when in deficit.
- **% of Target stat**: `netWorth / nwNeeded × 100` (capped at 999%). Shows what % of the required net worth is currently accumulated. Green when ≥ 100%, amber otherwise. Tooltip matches NW Shortfall. Only shown when a budget is selected.
- **Stat card layout**: All six stats render as individual flex cards (white bg, green border, `border-radius: 8px`, `flex-wrap: wrap`) matching the ATH card style. Cards stack into a 2-column grid on mobile.
- **? help popups**: Each stat label has a `?` button. Clicking it opens a full-screen overlay popup (`_investRetireHelpData[key]`) with: plain-English explanation, generic formula, and the formula with real numbers substituted in. Help data is built into `_investRetireHelpData` (module-level var) each time `_investBuildRetireWidget` runs. Close via backdrop click or ✕ button.
- **Birthday prompt**: If no "me" contact exists → inline birthday entry form (month/day/year + Save). Saving auto-creates a contact named "Me" with `isMe=true` and adds a Birthday important date; then re-renders. If "me" contact exists but has no Birthday important date (label match: "birthday", "bday", "birthdate" case-insensitive) → link to that contact's detail page.
- **Gear panel (⚙)**: Toggled via gear button. Contains:
  - Per-person retirement age rows (one per person in the active group): label = person's name (or their isMe contact name for 'self'); dropdown 62/63/64/65/67/70/Other; "Other" reveals a number input.
  - Return Rate field (decimal, e.g. 0.06)
  - After-Tax % field (decimal, e.g. 0.82)
  - Budget dropdown (all non-archived budgets; "— No budget —" to clear)
  - **Recalculate** button saves all settings and re-renders
- **Config stored** in `userCol('investmentConfig').doc('main')`: `projectedRoR`, `afterTaxPct`, `retirementAges` (object keyed by personId), `selectedBudgetId`. Auto-created on first load with defaults.

**All-Time Highs**: Orange cards (reuses `.invest-snap-ath-*` styles) showing the highest Net Worth ever recorded for each snapshot type (Daily/Weekly/Monthly/Yearly), sourced from `investmentConfig` ATH fields. Only rendered when at least one ATH is recorded. Immediately after the Daily ATH card, a **"vs Daily ATH"** companion card shows the percentage difference between the most recent daily snapshot's net worth and the daily ATH value. Green card = at or above ATH; red card = below ATH. Formula: `(lastDailySnapshot.netWorth − dailyATH.value) / dailyATH.value × 100`.

**Period Performance**: Four rows — Day, Week, Month, YTD — each wired to a baseline snapshot of the corresponding type (daily/weekly/monthly/yearly) for the current group. Loaded via `_investLoadPeriodBaselines(groupId)` which queries `investmentSnapshots` ordered by `date desc`, limit 200, and selects the baseline per type client-side (no composite index required) using `_investPickBaseline`: **if any snapshots are dated today, the EARLIEST capture today is used** (ordered by `createdAt` via `_investSnapMillis`); **otherwise the LATEST capture on the most recent prior date** is used. Anchoring to the first snapshot of the day means re-capturing later the same day (e.g. after entering the week's trades/deposits) keeps the day's delta visible on the "Day" row instead of resetting it to ~$0. Each row shows: baseline date, Gain/Loss $ (green `+` / red `−`), and Gain/Loss %. Shows "No [type] snapshot yet" when no snapshot of that type exists.

**Category Breakdown table** (rows: Roth, Pre-Tax, Brokerage, Cash, Uninvested Cash, Net Worth total): value + % of Net Worth.
- Roth/Pre-Tax/Brokerage buckets = **full account total** (holdings + cashBalance + pendingActivity) for accounts of that type
- **Brokerage row** additionally shows a dimmed `unrealized gain $X` note to the left of the total — `unrealized gain = brokerage holdings market value − Σ(costBasis × shares)` across all brokerage holdings. Cash and pending are excluded (only holdings can gain/lose value). Only shown when at least one brokerage holding has a cost basis recorded. Not shown in snapshot detail views (cost basis not stored in snapshots).
- Cash bucket = total balance of bank accounts (checking/savings/money market/CD)
- Uninvested Cash = informational display only — sum of `cashBalance + pendingActivity` across all non-bank investment accounts; already baked into the category rows above, **not** added to Net Worth
- `t.netWorth = t.roth + t.preTax + t.brokerage + t.cash` (no `+ t.invCash`)
- `t.invested = t.netWorth - t.cash - t.invCash` (how much is in actual positions: excludes bank/cash accounts and idle investment cash). Snapshots captured before this change stored the old figure (which included bank cash) in their `invested` field.

**Accounts section**: Per-person groups listing each account's name, tax category badge, and total value. Joint accounts appear in a separate "Joint Accounts" section.

**📡 Update All Prices**: Collects all **unique** tickers across every account in the group (deduplicated — FXAIX in 4 accounts = 1 fetch), then runs the three-phase price fetch (Finnhub → FMP fallback → Yahoo/Worker fallback). Batch-writes updated `lastPrice` + `lastPriceDate` to all matching holdings, re-renders, then shows `_investShowPriceResultModal`. If failures occur and no Worker URL is configured, the modal includes a tip linking to Settings. Requires Finnhub API key.

**Group switcher**: Shown at top when >1 group exists; switching re-renders the page for the new group. Sets `_investGroupSwitchHandler` to re-render on change.

**investmentConfig collection**: `userCol('investmentConfig')`, single doc `'main'`, fields: `projectedRoR` (number), `afterTaxPct` (number), `retirementAges` (object — personId → age), `selectedBudgetId` (string|null). Auto-created on first summary page load if absent. Included in backup.

### Routes
| Hash | Page |
|---|---|
| `#investments` | Investments hub |
| `#investments/accounts` | Account list (person switcher + grouped cards) |
| `#investments/accounts/add` | Add account form |
| `#investments/accounts/edit/:id` | Edit account form |
| `#investments/account/:ns/:id` | Account detail (holdings + cash balance) |
| `#investments/groups` | Manage groups |
| `#investments/summary` | Portfolio summary dashboard |
| `#investments/snapshots` | Historical snapshots — capture, browse, delete |
| `#investments/stocks` | Stock rollup — all tickers aggregated, concentration analysis |
| `#investments/ss-benefits` | SS Benefits list — snapshots per person |
| `#investments/ss-benefits/new` | Create new SS Benefits snapshot |
| `#investments/ss-benefits/edit/:id` | Edit existing SS Benefits snapshot |
| `#investments/ai-setup` | Ask AI setup — choose which data groups to send and edit the prompt before running |
| `#investments/ai-analysis` | AI Investment Analysis — LLM-generated plain-English portfolio analysis, plus a growing follow-up thread |
| `#investments/import` | Import Snapshots — AI vision parses screenshot, review grid, bulk write |

---

### Ask AI Setup (`#investments/ai-setup`)

Compose screen shown before every AI analysis run. Lets the user choose which data groups to send to the LLM and optionally replace the default prompt with a custom one. Accessed via **🤖 Ask AI** buttons on the hub and summary pages.

**Entry points**:
- Hub page: "Ask AI" button near the Retire Estimate accordion (sets back route to `#investments`)
- Summary page: "Ask AI" button near the Retire Estimate accordion (sets back route to `#investments/summary`)

**Page layout**:
- Back button (returns to hub or summary depending on entry point)
- Group name shown as subtitle
- **Data groups** checklist (5 logical groups — see Payload below): all checked and **disabled** by default
- **Clear** / **Load Default Prompt** buttons
- **Prompt** textarea, pre-filled with the default system prompt
- **Ask AI** / **Cancel** buttons
- If a cached default analysis exists for the group, a "Last Analysis" notice below with **View** and **Re-run Default** buttons

**Lock mechanic**: The data-group checkboxes are locked (checked, disabled) whenever the prompt matches the default — the default prompt's fixed sections assume every group is present. Clicking **Clear** empties the prompt box and unlocks the checkboxes so specific groups can be excluded while writing a custom prompt. Clicking **Load Default Prompt** restores the canonical prompt text and re-locks all groups as included.

**Ask AI**: Builds the JSON payload from only the checked groups, sends `[system: prompt, user: JSON data]` to the LLM, and navigates to the results screen with the new run. A run only persists to the per-group cache when it used the unmodified default prompt AND all five groups — anything else (a custom prompt and/or excluded groups) is session-only and lost on navigating away or refreshing.

---

### AI Analysis Results (`#investments/ai-analysis`)

Displays the analysis produced by the setup screen and supports an ongoing, growing follow-up conversation about it.

**Page layout**:
- Back button, group name + run timestamp subtitle
- "Excluded from this analysis: ..." badge if the run left out any data groups
- **New Question** (returns to Ask AI Setup) / **Re-run Default** action row
- Rendered markdown analysis
- Growing **Q&A thread** — every follow-up question and answer is appended and shown in order, oldest first
- Follow-up textarea + "Ask follow-up" button, always at the bottom of the thread

If the page is opened with no pending run and no cached default exists yet, it shows a "No analysis yet" message linking back to Ask AI Setup.

**Follow-up questions**: True multi-turn conversation — each follow-up appends `{role: user}` then `{role: assistant}` to the run's `messages[]` array and resends the whole array (original system prompt + data + every prior turn) to the LLM. The thread grows indefinitely for that run; there's no separate follow-up system prompt.

**Re-run Default**: Available on both the Setup screen and the Results screen. Always builds a fresh run with the unmodified default prompt and all five data groups, regardless of what's currently on screen, and overwrites the persisted cache. Updates in place if already on the results screen.

**Caching**: Per group, default runs only. Each group's canonical default run (including its growing follow-up thread) is stored in `investmentConfig/aiAnalysis_{groupId}` with fields: `messages` (the full conversation array), `excludedLabels` (always `[]` for a default run), `isDefault` (`true`), `groupId`, `groupName`, `asOfDate`, `runAt` (ISO string). Custom runs (non-default prompt and/or excluded groups) are never written here.

**Payload** (`_investAiBuildPayload(groupId, includedGroupKeys)`): Assembled from live Firestore reads each run, gated by which of the 5 logical groups were included:
- **Household Members & Ages**: `group.members[]` — label, currentAge (from birthday in `peopleImportantDates`)
- **Retirement Config**: `investmentConfig` (projectedRoR, afterTaxPct) as a top-level object; also adds `retirementAge`/`yearsToRetirement` onto each `group.members[]` entry (only meaningful when Household is also included)
- **Accounts & Holdings**: `portfolioSummary` (totalValue, byCategory, top 15 holdings by value) and `accounts[]` (name, type, owner, cashBalance, holdings)
- **Social Security**: `socialSecurity[]` — all breakpoints per person from the most recent `ssBenefits` snapshot
- **Budgets**: `budgets[]` — all non-archived budgets with monthlyTotal, annualTotal, isDefault, category totals

Person display names are always resolved (used for account owners and SS entries) regardless of whether the Household group is included.

**LLM**: Uses the same provider config as SecondBrain (`userCol('settings').doc('llm')`). Supports OpenAI (`gpt-4o`) and Grok (`grok-3`). The default system prompt instructs "knowledgeable friend" tone with 7 sections: Summary, Retirement Readiness, Budget Gap Analysis, SS Strategy, Portfolio Composition, Concentration Risk, Cash Position, Key Observations, and now also tells the model to note (rather than guess) when a section's data wasn't provided. Uses configured `projectedRoR` — not the 4% rule.

**Module**: `js/investments-ai.js`. Module state: `_investAiBackRoute`, `_investAiGroupId`, `_investAiPendingRun` (hand-off from setup to results), `_investAiCurrentRun` (run shown on the results screen), `_investAiLastCachedRun` (cached default run, shown on the setup screen).

---

### SS Benefits (`#investments/ss-benefits`)

Tracks projected Social Security monthly benefit amounts by claiming age for any enrolled person.

**Purpose**: Each year (after visiting SSA.gov), the user records a dated snapshot of benefit projections. The most recent snapshot per person feeds the Retirement Planner; older snapshots are kept for historical comparison.

**List page** (`page-investments-ss-benefits`, loaded by `loadInvestmentsSsBenefitsPage()`):
- Person dropdown (same enrolled people as Accounts, loaded from `settings/investments.enrolledPersonIds`).
- Snapshot cards sorted newest-first. Most recent card has a purple "Most Recent" badge and a thicker purple border; older cards are labeled "Historical — not used in planning."
- Each card shows: as-of date, age range summary, full age/amount table, **Update Current** (most recent) or **Edit** (historical) button, **Delete** button.
- **Delete**: if deleting the most recent snapshot, warns user that the previous one will become the active planning snapshot.

**Form page** (`page-investments-ss-form`, loaded by `loadInvestmentsSsFormPage(snapshotId)`):
- **Create New** (snapshotId = null): pre-fills ages AND amounts from the most recent existing snapshot; as-of date defaults to today. Person picker shown.
- **Edit** (snapshotId provided): pre-fills from the snapshot being edited; person picker hidden (locked to that snapshot's person).
- Entry rows: age label + dollar input + ✕ delete button; sorted by age ascending.
- **+ Add Age**: dropdown of ages 62–70 not already in the form; tap button to append a new row.
- **Save**: validates date and at least one entry exist; reads all input values from DOM; upserts to `ssBenefits` collection.

**Firestore collection**: `userCol('ssBenefits')` — docs with fields: `personId`, `asOfDate` (ISO date string), `entries[]` (`{age, monthly}`), `createdAt`, `updatedAt`. Queried by `personId` ordered by `asOfDate desc`. Added to `BACKUP_DATA_COLLECTIONS` in settings.js.

**Module state**: `_ssBenefitsPersonFilter`, `_ssBenefitsPeople[]`, `_ssBenefitsSnapshots[]`, `_ssBenefitsFormEntries[]`, `_ssBenefitsFormEditId`, `_ssBenefitsFormIsNew`.

---

## Part 8a: Private Vault

**Plan document**: `PrivatePlan.md`

**JS file**: `js/private.js`

An encrypted personal vault for data the user never wants anyone else to access — not even someone with the app login or direct Firestore/Storage access. All encryption is client-side (AES-256-GCM + PBKDF2 via Web Crypto API). The passphrase is never stored.

### Setup (`#settings-general` → Private Storage accordion)

The Private Storage accordion in General Settings handles one-time setup:

- **Step 1 — Firebase Storage**: User must enable Firebase Storage in the Firebase console (project `bishop-62d43`) and set the security rules that restrict each user to their own path. A "View Setup Instructions" button opens a help modal with the exact steps and rules text.
- **Step 2 — Activate**: User clicks "Activate Private Data", enters a passphrase twice. App:
  1. Derives an AES-256-GCM key via PBKDF2 (100,000 iterations, SHA-256)
  2. Tests Firebase Storage connectivity (upload/download/delete a tiny encrypted blob)
  3. Encrypts the sentinel string `"PRIVATE_VAULT_OK"` and saves `{pbkdf2Salt, encryptedSentinel}` to `userCol('privateVault').doc('auth')`
  4. Shows green **Active** badge; Private tile becomes visible on Life screen

**Passphrase rules**: More than 3 characters. No recovery if forgotten — all private data is permanently inaccessible.

### Private Tile (`#life` → `#private`)

The Private tile is hidden on the Life landing page until activation is complete. Visibility is checked at app load via `privateCheckActivated()` in `initApp()`, which reads `privateVault/auth` from Firestore.

### Vault Home & Passphrase Gate (`#private`)

`#private` is a single page with two states, toggled by lock status:

**Gate state (locked):** Centered card with a lock icon, passphrase input, and Unlock button. Wrong passphrase shows inline error and clears the input. Correct passphrase: derives the CryptoKey, verifies against stored sentinel, stores key in memory, switches to Home state.

**Home state (unlocked):** Three tiles — Bookmarks (`#private/bookmarks`), Documents (`#private/documents`), Photos (`#private/photos`). Navigating to any sub-page when locked redirects to `#private` gate automatically.

### Session & Auto-Lock

- Entering `#private` always shows the gate if vault is locked; if already unlocked within the session, home is shown directly
- **Auto-lock**: 60 minutes of inactivity (any click or keypress anywhere in the app resets the timer). On expiry: CryptoKey cleared from memory; if on any `#private/*` page, gate is shown immediately
- Page reload always requires re-entry
- If a Storage upload is in progress when the timer fires, lock is deferred until the upload completes

### Encryption Details

- **Algorithm**: AES-256-GCM
- **Key derivation**: PBKDF2 (passphrase + random 16-byte salt, 100,000 iterations, SHA-256)
- **Salt**: Stored plaintext in Firestore (not secret — prevents rainbow table attacks)
- **IV**: 12 random bytes generated fresh per encryption; prepended to ciphertext before Base64 encoding: `Base64(IV + ciphertext)`
- **In-memory**: Stores the derived `CryptoKey` object, never the raw passphrase

### Private Bookmarks (`#private/bookmarks`)

Encrypted URL bookmark tree, invisible to browsers and cloud sync. All node data (name, URL, notes) is encrypted as a single JSON blob per node before storage.

- **Tree structure**: Single root node "Bookmarks" (not encrypted). Up to 5 levels deep below root.
- **Node types**: Folder (📁) or Bookmark (🔖). Clicking a bookmark opens the URL in a new tab.
- **Toolbar**: "+ Folder" and "+ Bookmark" buttons at the top add to the root level. Each folder in the tree has inline "+ Bookmark" and "+ Folder" buttons that appear on hover.
- **Edit / Delete**: Edit and Delete buttons appear on hover for every node. Deleting a folder recursively removes all its contents after confirmation.
- **Collapse/Expand**: Folders can be collapsed with the ▼/▶ toggle. Collapse state persists within the session.
- **Drag-and-drop**: Drag any node by the ☰ handle. Drop above a node to insert before it, below to insert after, or onto a folder to move inside. Drops that would exceed depth 5 are blocked with an alert.
- **Firestore collection**: `userCol('privateBookmarks')` — one doc per node: `{type, parentId, order, depth, encryptedData, createdAt}`. Root node has `{type:'root', name:'Bookmarks'}` (not encrypted).

### Private Documents (`#private/documents`)

Encrypted .docx files stored in Firebase Storage. Files are encrypted client-side before upload; Firestore holds only encrypted metadata.

- **List**: Title (decrypted on load) and last-updated date + file size per row. Sorted newest-first.
- **Add Document**: Enter a title, pick a .docx file. Progress status shows "Encrypting…" → "Uploading… N%" → "Done!". On success, Firestore metadata is saved and the list reloads.
- **Open**: Downloads the encrypted blob via XHR, decrypts in-browser, triggers a browser download with the original filename. Word opens it automatically via the OS file association.
- **Re-upload**: Replaces the Storage blob with a newly encrypted version of a different file. Updates `updatedAt` and `fileSizeBytes` in Firestore; title is preserved.
- **Delete**: Confirms, then deletes the Storage blob AND the Firestore record.
- **Upload guard**: `window.privateUploadInProgress` is set true during upload; auto-lock is deferred until it clears.

**Firestore** `userCol('privateDocuments')`: `{encryptedTitle, encryptedOriginalFileName, storageRef, fileSizeBytes, createdAt, updatedAt}`
**Storage** path: `users/{uid}/privateDocuments/{docId}` — raw encrypted bytes (IV prepended).

### Private Photos (Phase 5)

**Page:** `#private/photos` → album list; `#private/photos/album/{albumKey}` → gallery

Albums list page shows a grid of album cards (icon, name, count). An "Uncategorized" virtual album collects photos with no album assignment. Each album card links to its gallery.

Gallery page:
- **3-column thumbnail grid** — thumbnails decrypted progressively as the page loads; tapping any thumbnail opens the photo viewer modal.
- **Add Photos** button: opens a file picker (multi-select). Each selected image is: client-side compressed (max 1400px, JPEG quality 0.82) → AES-256-GCM encrypted → uploaded to Firebase Storage → metadata saved to Firestore `privatePhotos`.
- **Album actions**: Rename album (pencil), Delete album (deletes all photos in album from Storage + Firestore).

Photo viewer modal:
- Full-size decrypted image displayed via temporary Blob URL (cached to avoid re-download on nav).
- **Older / Newer** navigation buttons (newest-first order).
- **Caption** input — edits encrypted in Firestore on Save.
- **Move to Album** — opens modal with list of all albums; moving updates `albumId` in Firestore metadata only (blob stays in Storage).
- **Delete** — removes blob from Storage and Firestore metadata.

Image compression uses `<canvas>` before encryption; canvas is drawn then `toBlob()` at JPEG quality 0.82. `window.privateUploadInProgress` flag prevents auto-lock during uploads.

### Firestore Collections

| Collection | Key Fields |
|---|---|
| `privateVault` | `{pbkdf2Salt, encryptedSentinel}` — single doc `auth` |
| `privateBookmarks` | `{parentId, type, encryptedData, order, depth}` — Phase 3 |
| `privateDocuments` | `{encryptedTitle, encryptedOriginalFileName, storageRef, createdAt, updatedAt, fileSizeBytes}` — Phase 4 |
| `privatePhotoAlbums` | `{encryptedName, order, createdAt}` — Phase 5 |
| `privatePhotos` | `{albumId, encryptedCaption, encryptedOriginalFileName, storageRef, createdAt}` — Phase 5 |

### Firebase Storage Paths

All files encrypted before upload. Storage never sees plaintext.

- `/users/{uid}/privateDocuments/{docId}` — encrypted .docx blobs
- `/users/{uid}/privatePhotos/{photoId}` — encrypted image blobs

### Private Backup (Phase 6)

**Location:** Backup & Restore page (`#backup`) — "Backup Private Data" card, visible only when vault is activated.

**Flow:**
1. User clicks **Backup Private Data** → passphrase modal appears.
2. User enters vault passphrase → key derived via PBKDF2 → sentinel verified.
3. Wrong passphrase: inline error, no download.
4. Progress indicator updates through stages: bookmarks → documents → photos.
5. zip.js (`@zip.js/zip.js@2`) builds an AES-256 encrypted zip (password = vault passphrase).
6. Downloaded as `private-backup-YYYY-MM-DD.zip` — openable with 7-Zip or WinZip.

**Zip contents:**
| Path | Description |
|---|---|
| `bookmarks.html` | Netscape Bookmark File Format — importable into browsers |
| `bookmarks.json` | Full flat JSON of all bookmark nodes |
| `documents/{filename}.docx` | Decrypted originals, filename from stored original name |
| `photos/{albumName}/{photoName}.jpg` | Decrypted photos, organized by album; name = caption → original filename → date-based fallback |
| `metadata.json` | Export date, counts (bookmarks/documents/photos) |

**Firestore backup:** `BACKUP_DATA_COLLECTIONS` in `settings.js` includes all five private collections (`privateVault`, `privateBookmarks`, `privateDocuments`, `privatePhotoAlbums`, `privatePhotos`) — exported as ciphertext in the main JSON backup for Firestore disaster recovery.

**Key functions:** `privateOpenBackupModal()`, `privateExportBackup()`, `privateSanitizeFilename()`, `_backupDecryptBuffer(combined, key)`, `_backupBmHtml(nodeId, nodeMap, childMap, indent)` — all in `js/private.js`.

---

## Part 8d: Budgets

**Plan document**: `BudgetPlan.md`

**JS file**: `js/budgets.js`

Monthly budget planner supporting multiple named budget scenarios. Accessible from the Financial hub (`#investments`) via the **Budgets** nav card → `#budget`.

### Life Page Tile
Same **Financial** tile (📈) as Investments → Financial hub → **Budgets** card.

### Hub card
Card labeled **Budgets** (💰) in `_investHubNavCards()` → links to `#budget`.

### Budget Landing Page (`#budget`)
Loads directly to the **default budget** (no list screen). If no budgets exist, shows an empty state with a "Create Budget" prompt.

**Dropdown selector** at top: lists all non-archived budgets (default first, marked ★). Includes a "+ Add New Budget" option. Switching with unsaved changes prompts: *"You have unsaved changes. Discard them and continue?"*

**Budget name row**: displays current budget name, a "Default Budget" badge if applicable, and a rename (✏️) button.

### Budget Structure
Each budget has three data layers stored as Firestore subcollections:

**Categories** — expense groupings (e.g., Household, Vehicles). Pre-populated quick-picks: Household, Vehicles, Loans, Other, Personal. User can add custom names. Each category shows a subtotal. Categories can be deleted (with items — confirmation required).

**Line items** — within each category: Name, Amount (whole dollars), Est. Due Day (display only). Always-visible input rows. Drag handle (⠿) to reorder within a category. 💬 note icon on each row: gray = no note, blue = note exists; tap to toggle an inline note field below the row.

**Income section** — always at the bottom of the page. Free-form lines: Name + Amount. Drag-to-reorder. Shows a running Total Income.

**Summary section** — below income. Shows only categories with subtotal > $0, Total Expenses, Total Income, and Leftover (green if positive, red if negative).

### Save / Discard Model
All edits are held in memory until **Save** is clicked — nothing writes to Firestore until then. **Discard Changes** reverts to last saved state (confirmation required if dirty). Navigating away or switching budgets with unsaved changes shows a warning dialog.

### Budget Actions
- **Use as Default** — visible on non-default budgets; promotes to default (stored in `userCol('settings').doc('app').defaultBudgetId`)
- **Archive** — soft confirm; moves budget off dropdown. Blocked if it is the current default.
- **Delete** — hard confirm "cannot be undone"; deletes doc + all subcollections. Allowed on any budget including last one (clears `defaultBudgetId`).

### Create / Copy Budget
"+ Add New Budget" in dropdown → name dialog (non-blank required) → optional "Copy From" (numbered list of existing budgets) → new budget created in Firestore, navigated to immediately. First budget created is automatically set as default.

### Archive Page (`#budget/archive`)
Lists all archived budgets. Each row: name, **Restore** (unarchive) and **Delete** buttons.

### Firestore Data Model
| Collection / Subcollection | Key fields |
|---|---|
| `budgets` | `name`, `isArchived`, `createdAt`, `updatedAt` |
| `budgets/{id}/categories` | `name`, `sortOrder` |
| `budgets/{id}/lineItems` | `categoryId`, `name`, `amount`, `estDueDay`, `note`, `sortOrder` |
| `budgets/{id}/incomeItems` | `name`, `amount`, `sortOrder` |
| `settings/app` | `defaultBudgetId` |

Subcollections included in Firestore backup via `BUDGET_SUBCOLLECTIONS` in `settings.js`.

### Phase 2: Non-Monthly Expenses

**Sub-screen**: `#budget/nonmonthly/:budgetId` → `loadBudgetNonMonthlyPage(budgetId)`

A per-budget list of non-monthly expenses (annual, quarterly, etc.). Each item has a name, flat annual amount, optional notes, and an **active** checkbox. Only active items count toward the monthly reserve. Auto-saves every change directly to Firestore — no Save button.

**Monthly Reserve** = `sum(active item amounts) ÷ 12`, rounded to whole dollar.

**Non-Monthly Reserve auto-category** on the main budget page:
- Always present, read-only, cannot be deleted (visually distinct — purple header)
- Shows computed `/mo` reserve and a "Manage" button navigating to the sub-screen
- Navigating while main budget has unsaved changes triggers the unsaved-changes warning
- Reserve counted in Total Expenses and shown as a row in the Summary section (hidden if $0)

**Sub-screen layout**: reserve summary bar (total/mo, active count, annual ÷ 12) → column headers → item rows → "+ Add Item" button.

**Subcollection**: `budgets/{id}/nonMonthlyItems` — fields: `name`, `amount`, `notes`, `isActive`, `sortOrder`, `createdAt`. Included in `BUDGET_SUBCOLLECTIONS` backup. Copied when using Copy Budget.

---

## Part 8f: Stock Analyzer

**Strategy hub** under Life → Financial (restructured 2026-07-17 per `TradingStrategiesPlan.md`). The `#analyzer` page is now a hub of **six trading strategies**, each with (or planned to have) its own tool: **Dip & Drift** (the original short-term candidate finder — everything below under "Dip & Drift screens"), **Dual Momentum** (built — see its section), and four coming-soon cards (Stock Momentum, Quality-Value, Earnings Drift/PEAD, News Sentiment). Every tool surfaces signals and evidence; the user makes every trade decision. Plan documents: `StockAnalyzerPlan.md` (Dip & Drift design) and `TradingStrategiesPlan.md` (the five new strategies: teaching, rulebooks, feature specs).

### Dip & Drift (the original Analyzer)

Short-term trade candidate finder. Helps the user identify setups where a meaningful gain (e.g., +10%) within a defined window (e.g., 60 days) has historically been favored — the tool assembles evidence, the user makes every decision.

**Build status**: ✅ **Phase 1 COMPLETE — all 9 stages built** (scaffolding, universe manager, IndexedDB price cache, detector engine, Backtest Lab, live scanner, candidate dossier, trade tickets, scoreboard/tracking loop). ✅ **Phase 2 COMPLETE — all 5 stages** (Finnhub data layer; quality + insider chips + falling-knife flag; Detector B post-earnings drift; all-symbol earnings catalyst map with ±event-move sizing; dossier news feed + optional AI emotional-vs-structural read). ✅ **Phase 3 COMPLETE — all 6 stages** (FMP Starter: tier map; FMP preferred price provider with parallel updates; weekly estimate snapshots → flagship divergence chip; Detector C estimate-revision momentum; Discover-mode screener for a market-wide universe; Stage 3.5 consolidation — unified earnings/insider providers with documented Finnhub-primary/FMP-fallback ordering, FMP session quota guardrails + plan-limited back-off, "not in your plan" 402 messaging, and a hub provider-health line). See `StockAnalyzerPlan.md` for the full staged design.

### Navigation & Routes
Tile: 🎯 **Stock Analyzer** card on the Financial hub (`#investments`), between Stock Rollup and Snapshots.

| Route | Page | Status |
|-------|------|--------|
| `#analyzer` | **Strategy hub** — 6 strategy cards (Dip & Drift, Dual Momentum, 4 coming-soon) | ✅ Built (2026-07-17) |
| `#analyzer/dipdrift` | **Dip & Drift sub-hub** — nav cards for Backtest Lab, Scan, Trades, Scoreboard, Universe + the 📊 Price data section | ✅ Built (2026-07-17) |
| `#analyzer/dualmomentum` | **Dual Momentum** — monthly GEM rotation signal (see section below) | ✅ Built (2026-07-17) |
| `#analyzer/dualmomentum/about` | **About Strategy** — in-app education page: TL;DR + pros/cons, then the full lesson (mechanism, evidence, crash arithmetic with the 2007–13 worked example, 60/40 comparison table, failure modes, worked history) | ✅ Built (2026-07-18) |
| `#analyzer/stockmomentum/about` | **About Strategy** — TL;DR + pros/cons, then the full lesson (three behavioral engines, evidence incl. the +3%/yr → $2.0M vs $4.4M compounding math, momentum crashes/rotation days, portfolio feel, failure modes) | ✅ Built (2026-07-18) |
| `#analyzer/qualityvalue/about` | **About Strategy** — TL;DR + pros/cons, then the full lesson (two half-broken factors, Magic Formula mechanics, time-arbitrage moat, evidence incl. the $590k vs $1.08M math, behavior gap, trap-check rationale, Greenblatt tax trick) | ✅ Built (2026-07-18) |
| `#analyzer/stockmomentum` | **Stock Momentum** — top-25 12-1 momentum ranking with monthly signal log (see section below) | ✅ Built (2026-07-17) |
| `#analyzer/qualityvalue` | **Quality-Value** — annual Magic-Formula screen with AI trap checks (see section below) | ✅ Built (2026-07-18) |
| `#analyzer/earningsdrift` | **Earnings Drift (PEAD)** — post-earnings surprise scanner with AI verdicts and tracked signals (see section below) | ✅ Built (2026-07-19) |
| `#analyzer/earningsdrift/about` | **About Strategy** — TL;DR + pros/cons, then the full lesson (four drift engines incl. the analyst-revision conveyor belt, honest decay state, worked good/rejected trade examples, failure modes) | ✅ Built (2026-07-19) |
| `#analyzer/newssentiment` | **News Sentiment** — morning AI news sweep, logged + graded as a measurement instrument (see section below) | ✅ Built (2026-07-19) |
| `#analyzer/newssentiment/about` | **About Strategy** — TL;DR + pros/cons, then the full lesson (why an edge could exist, the three honest problems incl. look-ahead bias, worked pass/signal example, the graduation rule) | ✅ Built (2026-07-19) |
| `#analyzer/universe` | Universe manager — watched tickers (S&P 500 + holdings + watchlist) | ✅ Built (Stage 2) |
| `#analyzer/backtest` | Backtest Lab — walk-forward historical simulation with scorecard | ✅ Built (Stage 5) |
| `#analyzer/scan` | Scan — regime banner, funnel stats, per-detector candidate shortlists | ✅ Built (Stage 6) |
| `#analyzer/dossier/{scanId}/{ticker}/{detector}` | Candidate dossier — chart, dip history, thesis, exit plan | ✅ Built (Stage 7) |
| `#analyzer/trades` | Trades — open positions tracked against exits + closed-trade record | ✅ Built (Stage 8) |
| `#analyzer/scoreboard` | Scoreboard — past scans auto-graded at 30/60 trading days vs SPY, kept vs dismissed | ✅ Built (Stage 9) |
| `#analyzer/holdingshealth` | **Holdings Health** (Goal 2) — forward-looking exit check per held ticker, one verdict each (Healthy / Watch / Review exit) | ✅ Built (2026-07-19) |
| `#analyzer/holdingshealth/about` | **About Holdings Health** — in-app education page: TL;DR + good-at/is-not, then why holding duration is the wrong question, the five checks, the flag-count verdict, and the honest limits | ✅ Built (2026-07-19) |

**Module**: `js/analyzer.js`. Breadcrumbs: Life › Financial › Stock Analyzer › Dip & Drift › {page} for the original screens; Life › Financial › Stock Analyzer › Dual Momentum for the new strategy. The 📊 Price data section (cache status, Update button, provider health) lives on the **Dip & Drift sub-hub**, not the strategy hub.

### Holdings Health (`#analyzer/holdingshealth`) — module `js/analyzer-holdingshealth.js`

The Stock Analyzer's original **Goal 2** (finally built 2026-07-19; plan `HoldingsHealthPlan.md`): a forward-looking health check on the stocks the user already **owns** — the exit-side mirror of the buy hunt. Its own tool on the hub under a **💼 Portfolio** heading (visually separate from the six buy strategies). **Locked philosophy: forward-looking only — holding duration is never an input** (the only question is "would you buy this today?"). **Evidence, never advice.**

- **Per held ticker** (from `_anaLoadHoldingTickers` — same read path as Stock Rollup), five checks run, each emitting `{status: healthy|watch|concern|na, label, detail, weight}`:
  1. **Estimate trajectory** (flagship, weight 2) — `anaEngDeteriorationCheck` (analyzer-engine.js), the exit-side mirror of `anaEngRevisionTrigger`: fires when consensus EPS has been revised DOWN over the weekly `analyzerEstimates` snapshots (≥3% over ≥28 days, ≥3 analysts). Reports `priceReacted` — a cut the price hasn't caught down to yet is the urgent case. Needs an FMP key + accrued snapshots, else `na`.
  2. **Trend** (weight 1) — below both 50d and 200d SMAs = concern; below one = watch (`anaEngSma`).
  3. **Analyst momentum** (weight 1, FMP) — net downgrades 60d or consensus target ≤ price = concern; thin upside (<5%) = watch (`anaFmpGrades`, `anaFmpPriceTarget`).
  4. **Quality** (weight 1, Finnhub) — unprofitable AND debt/eq > 2 (falling-knife) = concern; either alone = watch (`anaFinnhubMetrics`).
  5. **Earnings risk** (weight 1) — a report inside the next ~90 days (`HH_WINDOW_DAYS`, ONE `anaEarningsCalendar` call for all holdings) with a large typical move (±8%+, `anaEngTypicalEventMovePct`) = concern; smaller = watch; none = healthy.
- **Verdict rollup** (`_hhVerdict`, flag-count): concern-weight = Σ weights of concerns (flagship 2, others 1), watch counts ½. **Flagship concern OR concern-weight ≥ 3 → ⚠️ Review exit**; any residual signal → 👀 Watch; else ✅ Healthy. `na` checks are excluded from the tally AND the "X/5 checked" coverage note — never counted against the stock; a card with 0 checked shows ❔ Not enough data instead of a false Healthy.
- **Page** (`loadAnalyzerHoldingsHealthPage`/`_hhRender`): a 📖 About link, market regime banner (reuses `anaEngRegime` + `AS_REGIME_STYLES`), a summary line (N holdings · review/watch/healthy counts, plus an "add an FMP key" nudge when absent), then one card per holding **sorted worst-verdict-first** (review → watch → healthy → thin, then concern-weight desc). Each card: the verdict chip (tappable → "how the verdict is decided" popup) + a tappable status chip per check (colored by status, tooltip = the check's detail, tap → that check's plain-language explanation via the shared `_adOpenInfoModal`). Explanations live in `HH_CHECK_INFO`; thresholds are `HH_*` module consts. Degrades gracefully — no FMP key or thin cache just lowers coverage, never errors.
- **About page** (`loadAnalyzerHoldingsHealthAboutPage`, `#analyzer/holdingshealth/about`): TL;DR + good-at/is-not columns, then the "why holding duration is the wrong question" argument, the five checks explained, the flag-count verdict, and the honest limits. Registered in the Help system (`help.js`: route map, topic list, screen label) and AppHelp (`## screen:analyzer-holdingshealth`).

### Quality-Value (`#analyzer/qualityvalue`) — module `js/analyzer-qualityvalue.js`

Annual Magic-Formula screen per `TradingStrategiesPlan.md` §6.3/§7.3 (frozen rules: S&P 500 minus Financials/Utilities/Real Estate, ranked on earnings yield TTM + return on capital TTM, sum of ranks, top 25 equal-weight, max 4 per sector, re-screen annually).

- **Screen job**: on-demand "Run screen" button — 2 FMP calls per ticker (`key-metrics-ttm`, `ratios-ttm` via `_anaFmpGet`; ROC falls back to ROIC), ~10 min with progress + cancel, needs an FMP key. Result stored in Firestore `qvScreens` (one doc per run: date, universeCount/ranked/skipped, rows[{t,n,sector,ey,roc,score,rank,thesis?,trapRisk?}]; in backup list) so it's viewable all year. Re-screen nudge banner at ~11 months.
- **AI trap check**: per-name 🤖 button → `_investAiCallLLM` with the metrics + last 30 days of Finnhub headlines → structured verdict ("TRAP RISK: LOW/MEDIUM/HIGH" + 3–5 sentences), parsed and saved onto the screen doc; renders as a 🟢/🟡/🔴 badge that toggles the full thesis inline. News fetch is optional (thesis runs on metrics alone if Finnhub fails).
- **Screen history**: every stored screen graded on render — equal-weight return of its 25 vs SPY since screen date, from the price cache (never stored; "—" until tickers are cached). Timescale reminder: judged across years.
- **Teach panel**: 5.3 recap — overextrapolation mechanism, time-arbitrage moat ("it still works because it doesn't always work"), drought expectations, Greenblatt tax trick (only strategy of the five that's taxable-account-friendly).
- **Current-list layout**: the ranked table uses the shared `.ana-grid-wrap` (see the analyzer-wide grid convention below).

### Stock Momentum (`#analyzer/stockmomentum`) — module `js/analyzer-stockmomentum.js`

Cross-sectional 12-1 momentum ranking per `TradingStrategiesPlan.md` §6.2/§7.2 (frozen rules: rank the effective universe by total return from ~12 months ago to ~1 month ago — trading-day offsets 252/21 — hold top 25 equal-weight, sell only below rank 75).

- **Data**: entirely from the shared IndexedDB price cache (`anaGetPriceHistory`) — no new fetching. Tickers skipped if <260 candles or last candle >7 days older than SPY's. SPY is the freshness reference and regime gauge. Split-adjusted closes without dividends — acceptable for a *relative* ranking (documented in rulebook 6.2), unlike Dual Momentum's absolute comparison.
- **UI**: ⚠️ regime banner when SPY < its 200-day SMA (informational, never blocks) · ranked/skipped/as-of note with stale-cache warning linking to Dip & Drift · top-25 table (rank, ticker, name, 12-1 return, own-200d flag) · **🔄 This month's changes** (➕ entered top 25 / ➖ fell below rank 75) · **🏁 Signal history** (last 12 logged months: top pick, ±counts, equal-weight list return vs SPY to the next log date ✅/❌) · collapsible 📖 teach panel.
- **Firestore**: `smSignals` (doc id `YYYY-MM`, logged idempotently on first visit of the month; fields: month, asOf, tickers[{t,mom,rank}] top 25, entered[], exited[], createdAt). In backup collection list. Grades are computed on render from the price cache, never stored (Scoreboard convention).

### Earnings Drift / PEAD (`#analyzer/earningsdrift`) — module `js/analyzer-pead.js`

Post-earnings-announcement-drift scanner per `TradingStrategiesPlan.md` §6.4/§7.4 (frozen rules: last-7-days reports across the effective universe; EPS beat >10% AND revenue beat; day-after ≥+5% close-to-close on ≥2× 20-day volume with the gap held; enter 1–3 days after flag; exit ~45 trading days / before next report; invalidation = close below the announcement-day low).

- **Scan job**: on-demand "Scan recent earnings" — one Finnhub all-symbol calendar call (`anaFinnhubEarningsCalendar`) filtered to the universe + surprise trifecta, then per-candidate day-1 confirmation from the shared price cache (`_peadDay1` handles bmo/amc report timing). Candidates logged idempotently to Firestore `peadSignals` (doc id `TICKER_YYYY-MM-DD`; in backup list). Scan summary line reports funnel counts (reports → surprise-pass → confirmed, plus skip reasons).
- **Signal cards**: setup facts (surprises, day-1 move/volume), invalidation level with live ⚠️ INVALIDATED flag, and live grading vs SPY over the 45-trading-day window (computed on render from the price cache, never stored) with exit-window countdown notes.
- **🤖 "Real beat?" verdict**: per-signal LLM read — FMP earnings-call transcript preferred (fiscal-quarter guess, 8k-char cap), Finnhub news around the report as fallback on limited plans, metrics-only as last resort → structured "VERDICT: ORGANIC / COSMETIC / UNCLEAR" + reasoning, parsed and saved onto the signal doc; renders as a 🟢/🔴/⚪ badge with expandable reasoning and an evidence-source note.
- **Teach panel** (5.4 recap) + **📖 About Strategy** page (`#analyzer/earningsdrift/about`, `loadAnalyzerEarningsDriftAboutPage`) following the standard About template.

### News Sentiment (`#analyzer/newssentiment`) — module `js/analyzer-news.js`

Morning AI news sweep per `TradingStrategiesPlan.md` §6.5/§7.5. **Framing: a measurement instrument, not a trading tool** — a prominent banner says so, and the edge meter is the graduation gate.

- **Sweep**: on-demand "Morning sweep" over **holdings + watchlist only** (`_newsSweepList`): per ticker, last 2 days of Finnhub news (skip no-news, skip already-signaled-today), capped at 15 LLM calls per sweep. Each read gets the recent 2-day price move from the cache as already-priced context and must return a structured verdict (DIRECTION / CONFIDENCE / MATERIALITY / ALREADY_PRICED / ACTION). Only ACTION: SIGNAL non-neutral rows are logged to Firestore `newsSignals` (doc id `TICKER_YYYY-MM-DD`; in backup list); everything else counts in the sweep summary line (checked / had news / AI reads / ignored / signals).
- **Signal cards**: direction badge + confidence + materiality + priced flag + top headlines + expandable reasoning + forward grade (3 trading days vs SPY, **direction-adjusted** — a bearish call wins when the stock underperforms), ✅/❌.
- **📏 Edge meter**: aggregate over all fully-graded signals — needs 20+ before verdicting; then directional hit rate + avg direction-adjusted 3-day edge vs SPY with a "promising / no edge shown" line. Grades computed on render from the price cache, never stored.
- **Teach panel** (5.5 recap: decay, look-ahead bias, why backtests are banned, zero-signal sweeps are the filter working) + **📖 About Strategy** page (`#analyzer/newssentiment/about`, `loadAnalyzerNewsSentimentAboutPage`) on the standard template.

### Dual Momentum (`#analyzer/dualmomentum`) — module `js/analyzer-dualmomentum.js`

Monthly GEM rotation signal per `TradingStrategiesPlan.md` §6.1/§7.1 (frozen rules: 12-month total return of SPY vs VEU vs BIL at each month close; SPY ≤ BIL → hold cash/BIL, else hold the stronger of SPY/VEU).

- **Data**: fetches its own **dividend-adjusted** (`adjclose`) 2-year daily series from Yahoo for the 3 tickers (worker → proxy chain, same as analyzer-data.js), reduced to month-end values, day-cached in localStorage (`dmPriceCache_v1`). The shared Analyzer price cache is NOT used — it stores closes without dividends, which would break total-return math (BIL's entire return is dividends).
- **Signal**: computed for the most recent **completed** month on any visit; logged idempotently to Firestore `dmSignals` (doc id = `YYYY-MM`; fields: month, signalDate, retSpy, retVeu, retBil, verdict `SPY|VEU|CASH`, prevVerdict, changed, createdAt). In backup collection list.
- **📖 About Strategy button** (top of page) → `#analyzer/dualmomentum/about`: static education page (`loadAnalyzerDualMomentumAboutPage`) — TL;DR card with quick pros/cons up top, then "Longer strategy description" (core idea, rulebook, why not arbitraged, honest evidence, crash arithmetic incl. the $100k → $152k vs $100k 2007–13 example and the "one grinding bear per decade" frequency bet, the 60/40 comparison table incl. the 2022 bonds-crashed-too failure, failure modes, worked history). This template is replicated on Stock Momentum (`#analyzer/stockmomentum/about`, `loadAnalyzerStockMomentumAboutPage`) and Quality-Value (`#analyzer/qualityvalue/about`, `loadAnalyzerQualityValueAboutPage`) — every strategy screen has a 📖 About Strategy button at the top opening its education page.
- **UI**: verdict card (big verdict + 3 return bars + next-check note) · 🔔 signal-change banner when the verdict differs from last month (the only time the user acts) · mid-month **preview** line if today's prices would flip the verdict (informational, never logged) · **signal history table** with each month's returns, verdict, and a next-month grade (verdict asset's return vs SPY ✅/❌) · **🗓️ Add monthly reminder** button (creates a recurring-monthly `calendarEvents` doc on the 1st, skips if one already exists) · ↻ Refresh prices · collapsible 📖 teach panel (rules, why it works, "working as designed vs broken", IRA note).

**Data-grid layout convention**: the analyzer's scrollable data grids share a `.ana-grid-wrap` wrapper (CSS in styles.css) — the table fills the screen width so all columns are visible without sideways scrolling on desktop, with a **frozen header row** (sticky header) that stays in view as the list scrolls (bounded to 70vh; narrow phones still scroll horizontally via a min-width). The wrapper handles both `.dm-table` (real `<thead>`) and `.ab-table` (bare first-row `<th>`) markup. Applied to: Quality-Value list + screen history, Stock Momentum top-25 + signal history, Dual Momentum signal history, Backtest signals + A/B compare, Trades, and Scoreboard tables. **Excluded** (kept on their original wrappers): the Dual Momentum "60/40 vs Dual Momentum" comparison table on the About lesson (prose, not a grid) and the small in-card sub-tables on Dip-Scan stock detail (consensus EPS, ratings, price targets, recommendation trend).

**Help**: every analyzer screen has its own `## screen:analyzer*` section in AppHelp.md, plus a **📚 Training guide** (`## screen:analyzer-training`, reachable at `#help/analyzer-training`) — a plain-language walkthrough of the whole system (setup, weekly routine, reading cards, dossier, tickets, scoreboard, golden rules). Every analyzer help section's first Quick Help bullet links to it, and it's listed in the Help Topics menu under Life ("🎯 Stock Analyzer" and "📚 Stock Analyzer — Training").

**Help parser fix (2026-07-11)**: `_helpParseSection` previously used `\b` after the section key, which treated a hyphen as a boundary — looking up `analyzer` could match `screen:analyzer-training` if it appeared earlier in the file. Now uses `(?=\s|$)` so the key must be the entire section name.

### Universe manager (`#analyzer/universe`)
The universe = **S&P 500 constituents ∪ holdings tickers ∪ watchlist ∪ Discover list − excluded**.

- **S&P 500 list**: static file `data/sp500.json` — `{asOf, source, count, companies:[{t,n,s}]}` (ticker/name/sector), built from Wikipedia's constituents table; refresh occasionally by regenerating the file. Fetched at runtime, cached in module state.
- **Holdings pull-in**: unique tickers collected live from all investment accounts across all person namespaces (`settings/investments.enrolledPersonIds` → `investments/{ns}/accounts/{id}/holdings`), mirroring the Stock Rollup read path. Archived accounts skipped. Read-only — chips show which are already in the S&P (badge).
- **Watchlist**: user-added tickers beyond S&P/holdings. Validated (`^[A-Z][A-Z0-9.\-]{0,9}$`), uppercased, deduped; adding a ticker that's already watched is rejected with an explanation; adding a previously-excluded ticker un-excludes it instead.
- **Exclusions**: any ticker can be excluded from the effective universe (searchable S&P list rows have Exclude/Include buttons; holdings chips toggle too). Excluded tickers show struck-through in a dedicated section with one-tap re-include.
- **Stats row**: Watched (effective count) · S&P 500 · Holdings · Watchlist.
- **S&P search**: filters ticker/name/sector, shows up to 50 matches; sector column hidden on mobile.
- **🔭 Discover mode (Phase 3, Stage 3.4, FMP key)**: off by default. When on, `anaFmpScreener(minCap, minVol)` (FMP `company-screener`, ETFs/funds excluded, sorted by market cap, **hard-capped at 2,000**) defines an expanded liquid universe that unions into the effective universe. The screener list is cached on the config doc (`discoverList:[{t,n}]`, `discoverFetchedAt`) and refreshed at most **weekly** (or forced on threshold change / manual "🔄 Refresh list now"), via `_anaRefreshDiscoverList`. UI card: enable toggle, min market-cap (default $2B) + min avg-volume (default 1M) inputs, the cap warning, and the current list count/date. `_asName` resolves non-S&P company names from the discover list. Everything downstream (price update, scan, backtest) already iterates the effective universe unchanged — a bigger first price update (~5–8 min for +1,000 names) and more IndexedDB (~2,000 × ~250KB ≈ 500MB, well within the browser origin quota).
- **Firestore**: `analyzerConfig/universe` — `{watchlist[], excluded[], updatedAt, discoverEnabled, discoverMinMarketCap, discoverMinVolume, discoverList[{t,n}], discoverFetchedAt}`. Included in backup (`js/settings.js` collection list).

### Price data layer (`js/analyzer-data.js`)
Raw daily OHLCV history per ticker, cached **in IndexedDB on the device** (db `bishopAnalyzer`, store `prices`, keyed by ticker) — deliberately NOT in Firestore (raw candles are too large). The cache is per-device; a new device re-fetches.

- **Record shape**: `{ticker, updatedAt, dates[], open[], high[], low[], close[], volume[]}` — aligned ascending arrays, null-close rows (halts) skipped. ~5 years of daily candles per ticker (~1,250 rows).
- **Source / provider chain**: `_anaFetchHistory(ticker, range, minCandles)` tries **FMP first when an FMP key is set** (Phase 3, Stage 3.1 — direct browser call, no proxy), then falls through to Yahoo v8/chart via the Cloudflare Worker if configured (with a candle-count guard), else the free CORS-proxy chain (allorigins → corsproxy → codetabs; proxy 0 retried once after 1200ms). **Every fetch has a hard timeout** (12s FMP/worker, 10s per proxy) so a hung provider can't stall a batch job. FMP failures or short responses fall through automatically — indices like `^VIX` (no FMP coverage) transparently use Yahoo. **The free path is byte-identical to before Phase 3 when no FMP key exists.**
- **FMP provider (`js/analyzer-fmp.js`, Stage 3.1; guardrails Stage 3.5)**: `anaFmpGetKey()` (module-cached read of `settings/investments.fmpApiKey`; `anaFmpResetKey()` to force re-read), `_anaFmpGet(pathAndQuery)` (single choke-point: appends `apikey`, 12s timeout, `resp.text()`-first so plain-text 402 bodies don't throw, one 3s retry on 429, and `402 → Error('Not included in the current FMP plan: …')` naming the feature), and `anaFmpHistory(ticker, from, to)` → the same `{dates,open,high,low,close,volume}` ascending fragment as the Yahoo parser (FMP returns **descending** — reversed here; dots→dashes in the URL only, `BRK.B`→`BRK-B`). **Session quota guardrails (Stage 3.5)**: `_anaFmpGet` counts every call (`anaFmpCallCount()`) and tallies 402s; after 3 plan-block 402s the session is flagged plan-limited (`anaFmpPlanLimited()` → true) so optional per-candidate FMP enrichment backs off cleanly instead of failing call-by-call; `anaFmpResetCounters()` is called at the start of every scan. **Earnings/insider fallbacks (Stage 3.5)**: `anaFmpEarningsCalendar(from, to)` and `anaFmpInsiders(ticker, fromDate)` return the SAME shapes as their Finnhub counterparts (drop-in fallbacks behind the unified wrappers).
- **Parallel updates (Stage 3.1)**: with an FMP key, `_anaUpdatePrices` runs a **pool of 5 workers** with a global ~250ms spacing between request starts (≈240/min, under Starter's 300/min; doubles to 500ms for the rest of the run on any 429) → full ~505-ticker universe in ~2–4 min vs ~18 min on the proxy chain. Without a key the original sequential 800ms-spaced loop runs unchanged. *(Note: FMP's `batch-quote` "all symbols in one call" endpoint is NOT in the Starter plan — confirmed Stage 3.0 — so there is no separate quote fast-path; the parallel history path already makes same-day refreshes fast.)*
- **Freshness/top-up**: a ticker updated today is skipped. Stale tickers fetch only the gap (`3mo` / `1y` / `5y` by gap size) and merge by date; today's intraday candle is replaced on re-fetch.
- **Split guard (2026-07-17)**: both providers serve split-adjusted history *as of fetch time*, so a split between fetches would rescale the fresh candles while the cache stays on the old basis — merging would fake a huge "dip" seam that Detector A, base rates, conditional dip history, and backtests would all trust. Before every top-up merge, `_anaAdjustmentSeam(cached, fresh)` compares the close on the **oldest overlapping date** (months back and immutable — the newest overlap can be an intraday partial): a >2% relative difference (smallest real splits ≈14%+; dividends don't touch the split-adjusted close) means the history was re-based → the cache is discarded and the full 5y refetched on the new basis. `_anaUpdateTicker` then returns `'rebased'` (shown in the update progress line; counted as updated). No overlap → merge proceeds as before.
- **Market tickers**: SPY and ^VIX (`ANA_MARKET_TICKERS`) are always included in updates — regime/benchmark data for later stages.
- **Public API** (used by later stages): `anaGetPriceHistory(ticker)` → cached record; `_anaUpdatePrices(tickers, {onProgress, shouldCancel})` → `{updated, skipped, failed[], cancelled}`; `_anaCacheStats()`.
- **Hub UI**: "📊 Price data" section on `#analyzer` — cache stats note (tickers, candle count, fresh-today, last update; appends "⚡ FMP fast path active" when an FMP key is set), a **provider-health line (Stage 3.5)** showing which providers are active from config presence only, no API calls (`✓/— FMP · Finnhub · Yahoo worker · public proxies`; public proxies always ✓ as the last-resort fallback), **Update price data** button running the effective universe + market tickers as a kicked-off job with progress bar (`n / total — TICKER (status)`), Cancel button, and a completion summary incl. per-ticker failures (first 20). The tab must stay open during a run; a full first fetch takes several minutes on the free path, ~2–4 min with an FMP key.
- **Finnhub fetchers (Phase 2, Stage 2.1)**: fundamentals/insider/earnings/news enrichment from Finnhub's free tier (base `https://finnhub.io/api/v1/`, `&token=` auth, key from Settings via `_investGetFinnhubKey()` — per-user, never hardcoded; direct browser calls, no CORS proxy). **Every Finnhub call flows through the single choke-point `_anaFinnhubGet(path, params)`**, which enforces 1,100ms spacing (free tier = 60 calls/min), a 10s fetch timeout, and one 5s retry on HTTP 429 (second 429 throws). Symbols stay dot-canonical (`BRK.B`) — no Yahoo-style dash translation. Fetchers (all return parsed/normalized objects): `anaFinnhubMetrics(ticker)` → `{profitable, netMarginPct, debtToEquity, currentRatio, dividendYieldPct, roePct, raw}` using `_anaPick(obj, keys)` over variant key spellings; `anaFinnhubInsiders(ticker, fromDate)` → `{buys, sells, buyShares, netShares, purchases[]}` (purchases = open-market code 'P', newest-first, top 5); `anaFinnhubEarningsCalendar(from, to)` → `{SYMBOL: {date, hour, epsEstimate, epsActual, revenueEstimate, revenueActual}}` keeping the earliest date per symbol (one call covers ALL symbols); `anaFinnhubSurprises(ticker)` → newest-first actual-vs-estimate rows (~4 quarters on free tier); `anaFinnhubNews(ticker, from, to)` → newest-first `{date, headline, source, summary, url}` capped at 15. No UI in Stage 2.1 — consumed by Stages 2.2–2.5. **Unified providers (Stage 3.5)**: `anaEarningsCalendar(from, to)` and `anaInsiders(ticker, fromDate)` wrap the Finnhub fetchers as PRIMARY and fall through to the FMP equivalents on any Finnhub error when an FMP key exists; all scan/dossier call sites use these wrappers so provider ordering lives in one place.

### Detector engine (`js/analyzer-engine.js`)
Pure functions only — no fetch/DOM/Firestore/IndexedDB; price records passed as arguments. "One engine, two clocks": the live scanner calls with `asOfIndex` = latest; the Backtest Lab calls the same functions for historical Fridays. Full-universe scan of 505 tickers runs in <1s in the browser.

- **Indicators**: `anaEngSma`, `anaEngEma`, `anaEngRsi` (Wilder), `anaEngRealizedVol` (annualized stdev of daily log returns), `anaEngVolumeRatio`, `anaEngTypicalEventMovePct` (Stage 2.4 — mean of the 5 largest absolute daily % moves in the cache, a rounded proxy for a stock's typical earnings-day reaction).
- **Base rates**: `anaEngBaseRate` — % of rolling entry days whose next `windowDays` contained a `gainPct` move (target-hit = day's HIGH ≥ entry close × (1+gain), matching the backtest fill rule). `anaEngConditionalBaseRate` / `anaEngDipEvents` — event-matched version: finds distinct historical dip episodes (≥dropPct below trailing dropDays' peak; episode ends on half-recovery toward peak OR window expiry, so stocks that reset permanently lower still produce later events) and measures forward outcomes (hit, days-to-hit, max gain, max drawdown, final return).
- **Detectors**: `anaEngDipTrigger` (Detector A price part — current fresh dip + RSI); `anaEngSpringTrigger` (Detector D — 60d realized vol in bottom decile of own history AND within 5% of 52-week high); `anaEngDriftTrigger(rec, earnings, opts)` (**Detector B, Phase 2 Stage 2.3** — post-earnings drift: EPS beat ≥ minSurprisePct AND a reaction-day gap-up that held above its open (≥ minDay1Pct), still inside the drift entry window 1…maxAgeDays). Earnings data is passed IN (the engine never fetches); `hour` (`bmo`/`amc`/other) decides whether the reaction is the report day itself or the next trading day. Returns `{reportDate, reactionIdx, reactionDate, epsSurprisePct, revenueBeat, day1RetPct, daysSinceReaction, close}` or null. Revenue beat is informational only (Finnhub revenue fields are often null).
- **Regime**: `anaEngRegime(spyRec, vixRec, asOfDate)` → label (`bullish`, `bullish-volatile`, `pullback`, `recovering`, `bearish`, `panic`) from SPY vs SMA50/200 + VIX level.
- **Verified against real data**: SMA matches independent computation; TGT conditional base rate finds 11 distinct dip episodes over 5y (Omicron, 2022 earnings crash, May-2023 controversy, Oct-2023 bottom, Aug-2024 flash selloff, Nov-2024 earnings, 2025 tariff scare) → 5/11 hit +10% ≤60d, median 24 days.

### Backtest Lab (`#analyzer/backtest`, `js/analyzer-backtest.js`)
Walk-forward simulation: runs the detector engine every **Friday** of a chosen period against the cached price history, enters each signal at the **next trading day's open**, grades against the exit rules, and compares to SPY.

- **Setup form**: start/end dates (default Jan 1 → today), exits (target % / stop % / time-stop days; default +10/−7/60), Detector A (dip % + window days; default 12/15) and Detector D toggles. **Detector B (post-earnings drift) appears as a disabled checkbox** with a Phase-3-unlock note (Stage 2.3): Finnhub's free earnings calendar only covers a rolling ~1-month-back-to-forward window (fully-past quarters return nothing) and surprise records give quarter-end dates, not report dates — so historical report dates across a backtest span aren't available until the paid FMP tier. Detector B still runs live on the Scan page. Kicked-off job with progress bar (per Friday) + Cancel; UI yields once per simulated Friday.
- **Simulation rules** (anti-look-ahead): signals use data through Friday's close only; entry = next trading day's open; **gap-aware exits** — open ≤ stop fills at the open, open ≥ target fills at the open, otherwise intraday stop is checked before target (both-in-one-day = stop, pessimistic); time-stop exits at that day's close; outcome buckets Target/Stop/Expiry/**Pending** (window past data end — shown, not graded). One open position per ticker+detector (repeat signals ignored while open). Stale/delisted series skipped (last candle >10 days before the simulated Friday).
- **Benchmark**: SPY open→close over each signal's exact entry/exit dates.
- **Scorecard**: params header · **permanent bias banner** (survivorship + robot-floor wording) · per-detector cards (signals, pending, hit rate, 🎯/🛑/⏰ counts, median days-to-target, avg win/loss, avg per trade vs SPY) · signals drill-down table (first 200; horizontal scroll wrapper on mobile).
- **Saved runs**: auto-saved to `analyzerBacktests` after each completed (non-cancelled) run; list shows last 25 with params summary + hit rate; **View** re-renders any saved scorecard; **Compare selected (2)** renders a side-by-side metric table; **Delete** with confirm. `signals[]` capped at 500/doc (`signalsTruncated` flag). Collection included in Settings backup.
- **No auto-tuning by design** — comparison is the supported workflow for threshold experiments.
- **Verified**: hand-replayed a signal (APP, Jan-2 2026 Friday: −15.7% dip → Mon Jan-5 open $617.70 → target day 6) — engine output matches independent replay exactly. Jan→Jul 2026 run: 504 tickers × 28 Fridays → 1,040 signals in ~25s in-browser.

### Live scan (`#analyzer/scan`, `js/analyzer-scan.js`)
The "Friday morning" view: runs the detectors across the effective universe as of the latest cached data (~2s in-browser) and renders the funnel + per-detector shortlists. Each scan is snapshotted to Firestore for the future tracking loop.

- **Flow**: page shows the most recent scan on entry (or an empty-state hint); **▶ Run scan** computes a new one. A cache-status note beside the button shows ticker count + prices-last-updated.
- **Weekend-only Run button (self-discipline gate)**: the **▶ Run scan** button is shown only outside market week — **Friday 5 pm → Monday 9 am** (local time, `_asScanAllowedNow()`). During the trading week (Mon 07:00 → Fri 17:00) it's replaced by a 🔒 note ("The weekly scan unlocks after the market closes — run it any time from Friday 5 pm to Monday 9 am"). This forces the weekly after-close cadence the tracking loop assumes. It's a UI nudge, not a hard lock (the most-recent scan still displays; nothing else is gated).
- **Pipeline per ticker**: unconditional base rate (+10%/60d over 5y) with a **feasibility cutoff of 25%** → Detector A dip trigger (12%/15d) and Detector D spring trigger → for triggered dips: conditional (event-matched) base rate, RSI, 5d/60d volume ratio. Defaults mirror the Backtest Lab; profile configuration UI is a later stage.
- **Regime banner**: colored by `anaEngRegime` label — green (bullish), amber (bullish-volatile / pullback / recovering), red (bearish / panic) — with a plain-English reading and VIX.
- **Funnel stat cards**: Scanned → Passed base rate → Triggered → Shortlisted.
- **Shortlists**: capped at 15 per detector at scan time by the trigger heuristics (dips: conditional hit rate then dip depth; springs: closeness to 52-wk high; drift: surprise %; revision: gap pts) — but **displayed sorted by composite grade, best first** (ranking plan Phase 3; unscoreable candidates sort last, dismissed candidates render last as before). Candidate cards show ticker + company name, **grade pill** (left beside the ticker, never right-aligned), trigger badge, reason sentence (drop %, peak date, RSI, volume), evidence chips (conditional base rate "N of M hit +10% ≤60d · median Xd", unconditional base rate), and an amber **Earnings {date}** chip when known.
- **Candidate grade (ranking plan Phases 1–3)**: every candidate gets a 0–100 composite score + letter (A≥80 · B≥70 · C≥55 · D≥40 · F<40 — cutoffs deliberately lower than school grades; see `StockAnalysisRankingPlan.md` for the weight tables, band mappings, and rationale). Computed at render time by `_asScoreCard(c)` (per-detector scorers `_asScoreDip`/`_asScoreSpring`/`_asScoreDrift`/`_asScoreRevision` in analyzer-scan.js) from the candidate's stamped evidence — never stored, so grading improvements apply retroactively to old scans. **Missing data is excluded and the remaining weights renormalized, never penalized**; the pill reads `{grade} · {score} · {coverage}% data` where coverage = the % of the full model's weight that had data (the honesty mechanism — an A on 39% data is a much thinner statement than an A on 100%). Risk deductions subtract at the end: falling knife −15; earnings-inside-window −min(10, typical move ÷ 2), flat −5 when the typical move is unknown; **possibly deal-pinned** (springs only, 2026-07-17) −15 when annualized realized vol < 8% absolute (`_asDealPinned` — shared by the scorer, the amber **⚠️ Deal-pinned?** lead chip on spring cards, and the dossier chip row; guards against acquisition-arb stocks like EA that score as the tightest springs while pinned to a buyout offer and structurally unable to move +10%). Pill colors run green→red by letter (`.as-grade-a`…`.as-grade-f`); a hover tooltip explains the format. Grades are comparable **within a detector section only** — each detector has its own weight table. **Clicking the pill (Phase 4)** toggles an inline breakdown under the card top (`_asGradeBreakdownHtml`/`_asToggleGradeBreakdown`): a table of every included metric (evidence → value → subscore → weight → points contributed), any risk deductions as −points rows, a total row restating the grade + coverage, and a "Not counted" line listing each excluded metric with its reason (e.g. "no FMP price-target data"). The table scrolls horizontally inside the card on narrow screens.
- **Catalyst map (Phase 2, Stage 2.4; unified provider Stage 3.5)**: one earnings-calendar call per scan (`today … today+windowDays`, all US symbols in one request) via the unified `anaEarningsCalendar(from, to)` wrapper — **Finnhub PRIMARY** (all US symbols, one call), **FMP the silent fallback** only if Finnhub throws (no key / rate limit) AND an FMP key exists (Stage 3.5 documented ordering; on Starter FMP is also full-coverage — verified ~3,900 symbols in a 30-day window). Every shortlisted candidate with an upcoming report in the window gets `earningsDate` stamped plus `eventMovePct` = `anaEngTypicalEventMovePct(rec)` (the stock's own typical earnings-day reaction, from candles). Chip: amber **⚠️ Earnings {date} (±{x}% history)** — the ± figure sizes the binary-event risk, which is the user's call. Candidates with no report in the window show no chip (correct). Coverage is effectively the whole market (~1,500 symbols report in a 60-day window).
- **Detector C — estimate-revision momentum (Phase 3, Stage 3.3)**: the mirror image of the panic dip — stocks whose forward EPS consensus is being revised UP over recent weeks while the price hasn't kept pace. Runs off the app's own accumulated `analyzerEstimates` snapshots (last 12 weeks loaded once per scan; `_asExtractEstSeries` pulls each ticker's `{date, eps, analysts}` series) through the pure `anaEngRevisionTrigger` (needs ≥3 snapshots spanning ≥28 days, est change ≥+3%, price lagging est, ≥3 analysts). Candidates (`detector:'revC'`, ranked by `gapPts` desc, cap 15) get their own **📈 Revision momentum** section: badge `est {e}% vs price {p}%`, reason sentence, and an "Est gap: {pts} pts" chip. Dossier variant shows an estimate-history table (per-snapshot EPS + analyst count) and no dips table. **Produces ZERO candidates until ≥3–4 weekly snapshots exist — it "arms itself" over the first weeks; this is correct, not a bug.** **Not backtestable** (no consensus history before our snapshots began — disabled checkbox in the Backtest Lab); the Scoreboard grades it automatically like any detector.
- **Analyst evidence + divergence (Phase 3, Stage 3.2, FMP key only)**: after the other enrichment, every shortlisted candidate is stamped with `estimates` (consensus EPS this/next FY + analyst count via `anaFmpEstimates`), `priceTarget` (`anaFmpPriceTarget`), and `grades` (up/down/maintain counts in the last 60d + latest 5 actions via `anaFmpGrades`). Card chips: a **Target ${consensus} ({±x}% vs price)** chip and, when there's grade activity, **▲up/▼down last 60d**. **The flagship is the divergence chip** (dip candidates only, leads the whole chip row, green when strong): `Est {est}% vs price {price}% → {pts} pts [emotional]` — computed by the pure `anaEngDivergence` from two weekly estimate snapshots (latest on/before the dip peak vs latest overall). When snapshots don't yet span the dip it honestly shows `Divergence: needs N more weekly snapshots` (never faked). All degrade silently without an FMP key or analyst coverage; old scans (no stamped fields) render chip-free.
- **Weekly estimate snapshots (Stage 3.2)**: because FMP serves only *current* consensus, the app accumulates its own history in the **`analyzerEstimates`** collection — ONE doc per week (id = that week's Monday date): `{weekId, date, createdAt, count, data:{TICKER:{epsCurrY, epsNextY, numAnalysts, fyLabel}}}`. Written by `anaFmpSnapshotEstimates(tickers)` (pool of 5, throttled; overwrites the same-week doc; refuses to write an empty doc). Triggered by the hub's **📸 Snapshot estimates** button and automatically once/week at the end of a scan (`_asMaybeSnapshotEstimates`, fire-and-forget, non-fatal). In the Settings backup list.
- **Detector B — post-earnings drift (Phase 2, Stage 2.3)**: one trailing Finnhub earnings-calendar call up front (`today−21d … today`, all symbols in one request; degrades to none without a key) supplies recent reports; each universe ticker with a recent report runs `anaEngDriftTrigger`. Drift candidates (`detector:'driftB'`) rank by EPS surprise % desc, cap 15, and get their own **🚀 Post-earnings drift** shortlist section. Card badge `beat +{surprise}% · day1 +{d1}%`, reason "Beat estimates by X% on {date}; day-one gain of Y% held. Day {n} of the drift window.", plus a "Revenue beat too" chip when applicable. Only dip candidates get quality/insider enrichment; drift candidates do not.
- **Quality + insider enrichment (Phase 2, Stage 2.2; unified insiders Stage 3.5)**: after the shortlist is capped, each **dip** candidate is enriched sequentially (`anaFinnhubMetrics` + `anaInsiders(ticker, peakDate)` — the unified wrapper: Finnhub primary, FMP fallback), progress noted per ticker ("Enriching 3 / 15 — …"). Each candidate's fetches are try/caught so one bad ticker can't kill the scan; the `quality`/`insiders` objects are stamped onto the candidate (ride along on the scan doc as point-in-time evidence). Spring candidates are not enriched. Resulting card chips (built by `_asQualityChips`): `✅ Profitable` (green) / `⚠️ Unprofitable` (amber); `Debt/eq {x.x}` (amber when > 2.0); `Div {y.y}%` when > 0; green `👤 Insider buys: {n}` when there are open-market ('P') purchases since the dip's peak; and an amber **⚠️ Falling knife?** flag leading the row when a name is BOTH unprofitable AND debt/equity > 2. **Posture is FLAG, never auto-exclude — evidence only.** Cards with no enrichment (old scans, spring candidates, fetch errors) render cleanly with no quality chips (backward compatibility required).
- **Chip & badge explanations (tap-for-detail UX pass, 2026-07-17)**: every evidence chip AND trigger badge on scan cards and the dossier is matched by rendered text against the `AS_CHIP_INFO` registry in `analyzer-scan.js` (~27 entries, RegExp or exact-string patterns). A match gives the chip a native hover tooltip (the `simple` text) and makes it tappable (`.as-chip-click`, dotted underline + pointer): tapping opens the shared `#adInfoModal` via `_asChipInfoOpen(i)` → `_adOpenInfoModal(title, simple, deep)` showing the plain-language explanation plus an "In more depth:" technical section (formula, data source, how it feeds the grade). Covers all scan-card chips, the dossier-only chips (RSI, volume ratio, realized vol, 50d/200d averages, 52-week range), the four detector badges, and the "setup no longer active" badge. Rendering goes through `_asChipSpan(text, cls)` / `_asBadgeSpan(text)` — unknown text renders as a plain chip/badge with no tooltip (graceful for future chip types). Replaces the earlier tooltip-only `_asChipTip`.
- **Dismiss-with-memory + reason (reason added 2026-07-19)**: tapping **Dismiss** swaps the card's action row for one-tap **reason chips** — Falling knife / Earnings risk / Don't like the story / Sector concern / Other (Other reveals an inline note field) — via `_asBeginDismiss` → `_asDismissWithReason`/`_asDismissSave`. Persists `dismissed:true` + `dismissReason` (stable code, labels in `AS_DISMISS_REASONS`) + `dismissNote` (Other only) + `dismissedAt` on the scan-doc candidate. The "Dismissed:" row's ↩ buttons (`_asUndismiss`, clears all four fields) show the reason label beside the ticker. Reason feeds the Scoreboard's dismissed rows and the gated dismissal-accuracy breakdown. Dismissals survive reloads.
- **Open dossier** button is present but disabled until Stage 7.
- **Firestore**: `analyzerScans` — one doc per scan: `{createdAt, date, params, regime{}, funnel{}, durationMs, candidates[{ticker, detector, trigger stats, baseRate, cond*, earningsDate, dismissed, quality{}, insiders{}, estimates{}, priceTarget{}, grades{}, divergence{}|divergenceNote}]}` (`quality`/`insiders` on dip candidates only, Stage 2.2; `estimates`/`priceTarget`/`grades` + `divergence` from Stage 3.2; ranking-plan Phase 2 additionally stamps `volCutoff` on spring candidates and `analysts` on revision candidates — both feed the candidate scoring model, absent on older scans; revision candidates also carry `weeksCovered` = the trend's real calendar span, and `snapshotCount` = how many weekly snapshots contributed — the 2026-07-19 fix so `weeksCovered` means weeks, not snapshot count, and the "Trend duration" score reads the true span even when snapshots were missed). In Settings backup. Separate **`analyzerEstimates`** collection holds weekly consensus snapshots (Stage 3.2, above).
- **Verified**: funnel 501→494→47→20 on real data; every shortlisted dip confirmed by a direct engine sweep; dismiss persisted across reload; no mobile overflow.

### Candidate dossier (`#analyzer/dossier/{scanId}/{ticker}/{detector}`, in `js/analyzer-scan.js`)
The deep-dive page behind a scan card's **Open dossier** button — or, since Stage 3.5, Stock Rollup's **🎯 Show dossier** button on a held ticker (sentinel `scanId='none'`; see Stock Rollup section for that entry point's specifics). All evidence is **recomputed from the price cache on load**, so deep links and reloads work; the scan doc supplies only the saved thesis/exits and earnings chip.

- **Header**: ticker + company name, trigger badge (live values — may differ from scan-time as new candles arrive; shows "setup no longer active" if the trigger has lapsed), current price, data-through date.
- **Grade pill + breakdown (ranking plan Phase 4)**: the same clickable grade pill as the scan card (`{grade} · {score} · {coverage}% data`, colored green→red, click toggles the per-metric breakdown table via `_asGradeBreakdownHtml`/`_asToggleGradeBreakdown`, domId `asgb-dossier`). Scores the **stamped scan candidate** (`_asScoreCard(ctx.candidate)`), so the dossier grade matches what the user clicked through from on the scan card. **Absent (no pill) when the candidate isn't scoreable** — Stock-Rollup-opened dossiers (`scanId='none'`, no scan doc → `candidate` is null) and setups no longer present in a scan — which is the correct graceful degradation.
- **Evidence chips**: base rate, RSI 14, 5d/60d volume ratio, 60d realized vol, above/below 50d + 200d averages, 52-week range, the earnings-catalyst chip **⚠️ Earnings {date} (±{x}% history)** when a report is stamped (Stage 2.4), plus the Stage 2.2 quality/insider/falling-knife chips (same `_asQualityChips` set as the scan card) and the amber **⚠️ Deal-pinned?** flag on ultra-quiet springs (checks the live recomputed `ev.spring.vol` as well as the stamped candidate, so Stock-Rollup-opened dossiers warn too). All chips and the header badge are tappable per the scan page's `AS_CHIP_INFO` registry (hover tooltip + tap-for-popup); a small "💡 Tap any tag above for what it means." hint (`.as-chip-hint`) sits under the chip row for discoverability.
- **🏥 Quality section (Phase 2, Stage 2.2)**: a two-column metric grid (profitable, net margin, debt/equity, current ratio, dividend yield, ROE) plus an insider open-market purchases table (date · insider · shares · price). Uses the `quality`/`insiders` stamped on the scan candidate when present; otherwise (deep link with no scan, or an old un-enriched scan) fetches live (`anaFinnhubMetrics` + the unified `anaInsiders`) with a "Quality data unavailable" fallback. Rendered asynchronously after the page paints (`_adRenderQuality`).
- **Detector B (drift) variant (Phase 2, Stage 2.3)**: badge `beat +{surprise}% · day1 +{d1}%`; a "📊 Report" line (report date, EPS actual vs estimate, surprise %, revenue beat/miss, day-one move, day-in-window); the chart marks the earnings-reaction day (green diamond) instead of a dip peak; NO similar-dips table. Uses the stamped candidate data when present, else reconstructs live from a trailing 120-day earnings calendar + `anaEngDriftTrigger` (deep-link case).
- **🧮 Analyst view (Phase 3, Stage 3.2)**: a metric grid (consensus EPS this/next FY + analyst count, price-target consensus vs price, target low–high range) plus a recent grade-actions table (date · firm · action · rating, last 5) with the 60-day up/down/maintain tally. Uses the values stamped on the scan candidate, else fetches live from FMP on a deep link when a key exists; "Analyst data unavailable" otherwise. The divergence chip also carries into the dossier's chip row (leading it). Rendered async by `_adRenderAnalyst`.
- **Metric info popups (Stage 3.5 UX pass)**: every row in the Quality and Analyst view grids (plus the insider-purchases and grade-actions summary lines) carries a small **?** button (`_adInfoBtn(key)`) that opens the shared `#adInfoModal` via `_adShowInfo(key)` (a thin wrapper over `_adOpenInfoModal(title, simple, deep)`, which the tappable chips/badges also use). Content comes from the `AD_INFO` glossary in `analyzer-scan.js` — each of the 12 entries has a `simple` explanation (what it is, why it matters, good vs bad values, always shown) and an optional `deep` explanation (source field/formula/caveats, shown below a divider). Reuses the standard `openModal`/`closeModal` utilities.
- **📰 Recent news + 🤖 AI read (Phase 2, Stage 2.5; range chooser Stage 3.5)**: below the dips table, a collapsible `.detail-acc` accordion (`#adNewsAcc`, `toggleDetailAcc`, default open) holds a **Look back** range chooser (`#adNewsRangeSel`: 2 weeks/1 month/2 months/Custom…, plus `#adNewsCustomDays` shown only for Custom, max 730d) and the news list. **Smart default (`_adDefaultNewsDays(ev)`)**: for dip candidates, if `ev.dip.daysSincePeak + 5` exceeds 14 days the default window snaps to the nearest preset (14/30/60) or an exact custom value up to a 180d cap, with a note explaining the auto-widen — prevents a dip whose catalyst article ran 3+ weeks ago from showing an empty/irrelevant news list under a fixed 14-day cutoff. Non-dip setups (spring/drift) default to 14d. Changing the selector calls `_adNewsRangeChange()` → re-fetches via `_adRenderNews(ev, days)`. Fetch cap scales with the window (`_adNewsFetchCap`: 14d→15, 30d→25, 60d→35, else→50) so a wider look-back surfaces genuinely older headlines rather than re-showing the same newest ones; all fetched items are displayed (no separate display cap) with a header count badge. Powered by `anaFinnhubNews(ticker, from, to, limit)` — the `limit` param (added Stage 3.5) lets callers raise the fetch cap; other callers get the 15-item default unchanged. "News unavailable"/"No headlines in the last {range}" fallbacks; never persisted — news is ephemeral. When an LLM is configured (`userCol('settings').doc('llm')` with `apiKey`, the same doc the Help "Ask AI" checks), an **🤖 AI read** button appears. It sends ONLY on-screen evidence (setup description + quality metrics + up to 15 headlines, Stage 3.5 — up from 10) through the shared `chatCallOpenAICompat` helper and renders the reply in a bordered box with a fixed disclaimer: *"AI draft — not financial advice. The tool assembles evidence; the decision is yours."* **The LLM NEVER gives buy/sell/hold advice or price predictions** — two verbatim system-prompt constants (`AD_AI_SYSTEM_DIP`, `AD_AI_SYSTEM_GENERIC`) enforce this: dip candidates get an *EMOTIONAL vs STRUCTURAL* read (is the decline sentiment-driven or fundamentally impaired?), non-dip setups get a *premise SUPPORTED vs CONTRADICTED* read. Output is a fixed shape: a `Read:` line, 2–4 evidence bullets, a `Watch for:` line. **Forced lean on mixed evidence (Stage 3.5)**: the model is instructed to only output a bare `Read: MIXED/UNCLEAR` when evidence is genuinely balanced (rare, by design) — otherwise it must append which way it leans, e.g. `Read: MIXED/UNCLEAR (leaning EMOTIONAL)` or `Read: MIXED/UNCLEAR (leaning SUPPORTED)`, so an inconclusive read still gives a usable signal instead of a shrug. Verified live (test account, real gpt-5.4-mini call on a mixed-evidence FLEX dip): returned `Read: MIXED/UNCLEAR (leaning EMOTIONAL)` with bullets supporting the lean. The button is hidden entirely when no LLM is configured; errors render inline (never `alert`). **AI-verdict stamping (learning loop, 2026-07-19)**: after a successful read, `_adStampAiRead` parses the `Read:` line (`_adParseAiVerdict` → `{verdict: full line text, category: the leaning direction when MIXED-with-lean else the leading word (EMOTIONAL/STRUCTURAL/SUPPORTED/CONTRADICTED/MIXED)}`) and stamps `aiRead:{verdict, category, at}` onto the scan-doc candidate (latest read wins; **no-op for Stock-Rollup dossiers** with no scan candidate). A "📌 Read {verdict} recorded" note confirms it, and a prior stamped read shows above the button on re-entry — so the ephemeral AI call becomes gradeable by the Scoreboard.
- **Price chart** (Chart.js, already CDN-loaded): daily closes with dashed **Target** (green) and **Stop** (red) guide lines computed from the exit fields, plus a triangle marker on the dip's trailing peak (dips) or a dashed 52-week-high line (springs). **Range buttons** above the chart (2026-07-17): **30 days / 90 days / 1 year / 5 years** (21/63/250/1250 trading days; `_adChartRange(days, btn)` sets `_adChartDays` and redraws from the stashed `_adChartRec`/`_adChartEv` — no refetch). Default resets to 1 year on every dossier render; active button styled `.ad-range-btn-active`. 5 years shows the full cached history (the cache's initial fetch is 5y). Markers outside the selected window simply don't render (all-null dataset). Instance destroyed/recreated on re-entry.
- **Similar-dips table** (dips only): every historical episode from `anaEngDipEvents` newest-first — date, drop %, hit/miss/pending badge, days to target, max gain, worst dip, end-of-window return. Header line gives the conditional summary ("N of M completed episodes reached +10%…").
- **Thesis prompt**: "What has to happen for {ticker} to rise 10%? Is this dip emotional or structural?" — free-text.
- **Exit plan**: target/stop/time-stop fields (pre-filled from saved values or 10/7/60 defaults) with live computed dollar prices from the current close.
- **Persistence**: **Save thesis & exits** writes `thesisDraft` + `exits{}` onto the scan doc's candidate entry (consumed by the Stage 8 trade ticket). If the scan doc is missing (deleted), the dossier renders read-only with an explanatory note.
- **Verified**: FLEX dossier via deep link — chips populated, chart rendered (4 datasets), dip table exactly matches `anaEngDipEvents` (19 rows), thesis + custom exits persisted across full reload; EA spring dossier renders the 52w-high variant without a dip table.

### Trade tickets + live tracking (`#analyzer/trades`, `js/analyzer-trades.js`)
A trade ticket turns a dossier into a tracked position. Created from the dossier's **🎫 Trade ticket** section (entry price pre-filled from the latest cached close, optional shares); creation first saves the dossier's thesis/exits to the scan candidate so ticket and scan agree, then writes the trade doc and navigates to the Trades page. **One open ticket per ticker+detector** — duplicates are rejected with an explanation.

- **Open positions**: card per trade — live P&L % (vs latest cached close, with data-through date), dollar P&L when shares entered, chips for 🎯 target price / 🛑 stop price / ⏰ "**trading day** X of N" (trading days held, from the ticker's own candle count — the "trading" label added 2026-07-19 so it can't be read as calendar days), thesis line. State banners when action is due: 🎯 target reached (green) · 🛑 stop breached (red) · ⏰ time stop expired (amber).
- **Close flow** (inline per card): close price pre-filled from the latest close, reason dropdown auto-suggested from the live state (target/stop/time/manual), **thesis verdict** (right/wrong/mixed) — the judgment feedback loop — and optional notes. Computes `retPct` and an SPY close-to-close benchmark over the held dates.
- **Closed trades**: summary line (N of M profitable · avg per trade · thesis right X of Y) + table (entry/exit dates+prices, **Days held**, ret %, SPY %, reason badge, verdict icon, notes; thesis on hover). **Days held is trading days** (2026-07-19, `_atTradingDaysHeld` from the price cache — the SAME unit as the time stop, so a time-stopped trade reads ~timeStopDays instead of the larger calendar count; the earlier calendar-day value was inconsistent with the open-card "trading day X of N"). Calendar days show on hover; calendar-day fallback (tagged "cal") when the ticker isn't cached.
- **Firestore**: `analyzerTrades` — `{createdAt, ticker, detector, scanId, scanDate, thesis, entryDate, entryPrice, shares?, exits{}, targetPrice, stopPrice, status, closeDate, closePrice, closeReason, retPct, spyRetPct, thesisVerdict, closeNotes}`. In Settings backup.
- **Hub**: 🎫 Trades card added to the Analyzer hub.
- **Verified**: FLEX ticket created from dossier (target $149.38 = entry × 1.10 exact); duplicate rejected; aged EA position showed +13.6%, "target reached" banner, day 47 of 60; close flow auto-suggested reason "target", stored ret +13.64% and SPY +4.76% — both matched independent recomputation; summary + persistence across reload confirmed.

### Scoreboard / tracking loop (`#analyzer/scoreboard`, `js/analyzer-scoreboard.js`)
The "learning journal with receipts": every saved scan's candidates graded against what actually happened afterward. **Grades are computed on page load from the price cache — never stored** — so they refresh automatically as windows complete, and stay consistent with the Backtest Lab's entry rule (next trading day's open after the scan date).

- **Per candidate**: return at **+30 and +60 trading days** (close vs entry open), target-hit within 60d (day's HIGH ≥ entry × (1 + gainPct), the backtest fill rule), SPY benchmark over the identical span. `pending` until 60 trading days of data exist — shown as "pending — day X of 60" per scan.
- **Judgment segmentation**: kept vs **dismissed** candidates aggregated separately, with a verdict line — "✅ What you kept outperformed what you dismissed by N points (kept n=X · dismissed n=Y)" (or the ⚠️ inverse). This is the measurement of whether the user's dismissal judgment beats the raw detectors. **Sample-size guard (2026-07-17, code-review finding)**: until BOTH sides have ≥`ASB_VERDICT_MIN` (5) graded candidates, the verdict stays neutral — "⏳ Kept averaged X% vs dismissed Y% (kept n=… · dismissed n=…) — too few graded candidates to mean anything yet. A verdict appears once both sides have 5+." The n's always display, in the neutral line and in the confident verdicts alike.
- **Overall stat cards**: graded count, +10% hit rate, kept avg 60d, dismissed avg 60d, SPY avg 60d.
- **Learning breakdowns (2026-07-19, gated on `ASB_LEARN_MIN`=5 matured tagged rows)**: two panels below the verdict. **🗂 Were your dismissals right?** — `_asbDismissAccuracy` over matured dismissed rows carrying a `dismissReason`; a dismissal is "right" when the candidate then MISSED +10% (correctly skipped a dud); shows overall right-rate + a per-reason table. **🤖 Is the AI read any good?** — `_asbAiAccuracy` over matured rows with a stamped `aiRead.category`; a directional call is right when the outcome matched (EMOTIONAL/SUPPORTED = bullish → hit; STRUCTURAL/CONTRADICTED = bearish → miss); bare MIXED makes no call and is excluded; shows overall right-rate + a per-call table. Below the gate each panel shows a quiet "N of 5 so far" accruing line (not hidden — so the user knows it's coming). The per-scan tables also gain an **AI read** column (category, full verdict on hover). Both read the de-duped `complete` rows (same set as the top-line stats).
- **Ticker de-dupe in top-line stats (2026-07-17, code-review finding)**: a ticker that fired two detectors in the same scan (e.g. FLEX under dipA AND revC) has one entry price and one outcome — rows are de-duped by `scanId|ticker` before the stat cards, verdict n's, and calibration-banner count are computed (on a mixed kept/dismissed dupe, **kept wins** — if it was kept under either detector the exposure was real). When any dupes were removed, a footnote under the stat cards says so ("N duplicate rows … counted once in the stats above"). The **per-scan tables are NOT de-duped** — each detector's row still shows, which is what the Phase 6 calibration's per-detector view needs.
- **Real-trades recap**: closed-trade summary from `analyzerTrades` (count, profitable, avg vs SPY, thesis-right tally) with a link to the Trades page.
- **Honest-limits footer**: grades assume a no-judgment robot entering every candidate at the next open.
- **No new Firestore collections** — reads `analyzerScans` + `analyzerTrades` (both already backed up).
- **Detector-agnostic labels (Stage 2.3)**: the per-scan table's Detector column maps `dipA`→Dip, `springD`→Spring, `driftB`→Drift (a prior binary dip/spring label mislabeled drift candidates as "Spring").
- **Calibration-progress banner (ranking-plan follow-up)**: a top-of-page banner (`_asbCalibrationBanner`) shows scans run + **{graded} of 30 graded candidates toward calibration** (the Phase 6 gate = 30+ non-pending candidates), or a green "enough to calibrate!" state at ≥30. Total scan count uses the Firestore `count()` aggregation when the SDK supports it, else the loaded length (shown as "25+" when it hits the `ASB_MAX_SCANS` display cap). A **📋 Calibration prompt** button (`_asbCopyCalibrationPrompt`) copies the verbatim Phase-6 build prompt (`AS_CALIBRATION_PROMPT`) to the clipboard — async Clipboard API with a legacy `execCommand` fallback, never a blocking `alert` (button flashes "✓ Copied!" / "⚠️ Copy failed").
- **Per-scan accordions + delete (ranking-plan follow-up)**: each scan's section is a **collapsed-by-default** `.detail-acc` accordion (header = "Scan {date} · {N} candidates · {status}", body = the candidate table) — the page grows as scans accumulate, so they start collapsed and expand on click (`toggleDetailAcc`). Each header carries a **🗑 Delete** button (`_asbDeleteScan(scanId, date)`): a confirmed, permanent `analyzerScans` doc delete (with `event.stopPropagation()` so it doesn't also toggle the accordion), re-rendering the board on success. Purpose: remove test/junk scans so they don't pollute the future calibration diagnostic (which reads `analyzerScans`). The overall stat cards still aggregate all loaded scans; deletion is the ONE mutating action on this otherwise recompute-only page.
- **Verified**: synthetic 2026-04-01 scan graded exactly against hand-computed candles (FLEX kept: entry $65.86 → +109.3%/+146.1%, hit; EA dismissed: −1.2%/+1.0%, miss; SPY +13.9%); judgment line rendered; today's scan correctly all-pending ("day 0 of 60"); grades recompute cleanly after reload.

---

## Part 8g: Bucket List

**JS files**: `js/bucketlist.js`, `js/bucketlist-import.js`, `js/bucketlist-links.js` · **Plan document**: `saveplacesPlan.md`

A wish list of places and experiences to visit someday: towns, countries, trails, waterfalls, bars, seasonal sights, events. It is separate from **Places** (Part 9), which holds venues already visited via check-ins. Reached from the **Bucket List** tile (🗺️) on the Life landing page (`data-tile-id="bucketlist"`, so it takes part in tile reordering).

**Build status**: All five phases complete — manual list and filters, country → region → city browsing with a clustered map and "Good now", screenshot import, journal/trip/calendar/QuickLog integrations, and the phone share target (see Part 1 → Share Target). See the plan document.

**Firestore**: `bucketList` — `name`, `kind` (country/region/town/park/trail/waterfall/scenic/bar/restaurant/event/other), `why`, `notes`, `tags[]` (lowercase), `geo` {`country`, `countryCode`, `region`, `city`, `venue`, `address`, `lat`, `lng`, `precision` (country/region/city/exact), `approxLat`/`approxLng` (cached map position geocoded from the city/region/country text — only when there are no exact `lat`/`lng`), `approxFailed`}, `timing` {`type` (none/months/date/range), `months[]` (1-12), `season`, `startDate`, `endDate`, `yearly`, `label`}, `website`, `links[]` ({url, label}), `status` (want/planned/visited/dismissed), `priority` (1 high / 2 medium / 3 low), `visitedDate`, `visitedJournalId` (the journal entry that logged the visit), `trips[]` ({projectId, title, projectLocationId} — Life Projects trips it was added to; older entries may lack projectLocationId), `plannedByTrip` (true when the Planned status was set automatically by Add to trip, so leaving the trip can undo it; cleared by any manual status change), `source` ('manual' / 'llm-image' / 'llm-text' / 'json-paste' / 'quicklog'), `importNote` (imported items only: the model's confidence and the text it saw), `createdAt`, `updatedAt`. Photos and facts use the shared collections with `targetType: 'bucketItem'`; a screenshot imported for several items is stored once on the first item with `alsoTargetIds[]` listing the others (see Import). Included in Backup (`BACKUP_DATA_COLLECTIONS`, storage breakdown) and Global Search.

**Routes**: `#bucketlist` (list), `#bucketitem/{id}` (detail). Both are Life-context pages.

**List page**: search box (matches name, why, notes, tags, location, timing text) plus filter dropdowns — Status (default **Want + Planned**; also Want, Planned, Visited, Dismissed, All), Type, Priority, Month (any month, **Good now**, or a specific month), Tag (built from the tags in use; hidden when there are none), and Sort (Priority, Newest, Name, **Nearest to me**). Filters and the drill-down position are remembered while the app stays open. **Nearest to me** asks the browser for the user's position once per selection (`_blRequestHere`; a denied/failed request shows a message and keeps the usual order), measures straight-line miles to each item's pin (`_blMiles`, exact or approximate pin), sorts nearest first (items without a pin last), shows the distance on each line ("Amicalola Falls · Dawsonville · 57 mi"; under 0.1 mi reads "under 0.1 mi"), and reveals a **Within** filter (any / 25 / 50 / 100 / 250 miles; items with no pin are excluded when a limit is set). Items without a pin yet are looked up in the background (`blEnsurePins`, status line under the filters) and the list redraws as they are placed. A **🌿 Good now** button in the header toggles the Month filter between "Good now" and "Any month".

**Where browser (stacking)**: a bar under the filters drills **country → region → city**. At the top it shows a chip per country with an item count; tapping one narrows the list/map to that country and shows its regions, then cities. A crumb trail (All places › Ireland › Leinster) backs out to any level. Counts respect the other filters (status, type, priority, month, text). Grouping is case/whitespace-insensitive (`_blNorm`), and on save the country/region/city take the spelling already used by an existing item (`_blCanonPlace`), so "ireland" and "Ireland" never split. Items missing a level (e.g. a country-only item) still appear in the list for that country but have no chip at the lower levels. The bar is hidden when no item has a country.

**Good now** (`_blGoodNow`): matches items that are good sometime in the next 60 days — month-based items whose months fall in the window; one-off dates/ranges that overlap it; yearly dated items re-projected onto last/this/next year (handles ranges that wrap New Year, e.g. Nov 28 – Jan 1). Each item is a **single clickable line** (`_blRenderCard`): the name followed by its most specific place — city, else state/region, else country (omitted when it just repeats the name, e.g. a country item named after itself). There is no Edit button and no badges on the list; tapping the line opens the item page (`#bucketitem/{id}`), where the status, priority, Expired badge, timing, why/notes, and the **Edit** button live. The Month filter matches month-based items directly and dated items by the months their date/range covers.

**Expiry**: a one-off (non-yearly) date or range whose end is in the past shows an **Expired** badge but stays in the list until dismissed (decision recorded in the plan). Month-based and yearly items never expire.

**Add/Edit modal** (`#blModal`): name, type, priority, status (a **Visited on** date appears for Visited and defaults to today), **Where** (OpenStreetMap search via Nominatim, reusing the 1 req/sec guard from `places.js`, fills country / state / city / specific place / address / coordinates; every field is also editable by hand; the county is deliberately not used as the city). Picking a result also **chooses the Type** (`_blAutoPickKind`): first instantly from OpenStreetMap's own tags (`_blKindFromOsm` — addresstype country/region/town, waterfall, park/lake/nature, trail, bar, restaurant, and viewpoint/peak/memorial/monument/attraction → Scenic Spot), then refined by the configured AI (`_blSuggestKindLlm`): a short system message ("reply with exactly one category key") and a user message with the shared category guide and tie-break rules (`blKindGuide`), the place name, full address and OSM tag/addresstype, ending with the list of allowed words. The reply is used if it is exactly a key, otherwise the first category word in it (anything outside the list is ignored, as is a missing/failed AI). The Type is only set automatically while it is still the default **Other** or was set by the search itself; a Type the user picked by hand, or that an existing item already has, is never overwritten, and a slow AI answer is discarded if the user has moved on (`_blKindTouched` / `_blKindAuto` / `_blKindToken`). Region comes from OSM's state/region/province, falling back to the county only where there is no state level (Ireland → "County Dublin"), matching the AI naming rule. A result counts as a town/region/country (name goes in City) only when OSM's `addresstype` says so — a national park or memorial filed under an administrative boundary is treated as a specific place (name goes in Specific place), **When** (None / Month(s) or season / One date / Date range; season buttons tick months; "repeats every year" for dated items; free-text timing note), why, notes, comma-separated tags, website, and any number of extra links (scheme added automatically if missing). `geo.precision` is derived on save from which fields are filled. **Near-duplicates**: when adding (not editing), `blFindSimilar` compares the name with every item after dropping punctuation and generic words (`BL_NAME_FILLER`: the, of, state, national, park, memorial, historic, site, recreation, area, preserve, monument, visitor, center…) — a match is an identical result or one name contained in the other (shorter side at least 5 characters, whole words) — and requires country/region/city not to contradict; a match asks "…is already on your Bucket List and looks like the same place. Save this one anyway?". After saving, a map pin is looked up in the background (`blLocateSoon`, refreshes the item page if it is open). Delete is permanent and also removes the item's photos and facts — except a screenshot shared with other items from the same import, which moves to the next item (`targetId` ← first of `alsoTargetIds`) instead of being deleted; the item is also removed from other screenshots' `alsoTargetIds` (Dismiss is the non-destructive alternative).

**Map view**: a **List / Map** toggle (next to the item count) switches the page to a Leaflet map using the **Leaflet.markercluster** plugin (unpkg CDN, loaded in `index.html`; like other maps it needs a connection, so it isn't available in Go Offline mode). Nearby pins merge into a numbered circle; tapping a circle zooms in and splits it into smaller circles, down to individual pins; tapping a pin opens a popup (name linking to the detail page, location, timing). The map shows exactly the items the list would — all filters and the drill-down apply — and fits to the visible pins. Pin position (`_blPoint`): exact `geo.lat/lng` if present, else the cached approximate point (drawn slightly faded and labeled "Approximate pin" in its popup). Items with a city/region/country but no pin are geocoded through Nominatim right after they are saved (`blLocateSoon`, from the Add form, the screenshot import and QuickLog) and, for older items, the first time the map is opened (`_blLocateMissing` → shared `blEnsurePins`/`blGeocodeItem`, 1 request/second, status line "Locating items on the map… (n of m)"), and the result is saved on the item as `geo.approxLat/approxLng` so each item is looked up once; a definite "no result" is remembered as `geo.approxFailed`. Editing an item keeps the cached point when its text location is unchanged and clears it when the location changes. The lookup tries the specific place first (the venue, or the item's own name for a trail/waterfall/bar/etc. when a city or region is known), then "name, country", then just city/region/country, and stops at the first hit. Items that still can't be pinned (no location text, or lookup failed) are listed under the map as "Not on the map".

**Import from screenshot** (`js/bucketlist-import.js`, **📷 Import** button in the list header → `#blImportModal`): turns a screenshot of a reel/post/article into bucket list items.
1. **Stage input**: **Paste** (clipboard button, or Ctrl+V anywhere in the modal), **Gallery** (multiple files) or **Camera**; up to 6 images, shown as removable thumbnails. Images are compressed for the LLM at up to 1400px / ~450KB base64 (larger than stored photos, because reel overlay text is small). An optional **caption/hint** box takes pasted captions, hashtags or a note like "this is in Ireland". **Links typed or pasted into that box are kept**: `_blimpCollectLinks()` gathers every http(s) URL in the box (trailing punctuation trimmed, duplicates ignored) plus any link from the phone share sheet, and each saved item gets them in `links[]` (labels "Shared link" for the share-sheet one, "Link" for pasted ones); the review screen lists them ("Links saved with each item"). The AI never sees the URLs (it can't open them) — they are stripped from the text sent to it — so a link with no screenshot or other text just produces a message asking for a screenshot or the caption text, and the link is kept if either is added. **Copy prompt** keeps the URLs in the prompt text, since some chat apps can open links.
2. **Read with AI**: `_blimpBuildPromptParts` builds a **system message** (all instructions) and a **user message** (the user's caption/hint text, or a one-line request when there is none, plus the images as `image_url` parts), sent through `blCallLlm` (in `bucketlist.js`) to the configured LLM (`settings/llm`, loaded by `blLoadLlm`). The import asks for **JSON mode** (`response_format: {type: 'json_object'}`); if the model rejects that with HTTP 400 the call is retried once without it. No token-limit parameter is sent. The system message includes today's date and the user's `cityState` (from `settings/main`). If no LLM is configured the status line says so and points at the JSON path. Text-only input (no image) is allowed and recorded as source `llm-text`.
3. **Response contract**: one JSON object `{items:[{name, kind, country, region, city, venue, lat, lng, timing{type,months[],startDate,endDate,yearly,label}, why, notes, website, tags[], confidence (high/medium/low), evidence}], unreadable, message}`. The system message is organised in sections: **Output** (the schema), **Reading the images** (several images may be one post — merge, never repeat a place; use on-screen text, caption, the location tag under the account name, landmarks and comments that name or correct the location; ignore handles, like counts, Follow/Sponsored, music credits and non-place hashtags; majority of commenters wins, with lower confidence; the user's typed text overrides unclear image text), **What counts as an item** (one per distinct named/identifiable place or event, never invented; `venue` only when the name isn't the site, e.g. an event held at a park), **Kind** (the shared category guide, below), **Location** (the shared place-naming rules, below; lat/lng only when coordinates are shown), **Timing** (seasons as they apply at that place — New England fall color [9,10] vs the Smokies [10,11], reversed seasons in the southern hemisphere; dated events use the next upcoming occurrence and `yearly` for annual ones; no made-up best time except a widely known peak such as Kyoto cherry blossoms), **Other fields** (why, notes, websites only if visible, 1-4 lowercase tags, confidence high = clearly named / medium = general knowledge or partial text / low = blurry, ambiguous or scenery only, evidence), and a worked **example** reply (`BL_IMPORT_EXAMPLE`, marked illustrative). **Copy prompt** copies the system and user text as one block (`_blimpBuildPrompt`), keeping any links in it.

**Shared prompt pieces** (`bucketlist.js`, used by the import, the Type picker and QuickLog so every AI call gets the same definitions): each `BL_KINDS` entry has a `hint` (e.g. scenic = "a single sight: landmark, monument, memorial, viewpoint, mountain, cave, beach, castle, museum"); `blKindGuide()` lists `key: hint` for every kind plus tie-break rules (`BL_KIND_RULES`: most specific kind wins — waterfall over trail, trail over park; a landmark/monument/memorial is scenic even inside a park, the park itself is park; something that happens at a time is event with the place in venue; a whole town/region/country is town/region/country). `blPlaceRules()` defines names to match what the OpenStreetMap search fills in: country = common English map name ("United States", "United Kingdom"; not USA/UK), region = the main division below the country written out (US state, Canadian province, Australian state, Italian region, UK nation; where there is no such level, e.g. Ireland, the county as "County Kerry"), city = the town, or for a natural site the nearest town visitors go through; well-known places may be filled from general knowledge, obscure ones only from what is shown. The parser (`_blimpParseResponse`) strips code fences, tolerates chatter around the JSON, and accepts a bare array. Each item is cleaned by `_blimpNormalizeItem`: unknown `kind` becomes "other", months outside 1-12 and malformed/impossible dates are dropped, coordinates must be a valid pair, websites that aren't URLs are dropped, tags are lowercased and de-duplicated, and an item without a name is discarded.
4. **Review screen (always shown; nothing is saved automatically)**: an editable card per item (name, type, country, state/region, city, why) with a confidence badge, an **Add** checkbox, and read-only lines for timing, notes, website, tags and the "seen in image" evidence (timing is edited after saving through the normal Edit form). **Low-confidence items, items already on the list (same name, case-insensitive) and repeats within the same import start unticked** and carry a badge. A **Keep the screenshot(s) as photos on each saved item** checkbox (on by default) attaches the staged images (stored-photo compression, caption "Imported screenshot") to every saved item. A collapsible **Show the raw AI response** helps tune the prompt.
5. **Save** (`_blimpSaveSelected`): one `bucketList` document per ticked card (status Want, priority Medium, `source`, `importNote`), country/region/city spelling matched to existing items (`_blCanonPlace`), then the list reloads. No coordinates are required: map pins are located later by the map view (see above).
**Paste JSON path** (works without an LLM key): **Copy prompt** puts the same prompt on the clipboard (if clipboard access is blocked the prompt is shown in a box to copy by hand); the user runs it with the screenshot in any chat app, pastes the JSON reply under **Paste JSON**, and **Review this JSON** goes to the same review screen (source `json-paste`; any staged images are still attached if that option is ticked).

**Import details**:
- **Tall screenshots** (`_blimpPrepareForAi`): an image taller than about 1.3 phone screens (height > 1.3 × 1.8 × width) is cut into overlapping slices (each 1.8 × width tall, 10% overlap, at most 8 per image), and each slice is compressed separately for the AI (up to 1400px / ~450KB), so a long scrolling capture of comments stays readable instead of shrinking to a narrow strip. The thumbnail shows an "N parts" badge. At most 16 image parts are sent in one call (`BL_IMPORT_MAX_PARTS`). The stored photo is still the whole original screenshot.
- **Grok**: when the provider is Grok, images are attached and the user hasn't typed their own model name, the call uses xAI's vision model (`BL_GROK_VISION_MODEL` = `grok-2-vision-1212`, the same model the prescription scanner uses), because the default `grok-3` can't read images.
- **Review cards** have a collapsible **More details** section (`_blimpMoreDetailsHtml` / `_blimpReadMoreDetails`): Best time (none / months / one date / range, with a month grid, start/end dates, "repeats every year" and a timing note), notes, tags and website, pre-filled from the AI and cleaned on save with the same rules as AI output.
- **Duplicates** on the review screen use `blFindSimilar` (near-match on name, places not contradicting): "Looks like 'Amicalola Falls' (Dawsonville), already on your list"; repeats within one import compare `_blNameKey`. Both start unticked.
- **Screenshot stored once**: with "Keep the screenshot(s)" ticked, each screenshot becomes ONE photo on the first saved item, with `alsoTargetIds` = the other saved items (previously a full copy per item). The other items show it under Photos as "Screenshot shared with other places from the same import" (`_blLoadSharedPhotos`, tap to enlarge).
- Each saved item gets its map pin in the background (`blLocateSoon`).

**Integrations** (`js/bucketlist-links.js`; buttons on the detail page after the status buttons):
- **📓 Log visit in journal** (`blLogVisitInJournal`): opens a new journal entry pre-filled with "Visited {name} ({location})." (dated the item's visited date if it has one, else today). With **exact coordinates** it opens as a **check-in** (`openCheckInForm`; saving creates a `places` record, category = the item's type, and the entry is flagged `isCheckin`); without them it is a plain entry. The item is tied to the entry through `window._journalSourceBucketId`, a hook added to `journal.js` alongside `_journalSourceVisitId`: on the **first save of a new entry** `saveJournalEntry()` stores `sourceBucketId` on the entry and sets the item to `status: 'visited'`, `visitedDate` = the entry's date and `visitedJournalId` = the entry id, and Save/Cancel return to the item (`#bucketitem/{id}`). Cancelling the form changes nothing. Once linked the button reads **📓 View journal entry** and opens that entry for editing; if the entry was deleted the stale link is cleared and a fresh entry starts. The plain **Mark Visited** button is unchanged and stays one-tap (no journal entry).
- **🧳 Add to trip** (`blOpenTripModal` → `#blTripModal`): lists active (non-archived) **Vacation** projects from `lifeProjects` (trips the item is already in are disabled). Adding writes what the Life Projects Locations form writes (a global `locations` doc + a `lifeProjects/{id}/projectLocations` link doc: name, address from the item, website, notes = why + best time + notes + "(From your Bucket List)", and **only exact** coordinates — approximate pins are not copied because they would skew drive-time calculations; the trip's Get lat/lng button can fill them in). A same-named location already in that trip blocks the add. The item gets `trips[]` (shown as a Trips row linking to each trip) and moves from Want to **Planned**.
- **📅 Add to calendar** (`blOpenCalendarModal` → `#blCalModal`): creates a **Life Calendar** event (`lifeEvents`, same shape as the QuickLog reminder: `title`, `description`, `location`, `startDate`, `endDate`, `status: 'upcoming'`, `reminders` of 1 day + 5 minutes before; synced to Google Calendar when connected). `_blNextWindow` finds the next occurrence of the item's timing: for a **dated** item you can put **the event itself** on the calendar (yearly items use the next occurrence; a one-off date in the past has nothing to add) or **a reminder** before it starts; for a **month-based** item it creates a reminder before the next time the good season begins (the start of the next run of months; year-round items start now). Reminder lead is 1 week / 2 weeks / 1 month / 2 months (default 2 weeks), shown as a preview date and never earlier than today; reminders are titled "Plan: {name} is coming up". Items with no timing show a message to set **When** first.
- **Add to trip details**: `blAddToTripCore` (shared by the dialog and the trip page) records `projectLocationId` in `trips[]` and sets `plannedByTrip: true` when it moves the item from Want to Planned. **Trip cleanup** (`_blReconcileTrips`, run when the item page opens): any trip whose project was deleted, or whose linked location was unlinked/deleted on the trip page (checked by `projectLocationId`, or by name for older links), is dropped from `trips[]`; if that leaves no trips and the item is still Planned with `plannedByTrip`, it goes back to Want. A Planned status the user set by hand is never changed.
- **🧭 Bucket List Nearby on the trip page** (`blLoadTripNearby`, Life Projects accordion `bucketNearby`, planning mode, just under Locations): Want/Planned items within 100 miles (`BL_TRIP_NEARBY_MILES`) of any of the trip's locations that have coordinates, nearest first, each showing distance and which location it is near (plus its best time), with a one-tap **+ Add** (adds it to the trip's Locations, then refreshes the Locations section) or "✓ In this trip". Items without a pin are located first. With no located trip locations it explains how to add one.
- **Check-in nudge** (`blCheckinNudge`, called from `saveJournalEntry()` after a new check-in that wasn't started from a Bucket List item): if a Want/Planned item's pin is within 0.5 mile (`BL_CHECKIN_RADIUS_MILES`) of the check-in's coordinates — town/region/country items excluded because their pin is only a center point — a confirm offers to mark the nearest one Visited (visited date = the entry's date, linked to the entry unless it already has a journal link).
- **Life page "Bucket List — coming up"** (`blRenderLifeComingUp`, `#lifeBucketSection` under the Coming Up section, called from the `#life` route): Want/Planned items that are **in season now** (month-based, current month included; year-round items skipped), **happening now** (dated window covers today), or whose season/dates **start within 30 days**, soonest first, up to 8 (a "See all" link opens the list with Good now when there are more). Each row links to the item and shows its place and timing. Hidden when empty.
- **🔎 Google** (`blOpenGoogle`): opens Google **AI Mode** (`https://www.google.com/search?udm=50&q=…`) in a new tab with a short question already typed in ("Tell me about {name} in {place}: what it is, why people visit, the best time to go (I was thinking {timing}), how long to spend there, costs or tickets, tips, and what else is nearby."), and copies the question to the clipboard too. Where AI Mode isn't available Google shows ordinary results for the same question.
- **🤖 Ask AI about it** (`blOpenAskAi` → `#blAskModal`): builds a complete prompt (`blBuildAskPrompt`) — everything saved about the item (name, type, location, address, coordinates, best-time note, why, notes, tags, website, saved links, the item's Facts, status/visited date, priority, trips), the user's home (`settings/main.cityState`) and today's date — followed by a list of what to cover (what it is; best time, and whether the user's note is right — only asked when there is a note; getting there from home; costs and booking; how long and a half/full-day plan; practical tips; things nearby; where to stay and eat; what to double-check) and an instruction to say when unsure instead of guessing prices/hours/dates. The dialog shows the prompt with **Copy**, **Open in ChatGPT** (`chatgpt.com/?q=`), **Open in Claude** (`claude.ai/new?q=`) and **Open in Google AI Mode**; the open buttons also copy it.
- **QuickLog (SecondBrain)** — see the SecondBrain action table: `ADD_BUCKET_ITEM` and `QUERY_BUCKET_LIST`. `bucketListShowFiltered(q)` (in `bucketlist-links.js`) opens the list with filters applied: status (default Want + Planned), type, month (1-12 or "now"), free-text, and country/region/city using the list's own spelling (`_blCanonPlace`); a region or city given without a country becomes a text search because the drill-down needs a country first.

**Detail page**: quick-action buttons (Mark Visited — stamps today's date, Mark Planned, Dismiss, Back to Want, plus the integration buttons above), an info table (including a Trips row), a Leaflet map when there is a pin (exact coordinates, or the approximate point if the map view has already located it; zoomed out for approximate ones) plus an Open in Maps link for exact coordinates, Facts, and Photos (camera, gallery, paste) plus any shared import screenshot. Breadcrumb: Bucket List › name.

---

## Part 8h: Web Links

A catch-all list of saved web links — recipes, things to buy, woodworking builds, anything. Same idea as Fitness → Workout Links (Part 8e) but with **one category per link** and **no "Did it" / done tracking**. Code: `js/web-links.js` (reuses the Workout Links helpers and `wl-*` styles from `js/workout-links.js`).

### Life Page Tile
**Web Links** (🌐, cyan), placed after Bucket List on the Life page (`data-tile-id="web-links"`, so it can be dragged like the other tiles).

### Routes
`#web-links` (list), `#web-link/new` and `#web-link/:id` (add / edit), `#web-link-manage` (categories & tags). Breadcrumb Life › Web Links (› Add Link / Edit Link / Categories & tags). All are Life-context pages.

### List (`#web-links`)
- Header buttons **🏷️ Categories & tags** and **+ Add Link**.
- **Search box** — matches words in the name, description, or URL.
- **Category row** — chips **All**, one per category in use ("Cooking (4)"), and **No category (n)**. Pick one at a time; tapping the picked chip again clears it.
- **Tags row** — same as Workout Links: **All**, a chip per tag, **No tags (n)**; two or more picked shows an **Any / All** switch; No tags stands alone.
- Search, category and tags all work together. A count shows "n of N links".
- **Favorites (★) always sort first**; under them a sort menu: **Newest added** (default), **Oldest added**, **Name A–Z**, **Category** (A–Z, no-category last, then name). Filters are kept while moving around the app (not saved across reloads).
- **Card** — the link's **picture** in an 80px square (or the site icon when there is none: ▶️ YouTube, 📸 Instagram, 🎵 TikTok, 📘 Facebook, 🔗 other), tap-to-toggle ☆/★, name, left-aligned category badge and site, description, tag chips, **Open ↗** (new tab) and **Edit**.

### Add / Edit (`#web-link/new`, `#web-link/:id`)
**Link** (required; `https://` added if left off) with **📋 Paste**, **Name** (required), **Category** dropdown — **(No category)**, every category in use, and **+ New category…** (shows a text box; a typed name that matches an existing category in any case uses the existing spelling), **Description**, **Tags** (type + Add / Enter, commas for several, tap **+ tag** suggestions, ✕ to remove; lowercased), **★ Favorite**, and a **Picture** box between Category and Description — same as Workout Links: Gallery / Camera / Paste → crop tool → small JPEG in `thumb`, ✂ Crop / ✕ Remove. Save / Cancel / Delete (edit only). A new link starts in the category the list is currently filtered to.

### Categories & tags (`#web-link-manage`)
Two lists — **Categories** and **Tags** — each with its link count, **Rename** (rewrites it on every link; renaming onto an existing name merges them) and **Delete** (a deleted category leaves its links with no category; a deleted tag is removed from every link; links stay). There is no separate collection for either: the lists are whatever is in use on some link, so a new category or tag appears as soon as a link with it is saved.

### Phone share sheet
Sharing a link to Bishop shows the "Save this link to…" chooser with **🌐 Web Links** (first), **🔗 Workout Links**, and **🌎 Bucket List** (see Part 1 → Share Target). Web Links opens `#web-link/new` pre-filled (`webStartSharedLink`).

### Data Model
`webLinks` (per-user `userCol`, in the backup list): `name`, `url`, `description`, `category` (`''` = none), `tags[]` (lowercase), `favorite`, `thumb` (small JPEG data URL or ''), `createdAt`. Moving a link between Web Links and Workout Links is parked in `FutureEnhancements.md`.

---

## Part 8i: Timeline

A timeline of my life — schools, jobs, homes, trips, games, races — captured as **what / when / where / who**. Dates can be fuzzy, so a date is picked with a *precision* instead of being forced to a day. **Memories** (Thoughts → Memories) are merged into the list read-only. Code: `js/timeline.js`.

### Life Page Tile
**Timeline** (⏳, amber), after Web Links on the Life page (`data-tile-id="timeline"`, draggable like the other tiles).

### Routes
`#timeline` (list), `#timeline-event/new` and `#timeline-event/:id` (add / edit). Breadcrumb Life › Timeline (› Add Event / Edit Event). Life-context pages.

### List (`#timeline`)
- Header button **+ Add Event**.
- **Search box** — title, place, address, people text, notes, a memory's date text and date note.
- **Order menu** — Oldest first (default) / Newest first. Filters are kept while moving around the app (not across reloads).
- **Category chips** — **All**, the starter categories (always shown) and any in use, each with a count, plus **Memories (n)**. One at a time; tap the picked chip again to clear.
- **View** radio buttons (below the category chips): **Cards** (default, the layout below) or **List**; the choice is remembered on this device (`localStorage bishopTimelineView`). **List** is one table — **Date · Age · Description · Place · Notes** — sorted and filtered like the cards, with a **decade** header row between groups and a **No date** group at the end. Date is the same text as the card without the age; Age is just the number ("30" or "29–30"; blank with no birthday); Place is the place name plus "City, ST"; Notes is the event's notes (a memory shows its date note) cut off with an ellipsis. Memories show a 📖 before the description. The whole row is clickable (and Enter works on a focused row): events open `#timeline-event/:id`, memories `#memory-edit/:id`. The table scrolls sideways on narrow screens.
- Cards view: rows are grouped under **decade** headers (1980s) then **year** headers, sorted by `sortDate` (the earliest possible date). Memories with no date go in a **No date** group at the end.
- **Event card** (whole card opens the edit page): category badge (left), the date text (`~` prefix when approximate; abbreviated months, e.g. "Oct 31, 1998") followed by **my age** in parentheses — "(30 years old)"; a fuzzy date that could be two ages shows "(29–30 years old)"; nothing shows before I was born, and Memory rows show the date and age the same way (from their own picked date) — title, 📍 place · street · "City, ST", 👥 who (linked `@Name`s are teal underlined links to `#contact/:id`), notes.
- **Memory card** (teal left edge, "📖 Memory" badge): the memory's date (with age, like events), its date note if any, title, 📍 location. Tapping opens `#memory-edit/:id`. Memories are never edited from Timeline and are not duplicated into `timelineEvents`.

### Add / Edit (`#timeline-event/new`, `#timeline-event/:id`)
- **What** (required).
- **Category** — starter list (School, Work, Home, Trip, Sports, Race, Other) + any in use + **+ New category…** (a typed name matching an existing one in any case reuses its spelling). A new event starts in the category the list is filtered to.
- **When — how sure are you?** (the date picker lives in `js/fuzzydate.js` and is shared with Memories — see Memories › When) A precision menu decides which boxes show: (new events start on Exact day) **Exact day** (one box: type 1/2/1968 or 1/2/68; a two-digit year up to this year's means 20xx, later means 19xx; the box rewrites it with the full year when you leave it), **Month** (month, year), **Season** (season, year), **Year**, **Decade** (Whole / Early / Mid / Late + decade such as 1980), **Range (not sure)** (from year, to year). **~ About** checkbox marks it approximate. The display text ("Fall 1988", "Early 1980s", "1981–1983") is generated, never typed, and nothing invents a day that was not entered.
- **Lasted a while** checkbox (hidden for Range; off for a new event, so a single date is the default; on when editing an event that has an end) — reveals **Ended**: month (optional) + year, or **Still going** (shows "Present"). Unchecking it clears the end. For schools, jobs, homes.
- **Place** (optional) — links ONE of my saved places (`js/placepicker.js`, same picker as Memories, single mode): search my places + Foursquare, or **➕ Add “text” as a new place**; the chosen place shows as a chip (name opens the place; × removes it). Picking one fills **Where** when it is empty. Saved as `placeId` + `placeLinkName` (name when linked). The list card's place name becomes a link to the place. On someone else's shared timeline the picker is read-only and the link is not clickable (those are the owner's places).
- **Where** — free text; **Add an address** expander (street, city, state, zip — all optional, city + state alone is fine).
- **Who** — free text. Plain names stay text. `@` lists contacts flagged "Include in quick mentions", `@@` searches all contacts (same behaviour as the Journal). Picking one inserts `@FirstName` (or nickname) and links the contact. A link is kept only while its `@Name` is still in the text.
- **Notes**, Save / Cancel / Delete (edit only).

### My age
Age comes from the **Me** contact's Birthday important date (`peopleImportantDates` on the `isMe` person, label matching birthday / bday / birthdate, with a year). It is the age at the earliest possible date through the latest possible date of the event's When (a year is Jan 1–Dec 31, "Early 1980s" is 1980–1983, a range is from-year to to-year); when both ends give the same age it shows one number. Without a birthday on the Me contact, no age is shown. For events with an end, the age is at the start.

### Sort date
`sortDate` (YYYY-MM-DD) is the earliest possible date: exact day as entered; month → day 1; season → Spring 3/1, Summer 6/1, Fall 9/1, Winter 12/1; year → 1/1; decade → decade start, + 4 years for Mid, + 7 for Late; range → from-year 1/1.

### Sharing the whole Timeline (`js/sharetimeline.js`)
- The owner can share the **entire** timeline (never single events) with groups, View only / Can edit — same Shared Spaces engine and dialog as the Yard / all memories. Header button **Share…** (becomes **Sharing…** once shared; owner only). Purpose: someone else enters events for me; when I **Stop sharing**, every event — including the ones they added — moves back to my private timeline and I own it all.
- Share = `shares/{id}` with `kind: 'timeline'`, events in `shares/{id}/timelineEvents/{sameId}`. Sharing: backup JSON downloads → share created → events copied with the same ids (stamped `createdBy/updatedBy`) → counts checked → private copies deleted; any failure rolls back. Stop sharing is the reverse (backup, copy back, check, delete share). No Firestore rules change (the generic `shares/{id}/{collection}` rules cover it).
- `timeline.js` reads/writes through `tlCol()` (my private events, or my share's, or a share that was shared with me), after `await tlReady()`. While my timeline is shared, new events I add go into the share. `tlStamp()` adds the who/when stamps (`shStamp`) for events in a share; with Settings → Sharing → **Show who added/modified** on, cards show "Added by … / Changed by …".
- **Switcher**: if someone shared their timeline with me, a dropdown in the header picks **My timeline** or **Name's timeline (can edit / view only)**; the pick is remembered per device (`bishopTimelineChoice`).
- **Someone else's timeline**: Memory rows show only for memories **that owner shared with me** (all-memories or single-memory shares, via `mmSharedWithMe`; anything not shared with me stays hidden), and ages are the **owner's** age (their birthday is kept on the share document as `birthday{year,month,day}`, copied from the owner's Me contact when sharing and re-synced each time the owner opens their timeline; none shows until the owner has opened it once after this feature, or if they have no birthday); the Who box is plain text (my contacts are not linked in, `@` finds nothing; contact links already on an event are kept when edited, shown as plain text). **View only** hides **+ Add Event**, and the event page is read-only (boxes locked, no Save/Delete, **Back**). Editors can add, change and delete events; only the owner shares or stops sharing.
- **Memories are a separate share** and never go into the timeline share. My own timeline shows them; a recipient sees them on my timeline only if I also shared those memories with them (so the two audiences can differ). Stopping either share just removes those rows for them.
- **Backup**: the Data backup gets a `sharedTimeline` key (`tlsBackupShared`); restore puts it back as private events unless the timeline is shared at that moment (`tlsRestoreShared`).

### Data Model
`timelineEvents` (per-user `userCol`, or inside the share while shared; in the backup list and storage breakdown): `title`, `category`, `notes`, `precision`, `when{year,month,day,season,decade,part,toYear}`, `approx`, `endYear`, `endMonth`, `ongoing`, `sortDate`, `placeName`, `placeId`, `placeLinkName`, `address{street,city,state,zip}`, `whoText`, `personIds[]`, `createdAt`. Memories are read from the existing `memories` collection (`title`, `dateText`, `dateNote`, `precision`/`when`/`approx`/`endYear`/`endMonth`/`ongoing`, `sortDate`, `location`).

---

## Part 9: Places & Check-In

**JS file**: `js/places.js`

Tracks real-world places the user visits. Places tie together journal check-ins, activities, and a searchable location history. Uses the **Foursquare Places API** (new API: `places-api.foursquare.com`) for nearby discovery and text search via a **Cloudflare Worker proxy** (required to bypass CORS restrictions — configured in Settings → General Settings → Places). A Foursquare Service API Key is required, stored in `userCol('settings').doc('places').workerUrl`. Nominatim (OpenStreetMap) is retained only for reverse geocoding (lat/lng → address).

### Places List (`#places`)
- Shows all saved places as cards (name, address/city, category)
- Soft-delete: `status: 0` hides a place from the list without removing Firestore data
- "+ New Place" button opens the add-place modal
- **Share all… / Sharing all…** button (owner) next to **+ Add** — see *Sharing all places* below. A **Shared with me** block (above **My places**) lists places other people shared with me, each marked "👥 Name · Can edit / View only", with a **+ New place in Name's places** button when I can edit. Search filters both lists.

### Sharing all places (`js/shareplaces.js`)
- The owner shares the **whole** places list with groups (View only / Can edit) so someone else can add and correct places for me. Same Shared Spaces engine and dialog as "all memories": `shares/{id}` with `kind: 'allPlaces'`, places in `shares/{id}/places/{sameId}`. Sharing: backup JSON downloads → share created → places copied with the same ids (stamped `createdBy/updatedBy`) → count checked → private copies deleted; any failure rolls back. **Stop sharing** is the reverse: every place, including ones editors added or changed, returns to the private `places` collection. No Firestore rules change (the generic `shares/{id}/{collection}` rules cover it).
- Code reads and writes places through `placeCol()` instead of `userCol('places')` (places.js, journal.js, activities.js, trips.js, search.js), like `memCol`: queries merge my private places and my own share; a single place goes to wherever it lives (index from `plLoad`, probing shares by id otherwise); new places go into my share while it exists. Place ids never change, so journal check-ins (`placeIds`), trips and activities keep working.
- **Not shared**: a place's facts, photos, activities and the journal entries that mention it stay in the owner's private data. On **someone else's place** the detail page shows only name / category / address / coordinates / map plus "👥 Shared by Name · Can edit / View only" (Facts, Photos, Journal Entries, Activities are hidden); **View only** also hides Edit and the row Edit button.
- Editors can add (**+ New place in Name's places** — the modal says "Add Place to Name's places") and edit places; only the owner can delete (the modal's Delete is hidden for editors), share or stop sharing. With Settings → Sharing → show-who on, nothing extra is displayed for places; `createdBy/updatedBy` are recorded.
- A recipient's own check-in picker and journal use only their own places; places shared with them appear on the Places page, not in the picker.
- **Backup**: the Data backup gets a `sharedPlaces` key (`plBackupShared`); restore puts them back as private places unless the places are shared at that moment (`plRestoreShared`).

### Place Detail Page (`#place/{id}`)
- Sets `window.currentPlace` on load
- **Origin-aware breadcrumb + back button**: the page traces where it was opened from and leads back there instead of always to the places list. The router (`handleRoute`) records the previous hash and stores it in `_placeDetailFrom` (skipping place→place hops); the back button navigates there, and the breadcrumb renders `{origin} › {place name}` with the origin as a **clickable** link (`_placeOriginCrumb` / `_placeSetBreadcrumb`). Known origins get friendly labels — Journal, Places, Search — and any other page (e.g. an entity's activity list) gets a "‹ Back" crumb linking to that exact page. Direct loads (bookmark/URL) fall back to Places. This replaces the previous behavior where the page inherited a stale, unclickable breadcrumb from whatever screen preceded it.
- **Summary line**: "X journal entries · Y activities" (loaded in parallel via `Promise.all`)
- **Interactive map**: Leaflet.js map centered on `lat`/`lng`, showing a marker. Initialized in a 50ms `setTimeout` after the container becomes visible; `map.invalidateSize()` called to handle deferred layout. Previous map instance destroyed with `_placeDetailMap.remove()` on re-visit.
- **Photos**: Full gallery via `photos.js` — `targetType: 'place'`, `targetId: place.id`. Camera and gallery upload buttons wired in `photos.js` `DOMContentLoaded`.
- **Facts**: Key/value pairs via `facts.js` — `targetType: 'place'`. "Add Fact" button wired in `facts.js` `DOMContentLoaded`.
- **Journal Entries**: Lists all journal entries with `placeIds` array containing this place's ID. Uses `array-contains` Firestore query (no composite index needed). Sorted newest-first. Check-in entries show a 📍 badge. Clicking an entry navigates to it via `openEditJournalEntry(id)`.
- **Activities**: Full activity list via `activities.js` — `targetType: 'place'`. "Log Activity" button wired in `activities.js`.

### Add / Edit Place
- Modal with fields: Name, Address, City, State, Zip, Category, Notes
- **GPS capture**: "Use My Location" button calls `navigator.geolocation.getCurrentPosition`, then reverse-geocodes via Nominatim to auto-fill address
- **Search**: Text search field queries saved places (Firestore) first, then Foursquare `places/search`; results shown in dropdown; selecting auto-fills all fields including `lat`/`lng`/`fsqId`

### Check-In Flow
1. User taps "📍 Check In" (QuickLog or SecondBrain)
2. **Check-in picker modal** opens. GPS fires immediately to find nearby places. A **Help** button (top-right) explains all behavior in plain language.
3. On GPS success: nearby venues shown via `placesNearby()`. On failure: "Could not load" message + inline **Retry** button (re-fires GPS without closing the modal, using `maximumAge: 0` for a fresh reading).
4. **Name search**: User can type in the search box; results are biased to the user's current GPS position (or the typed location box). Each result shows name, address, category, and **distance from current location** (e.g. "0.3 mi") to disambiguate same-named locations. The **location box** (default "Current location") auto-selects its contents on focus (`setTimeout` deferred past mouseup) so the user can type a city/area straight over it. **Source toggle**: two radio buttons — **Foursquare** (default; businesses) and **OpenStreetMap** (trails, lakes, parks, natural features Foursquare doesn't index). Switching (`_checkinSetSource`) re-runs the current query on the new source (`_checkinRunSearch` routes to `placesSearchByName` or `placesSearchOSM`). **OSM mode is name-search only** (Nominatim is a geocoder, not a nearby-discovery service) — the GPS "nearby" list doesn't populate; the location box acts as a soft viewbox bias instead of Foursquare's `near`. The toggle resets to Foursquare each time the picker opens. Shared by both journal check-ins and the Life Projects "Find a place" location add.
5. **Select a venue**: Tapping a result closes the picker and opens the journal entry form pre-filled with that venue. The check-in is **not saved yet** — the user must tap Save on the journal form.
5a. **Saved places near you**: Foursquare doesn't know every place (e.g. a small office suite), so the picker also looks at the user's own saved places (`placesSavedNearby()` in places.js — `places` docs with `status:1` and `lat`/`lng`, haversine distance in meters). `_checkinNearbyWithSaved()` (used for the GPS list, the seeded list and the "Search near" list) pins any saved place within `CHECKIN_AUTO_SAVED_RADIUS_M` (150 m) at the top of the nearby list, marked ⭐, and drops the duplicate Foursquare entry (matched by `existingId`). The **⭐ Saved nearby** button (`_checkinShowSaved`) replaces the list with saved places within `CHECKIN_SAVED_BUTTON_RADIUS_M` (300 m), closest first. Saved places far away never appear; places without coordinates are ignored. **➕ Add place here** (`_checkinToggleAddHere` / `_checkinAddPlaceHere`) shows a name box; saving creates a `places` doc with the picker's coordinates and a Nominatim reverse-geocoded address (no Foursquare ID), then proceeds as if that place had been tapped (`existingId` set, so the journal save reuses it). Refused while a typed "Search near" location is active, since the coordinates wouldn't be where the user is.
6. **Enter Manually**: Opens the journal entry form with a blank location. No place record is created — only a plain journal note. Manual entries have no GPS, address, or Foursquare ID and won't appear in the Places list or on a map.
6a. **📍 Save Coordinates**: For when the place can't be found by search or doesn't have a name at all — a spot in the woods, a creek bend, where you parked. Skips the picker/search entirely: uses the GPS fix already in flight from opening the picker (or takes a fresh reading if that hasn't resolved yet), then immediately opens the journal entry form, same as picking a venue. **No place record is created** — the check-in is flagged `isCoordinatePin: true` (`_checkinSaveCoordinates` in journal.js) and stored as raw coordinates directly on the journal entry (`checkinCoords: {lat, lng}`), not via `placeIds`. The locked check-in display in the entry form shows "📍 Coordinates saved" + the lat/lng instead of a venue name. Available both from the home-screen Check In button and from "Change Location" inside an entry being composed (reuses the existing `_checkinPickerCallback` mechanism, so it applies to whichever flow launched the picker).

**Editing a coordinate check-in**: `openEditJournalEntry()` restores `_journalCheckinMode`/`_journalCheckinVenue` from `data.checkinCoords` when present, so the locked "📍 Coordinates saved" display (with its "Change Location" button) reappears on edit — same as it did at creation. A place-based check-in (`placeIds` set) doesn't need this restoration since its place still shows via the separate place chips, so editing it intentionally stays out of check-in mode (unchanged, longstanding behavior). Before this fix, a coordinate check-in's location silently disappeared from the edit screen (falling back to the normal place-search UI) even though `checkinCoords` was never actually touched by the edit's `.update()` call — display-only bug, no data was ever lost.

**"Change Location" on a coordinate check-in**: `openCheckIn(seedCoords)` takes an optional `{lat, lng}` argument. `_openCheckInFromEntry()` passes the entry's existing coordinates when `_journalCheckinVenue.isCoordinatePin` is true. When seeded: the picker searches around those saved coordinates instead of fetching a fresh GPS fix (the "Search near" field shows the saved lat/lng rather than defaulting to "Current location"), and the **📍 Save Coordinates** button is hidden — that button captures wherever the device physically is *right now*, which fits a live check-in but not re-picking a location on an entry that may be reviewed long after the fact, possibly from somewhere else entirely. Every other caller of `openCheckIn()` (home-screen Check In button, Life Projects, SecondBrain) passes no argument and is unaffected.

**Switching a coordinate check-in to a real place**: picking a named place via "Change Location" resolves it into `placeIds` the same way a normal check-in does (shared logic above the add/edit branch in `saveJournalEntry()`), but the edit branch's `.update()` call now also writes `checkinCoords` explicitly — the freshly computed value if still a coordinate pin, or `firebase.firestore.FieldValue.delete()` if not (venue is now a real place, or the entry was never a check-in). Without this, `.update()`'s "only touch listed fields" semantics left the old `checkinCoords` sitting on the doc forever, and both the feed (`_renderEntryCard`) and the edit screen (`openEditJournalEntry`) check `checkinCoords` *before* `placeIds`/other state — so the stale coordinates kept winning over the newly picked place in both places, even though `placeIds` had already been updated correctly.
7. On Save: creates a `journalEntries` doc with `placeIds: [placeId]`, `isCheckin: true` for a picked/manual venue — or `checkinCoords: {lat, lng}` (no `placeIds` entry) for a coordinates check-in. If the venue wasn't already in Firestore, `placesSaveNew()` creates the place record first (dedup by `fsqId`).
8a. **Bucket List nudge**: after a new check-in is saved, if a Bucket List item's pin is within half a mile, the app asks whether to mark it visited (see Part 8g → Integrations → Check-in nudge).
8. **Finding check-ins**: Journal → "Check-Ins Only" filter checkbox. Check-in entries show a 📍 badge. In the feed, a coordinates check-in shows its lat/lng as a link (in place of the usual place-name link) that opens `https://www.google.com/maps?q=lat,lng` in a new tab — a direct jump to Google Maps, not the in-app place detail page.

### Foursquare Integration
- **API**: `places-api.foursquare.com` (new API — not the retired `api.foursquare.com/v3`)
- **Proxy required**: Browser cannot call Foursquare directly (CORS OPTIONS returns 400). A Cloudflare Worker proxy handles auth and adds CORS headers. Worker URL stored in `userCol('settings').doc('places').workerUrl`.
- **Auth**: Worker adds `Authorization: Bearer <key>` and `X-Places-Api-Version: 2025-06-17` headers — no auth headers sent from browser.
- **Nearby search** (`placesNearby`): `GET /places/search?ll=lat,lng&limit=20&fields=fsq_place_id,name,categories,location,geocodes`
- **Text search** (`placesSearchByName(query, biasLat, biasLng, nearText)`): `GET /places/search?query=...&limit=8&fields=...` plus a location anchor. **When the user typed a location, it runs TWO searches and merges the results round-robin** (interleaved — near[0], ll[0], near[1], ll[1]… — so the strongest hit from each anchor surfaces near the top rather than one burying the other; deduped by `fsq_place_id`):
  - `&near=<nearText>` — an **area** search: returns venues anywhere in that area, including suburbs. A geocoded city-center used as an `ll` point sorts by distance and buries suburban venues past the result limit (this is why searching a downtown for a hotel a few miles out returned nothing).
  - `&ll=<biasLat,biasLng>` — a **point** search (from the geocoded location): surfaces big landmarks (e.g. a major airport) whose relevance the area search otherwise buries entirely (e.g. "hartsfield international airport" near Atlanta returned only junk under `near`, but the airport is the sole `ll` result).
  - `near` and `ll` are mutually exclusive **within a single request** (Foursquare treats them as competing anchors), so the two anchors are run as separate calls and merged. With only a true GPS point ("Current location") and no typed location, a single `&ll=lat,lng` call is used.
- **OpenStreetMap search** (`placesSearchOSM(query, biasLat, biasLng)`): Nominatim `search?format=json&limit=10&addressdetails=1&namedetails=1&q=...` for features Foursquare lacks (trails, lakes, parks). The area is applied as a soft **`viewbox`** bias (`bounded=0` — prefer, don't restrict; appending the area to the query text hurts Nominatim recall). Results mapped by `_placesMapOsmResult` into the standard venue shape: name from `namedetails`, `type` → category (e.g. "River", "Reservoir", "Viewpoint"), tail of `display_name` → address, `osmId` = `osm_type + osm_id` (dedupes in `placesSaveNew`).
- **Response shape**: `fsq_place_id` (not `fsq_id`); coordinates in `geocodes.main.latitude/longitude`
- Worker URL cached in memory for 5 minutes (`_placesWorkerUrlCache`)
- **Distance label**: `placesDistanceLabel(lat1,lng1,lat2,lng2)` — Haversine formula, returns e.g. "0.3 mi" or "nearby"
- **Nominatim reverse geocode**: `https://nominatim.openstreetmap.org/reverse` — converts lat/lng to address; rate-limited to 1 req/sec
- **Nominatim forward geocode** (`placesGeocodeLocation`): converts a typed location/ZIP to lat/lng (for distance-label bias). Applies `&countrycodes=us` **only for a bare 5-digit ZIP** (`^\d{5}(-\d{4})?$`) — without it "72205" geocodes to a same-numbered place abroad. Everything else (incl. international cities like "Calgary, Canada") geocodes globally, so non-US places resolve instead of being forced into a wrong US match.
- **Nominatim reverse geocode** (`placesReverseGeocode(lat, lng)`): converts a coordinate pair to a human-readable address (`reverse?format=json&zoom=18&addressdetails=1`), returning the full `display_name` (a street address when one exists, else a regional label) or null. Rate-limited to ~1 req/sec via `_placesNominatimRateLimit`. Used by the Life Projects location bulk-import to fill an address for each imported point.

### LLM Enrichment (`placesEnrichWithLLM()` / `placesFetchEnrichment()`)
- `placesFetchEnrichment(place)` — pure helper: takes a place-like object ({name, address, category, lat, lng}), asks the LLM for `{website, phone, hours, facebook, google_maps}`, and returns the parsed object (or null). No Firestore reads/writes for the place. Prompt prefers null over guessing (avoids fabrication).
- `placesEnrichWithLLM(placeId)` — loads a saved place doc, calls `placesFetchEnrichment`, and saves non-null fields as Facts on the place. Non-blocking background enrichment after a new place is saved.
- Also reused by the Life Projects "Find a place" location flow to fill Phone + Website (`_lpApplyFoundPlace`).
- Silent failure — no UI feedback if LLM is not configured or enrichment fails

### Deduplication
- Before creating a new place, `placesSaveNew()` checks `fsqId` (Foursquare-sourced) or `osmId` (legacy) for a match
- If a match is found, returns the existing place's ID without creating a duplicate
- Manually-entered places (no `fsqId` or `osmId`) are never auto-deduped

### Firestore
- **Collection**: `places`
- **Key fields**: `name`, `address`, `lat`, `lng`, `fsqId?`, `osmId?` (legacy), `category?`, `status` (1=active, 0=soft-deleted), `createdAt`
- **Soft delete**: `status: 0` (never hard-deleted)
- **No `orderBy`** in queries — avoids composite index requirement; results sorted client-side

### Routes
- `#places` — places list
- `#place/{id}` — place detail

### SecondBrain Integration
- `CHECK_IN` action: short-circuit (same pattern as `FIND_THING` — no Firestore write from SecondBrain itself)
- If `payload.placeName` provided: calls `placesSearchByName()` → passes first match to `openCheckInForm(venue, false)`
- If `payload.useGps: true` or no name: calls `openCheckIn()` (GPS-based nearby venues)
- The place is not committed to Firestore until the user taps Save on the check-in form

### Life Projects (`life-projects.js`)

**Day draft item IDs:** The app assigns unique IDs to all new AI-generated items, accepting missing, numeric, punctuation-containing, or repeated model placeholders. Subsequent revisions preserve exact existing draft IDs, retaining photos and booking links. Repeating an existing item's ID is rejected with an actionable message to avoid ambiguous edits. Automatically inserted travel items use the same unique-ID allocator.

**AI day import/edit (2026-10-06)**: `js/life-projects-day-ai.js` adds **Import / Edit Day** to expanded itinerary days in Planning mode. Empty days use a create prompt. Existing days show **Clear items**, unchecked by default; unchecked sends existing items to the change prompt, checked starts a replacement draft. The draft lives in memory until **Apply to day**. Repeated changes send the original request, previous corrections, latest JSON and newest instruction; revision undo is available. Review lists all items in order, time/duration, location endpoints, facts, cost/contact/confirmation, removed items, warnings and location research sources. Warnings/uncertain locations/removals require acknowledgement; pending unsubmitted instructions block Apply. New items use stable IDs; existing IDs, photos, booking links and unrelated fields are preserved. Only approved removals occur on Apply; leaving/reloading discards the unsaved draft. **Model picker**: the dialog has an *AI model* dropdown listing the models saved for the user's provider (Settings → AI Chat → Manage models, with prices shown), preselected to the default model from Settings (or "(provider default)" when blank; a saved default missing from the list is added). Choosing another model applies to that request only (the Settings default is not changed); the choice is read at each Create/Preview/Revise click and used for the main call and every research call; the dropdown is disabled while a request runs. **Research**: a new (empty/cleared) day forces the model to use web search (`tool_choice: required`); a revision uses auto, and if it adds new places without searching, the request is repeated once with search required. Derived times/durations must be called out in warnings; ambiguous chains (e.g. "Hilton") are matched near the day's other stops and flagged uncertain. App-added movement items are titled "Travel: A to B".

Location research uses the configured provider's Responses API with `web_search` (OpenAI/xAI), with source links and uncertainty flags; missing values remain blank/null. All saved global/project locations accompany the prompt for ID reuse. Existing location records are read-only in this flow. New approved locations create a global `locations` document and cached `projectLocations` link with address/phone/website/lat/lng plus `researchSources`, `researchUncertain`, `researchNote`. Movement items use `locationId` as From and `toLocationId` as To. Explicit travel is inserted between different locations without duplicate generated travel summaries in the itinerary or print report. No automatic travel-time research/guesses; user-supplied times may support flagged arithmetic inferences. JSON validation checks IDs, references, types, coordinates, facts and costs; obvious missing travel and timing conflicts are flagged. Apply uses a Firestore transaction for day + new locations, checks the read-only lock, detects concurrent day edits/deletion, and rejects deleted saved-location references. Failed calls/saves preserve the draft. Requires an existing API key and a model supporting web search; uses provider billing, no new hosting service.

**Plan document**: `ModifyProjects.md`

Rich project management for the Life section — supports day-by-day itineraries, bookings, packing lists, to-dos, journal notes, people lists, and cost rollup. Template-based (Vacation is the first template; Build and General are planned).

**Firestore**:
- `lifeProjects` — `title`, `description`, `template` (vacation/build/general, locked after creation), `status` (planning/active/on-hold/done), `mode` (planning/travel), `archived`, `startDate`, `endDate`, `targetType` ('life'), `targetId` (null), `people[]` ({name, contactId, notes}), `bookingTypes[]`, `links[]` ({id, label, url}), `createdAt`, `updatedAt`
- Subcollections per project: `todoItems` ({text, done, notes, sortOrder}), `planningGroups` ({name, sortOrder, items[]}), `days`, `bookings`, `bookingPhotos`, `itemPhotos`, `itemPhotoData`, `packingItems`, `projectNotes`, `receipts` ({description, amount, category, imageData, createdAt})

**Routes**: `#life-projects` (list), `#life-project/{id}` (detail)

**Project list page**: Cards showing template icon, title, date range, description, and status badge (color-coded, left-aligned below title). Archive/unarchive toggle, edit metadata, delete with cascade (all subcollections deleted). "Show archived" checkbox filters archived projects. **Drag-to-reorder**: each card has a ⠿ handle (SortableJS, `handle:'.lp-drag-handle'`); dropping persists `sortOrder` on every card via batch (`_lpReorderProjects`). Card order = projects with a `sortOrder` in that order, and projects **without** one (never reordered / newly created) float to the **top** by createdAt-desc — so new/imported projects appear on top until you drag, after which everything has an explicit `sortOrder`. The card's tap-to-open is on the content area only (the handle/buttons `stopPropagation`). An **✏️ Edit new-vacation to-do template** link opens a modal (`_lpOpenTodoTemplateModal`) — a textarea (one to-do per line) that edits the list of starter to-dos seeded into future new Vacation projects, plus a **Reset to defaults** button. Saved to `userCol('settings').doc('lifeProjects').vacationTodos` (`_lpSaveTodoTemplate`); does not affect existing projects. Breadcrumb: Life › Projects.

**New project flow**: Template picker (Vacation and Unplanned Trip enabled, others grayed/disabled), title, description, start/end dates. Vacation template auto-populates starter to-do items on creation — from the user's editable template (`_lpGetVacationTodos`, falling back to the built-in `LP_VACATION_TODO_STARTERS` default).

**Unplanned Trips** (`js/trips.js`): template `trip` ("🧭 Unplanned Trip") for trips with no itinerary — start it, tag check-ins/journal entries to it as you go, end it. Uses the same `lifeProjects` doc (`status`: planning = not started, `active` = in progress via **▶ Start trip**, `done` via **⏹ Done**; `startedAt`, `startDate`/`endDate` stamped on start/end; **▶ Resume trip** reopens a done trip). No auto-end. Its detail page is `tripRenderPage` (not the vacation workspace): status button, **📍 Check In** / **📝 Journal Entry** (pre-set to this trip), **🏷️ Tag existing entries** (backfill: pick a date range, tick untagged `journalEntries`, batch-set `tripId`), the shared People section (`_lpLoadPeople`), a **Map** of the stops (Leaflet; numbered markers in time order joined by a dashed line, from place coordinates or coordinate-pin check-ins; hidden when no entry has a location), and a chronological **Timeline** of entries with `tripId == trip id` grouped by day (place, text, photos, Edit). Several trips can be active; the journal form defaults to the most recently started. See Journal → Trip tagging.

**Import External** (from JSON): "📥 Import External" button on the project list page (`_lpHandleImportFile` / `_lpExecuteImport`) — named to distinguish it from the round-trip **Export**/**Import** pair below. For a hand-written or AI-converted trip file (e.g. research notes turned into JSON by an LLM), not a snapshot of an existing project — it predates Export and its format is a simplified subset (no item `type`/`activitySubType`/`itemDownloaded`/`toLocationId`/`onTimeline`/`noTravelNeeded`, no location `lat`/`lng`, no photos). Reads a `.json` file containing project data (project doc, bookings, days with itinerary items, todoItems, packingItems, projectNotes, locations, distances, planningGroups). Import flow: (1) select JSON file, (2) people-linking step — modal walks through each person in the file, showing a contact search picker (same chip-based pattern) with "Don't Link" skip option, (3) creates project doc + all subcollections in Firestore via batch writes. Locations are deduplicated by name against existing global `locations` collection — existing records are reused, new ones are created. All locations are linked to the project via `projectLocations` subcollection. Distances are written to the global `distances` collection skipping pairs that already exist. Item `locationId` fields (JSON IDs) are mapped to real `projectLocations` doc IDs during import. Booking confirmation numbers are auto-matched to itinerary items' `bookingRef` fields. After import, navigates to the new project detail page. Sample file in `imports/` directory.

**Import External JSON format** — top-level arrays: `locations[]` (id, name, address, phone, website, contact, notes), `distances[]` (fromLocationId, toLocationId, miles, time, mode, notes — IDs reference the JSON `id` field on locations), `days[]`, `planningGroups[]`, `bookings[]`, `todoItems[]`, `packingItems[]`, `projectNotes[]`. Items in `days[].items[]` and `planningGroups[].items[]` accept an optional `locationId` using the JSON location id.

**Export / Import (full round trip)**: A single project can be exported to a `.json` file and imported back — by the same account (backup) or a different Bishop account (sharing a trip with another person) — with everything intact except `people` (contacts don't carry over between accounts).
- **🤖 Ask AI** (header button, `_lpAskAi` in `life-projects.js`): opens the shared Ask AI dialog (`askai.js`) with a data file and a short prompt. `_lpBuildAiExport` reuses `_lpBuildExportData(false)` (everything except pictures) and adds what that export deliberately leaves out: **receipts as text** (description, date, category, amount, currency, local amount, rate — no image) and **people** (name + notes, no contact ids); the empty `projectPhotos` key is dropped and a `purpose` field added. The file is `{project-title-slug}-for-ai.json`. The dialog shows a file row (name and size) with **Download file** (a user tap, so browsers allow it) and **Copy file contents** (fallback when an app can't take attachments); opening ChatGPT/Claude/Google then reminds the user to attach the file. The prompt (`_lpAskAiPrompt`) says the user is planning the trip (or is on it, when the project is in Travel mode), names the attached file and what it contains (with counts per section), gives the trip name, dates, description, the user's home and today's date, and asks the AI to read the whole file, give an overview flagging problems (nights with no lodging, overlapping or tight timing, long drives between back-to-back plans, unpaid/unconfirmed bookings, unfinished to-dos), then help plan (or, in Travel mode, focus on today and the next few days), answer from the file, ask for a paste if it can't open the attachment, and not guess. The prompt itself is short enough to go in the link, so the chat app opens with it filled in.
- **Export** (`_lpOpenExportModal` → `_lpRunExport`): an "⬇️ Export" button in the project detail page header opens a small modal — an **Include photos** checkbox (checked by default, with a note that each photo runs ~100–350KB so a photo-heavy trip makes for a large file) and an Export button. `_lpBuildExportData` reads every subcollection **fresh from Firestore** (not the page's cached globals, since lazy-loaded accordion sections like To-Do/Packing/Notes/Photos may not have been opened yet) — days, planning groups, bookings (+ `bookingPhotos` when photos are included), `projectLocations`, the global `distances` between them, `todoItems`, `packingItems`, `projectNotes`, `projectPhotos` (when photos are included), and `receipts` (when photos are included — a receipt without its image isn't worth exporting). Item photos (`itemPhotos` + the separate `itemPhotoData` doc holding the actual Base64) are fetched one photo at a time with a running "Reading item photos (n/total)…" progress message, since that split is what keeps browsing the itinerary itself cheap. Locations, bookings, and items are assigned **portable export IDs** (`loc_0`, `bk_0`, …) so every cross-reference — item → location/toLocation, item → booking, item photo → item — survives the round trip instead of relying on fragile string matching. The file downloads as `{project-title-slug}-export.json`; the progress modal reports the final file size. `exportVersion` (currently `1`) is stamped on the file for forward-compatibility checks on import.
- **Import** (`_lpHandleFullImportFile` → `_lpExecuteFullImport`): a "📥 Import" button on the project list page, beside "📥 Import External". Validates the file has `exportVersion` + `project.title` (rejecting an Import External-style file with a message pointing at the other button), warns but proceeds if `exportVersion` is newer than this app supports. Always creates a **brand-new project** (no merge-into-existing-project option). Locations are **deduplicated by name** against the importing account's existing global `locations` library — same behavior as Import External, so re-importing the same trip (or a trip sharing common places) doesn't pile up duplicate location records. Every export-scoped ID (locations, bookings, and — via a freshly-generated `_lpItemId()` per item — item photos) is remapped to the new real Firestore IDs as it's created, reusing the same portable-ID scheme as Export. Photo-bearing batches (item photos, booking screenshots, gallery photos) are chunked at 15–30 photos per batch — well under Firestore's 500-op cap, but sized to also respect Firestore's separate ~10MiB per-batch **payload size** limit, which a naive 500-photo batch of ~300KB images would blow through. Reuses the same `lpImportProgressModal` as Import External (only one import flow runs at a time) and, on success, navigates to the new project detail page the same way.

**Print / Save as PDF / Save as HTML** (`_lpBuildPrintDocument` shared by both output paths): a "🖨️ Print" button in the project detail page header, next to Export, opens the **`lpPrintChoiceModal`** — two radio options, **Print to PDF** and **Save as HTML** — with the action button's label swapping between "Print" and "Save" (`_lpUpdatePrintChoiceBtn`) to match the selection. Both options render the exact same standalone document; only what happens with it differs:
- **Print to PDF** (`_lpPrintProject`): opens a **new browser tab** and calls `window.print()`, where "Save as PDF" is a built-in destination in every browser's print dialog — no PDF library involved. The target window is opened **synchronously, before any `await`** (`window.open('', '_blank')` as the very first line of `_lpPrintProject`), so browsers don't treat it as a blocked popup; it's filled in with a "Preparing…" placeholder immediately, then the real document once `_lpBuildPrintDocument`'s async reads finish. If the popup is blocked anyway (browser setting), an alert asks the user to allow pop-ups and retry.
- **Save as HTML** (`_lpSaveProjectHtml`): downloads the same document as a single `{project-title-slug}-trip.html` file via `_lpDownloadFile` (a generalized version of the Export JSON downloader, now taking a mime type). Since every photo is already embedded as a Base64 data URI and there's no external CSS/JS, the file is **fully self-contained** — anyone can open it straight from disk in any browser, no server or internet connection needed, which is the point: handing a trip to someone who doesn't use this app. Reuses the same `lpExportProgressModal` as Export (only one such flow runs at a time), with its title swapped to "Saving Project as HTML…".

Like Export, everything is read **fresh from Firestore** rather than from the page's cached globals, and unlike Export, photos are always included (no toggle) since the request that drove this feature was "everything including all pictures." **Every blank/unfilled field is omitted** — a missing cost, confirmation, contact, note, fact list, or photo set simply doesn't render that line, and a whole section (Bookings, Receipts, Packing, To-Do, Notes, Photos) is skipped entirely if the project has no data for it.
- **Sections, top to bottom**: a summary (title, date range, description, travelers, total cost with the **same per-type breakdown as the Trip Info accordion** — bookings/hotel/flight/travel/drive/activity, comma-formatted total — when non-zero, project reference links) → **Itinerary**, day by day under a large bold day-title heading with real spacing before each day, every item fully expanded (status/type/sub-type badges, time/duration/leave-arrival-check-in time, cost, confirmation, contact, booking name, the sub-type-specific downloaded checkbox, notes, **facts**, and **item photos** stacked one-per-row at full width so nothing is cropped or too small to read on paper) with an inline travel-summary line between consecutive on-timeline items (depart time, computed arrival, drive/fly/walk/bike mode + time + miles, route) — and, when there's no travel-line between two items, a short centered `<hr class="item-sep">` divider instead → **Bookings** (all fields + screenshots) → **Receipts** (each receipt's photo, description, and category badge, with an Amount line, preceded by a running **Total** + per-category breakdown line in the same `$X.XX (Meals: $Y, …)` format as the Receipts accordion header) → **Packing List** (grouped by category, checkbox marks) → **To-Do** (checkbox marks) → **Notes** (with facts) → **Photos** (the project-level gallery) → **Locations**, a full data dump of every field for every location linked to the project (this repeats address/phone/lat-lng even where they already appeared inline under an item, by design — a single reference list at the back) → **Distances** (a From/To/Time/Miles/Mode table). The **Planning Board and People are intentionally left out** — Planning Board is undecided/exploratory content that doesn't belong in a "bring on the trip" document, and people are covered by the one-line Travelers list in the summary instead of their own section.
- **Location info under each item**: for every location an item references (the single Location for non-travel types, or both From and To for Drive/Flight/Travel), the name is followed inline by its address, phone, and lat/lng — whichever of those are actually set — so a location doesn't have to be looked up separately while reading the itinerary. This is in addition to, not instead of, the full Locations section at the end. **The address and the coordinates are each their own separate clickable Google Maps link** (`mapsLinkHtml()`, same `https://maps.google.com/?q=…` scheme as `_lpMapsUrl` elsewhere in the app) rather than one link that just prefers coordinates — deliberately, since an address string sometimes geocodes to the wrong spot for an oddly-located place (a trailhead, a parking lot) while the coordinates a user captured by hand are exact. Same treatment in the full Locations reference at the back.
- **Clickable links, full URL always shown**: every link in the document (project reference links, a booking's `link` field, a location's `website`, and any item/note fact whose value looks like a URL) renders as `<a href="…">` whose visible text **is the full URL itself** (`linkHtml()`; label text, when there is one, is prefixed before it) — so it's clickable in the HTML file and still fully readable/copyable on a printed page where nothing is clickable. `a { word-break: break-all; }` keeps long URLs from overflowing the page width.
- **Page breaks**: each Day starts on a new page (`break-before: page`, except the first), and each item/booking/location card avoids breaking across a page (`break-inside: avoid`) as a best-effort layout hint for the browser's print engine.

**Project detail page**: Breadcrumb: Life › Projects › {title}. Scrollable accordion layout with lazy-loading sections. **Per-accordion quick help**: every accordion header carries a **?** icon (`_lpShowAccordionHelp(id)`, click uses `stopPropagation` so it doesn't toggle the section). Tapping it opens the `lpHelpModal` popup, which pulls that section's `## screen:life-project-{key}` block from `AppHelp.md` via the shared help helpers (`_helpFetch` / `_helpParseSection` / `_helpRenderContent`) and renders it: an ELI5 ("explain it simply") paragraph, a `---` divider bar, then the section's normal detailed help. The `LP_ACC_HELP` map in `life-projects.js` maps accordion id → sub-section key + title. These per-section sub-sections are the single source of truth, also surfaced under the main `## screen:life-project` help page — the sections, in on-page order, are: Trip Info, Itinerary, Receipts, Locations, Planning Board, Journal, To-Do, Photos, Links, Bookings, Packing, Distances, and People. (Each has its own detailed help below, listed in the order they were originally written rather than the current on-page order.)
- **Trip Info**: Dates, description (read-only display, edit from list page), cost rollup (`_lpCalculateCostRollup`) showing the grand total from bookings + day item costs. The parenthetical breakdown (`_lpCostBreakdownText`) itemizes the total by source: **bookings** first, then itinerary-item costs split **by item Type** (hotel, flight, travel, drive, activity, and **other** for None/legacy items) — each bucket shown only when its sum is non-zero, in that fixed order. The grand total is unaffected; only the breakdown is itemized.
- **Itinerary**: Day-by-day planning. Auto-generate days from project date range (with optional pre/post travel days); each generated label follows the shared format `Day N — DoW Mon D` (`_lpDayLabel`). Each day has label, date, location, and embedded items array. **Edit Day date-shift cascade**: editing a day (`_lpSaveEditDay`) and changing its date offers an **all-or-nothing** `confirm()` to shift every other dated day by the same whole-day delta (`_lpDayDiff` / `_lpAddDays`, computed at local midnight to avoid DST drift). On confirm, all dated days shift and **every day's label is rebuilt** from its new date + position (`_lpDayLabel`); on decline, only the edited day changes and just its own label is rebuilt (labels are regenerated, so custom label text is replaced). **Day cards are individually collapsible** — clicking the day header (▾/▸ chevron + title area) toggles the items body. Collapsed days show an item count badge. Collapse state is in-memory (resets on page reload). SortableJS drag handles still work normally on expanded days. Items edited via shared modal form (all fields inline — no prompt chains), stacked top to bottom: title, status (confirmed/maybe/idea/nope), **type** (None/Drive/Flight/Travel/Activity/Hotel — defaults to None; legacy/null items read as None), **sub type** (shown only when type is Activity — `activitySubType`, a dropdown of Other/Hike/Sports Event/Tour/Viewpoint/Eat/Shopping/Show defined in `LP_ACTIVITY_SUBTYPES`; defaults to **Other**, and legacy/missing items read as Other), a shared **downloaded checkbox** (`itemDownloaded`, defaults unchecked — shown only for the sub types that define a `downloadLabel`: labeled **"Trail Map Downloaded"** for Hike and **"Tickets Downloaded"** for Sports Event; hidden for every other sub type), **start time**, duration, **leave by / arrival time / check-in time** (label switches to "Arrival Time" for Drive/Flight/Travel, "Check-in Time" for Hotel, stays "Leave By" for None/Activity), **"Part of official timeline"** checkbox, **"No travel time needed"** checkbox (`noTravelNeeded` — suppresses the travel-row warning on the leg departing this item), cost + costNote, confirmation, contact, notes, **facts** (see **Fact rows** below — accept-to-chip rows; URL values render as clickable links both in the chip and in the detail panel), **photos** (`lpItPhotosContainer` — the same 📋 Paste / 🖼️ Choose File buttons and clickable name list as the detail panel, with a note that photos save immediately and are not rolled back by Cancel), location dropdown(s) (links item to a project location; stored as `locationId`, and `toLocationId` for the To Location), booking link dropdown, show-on-calendar checkbox, move-to dropdown (any other day or planning group). **Type-driven visibility**: Cost, Cost Note, Confirmation #, and Contact are shown only when type is Flight, Activity, or Hotel; hidden for None/Drive/Travel (hidden values are preserved, not wiped). **Hotel** (for logging where you're staying each night) behaves like Activity — a single Location and the booking fields shown — with the time field relabeled **"Check-in Time"**; it is not a travel type, so it generates no timeline travel row. **Type-driven location fields**: for Drive/Flight/Travel the Location label becomes **"From Location"** and a **"To Location"** dropdown row appears below it (`lpItToLocation` → saved as `toLocationId`); for None/Activity the To Location row is hidden and the label is just "Location". The To Location dropdown lists None + project locations + an "＋ Add new location…" option (same add-new flow as the From dropdown). The add-new return flow (`_lpSaveLocation`) tracks which dropdown triggered it via `_lpPickerReturnCtx.field` ('from'/'to') and pre-selects the new location on that dropdown while preserving the other's selection. All of this is driven by `_lpApplyItemTypeUI` on modal open and on Type change (and, for the sub type/downloaded fields, on Sub Type change too). When expanded, an Activity item's detail panel shows its sub type and downloaded status (✅/⬜ + the same label as the checkbox) — but only once a sub type other than Other is picked, so items not yet filled in stay uncluttered. **Quick view/edit icons on the location dropdown(s)** (`_lpRefreshItemLocIcons`, re-run on modal open and on every dropdown change): once a Location (or From/To Location) is selected, a 📍 and ✏️ icon appear next to that field's label. 📍 opens the location in Google Maps (hidden when the location has neither coordinates nor an address). ✏️ (`_lpEditItemModalLocation`) opens the shared Add/Edit Location modal — the same one used from the Locations accordion — layered on top of the item modal via the existing `_lpPickerReturnCtx` mechanism (reused from the "＋ Add new location…" flow), so address/phone/coordinates/etc. can be edited without losing your place in the item form; Save returns to the item modal with the same location still selected on both dropdowns. **Item row location badge** (`_lpItemLocBadges`, desktop collapsed row and the mobile detail-panel header, both itinerary and Planning Board rows): when an item has both a From and a To location, the badges stack From on top of To; items with just one location show a single badge. Each badge is independently clickable straight to Google Maps (`_lpLocBadge`) when it has coordinates or an address. Action row is right-aligned: Cancel · 🗑️ Delete · Save (Delete guarded by a confirm). Drag-and-drop reorder for both days and items within a day (SortableJS). Expandable detail panel per item — **facts and legacy links are shown in travel mode too** (a booking link or trail map is most useful on the trip), at the same slightly larger travel-mode font as the other detail rows.
  - **Official Timeline**: Items marked "Part of official timeline" (`onTimeline: true`) display a left time column (blue left border) showing ⏰ start time / ⏱ duration / 🚀 leave-by time (stacked; only fields that are set). Non-timeline items show no left column. Between consecutive timeline items, a **travel row** is auto-inserted showing depart time (previous item's leave-by), travel mode icon + time + miles (from global distances collection), and route label (From → To). If no distance record exists for the pair, shows ⚠️ travel time needed as a placeholder — unless the **departing (upper) item** has `noTravelNeeded: true` ("No travel time needed" in the item modal), in which case the warning is omitted and the row shows just the depart time and route. If suppressing the warning would leave the row completely empty (no leave-by time and no route), the row is not rendered at all.
  - **Journal icon on day cards**: When the itinerary loads, journal entries for the project's date range are fetched in a single query. Any day that has at least one journal entry shows a 📓 icon button in the day card header (to the right of ✏️, before ✕). Tooltip: "Journal Entries". Clicking opens the Life > Journal page in a new browser tab with the custom date range pre-set to that day's date (both start and end). The user can then adjust the range in the journal to see adjacent days.
- **Planning Board** (planning mode only): Research and brainstorming area organized by freeform groups (e.g., "Jackson area", "Old Faithful area", "Day trips"). Each group has items with the same fields as itinerary items (title, status, cost, duration, notes, facts[], contact, locationId) and the same **item photos** (keyed by item id, so a photo follows the item when it is promoted to a day). The `onTimeline` and `noTravelNeeded` flags are editable here but inert — travel rows are only built between the items of a single day. Items can be moved to a specific itinerary day or to a different planning group via the shared item modal. Itinerary items can likewise be moved back to a planning group. Leftover items after the trip represent things decided against. Subcollection: `planningGroups` ({name, sortOrder, items[]}). Hidden in travel mode. Drag-and-drop reorder for groups and items. **Items can be dragged between groups** as well as reordered within a group — the item Sortables share a `group: 'lp-planning-items'` name; `_lpReorderPlanningItems(evt)` reads `evt.from`/`evt.to` (`data-group-id` on each item container), rebuilds both source and destination groups from their DOM order in one batch write, and re-renders on a cross-group move (to refresh counts and the group ids baked into each row's buttons). Both source and destination groups must be **expanded** to expose a drop target. **Group cards are individually collapsible** — clicking the group header toggles the items body; collapse state is in-memory.
- **Journal** (planning mode only): Journal-style entries with title, text, **facts** (same accept-to-chip rows as items — see **Fact rows** below), and auto-set createdAt. Displayed newest first. Add/edit/delete. Accordion summary shows note count. Hidden in travel mode.
- **Item Photos** (itinerary and planning items, shown in travel mode too): Pictures attached to an individual item — a trail map, a screenshot of a booking, a parking diagram. **Storage is deliberately split across two subcollections** because the client SDK cannot project fields, so keeping Base64 alongside the name would mean listing names downloaded every image:
  - `itemPhotos/{id}` — `{itemId, name, sortOrder, createdAt}`. Light; the whole project's index is loaded once in `_lpLoadInitialData` alongside days/bookings/distances.
  - `itemPhotoData/{id}` — `{imageData}` under the **same doc id**. Fetched only when a name is clicked, then held in the in-memory `_lpItemPhotoDataCache` so re-opening costs nothing.
  Expanding an item therefore costs zero extra reads (the index is already loaded) and an image is read only on demand. **Two entry points, one list**: the **item edit modal** (below Facts) and the item's **expanded detail panel** both show a **Photos** block with 📋 Paste / 🖼️ Choose File buttons and a list of clickable names; the collapsed row shows a 📷 N count badge. Both boxes carry the `lp-item-photo-list` class and a `data-item-id`, so `_lpRefreshItemPhotoUI` keeps the modal, the panel, and the badge in step with no extra wiring. Photos are their own documents, so one added in the modal is **written immediately** — it does not wait for Save and Cancel does not roll it back (the modal says so inline). The modal's buttons read the item id from `_lpItemModalCtx`, which is always set before the modal opens, and every item exists in Firestore before its modal is shown (`_lpAddItem` writes a blank item first), so a brand-new item can take a photo straight away. The naming prompt is forced to `z-index:1300` so it paints above the item modal. **Capture is paste or file-pick only — no camera button** (the OS file picker on a phone may still offer “Take Photo”; that is the platform's). Naming: a modal pre-fills “Pasted image” for a paste or the filename minus its extension for a file, editable before saving; blank falls back to that default. Clicking a name opens a lightbox with **Rename**, **Delete**, and **Close**; closing clears the lightbox HTML so the Base64 leaves the DOM. Adds/renames/deletes repaint only the affected name list and badge in place (`_lpRefreshItemPhotoUI`) rather than re-rendering — which would collapse the day cards. Item photos compress at **1600px / 360KB base64** (`LP_ITEM_PHOTO_OPTS`) rather than the 1200px default, since a map screenshot goes unreadable at the smaller size; `compressImage(file, opts)` in `photos.js` now takes an optional `{maxDimension, maxBase64}` override and is unchanged for every existing caller. **Cascade deletes** run on all four paths — deleting an item, a day, a planning group, or the project — via `_lpDeletePhotosForItems`, which batches both docs per photo in chunks of 200 photos (400 operations, under the 500-op batch cap). Orphaned Base64 would be invisible in the UI and cost quota forever.
- **Fact rows** (shared by the item modal and the journal-note modal): Each fact row has two states. A brand-new row (**+ Add Fact**) opens in **edit** state — Label + Value inputs, ✓ to accept, ✕ to delete; Enter in either input also accepts. Accepting switches the row to **chip** state — a read-only `Label: value` pill with ✏️ and ✕ buttons. Existing facts open as chips. A chip whose value is a URL renders as a 🔗 link opening in a new tab, using the **label** as the link text when there is one so a long URL cannot blow out the modal width. Accepting a row with both fields blank discards it. Implemented by `_lpAppendFactRow` / `_lpPaintFactRow` / `_lpAcceptFactRow` / `_lpEditFactRow`, with `_lpAddFactRow` and `_lpAddNoteFactRow` as the per-container wrappers. Committed values live in the row’s `dataset` (a chip has no inputs to read); `_lpCollectFacts(containerId)` reads the dataset for chip rows and the **live inputs for any row still open in edit mode**, so a fact typed but never accepted is saved rather than silently lost. Input values are assigned via JS rather than `value="…"` attributes and attribute interpolation uses `_lpEscAttr` (`_lpEsc` does not escape quotes), so values containing double quotes survive the round trip.
- **To-Do** (planning mode only): Checklist with done toggle, notes, drag-and-drop reorder (SortableJS). **Add and edit are inline** (no `prompt()` boxes): **+ Add Item** inserts a blank draft row, and **✏️ Edit** turns a row into an inline editor — a text field for the item plus a textarea for the note/description, with Save/Cancel (Enter in the text field saves; item text is required). Values are populated via JS after render (not HTML attributes) since `_lpEsc` doesn't escape quotes. **Completed items sink to the bottom** of the list — the render sorts a copy by `done` (stable sort, so unchecked and checked items each keep their manual drag order); unchecking an item moves it back up into the unchecked group. Reorder-drag (SortableJS) is disabled while any row is being edited. State tracked by `_lpTodoEditId` / `_lpTodoAdding`. Summary shows done/total count. Vacation template pre-populates 10 starter items. Hidden in travel mode.
- **Photos**: Project-level photo gallery — screenshots, inspiration images, maps, etc. not tied to a specific booking. Add via 🖼️ Gallery (file picker, supports multi-select), 📷 Camera (capture), or 📋 Paste (clipboard). After selecting, a caption modal appears (optional caption, Enter to confirm, Cancel skips the photo). Photos stored in `projectPhotos` subcollection (Base64 + caption + createdAt). Displayed as a 4-per-row thumbnail grid (square crop, object-fit cover). Clicking a thumbnail opens a **lightbox** overlay (dark backdrop) showing the full image, caption, ✏️ Edit Caption button, 🗑️ Delete button, and ✕ Close. Clicking the backdrop or pressing Escape also closes the lightbox. Caption editing uses a `prompt()` for simplicity. Visible in both planning and travel modes. Accordion summary shows photo count.
- **Links**: Project-level reference links not tied to any day or item — e.g., YouTube videos, maps, research pages saved during planning. Each link has a label and URL. Rows show: 🔗 clickable label (opens in new tab), ⧉ copy-to-clipboard button, ✏️ edit, ✕ delete. Stored as `links: [{id, label, url}]` array on the project document. Visible in both planning and travel modes.
- **Bookings**: Full CRUD with modal form. Fields: name, type (dropdown from project's bookingTypes list with "Add new..." option), start/end dates, multi-day toggle, start/end times, confirmation #, cost + costNote, payment status (paid/deposit/balance-owed), contact, address, link, notes. Booking screenshots stored in `bookingPhotos` subcollection — upload, view gallery, delete. Booking badges on day items scroll to the booking card. Drag-and-drop reorder.
- **Receipts**: A running log for tracking trip receipts and spending. Add via 🖼️ Add Image (file picker, supports multi-select), 📷 Camera (capture), 📋 Paste (clipboard), or 📝 No Photo (`_lpReceiptAddNoPhoto` — skips straight to the Details modal for a receipt with no image, e.g. a cash tip with nothing to photograph) — right after the image is added (or immediately, for No Photo), a **Receipt Details** modal (`_lpReceiptDetailsPrompt`) asks for **Description** (text, e.g. "Dinner Wed night"), **Date** (date picker, defaults to today, editable), a **Currency** dropdown (only shown once at least one currency is set up — see below), **Amount**, and **Category** (dropdown seeded with `LP_RECEIPT_CATEGORIES`: Meals, Snacks, Parking, Souvenirs, Alcohol, Gas, Activity, Other). Receipts stored in `receipts` subcollection: `imageData` (Base64, or empty string for No Photo), `description`, `date`, `amount` (always USD — the field used everywhere totals/summations are computed), `category`, `currencyName` (empty string for USD), `localAmount` (the entered foreign-currency amount; equals `amount` for USD receipts), `rate` (the conversion rate used), `createdAt`. List is sorted by date descending (`_lpReceiptSortKey`; older receipts saved before the date field existed fall back to `createdAt` for ordering). Displayed as a list of rows — description, then date, category, and amount (appending `(localAmount currencyName)` for non-USD receipts, e.g. `$73.00 (100.00 Canada)`) — with ✏️ Edit and 🗑️ Delete buttons per row; the description is only clickable (opens the lightbox) when the receipt has an image, otherwise it's plain text. Editing re-prompts the same Details modal pre-filled with the receipt's current date and currency (not reset to defaults), and re-sorts the list if the date changed. The **lightbox** (image receipts only) shows the full image, description, date + category + amount (+ local currency detail), ✏️ Edit button (reopens the same Details modal, pre-filled), 🗑️ Delete, and ✕ Close. **Accordion summary** (`_lpReceiptsBreakdownText`) shows the running total followed by a per-category breakdown in parentheses — e.g. `$142.50 (Meals: $80.00, Parking: $20.00, Souvenirs: $30.00, Snacks: $12.50)` — same style as the Trip Info cost rollup breakdown, always in USD; empty/zero-total shows no summary. Visible in both planning and travel modes. Included in project **Export** (only when the include-photos option is checked, same as `projectPhotos`) and in the **Print/Save-as-HTML** report (its own section, with the same total + breakdown line, placed after Bookings).

- **Receipt Currencies (Setup ⚙️)**: A ⚙️ icon in the Receipts accordion header (next to the **?** help icon) opens a **Receipt Currencies** setup modal for entering countries/currencies you're spending in, so foreign-currency receipts don't require manual math. Each entry has a **name** (free text, e.g. "Canada") and a **rate** meaning "1 [name] = ___ USD" (blank/zero defaults to 1:1). Rows show `1 {name} = ${rate} USD` with ✏️ Edit, 🗑️ Delete, and ▲▼ buttons to reorder (top-disabled/bottom-disabled at the ends) — order matters: the top entry is the default currency offered when adding a new receipt, so before logging receipts in a new country, move it to the top. US Dollar is always implicitly available and always sorts last in the Currency dropdown; it needs no setup entry. Stored in the `receiptCurrencies` subcollection: `name`, `rate`, `sortOrder`. If no currencies are set up, the Currency dropdown is hidden entirely on the Receipt Details modal and every receipt is plain USD (this is also the historical/default behavior, so old receipts are unaffected). Receipts reference a currency by **name** (not a Firestore doc id) so they stay correct even if the currency is later renamed, reordered, or deleted — a receipt whose currency was deleted still displays and edits fine (its Currency dropdown shows "{name} (removed)" as a synthetic option so the value isn't silently lost). In the Details modal, picking a non-USD currency swaps the single Amount field for **Amount ({currency})** (`_lpRcptRecalcUsd` on input) plus a live-computed but still-editable **≈ US Dollar** field (`_lpRcptCurrencyChanged`), so the shown USD figure can be corrected (e.g. for card fees) before saving. Deleting the last currency doesn't touch already-saved receipts — their stored `currencyName`/`localAmount` keep displaying correctly, they just can't be re-picked in the dropdown. Included in project **Export/Import** (unconditionally, not gated behind include-photos) and cascade-deleted with the project.
- **Packing**: Items grouped by category (Clothes, Toiletries, Electronics, Documents, Gear/Other) with category headers and per-category packed counts. Vacation template offers "Populate Default List" button to pre-fill ~47 starter items. Check/uncheck packed status. Accordion summary shows "packed/total".
- **Bucket List Nearby** (planning mode only, icon 🧭, accordion `bucketNearby` just below Locations, help key `life-project-bucketnearby`): Bucket List items within 100 miles of the trip's located places, with one-tap add — see Part 8g → Integrations.
- **Locations** (planning mode only, icon 📌): List of real-world places linked to this project. Each row shows name and a clickable address. Row buttons: Edit (opens modal), Unlink (removes from project, keeps global record), Delete (removes global record — confirm first). The address link opens Google Maps via `_lpMapsUrl(loc)`, which **prefers the stored `lat`/`lng`** (`?q=lat,lng`, dropping a pin on the exact coordinates — better for lakes/trailheads whose address text geocodes poorly) and falls back to `?q=address` when no coordinates are stored. **Add Location modal**: search field filters existing global locations by name — selecting one links it to the project; a **🔍 Find a place** button (`_lpFindPlace`) reuses the check-in place picker (`openCheckIn` + `_checkinPickerCallback`, layered above the location modal via a z-index bump) — pick a place and `_lpApplyFoundPlace` fills Name + Address + lat/lng instantly, then runs a best-effort LLM enrichment pass (`placesFetchEnrichment`) to fill Phone + Website (user reviews before Save; found place is NOT written to the check-in `places` collection). "New location" section below has fields: Name, Address, **Coordinates (lat, lng — shown as two visible fields)**, Phone, Website, Contact, Notes, plus an "Add to Planning Board" checkbox that auto-creates a planning item with this location linked. Pasting a combined "lat, lng" pair (e.g. "51.16796, -115.56148" — comma or whitespace separated) into the **latitude** box auto-splits it, moving the longitude into its own box (`_lpSplitCoordPaste`, wired to the lat field's `oninput`; only fires when a complete second number is present, so typing a plain latitude is untouched). Focusing the latitude box auto-selects its existing text (`onfocus` → `select()`) so a pasted value replaces the old one in one click. The coordinate fields have a **📍 Get lat/lng** button (`_lpGetLocationCoords`) that geocodes the Address (stripping Foursquare-style "(at Cross St)" parentheticals the geocoder can't parse), then falls back to the Name if the address doesn't resolve, via `placesGeocodeLocation` (Nominatim, US-anchored) and fills the fields — this lets an **existing** location gain coordinates by editing + Save, without deleting/re-adding. Coordinates are also filled automatically by 🔍 Find a place. Locations stored in user-scoped global collection `userCol('locations')` (fields: name, address, phone, website, contact, notes, **lat, lng**); project membership tracked in `projectLocations` subcollection (locationId + cached fields incl. lat/lng). Find + search are hidden when editing an existing location; the coordinate fields + Get lat/lng button show for both add and edit. Hidden in travel mode. **Bulk import** (`⬆ Import` button next to `+ Add Location`, `_lpOpenImportModal`): a modal with a **paste box** and a **📄 Load file…** button (`_lpImportLoadFile`, reads `.csv/.txt/.tsv/.kml` text into the box). **✨ Convert with AI** (`_lpImportConvert` → `_lpImportLLMConvert`) sends the raw text to the configured LLM (`settings/llm`; OpenAI or xAI; `max_completion_tokens`, no temperature) with a strict prompt that returns a JSON array of `{name, lat, lng, notes}` — the prompt tells the model that WKT `POINT (X Y)` is **X=longitude, Y=latitude**, to copy coordinate digits exactly, and to skip non-point rows (lines/polygons/headers). Handles bare-array or `{locations|places:[...]}` shapes. Each row is validated (name required; `lat` ∈ ±90, `lng` ∈ ±180) and checked for **duplicate name** against the project's existing locations. Every valid point is **reverse-geocoded** (`placesReverseGeocode`, Nominatim, throttled ~1/sec with a "Looking up addresses… n/N" progress line) and its `display_name` used as the address (whatever Nominatim returns — a street address when one exists, else a regional label). A **preview list** (`_lpRenderImportPreview`) shows a checkbox per row with name, coordinates, and address; bad-coordinate rows are flagged red + disabled, duplicate rows are flagged and unchecked, valid non-dup rows are checked. An **Add imported locations to the Planning Board** checkbox reveals a **group dropdown** (`_lpPopulateImportGroupSelect`; existing groups, or "General (will be created)" when none) applied to the whole batch. **Import selected** (`_lpImportSelected`) creates each as a global location + `projectLocations` link (address blank unless geocoded, notes from `description`), and — when the box is checked — a planning item per location (title = location name, `locationId` set, `type: 'activity'`, `status: 'idea'`) in the chosen group, then reloads Locations (and the Planning Board).
- **Distances** (planning mode only, icon 🛣️): Reference list of travel distances between project locations. Shown as **From → To | Time | Miles | Mode** with ✏️ Edit and ✕ Delete per row. Two ways to add: (1) the **+ Add Distance** button in the accordion (`_lpAddDistanceFromAccordion`) opens the modal with **both From and To as selectable dropdowns** of the project's locations, or (2) the 🛣️ button on a planning or itinerary item that has a location (From is fixed/read-only, pre-filled from that item's location; for itinerary items To defaults to the next on-timeline item with a location). **Add/Edit Distance modal**: From (dropdown when added from accordion via `fromSelectable`, else a read-only label — changing From re-filters To via `_lpDistFromChanged`), To dropdown (project locations excluding From), Time (text, e.g. "51 min"), Miles (number), Mode (Drive/Fly/Walk/Bike), Notes, **🚗 Calculate** button. Validation: source and destination both required and must differ, plus at least Time or Miles. **Calculate** (`_lpDistCalculate`) fetches **real road distance + travel time** from the **GraphHopper Directions API** (`graphhopper.com/api/1/route`, called directly from the browser — GraphHopper is CORS-open — with the free API key from `settings/routing.graphhopperKey`). Mode → profile: Drive=car, Walk=foot, Bike=bike; Fly has no road route. Requires both locations to have `lat`/`lng` (captured by "Find a place"). Response distance (metres) → miles, time (ms) → "X hr Y min". **No LLM fallback** — on any failure (no key, missing coordinates, Fly mode, API error) it alerts and the user enters the values manually. (The old `🤖 Ask AI` LLM estimate was removed.) Distances stored in user-scoped global collection `userCol('distances')` with `fromLocationId`/`toLocationId` referencing global location doc IDs (shared across all projects; direction-agnostic lookup). Accordion shows a helper message when fewer than 2 locations are linked to the project. Hidden in travel mode.
- **People**: Chip-based contact picker (same pattern as Life Calendar events). Type partial name, dropdown filters contacts, Enter selects first match. Selected people shown as blue chips with ✕ remove button and clickable name linking to contact detail. Edit button allows adding notes. Stored as array on project doc ({name, contactId, notes}).

**Item row buttons** (planning board and itinerary, planning mode only): Clicking the **item title** expands/collapses the detail panel (no separate expand icon). On desktop the collapsed row shows: status badge, title, booking badge, location badge (📍 name — a **Google Maps link** when the location has coordinates or an address, via the shared `_lpLocBadge` helper + `_lpMapsUrl`; coordinate-preferring; `stopPropagation` so a click opens the map without toggling the item), ✏️ edit button, and 📍/🛣️ location button. On **mobile (≤640px)** the collapsed row shows only the title — status badge, location badge, booking badge, ✏️ edit, and 📍/🛣️ are hidden and instead appear at the top of the **expanded detail panel** (badges on one line, buttons on the next line), keeping the collapsed row clean. Delete lives inside the edit modal only. CSS utility classes `.lp-desktop-only` / `.lp-mobile-only` control visibility. Expanded detail panel shows location as its own row (name · clickable address → Google Maps, coordinate-preferring via `_lpMapsUrl` · clickable phone → tel:).

**Planning/Travel mode toggle**: Button in project header switches mode (stored on project doc). Travel mode hides maybe/idea/nope items, hides cost fields, hides To-Do, Locations, and Notes sections, auto-expands Itinerary and Bookings, and makes confirmed items more prominent.

**Search**: Text input at the top of the detail page filters visible content across all accordion sections — day cards, booking cards, to-do items, packing items, and notes. Hides non-matching elements in real time.

**Delete cascade**: Removes all subcollection docs (days, bookings, bookingPhotos, projectPhotos, receipts, itemPhotos, itemPhotoData, todoItems, packingItems, projectNotes, planningGroups, projectLocations) before deleting the project doc.

---

## Part 10: Thoughts

**JS files**: `js/thoughts.js`, `js/top10lists.js`, `js/memories.js`, `js/views.js`
**Routes**: `#thoughts`, `#top10lists`, `#top10list-create`, `#top10list-edit/:id`, `#memories`, `#memory-create`, `#memory-edit/:id`, `#views`, `#view/:id`, `#view-history/:viewId/:historyId`, `#views-categories`
**Nav context**: `THOUGHTS_PAGES` (amber tile on main landing; thoughts-specific nav bar with Top 10 Lists / Memories / My Views links)
**Firestore**: `top10lists`, `top10categories`, `memories`, `memoryLinks`, `memoryTags`, `views`, `viewCategories` collections; sort pref + seed flag in `userCol('settings').doc('thoughts')`

### Main Landing Tile (`#main`)
- Thoughts card appears as the 4th tile on the main landing page (2×2 grid with Yard / House / Life)
- Amber gradient (`landing-tile--thoughts`); navigates to `#thoughts`

### Thoughts Landing Page (`#thoughts`)
- Shows a grid of feature cards: Top 10 Lists, Memories, and My Views
- **Top 10 Lists (x)** tile: displays the live count of created lists; navigates to `#top10lists`
- **Memories (x)** tile: displays the live count of memories; amber gradient; navigates to `#memories`
- **My Thoughts (x)** tile: displays the live count of all thoughts; teal gradient (`landing-tile--views`); navigates to `#views`
- thoughtsNav bar shows on all Thoughts pages: Top 10 Lists / Memories / My Thoughts links
- Breadcrumb: _(none — top-level page)_

### Top 10 Lists Page (`#top10lists`)
- **Sort control**: dropdown (Newest First / Oldest First / A–Z / **By Category**) + Sort button
  - Selection is saved to `userCol('settings').doc('thoughts')` → `top10SortPref` and persists across devices
- **Accordion list** of all Top 10 Lists:
  - **Flat sort** (Newest / Oldest / A–Z): single-level accordion, one item per row
  - **By Category**: two-level nested accordion — outer groups are categories (None first, then alpha) with list count shown; inner items are lists
  - **Collapsed**: list name + category badge (gray "None" or indigo named category) + **✎ edit icon** (always visible)
  - **Expanded**: same header plus **≡ notes toggle icon** (only visible when expanded, only rendered if any item has notes); body shows description (if any) + read-only preview of ranks 1–10
    - **✎ edit icon** navigates to `#top10list-edit/:id`
    - **≡ notes toggle**: clicking shows/hides item notes inline below each rank row (only items with notes show anything); icon highlights when active
  - Returning from create/edit: the saved list is auto-expanded (in By Category mode, the outer group also auto-expands)
- **"Manage Categories"** link at bottom — toggles inline Manage Categories panel:
  - Lists all categories with Edit / Delete buttons per row
  - Edit: unlocks the name input, swaps buttons to Save / Cancel
  - Delete: confirms, removes category from Firestore, moves affected lists to None, re-renders
  - Add field + Add button at bottom to create a new category
- On first load, three default categories (Books, Movies, Music) are seeded into `top10categories`;
  a `categoriesSeeded` flag is written to `userCol('settings').doc('thoughts')` to prevent re-seeding
- Breadcrumb: Thoughts › Top 10 Lists

### Create / Edit Page (`#top10list-create` / `#top10list-edit/:id`)
Both routes share the `page-top10list-edit` HTML section.

**Fields**:
- Name (required)
- Description (optional textarea)
- **Category** (select): None + seeded/user categories + "+ Add New Category…"
  - Choosing "+ Add New Category…" shows an inline input; Add saves to Firestore, inserts into select and selects it; Cancel restores prior selection

**The List — 20 ranked slots**:
- Always 20 slots visible; empty slots are allowed; no adding beyond 20
- **Drag-and-drop reorder** via SortableJS (touch-friendly); drag handle `⠿` on each row
- Ranks re-number automatically after every drag
- **"Runners Up" separator** (non-draggable) always sits between rank 10 and rank 11; repositions after drag
- **Note icon (✎)** per row:
  - Gray = no notes; **green** = notes text exists
  - Click → inline area expands below the row with: multi-line notes textarea + **URL input** (one link per item, optional)
  - **Save** button commits both note text and URL, collapses; **Cancel** restores previous values; **Escape** key also cancels
- **Delete List** button (edit mode only) — confirm dialog before deleting
- Save → writes to Firestore (including `categoryId`), returns to `#top10lists` with the saved list auto-expanded
- Cancel → returns to `#top10lists` without saving
- Breadcrumb: Thoughts › Top 10 Lists › New List (or Edit List)

### Firestore: `top10lists`
| Field | Type | Notes |
|-------|------|-------|
| title | string | Required |
| description | string | Optional |
| categoryId | string\|null | FK → `top10categories`; null = "None" |
| items | array | 20 `{title, notes, url}` objects in rank order |
| createdAt | timestamp | |
| updatedAt | timestamp | |

### Firestore: `top10categories`
| Field | Type | Notes |
|-------|------|-------|
| name | string | Category name |
| createdAt | timestamp | |

---

## Part 10a: Memories

**JS file**: `js/memories.js`
**Routes**: `#memories`, `#memory-create`, `#memory-edit/:id`
**Firestore**: `memories`, `memoryLinks`, `memoryTags`
**Plan document**: `MemoriesPlan.md`

### Memories List Page (`#memories`)
- Header: "Memories" + **💭 I remember…** + "+ New Memory" button + "In Progress only" filter toggle
- **Tag filter**: a row of chips under the header — **All** plus one chip per tag in use on the memories shown (mine and Shared with me), each with a count, e.g. `seed (12)`. Picking a tag shows only memories with it (own list and Shared with me block); **All** clears it. Combines with In Progress only (counts follow that toggle). The choice is kept in a module variable (`_memTagFilter`) while moving list ↔ memory (session only; not reset by reloading the list)
- **Share all…** button (shares all memories; shows "Sharing all…" once shared) and a **Shared with me** block above the list — see Shared Spaces T1
- Breadcrumb: Thoughts › Memories
- Each row: drag handle (left) · **In Progress** badge (if `inProgress: true`) · title · date text (subdued)
- Rows are **draggable** via SortableJS; drag updates `sortOrder` float on the moved doc only — zero other writes
- "In Progress only" toggle hides rows where `inProgress !== true`
- Clicking a row navigates to `#memory-edit/:id`

### Quick "I remember…" capture
- **💭 I remember…** button on the Memories list header and on the home screen (under Check In) → modal with one multi-line box, 🎤 Speak (`initVoiceToText`), Save / Cancel; empty text can't be saved (`memQuickOpen`/`memQuickSave` in memories.js)
- Save creates one `memories` doc: `body` = text as typed; `title` = first sentence, or first ~60 chars cut at a word boundary + "…"; `tags: ['seed']` (the `seed` tag is added to `memoryTags` where the memory lives if missing); `inProgress: true`; no date (`precision ''`, `sortDate null`, `dateText ''`); `sortOrder` at the bottom; other fields default as for a new memory. Goes where "+ New Memory" goes (my All-memories share when shared). Shows a "Saved" toast and stays on the current page (the list refreshes if open)

### New Memory Flow (`#memory-create`)
- Shows a single title input; no Firestore write until title is filled and blurred (or Enter pressed)
- On blur with non-empty title: creates Firestore doc, does `history.replaceState` to `#memory-edit/:id`, transitions to edit page without a visible navigation event
- Cancel navigates back to `#memories` with nothing saved

### Memory Edit Page (`#memory-edit/:id`)
- Always editable — no separate view/read mode
- Breadcrumb: Thoughts › Memories › [title]
- Fields (top to bottom): Title · In Progress checkbox · When (date picker, see below) · Date note · Location · Places · Tags · Body textarea · People chips · URLs · Linked Memories
- **Tags**: pill checkboxes (alphabetical); tap to toggle; "Add tag..." inline input creates new tag on Enter (stored in `memoryTags`, applied immediately); tags saved immediately on change (not debounced)
- **@-mentions**: type `@Name` in the body textarea; autocomplete dropdown shows only contacts flagged "Include in quick mentions"; type `@@Name` to search the full contact list; Tab or Enter picks first result; tapping an item selects it; selected contacts shown as teal chips (clickable links to `#contact/:id`) below the People section header; chips populated from `userCol('people')`; stored as `mentionedPersonIds[]`
- **Free-form names (++ trigger)**: type `++Name` or `++"Full Name"` in the body; on space/punctuation the `++` prefix is stripped from the textarea and an amber chip is added below; × button removes the chip; names deduplicated case-insensitively; stored as `mentionedNames[]`; People section hidden until at least one chip exists; full scan runs on blur to catch anything not followed by a space
- **Linked Memories**: "Linked Memories" section always visible on edit page; each link shows the other memory's title + dateText as a clickable link (navigates to that memory's edit page) with an × unlink button; "Link a Memory" button opens a picker modal with a live search input filtering all memories (excluding current and already-linked); clicking a row in the picker creates a `memoryLinks` doc and closes the modal; links are bidirectional — one doc serves both sides; unlinking deletes the `memoryLinks` doc only (memory docs are untouched)
- **Help button** (`?`, top-right): opens modal explaining the When picker, `@mention`, and `++Name` shortcuts
- **Speak button** above body textarea: toggles Web Speech API continuous recognition; button turns red ("🔴 Listening...") while active; transcribed text is appended to the body with smart capitalization and spacing; hidden if browser doesn't support speech recognition; reuses `initVoiceToText()` from journal.js
- **URLs**: "Links" section always visible on edit page; each entry shows 🔗 label (or raw URL if no label) as a clickable link + pencil edit button + × delete; pencil or "+ Add URL" opens an inline form (label + URL inputs, Save/Cancel); URLs saved immediately on add/edit/delete (not debounced); stored as `urls[]` array of `{label, url}`
- **Auto-save**: debounced 1.5 s after last keystroke; saves title, body, the When fields (precision/when/approx/endYear/endMonth/ongoing/sortDate/dateText), dateNote, location, inProgress, mentionedPersonIds, mentionedNames (URLs save immediately on change)
- **Cancel**: if new memory → confirm "Discard this memory?" → delete doc → `#memories`; if existing → confirm "Discard your changes?" → restore original → `#memories`
- **Delete**: confirm → delete memory doc + all `memoryLinks` referencing it → `#memories`

### When — the shared date picker (`js/fuzzydate.js`)
- Timeline events and Memories use the **same date code**: precision menu (**Exact day**, **Month**, **Season**, **Year**, **Decade**, **Range (not sure)**; Memories also have **No date / can't remember** first — a new memory starts there), the boxes for the picked precision, **~ About**, and **Lasted a while** → **Ended** (month optional + year, or **Still going**). Element ids are `<prefix>` + `Precision`, `WhenFields`, `Approx`, `Span`, `EndMonth`, `EndYear`, `Ongoing`, … (prefix `tl` on Timeline, `memWhen` on Memories).
- Helpers: `fdSortDate`, `fdWhenText(e, birth)` (display words, `~` prefix, end, optional age), `fdAgeText`, `fdParseDate` (1/2/1968 style), widget `fdWidgetHtml` / `fdWidgetWire` / `fdWidgetRead` / `fdWidgetSetDisabled`. A year must have four digits (1000–2200) to count.
- Memories: the picker is drawn into `#memoryEditWhen`; any change auto-saves (1.5 s). A date that is not complete yet (e.g. a half-typed year) saves as "no date" until it is, and the boxes keep what was typed. **Date note** (`dateNote`) is a plain text box under it. View-only shared memories lock the picker. A memory saved before the picker existed (only `dateText`) shows that text in the date note.
- The Timeline merges memories using their `precision`/`when`/`sortDate`, so ages and "Fall 1987" style text match events.

### Sort Order
- `sortOrder` is a float stored per document (initial gap: 10000 per item)
- Drag assigns midpoint float between neighbors — never updates any other document
- New memories (no date yet) inserted at bottom (`lastSortOrder + 10000`)
- When the **When** boxes change and focus leaves them, the new `sortDate` is read from the picker and, only if it differs from the last one, `sortOrder` is recalculated to slot the memory in the correct chronological position among existing memories (no date → bottom)
- There is no text parser any more: the date is picked, not typed (see **When — the shared date picker** below)
- Rebalance runs automatically if a gap collapses below 0.0001

### Data Model

#### `memories`
| Field | Type | Notes |
|---|---|---|
| `title` | string | Required; shown in list |
| `body` | string | Free-form narrative (can be very long) |
| `precision` | string | `''` (no date) \| `day` \| `month` \| `season` \| `year` \| `decade` \| `range` — same as `timelineEvents` |
| `when` | map | `{year, month, day, season, decade, part, toYear}` — same as `timelineEvents` |
| `approx` | bool | "~ About" |
| `endYear`, `endMonth`, `ongoing` | number, number, bool | optional end of a span ("Lasted a while") |
| `dateText` | string | Generated display words, e.g. "~ Fall 1987 – 1988" (no age); `''` when there is no complete date |
| `dateNote` | string | Optional free text in the user's own words ("the summer after Dad retired"); display/search only, never sorted on |
| `sortDate` | string\|null | Earliest possible date (YYYY-MM-DD) from the picker — used for sort placement and the Timeline |
| `sortOrder` | float | Manual drag order |
| `location` | string | Free-form text |
| `places` | `{id, name}`[] | Linked saved places (`placepicker.js`, multi). `name` is the name when picked, refreshed from the live place when it can be opened; shown as chips (name links to `#place/:id` for my own memories, plain on shared ones). View-only memories lock the picker. Search/new places go through `placesSearchByName` / `placesSaveNew` / `placeCol().add` |
| `tags` | string[] | Tag names (lowercase); assigned from global `memoryTags` collection |
| `mentionedPersonIds` | string[] | Contact IDs from @-mentions (M5) |
| `mentionedNames` | string[] | Free-form names from ++Name (M6) |
| `urls` | object[] | `{label, url}` pairs (M7) |
| `inProgress` | boolean | Default `true`; uncheck when done |
| `createdAt` | timestamp | |
| `updatedAt` | timestamp | |

#### `memoryLinks`
| Field | Type | Notes |
|---|---|---|
| `memoryIds` | string[2] | Always `[smallerId, largerId]` — sorted for uniqueness |
| `createdAt` | timestamp | |
- Doc ID: `${minId}_${maxId}` — idempotent, prevents duplicates
- Query with `array-contains` to find all links for a memory
- Bidirectional by nature: one record serves both sides

#### `memoryTags`
| Field | Type | Notes |
|---|---|---|
| `name` | string | Tag name |
| `createdAt` | timestamp | |

---

## Part 10c: My Thoughts

**JS file**: `js/views.js`
**Routes**: `#views`, `#view/:id`, `#view/new`, `#view-history/:viewId/:historyId`, `#views-categories`
**Firestore**: `views` collection; `views/{id}/history` subcollection; `viewCategories` collection (with `thoughtType` field + `subcategories` subcollection per major category)

A personal thought journal — record, edit, and historically track opinions, reflections, advice, and reviews. Each thought has a **type**: View, Reflection, Advice, or Review.

### Thought Types
| Type | Purpose |
|---|---|
| **View** | Personal opinions and stances on topics |
| **Reflection** | Personal essays on experiences, books, people that shaped you |
| **Advice** | Guidance you would pass on to others |
| **Review** | Reviews of books, movies, experiences, etc. |

### Category System
- Two-level hierarchy: **Major Category** → **Subcategory**
- Categories are **scoped by type** — each `viewCategories` doc has a `thoughtType` field; the category dropdowns only show categories matching the current thought's type
- 5 seeded major categories (type: `view`): Politics & Society, Personal Beliefs, Life & Family, Practical, Other
- Every major category always has a **General** subcategory (isDefault:true, order:0, protected from deletion)
- Seeding runs once on first `#views` load; subsequent visits skip if categories already exist
- Category management page at `#views-categories`

### Thoughts List Page (`#views`)
- Header: "My Thoughts" + "+ New Thought" button
- **Share all…** button and a **Shared with me** block above the accordion — see Shared Spaces T2
- **Type tabs**: View / Reflection / Advice / Review — clicking a tab filters the accordion to show only thoughts of that type (and their type-specific categories); defaults to View
- Search bar: live filter by title and short version within the current type tab; matching accordions auto-expand; "No thoughts match '…'" message; clearing collapses all back to default
- **Two-level accordion**: major categories (filtered to current type) are outer; subcategories are inner
  - Each shows count in parens; empty categories/subcategories are hidden
- **Thought cards**: title, date (currentDate), short version preview, type badge, history badge (if `historyCount > 0`)
- Footer: "Manage Categories" link → `#views-categories`
- Breadcrumb: Thoughts › My Thoughts

### New Thought Page (`#view/new`)
- Form order: **Type** (required) first — drives which categories load; then **Major Category** (required) and **Subcategory** (defaults to General); then **Title** (required)
- Category dropdowns are disabled until a type is selected; switching type reloads categories for the new type
- "Create Thought" button enabled only when type + title + major category are all filled
- **"✨ Ask AI For a Topic" button**: shown below title only when LLM is configured; prompts are tailored to the selected type
  - AI Topics modal: 10 suggested titles for chosen category/subcategory
  - **"🔄 Get 10 Different Ones"**: re-prompts excluding all prior suggestions
  - Selecting a suggestion populates the title field and closes the modal
- "Create Thought" → writes doc to `views` collection with `thoughtType` field → navigates to `#view/{id}`
- Breadcrumb: Thoughts › My Thoughts › New Thought

### Thought Detail Page (`#view/:id`)
- All fields editable in-place; each has its own Save button
- **Title**: inline input + Save button; saving also updates breadcrumb label
- **Type**: shown as a read-only colored badge (not editable after creation)
- **Category row**: Major Category + Subcategory dropdowns (filtered to the thought's type); changing either auto-saves
- **Archive/Update button** (label varies by type): enabled when `currentDate` is NOT today
  - View: "I've Changed My View" / Reflection: "Update My Reflection" / Advice: "Update My Advice" / Review: "Update My Review"
- **Delete** button: confirms then batch-deletes `history` subcollection + thought doc → navigates to `#views`
- **Short Version**: textarea (500-char cap, live counter) + Save button
- **Long Version**: large textarea + Save button; auto-saves on blur if changed; shows "Current since [date]"
- **Links section**: list of `{label, url}` pairs in `urls[]`; Add/Edit/Delete; saves immediately
- **Previous Versions section**: list of archived dates, newest first; each row has date link → history page + delete button
- Breadcrumb: Thoughts › My Thoughts › [title]

### Archive Previous Version Modal
- Opens pre-filled with current short and long version (both editable)
- Modal title reflects the thought type (e.g., "I've Changed My View" for View type)
- Optional "What prompted this change?" textarea
- On Save: archives to `views/{id}/history` with `archivedAt`; updates `currentDate`; increments `historyCount`; reloads page

### Historical Version Page (`#view-history/:viewId/:historyId`)
- Read-only — no edit controls
- Shows: current (global) title, "Archived [date]" label, "Previous Version — Read Only" badge
- Sections: "What prompted this change?" (if present), Short Version, Long Version
- Back button → `#view/{id}`; Delete button (confirm) → removes doc, decrements `historyCount`, redirects to `#view/{id}`
- Breadcrumb: Thoughts › My Thoughts › [title] › [archived date]

### Firestore Data Model
| Field | Type | Notes |
|---|---|---|
| `title` | string | global — never versioned |
| `thoughtType` | string | `view` / `reflection` / `advice` / `review` |
| `shortVersion` | string | 500-char cap |
| `longVersion` | string | auto-saves on blur |
| `urls` | array of {label, url} | links, not versioned |
| `categoryId` | string | major category doc ID |
| `subcategoryId` | string | subcategory doc ID |
| `historyCount` | number | incremented on archive |
| `currentDate` | timestamp | set on create; updated on archive |
| `createdAt` / `updatedAt` | timestamp | standard |

History subcollection (`views/{id}/history`): `shortVersion`, `longVersion`, `archivedAt` (timestamp), `prompt` (optional string).

`viewCategories` docs: `name`, `order`, `thoughtType` (scopes category to a thought type), `createdAt`.

### Backup
- `views` collection (with `history` subcollection per doc) included in `BACKUP_DATA_COLLECTIONS` in `settings.js`
- `viewCategories` collection (with `subcategories` subcollection per doc) included in `BACKUP_DATA_COLLECTIONS`

### Category Maintenance Page (`#views-categories`)
- Breadcrumb: Thoughts › My Thoughts › Manage Categories
- **Type selector tabs** at top (View / Reflection / Advice / Review) — switching type reloads to show only categories for that type
- Lists major categories (filtered to selected type) with their subcategories; General always first in each major
- **Major category rows**: drag handle (⋮), name, Rename + Delete buttons; all draggable to reorder
- **Subcategory rows**: drag handle (⋮), name, Rename + Delete buttons (no drag / no delete on General)
- **General row**: "default" badge, Rename only, always stays first
- **+ Add Subcategory** button under each major: `prompt()` for name → creates doc
- **+ Add Major Category** button at bottom: `prompt()` for name → creates major cat doc stamped with current type + auto-creates General subcategory
- **Rename**: inline — clicking Rename replaces name span with input; Enter/blur saves, Escape cancels
- **Delete subcategory**: checks if any thoughts assigned; if yes: warns "X thoughts will be moved to General. Continue?" and batch-moves them; then deletes sub doc
- **Delete major category**: blocked (alert) if any thoughts have `categoryId == catId`; otherwise batch-deletes all subcollection docs + major doc
- **Drag-and-drop reorder**: HTML5 drag; majors reorder among majors; subs reorder within their major only; `order` fields updated in Firestore on drop

---

## Part 10b: AI / LLM Features

**Plan documents**: `Chat.md`, `SecondBrain.md`

### Settings (`settings.js`)
LLM is configured per-user in `userCol('settings').doc('llm')`:
- `provider`: `openai` or `xai`
- `apiKey`: user's personal API key (stored behind auth, not in localStorage)
- `model`: optional override (defaults: `gpt-4o-mini` for OpenAI, `grok-3` for xAI)

Foursquare Places API key stored in `userCol('settings').doc('places')`:
- `foursquareApiKey`: API key entered by user in Settings → General → Places (Foursquare) card
- Saved/loaded with the same pattern as the LLM key; a Test button verifies the key with a live NYC coffee search

#### Google Calendar Integration

Syncs Yard Calendar (`calendarEvents`) and Life Calendar (`lifeEvents`) events to Google Calendar for native phone reminders. Configured in **Settings → General → Google Calendar**.

**Dual-mode architecture:**
- **Mode 1 (no Client ID):** An "Add to Google Calendar" deep link button appears on every Yard and Life Calendar event card. Clicking opens Google Calendar pre-filled with the event. User saves manually; GCal handles reminders.
- **Mode 2 (Client ID configured + connected):** Full auto-sync — events are created, updated, and deleted in GCal automatically whenever changed in Bishop. A dedicated named calendar ("Bishop" by default, user-configurable) is created in Google Calendar.

**Settings fields** (`userCol('settings').doc('googleCalendar')`):
- `clientId`: Google OAuth 2.0 Client ID
- `calendarName`: Name of the dedicated GCal calendar (default: "Bishop")
- `defaultReminderMinutes`: Lead time for reminders (default: 1440 = 1 day)
- `accessToken`: Short-lived OAuth access token
- `tokenExpiry`: Unix timestamp when access token expires
- `gcalCalendarId`: Google Calendar ID of the Bishop calendar
- `connected`: Boolean — whether OAuth has been approved

**OAuth flow:** Uses Google Identity Services (GIS) library. Silent re-auth (no popup) attempted on token expiry; full consent screen only shown on first connect or after access revocation. Soft disconnect — clears token locally, GCal events and stored event IDs preserved for seamless reconnect.

**Stalled-connection detection:** Both `gcalEnsureToken()` (silent re-auth) and `gcalConnect()` (full consent) race the GIS callback against a timeout (`_gcalRequestToken()` — 12s silent, 15s consent) since a config error like `origin_mismatch` renders a Google-hosted error page that never posts back to the app (cross-origin — the page's content can't be read). On timeout, `_gcalShowOriginErrorModal()` opens `gcalOriginErrorModal`, showing likely-cause text plus the 4-step fix (re-add the app's origin under Authorized JavaScript origins in Google Cloud Console). Throttled to once per 60s so repeated background sync attempts don't stack modals. Silent-path timeout also marks `connected: false` so subsequent syncs skip network calls until the user reconnects.

**Sync behavior (Mode 2):**
- **Yard Calendar** (implemented): all-day GCal events by default. One-time events use `gcalEventId`; recurring events use `gcalEventIds` map (`{ "YYYY-MM-DD": "gcalEventId" }`) — each occurrence synced as a separate GCal event. Sync window: 12 months (10 years for yearly events). Hooks: create, edit, delete, complete, cancel occurrence, reschedule. Completed occurrences get "✓ " title prefix. Cancelled occurrences are deleted from GCal. If event has `startTime` field (ADD_REMINDER with explicit time), creates a timed GCal event instead of all-day (30-min duration). If event has `reminders` array field, that overrides `defaultReminderMinutes` for that event.
- **Life Calendar** (implemented): timed GCal events if `startTime` set; all-day if not. Multi-day if `endDate` set. Uses `gcalEventId` (no recurring events). Hooks: create, edit (including status changes), delete. Status prefix: `attended` → "✓ Title", `didntgo` → "✗ Title", `upcoming` → plain title. Description + "Category: X" if category set. Location resolved from `locationContactId` (contact name) or `location` text field.

**Recovery / Sync All (implemented):** `gcalSyncAll()` queries all upcoming one-time yard events (`date >= today`), all recurring yard events, and all upcoming life events (`startDate >= today`), then calls `gcalSyncYardEvent` / `gcalSyncLifeEvent` on each. Shows a progress toast and a final "Synced N events" summary toast. Disables the Sync All button during the run. On calendar-level 404 during the loop, calls `gcalHandleCalendarNotFound()` (which recreates the calendar and re-runs Sync All). **Recreate Calendar** button wipes all `gcalEventId`/`gcalEventIds` fields, creates a new GCal calendar, and calls Sync All. **First-Connect Prompt:** after OAuth success, counts upcoming events without a `gcalEventId`; if > 0, shows a confirm dialog warning about potential duplicates; Yes → Sync All, No → user can trigger manually later.

**Firestore additions:** `gcalEventId` (string|null) and `gcalEventIds` (map|null) on `calendarEvents` docs; `gcalEventId` (string|null) on `lifeEvents` docs.

#### Backup & Restore
Two separate backup files — **data** (all Firestore collections) and **photos** (Base64 image data from the `photos` collection).

**Data backup** covers all top-level `userCol()` collections defined in `BACKUP_DATA_COLLECTIONS` (67 collections spanning Yard, House, Garage, Vehicles, People, Health, Life, Thoughts, and Misc). Additionally, `lifeProjects` subcollections (`bookingPhotos`, `bookings`, `days`, `itemPhotoData`, `itemPhotos`, `packingItems`, `planningGroups`, `projectLocations`, `projectNotes`, `projectPhotos`, `receipts`, `todoItems`) are embedded inside each project's backup entry under a `subcollections` map, so vacation itineraries, bookings, and packing lists are fully preserved.

**Restore** reads the backup JSON, deletes then rewrites each collection. For `lifeProjects`, subcollections under each project doc are deleted first (to avoid orphans), then rewritten from the `subcollections` map in the backup entry.

**Photos backup** is a separate file (can be large) — downloads just the `photos` collection.

**Backup reminder (home page banner)** — nags on the desktop home page (`#main`) when backups get stale.

#### Offline Trip Mode (`offline-sync.js`)
For trips with no signal for days or weeks, where the automatic Firestore caching (which only holds recently-viewed data) isn't reliable enough. Settings → **Offline Trip Mode**:

- **Go Offline** — requires the installed home-screen app (checked via `display-mode: standalone` / `navigator.standalone`; refuses with an explanatory alert otherwise, since a regular browser tab's local data can be cleared by the browser after a few days of inactivity). Reuses `backupReadCollections(BACKUP_DATA_COLLECTIONS)` plus `backupReadCollections(['photos'])` — the same collection list Backup & Restore uses — to pull a full copy of the user's data into Firestore's local cache, then calls `firebase.firestore().disableNetwork()` to force the app to stop attempting any network calls. Sets `localStorage.bishopOfflineMode = 'true'`.
- **Go Online** — calls `firebase.firestore().enableNetwork()`, which reconnects and lets Firestore's normal offline write queue flush automatically. Clears the `bishopOfflineMode` flag.
- Firestore's local cache size is set to unlimited (`cacheSizeBytes: CACHE_SIZE_UNLIMITED` in `firebase-config.js`) so nothing gets evicted no matter how long the device stays offline.
- On every app load, `firebase-config.js` re-applies `disableNetwork()` if `bishopOfflineMode` is still set in `localStorage`, since that setting doesn't persist across reloads on its own.
- The shared `#offlineBanner` (previously driven only by `navigator.onLine` in `app.js`) is now driven by `offline-sync.js`, and shows a distinct message for deliberate Offline Trip Mode vs. an ordinary loss of signal.

**Read-only lock (modal-based coverage):** `userCol('settings').doc('offlineMode')` holds the shared lock flag (`{active, device, startedAt}`), written by `goOffline()` before disconnecting and cleared by `goOnline()`. `offlineLockInit()` (called once from `initApp()` in `app.js`) keeps a live `onSnapshot` listener on this doc so every open session — this device included — reacts immediately, without a reload. `applyDataLock()` decides whether *this* session should actually be locked: the device that itself went offline (`isOfflineModeActive()` true) is exempt from its own lock and stays fully editable; every other session gets `body.classList.add('data-locked')`.

**Visual layer (most of the app):** every modal shares the `.modal-overlay` wrapper, so `body.data-locked .modal-overlay .btn-primary` (in `css/styles.css`) hides every modal Save button app-wide, and `body.data-locked .btn-danger` hides every Delete button app-wide — inline list-card deletes included, not just modal ones — since that class is used consistently for destructive actions only (`#forceUnlockRow`'s own button is explicitly excluded). Modals still open normally while locked, so existing data can still be viewed — only saving/deleting is visually blocked.

**Enforcement layer (the entire app, guaranteed):** every Firestore write is additionally blocked at the source, regardless of whether its trigger button happens to be visually hidden. `userCol()` in `firebase-config.js` now returns `_guardFirestoreRef(_rawUserCol(name))` — a `Proxy` that intercepts `add`/`set`/`update`/`delete` on the returned reference (and recursively re-wraps anything returned by `doc()`/`collection()`/`where()`/`orderBy()`/etc., so a write is caught no matter how deep a chain it's reached through) and rejects with `dataLockedAlert()` if `isDataLocked()` is true. `db.batch()` is separately monkeypatched so a batch's queued writes are blocked at `.commit()` time (a batch's `set`/`update`/`delete` calls happen on the batch object, not on a reference the Proxy can see). `_rawUserCol()` is the original, unwrapped helper — used only by `offline-sync.js`'s own lock-flag reads/writes, which must never be blocked by the lock they themselves manage.

Net effect: features that add records via their own inline "type it, tap +Add" controls instead of a modal Save button (Investments/Stock Analyzer, Checklists, Life Projects, Journal, Health, Notes, Legacy, Memories, Neighbors, Views, Exercise, Budgets, and others) aren't visually greyed out, but clicking them while locked can't actually write anything — `dataLockedAlert()` fires instead. Known residual gap: Firebase **Storage** writes (used only by the optional encrypted Private vault for file blobs, not by any Firestore-backed feature) are not covered by this guard, since they don't go through `userCol()`.

**Force Unlock:** a `#forceUnlockRow` button in the Offline Trip Mode section, shown only while this session is locked, calls `forceUnlockOfflineData()` — after a `confirm()` warning, it clears the shared lock flag directly, for when the device that went offline can't come back to clear it itself (lost, dead, forgot).

- **State** lives in `settings/main` so it is consistent across every device on the account:
  - `lastBackupAt` — ISO string, stamped by `backupRecordCompleted()` at the end of `runBackup()`
  - `backupSnoozeUntil` — ISO string; the banner stays hidden until this moment passes
  - `backupSnoozeDays` — the snooze length the user last chose, re-used as the pre-filled default
- The `settings/main` doc is cached in `window._settingsMain` by `initAppName()` at startup, so the per-visit check costs no extra Firestore read. The cache is updated in place on backup/snooze so the banner reacts without a reload.
- **Trigger**: `backupReminderRender()` runs from the `#main` route handler in `app.js` on every home page visit. The banner shows when `lastBackupAt` is missing (never backed up → shows immediately) or older than `BACKUP_REMINDER_DAYS` (7, hardcoded), **and** `backupSnoozeUntil` is in the past.
- **Desktop only** — suppressed below `BACKUP_DESKTOP_MIN_PX` (768), since a backup downloads a file.
- **Banner contents**: warning text ("You have never backed up your data." / "Your last backup was N days ago."), a **Back Up Now** link to `#backup`, and a snooze control — a number input (default `BACKUP_SNOOZE_DEFAULT` = 3, clamped 1–365) plus a **Snooze** button. `backupReminderSnooze()` writes both `backupSnoozeUntil` and `backupSnoozeDays`, so the number entered becomes the new default.
- Running a backup clears `backupSnoozeUntil` (the countdown restarts).
- **Last backup display** on the Backup page prefers the per-browser localStorage string, falling back to `lastBackupAt` from Firestore when localStorage is empty (fresh browser / cleared cache), so a backup taken on another machine still shows.
- **Next reminder line** on the Backup page (`#backupNextReminderMsg`, directly under the last-backup line) states when the banner will next appear: the snooze expiry marked `(snoozed)`, `lastBackupAt + 7 days`, or `showing now (never backed up)` / `showing now (backup overdue)` when it is already up. `backupLoadReminderMsg()` re-reads `settings/main` on page load (so a snooze set on another device is reflected) and refreshes the cache; `backupRenderReminderMsg()` draws from the cache alone and is called after a backup or snooze so the line updates live without another read.
- **Key functions** (all in `js/settings.js`): `backupFormatDate()`, `backupRecordCompleted()`, `backupDaysSince()`, `backupReminderRender()`, `backupReminderSnooze()`, `backupLoadReminderMsg()`, `backupRenderReminderMsg()`.

### Chat (`chat.js`)
Simple conversational AI interface.

**Route**: `#chat`

- Free-form text input with optional image attachment
- Responses rendered as markdown (via Marked.js)
- Ephemeral — no conversation history stored in Firestore
- Use cases: plant identification, general yard/home questions, advice

### SecondBrain (`secondbrain.js`, `sbissues.js`)

**Plan document**: `SecondBrain.md`

Natural language command interface for logging anything hands-free.

**Route**: `#secondbrain` (accessed via nav)

**Input**: Text field or voice input. Optional photo attachment.

**Flow**:
1. User types or speaks a command (e.g., "I sprayed herbicide on the front yard today")
2. App sends command + full entity context (all zones, plants, vehicles, etc. by name+ID) to LLM
3. LLM returns a JSON `{action, payload}` describing what to do
4. App shows a **confirmation screen** with editable fields
5. User reviews and confirms (or edits) → app writes to Firestore
6. App navigates to the relevant entity detail page

**Confirmation screen**: Shows all detected fields. Unknown entities (e.g., a chemical not in the list) are flagged for user confirmation. Chemicals shown as checkboxes.

**Supported actions**:

| Action | What it does |
|--------|-------------|
| `LOG_ACTIVITY` | Logs an activity to a zone, plant, weed, vehicle, house entity |
| `ADD_JOURNAL_ENTRY` | Creates a journal entry |
| `ADD_CALENDAR_EVENT` | Creates a calendar event (recurring/one-time chore; not for "remind me") |
| `ADD_REMINDER` | Sets a time-based reminder. Routes to `calendarEvents` (yard/house) or `lifeEvents` (no entity / person). Stores `startTime` (HH:MM) and `reminders` array ([{method,minutes}]) on the doc. Date-only → dual GCal reminders (1440 min + 5 min at 9am); timed → 5 min only. Triggers GCal sync immediately via `gcalSyncYardEvent` or `gcalSyncLifeEvent`. |
| `ADD_PROBLEM` | Logs a problem/concern to an entity |
| `ADD_IMPORTANT_DATE` | Adds a birthday/anniversary to a person |
| `LOG_MILEAGE` | Adds a mileage log entry to a vehicle |
| `ADD_FACT` | Adds a fact (key/value) to an entity |
| `ADD_PROJECT` | Creates a project on an entity |
| `ADD_TASK` | Creates a quick task on a zone, plant, vehicle, room, or item (same Firestore write as `ADD_PROJECT`; triggered by "add a task / to-do" phrasing) |
| `LOG_INTERACTION` | Logs a people interaction |
| `ADD_WEED` | Creates a new weed record |
| `ADD_TRACKING_ENTRY` | Logs a journal tracking value |
| `LOG_EXERCISE` | Logs a personal exercise activity to `exerciseActivities`. LLM matches type name from `exerciseTypeNames` context list (case-insensitive), falls back to "Other" (auto-created if missing). Duration parsed from natural language: 4-digit MMSS (e.g. "5303" → 53:03), ambiguous short numbers inferred from activity/distance context (e.g. "107" for a 5-mile run → 1:07:00 = 67 min). Confirm screen: type dropdown (editable), date, duration (MM:SS display, editable), miles, calories, comment. Navigates to `#exercise-activities` on confirm. |
| `ADD_THING` | Creates a house thing |
| `ATTACH_PHOTOS` | Attaches photos to an entity |
| `ADD_NOTE` | Adds a note to a notebook. Routes to user's configured default notebook unless they explicitly name one in the command. Does NOT infer notebook from note content. |
| `ADD_DEV_NOTE` | Sends developer feedback to the shared `sharedDevNotes` collection. Only triggers on explicit developer-feedback phrases ("note to dev", etc). Confirm screen includes a "Save to" notebook redirect dropdown — selecting a notebook saves to the user's notes instead (with photo support). |
| `CHECK_IN` | Opens the check-in form for a named or GPS-based place (short-circuit — no Firestore write; navigates to the check-in form) |
| `ADD_BUCKET_ITEM` | Saves a place/trail/town/country/event the user wants to visit someday to `bucketList` (`source: 'quicklog'`). Confirm screen edits name, type, country, state, city, why and notes; timing is shown read-only (edit later from the item). The payload goes through the same cleanup as the screenshot import (`_blimpNormalizeItem`: unknown type → Other, bad months/dates/URLs dropped) and `_blBuildDocFromItem`, so spelling of country/region/city matches existing items. Attached QuickLog photos become photos on the item. The confirm screen warns when the name looks like an item already on the list (`blFindSimilar`; the list is loaded in the background and the warning redrawn). The map pin is looked up in the background after saving. Navigates to the new item. The prompt separates it from `ADD_PERSONAL_EVENT` (firm dated plans) and `CHECK_IN` (physically there now), and includes the shared Bucket List category guide (`blKindGuide`) and place-naming rules (`blPlaceRules`) plus place-aware timing (local seasons, next upcoming occurrence). |
| `QUERY_BUCKET_LIST` | Read-only: opens the Bucket List filtered by place (country/region/city), type, month (1-12 or "now"), status, or text ("what do I want to see in Ireland?"). Confirm screen shows the interpreted filters with a **Show Me** button and no Done button; calls `bucketListShowFiltered()`. No Firestore write. |
| `UNKNOWN_ACTION` | LLM could not determine intent — no action taken |

**Context**: Includes zones, plants, people, vehicles, weeds, chemicals, house/garage/structures hierarchy, notebooks, lifeCategories, trackingCategories, and `exerciseTypeNames` (non-archived type names for `LOG_EXERCISE` matching). Context cached 5 minutes.

**Help screen**: Built-in help listing all actions with icons, labels, descriptions, and example utterances. Maintained in `SB_HELP_ACTIONS` array — **must be kept in sync when new actions are added**.

### Weed Identification (LLM)
See [Yard: Weeds](#weeds-weedsjs) above.

### Blood Work Import (LLM)
See [Life: Health](#health-healthjs) above.

### House/Collection LLM Photo ID
See [House: LLM Photo Identification](#llm-photo-identification-house) and [Collections: LLM Identification](#llm-identification-for-collections) above.

---

## Part 11: Shared Features

These features are used across multiple sections. The implementation lives primarily in dedicated JS files.

### Photos (`photos.js`)

**Firestore**: `photos` — `targetType`, `targetId`, `imageData` (Base64 JPEG), `caption`, `takenAt`, `createdAt`

**Key fields**:
- `targetType`: identifies the entity type (e.g., `plant`, `zone`, `thing`, `subthing`, `item`, `collectionitem`, `person`, `vehicle`, `weed`, `chemical`, `place`, etc.)
- `targetId`: Firestore document ID of the entity

**Storage**: Base64 JPEG compressed client-side using the Canvas API. Target size ~100–200KB per photo.

**Gallery UI**:
- Shows newest photo by default
- Newer / Older navigation buttons with counter (e.g., "2 of 5")
- Detail-page accordion header shows a `(N)` count badge for the Photos section, computed from `photoViewerState[targetType].photos.length` via `_setPhotoAccCount()` — not from counting DOM children, since the gallery container only ever renders one `.photo-viewer` div regardless of photo count
- "⭐ Current Profile Photo" (or "⭐ Current Thumbnail" for collection items) badge shown above the nav bar when the currently-viewed photo is the entity's default profile/thumbnail photo
- Caption shown below photo (edit caption or add caption button)
- Action buttons per photo: **⭐ Use as Profile/Thumbnail** (supported types only, disabled and reads "✓ Current Default" when already the default), **🔍 View**, **Edit/Add Caption**, **Delete Photo**

**Photo upload paths**:
- Camera input (`<input type="file" accept="image/*" capture>`)
- Gallery picker (`<input type="file" accept="image/*">`)
- Clipboard paste
- LLM identification flow (photos staged and compressed before sending)

**Crop tool**: Cropper.js instance shown before save — user can adjust framing. Optional, can skip. Also accessible from the View lightbox (see below). A **▢ Square** button in the main crop-preview modal (also used for workout exercise pictures) locks the crop box to a square; it becomes **▭ Free shape** to unlock, and every crop starts free-shaped. **↺ / ↻ rotate buttons** (90° left/right) sit next to the crop/apply button in both the main crop-preview modal and the LLM photo-staging crop modal — rotation is baked into the image by `getCroppedCanvas()` on Apply/Crop, so no separate save step is needed.

- **New-upload flow** (`showCropPreview()` called from `handlePhotoFile`): shows the "Use Photo" / "✂ Crop" / "Cancel" preview step first, since intent isn't yet known — user may just want to save as-is.
- **Existing-photo flow** (`showCropPreview(file, true)` called from `cropExistingPhoto`, triggered by the lightbox's Crop button): skips the preview step and goes straight into Cropper.js, since tapping Crop in the lightbox already signals intent — avoids requiring two separate "Crop" clicks in a row.
- Shared helper `_startCropperOnPreviewImage()` in `photos.js` initializes the Cropper.js instance and switches the modal to the apply-crop button row; used by both the manual "✂ Crop" preview button and the auto-start path above.

**View Lightbox** (`openPhotoLightbox()` in `photos.js`):
- Tapping **🔍 View** opens a full-screen dark overlay (z-index 9999)
- **Pinch-to-zoom**: 2-finger pinch gesture scales the image from 1× up to 5×
- **Pan**: 1-finger drag pans the image when zoomed in (no-op at 1×)
- **Long-press download**: Hold finger on the image for ~650ms to trigger a download of the photo as `photo.jpg`
- **✂ Crop button**: shown at the bottom — closes lightbox and opens the Cropper.js flow, going straight into crop mode (see Existing-photo flow above)
- **✕ close button**: top-right corner dismisses the overlay
- Implemented as a dynamically-created DOM element appended to `document.body` (no static modal in `index.html`)

**Profile / Thumbnail photos**:
- Supported entity types: `plant`, `weed`, `person`, `vehicle`, `thing`, `subthing`, `item`, `collectionitem`
- Stored as `profilePhotoData` (compressed further to ~300px max dimension) plus `profilePhotoId` (the source photo's Firestore doc ID) directly on the entity document — `profilePhotoId` lets the gallery viewer identify and badge the default photo as you scroll
- **Auto-set**: When the first photo is added to a supported entity (via LLM flow or manual add), `profilePhotoData`/`profilePhotoId` are auto-set from that first photo
- **Manual override**: "⭐ Use as Profile" (or "⭐ Use as Thumbnail" for collection items) button in the gallery sets any photo as the thumbnail
- **Live update**: Setting a thumbnail updates the in-memory `window.current*`/entity state object and re-renders the gallery so the badge and button state reflect the change without a full page reload

**Key maps in `photos.js`**:
```js
// Which entity types support profile/thumbnail photos
var PROFILE_PHOTO_TYPES = ['plant', 'weed', 'person', 'vehicle', 'thing', 'subthing', 'item', 'collectionitem'];

// Maps targetType → Firestore collection for writing profilePhotoData
var PROFILE_COLLECTION_MAP = {
    plant:          'plants',
    weed:           'weeds',
    person:         'people',
    vehicle:        'vehicles',
    thing:          'things',
    subthing:       'subThings',
    item:           'subThingItems',
    collectionitem: 'collectionItems',
};

// Maps targetType → [containerId, emptyStateId] for the gallery container
var PHOTO_CONTAINERS = { /* ... all entity types ... */ };
```

### Facts (`facts.js`)

**Firestore**: `facts` — `targetType`, `targetId`, `label`, `value`, `createdAt`

**UI**: Displayed as a table of label/value pairs. Add and edit via a modal. Delete with confirmation.

**URL values**: If `value` starts with `http`, it renders as a clickable `<a href="..." target="_blank">` link.

**Used by**: Zones, plants, weeds, chemicals, vehicles, people, all house/garage/structure entities, health entities

### Activities (`activities.js`)

**Firestore**:
- `activities` — `targetType`, `targetId`, `description`, `notes`, `date`, `chemicalIds[]`, `savedActionId?`, `placeId?`, `createdAt`
- `savedActions` — `name`, `description`, `chemicalIds[]`, `notes`, `createdAt`

**Log activity modal**:
- Date picker (defaults to today)
- Description text (pre-filled if saved action selected)
- Notes textarea
- Chemical multi-select: checkbox list of all chemicals, supports selecting multiple
- "Use Saved Action" dropdown: pre-fills description and chemical selection
- **Place (optional)**: Search field to attach a place to the activity. Typing opens a dropdown of matching places (saved places first, then Foursquare text search). Selecting shows a chip with a clear button. If the place doesn't exist in Firestore yet, it is auto-created via `placesSaveNew()` when the activity is saved. Saved place name shown as a tappable link in the activity list row.

**Activity list**: Compact rows with date + description + Edit button. Edit modal shows full details (read-only) plus Save as Action and Delete.

**Saved Actions**: Reusable templates. Created from an existing activity ("Save as Action" button), from the Saved Actions management page (`#actions`), or on the fly from the "+ New" button next to the "Link Saved Action" field in the Calendar Event modal. Used across any entity type.

**"+ New" from the Calendar Event modal**: Opens the exact same full `savedActionModal` used everywhere else (name, description, chemical picker, notes) on top of the still-open Calendar Event modal, rather than a stripped-down inline form — so creating an action on the fly has full parity with the Actions page (multi-chemical selection included). Implemented as a stacked-modal pattern: `#savedActionModal` sits at `z-index: 1050` (above the default 1000, below the chemical picker's 1100) so it layers correctly over the calendar modal while still letting the chemical picker layer over *it* in turn. On save, `openAddSavedActionModalFromCalendar()`/`_savedActionModalContext` route the new action back into `calEventSavedActionSelect` (auto-selected, which also pre-fills the event's title/description exactly as picking any other existing action would) instead of refreshing the Actions page list. The calendar event's already-entered fields (title, date, etc.) are preserved throughout since the calendar modal is never closed.

**Used by**: All entity types (yard zones/plants/weeds, house things, vehicles, people, etc.)

### Problems / Concerns (`problems.js`)

**Firestore**: `problems` — `targetType`, `targetId`, `description`, `notes`, `status` (open/resolved), `dateLogged`, `resolvedAt`, `createdAt`

**UI**: List of problems per entity. Each shows description, date logged, and status badge. Click to expand for notes and full detail.

**Status toggle**: Mark as resolved → sets `resolvedAt` timestamp and status to "resolved". Can be re-opened.

**Show resolved**: Checkbox to toggle visibility of past-resolved problems.

**Roll-up**: Parent entities (floors, rooms, things) aggregate all descendant problems (e.g., a floor's problem list includes all problems from rooms and things in that floor). Source label shown (e.g., "from: Kitchen").

**Facts on problems**: Each problem can have its own facts (key/value pairs).

**Add/Edit modal**: Save and Cancel buttons appear both at the top (inline with the title) and at the bottom, so the user can save without scrolling regardless of keyboard position.

**Fields**: "Title" (short name, text input) and "Description" (free-form details, textarea). Stored as `description` and `notes` in Firestore respectively.

**Voice-to-text**: The Description textarea has a 🎤 Speak button for hands-free dictation in the field.

**Photos on problems**: Each problem can have photos attached (Camera, Gallery, or Paste). `targetType: 'problem'`, `targetId: problem.id`. In add mode, the problem is auto-saved first to get an ID before photos can be attached.

**Used by**: All entity types

### Quick Task List (`projects.js`)

Formerly named "Future Projects" — renamed to "Quick Task List" to distinguish from the new Life Projects system.

**Firestore**: `projects` — `targetType`, `targetId`, `title`, `notes`, `tagIds[]`, `status` (active/completed), `items[]` (array of `{text, done, completedAt, notes}`), `completedAt`, `createdAt`

**UI**: Collapsible cards — collapsed shows title + item count badge; expanded shows full checklist.

**Tags**: Quick tasks can be tagged via the same reusable picker built for Calendar Events (`buildTagCheckboxList()` in `tags.js`) — a "Tags (optional)" checkbox list with an inline "+ Add new tag" row in the Add/Edit modal. Selected tags render as pink chips (`.mtag-chip`) in the card header, visible even when the card is collapsed. This is what lets a loose project (e.g. "Build Putting Green") tie together its dateless checklist items here with any dated Calendar Events tagged the same way — see the Tags section below.

**Checklist items**: Click item to toggle done. Completion timestamp recorded per item. Notes can be added to individual items.

**Project completion**: Mark entire project as complete → sets `completedAt`.

**Show completed**: Checkbox to toggle visibility of completed projects.

**Roll-up**: Same pattern as Problems — parent entities aggregate all descendant projects.

**Add/Edit modal**: Save and Cancel buttons appear both at the top (inline with the title) and at the bottom, so the user can save without scrolling regardless of keyboard position.

**Voice-to-text**: The Notes textarea has a 🎤 Speak button for hands-free dictation.

**Used by**: All entity types

### Calendar Events (`calendar.js`)

**Firestore**: `calendarEvents` — `title`, `description`, `date` (ISO string), `recurring` (null, `{type, intervalDays}`, `{type: 'reset_interval', intervalUnit, intervalValue}`, or `{type: 'fixed_months', months, dayOfMonth, minSpacingDays}`), `targetType?`, `targetId?`, `zoneIds[]`, `tagIds[]`, `savedActionId?`, `trackingCategory?` (string, journal category name), `completed`, `completedDates[]`, `cancelledDates[]`, `lastCompletedDate?` (ISO string, `reset_interval` only), `postponedUntil?` (ISO string, `reset_interval` only), `occurrenceStatus?` (map, `reset_interval`/`fixed_months` only — see below), `createdAt`

**Recurring types**: `weekly` (+7 days), `monthly` (same day next month, clamped to month-end), `every_x_days` (user-specified interval), `reset_interval` and `fixed_months` (maintenance-schedule types — see below)

**Add/Edit Event modal field order**: Title, Description, Event Type (One-time/Recurring, defaults to One-time), Frequency (shown only when Event Type is Recurring), Date/Start Date, then the frequency-specific sub-fields (every-X-days interval, reset-interval value/unit, or fixed-months checkboxes). Switching Event Type to Recurring auto-fills the date field with today's date if it's still blank (never overwrites a date already entered); switching back to One-time leaves whatever date is there.

**Reset-interval schedules** (`recurring.type === 'reset_interval'`, e.g. "change hot tub water every 3 months"): unlike the other recurring types, only **one occurrence is ever active at a time**. Configured with `intervalUnit` (`days` or `months`) and `intervalValue` (number). Its due date is `lastCompletedDate + interval`, or the event's original `date` if never completed — nothing is scheduled further ahead until the current occurrence is marked Completed, so a never-completed schedule simply grows more overdue rather than accumulating missed occurrences. Completing it anchors the next due date to the actual completion date (today), not the stale original due date — so completing late genuinely resets the clock from when it was actually done. Because there's only ever one occurrence, this type has no per-occurrence delete (deleting always removes the whole schedule) and no Reschedule button on overdue cards (rescheduling by editing `date` has no effect once `lastCompletedDate` is set — use **Postpone** instead, see below).

**Fixed-months schedules** (`recurring.type === 'fixed_months'`, e.g. "fertilize in May, July, and October"): one independent occurrence per configured month, every year. Configured with `months` (number[], 1-12), `dayOfMonth` (number), and `minSpacingDays` (number — drives the auto-Unnecessary rule, see below). Per-occurrence delete still uses the ordinary `cancelledDates[]` array, but completion status does not (see below).

**Occurrence status** (`occurrenceStatus` map, `reset_interval`/`fixed_months` only — replaces `completedDates` for these two types): keyed by occurrence date string, value is `{ status: 'completed' }`, `{ status: 'in_progress', startedAt, notes }`, `{ status: 'skipped' }` (`fixed_months` only), or `{ status: 'unnecessary' }` (`fixed_months` only, system-set). `postponedUntil` (`reset_interval` only) is a separate top-level field on the event doc, not part of this map — it's a visibility toggle, not a status.
- **Complete** — same as any other event type: creates an Activity, occurrence stops showing as due. For these two types it also writes a `completed` entry to `occurrenceStatus` (in addition to `lastCompletedDate` for `reset_interval`, which is what actually drives the next due date).
- **In Progress** — "In Progress" button (shown instead of/alongside Complete for uncompleted maintenance-schedule occurrences) opens a small modal: start date (defaults to today) and optional notes. Saving writes `{ status: 'in_progress', startedAt, notes }`. The occurrence stays open/actionable (Complete button remains) and shows a blue "🔨 In Progress since [date]" badge plus a blue left-border on the card. Clicking the button again (now labeled "Edit Progress") reopens the modal pre-filled, with a **Clear Status** option to revert to plain due/overdue.
- **Skip** (`fixed_months` only) — "Skip" button on any uncompleted occurrence writes `{ status: 'skipped' }` after a confirm dialog. No Activity is logged. Does **not** affect the next scheduled occurrence — it still comes due normally. Shows a gray "⏭ Skipped" badge; the button relabels to "Unskip" (no confirm needed) to revert to plain due/overdue.
- **Auto-Unnecessary** (`fixed_months` only, system-set) — on Complete, the next scheduled occurrence's date is compared against **today** (the actual completion moment, not the possibly-stale occurrence date being completed — this is what makes a *late* completion trigger the rule). If the gap is within `minSpacingDays`, that next occurrence is automatically set to `{ status: 'unnecessary' }`. Shows a gray "➖ Unnecessary" badge with a **Clear Status** button (it has no dedicated toggle button since it's system-initiated, not user-initiated).
- **Postpone** (`reset_interval` only) — "Postpone" button opens a modal with quick-pick durations (1 week / 2 weeks / 1 month) or a custom date, writing `postponedUntil` on the event. While `postponedUntil` is in the future, the occurrence is **fully suppressed from every view** (calendar page, entity detail pages, Overdue section) — the real due date is never touched, so once `postponedUntil` passes, it resumes showing exactly as it would have otherwise (typically already overdue by then). There is no visible "Postponed" badge, since the occurrence doesn't render at all while postponed.
- **Overdue suppression** — occurrences with status `skipped` or `unnecessary` never show the "OVERDUE" badge or appear in any Overdue section, even if their date has passed, since both are resolved states (no action needed).

Both maintenance-schedule types are part of the broader Maintenance Schedule feature — see `MaintenanceSchedulePlan.md`.

**Display range**: Configurable 1/3/6/12 months. Default is 3 months. Events shown chronologically, grouped by month with headers.

**Complete event flow**:
1. Click "Complete" on an event occurrence
2. Optional notes modal
3. Creates an Activity record on the linked entity (if `targetType`/`targetId` set)
4. Marks the occurrence as completed (`completed = true` for one-time, adds date to `completedDates[]` for recurring)
5. If the event has `trackingCategory` set: creates a `journalTrackingItems` doc (`date` = occurrence date, `category` = trackingCategory, `value` = event description or title). Duplicate guard: skips creation if a tracking item already exists for that date + category. One-way: un-attending does NOT delete the tracking item.

**Update Tracking on Attended**: Checkbox in the Add/Edit Event modal. When checked, a dropdown of all journal tracking categories appears. On attend, a tracking item is automatically created for the occurrence date using the selected category and the event's description as the value. Use case: events like "Hair Cut" or "Dental Cleaning" that should auto-log to the journal tracking history.

**Overdue section**: Past-due uncompleted events shown at the top with orange "OVERDUE" badge. This applies both to the main calendar page (`loadOverdueEvents()`) and to every entity detail page calendar section (`loadEventsForTarget()`). On entity pages, overdue cards appear above the upcoming list so missed events (e.g. a recurring maintenance reminder) are never silently dropped — they stay visible until completed.

**Delete recurring**: Shows warning that ALL occurrences will be removed.

**Copy event**: Creates a new one-time event pre-filled with the source event's title and description (date cleared).

**Multi-zone**: Events can be linked to multiple zones via `zoneIds[]`.

**Entity-linked events**: Events on zone/plant/vehicle/house entity detail pages show only events for that entity. When opening the Add Event modal from any non-yard entity page (plant, thing, subthing, item, floor, room, structure, structurething, structuresubthing, vehicle, garageroom, garagething, garagesubthing), the zone picker is hidden and no zone selection is required — the linked entity IS the location context. Zone selection is only required for standalone calendar events or events opened from a yard zone/weed page. The modal header shows "Adding event for: [entity name]" when opened from an entity page. Edit modal likewise hides the zone picker for existing entity-linked events and shows "Linked to: [entity name]".

**Used by**: All sections (yard, house, garage, vehicles, life, structures)

**Entity link on occurrence cards**: The zone/plant/entity line on every occurrence card (`calendar.js`, shared by the Calendar page, entity detail pages, and `#maintenance`) is a clickable link to the linked entity — `#plant/{id}`, `#zone/{id}` (one link per zone for multi-zone events), `#vehicle/{id}`, or the relevant house/garage/structure route. House-context entities (floor/room/thing) keep their breadcrumb-style label (e.g., "House › 1st Floor › Kitchen") via `getHouseContextLabel()`, wrapped in the same link.

**Tags**: Any event (one-time, recurring, or maintenance-schedule) can be tagged via `tagIds[]`. The Add/Edit Event modal has a "Tags (optional)" checkbox list (`buildTagCheckboxList()` in `tags.js`) with an inline "+ Add new tag" row at the top — typing a name and clicking Add creates the tag immediately and checks it, no detour to the Tags page required. Selected tags render as pink chips (`.mtag-chip`) below the description on every occurrence card, resolved via `getTagNameMap()` (active + archived, so an archived tag's name keeps resolving on events already tagged with it — see the Tags section below). Copying an event does not carry over its tags (starts blank, same as the saved-action dropdown).

### Maintenance Schedules List (`#maintenance`, `calendar.js`)

**What it's for**: A dedicated cross-entity view of every `reset_interval` and `fixed_months` calendar event, regardless of which zone/room/vehicle/etc. it's linked to — the "what maintenance needs attention" list, separate from the general Calendar page which mixes in every other event type.

**Query**: `calendarEvents` where `recurring.type` is `in ['reset_interval', 'fixed_months']` — a single Firestore query across the whole collection, not scoped to any entity.

**Three sections**:
- **Overdue** — open (not completed/skipped/unnecessary) occurrences past due, most-recently-overdue first. Same styling as the Calendar page's Overdue section (orange left border, "OVERDUE" badge).
- **Upcoming** — open occurrences due within the next 12 months, soonest first.
- **Resolved** — Completed, Skipped, and Unnecessary occurrences, most-recent first. **Hidden by default** — the **Show resolved** checkbox in the page header reveals it, matching the Problems/Quick Task List "show resolved/completed" convention.

Postponed `reset_interval` occurrences never appear in any section while `postponedUntil` is in the future — `generateOccurrences()` already fully suppresses them at the source, so no special-casing is needed here; they simply reappear on their own once the postpone window passes.

**Status actions**: Every card is built with the same `createCalendarEventCard()` used everywhere else — Complete, In Progress, Skip/Postpone, Clear Status, Edit, Copy, etc. all behave identically here as on the Calendar page or an entity detail page. Single source of truth; no divergent logic.

**Nav**: "Maintenance" link in both the Yard and House nav bars (desktop + mobile), positioned next to Calendar. Shared page (like Calendar/Settings) — doesn't force a nav-context switch, retains whichever of Yard/House was last active.

### Tags (`tags.js`)

**What it's for**: A managed, reusable label that groups items across different entities — e.g. tagging every event/task in a "Yard Plan" so they can be viewed together regardless of which zone/room/vehicle each is individually linked to, or tagging a mix of dated calendar events and dateless Quick Task items as one loose project. Both Calendar Events and Quick Task List items can be tagged (see their sections above), and the `#tag/{id}` view (below) is where that payoff shows up — everything tagged together, in one place.

**Firestore**: `tags` — `name`, `active` (bool, default `true`), `createdAt`

**Route**: `#tags` — reachable from the Settings hub ("🏷️ Tags" tile)

**Soft delete only**: There is no hard-delete. "Archive" sets `active: false`; there is no separate confirm step beyond the standard confirm dialog. Archiving is intentionally non-destructive since calendar events and quick tasks reference tags by ID (`tagIds[]`) — an archived tag's name must keep resolving for anything already tagged with it.

**Page layout** (`#tags`, doubles as both management page and browser):
- Active tags list, alphabetical — each row's name is a clickable link to `#tag/{id}`, with a usage count ("N items" — tagged calendar events + tagged quick tasks combined) shown when non-zero, and an Edit button
- "Archived" section below, collapsed by default behind a **Show archived** toggle (matches the Checklists "show archived" convention) — archived tags are also clickable into `#tag/{id}` (browsing doesn't require the tag be active), with an Unarchive button instead of Edit
- **+ Add** button in the header opens the same modal used for Edit, with Save/Cancel; the Edit modal additionally shows an Archive button
- Usage counts computed by `getTagUsageCounts()` — fetches all `calendarEvents` and `projects` once and tallies `tagIds[]` client-side, rather than one query per tag

**Tag detail page** (`#tag/{id}`, `loadTagDetail()`): the aggregate view — everything tagged with this tag, regardless of what entity it's individually attached to.
- Header shows the tag name (with "(archived)" suffix if inactive); breadcrumb "Tags › {name}"
- **Quick Tasks section**: every tagged `projects` doc, rendered with the same `createProjectCard()` used everywhere else, each labeled with a "📍 {entity name}" source line resolved via `resolveTargetName()` (from `calendar.js`) since tagged tasks can belong to any entity type
- **Calendar Events section**: every tagged `calendarEvents` doc (one-time, recurring, and maintenance schedules alike), split into an **Overdue** section (same convention as the main Calendar/`#maintenance` pages — excludes skipped/unnecessary) and a month-grouped upcoming list, with the same 1/3/6/12-month range picker and **Show completed** toggle as the main Calendar page. Cards are the same `createCalendarEventCard()`, so Complete/Edit/Skip/Postpone/etc. all behave identically here
- Each section handles being empty independently — a tag with only tasks or only events renders correctly rather than showing a blank page

**Helpers**:
- `getAllTags()` — all active tags (id, name, sorted), used by the picker
- `getTagNameMap()` — id→name map of ALL tags (active + archived), used to resolve chip labels so an archived tag's name still shows on anything already tagged with it
- `getTagUsageCounts()` — id→count map (tagged events + tagged projects), used by the `#tags` browser
- `buildTagCheckboxList(containerId, selectedIds)` / `getCheckedTagIds(containerId)` — the reusable picker component (checkbox list + inline "+ Add new tag" row), wired into both the Calendar Event modal and the Quick Task modal (see their sections above). If a tag in `selectedIds` has since been archived, it's still included in the list (labeled "(archived)") so re-saving the form after an unrelated edit doesn't silently strip it — archiving only blocks it from being picked fresh on other items, not remove it from ones already tagged.
- `renderTagChips(containerEl, tagIds)` — renders resolved tag names as `.mtag-chip` pills into a container

### GPS / Location (`gps.js`, `BishopGps.md`)
- Zones can be assigned GPS coordinates
- `#yardmap`: shows all zones with coordinates on an interactive map
- `#gpsmap/{id}`: shows a single zone's location
- Map library: Leaflet.js (free, open-source)

### Search (`search.js`)
- **Route**: `#search`
- Global full-text search across zones, plants, weeds, chemicals, vehicles, people, notes, and more
- Result cards show entity type, name, key details
- Clicking a result navigates to the entity detail page

### Checklists (`checklists.js`)
- **Route**: `#checklists` — shared page; retains the nav context active when the link was clicked
- Accessible from Yard, House, and Life nav bars
- **Context-aware**: shows only templates and runs relevant to the current location
- **Context detection**: `app.js` sets `window.clLastEntityType` ('zone', 'floor', 'room', 'vehicle', or null) on every page route, and `clCaptureContext()` reads it + entity globals to determine the active context before navigating to checklists
- **Roll-up rule**: a child entity's checklists appear on the parent page (e.g., zone checklists appear on the Yard page), but a parent's checklists do NOT appear on child pages
- **Contexts and roll-up behaviour**:
  - Yard: shows all yard-general + all zone templates/runs
  - Zone: shows that zone + all its descendant zones
  - House: shows all house-general + all floors + all rooms
  - Floor: shows that floor + all rooms on that floor
  - Room: shows that room only
  - Vehicle: shows that vehicle only
  - Life: shows all life-tagged templates/runs (no sub-targets)
- **Templates** (`checklistTemplates`): `{ name, tags[], targetType, targetId, targetName, items:[{label, indent}], createdAt, pinned }`
  - `tags[]`: string array of user-defined tags (e.g., ["Danielle", "Finance"]) — entered comma-separated in the modal; displayed as chips on cards; copied to runs when starting
  - `items[].indent`: 0 = normal, 1 = indented sub-item (level 1 ~28px), 2 = double-indented sub-item (level 2 ~56px)
  - `pinned`: boolean (false/absent by default) — toggled via the ☆/★ star next to the template name; pinned templates sort above unpinned ones (alphabetical order preserved within each group)
- **Runs** (`checklistRuns`): same fields copied from template; `items:[{label, done, doneAt, note, indent}]`; `archived: boolean` (false by default); `pinned: boolean` (false/absent by default) — independent of the source template's pinned state; toggled via the ☆/★ star next to the run title; pinned runs sort above unpinned ones in the Active section (newest-started-first within each group)
- **Template modal**: Location dropdown shows the full hierarchy for the current context (e.g., Yard → zones → subzones), defaulting to the entity the user was on when they clicked Checklists; full hierarchy shown so user can pick any level. Delete button is inside the edit modal.
  - **Item editor**: each item row has a drag handle `⠿` (SortableJS drag-and-drop reordering, with edge auto-scroll — see below), an indent toggle button, the text input, and a ✕ remove button
  - **Indent levels**: 3-way cycle — 0 (normal) → 1 (28px) → 2 (56px) → back to 0. Button shows `→` at levels 0–1, `←` at level 2.
  - **Indent shortcut**: Tab key increments indent (cap at 2); Shift+Tab decrements indent (floor at 0)
  - **Enter key**: inserts a new blank row *directly below the current row* (not at the bottom of the editor), inheriting its indent level, and focuses the new row (`clAddItemRow(value, indent, afterRow)`)
- **Location badge**: shown on template/run cards in roll-up views (e.g., "📍 Front Yard")
- **Context subtitle**: shown on the page header ("Showing: Front Yard (Zone)")
- **Breadcrumb bar**: set on page load based on context — yard/zone context shows `Yard › Checklists` (linking to `#zones`); house/floor/room context shows `House › Checklists` (linking to `#house`); life context shows `Life › Checklists` (linking to `#life`); other contexts clear the bar
- **Search** (global `#search`): Templates searched by name/tags/items → context page. Active runs same (archived excluded) → `#checklist-focus/{runId}/…` scrolls to and briefly highlights that card. Notes body searched → parent notebook (`#notebook/{id}`); hint shows notebook name.
- **Filter bar**: text input above Active runs. Filters by name, tags, or item labels. 250ms debounce. Applies to completed/archived when those sections are open.
- **Active run cards (Google Keep-style inline cards)**:
  - **Full-width page**: unlike other pages (capped at the 800px `.app-main` reading column), the Checklists page uses the full window width so the board can spread out. `app.js` `showPage` toggles `document.body.classList` `checklists-page`, and `body.checklists-page .app-main { max-width: none; }` overrides the cap; the class is removed when navigating away.
  - **Manual board layout** (`ChecklistBoardEnhancements.md`): each run stores a 2-D position — `boardCol` (0–2) and `boardOrder` (position within that column). The desktop board renders `CL_BOARD_COLS` (3) stacked flex columns (`.cl-board-col`), each a vertical stack (cards keep their natural height, so no row-locking or dead space under short cards; the columns themselves stretch to the tallest one with a 140px minimum so an EMPTY column is still a drop target). Rendering mode is chosen in JS, not CSS: below `CL_BOARD_MIN_WIDTH` (880px) the runs render as a single **read-only** column in **row-major** order (`boardOrder` then `boardCol` — read across each row before moving down). A `matchMedia` listener re-renders when the breakpoint is crossed.
    - **Backfill/migration** (`clBackfillBoardPositions`): runs missing a position are distributed **row-major** across the columns in the app's prior sort order (pinned first, then newest-started), and the positions are persisted. This makes the phone's row-major reading match the pre-feature order so nothing appears to jump on first load. Stragglers added later are appended below existing rows.
    - **New runs** (`clNewBoardPosition`): placed at the top of column 1 (`boardCol: 0`, `boardOrder: -Date.now()` — negative so it sits above all migrated runs without a read).
    - **Drag-to-reorder** (`clInitBoardSortables` / `clOnBoardDrop`): each `.cl-run-card` has a card-level drag handle (`.cl-card-drag-handle`, in the title row, shown only when the container has `cl-board-draggable`). All three columns share one SortableJS group (`group: 'cl-board'`) so cards drag within and between columns, with edge auto-scroll. On drop, only the moved card is rewritten using **fractional ordering**: its new `boardOrder` = midpoint between its new neighbors (or neighbor ±1 at an end), and `boardCol` = the drop column. Neighbors — and the same run's placement in a parent roll-up view — are left untouched. A no-op drop (same slot) writes nothing.
    - **Reorder only when unfiltered**: drag is wired only in the desktop board with no active filter (`clHasActiveFilter`, currently the text filter). When filtered, handles are hidden, SortableJS is not attached, and a hint (`#clBoardReorderHint`, "Clear the filter to reorder lists.") appears under the filter bar. Narrow/phone view is always read-only.
    - **Star = highlight + bump** (`clToggleRunPin`): starring sets `pinned: true` AND bumps the run to the top of column 1 (`boardCol: 0`, `boardOrder = clMinBoardOrderVisible() − 1`). Unstarring only clears `pinned` — it does not move the run. (Pinned still applies the `--pinned` yellow highlight; it no longer drives sort order.)
    - **Collapsible cards**: each card's title row has a collapse chevron (`.cl-collapse-btn`, ▾ expanded / ▸ collapsed). Collapsing adds `cl-run-card--collapsed`, which hides every direct child except the title row (`> :not(.cl-run-title-row)`), and reveals an item-count label (`.cl-run-count`, "N items") in the header. Because columns are independent stacks, collapsing just shortens its column — no reflow. State is per-device in `localStorage.clCollapsedRuns` (JSON array of collapsed run ids); `clIsRunCollapsed` / `clSetRunCollapsed`. The drag handle stays in the title row, so collapsed cards remain draggable.
    - **Editing tags on a run** (`clBuildRunTagsEditor`): the footer tag area shows read-only chips normally; in edit mode (✏️) each chip gains a ✕ remove button and a "+ tag" input appears. Adding (Enter) / removing writes to the run's `tags[]` only — never the source template. Duplicates are rejected case-insensitively. The input autocompletes from a shared `#clTagSuggestions` datalist built from all run + template tags (`_clTagUniverse` / `clAddTagsToUniverse` / `clRefreshTagDatalist`, populated during `clLoadActiveRuns` and `clLoadTemplates`).
    - **Tag-filter sidebar** (`clBuildTagSidebar`): the Active area is a flex row `[#clTagSidebar | .cl-active-main]`. The sidebar (`.cl-tag-sidebar`) lists a checkbox per unique tag found on the current context's active runs (derived from the pre-filter context set, so the list stays stable while narrowing; hidden entirely when the context has no tags). Checking tags filters the board — **multiple checked tags AND together** (a run must carry all of them), combined with the text filter (both applied in `clMatchesFilter`; selections held in the `clSelectedTags` lower-cased set, reset on page entry). A count badge and "Clear tags" button show while active. Because filtering counts as an active filter (`clHasActiveFilter` now checks `clSelectedTags` too), it disables board drag-reorder and shows the reorder hint. **Responsive**: desktop shows the sidebar as a left column with the list always open; below `CL_BOARD_MIN_WIDTH` (880px) `.cl-active-layout` stacks to a column and the sidebar becomes a full-width **accordion** above the board (header `#clTagSidebarToggle` toggles `cl-tag-sidebar--open`; collapsed by default). Filter changes re-render via `clApplyTagFilter` (active + completed/archived when open).
    - _All 5 plan phases complete (`ChecklistBoardEnhancements.md`). The ⊞ 1/2-column phone toggle and `localStorage.clColumnLayout` were removed in Phase 1._
  - Items displayed directly on card — no accordion. Title (with ☆/★ pin toggle), optional location badge, started date at top.
  - **Completed items**: collapse into a "▶ X completed" toggle row (click to expand/collapse inline; the open state is remembered per list while the page is loaded, so unchecking an item does not collapse it). On lists with indented items the completed section is in list order, with each item's unchecked parents shown as greyed read-only headings above it (like Google Keep). No progress bar. Checking a parent item also marks all its indented children done (same timestamp); unchecking a parent changes only that item. The greyed parent headings carry a checked checkbox; unchecking it unchecks every completed item under that parent (`clUncheckChildren`). Drag-reorder (⠿ handle always shown beside unchecked items, not only in edit mode; hidden on completed items and view-only shared lists): dragging a parent carries its undone indented children with it (hidden during the drag, re-inserted after the parent on drop); completed children stay attached to the item they followed in stored order. Collapsible parents (regular view only): `clSetupCollapse()` adds a chevron button (right side of the row, just left of the 📝 button) to any item (open list, grey completed headings, completed parents) that has deeper-indented items after it; collapsed children get `cl-item--collapsed` (hidden by CSS, shown in edit mode). State is stored in localStorage `bishopClCollapsed` as `runId|ckey` (ckey: `a:`+itemId open list, `h:` grey heading, `d:` completed parent), so it is per device and the open and completed sections collapse independently. `clSetupCollapse` also adds `cl-item-label--parent` (bold) to every parent label.
  - **Footer**: tags chips on the left; action icon buttons on the right (✓ Mark Complete, ✏️ Edit, 📦 Archive, 🗑️ Abandon).
  - **Hover-reveal actions**: action buttons have `opacity: 0`, revealed on card hover. Always visible on touch devices (`@media (hover: none)`) and in edit mode.
  - **Edit mode** (`cl-run-card--editing`): shows add-item row, indent buttons, and remove buttons. Actions always visible in edit mode. Clicking a non-URL item label converts it to an inline text input for editing; blur saves, Escape cancels.
    - **Enter-to-add-below**: pressing Enter on an inline label editor saves the label AND inserts a new blank item directly below it at the same indent, then auto-opens that new item for editing (`clCommitLabelAndAddNext` — single Firestore write; `_clAutoEditItem` flag drives the auto-open on re-render). A freshly-inserted blank item left empty (blur or Escape) is discarded rather than saved.
  - Drag-and-drop reorder of undone items in edit mode (SortableJS on `.cl-undone-list`), with edge auto-scroll — see below
  - Adding items in edit mode prompts "Add to template too?" for template-derived runs
- **URL items**: labels starting with `http://` or `https://` render as clickable links (new tab) in run cards and completed accordions
- **Sub-item indentation**: `indent: 1` → 28px padding; `indent: 2` → 56px padding — applies in run cards, completed, and archived cards. In run card edit mode, each item also shows a `→`/`←` indent button (same 3-way cycle as the template editor) that saves immediately to Firestore.
- **Drag auto-scroll**: both SortableJS instances (run undone list + template editor) enable `scroll: true, forceAutoScrollFallback: true, scrollSensitivity: 80, scrollSpeed: 12, bubbleScroll: true` — dragging an item near the top/bottom edge auto-scrolls the page (run cards) or modal body (template editor), so items can be moved across long lists without dropping and re-grabbing.
- **Per-item notes**: 📝 button → inline textarea. Saves on blur/Enter. Escape discards. Clicking the note text itself (when it exists) also opens the editor. Fixed blur/click race: `mousedown` on the 📝 button prevents blur from firing before click, so clicking 📝 to close correctly saves without re-opening.
- **Item completion date**: `doneAt` recorded on check; shown as `(Apr 17)` inline. Cleared on uncheck.
- **Item sort order**: undone first (drag-reordered); done at bottom by completion time.
- **Blank lists**: "+ New Blank List" creates a run with no template, no tags.
- **Completed run accordion**: read-only ✓/✗ list. Archive + Delete in header. URL items clickable.
- **Archived section**: "Show archived" toggle reveals all archived runs. Unarchive + Delete buttons. Filter applies.

---

## Part 12: Navigation & Routing

The app has three navigation contexts, each with its own nav bar:

| Context | Nav Items |
|---------|-----------|
| **Yard** | Zones, Calendar, Maintenance, History, Checklists, Structures, Search, Chat |
| **House** | House (floors), Rooms, Calendar, Maintenance, Checklists, Yard, Things, Collections, Search, Chat |
| **Life** | Journal, Contacts, Notes, Checklists, Chat |

**Shared pages** (retain last active context): Settings, Change Password, GPS Map, Checklists

**Mobile nav**: Hamburger menu that toggles a full-screen overlay. Desktop nav: horizontal bar.

**Breadcrumb bar**: Sticky header below the nav bar showing the current hierarchy (e.g., "House › 1st Floor › Kitchen"). Built dynamically on each page load into `document.getElementById('breadcrumbBar')`.

**Context switching**: Tapping "My House" logo navigates to `#home` and sets yard context. Separate nav items switch between House and Life contexts.

**Help button (`?`)**: Every desktop nav bar and mobile nav overlay includes a `?` link that calls `openHelpForCurrentScreen(event)`. It reads the current URL hash and navigates to `#help/{screenName}`, e.g., `#help/zone` or `#help/calendar`. Clicking `?` while already on a help page is a no-op.

---

## Part 12a: In-App Help System

**Route:** `#help/{screenName}` — handled by `app.js` router, calls `loadHelpPage(screenName)` from `js/help.js`.

**Source of truth:** `AppHelp.md` — fetched once, cached in `_helpCache`. Sections keyed as `## screen:key` or `## concept:key`. A single file feeds both the static help display and the LLM Q&A context. **Must be kept in sync with every code change — see Maintenance Rule below.**

**Help content is authored for all major sections:**
- Yard & Garden (zones, zone, plant, weeds, weed, chemicals, chemical, actions, calendar, activityreport, yard-problems, yard-projects, gpsmap, yardmap)
- Shared Concepts (activities, photos, facts, problems, quicktasks)
- House (house, floor, room, thing, subthing, floorplan, floorplanitem, house-problems, house-projects)
- Health (health, health-appointments, health-visits, health-concerns, health-concern, health-conditions, health-condition, health-medications, health-supplements, health-bloodwork, health-vitals, health-insurance, health-emergency, health-allergies, health-vaccinations, health-eye, health-care-team)
- Life (life, journal, contacts, notes, lifecalendar)
- Vehicles & Storage (vehicles, garage, structures, collections)
- Thoughts (thoughts, top10lists, memories, views)
- App Setup (settings)

**Page header:**
- Title: "Help: {Screen Label}" (or "Topics: {Section}" on section topics pages)
- **☰ Topics** button — calls `helpOpenTopics()`, which maps the current screen (`_helpCurrentScreen`) to its major section and navigates to `#help/topics-{section}` (e.g., `#help/topics-life`). Falls back to `#help/main` for unrecognized screens.
- **? Ask AI** button — toggles the AI Q&A panel. If LLM is not configured, redirects to `#help/settings` instead.

**`#help/main` (section launcher):** Shows clickable icon cards for each major section (Yard & Garden, House, Health, Life, Vehicles & Storage, Thoughts). Clicking a card navigates to that section's topics page. Getting Started content from `## screen:main` in AppHelp.md appears below the cards.

**Section topics pages (`#help/topics-{section}`):** Shows only that section's topic links. At the bottom, styled section cards link to all other major sections ("Didn't find it here? Browse other sections:").

**Per-screen content layout (sub-sections in AppHelp.md):**
- `### Quick Help` — always shown immediately (scannable bullet summary)
- `### Details` — hidden behind "Show more ▾" toggle; expands in-place
- `### See Also` — rendered as a styled link box at the bottom; links navigate within the help system

**Ask AI panel:** Stateful conversation — each LLM call includes all prior answered Q&A pairs as user/assistant message turns, so follow-up questions ("where exactly is that?") work correctly. Error responses are excluded from history. Enter sends; Shift+Enter inserts a newline.

**Q&A thread:** Appends newest-first below the input. The 3 most recent pairs are always visible; older ones collapse into "Show N earlier questions ▾".

**Config:** LLM provider, model, and API key read from `userCol('settings').doc('llm')`. Supports `openai` (`gpt-4o`) and `grok` (`grok-3`). Always uses `max_completion_tokens`.

**SecondBrain integration (`ASK_HELP`):** When SecondBrain classifies a question as `ASK_HELP`, it stores the question in `window._helpPendingQuestion` and navigates to `#help/main`. `loadHelpPage()` detects the pending question, opens the Ask AI panel, and auto-fires it — full follow-up conversation supported.

**Concept aliases:** `HELP_SECTION_MAP` maps URL-safe keys (e.g., `concept-activities`) to AppHelp.md section keys (e.g., `concept:activities`).

**Route resolution (the `?` button):** `openHelpForCurrentScreen()` reads the current hash and does a longest-prefix match, joining segments with dashes and shortening until a `HELP_SECTION_MAP` entry matches or one segment remains. This strips entity ids: `#investments/snapshots` keeps its mapped sub-route key, while `#contact/{id}` collapses to `contact`.

**Detail routes need an explicit map entry.** The collapsed key is often the singular of the section that documents it — route `#contact/{id}` resolves to `contact`, but the section is `## screen:contacts`. Without a `HELP_SECTION_MAP` entry the lookup misses. `HELP_SECTION_MAP` therefore carries a block of detail-route aliases (`contact`→`contacts`, `vehicle`→`vehicles`, `garageroom`→`garage`, `journal-entry`→`journal`, and so on). **When adding a route, add its map entry or its own `## screen:` section.**

**Misses are visible, not silent.** A screen with no matching section renders "_No help has been written for this screen yet._" under its own title and logs a `console.warn` naming the missing key. It previously fell back to `## screen:main` retitled "Getting Started", which looked like working help for the wrong screen — that silent fallback hid missing sections on 46 of 128 routes until a 2026-08-27 audit. Topics pages (`HELP_TOPICS_SECTIONS`) are exempt, since they are synthetic indexes with no AppHelp.md section of their own.

**Screen labels:** `HELP_SCREEN_LABELS` supplies the page title; without an entry the key is title-cased, which produces things like "Neighborhouse". Detail routes with awkward keys should get a label (`neighborhouse` → "House Detail", `neighborarchive` → "Previous Family").

**People routes:** `people.js` renders a parallel address book against the same `people` collection. `#people` redirects to `#contacts`; `#person/{id}` is live (journal @mentions, life calendar, life projects). Both map to the `contacts` section rather than duplicating content.

**Maintenance Rule:** Before every commit that touches JS, HTML, or CSS, evaluate whether the change affects a screen with help content. If it does, update the relevant `## screen:X` section in `AppHelp.md` in the same commit. This is not optional — stale help content produces wrong AI answers.

---

## Part 13: Testing

### Test Account
The app requires Firebase Auth login. A shared test account is used for local preview server testing. The email and password are **not** in this repo; they are in the gitignored local file `.test-credentials.md` (ask the owner if you don't have it).

- **Server**: `http://localhost:8080` (Python HTTP server, port 8080)

Credentials are stored locally in `.test-credentials.md` (gitignored — never committed to the repo).

### Dev Server
The dev server is a Python HTTP server configured in `.claude/launch.json`:
- **Name**: `bishop-dev`
- **Port**: 8080
- Launch via Claude Code preview tools (`preview_start` with name `bishop-dev`)

### Test Plans
Feature-specific test plans live in their own markdown files:
- `LifeCalendar.md` — includes a detailed test matrix (T-1 through T-16, all passing)

### General Test Approach
1. Start the dev server (`preview_start` → `bishop-dev`)
2. Log in with test account credentials
3. Navigate to the feature being tested
4. Verify: create, edit, delete, field validation, and any feature-specific flows
5. Verify mobile layout at 375px viewport width
6. Check browser console for JS errors (`preview_console_logs` with `level: error`)

### Known Test Gotchas
- `alert()` calls (e.g., on the event form dirty-check) will freeze `preview_eval` for 30 seconds — navigate to a fresh page before running evals that might trigger alerts
- After `closeModal()`, navigation must use `setTimeout(..., 50)` — test that back-button behavior is correct after modal interactions
- Duplicate event listeners accumulate on buttons if `cloneNode` is not used — test that clicking modal buttons multiple times doesn't fire handlers multiple times
- Cache busting: if a fix isn't appearing, verify the `?v=N` was bumped on all script and CSS tags
- **Empty test account**: The test account may have no data. For UI-only verifications (e.g., checking a button label or that a modal opens), inject mock state via `preview_eval` rather than concluding the feature is untestable

### Keeping This Spec Current
- The functional spec must be updated in the **same commit** as any feature change
- Do not defer spec updates — a stale spec gives the wrong context at the start of the next session
- Update the section that owns the changed feature; add new sections for new entity types or major new capabilities
- **Always tell the user** when the spec was updated — state which section(s) changed and what was added/modified. This allows the user to notice if a spec update was skipped when it should have happened.

---

## Part 14: Deployment

- **Hosting**: GitHub Pages — live at `https://mywolflife.github.io/SecondBrain`
- **GitHub username**: `MyWolfLife`
- **Branch**: `main` (deployed automatically from main branch)
- **Push protocol**: Always send the ntfy.sh notification before `git push` — Windows requires a credential confirmation prompt:
  ```
  curl -d "Ready to push — please confirm the Windows prompt" ntfy.sh/WolfLifeBishop
  ```
- **Notifications**: Task completion notifications sent to `ntfy.sh/WolfLifeBishop`

---

## Part 15: Firestore Data Model

All collections live under `/users/{uid}/`. Every module uses `userCol('collectionName')` to scope reads/writes.

### Yard

| Collection | Key Fields |
|------------|------------|
| `zones` | name, parentId, level (1/2/3), createdAt |
| `plants` | name, alias?, zoneId, metadata{}, profilePhotoData?, createdAt |
| `weeds` | name, treatmentMethod, applicationTiming, notes, zoneIds[], profilePhotoData?, createdAt |
| `chemicals` | name, notes, createdAt |
| `activities` | targetType, targetId, description, notes, date, chemicalIds[], savedActionId?, placeId? |
| `savedActions` | name, description, chemicalIds[], notes |
| `tags` | name, active (bool, default true), createdAt |

### House

| Collection | Key Fields |
|------------|------------|
| `floors` | name, floorNumber, createdAt |
| `rooms` | name, floorId, sortOrder, createdAt |
| `things` | name, category, roomId, description, worth, notes, profilePhotoData?, createdAt |
| `subThings` | name, thingId, description, worth, tags[], profilePhotoData?, createdAt |
| `subThingItems` | name, subThingId, description, worth, tags[], profilePhotoData?, createdAt |
| `floorPlans` | floorId, widthFt, heightFt, rooms[], doors[], windows[], updatedAt |
| `breakers` | slotNumber, label, amperage, type, status, notes |

### Garage

| Collection | Key Fields |
|------------|------------|
| `garageRooms` | name, order, createdAt |
| `garageThings` | name, roomId, category, description, worth, notes, beneficiaryContactId?, createdAt |
| `garageSubThings` | name, thingId, tags[], beneficiaryContactId?, createdAt |

### Structures

| Collection | Key Fields |
|------------|------------|
| `structures` | name, type, notes, createdAt |
| `structureThings` | name, structureId, category, description, worth, notes, beneficiaryContactId?, createdAt |
| `structureSubThings` | name, thingId, tags[], beneficiaryContactId?, createdAt |

### Vehicles

| Collection | Key Fields |
|------------|------------|
| `vehicles` | year, make, model, trim, color, vin, licensePlate, purchaseDate, purchasePrice, notes, archived, archivedAt, archivedReason, profilePhotoData?, createdAt |
| `mileageLogs` | vehicleId, date, mileage, notes, createdAt |

### Collections

| Collection | Key Fields |
|------------|------------|
| `collections` | name, type, label1, label2, label3, beneficiaryContactId?, createdAt |
| `collectionItems` | collectionId, name, typeData{}, acquiredDate, pricePaid, estimatedValue, notes, locationRef{}, profilePhotoData?, beneficiaryContactId?, createdAt |

### Life

| Collection | Key Fields |
|------------|------------|
| `people` | name, nickname, category (Personal/Medical Professional/Medical Facility/Service Professional/Other), specialty?, phone, email, address, facebookUrl, howKnown, notes, profilePhotoData?, parentPersonId?, createdAt |
| `peopleImportantDates` | personId, label, month, day, year?, notes, createdAt |
| `peopleInteractions` | personId, date, notes, createdAt |
| `peopleCategories` | name, createdAt |
| `journalEntries` | date, entryTime, entryText, mentionedPersonIds[], placeIds[], photos[]{imageData,caption}, isCheckin, checkinCoords?{lat,lng}, sourceEventId?, sourceVisitId?, sourceBucketId?, createdAt, updatedAt |
| `journalTrackingItems` | date, category, value, createdAt |
| `journalCategories` | name, createdAt |
| `lifeEvents` | title, description, startDate, endDate?, startTime?, endTime?, location? (manual text), locationContactId? (people doc ID), categoryId?, status, peopleIds[], notes?, miniLogEnabled, createdAt |
| `lifeCategories` | name, color, createdAt |
| `lifeEventLogs` | logDate, logTime, body, eventId, mentionedPersonIds[], createdAt |
| `notebooks` | name, color, noteCount, createdAt, updatedAt |
| `notes` | notebookId, body, createdAt, updatedAt |

### Health

| Collection | Key Fields |
|------------|------------|
| `healthVisits` | date, type, provider (legacy), providerType (legacy), facilityContactId, providerContactId, concernIds[], conditionIds[], reason, whatWasDone, outcome, cost, notes, linkedJournalEntryId? |
| `medications` | name, dosage, purpose, prescribedBy, prescribedAtVisitId?, startDate, endDate, status, type, concernIds[], conditionIds[] |
| `concerns` | title, bodyArea, startDate, status (open/resolved/promoted), resolvedDate, summary, promotedToConditionId?, promotedDate? |
| `healthConcernLogs` | concernId, date, note, painScale?, type (manual/system/visit-note), visitId? |
| `conditions` | name, category, diagnosedDate, diagnosedBy, status (active/managed/resolved), managementNotes |
| `healthConditionLogs` | conditionId, date, note, painScale?, type (manual/system/visit-note), visitId?, createdAt |
| `healthCareTeam` | single doc (`default`): members[{role, providerContactId?, facilityContactId?}] |
| `bloodWork` | date, lab, orderedBy, notes, markers[] |
| `vitals` | date, time, type, value1, value2?, unit, notes |
| `supplements` | name, dosage, brand, reason, frequency, startDate, endDate, status |
| `vaccinations` | name, date, dateApproximate, provider, lotNumber, nextDueDate |
| `eyePrescriptions` | date, type, rightEye{}, leftEye{}, pd, provider |
| `insurance` | provider, policyNumber, groupNumber, memberId, copay, deductible, photoDocuments[] |
| `emergencyInfo` | emergencyContacts[], allergies[], medicalAdvances, dnr, notes |
| `healthAppointments` | date, time, type, facilityContactId, providerContactId, concernIds[], conditionIds[], notes, status (scheduled/completed/cancelled/converted), linkedVisitId |

### Shared

| Collection | Key Fields |
|------------|------------|
| `photos` | targetType, targetId, imageData (Base64), caption, takenAt, createdAt |
| `facts` | targetType, targetId, label, value, createdAt |
| `problems` | targetType, targetId, description, notes, status, dateLogged, resolvedAt |
| `projects` | targetType, targetId, title, notes, tagIds[], status, items[], completedAt |
| `calendarEvents` | title, description, date, recurring{type,intervalDays}?, targetType?, targetId?, zoneIds[], savedActionId?, trackingCategory?, completed, completedDates[], cancelledDates[] |

### Life Projects

| Collection | Key Fields |
|------------|------------|
| `lifeProjects` | title, description, template, status, mode, archived, startDate, endDate, startedAt (trips), targetType, targetId, people[], bookingTypes[], links[], createdAt, updatedAt |
| `lifeProjects/{id}/todoItems` | text, done, notes, sortOrder |
| `lifeProjects/{id}/days` | date, label, location, sortOrder, items[] |
| `lifeProjects/{id}/bookings` | name, type, startDate, multiDay, endDate, startTime, endTime, confirmation, cost, costNote, paymentStatus, contact, address, link, notes, sortOrder |
| `lifeProjects/{id}/bookingPhotos` | bookingId, imageData, caption, createdAt |
| `lifeProjects/{id}/projectPhotos` | imageData, caption, createdAt |
| `lifeProjects/{id}/receipts` | description, amount, category, imageData, createdAt |
| `lifeProjects/{id}/itemPhotos` | itemId, name, sortOrder, createdAt  (light index — no image data) |
| `lifeProjects/{id}/itemPhotoData` | imageData  (same doc id as its `itemPhotos` entry; fetched on demand) |
| `lifeProjects/{id}/packingItems` | text, done, notes, category, sortOrder |
| `lifeProjects/{id}/projectNotes` | title, text, createdAt, sortOrder |

### Investments

| Collection / Path | Key Fields |
|-------------------|------------|
| `investments/{personId}/accounts` | nickname, accountType, institution, last4, url, loginNotes, beneficiary, accountNumberEnc, usernameEnc, passwordEnc, archived, sortOrder, createdAt |
| `settings/investments` | enrolledPersonIds[] |

`personId` = `'self'` for the logged-in user, or a `people` doc ID for tracked contacts.

Encrypted fields (`accountNumberEnc`, `usernameEnc`, `passwordEnc`) are AES-GCM ciphertext stored as base64 strings via `legacy-crypto.js`. The same passphrase and session key are shared with the Legacy section.

Legacy overlay fields (`currentValue`, `whatToDo`, `legacyNotes`) will be added to the same account docs by the Legacy Financial Accounts feature (not yet built).

### Stock Analyzer

| Collection / Path | Key Fields |
|-------------------|------------|
| `analyzerConfig/universe` | watchlist[], excluded[], updatedAt, discoverEnabled, discoverMinMarketCap, discoverMinVolume, discoverList[{t,n}], discoverFetchedAt (Stage 3.4) |
| `analyzerBacktests` | createdAt, params{startDate,endDate,cadence,exits{},detectors{}}, universeSize, fridays, results{perDetector[]}, signals[] (capped 500), signalsTruncated |
| `analyzerScans` | createdAt, date, params, regime{}, funnel{scanned,passedBaseRate,triggered,shortlisted}, durationMs, candidates[{ticker,detector,…,dismissed,thesisDraft,exits{}}] |
| `analyzerTrades` | createdAt, ticker, detector, scanId, scanDate, thesis, entryDate, entryPrice, shares?, exits{}, targetPrice, stopPrice, status, closeDate, closePrice, closeReason, retPct, spyRetPct, thesisVerdict, closeNotes |
| `analyzerEstimates` | weekId (Monday date, doc id), date, createdAt, count, data{TICKER:{epsCurrY, epsNextY, numAnalysts, fyLabel}} — weekly analyst-consensus snapshots for the divergence metric (Phase 3, Stage 3.2) |

Static data file (not Firestore): `data/sp500.json` — S&P 500 constituents `{asOf, source, count, companies:[{t,n,s}]}`.

### Bucket List

| Collection | Key Fields |
|------------|------------|
| `bucketList` | name, kind, why, notes, tags[], geo{country,countryCode,region,city,venue,address,lat,lng,precision,approxLat?,approxLng?,approxFailed?}, timing{type,months[],season,startDate,endDate,yearly,label}, website, links[], status (want/planned/visited/dismissed), priority (1-3), visitedDate, source, createdAt, updatedAt |
| `webLinks` | name, url, description, category ('' = none), tags[] (lowercase), favorite, thumb, createdAt |
| `timelineEvents` | title, category, notes, precision, when{}, approx, endYear, endMonth, ongoing, sortDate, placeName, address{}, whoText, personIds[], createdAt |
| `workoutLinks` | name, url, description, tags[] (lowercase), favorite, thumb, doneLog[{id, date, minutes, note, activityId}], createdAt |
| `programs` | name, description, source, tags[], archived, weeks[{from, to, block, note, days[{label, workoutId}]}], createdAt, updatedAt |

### Places

| Collection | Key Fields |
|------------|------------|
| `places` | name, address, lat, lng, fsqId?, osmId? (legacy), category?, status (1=active/0=deleted), createdAt (private, or inside the `allPlaces` share while shared — plus createdBy/updatedBy) |

### Settings

| Path | Fields |
|------|--------|
| `settings/llm` | provider, apiKey, model? |
| `settings/journal` | defaultDateRange |
| `settings/investments` | enrolledPersonIds[] |
| `settings/sharing` | displayName (the name other people see; defaults to the part of the email before the @) |

### Sharing: people and invites (`sharing.js`, route `#sharing`)

**Plan**: `SharedSpacesBuildPlan.md` (chunk S2), rules in `firestore.rules` / `FirestoreRules.md`. Only the connection part is built so far (groups and actual sharing come in S3+).

- **Settings → Sharing** (tile in the Settings hub). Cards: **Your name**, **People**, **Invite someone**, **Enter an invite code**. If the user runs on their own Firebase project (`usingCustomFirebase`) a note explains sharing only works inside the default shared project.
- **Invite someone**: makes an 8-character code (letters/numbers, no 0/O/1/I/L), shown as `ABCD-1234`, with a Copy button. Single use, expires in 7 days. Stored as a document in the top-level `invites` collection (document ID = code, no dash) with `fromUid`, `fromName`, `expiresAt` (Timestamp), `usedBy`, `usedByName`, `usedAt` (null until used).
- **Enter an invite code**: case and dash don't matter. "No such code" and "already used" give the same message; your own invite and an expired one give their own messages. Redeeming fills in `usedBy`, `usedByName`, `usedAt`. That filled-in invite **is** the connection, so both people see each other under **People** with no writes into anyone's private area.
- **People**: everyone connected (both directions, de-duplicated by account). **Disconnect** (after a confirm) deletes every invite document joining the two; a new invite is needed to reconnect. Unused invites show under "Invites waiting to be used" with a **Cancel** button (also shown as expired once past their date). *(Disconnecting will also remove the person from groups and recompute shares once those exist — S3/S5.)*
- **Groups** (chunk S3): a **Groups** card between People and Invite someone. Make a group by name (names are unique per person, case-insensitive), **Rename** (prompt), **Delete** (confirm; the people in it are not affected), and in each group **+ Add a person…** (a dropdown of connected people not yet in it) and a ✕ on each member chip to remove them. Stored in the top-level `groups` collection: `ownerUid`, `name`, `memberUids[]`, `memberNames{uid: name}` (a copy of the name, used for display and later for the share guest lists), `createdAt`. Only the owner can read or change a group (rules); members cannot see which groups they are in. Everyone can make groups. A group is only a list for now: nothing is shared with it until S5.
- Groups stay in step with connections: **Disconnect** removes that person from all of the user's groups, and on every load of the page anyone who is no longer connected (the other person disconnected) is removed from groups, and changed names are refreshed. *(S5 will also recompute the guest list of any share using the group.)*
- **Shared with me** card: lists every share where the person is in `editorUids` or `viewerUids`, with a left-side badge ("Can edit" / "View only"), the title and the owner's name. Empty message when nothing is shared. (Two queries, edit wins if both match.) Only the list exists so far; nothing can be shared until S5.
- **Display** card: checkbox **Show who added/modified** (per person, stored in `settings/sharing.showWhoEdited`, default off, loaded at startup by `shLoadPrefs()`). The app always records the stamps; this only controls the "Added by … · date / Changed by …" labels from `shWhoLabel()` (shows "you" for the person's own entries; hidden for items with no stamps).
- **Plumbing for later chunks** (`sharing.js`, no UI): `shareCol(shareId, name)` (a share's subcollection, behind the Offline Trip Mode lock), `dataCol(name, shareId)` (the share's collection when `shareId` is set, else `userCol(name)` — features will call this with `window.currentShareId`), `shStamp(data, isNew)` (adds `createdBy/createdAt/updatedBy/updatedAt` to every write into a share), `shLoadSharedWithMe()`, `shLoadMyShares()`. Share documents: `shares/{id}` with `ownerUid, kind, title, shareGroups{}, viewerUids[], editorUids[], names{uid:name}, createdAt`; contents are subcollections with the same names as private collections. **Order rules force:** create the share document first (own write), then its contents; delete contents before the share document.
- `topCol(name)` (in `sharing.js`) returns a top-level collection wrapped by `_guardFirestoreRef`, so Offline Trip Mode's read-only lock applies to invites too.
- **Security** (`firestore.rules`): a code can be looked up by anyone signed in (it is unguessable), but a person can only list invites they made or used; a code can be used once, before it expires, never by its creator, and only the "used" fields can change; either person can delete (disconnect).

### Dev Notes (Shared)

**Routes**: `#devnotes` (list), `#devnote/new` (create), `#devnote/{id}` (detail/edit)  
**File**: `devnotes.js`  
**Firestore**:
- `db.collection('sharedDevNotes')` — **not** per-user; all users share this collection. Fields: `text`, `author`, `createdAt`
- `db.collection('sharedDevNotePhotos')` — photos attached to dev notes. Fields: `noteId`, `imageData` (Base64), `createdAt`

Shared scratchpad accessible from Settings → Dev Notes. All logged-in users can read, add, edit, and delete notes.

#### List page (`#devnotes`)
- **Filter bar**: "Open" (default) / "Fixed" toggle buttons + search box
  - Open: shows only notes where `fixed` is false or absent
  - Fixed: shows only resolved notes; cards display a green "✓ Fixed · date" badge and resolution preview
  - Search filters within the active tab across note text and resolution text
- Cards show: fixed badge (if resolved), doc ID, date + author, text preview, resolution preview (fixed notes)
  - Fixed badge shows formatted fixed date: "✓ Fixed · May 5, 2026"
  - Author line on fixed cards shows "Reported: &lt;date&gt; · &lt;author&gt;" to distinguish reported-date from fixed-date
- **Open** — navigates to `#devnote/{id}` full-page view
- **Delete** — confirms, then deletes note and all its photos

#### Detail/Edit page (`#devnote/{id}` and `#devnote/new`)
- Large textarea (full-page, resizable) for note text
- **Doc ID badge** at the top — click to copy to clipboard
- **Fixed / Resolved section**: checkbox "Mark as Fixed / Resolved"; when checked reveals:
  - **Reported** — read-only display of the note's `createdAt` date (e.g. "May 5, 2026")
  - **Fixed Date** — date picker, defaults to today when first checked
  - **Resolution** — textarea to describe what was done to fix the issue
  - All three editable fields saved to `sharedDevNotes` as `fixed`, `fixedDate`, `fixedNote`
- **Photos section**: "Add from Gallery" (file picker) and "Paste" (clipboard) buttons; photos stored in `userCol('photos')` with `targetType:'devnote'`; thumbnail grid with click-to-enlarge lightbox; delete individual photos from lightbox. Pasting a photo before entering any text is allowed — the note is auto-saved as a draft (empty text) first.
- **Save** button (also Ctrl+Enter); on new note, saves first then shows doc ID badge and action row
- **Copy to Notebook…** — picks a personal notebook and copies text + photos into `userCol('notes')` / `userCol('photos')`
- **Delete Note** — confirms, deletes note and all its photos, returns to list
- Edit preserves the original author; does not overwrite with editor's identity

#### SecondBrain integration
- `ADD_DEV_NOTE` action writes to `sharedDevNotes` **unless** the user selects a personal notebook in the confirm screen's "Save to" dropdown, in which case it saves to `userCol('notes')` (with photo support) and navigates to that notebook
