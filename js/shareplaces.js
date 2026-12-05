// ============================================================
// shareplaces.js — sharing ALL my places (Settings → Places)
//
// The owner shares the whole places list with groups (View only / Can edit) so someone else can add and
// correct places for me. Stop sharing moves every place — including ones other people added or changed —
// back into my private data.
//
//   shares/{shareId}: kind 'allPlaces', title 'All places', shareGroups, viewerUids, editorUids, names, ownerUid
//   shares/{shareId}/places/{id}   the places (same IDs as private, so journal check-ins, trips and
//                                  activities keep finding them)
//
// What is NOT shared: a place's facts, photos, activities and the journal entries that point at it. Those
// stay in the owner's private data, so on someone else's place only the place itself is shown/edited.
//
// places.js / journal.js / activities.js / trips.js read and write through placeCol() instead of
// userCol('places'), exactly like memories use memCol: it looks in my private data AND in my own
// 'allPlaces' share (queries), and sends a single document to wherever it lives. Places shared WITH me are
// reachable by id the same way and are listed by plSharedWithMe().
// ============================================================

var _plOwn     = {};      // {shareId: {data}}   my 'allPlaces' share (at most one)
var _plWithMe  = {};      // {shareId: {role, ownerName, data}}   place shares shared with me
var _plIdx     = {};      // {placeId: shareId}   which share each shared place lives in
var _plLoadedAt = 0;
var _plLoading  = null;
var _placeNewShareId = null;   // set by "+ New place in …": where the next new place goes

function _plIsKind(s) { return s.kind === 'allPlaces'; }

/** Finds my place share and the ones shared with me, and which share each place lives in (cached ~5 min; force=true after a change). */
async function plLoad(force) {
    if (!force && _plLoadedAt && Date.now() - _plLoadedAt < 300000) return;
    if (_plLoading) return _plLoading;
    _plLoading = (async function() {
        try {
            var mine   = (await shLoadMyShares()).filter(_plIsKind);
            var withMe = (await shLoadSharedWithMe()).filter(_plIsKind);
            var own = {}, wm = {}, idx = {};
            mine.forEach(function(s) { own[s.id] = { data: s.data }; });
            withMe.forEach(function(s) { wm[s.id] = { role: s.role, ownerName: s.ownerName, data: s.data }; });
            var ids = Object.keys(own).concat(Object.keys(wm));
            for (var i = 0; i < ids.length; i++) {
                try {
                    var snap = await shareCol(ids[i], 'places').get();
                    snap.docs.forEach(function(d) { idx[d.id] = ids[i]; });
                } catch (err) { console.warn('plLoad: could not read the places of a share:', err.message); }
            }
            _plOwn = own; _plWithMe = wm; _plIdx = idx; _plLoadedAt = Date.now();
        } finally { _plLoading = null; }
    })();
    return _plLoading;
}

function plShareOf(placeId) { return _plIdx[placeId] || null; }
/** 'owner' (mine, private or in my share) | 'edit' | 'view'. */
function plRoleFor(placeId) {
    var sid = plShareOf(placeId);
    if (!sid || _plOwn[sid]) return 'owner';
    return _plWithMe[sid] ? _plWithMe[sid].role : 'owner';
}
function plCanEdit(placeId) { return plRoleFor(placeId) !== 'view'; }
/** Info about someone else's share a place lives in ({ownerName, role}), or null for my own places. */
function plForeignInfo(placeId) {
    var sid = plShareOf(placeId);
    return (sid && _plWithMe[sid]) ? { shareId: sid, ownerName: _plWithMe[sid].ownerName, role: _plWithMe[sid].role } : null;
}
/** The share ID of my 'allPlaces' share, or null. */
function plOwnShareId() {
    var ids = Object.keys(_plOwn);
    return ids.length ? ids[0] : null;
}

/** Who/when stamps for a place that lives in a share (shareId given); a plain createdAt/updatedAt otherwise. */
function plStamp(data, isNew, shareId) {
    if (shareId) return shStamp(data, isNew);
    var out = Object.assign({}, data);
    out.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
    if (isNew) out.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    return out;
}

// ---------- placeCol: places, private + my share ----------

function _plCol(sid) { return sid ? shareCol(sid, 'places') : userCol('places'); }

function _PlQuery(ops) { this.ops = ops; }
['where', 'orderBy', 'limit'].forEach(function(m) {
    _PlQuery.prototype[m] = function() { return new _PlQuery(this.ops.concat([{ t: m, a: Array.prototype.slice.call(arguments) }])); };
});
_PlQuery.prototype._on = function(col) {
    var q = col;
    this.ops.forEach(function(op) { q = q[op.t].apply(q, op.a); });
    return q;
};
/** Runs the query on my private places and on my own share; merges the results like one snapshot. */
_PlQuery.prototype.get = async function() {
    await plLoad();
    var self = this;
    var sids = Object.keys(_plOwn);
    var sources = [self._on(userCol('places'))].concat(sids.map(function(sid) { return self._on(shareCol(sid, 'places')); }));
    var results = await Promise.all(sources.map(function(q) { return q.get(); }));
    var docs = [];
    results.forEach(function(r) { docs = docs.concat(r.docs); });
    var order = self.ops.filter(function(o) { return o.t === 'orderBy'; })[0];
    if (order && results.length > 1) {
        var f = order.a[0], dir = order.a[1] === 'desc' ? -1 : 1;
        docs.sort(function(a, b) { var x = a.data()[f], y = b.data()[f]; return (x < y ? -1 : x > y ? 1 : 0) * dir; });
    }
    var lim = self.ops.filter(function(o) { return o.t === 'limit'; })[0];
    if (lim && results.length > 1) docs = docs.slice(0, lim.a[0]);
    return { docs: docs, size: docs.length, empty: docs.length === 0,
             forEach: function(fn) { docs.forEach(fn); }, metadata: { fromCache: false } };
};
/** New places go into my own share when I have one. ("+ New place in …" adds straight into the other person's share — see _placesSave.) */
_PlQuery.prototype.add = async function(data) {
    await plLoad();
    var sid = plOwnShareId();
    var ref = await _plCol(sid).add(sid ? plStamp(data, true, sid) : data);
    if (sid) _plIdx[ref.id] = sid;
    return ref;
};
_PlQuery.prototype.doc = function(id) {
    if (id === undefined) return userCol('places').doc();
    return new _PlDoc(id);
};

function _PlDoc(id) { this.id = id; }
/** Where this place lives: the index knows places present at the last load; otherwise look in my private data, then in each share. */
_PlDoc.prototype._ref = async function() {
    await plLoad();
    if (_plIdx[this.id]) return _plCol(_plIdx[this.id]).doc(this.id);
    var shareIds = Object.keys(_plOwn).concat(Object.keys(_plWithMe));
    var priv = userCol('places').doc(this.id);
    if (!shareIds.length) return priv;
    if ((await priv.get()).exists) return priv;
    for (var i = 0; i < shareIds.length; i++) {
        try {
            var r = shareCol(shareIds[i], 'places').doc(this.id);
            if ((await r.get()).exists) { _plIdx[this.id] = shareIds[i]; return r; }
        } catch (e) { /* not readable: not there */ }
    }
    return priv;
};
_PlDoc.prototype.get    = async function() { return (await this._ref()).get(); };
_PlDoc.prototype.set    = async function() { var r = await this._ref(); return r.set.apply(r, arguments); };
/** Updates add who/when stamps when the place lives in a share. */
_PlDoc.prototype.update = async function(data) {
    var r = await this._ref();
    var sid = _plIdx[this.id] || null;
    return r.update(sid ? shStamp(data, false) : data);
};
_PlDoc.prototype.delete = async function() { var r = await this._ref(); var res = await r.delete(); delete _plIdx[this.id]; return res; };

/** Use instead of userCol('places'). */
function placeCol() { return new _PlQuery([]); }

/** Places other people shared with me (active ones): [{id, data, shareId, role, ownerName}]. */
async function plSharedWithMe() {
    await plLoad();
    var out = [];
    var ids = Object.keys(_plWithMe);
    for (var i = 0; i < ids.length; i++) {
        var w = _plWithMe[ids[i]];
        try {
            var docs = (await shareCol(ids[i], 'places').get()).docs;
            docs.forEach(function(d) {
                if (d.data().status === 0) return;                    // deleted (hidden) places
                out.push({ id: d.id, data: d.data(), shareId: ids[i], role: w.role, ownerName: w.ownerName });
                _plIdx[d.id] = ids[i];
            });
        } catch (err) { console.warn('Could not read shared places:', err); }
    }
    return out;
}

/** Share buttons on the Places page: "Share all…" (owner) next to + Add. */
function plRenderListControls() {
    var addBtn = document.getElementById('addPlaceBtn');
    if (!addBtn) return;
    var btn = document.getElementById('placesShareAllBtn');
    if (!btn) {
        btn = document.createElement('button');
        btn.className = 'btn btn-secondary btn-small';
        btn.id = 'placesShareAllBtn';
        btn.onclick = function() { shOpenPlacesShareDialog(); };
        addBtn.parentNode.insertBefore(btn, addBtn);
    }
    plLoad().then(function() { btn.textContent = plOwnShareId() ? 'Sharing all…' : 'Share all…'; });
}

/** After sharing / changing who / stopping: reload the page that is showing. */
async function _plAfterShareChange() {
    await plLoad(true);
    if (window.location.hash.indexOf('#place/') === 0) window.location.hash = '#places';
    else loadPlacesPage();
}

// ---------- Moving places into / out of the share ----------

function _plRows(docs) { return docs.map(function(d) { return { id: d.id, data: backupSerialize(d.data()) }; }); }

function _plBackupFile(docs, type) {
    var stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    backupDownload('Bishop_Places_Backup_' + stamp + '.json',
        { version: 1, type: type, exportedAt: new Date().toISOString(), places: _plRows(docs) });
}

/** Share all my private places. Nothing private is removed until the shared copy is checked. */
async function plShareAll(shareGroups) {
    await plLoad(true);
    if (plOwnShareId()) throw new Error('You already share all your places.');
    var me = _shMyUid();
    var groups = await _shLoadGroups();
    var flat = shFlatten(shareGroups, groups, me, await shGetMyName());

    _shProgress('Reading your places…');
    var places = (await userCol('places').get()).docs;

    _shProgress('Saving a backup file…');
    _plBackupFile(places, 'places-before-share');

    var shareId = db.collection('shares').doc().id;
    var created = false;
    try {
        _shProgress('Creating the shared area…');
        await topCol('shares').doc(shareId).set({      // its own write first: the rules read this document
            ownerUid: me, kind: 'allPlaces', title: 'All places',
            shareGroups: shareGroups, viewerUids: flat.viewerUids, editorUids: flat.editorUids, names: flat.names,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        created = true;
        var ops = places.map(function(d) {
            var data = Object.assign({}, d.data());
            data.createdBy = data.createdBy || me;
            data.updatedBy = data.updatedBy || me;
            return { ref: shareCol(shareId, 'places').doc(d.id), data: data };
        });
        await shBatchSet(ops, function(n, total) { _shProgress('Copying… ' + n + ' of ' + total); });

        _shProgress('Checking the copy…');
        var check = (await shareCol(shareId, 'places').get()).size;
        if (check < places.length) throw new Error('The copy does not match the original (' + check + ' of ' + places.length + ').');
    } catch (err) {
        console.error('plShareAll failed, rolling back:', err);
        _shProgress('Something went wrong — undoing. Your places have not been changed.', true);
        if (created) { try { await _plPurge(shareId); } catch (e2) { console.error('rollback failed:', e2); } }
        throw err;
    }

    try {
        _shProgress('Removing the private copy…');
        await shBatchDelete(places.map(function(d) { return d.ref; }), function(n, total) { _shProgress('Removing the private copy… ' + n + ' of ' + total); });
    } catch (err) {
        console.error('Could not remove the private originals:', err);
        throw new Error('Shared, but the private copy could not be fully removed (' + err.message + '). Nothing is lost; tell the developer before changing anything.');
    }
    await plLoad(true);
    return shareId;
}

/** Stop sharing: every place — including ones other people added or changed — comes back to my private places. */
async function plUnshareAll(shareId) {
    await plLoad(true);
    if (!_plOwn[shareId]) throw new Error('That is not your places share.');
    _shProgress('Reading the shared places…');
    var places = (await shareCol(shareId, 'places').get()).docs;

    _shProgress('Saving a backup file…');
    _plBackupFile(places, 'places-before-unshare');

    var ops = places.map(function(d) { return { ref: userCol('places').doc(d.id), data: Object.assign({}, d.data()) }; });
    try {
        await shBatchSet(ops, function(n, total) { _shProgress('Moving back… ' + n + ' of ' + total); });
        _shProgress('Checking the copy…');
        var check = (await userCol('places').get()).size;
        if (check < places.length) throw new Error('The copy does not match (' + check + ' of ' + places.length + ').');
    } catch (err) {
        console.error('plUnshareAll failed, rolling back:', err);
        _shProgress('Something went wrong — undoing. Your places are still shared.', true);
        try { await shBatchDelete(ops.map(function(o) { return o.ref; })); } catch (e2) { console.error('rollback failed:', e2); }
        throw err;
    }
    _shProgress('Removing the shared copy…');
    await _plPurge(shareId);
    await plLoad(true);
}

/** Deletes every place in the share, then the share document. */
async function _plPurge(shareId) {
    var snap = await shareCol(shareId, 'places').get();
    await shBatchDelete(snap.docs.map(function(d) { return d.ref; }));
    await topCol('shares').doc(shareId).delete();
}

// ---------- Backup and restore of my shared places ----------
// Added to the Data backup as the extra key sharedPlaces. Restored as PRIVATE places, unless the places
// are shared right now (then they are left alone).

async function plBackupShared() {
    await plLoad(true);
    var sid = plOwnShareId();
    if (!sid) return null;
    return { shareId: sid, share: backupSerialize(_plOwn[sid].data),
             places: _plRows((await shareCol(sid, 'places').get()).docs) };
}

async function plRestoreShared(payload, log) {
    var e = payload.sharedPlaces;
    if (!e) return;
    await plLoad(true);
    if (plOwnShareId()) { log('• Your places are still shared — the shared places in this backup were left as they are.'); return; }
    var rows = e.places || [];
    await shBatchSet(rows.map(function(r) { return { ref: userCol('places').doc(r.id), data: r.data }; }));
    log('✓ Shared places restored as your private places (' + rows.length + '). Share them again if you want.', '#2e7d32');
}
