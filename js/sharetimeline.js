// ============================================================
// sharetimeline.js — sharing the whole Life → Timeline
//
// The owner can share the ENTIRE timeline (not single events) with groups (View only / Can edit).
// The typical use: someone else enters events for me, then I stop sharing and every event —
// including the ones they added — is back in my private data, owned by me.
//
//   shares/{shareId}: kind 'timeline', title 'Timeline', shareGroups, viewerUids, editorUids, names, ownerUid,
//                     birthday {year,month,day}|null  (the owner's, so viewers see the owner's age on each event)
//   shares/{shareId}/timelineEvents/{id}   the events (same IDs as private)
//
// Same method as the Yard and "all memories": backup file → create the share → copy with the same
// IDs → check the counts → delete the private originals (roll back on any failure). Stop sharing is
// the reverse. New events the owner adds while shared go into the share (tlCol does that).
//
// timeline.js reads and writes through tlCol() instead of userCol('timelineEvents'). One timeline is
// "active" at a time: mine (private, or inside my share) or one that was shared WITH me. A small
// switcher on the Timeline page picks which.
//
//   window.tlShareId    null = my own private timeline, otherwise the share ID
//   window.tlRole       'owner' (also for private) | 'edit' | 'view'
//   window.tlShareData  the share document's data (names{} for "Added by" labels)
//
// Memories are NOT part of the timeline share (they have their own, sharememory.js). On someone's shared
// timeline you see only the memories that same owner shared with you (timeline.js _tlSharedMemoryDocs).
// ============================================================

var TL_CHOICE_KEY = 'bishopTimelineChoice';   // per-device convenience: which timeline was last open ('own' or a share ID)
var _tlsOwn = null;          // { id, data }  my timeline share, or null
var _tlsWithMe = [];         // [{ id, role, ownerName, data }]  timelines shared with me
var _tlsLoading = null;
window.tlShareId = null;
window.tlRole = 'owner';
window.tlShareData = null;

/** Finds my timeline share and the ones shared with me, then picks the active one. Safe to call often. */
async function tlsLoad(force) {
    if (!force && window._tlsReady) return;
    if (_tlsLoading) return _tlsLoading;
    _tlsLoading = (async function() {
        try {
            var mine = (await shLoadMyShares()).filter(function(s) { return s.kind === 'timeline'; });
            var withMe = (await shLoadSharedWithMe()).filter(function(s) { return s.kind === 'timeline'; });
            _tlsOwn = mine.length ? { id: mine[0].id, data: mine[0].data } : null;
            _tlsWithMe = withMe.map(function(s) { return { id: s.id, role: s.role, ownerName: s.ownerName, data: s.data }; });
            window._tlsReady = true;
        } catch (err) {
            console.error('tlsLoad failed:', err);
            _tlsOwn = null; _tlsWithMe = [];
        } finally { _tlsLoading = null; }
        _tlsPickActive();
    })();
    return _tlsLoading;
}

/** The timelines I can look at: mine first, then each one shared with me. */
function tlsOptions() {
    var opts = [{ key: 'own', shareId: _tlsOwn ? _tlsOwn.id : null, role: 'owner',
                  data: _tlsOwn ? _tlsOwn.data : null, label: 'My timeline' }];
    _tlsWithMe.forEach(function(w) {
        opts.push({ key: w.id, shareId: w.id, role: w.role, data: w.data,
                    label: w.ownerName + '’s timeline (' + (w.role === 'edit' ? 'can edit' : 'view only') + ')' });
    });
    return opts;
}

function _tlsPickActive() {
    var opts = tlsOptions();
    var want = null;
    try { want = localStorage.getItem(TL_CHOICE_KEY); } catch (e) { /* ok */ }
    var opt = opts.filter(function(o) { return o.key === want; })[0] || opts[0];
    window.tlShareId = opt.shareId;
    window.tlRole = opt.role;
    window.tlShareData = opt.data;
    window._tlsActiveKey = opt.key;
}

/** Await before reading or writing timeline events. */
function tlReady() { return tlsLoad(false); }

/** The collection holding the active timeline's events. */
function tlCol() {
    return window.tlShareId ? shareCol(window.tlShareId, 'timelineEvents') : userCol('timelineEvents');
}
function tlCanEdit() { return window.tlRole !== 'view'; }
function tlIsOwner() { return window.tlRole === 'owner'; }
/** True when I am looking at someone else's timeline. */
function tlIsForeign() { return window.tlRole !== 'owner'; }

/**
 * Owner only: keep my birthday {year, month, day} on the share document so people viewing my shared
 * timeline can show MY age on each event. Runs after _tlBirth is loaded; writes only when it changed.
 */
async function tlsSyncBirthday() {
    if (!_tlsOwn || !tlIsOwner()) return;
    var want = _tlBirth || null;
    if (JSON.stringify(want) === JSON.stringify(_tlsOwn.data.birthday || null)) return;
    try {
        await topCol('shares').doc(_tlsOwn.id).update({ birthday: want });
        _tlsOwn.data.birthday = want;
        window.tlShareData = _tlsOwn.data;
    } catch (err) { console.error('tlsSyncBirthday failed:', err); }
}

/** Add who/when stamps when the event lives in a share; a plain createdAt for private ones. */
function tlStamp(data, isNew) {
    if (window.tlShareId) return shStamp(data, isNew);
    var out = Object.assign({}, data);
    if (isNew) out.createdAt = firebase.firestore.FieldValue.serverTimestamp();
    return out;
}

function tlSwitch(key) {
    try { localStorage.setItem(TL_CHOICE_KEY, key); } catch (e) { /* ok */ }
    _tlsPickActive();
    loadTimelinePage();
}

/** The "which timeline" dropdown; '' when there is only mine. */
function tlsSwitcherHtml() {
    var opts = tlsOptions();
    if (opts.length < 2) return '';
    return '<select id="tlSwitch" class="wl-sort" onchange="tlSwitch(this.value)">' +
        opts.map(function(o) {
            return '<option value="' + o.key + '"' + (o.key === window._tlsActiveKey ? ' selected' : '') + '>' + escapeHtml(o.label) + '</option>';
        }).join('') + '</select>';
}

/** Share / Sharing… button for my own timeline (owner only). */
function tlsShareButtonHtml() {
    if (!tlIsOwner()) return '';
    return '<button type="button" class="btn btn-secondary" onclick="shOpenTimelineShareDialog()">' +
           (window.tlShareId ? 'Sharing…' : 'Share…') + '</button>';
}

/** After sharing, changing who, or stopping: pick the timeline again and redraw. */
async function _tlsAfterShareChange() {
    try { localStorage.removeItem(TL_CHOICE_KEY); } catch (e) { /* ok */ }
    await tlsLoad(true);
    loadTimelinePage();
}

// ---------- Moving events into / out of the share ----------

function _tlsRows(docs) { return docs.map(function(d) { return { id: d.id, data: backupSerialize(d.data()) }; }); }

function _tlsBackupFile(docs, type) {
    var stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    backupDownload('Bishop_Timeline_Backup_' + stamp + '.json',
        { version: 1, type: type, exportedAt: new Date().toISOString(), timelineEvents: _tlsRows(docs) });
}

/** Share my whole private timeline. Nothing private is removed until the shared copy is checked. */
async function tlsShare(shareGroups) {
    await tlsLoad(true);
    if (_tlsOwn) throw new Error('Your timeline is already shared.');
    var me = _shMyUid();
    var groups = await _shLoadGroups();
    var flat = shFlatten(shareGroups, groups, me, await shGetMyName());

    _shProgress('Reading your timeline…');
    var events = (await userCol('timelineEvents').get()).docs;

    _shProgress('Saving a backup file…');
    _tlsBackupFile(events, 'timeline-before-share');

    var shareId = db.collection('shares').doc().id;
    var created = false;
    try {
        _shProgress('Creating the shared area…');
        await _tlLoadBirthday();                       // my birthday travels on the share so viewers can show my age
        await topCol('shares').doc(shareId).set({      // its own write first: the rules read this document
            ownerUid: me, kind: 'timeline', title: 'Timeline', birthday: _tlBirth || null,
            shareGroups: shareGroups, viewerUids: flat.viewerUids, editorUids: flat.editorUids, names: flat.names,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
        });
        created = true;
        var ops = events.map(function(d) {
            var data = Object.assign({}, d.data());
            data.createdBy = data.createdBy || me;
            data.updatedBy = data.updatedBy || me;
            return { ref: shareCol(shareId, 'timelineEvents').doc(d.id), data: data };
        });
        await shBatchSet(ops, function(n, total) { _shProgress('Copying… ' + n + ' of ' + total); });

        _shProgress('Checking the copy…');
        var check = (await shareCol(shareId, 'timelineEvents').get()).size;
        if (check < events.length) throw new Error('The copy does not match the original (' + check + ' of ' + events.length + ').');
    } catch (err) {
        console.error('tlsShare failed, rolling back:', err);
        _shProgress('Something went wrong — undoing. Your timeline has not been changed.', true);
        if (created) { try { await _tlsPurge(shareId); } catch (e2) { console.error('rollback failed:', e2); } }
        throw err;
    }

    try {
        _shProgress('Removing the private copy…');
        await shBatchDelete(events.map(function(d) { return d.ref; }), function(n, total) { _shProgress('Removing the private copy… ' + n + ' of ' + total); });
    } catch (err) {
        console.error('Could not remove the private originals:', err);
        throw new Error('Shared, but the private copy could not be fully removed (' + err.message + '). Nothing is lost; tell the developer before changing anything.');
    }
    return shareId;
}

/** Stop sharing: every event — including the ones other people added or changed — comes back to my private timeline. */
async function tlsUnshare(shareId) {
    if (!_tlsOwn || _tlsOwn.id !== shareId) throw new Error('That is not your timeline share.');
    _shProgress('Reading the shared timeline…');
    var events = (await shareCol(shareId, 'timelineEvents').get()).docs;

    _shProgress('Saving a backup file…');
    _tlsBackupFile(events, 'timeline-before-unshare');

    var ops = events.map(function(d) { return { ref: userCol('timelineEvents').doc(d.id), data: Object.assign({}, d.data()) }; });
    try {
        await shBatchSet(ops, function(n, total) { _shProgress('Moving back… ' + n + ' of ' + total); });
        _shProgress('Checking the copy…');
        var check = (await userCol('timelineEvents').get()).size;
        if (check < events.length) throw new Error('The copy does not match (' + check + ' of ' + events.length + ').');
    } catch (err) {
        console.error('tlsUnshare failed, rolling back:', err);
        _shProgress('Something went wrong — undoing. Your timeline is still shared.', true);
        try { await shBatchDelete(ops.map(function(o) { return o.ref; })); } catch (e2) { console.error('rollback failed:', e2); }
        throw err;
    }
    _shProgress('Removing the shared copy…');
    await _tlsPurge(shareId);
}

/** Deletes every event in the share, then the share document. */
async function _tlsPurge(shareId) {
    var snap = await shareCol(shareId, 'timelineEvents').get();
    await shBatchDelete(snap.docs.map(function(d) { return d.ref; }));
    await topCol('shares').doc(shareId).delete();
}

// ---------- Backup and restore of my shared timeline ----------
// Added to the Data backup as the extra key sharedTimeline. Restored as PRIVATE events, unless the
// timeline is shared right now (then it is left alone).

async function tlsBackupShared() {
    await tlsLoad(true);
    if (!_tlsOwn) return null;
    return { shareId: _tlsOwn.id, share: backupSerialize(_tlsOwn.data),
             timelineEvents: _tlsRows((await shareCol(_tlsOwn.id, 'timelineEvents').get()).docs) };
}

async function tlsRestoreShared(payload, log) {
    var e = payload.sharedTimeline;
    if (!e) return;
    await tlsLoad(true);
    if (_tlsOwn) { log('• Your timeline is still shared — the shared timeline in this backup was left as it is.'); return; }
    var rows = e.timelineEvents || [];
    await shBatchSet(rows.map(function(r) { return { ref: userCol('timelineEvents').doc(r.id), data: r.data }; }));
    log('✓ Shared timeline restored as your private timeline (' + rows.length + ' events). Share it again if you want.', '#2e7d32');
}
