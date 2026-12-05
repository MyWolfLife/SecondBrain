// ============================================================
// placepicker.js — a small reusable "pick places" box (search my places + Foursquare, chips, add new)
//
// Used by Memories (a list of places) and Timeline events (one place). Items are {id, name}: the place's
// Firestore id plus its name as it was when picked (so a memory or timeline shared with someone still
// shows a name even when that person cannot open the place itself).
//
//   ppMount('memoryEditPlaces', { multi: true, items: [...], onChange: fn(items), readOnly: false })
//   ppItems(rootId)            → [{id, name}]
//   ppSetReadOnly(rootId, bool)
//
// Searching uses placesSearchByName() (my saved places first, then Foursquare when configured). Picking a venue
// that is not saved yet saves it as a place (placesSaveNew). "+ Add “text” as a new place" saves just a name.
// ============================================================

var _ppState = {};     // rootId → { multi, items, onChange, readOnly, venues[] }

function _ppEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Draw the picker into #rootId. opts: { multi, items, onChange, readOnly, canOpen (default true — chip names link to the place) }. */
function ppMount(rootId, opts) {
    var root = document.getElementById(rootId);
    if (!root) return;
    opts = opts || {};
    var st = _ppState[rootId] = {
        multi: !!opts.multi,
        items: (opts.items || []).map(function(x) { return { id: x.id, name: x.name || '' }; }),
        onChange: opts.onChange || null,
        readOnly: !!opts.readOnly,
        canOpen: opts.canOpen !== false,
        venues: []
    };
    root.innerHTML =
        '<div class="journal-place-chips-row pp-chips" style="display:none;"></div>' +
        '<div class="pp-search" style="position:relative;">' +
            '<input type="text" class="pp-input" autocomplete="off" placeholder="' + (st.multi ? 'Search for a place to add…' : 'Search for a place…') + '">' +
            '<input type="text" class="pp-near" autocomplete="off" placeholder="Near (city or area — optional)" style="margin-top:6px;">' +
            '<div class="journal-place-dropdown pp-dropdown" style="display:none;"></div>' +
        '</div>';

    var input = root.querySelector('.pp-input'), near = root.querySelector('.pp-near'), drop = root.querySelector('.pp-dropdown');
    var timer = null;
    var run = function() {
        clearTimeout(timer);
        var q = input.value.trim();
        if (q.length < 2) { drop.style.display = 'none'; return; }
        timer = setTimeout(async function() {
            try {
                var results = await placesSearchByName(q, null, null, near.value.trim() || null);
                _ppShowDropdown(rootId, results, q);
            } catch (err) { console.warn('Place search error:', err); _ppShowDropdown(rootId, [], q); }
        }, 450);
    };
    input.oninput = run;
    near.oninput = run;
    input.onblur = function() { setTimeout(function() { drop.style.display = 'none'; }, 200); };

    _ppRender(rootId);
    _ppRefreshNames(rootId);
}

function ppItems(rootId) { return _ppState[rootId] ? _ppState[rootId].items.map(function(x) { return { id: x.id, name: x.name }; }) : []; }

function ppSetReadOnly(rootId, ro) {
    var st = _ppState[rootId];
    if (!st) return;
    st.readOnly = !!ro;
    _ppRender(rootId);
}

/** Where a name has changed since it was picked, show the place's current name (when this person can open the place). */
async function _ppRefreshNames(rootId) {
    var st = _ppState[rootId];
    if (!st) return;
    var changed = false;
    for (var i = 0; i < st.items.length; i++) {
        try {
            var d = await placeCol().doc(st.items[i].id).get();
            if (d.exists && d.data().name && d.data().name !== st.items[i].name) { st.items[i].name = d.data().name; changed = true; }
        } catch (e) { /* can't open this place: keep the saved name */ }
    }
    if (changed && _ppState[rootId] === st) _ppRender(rootId);
}

function _ppRender(rootId) {
    var root = document.getElementById(rootId);
    var st = _ppState[rootId];
    if (!root || !st) return;
    var chips = root.querySelector('.pp-chips');
    var search = root.querySelector('.pp-search');
    // A single-place picker with a place already chosen hides the search until it is removed
    var full = !st.multi && st.items.length >= 1;
    search.style.display = (st.readOnly || full) ? 'none' : '';
    if (!st.items.length) { chips.style.display = 'none'; chips.innerHTML = ''; return; }
    chips.innerHTML = st.items.map(function(it, i) {
        var name = _ppEsc(it.name || '(Place)');
        return '<span class="journal-place-chip">' +
            (st.canOpen ? '<a href="#place/' + _ppEsc(it.id) + '" style="color:inherit;text-decoration:underline;">' + name + '</a>' : name) +
            (st.readOnly ? '' : ' <button type="button" class="journal-place-chip-remove" onmousedown="ppRemove(\'' + rootId + '\',' + i + ')" title="Remove">&times;</button>') +
            '</span>';
    }).join('');
    chips.style.display = '';
}

function ppRemove(rootId, idx) {
    var st = _ppState[rootId];
    if (!st || st.readOnly) return;
    st.items.splice(idx, 1);
    _ppRender(rootId);
    if (st.onChange) st.onChange(ppItems(rootId));
}

function _ppShowDropdown(rootId, venues, query) {
    var root = document.getElementById(rootId);
    var st = _ppState[rootId];
    if (!root || !st) return;
    var drop = root.querySelector('.pp-dropdown');
    st.venues = (venues || []).slice(0, 8);
    var html = st.venues.map(function(v, i) {
        var sub = [v.category, v.address].filter(Boolean).join(' · ');
        return '<div class="journal-place-dropdown-item" onmousedown="ppPick(\'' + rootId + '\',' + i + ')">' +
                   '<div class="journal-place-dropdown-name">' + _ppEsc(v.name || '') + (v.existingId ? ' ⭐' : '') + '</div>' +
                   (sub ? '<div class="journal-place-dropdown-sub">' + _ppEsc(sub) + '</div>' : '') +
               '</div>';
    }).join('');
    st.query = query;
    html += '<div class="journal-place-dropdown-item" onmousedown="ppPick(\'' + rootId + '\',-1)">' +
                '<div class="journal-place-dropdown-name">➕ Add “' + _ppEsc(query) + '” as a new place</div>' +
            '</div>';
    drop.innerHTML = html;
    drop.style.display = '';
}

/** Choose a search result (idx) — or idx -1 for "add what I typed as a new place". */
async function ppPick(rootId, idx) {
    var root = document.getElementById(rootId);
    var st = _ppState[rootId];
    if (!root || !st || st.readOnly) return;
    var input = root.querySelector('.pp-input'), drop = root.querySelector('.pp-dropdown');
    drop.style.display = 'none';
    try {
        var id, name;
        if (idx === -1) {
            name = (st.query || input.value).trim();
            if (!name) return;
            var ref = await placeCol().add({
                name: name, address: null, category: null, lat: null, lng: null, fsqId: null, osmId: null,
                status: 1, createdAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            id = ref.id;
        } else {
            var v = st.venues[idx];
            if (!v) return;
            name = v.name || '(Place)';
            id = v.existingId || await placesSaveNew(v);       // saves a new place (dedup + enrichment inside)
        }
        input.value = '';
        if (!st.multi) st.items = [];
        if (!st.items.some(function(x) { return x.id === id; })) st.items.push({ id: id, name: name });
        _ppRender(rootId);
        if (st.onChange) st.onChange(ppItems(rootId));
    } catch (err) {
        console.error('Place picker: could not add the place:', err);
        alert('Could not save that place. Try again.');
    }
}
