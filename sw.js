// Bishop Service Worker — Phase 2
// Caches all local static assets so the app loads offline.
// IMPORTANT: Bump CACHE_NAME on every deploy so users get fresh files.

var CACHE_NAME = 'bishop-v820';

// Web Share Target (Bucket List): the phone's share sheet POSTs a shared screenshot/text to
// SHARE_PATH. We stash it in SHARE_CACHE and redirect into the app, which picks it up (see
// bucketShareCheck in js/bucketlist-links.js). SHARE_CACHE is kept across SW updates.
var SHARE_CACHE = 'bishop-share';
var SHARE_PATH  = '/SecondBrain/share-target';

var STATIC_ASSETS = [
    '/SecondBrain/',
    '/SecondBrain/index.html',
    '/SecondBrain/manifest.json',
    '/SecondBrain/css/styles.css',
    '/SecondBrain/js/firebase-config.js',
    '/SecondBrain/js/auth.js',
    '/SecondBrain/js/zones.js',
    '/SecondBrain/js/plants.js',
    '/SecondBrain/js/problems.js',
    '/SecondBrain/js/facts.js',
    '/SecondBrain/js/projects.js',
    '/SecondBrain/js/chemicals.js',
    '/SecondBrain/js/tags.js',
    '/SecondBrain/js/activities.js',
    '/SecondBrain/js/photos.js',
    '/SecondBrain/js/weeds.js',
    '/SecondBrain/js/calendar.js',
    '/SecondBrain/js/gps.js',
    '/SecondBrain/js/settings.js',
    '/SecondBrain/js/sharing.js',
    '/SecondBrain/js/llm-usage.js',
    '/SecondBrain/js/devnotes.js',
    '/SecondBrain/js/house.js',
    '/SecondBrain/js/floorplan.js',
    '/SecondBrain/js/floorplanitem.js',
    '/SecondBrain/js/search.js',
    '/SecondBrain/js/activityreport.js',
    '/SecondBrain/js/checklists.js',
    '/SecondBrain/js/bulkactivity.js',
    '/SecondBrain/js/vehicles.js',
    '/SecondBrain/js/garage.js',
    '/SecondBrain/js/structures.js',
    '/SecondBrain/js/moveThings.js',
    '/SecondBrain/js/journal.js',
    '/SecondBrain/js/contacts.js',
    '/SecondBrain/js/people.js',
    '/SecondBrain/js/collections.js',
    '/SecondBrain/js/beneficiaries.js',
    '/SecondBrain/js/health.js',
    '/SecondBrain/js/notes.js',
    '/SecondBrain/js/lifecalendar.js',
    '/SecondBrain/js/life-projects.js',
    '/SecondBrain/js/trips.js',
    '/SecondBrain/js/life-projects-day-ai.js',
    '/SecondBrain/js/chat.js',
    '/SecondBrain/js/secondbrain.js',
    '/SecondBrain/js/sbissues.js',
    '/SecondBrain/js/places.js',
    '/SecondBrain/js/fuzzydate.js',
    '/SecondBrain/js/placepicker.js',
    '/SecondBrain/js/timeline.js',
    '/SecondBrain/js/bucketlist.js',
    '/SecondBrain/js/bucketlist-import.js',
    '/SecondBrain/js/bucketlist-links.js',
    '/SecondBrain/js/askai.js',
    '/SecondBrain/js/thoughts.js',
    '/SecondBrain/js/top10lists.js',
    '/SecondBrain/js/memories.js',
    '/SecondBrain/js/firebasesetup.js',
    '/SecondBrain/js/views.js',
    '/SecondBrain/js/legacy-crypto.js',
    '/SecondBrain/js/legacy.js',
    '/SecondBrain/js/sharekeys.js',
    '/SecondBrain/js/sharefin.js',
    '/SecondBrain/js/sharebudget.js',
    '/SecondBrain/js/sharechecklist.js',
    '/SecondBrain/js/sharecontact.js',
    '/SecondBrain/js/sharememory.js',
    '/SecondBrain/js/sharethought.js',
    '/SecondBrain/js/sharetimeline.js',
    '/SecondBrain/js/shareplaces.js',
    '/SecondBrain/js/credentials.js',
    '/SecondBrain/js/investments.js',
    '/SecondBrain/js/analyzer.js',
    '/SecondBrain/js/analyzer-fmp.js',
    '/SecondBrain/js/analyzer-data.js',
    '/SecondBrain/js/analyzer-engine.js',
    '/SecondBrain/js/analyzer-backtest.js',
    '/SecondBrain/js/analyzer-scan.js',
    '/SecondBrain/js/analyzer-trades.js',
    '/SecondBrain/js/analyzer-scoreboard.js',
    '/SecondBrain/js/analyzer-dualmomentum.js',
    '/SecondBrain/js/analyzer-stockmomentum.js',
    '/SecondBrain/js/analyzer-holdingshealth.js',
    '/SecondBrain/js/analyzer-qualityvalue.js',
    '/SecondBrain/js/analyzer-pead.js',
    '/SecondBrain/js/analyzer-news.js',
    '/SecondBrain/js/app.js',
    '/SecondBrain/js/offline-sync.js',
    '/SecondBrain/icons/icon-192.png',
    '/SecondBrain/icons/icon-512.png',
    '/SecondBrain/icons/icon-maskable-512.png'
];

// Install: cache all static assets
self.addEventListener('install', function(e) {
    e.waitUntil(
        caches.open(CACHE_NAME).then(function(cache) {
            // cache.addAll() would reuse files from the browser's HTTP cache (GitHub Pages allows
            // ~10 minutes), so a new version could precache OLD files and stay stale until the next
            // bump. cache:'reload' forces every file to come fresh from the network.
            return Promise.all(STATIC_ASSETS.map(function(url) {
                return fetch(new Request(url, { cache: 'reload' })).then(function(res) {
                    if (!res.ok) throw new Error('Precache failed: ' + url + ' (' + res.status + ')');
                    return cache.put(url, res);
                });
            }));
        })
    );
    self.skipWaiting();
});

// Activate: delete any old caches from previous versions
self.addEventListener('activate', function(e) {
    e.waitUntil(
        caches.keys().then(function(keys) {
            return Promise.all(
                keys.filter(function(k) { return k !== CACHE_NAME && k !== SHARE_CACHE; })
                    .map(function(k) { return caches.delete(k); })
            );
        })
    );
    self.clients.claim();
});

// When the app tells us to skip waiting (user tapped "Update Now"), activate immediately
self.addEventListener('message', function(e) {
    if (e.data === 'SKIP_WAITING') self.skipWaiting();
});

// Fetch: serve from cache when available, fall back to network.
// ignoreSearch: true means js/app.js?v=506 matches the cached js/app.js entry.
// External CDN requests (Firebase, Leaflet, etc.) always go to the network.
/**
 * Handle a share-sheet POST: save the shared images + text, then send the user into the app.
 * Always redirects (even if saving fails) so the share never lands on an error page.
 */
async function handleShareTarget(request) {
    try {
        var form  = await request.formData();
        var cache = await caches.open(SHARE_CACHE);

        // Drop anything left over from an earlier share
        var old = await cache.keys();
        await Promise.all(old.map(function(k) { return cache.delete(k); }));

        var files = form.getAll('images').filter(function(f) {
            return f && typeof f === 'object' && f.type && f.type.indexOf('image/') === 0;
        });
        for (var i = 0; i < files.length; i++) {
            await cache.put('/SecondBrain/__share/file-' + i, new Response(files[i], {
                headers: { 'Content-Type': files[i].type, 'X-File-Name': encodeURIComponent(files[i].name || 'shared') }
            }));
        }
        var meta = {
            title    : String(form.get('title') || ''),
            text     : String(form.get('text')  || ''),
            url      : String(form.get('url')   || ''),
            fileCount: files.length,
            savedAt  : Date.now()
        };
        await cache.put('/SecondBrain/__share/meta', new Response(JSON.stringify(meta), {
            headers: { 'Content-Type': 'application/json' }
        }));
    } catch (err) {
        // fall through to the redirect; the app simply finds nothing to import
    }
    return Response.redirect(new URL('/SecondBrain/?share=1#bucketlist', self.location.origin).href, 303);
}

self.addEventListener('fetch', function(e) {
    var url = e.request.url;

    // Share-sheet POST (Bucket List share target)
    if (e.request.method === 'POST' && new URL(url).pathname === SHARE_PATH) {
        e.respondWith(handleShareTarget(e.request));
        return;
    }

    // Skip non-GET requests and external CDN URLs
    if (e.request.method !== 'GET' || !url.includes('/SecondBrain/')) {
        return;
    }

    e.respondWith(
        caches.match(e.request, { ignoreSearch: true }).then(function(cached) {
            return cached || fetch(e.request);
        })
    );
});
