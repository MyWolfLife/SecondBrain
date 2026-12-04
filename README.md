# Bishop / SecondBrain / MyLife — Start Here

**Audience:** any person, AI assistant or separate project that needs to understand this app quickly — especially one that will **read or write data in a test account** without ever having seen the code.

Read this file first. It is short on purpose and tells you what to read next. No passwords or keys are in this file (see [Credentials](#6-credentials)).

---

## 1. What the app is

A personal "life tracker" web app. It started as a yard/garden tracker (project name **Bishop**), and grew into a whole-life app (also called **SecondBrain** / **MyLife**): Yard, House, Garage, Structures, Vehicles, Collections, Life (journal, contacts, health, notes, calendar, trips, legacy, financial), Fitness/Workouts, Places & Check-In, and AI helpers.

- **Live app:** https://mywolflife.github.io/SecondBrain (GitHub Pages, static site, repo `MyWolfLife/SecondBrain`, branch `main`)
- **Tech:** plain HTML / CSS / vanilla JavaScript (no framework, no build step). Firebase compat SDK v10.14.0 from a CDN.
- **Backend:** none of its own. Firebase **Auth** (email + password) and **Firestore** only. Firebase project ID `bishop-62d43`, free Spark plan. There is **no Firebase Storage** — photos are Base64 strings inside Firestore documents.
- **Navigation:** hash-based single-page app (`#home`, `#zone/<id>`, `#plant/<id>` ...).
- **Local dev server:** `python -m http.server 8080` from the repo root → http://localhost:8080 (`.claude/launch.json` name `bishop-dev`).

## 2. The one idea you must understand: data is per-user

Every signed-in person has a completely separate private data area:

```
/users/{uid}/{collectionName}/{docId}
```

All the app's code goes through a helper `userCol('plants')` = `db.collection('users').doc(uid).collection('plants')`.
Security rules let a person read/write **only their own** `/users/{uid}/…` area. So:

- The **test account is an empty, isolated sandbox.** It cannot see the owner's real data, and nothing it does touches the owner's data.
- Anything the test account should see **must either be created inside it or shared into it** (next section).
- Settings and API keys are per-user too (e.g. LLM keys live in `users/{uid}/settings/llm`). A feature that calls an outside API will not work in the test account until its own key is entered there.

## 3. How sharing works (this is how another project gets at shared data)

The owner shares an area with another login. Sharing is built on **groups** and **shares** (design: `SharedSpacesBuildPlan.md`; rules: `firestore.rules`, explained in `FirestoreRules.md`).

1. People connect with a one-time invite code (Settings → Sharing). The owner puts people into **groups** (e.g. "Guest"), then shares a thing with a group as **View only** or **Can edit**.
2. When something is shared, its data is **moved** (same document IDs) out of `/users/{ownerUid}/…` into a container:

```
/shares/{shareId}                      ← the share document
    ownerUid, kind, title,
    shareGroups { groupId: 'view' | 'edit' },
    viewerUids[], editorUids[],        ← what the security rules check
    names { uid: displayName }, createdAt
/shares/{shareId}/{collectionName}/{docId}        ← the shared data
/shares/{shareId}/{collectionName}/{docId}/{subName}/{subId}   (one level deeper; rare)
```

3. Unsharing moves everything back to the owner — **including whatever the guest added**. The owner keeps it all.

**Share kinds** (`kind` on the share document) and what each holds:

| kind | Contains | Collections inside `/shares/{id}/` |
|---|---|---|
| `yard` | The whole Yard | `zones`, `plants`, `weeds`, `chemicals`, `savedActions`, `gpsShapes` (whole), plus rows of `activities`, `photos`, `problems`, `facts`, `projects` whose `targetType` is `zone`/`plant`/`weed`/`chemical` |
| `house` | The whole House section | `floors`, `rooms`, `things`, `subThings`, `subThingItems`, `floorPlans`, `breakerPanels`, plus the mixed collections above for house target types |
| `collection` | One Collection (albums, etc.) | `collections`, `collectionItems`, `photos`, `facts` |
| `checklist`, `contact`, `allContacts`, `memory`, `allMemories`, `thought`, `allThoughts`, `budget`, `credentials`, `financialPerson` | One item or a whole set | See `SharedChecklistContactsPlan.md`, `SharedThoughtsPlan.md`, `SharedFinancialPlan.md`, `MyLife-Functional-Spec.md` |

Only share kinds the owner has actually shared into the test account will exist. **The owner decides what; you do not choose.**

### Finding what has been shared with the test login

The app does exactly this (`shLoadSharedWithMe()` in `js/sharing.js`). A separate client signed in as the test user can do the same:

```js
// Firebase JS SDK (compat) — signed in as the test user
db.collection('shares').where('editorUids', 'array-contains', myUid).get()   // things I may edit
db.collection('shares').where('viewerUids', 'array-contains', myUid).get()   // things I may only read
```

Each result is a share document; its `kind` tells you what is inside, and its sub-collections are listed above. REST equivalent: Firestore `runQuery` on `shares` with an `array-contains` filter, using the signed-in user's ID token.

### What the test account is allowed to do (enforced by `firestore.rules`)

| Role | Read | Create / update inside the share | Delete inside the share | Change the share document itself |
|---|---|---|---|---|
| **view** | yes | **no** (refused) | no | no |
| **edit** | yes | yes | yes — except the top-level `collections` record | **no** |
| owner | yes | yes | yes | yes |

A write outside the share (another person's `/users/…`, an unshared collection, or the `shares/{id}` document) is **refused by the server**. A refusal is expected behaviour, not a bug to work around.

### Rules every writer must follow

1. **Stay inside `/shares/{shareId}/…`.** Do not write to the test account's own private `/users/{uid}/…` area *for the shared thing's data* — the app reads shared yard/house/etc. data from the share, not from the private copy, so private writes there will not show up in the shared view.
2. **Keep the same shape as the app writes.** Field names and types are in `MyLife-Functional-Spec.md`, **Part 15: Firestore Data Model** (and the section for each feature). Parent links are by document ID (`plants.zoneId` → a zone's ID; `rooms.floorId`; `collectionItems.collectionId`; `targetType` + `targetId` for activities/photos/problems/facts/projects). Create parents first, and use real IDs — a plant with a `zoneId` that doesn't exist will not appear where expected.
3. **Add the who-did-it stamps on every write into a share** (the app does; see `shStamp()` in `js/sharing.js`):
   - new document: `createdBy: <uid>`, `createdAt: serverTimestamp()`, `updatedBy: <uid>`, `updatedAt: serverTimestamp()`
   - change: `updatedBy`, `updatedAt`
4. **Dates:** most "date" fields are plain ISO strings (`"2026-12-04"`); `createdAt` style fields are Firestore Timestamps. When unsure, copy a document the app already wrote.
5. **Photos** are Base64 `imageData` in a `photos` document (`targetType`, `targetId`, `caption`, `createdAt`). Target about 100–200 KB each; a Firestore document is limited to 1 MiB. Skip photos unless a task needs them.
6. **Deleting** is allowed for editors but the owner cannot easily undo it — and the owner's real data is *not* in this account, so only delete what you created unless told otherwise.
7. **Do not touch** the `Private Vault`, Legacy, or Financial passphrase features, or anything marked encrypted. They use a per-person passphrase and are not meant to be written from outside the app.

## 4. Two ways to work with the test account

**A. Through the app's UI (simplest, and best for checking how it looks).**
Open the live app (or the local dev server), sign in as the test user, and use Shared with me / the Yard or House switcher. The app handles stamps, IDs and links for you. A browser-automation tool works fine here.

**B. Directly against Firestore as the test user.**
Sign in with the Firebase Auth email/password REST or JS SDK using the public web config in `js/firebase-config.js` (project `bishop-62d43`), then read/write `/shares/{shareId}/…` as above. This is fast for bulk data but you are responsible for correct shape, IDs and stamps (rule 3 above). **Do not use the Admin SDK or a service account** — it bypasses the rules and the sharing guarantees.

After a bulk write, open the app as the owner or the test user and check the screen the data should appear on.

## 5. Where everything is documented

| File | Use it for |
|---|---|
| **`MyLife-Functional-Spec.md`** | **Source of truth.** Every feature, route and the Firestore data model (Part 15). Part 1 = architecture, Part 11 = shared features (photos, facts, problems, tasks, activities, calendar events). |
| `AppHelp.md` | What each screen does, in user words. |
| `AllPlans.md` | Index of every plan document — find the one for a feature area. |
| `SharedSpacesBuildPlan.md` | Groups, invites, shares, roles, stamps (the sharing design). |
| `SharedYardPlan.md`, `SharedHousePlan.md`, `SharedChecklistContactsPlan.md`, `SharedThoughtsPlan.md`, `SharedFinancialPlan.md` | Per-area sharing detail. |
| `firestore.rules`, `FirestoreRules.md` | The deployed security rules in code and plain words. |
| `FirebaseSetup.md` | How the Firebase project is set up. |
| `CLAUDE.md` / `AGENTS.md` | Rules for the AI assistant that *develops* the app (commit/push cadence, cache-busting, etc.). Read only if you are changing app code. |
| `FutureEnhancements.md` | Ideas parked for later (not built). |

Code map: `index.html` (all screens and dialogs), `css/styles.css`, `js/*.js` (one file per feature; `app.js` = routing, `auth.js` = sign-in, `sharing.js` = sharing helpers, `firebase-config.js` = Firebase setup and `userCol()`), `sw.js` (service worker / offline cache).

## 6. Credentials

Passwords are **not** stored in this repo. The test logins are in the gitignored local file `.test-credentials.md` on the owner's machine, and the owner will give them to you directly. Never paste a password, API key or token into a committed file, a Firestore document, or a chat that is not the owner's.

## 7. If you are changing the app's code (not just data)

Follow `CLAUDE.md`. The short version: update `MyLife-Functional-Spec.md` and `AppHelp.md` in the same commit as any behaviour change, bump `CACHE_NAME` in `sw.js` **and** the `?v=` on each changed `<script>` tag in `index.html`, then commit and push to `main` (GitHub Pages deploys from there).

## 8. Quick sanity checklist for a new project

- [ ] I know I am signed in as the **test** user, not the owner.
- [ ] I asked/checked which shares exist for this user (query in §3) and their roles.
- [ ] I only write inside `/shares/{shareId}/…` where my role is `edit`.
- [ ] Parents exist before children; links use real document IDs.
- [ ] Every write has `createdBy/At`, `updatedBy/At`.
- [ ] I verified the result on the actual app screen.
