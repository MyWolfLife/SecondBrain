// ============================================================
// timeline.js — Life → Timeline
// A timeline of my life: schools, jobs, homes, trips, games, races — what / when / where / who.
// Dates may be fuzzy ("Fall 1988", "Early 1980s", "about 1981–1983"), so a date is picked with a
// precision instead of being forced to a day (the date code is shared with Memories: fuzzydate.js). Memories (Thoughts → Memories) are merged into the
// list read-only; tapping one opens the memory.
//
// Pages:
//   #timeline              list: search box, category chips, oldest/newest toggle, grouped by decade → year
//   #timeline-event/new    add an event   (#timeline-event/:id = edit)
//
// Firestore (per-user, userCol — or inside my timeline share, see sharetimeline.js tlCol): timelineEvents
//   { title, category, notes,
//     precision ('day'|'month'|'season'|'year'|'decade'|'range'),
//     when { year, month, day, season, decade, part ('early'|'mid'|'late'|''), toYear },
//     approx (bool — "about"),
//     endYear, endMonth (0 = year only), ongoing (bool)   — optional end of a span (school, a job)
//     sortDate  'YYYY-MM-DD' earliest possible date (what the list sorts by),
//     placeName, placeId, placeLinkName (one linked saved place, optional), address { street, city, state, zip },
//     whoText (raw text; "@Name" marks a linked contact), personIds[],
//     createdAt }
//
// Categories: a starter list plus whatever is already in use. New ones are typed on an event.
// Memories are read from the existing `memories` collection (title, dateText, dateNote, precision/when/…, sortDate, location).
// ============================================================

var TL_STARTER_CATEGORIES = ['School', 'Work', 'Home', 'Trip', 'Sports', 'Race', 'Other'];
var TL_MEMORY = '__memory__';               // the "Memories" filter chip

var _tlEvents = [];             // timeline events, loaded by the list page
var _tlMemories = [];           // memories shaped like events {isMemory, id, title, dateText, sortDate}
var _tlFilter = {               // kept while you move around the app (not across reloads)
    text: '',
    category: '',               // '' = all, TL_MEMORY, or a category name
    order: 'oldest',            // 'oldest' | 'newest'
    view: (function() { try { return localStorage.getItem('bishopTimelineView') === 'list' ? 'list' : 'cards'; } catch (e) { return 'cards'; } })()   // 'cards' | 'list' (remembered on this device)
};
var _tlEdit = null;             // the event being edited { id|null, personIds:Set }
var _tlPeopleCache = null;      // contacts for @ / @@ mentions
var _tlBirth = null;            // my birthday {year, month, day} from the Me contact (for ages), or null

// ─── Small helpers ───────────────────────────────────────────────────────────

function _tlEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _tlCrumbs(crumbs) {
    var html = '<a href="#life">Life</a>';
    crumbs.forEach(function(c) {
        html += '<span class="separator">&rsaquo;</span>' +
                (c[1] ? '<a href="' + c[1] + '">' + c[0] + '</a>' : '<span>' + c[0] + '</span>');
    });
    window.scrollTo(0, 0);
    document.getElementById('breadcrumbBar').innerHTML = html;
    document.getElementById('headerTitle').innerHTML =
        '<a href="#main" class="home-link">' + (window.appName || 'My Life') + '</a>';
}

function _tlCleanCategory(c) { return String(c || '').trim().replace(/\s+/g, ' '); }

/** Starter categories + any in use, A–Z after the starters. */
function _tlAllCategories() {
    var seen = {}, list = [];
    TL_STARTER_CATEGORIES.forEach(function(c) { seen[c.toLowerCase()] = true; list.push(c); });
    var extra = [];
    _tlEvents.forEach(function(e) {
        if (e.category && !seen[e.category.toLowerCase()]) { seen[e.category.toLowerCase()] = true; extra.push(e.category); }
    });
    extra.sort(function(a, b) { return a.toLowerCase().localeCompare(b.toLowerCase()); });
    return list.concat(extra);
}

/** Use the spelling of an existing category if the typed one matches it in any case. */
function _tlMatchCategory(c) {
    c = _tlCleanCategory(c);
    var hit = _tlAllCategories().find(function(x) { return x.toLowerCase() === c.toLowerCase(); });
    return hit || c;
}

// ─── Dates: precision → sort date + display text ─────────────────────────────
// The date logic (precision, sort date, "Fall 1988", ages, the picker boxes) lives in fuzzydate.js,
// shared with Memories. These are the short names the rest of this file uses.

/** Words shown on the list, with my age when my birthday is known. */
function _tlWhenText(e) { return fdWhenText(e, _tlBirth) || e.dateText || ''; }     // a memory saved before the date picker only has its typed words

/** My birthday from the "Me" contact's Birthday important date, or null. Found once per page load. */
async function _tlLoadBirthday() {
    _tlBirth = null;
    try {
        var me = await pplCol('people').where('isMe', '==', true).limit(1).get();
        if (me.empty) return;
        var dates = await pplCol('peopleImportantDates').where('personId', '==', me.docs[0].id).get();
        dates.forEach(function(d) {
            var x = d.data();
            if (!_tlBirth && /birthday|bday|birthdate/i.test(x.label || '') && x.year && x.month && x.day) {
                _tlBirth = { year: +x.year, month: +x.month, day: +x.day };
            }
        });
    } catch (err) { console.error('Timeline: birthday load failed:', err); }
}


// ─── Loading ─────────────────────────────────────────────────────────────────

/** On someone else's timeline: only the memories THAT owner has shared with me (all of them or single ones),
 *  shaped like snapshots so _tlLoad can treat them like my own. Memories they didn't share with me stay hidden. */
async function _tlSharedMemoryDocs() {
    var ownerUid = window.tlShareData && window.tlShareData.ownerUid;
    var docs = [];
    try {
        var list = await mmSharedWithMe();      // sharememory.js: every memory shared with me, from any owner
        list.forEach(function(x) {
            var w = _mmWithMe[x.shareId];
            if (w && w.data.ownerUid === ownerUid) docs.push({ id: x.id, data: function() { return x.data; } });
        });
    } catch (err) { console.error('Timeline: shared memories not loaded:', err); }
    return { docs: docs };
}

async function _tlLoad() {
    await tlReady();                   // which timeline is active: mine, or one shared with me (sharetimeline.js)
    var foreign = tlIsForeign();       // someone else's timeline: no memories, no ages (those are mine)
    var results = await Promise.all([
        tlCol().get(),
        foreign ? _tlSharedMemoryDocs() : memCol('memories').get(),      // mine (incl. ones I have shared), or the owner's memories shared with me
        foreign ? Promise.resolve() : _tlLoadBirthday()
    ]);
    // Ages: my own timeline uses my Me contact's birthday. Someone else's uses THEIR birthday, which the
    // owner's app keeps on the share document (sharetimeline.js tlsSyncBirthday) so the viewer needs no contact access.
    if (foreign) _tlBirth = (window.tlShareData && window.tlShareData.birthday) || null;
    else tlsSyncBirthday();
    _tlEvents = results[0].docs.map(function(d) { var e = d.data(); e.id = d.id; return e; });
    _tlMemories = results[1].docs.map(function(d) {
        var m = d.data();
        return { isMemory: true, id: d.id, title: m.title || 'Untitled', dateText: m.dateText || '', dateNote: m.dateNote || '',
                 precision: m.precision || '', when: m.when || {}, approx: !!m.approx,
                 endYear: m.endYear || 0, endMonth: m.endMonth || 0, ongoing: !!m.ongoing,
                 sortDate: m.sortDate || '', placeName: m.location || '', category: '' };
    });
}

// ─── List page (#timeline) ───────────────────────────────────────────────────

async function loadTimelinePage() {
    _tlCrumbs([['Timeline']]);
    var el = document.getElementById('page-timeline');
    el.innerHTML = '<div class="page-header"><h2>Timeline</h2></div><div class="ex-status">Loading…</div>';
    try {
        await _tlLoad();
        await _tlLoadPeople();
    } catch (err) {
        console.error('Timeline: failed to load:', err);
        el.innerHTML = '<div class="page-header"><h2>Timeline</h2></div><div class="ex-status">Could not load the timeline.</div>';
        return;
    }
    // Drop a category filter that no longer exists
    if (_tlFilter.category && _tlFilter.category !== TL_MEMORY &&
        _tlAllCategories().indexOf(_tlFilter.category) === -1) _tlFilter.category = '';

    el.innerHTML =
        '<div class="page-header">' +
            '<h2>Timeline</h2>' +
            '<div class="page-header-actions">' +
                tlsSwitcherHtml() +
                tlsShareButtonHtml() +
                (tlCanEdit() ? '<a href="#timeline-event/new" class="btn btn-primary">+ Add Event</a>' : '') +
            '</div>' +
        '</div>' +
        '<div class="ex-toolbar">' +
            '<div class="ex-toolbar-row">' +
                '<input type="search" id="tlText" class="filter-input" placeholder="Search title, place, people, notes…" value="' + _tlEsc(_tlFilter.text) + '">' +
                '<select id="tlOrder" class="wl-sort">' +
                    '<option value="oldest">Oldest first</option>' +
                    '<option value="newest">Newest first</option>' +
                '</select>' +
            '</div>' +
            '<div class="ex-toolbar-row"><span class="wl-row-label">Category</span><div id="tlCatChips" class="wl-tag-chips"></div></div>' +
            '<div class="ex-toolbar-row"><span class="wl-row-label">View</span>' +
                '<label class="wo-inline-check"><input type="radio" name="tlView" value="cards"' + (_tlFilter.view === 'cards' ? ' checked' : '') + '> Cards</label>' +
                '<label class="wo-inline-check"><input type="radio" name="tlView" value="list"' + (_tlFilter.view === 'list' ? ' checked' : '') + '> List</label>' +
            '</div>' +
        '</div>' +
        '<div id="tlCount" class="wl-count"></div>' +
        '<div id="tlList"></div>';

    document.getElementById('tlOrder').value = _tlFilter.order;
    document.getElementById('tlText').addEventListener('input', function() { _tlFilter.text = this.value; _tlRenderList(); });
    document.getElementById('tlOrder').addEventListener('change', function() { _tlFilter.order = this.value; _tlRenderList(); });
    document.querySelectorAll('input[name="tlView"]').forEach(function(r) {
        r.addEventListener('change', function() {
            _tlFilter.view = this.value;
            try { localStorage.setItem('bishopTimelineView', this.value); } catch (e) { /* ok */ }
            _tlRenderList();
        });
    });
    document.getElementById('tlCatChips').addEventListener('click', function(ev) {
        var c = ev.target.closest('[data-cat]');
        if (!c) return;
        var cat = c.getAttribute('data-cat');
        _tlFilter.category = (_tlFilter.category === cat) ? '' : cat;   // tap again to clear
        _tlRenderChips();
        _tlRenderList();
    });
    _tlRenderChips();
    _tlRenderList();
}

function _tlChip(value, label, on) {
    return '<button type="button" class="wl-chip' + (on ? ' wl-chip--on' : '') + '" data-cat="' + _tlEsc(value) + '">' + _tlEsc(label) + '</button>';
}

function _tlRenderChips() {
    var cat = _tlFilter.category;
    var html = _tlChip('', 'All', !cat);
    _tlAllCategories().forEach(function(c) {
        var n = _tlEvents.filter(function(e) { return e.category === c; }).length;
        if (n || TL_STARTER_CATEGORIES.indexOf(c) !== -1) html += _tlChip(c, c + ' (' + n + ')', cat === c);
    });
    html += _tlChip(TL_MEMORY, 'Memories (' + _tlMemories.length + ')', cat === TL_MEMORY);
    document.getElementById('tlCatChips').innerHTML = html;
}

/** Events + memories that pass the search box and category chip. */
function _tlFiltered() {
    var text = _tlFilter.text.trim().toLowerCase();
    var cat = _tlFilter.category;
    var rows = [];
    if (cat !== TL_MEMORY) rows = rows.concat(_tlEvents);
    if (!cat || cat === TL_MEMORY) rows = rows.concat(_tlMemories);
    return rows.filter(function(r) {
        if (cat && cat !== TL_MEMORY && r.category !== cat) return false;
        if (text) {
            var hay = [r.title, r.placeName, r.whoText, r.notes, r.dateText, r.dateNote,
                       r.address ? [r.address.city, r.address.state, r.address.street].join(' ') : ''].join(' ').toLowerCase();
            if (hay.indexOf(text) === -1) return false;
        }
        return true;
    });
}

function _tlRenderList() {
    var list = document.getElementById('tlList');
    if (!list) return;
    var rows = _tlFiltered();
    var total = _tlEvents.length + _tlMemories.length;
    document.getElementById('tlCount').textContent = total ? rows.length + ' of ' + total + ' item' + (total === 1 ? '' : 's') : '';
    if (!rows.length) {
        list.innerHTML = '<div class="ex-status">' + (total
            ? 'Nothing matches.'
            : 'Nothing yet. Tap <strong>+ Add Event</strong> to record a school, a job, a trip, a game…') + '</div>';
        return;
    }

    var dated = rows.filter(function(r) { return r.sortDate; });
    var undated = rows.filter(function(r) { return !r.sortDate; });
    var dir = _tlFilter.order === 'newest' ? -1 : 1;
    dated.sort(function(a, b) {
        return dir * a.sortDate.localeCompare(b.sortDate) || (a.title || '').localeCompare(b.title || '');
    });

    if (_tlFilter.view === 'list') {
        undated.sort(function(a, b) { return (a.title || '').localeCompare(b.title || ''); });
        list.innerHTML = _tlListHtml(dated, undated);
        return;
    }

    // Group: decade header → year header → rows
    var html = '', lastDecade = null, lastYear = null;
    dated.forEach(function(r) {
        var year = r.sortDate.substr(0, 4);
        var decade = year.substr(0, 3) + '0s';
        if (decade !== lastDecade) { html += '<h3 class="tl-decade">' + decade + '</h3>'; lastDecade = decade; lastYear = null; }
        if (year !== lastYear) { html += '<h4 class="tl-year">' + year + '</h4>'; lastYear = year; }
        html += _tlCardHtml(r);
    });
    if (undated.length) {
        html += '<h3 class="tl-decade">No date</h3>';
        undated.sort(function(a, b) { return (a.title || '').localeCompare(b.title || ''); });
        undated.forEach(function(r) { html += _tlCardHtml(r); });
    }
    list.innerHTML = html;
}

/** List view: one table — Date, Age, Description, Place, Notes — a click anywhere on a row opens it. */
function _tlListHtml(dated, undated) {
    var rowHtml = function(r) {
        var href = r.isMemory ? '#memory-edit/' + r.id : '#timeline-event/' + r.id;
        var date = fdWhenText(r) || r.dateText || '';
        var age = r.sortDate ? fdAgeText(r, _tlBirth).replace(/ years? old$/, '') : '';
        var a = r.address || {};
        var place = [r.placeName, [a.city, a.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
        return '<tr class="tl-list-row" tabindex="0" data-href="' + href + '">' +
                   '<td class="tl-col-date">' + _tlEsc(date) + '</td>' +
                   '<td class="tl-col-age">' + _tlEsc(age) + '</td>' +
                   '<td class="tl-col-what">' + (r.isMemory ? '<span class="tl-badge-memory" title="Memory">📖</span> ' : '') + _tlEsc(r.title) + '</td>' +
                   '<td class="tl-col-place">' + _tlEsc(place) + '</td>' +
                   '<td class="tl-col-notes">' + _tlEsc(r.isMemory ? (r.dateNote || '') : (r.notes || '')) + '</td>' +
               '</tr>';
    };
    var html = '<div class="tl-list-wrap"><table class="tl-list-table"><thead><tr>' +
               '<th>Date</th><th>Age</th><th>Description</th><th>Place</th><th>Notes</th></tr></thead><tbody>';
    var lastDecade = null;
    dated.forEach(function(r) {
        var decade = r.sortDate.substr(0, 3) + '0s';
        if (decade !== lastDecade) { html += '<tr class="tl-list-decade"><td colspan="5">' + decade + '</td></tr>'; lastDecade = decade; }
        html += rowHtml(r);
    });
    if (undated.length) {
        html += '<tr class="tl-list-decade"><td colspan="5">No date</td></tr>';
        undated.forEach(function(r) { html += rowHtml(r); });
    }
    return html + '</tbody></table></div>';
}

// One handler for every list row (the table is rebuilt often)
document.addEventListener('click', function(e) {
    var row = e.target.closest && e.target.closest('.tl-list-row');
    if (row && row.dataset.href) location.hash = row.dataset.href;
});
document.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter') return;
    var row = e.target.closest && e.target.closest('.tl-list-row');
    if (row && row.dataset.href) location.hash = row.dataset.href;
});

function _tlCardHtml(r) {
    if (r.isMemory) {
        return '<a class="wo-card tl-card tl-card--memory" href="#memory-edit/' + r.id + '">' +
                   '<div class="wo-card-main">' +
                       '<div class="wo-badges"><span class="web-cat-badge tl-badge-memory">📖 Memory</span>' +
                           (_tlWhenText(r) ? '<span class="tl-when">' + _tlEsc(_tlWhenText(r)) + '</span>' : '') + '</div>' +
                       '<div class="wo-card-name">' + _tlEsc(r.title) + '</div>' +
                       (r.dateNote ? '<div class="wo-card-meta">' + _tlEsc(r.dateNote) + '</div>' : '') +
                       (r.placeName ? '<div class="wo-card-meta">📍 ' + _tlEsc(r.placeName) + '</div>' : '') +
                   '</div>' +
               '</a>';
    }
    var who = window.tlShareId ? shWhoLabel(r, window.tlShareData) : '';     // "Added by …" when that setting is on
    return '<a class="wo-card tl-card" href="#timeline-event/' + r.id + '">' +
               '<div class="wo-card-main">' +
                   (who ? '<div class="wo-card-meta" style="color:#888;font-size:0.8rem;">' + _tlEsc(who) + '</div>' : '') +
                   '<div class="wo-badges">' +
                       (r.category ? '<span class="web-cat-badge">' + _tlEsc(r.category) + '</span>' : '') +
                       '<span class="tl-when">' + _tlEsc(_tlWhenText(r)) + '</span>' +
                   '</div>' +
                   '<div class="wo-card-name">' + _tlEsc(r.title) + '</div>' +
                   _tlPlaceLine(r) +
                   (r.whoText ? '<div class="wo-card-meta">👥 ' + _tlWhoHtml(r) + '</div>' : '') +
                   (r.notes ? '<div class="wo-card-meta wl-desc">' + _tlEsc(r.notes) + '</div>' : '') +
               '</div>' +
           '</a>';
}

/** "📍 Atlanta-Fulton County Stadium · Atlanta, GA" */
function _tlPlaceLine(r) {
    var a = r.address || {};
    var cityState = [a.city, a.state].filter(Boolean).join(', ');
    var parts = [r.placeName, a.street, cityState].filter(Boolean);
    if (!parts.length) return '';
    var shown = parts.map(_tlEsc);
    // A linked place: its name (the first part, when it is the place name) opens the place. The card is itself a link,
    // so the click is kept from also opening the event.
    if (r.placeId && !tlIsForeign() && r.placeName && parts[0] === r.placeName) {
        shown[0] = '<span class="tl-person" onclick="event.preventDefault();event.stopPropagation();location.hash=\'#place/' + _tlEsc(r.placeId) + '\'">' + shown[0] + '</span>';
    }
    return '<div class="wo-card-meta">📍 ' + shown.join(' · ') + '</div>';
}

/** Who text with each linked "@Name" turned into a chip link to the contact. The card itself is a link,
 *  so the chip stops the click from also opening the event. */
function _tlWhoHtml(r) {
    var text = r.whoText || '';
    if (tlIsForeign()) return _tlEsc(text);       // someone else's contacts: I can't open them, so show plain text
    var ids = r.personIds || [];
    var byName = {};
    ids.forEach(function(id) {
        var p = (_tlPeopleCache || []).find(function(x) { return x.id === id; });
        if (p) byName[_tlMentionName(p)] = id;
    });
    var names = Object.keys(byName).sort(function(a, b) { return b.length - a.length; });
    if (!names.length) return _tlEsc(text);
    var pattern = names.map(function(n) { return '@' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|');
    return text.split(new RegExp('(' + pattern + ')(?!\\w)', 'g')).map(function(part) {
        var id = byName[part.replace(/^@/, '')];
        if (part.charAt(0) === '@' && id) {
            return '<span class="tl-person" onclick="event.preventDefault();event.stopPropagation();location.hash=\'#contact/' + id + '\'">' +
                   _tlEsc(part.substr(1)) + '</span>';
        }
        return _tlEsc(part);
    }).join('');
}

// ─── @ / @@ mentions in the Who box ──────────────────────────────────────────

function _tlMentionName(p) { return p.nickname || p.name.split(' ')[0]; }

async function _tlLoadPeople() {
    if (tlIsForeign()) return [];                 // my contacts must not be linked into someone else's timeline
    if (_tlPeopleCache) return _tlPeopleCache;
    try {
        var snap = await pplCol('people').get();
        _tlPeopleCache = snap.docs.map(function(doc) {
            var d = doc.data();
            return { id: doc.id, name: d.name || '', nickname: d.nickname || '', howKnown: d.howKnown || '', quickMention: !!d.quickMention };
        });
        _tlPeopleCache.sort(function(a, b) { return a.name.localeCompare(b.name); });
    } catch (err) { console.error('Timeline: people load failed:', err); _tlPeopleCache = []; }
    return _tlPeopleCache;
}

/** The "@" or "@@" word being typed just before the cursor, or null. */
function _tlMentionPrefix() {
    var inp = document.getElementById('tlWho');
    if (!inp) return null;
    var m = inp.value.substring(0, inp.selectionStart).match(/(@@?)(\w*)$/);
    return m ? { text: m[2], full: m[1].length === 2 } : null;
}

function _tlHideDropdown() {
    var drop = document.getElementById('tlMentionDropdown');
    if (drop) drop.classList.add('hidden');
}

function _tlShowDropdown(matches) {
    var drop = document.getElementById('tlMentionDropdown');
    if (!drop) return;
    drop.innerHTML = '';
    if (!matches.length) { drop.classList.add('hidden'); return; }
    matches.forEach(function(p) {
        var item = document.createElement('div');
        item.className = 'mention-item';
        item._person = p;
        item.innerHTML = _tlEsc(p.name) +
            (p.nickname ? ' <span class="mention-item-nick">(' + _tlEsc(p.nickname) + ')</span>' : '') +
            (p.howKnown ? ' <span class="mention-item-nick">' + _tlEsc(p.howKnown) + '</span>' : '');
        item.addEventListener('mousedown', function(e) { e.preventDefault(); _tlSelectMention(p); });
        item.addEventListener('touchend',  function(e) { e.preventDefault(); _tlSelectMention(p); });
        drop.appendChild(item);
    });
    drop.classList.remove('hidden');
}

function _tlSelectMention(p) {
    var pre = _tlMentionPrefix();
    if (!pre) { _tlHideDropdown(); return; }
    var inp = document.getElementById('tlWho');
    var pos = inp.selectionStart;
    var before = inp.value.substring(0, pos - pre.text.length - (pre.full ? 2 : 1));
    var after = inp.value.substring(pos);
    var name = _tlMentionName(p);
    inp.value = before + '@' + name + ' ' + after;
    inp.selectionStart = inp.selectionEnd = before.length + name.length + 2;
    _tlEdit.personIds.add(p.id);
    _tlHideDropdown();
    inp.focus();
}

async function _tlOnWhoInput() {
    var pre = _tlMentionPrefix();
    if (!pre) { _tlHideDropdown(); return; }
    var people = await _tlLoadPeople();
    var lower = pre.text.toLowerCase();
    _tlShowDropdown(people.filter(function(p) {
        var hit = p.name.toLowerCase().startsWith(lower) || (p.nickname && p.nickname.toLowerCase().startsWith(lower));
        return hit && (pre.full || p.quickMention);       // @ = quick list, @@ = everyone
    }).slice(0, 7));
}

function _tlOnWhoKeydown(e) {
    if (e.key === 'Escape') { _tlHideDropdown(); return; }
    if (e.key !== 'Tab' && e.key !== 'Enter') return;
    var drop = document.getElementById('tlMentionDropdown');
    if (drop && !drop.classList.contains('hidden') && drop.children.length) {
        e.preventDefault();
        e.stopPropagation();       // keep app.js's document-level Tab handler out of it
        if (drop.children[0]._person) _tlSelectMention(drop.children[0]._person);
    }
}

// ─── Add / edit page (#timeline-event/new, #timeline-event/:id) ──────────────

async function loadTimelineEventPage(id) {
    var isNew = id === 'new';
    _tlCrumbs([['Timeline', '#timeline'], [isNew ? 'Add Event' : 'Edit Event']]);
    var el = document.getElementById('page-timeline-event');
    el.innerHTML = '<div class="ex-status">Loading…</div>';

    var ev = { title: '', category: '', notes: '', precision: 'day', when: {}, approx: false,
               endYear: 0, endMonth: 0, ongoing: false, placeName: '', address: {}, whoText: '', personIds: [] };
    try {
        await _tlLoad();
        await _tlLoadPeople();
        if (!isNew) {
            var doc = await tlCol().doc(id).get();
            if (!doc.exists) { el.innerHTML = '<div class="ex-status">This event was not found.</div>'; return; }
            ev = Object.assign(ev, doc.data());
        }
    } catch (err) {
        console.error('Timeline: failed to load event:', err);
        el.innerHTML = '<div class="ex-status">Could not load the event.</div>';
        return;
    }
    // A new event starts in the category the list is filtered to
    if (isNew && !ev.category && _tlFilter.category && _tlFilter.category !== TL_MEMORY) ev.category = _tlFilter.category;
    _tlEdit = { id: isNew ? null : id, personIds: new Set(ev.personIds || []) };

    var catOptions = '<option value="">(No category)</option>' +
        _tlAllCategories().map(function(c) {
            return '<option value="' + _tlEsc(c) + '"' + (c === ev.category ? ' selected' : '') + '>' + _tlEsc(c) + '</option>';
        }).join('') + '<option value="__new__">+ New category…</option>';

    var a = ev.address || {};
    var hasAddress = !!(a.street || a.city || a.state || a.zip);

    el.innerHTML =
        '<div class="page-header"><h2>' + (isNew ? 'Add Event' : 'Edit Event') + '</h2></div>' +
        '<div class="wl-form">' +
            '<div class="form-group">' +
                '<label for="tlTitle">What <span class="required">*</span></label>' +
                '<input type="text" id="tlTitle" placeholder="e.g. Braves game, Started at Lockheed, 7th grade" value="' + _tlEsc(ev.title) + '">' +
            '</div>' +
            '<div class="form-group">' +
                '<label for="tlCat">Category</label>' +
                '<select id="tlCat">' + catOptions + '</select>' +
                '<input type="text" id="tlCatNew" class="hidden" placeholder="New category" style="margin-top:8px;">' +
            '</div>' +

            fdWidgetHtml('tl', ev) +      // the When boxes (fuzzydate.js)

            '<div class="form-group">' +
                '<label>Place <span style="color:#888;font-weight:normal;">(optional — one of your saved places)</span></label>' +
                '<div id="tlPlacePick"></div>' +
            '</div>' +
            '<div class="form-group">' +
                '<label for="tlPlace">Where</label>' +
                '<input type="text" id="tlPlace" placeholder="e.g. Atlanta-Fulton County Stadium, Atlanta, Decatur" value="' + _tlEsc(ev.placeName) + '">' +
                '<details class="tl-address"' + (hasAddress ? ' open' : '') + '>' +
                    '<summary>Add an address</summary>' +
                    '<input type="text" id="tlStreet" placeholder="Street" value="' + _tlEsc(a.street || '') + '">' +
                    '<div class="tl-when-fields">' +
                        '<input type="text" id="tlCity" placeholder="City" value="' + _tlEsc(a.city || '') + '">' +
                        '<input type="text" id="tlState" placeholder="State" maxlength="20" value="' + _tlEsc(a.state || '') + '">' +
                        '<input type="text" id="tlZip" placeholder="Zip" maxlength="10" value="' + _tlEsc(a.zip || '') + '">' +
                    '</div>' +
                '</details>' +
            '</div>' +

            '<div class="form-group" style="position:relative;">' +
                '<label for="tlWho">Who</label>' +
                '<input type="text" id="tlWho" autocomplete="off" placeholder="Roger, Dad… (type @ for a contact, @@ to search all)" value="' + _tlEsc(ev.whoText) + '">' +
                '<div id="tlMentionDropdown" class="mention-dropdown hidden"></div>' +
            '</div>' +
            '<div class="form-group">' +
                '<label for="tlNotes">Notes</label>' +
                '<textarea id="tlNotes" rows="3" placeholder="Anything else worth remembering">' + _tlEsc(ev.notes) + '</textarea>' +
            '</div>' +
            '<div class="wl-form-buttons">' +
                '<button type="button" class="btn btn-primary" id="tlSaveBtn">Save</button>' +
                '<a href="#timeline" class="btn btn-secondary">Cancel</a>' +
                (isNew ? '' : '<button type="button" class="btn btn-danger" id="tlDeleteBtn">Delete</button>') +
            '</div>' +
        '</div>';

    fdWidgetWire('tl', ev);

    // One linked place (placepicker.js). Picking one fills "Where" if it is empty. Someone else's timeline: my places
    // are not theirs to pick or open, so it only shows the place that was linked.
    ppMount('tlPlacePick', {
        multi: false,
        items: ev.placeId ? [{ id: ev.placeId, name: ev.placeLinkName || ev.placeName || '' }] : [],
        readOnly: tlIsForeign() || !tlCanEdit(),
        canOpen: !tlIsForeign(),
        onChange: function(items) {
            var where = document.getElementById('tlPlace');
            if (items.length && where && !where.value.trim()) where.value = items[0].name;
        }
    });
    document.getElementById('tlCat').addEventListener('change', function() {
        var isNewCat = this.value === '__new__';
        document.getElementById('tlCatNew').classList.toggle('hidden', !isNewCat);
        if (isNewCat) document.getElementById('tlCatNew').focus();
    });

    var who = document.getElementById('tlWho');
    who.addEventListener('input', _tlOnWhoInput);
    who.addEventListener('keydown', _tlOnWhoKeydown);
    who.addEventListener('blur', function() { setTimeout(_tlHideDropdown, 180); });

    document.getElementById('tlSaveBtn').addEventListener('click', _tlSave);
    if (!isNew) document.getElementById('tlDeleteBtn').addEventListener('click', _tlDelete);
    if (isNew) document.getElementById('tlTitle').focus();

    // View-only: show the event but lock every box and drop Save / Delete
    if (!tlCanEdit()) {
        el.querySelectorAll('input, select, textarea').forEach(function(x) { x.disabled = true; });
        var sv = document.getElementById('tlSaveBtn'); if (sv) sv.classList.add('hidden');
        var dl = document.getElementById('tlDeleteBtn'); if (dl) dl.classList.add('hidden');
        el.querySelectorAll('.wl-form-buttons a').forEach(function(a) { a.textContent = 'Back'; });
    }
}

async function _tlSave() {
    var title = document.getElementById('tlTitle').value.trim();
    if (!title) { alert('Please say what happened.'); return; }

    var category = document.getElementById('tlCat').value;
    if (category === '__new__') {
        category = _tlMatchCategory(document.getElementById('tlCatNew').value);
        if (!category) { alert('Please type the new category, or pick one from the list.'); return; }
    }

    var dt = fdWidgetRead('tl');
    if (dt.error) { alert(dt.error); return; }

    // Keep a linked contact only if its "@Name" is still in the Who text
    var whoText = document.getElementById('tlWho').value.trim();
    var personIds = [];
    _tlEdit.personIds.forEach(function(pid) {
        if (tlIsForeign()) { personIds.push(pid); return; }      // owner's contact links: leave them as they were
        var p = (_tlPeopleCache || []).find(function(x) { return x.id === pid; });
        if (p && new RegExp('@' + _tlMentionName(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?!\\w)').test(whoText)) personIds.push(pid);
    });

    var data = {
        title: title,
        category: category,
        notes: document.getElementById('tlNotes').value.trim(),
        precision: dt.precision,
        when: dt.when,
        approx: dt.approx,
        endYear: dt.endYear,
        endMonth: dt.endMonth,
        ongoing: dt.ongoing,
        sortDate: dt.sortDate,
        placeName: document.getElementById('tlPlace').value.trim(),
        placeId: (ppItems('tlPlacePick')[0] || {}).id || '',
        placeLinkName: (ppItems('tlPlacePick')[0] || {}).name || '',
        address: {
            street: document.getElementById('tlStreet').value.trim(),
            city:   document.getElementById('tlCity').value.trim(),
            state:  document.getElementById('tlState').value.trim(),
            zip:    document.getElementById('tlZip').value.trim()
        },
        whoText: whoText,
        personIds: personIds
    };
    var btn = document.getElementById('tlSaveBtn');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
        await tlReady();
        if (!tlCanEdit()) throw new Error('This timeline is view only.');
        if (_tlEdit.id) {
            await tlCol().doc(_tlEdit.id).update(tlStamp(data, false));
        } else {
            await tlCol().add(tlStamp(data, true));      // into my share too when my timeline is shared
        }
        location.hash = '#timeline';
    } catch (err) {
        console.error('Timeline: save failed:', err);
        alert('Failed to save. Please try again.');
        btn.disabled = false; btn.textContent = 'Save';
    }
}

async function _tlDelete() {
    if (!confirm('Delete this event?')) return;
    try {
        await tlCol().doc(_tlEdit.id).delete();
        location.hash = '#timeline';
    } catch (err) {
        console.error('Timeline: delete failed:', err);
        alert('Failed to delete. Please try again.');
    }
}
