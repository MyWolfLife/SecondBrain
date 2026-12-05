// ============================================================
// fuzzydate.js — flexible ("fuzzy") dates shared by Timeline events and Memories.
//
// A date is picked with a PRECISION instead of being forced to a day:
//   '' (no date) | 'day' | 'month' | 'season' | 'year' | 'decade' | 'range'
// plus optional "~ about" and an optional end (a span: school, a job, a home).
//
// Saved fields (same names on timelineEvents and memories):
//   precision, when{ year, month, day, season, decade, part ('early'|'mid'|'late'|''), toYear },
//   approx (bool), endYear, endMonth (0 = year only), ongoing (bool),
//   sortDate 'YYYY-MM-DD' = the earliest possible date (what lists sort by; '' / null = no date)
//
// Two halves:
//   1. Pure helpers (fdSortDate, fdWhenText, fdAgeText …) — no screen needed.
//   2. A small form widget (fdWidgetHtml / fdWidgetWire / fdWidgetRead) so every screen asks for
//      a date the same way. Element ids are  <prefix> + Precision, WhenFields, Approx, Span, …
//      (Timeline uses prefix 'tl', Memories use 'memWhen').
// ============================================================

var FD_MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
var FD_SEASON_MONTH = { spring: 3, summer: 6, fall: 9, winter: 12 };   // month used to sort a season
var FD_PART_OFFSET  = { '': 0, early: 0, mid: 4, late: 7 };            // years added to the decade start when sorting
var FD_PRECISIONS = [
    ['day', 'Exact day'], ['month', 'Month'], ['season', 'Season'],
    ['year', 'Year'], ['decade', 'Decade'], ['range', 'Range (not sure)']
];

function fdPad(n) { return (n < 10 ? '0' : '') + n; }

function _fdEsc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A year we accept: four digits (1000–2200). Keeps half-typed years like "19" from becoming a date. */
function _fdYearOk(y) { y = parseInt(y, 10); return y >= 1000 && y <= 2200; }

// ─── Pure helpers ────────────────────────────────────────────────────────────

/** Earliest possible date (YYYY-MM-DD) for the picked precision, or '' when something is missing. */
function fdSortDate(precision, w) {
    w = w || {};
    var y = parseInt(w.year, 10);
    switch (precision) {
        case 'day':
            if (!_fdYearOk(y) || !w.month || !w.day) return '';
            return y + '-' + fdPad(w.month) + '-' + fdPad(w.day);
        case 'month':
            if (!_fdYearOk(y) || !w.month) return '';
            return y + '-' + fdPad(w.month) + '-01';
        case 'season':
            if (!_fdYearOk(y) || !w.season) return '';
            return y + '-' + fdPad(FD_SEASON_MONTH[w.season]) + '-01';
        case 'year':
            return _fdYearOk(y) ? y + '-01-01' : '';
        case 'decade':
            if (!_fdYearOk(w.decade)) return '';
            return (parseInt(w.decade, 10) + FD_PART_OFFSET[w.part || '']) + '-01-01';
        case 'range':
            return _fdYearOk(y) ? y + '-01-01' : '';      // "year" holds the From year for a range
    }
    return '';
}

/** "Jun 2005" / "Present" / '' — the end of a span. */
function fdEndText(e) {
    if (e.ongoing) return 'Present';
    if (!e.endYear) return '';
    return (e.endMonth ? FD_MONTHS[e.endMonth - 1].substr(0, 3) + ' ' : '') + e.endYear;
}

/** Words shown on lists: "Fall 1988", "Early 1980s", "1981–1983", "Jun 15, 1990 – Present".
 *  Pass `birth` ({year,month,day}) to add "(30 years old)". Returns '' when there is no date. */
function fdWhenText(e, birth) {
    var w = e.when || {}, t = '';
    if (!e.precision) return '';
    switch (e.precision) {
        case 'day':    t = FD_MONTHS[(w.month || 1) - 1].substr(0, 3) + ' ' + w.day + ', ' + w.year; break;
        case 'month':  t = FD_MONTHS[(w.month || 1) - 1].substr(0, 3) + ' ' + w.year; break;
        case 'season': t = (w.season ? w.season.charAt(0).toUpperCase() + w.season.slice(1) : '') + ' ' + w.year; break;
        case 'year':   t = String(w.year); break;
        case 'decade': t = (w.part ? w.part.charAt(0).toUpperCase() + w.part.slice(1) + ' ' : '') + w.decade + 's'; break;
        case 'range':  t = w.year + '–' + w.toYear; break;
    }
    var end = fdEndText(e);
    if (end && e.precision !== 'range') t += ' – ' + end;
    var age = fdAgeText(e, birth);
    return (e.approx ? '~ ' : '') + t + (age ? ' (' + age + ')' : '');
}

/** Age (whole years) at a date for a birthday {year,month,day}, or null when the birthday isn't known. */
function fdAgeAt(date, birth) {
    if (!birth) return null;
    var age = date.getFullYear() - birth.year;
    var m = date.getMonth() + 1;
    if (m < birth.month || (m === birth.month && date.getDate() < birth.day)) age--;
    return age;
}

/** Last day the date could be (end of the picked month / season / year / part of a decade / range). */
function fdLatestDate(e) {
    var w = e.when || {}, y = parseInt(w.year, 10);
    switch (e.precision) {
        case 'day':    return new Date(y, w.month - 1, w.day);
        case 'month':  return new Date(y, w.month, 0);
        case 'season': var m = FD_SEASON_MONTH[w.season]; return m === 12 ? new Date(y + 1, 2, 0) : new Date(y, m + 2, 0);
        case 'year':   return new Date(y, 11, 31);
        case 'decade': return new Date(parseInt(w.decade, 10) + ({ early: 3, mid: 6, late: 9 }[w.part] || 9), 11, 31);
        case 'range':  return new Date(parseInt(w.toYear, 10), 11, 31);
    }
    return null;
}

/** "30 years old". When the date is fuzzy and the age could be either of two (or more), "29–30 years old". */
function fdAgeText(e, birth) {
    if (!birth || !e.sortDate) return '';
    var p = e.sortDate.split('-');
    var hi = fdLatestDate(e);
    if (!hi) return '';
    var lo = fdAgeAt(new Date(+p[0], +p[1] - 1, +p[2]), birth);
    hi = fdAgeAt(hi, birth);
    if (hi < 0) return '';                  // before I was born
    lo = Math.max(lo, 0);
    if (lo === hi) return lo + (lo === 1 ? ' year old' : ' years old');
    return lo + '–' + hi + ' years old';
}

/** "1/2/1968", "1-2-1968" or "1968-01-02" → {year, month, day}, or null when it isn't a real date. */
function fdParseDate(text) {
    var t = String(text || '').trim(), m, y, mo, d;
    if ((m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/))) {
        mo = +m[1]; d = +m[2]; y = +m[3];
        // Two-digit year: up to this year's last two digits means 20xx (26 → 2026), anything later 19xx (68 → 1968)
        if (m[3].length === 2) y += (y <= new Date().getFullYear() % 100) ? 2000 : 1900;
    }
    else if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)))        { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else return null;
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return { year: y, month: mo, day: d };
}

// ─── Form widget ─────────────────────────────────────────────────────────────

/**
 * HTML for the date block. `ev` = the record being edited (precision, when, approx, endYear, endMonth, ongoing).
 * opts: { allowNone (adds "No date"), label, groupClass (default 'form-group') }
 * Call fdWidgetWire(prefix, ev, …) once the HTML is on the page.
 */
function fdWidgetHtml(prefix, ev, opts) {
    opts = opts || {};
    var g = opts.groupClass || 'form-group';
    var id = function(s) { return prefix + s; };
    var precOptions = (opts.allowNone ? '<option value=""' + (!ev.precision ? ' selected' : '') + '>No date / can’t remember</option>' : '') +
        FD_PRECISIONS.map(function(p) {
            return '<option value="' + p[0] + '"' + (p[0] === ev.precision ? ' selected' : '') + '>' + p[1] + '</option>';
        }).join('');
    var endMonthOptions = '<option value="0">Month (optional)</option>' + FD_MONTHS.map(function(m, i) {
        return '<option value="' + (i + 1) + '"' + (ev.endMonth === i + 1 ? ' selected' : '') + '>' + m + '</option>';
    }).join('');

    return '<div id="' + id('Root') + '">' +
        '<div class="' + g + '">' +
            '<label for="' + id('Precision') + '">' + (opts.label || 'When — how sure are you?') + '</label>' +
            '<select id="' + id('Precision') + '">' + precOptions + '</select>' +
            '<div id="' + id('WhenFields') + '" class="tl-when-fields"></div>' +
            '<label class="wo-inline-check" id="' + id('ApproxRow') + '"><input type="checkbox" id="' + id('Approx') + '"' + (ev.approx ? ' checked' : '') + '> ~ About (show it as approximate)</label>' +
        '</div>' +
        '<div class="' + g + '" id="' + id('SpanRow') + '">' +
            '<label class="wo-inline-check"><input type="checkbox" id="' + id('Span') + '"' + (ev.endYear || ev.ongoing ? ' checked' : '') + '> Lasted a while (has an end — school, job, home)</label>' +
        '</div>' +
        '<div class="' + g + '" id="' + id('EndGroup') + '">' +
            '<label>Ended</label>' +
            '<div class="tl-when-fields">' +
                '<select id="' + id('EndMonth') + '">' + endMonthOptions + '</select>' +
                '<input type="number" id="' + id('EndYear') + '" placeholder="Year" min="1000" max="2200" value="' + (ev.endYear || '') + '">' +
                '<label class="wo-inline-check"><input type="checkbox" id="' + id('Ongoing') + '"' + (ev.ongoing ? ' checked' : '') + '> Still going</label>' +
            '</div>' +
        '</div>' +
    '</div>';
}

/**
 * Hook up a widget whose HTML (fdWidgetHtml) is on the page.
 * opts: { onChange() — any box changed, onBlur() — focus left the whole date block }
 */
function fdWidgetWire(prefix, ev, opts) {
    opts = opts || {};
    var el = function(s) { return document.getElementById(prefix + s); };
    _fdRenderWhen(prefix, ev.precision || '', ev.when || {});
    el('Precision').addEventListener('change', function() {
        _fdRenderWhen(prefix, this.value, fdWidgetRead(prefix).when);   // keep what was typed where it still fits
    });
    el('Ongoing').addEventListener('change', function() { _fdSyncSpan(prefix); });
    el('Span').addEventListener('change', function() { _fdSyncSpan(prefix); });
    _fdSyncSpan(prefix);

    var root = el('Root');
    if (opts.onChange) {
        root.addEventListener('input', opts.onChange);
        root.addEventListener('change', opts.onChange);
    }
    if (opts.onBlur) {
        root.addEventListener('focusout', function(e) {
            if (e.relatedTarget && root.contains(e.relatedTarget)) return;   // still inside the date block
            opts.onBlur();
        });
    }
}

/** Lock / unlock every box (view-only screens). */
function fdWidgetSetDisabled(prefix, disabled) {
    var root = document.getElementById(prefix + 'Root');
    if (!root) return;
    root.querySelectorAll('input, select').forEach(function(x) { x.disabled = disabled; });
}

/** Show only the boxes that fit the picked precision. */
function _fdRenderWhen(prefix, precision, w) {
    var id = function(s) { return prefix + s; };
    var monthSel = '<select id="' + id('Month') + '"><option value="0">Month</option>' + FD_MONTHS.map(function(m, i) {
        return '<option value="' + (i + 1) + '"' + (parseInt(w.month, 10) === i + 1 ? ' selected' : '') + '>' + m + '</option>';
    }).join('') + '</select>';
    var yearIn = function(ph) {
        return '<input type="number" id="' + id('Year') + '" placeholder="' + ph + '" min="1000" max="2200" value="' + (w.year || '') + '">';
    };
    var html = '';
    switch (precision) {
        case 'day':
            // One box: type 1/2/1968 (month/day/year)
            html = '<input type="text" id="' + id('Date') + '" inputmode="numeric" placeholder="M/D/YYYY, e.g. 1/2/1968" autocomplete="off" value="' +
                   (w.year && w.month && w.day ? w.month + '/' + w.day + '/' + w.year : '') + '">';
            break;
        case 'month':
            html = monthSel + yearIn('Year');
            break;
        case 'season':
            html = '<select id="' + id('Season') + '">' + ['spring','summer','fall','winter'].map(function(s) {
                       return '<option value="' + s + '"' + (w.season === s ? ' selected' : '') + '>' + s.charAt(0).toUpperCase() + s.slice(1) + '</option>';
                   }).join('') + '</select>' + yearIn('Year');
            break;
        case 'year':
            html = yearIn('Year');
            break;
        case 'decade':
            html = '<select id="' + id('Part') + '">' + [['', 'Whole decade'], ['early', 'Early'], ['mid', 'Mid'], ['late', 'Late']].map(function(p) {
                       return '<option value="' + p[0] + '"' + ((w.part || '') === p[0] ? ' selected' : '') + '>' + p[1] + '</option>';
                   }).join('') + '</select>' +
                   '<input type="number" id="' + id('Decade') + '" placeholder="Decade, e.g. 1980" min="1000" max="2200" step="10" value="' + (w.decade || '') + '">';
            break;
        case 'range':
            html = '<input type="number" id="' + id('Year') + '" placeholder="From year" min="1000" max="2200" value="' + (w.year || '') + '">' +
                   '<span class="tl-dash">to</span>' +
                   '<input type="number" id="' + id('ToYear') + '" placeholder="To year" min="1000" max="2200" value="' + (w.toYear || '') + '">';
            break;
    }
    document.getElementById(id('WhenFields')).innerHTML = html;
    var dateBox = document.getElementById(id('Date'));
    if (dateBox) {
        // Leaving the box spells out what was understood (10/25/26 → 10/25/2026)
        dateBox.addEventListener('blur', function() {
            var d = fdParseDate(this.value);
            if (d) this.value = d.month + '/' + d.day + '/' + d.year;
        });
    }
    _fdSyncSpan(prefix);
}

/** "Still going" greys the end boxes; "Lasted a while" reveals them; a range or no date hides both rows. */
function _fdSyncSpan(prefix) {
    var el = function(s) { return document.getElementById(prefix + s); };
    var p = el('Precision').value;
    var none = !p, isRange = p === 'range';
    var ongoing = el('Ongoing').checked;
    el('EndMonth').disabled = ongoing;
    el('EndYear').disabled = ongoing;
    el('ApproxRow').classList.toggle('hidden', none);
    el('SpanRow').classList.toggle('hidden', none || isRange);
    el('EndGroup').classList.toggle('hidden', none || isRange || !el('Span').checked);
}

/**
 * Read the widget into the saved fields.
 * Returns { precision, when, approx, endYear, endMonth, ongoing, sortDate, error } (null if the widget isn't on the page).
 * `sortDate` is '' (and `error` says why) when the boxes don't make a complete date.
 */
function fdWidgetRead(prefix) {
    var el = function(s) { return document.getElementById(prefix + s); };
    var val = function(s) { var e = el(s); return e ? e.value : ''; };
    if (!el('Precision')) return null;                // the boxes aren't on the page
    var precision = val('Precision');

    var w = {};
    if (val('Year'))   w.year = parseInt(val('Year'), 10);
    if (val('ToYear')) w.toYear = parseInt(val('ToYear'), 10);
    if (parseInt(val('Month'), 10) > 0) w.month = parseInt(val('Month'), 10);
    var d = fdParseDate(val('Date'));
    if (d) { w.year = d.year; w.month = d.month; w.day = d.day; }
    if (val('Season')) w.season = val('Season');
    if (val('Decade')) w.decade = Math.floor(parseInt(val('Decade'), 10) / 10) * 10;
    if (el('Part')) w.part = val('Part');

    var out = { precision: precision, when: w, approx: false, endYear: 0, endMonth: 0, ongoing: false, sortDate: '', error: '' };
    if (!precision) return out;                       // "No date"

    out.sortDate = fdSortDate(precision, w);
    if (!out.sortDate) {
        out.error = precision === 'day'
            ? 'Please type a real date like 1/2/1968 (or pick a less exact "When").'
            : 'Please fill in the date boxes (or pick a less exact "When").';
    } else if (precision === 'range' && (!w.toYear || w.toYear < w.year)) {
        out.error = 'The "to" year needs to be the same as or after the "from" year.';
    }

    out.approx = el('Approx').checked;
    var spans = el('Span').checked && precision !== 'range';
    out.ongoing = spans && el('Ongoing').checked;
    out.endYear = !spans || out.ongoing ? 0 : (parseInt(val('EndYear'), 10) || 0);
    out.endMonth = out.endYear ? (parseInt(val('EndMonth'), 10) || 0) : 0;
    return out;
}
