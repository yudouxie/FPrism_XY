/**
 * 逐字歌词(卡拉OK)公共模块 —— 供布局4(歌词) / 布局5(旋转CD) 共用
 */

(function () {
  'use strict';

  var ALL_RE = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]|<(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

  var MS_LINE_RE = /^\[(\d+),(\d+)\]([\s\S]*)$/;
  var PAREN_WORD_RE = /\((\d+),(\d+)(?:,\d+)?\)/g;
  var ANGLE_WORD_RE = /<(\d+),(\d+)(?:,\d+)?>/g;

  function toSec(min, sec, frac) {
    return parseInt(min, 10) * 60 + parseInt(sec, 10)
      + (frac ? parseInt(frac.padEnd(3, '0').slice(0, 3), 10) / 1000 : 0);
  }

  function collectMarks(line) {
    var out = [];
    var m;
    ALL_RE.lastIndex = 0;
    while ((m = ALL_RE.exec(line)) !== null) {
      var isAngle = m[4] !== undefined;
      out.push({
        index: m.index,
        endIndex: m.index + m[0].length,
        time: isAngle ? toSec(m[4], m[5], m[6]) : toSec(m[1], m[2], m[3]),
        isAngle: isAngle
      });
    }
    return out;
  }

  function defaultEscape(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function splitChars(esc) {
    var tokens = [];
    var parts = String(esc).split(/(&(?:amp|lt|gt|quot|#\d+);)/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) continue;
      if (/^&(?:amp|lt|gt|quot|#\d+);$/.test(p)) { tokens.push(p); continue; }
      var sub = p.split(/(\s+)/);
      for (var j = 0; j < sub.length; j++) {
        var sp = sub[j];
        if (!sp) continue;
        if (/^\s+$/.test(sp)) { tokens.push(sp); continue; }
        var cs = Array.from(sp);
        for (var k = 0; k < cs.length; k++) tokens.push(cs[k]);
      }
    }
    return tokens;
  }

  function parseWordLine(lineStart, body, re, relative) {
    re.lastIndex = 0;
    var tags = [];
    var m;
    while ((m = re.exec(body)) !== null) {
      tags.push({
        index: m.index,
        endIndex: m.index + m[0].length,
        a: parseInt(m[1], 10),
        b: parseInt(m[2], 10)
      });
    }
    if (!tags.length) return [];

    var chunks = [];
    var cursor = 0;
    var i;
    for (i = 0; i < tags.length; i++) {
      chunks.push(body.slice(cursor, tags[i].index));
      cursor = tags[i].endIndex;
    }
    chunks.push(body.slice(cursor));

    var firstTrim = chunks[0].trim().length > 0;
    var lastTrim = chunks[chunks.length - 1].trim().length > 0;
    var useTrailing = !(firstTrim && !lastTrim);

    function timeOf(t) {
      var s = relative ? (lineStart + t.a / 1000) : (t.a / 1000);
      var e = s + t.b / 1000;
      return { s: s, e: e > s ? e : null };
    }

    var words = [];
    if (useTrailing) {
      if (chunks[0]) {
        var t0 = timeOf(tags[0]);
        words.push({ text: chunks[0], start: lineStart, end: t0.s > lineStart ? t0.s : null });
      }
      for (i = 0; i < tags.length; i++) {
        var tt = timeOf(tags[i]);
        words.push({ text: chunks[i + 1] || '', start: tt.s, end: tt.e });
      }
    } else {
      for (i = 0; i < tags.length; i++) {
        var tl = timeOf(tags[i]);
        words.push({ text: chunks[i] || '', start: tl.s, end: tl.e });
      }
      var tail = chunks[chunks.length - 1];
      if (tail && words.length) words[words.length - 1].text += tail;
    }
    return words;
  }

  function finalizeWords(words, lineStart) {
    if (!words || !words.length) return null;
    var text = '';
    var i, k;
    for (i = 0; i < words.length; i++) text += words[i].text;

    for (i = 0; i < words.length; i++) {
      if (words[i].end !== null) continue;
      for (k = i + 1; k < words.length; k++) {
        if (typeof words[k].start === 'number' && words[k].start > words[i].start) {
          words[i].end = words[k].start;
          break;
        }
      }
    }

    var valid = false;
    for (i = 0; i < words.length; i++) {
      if (words[i].end !== null && words[i].text.trim()) { valid = true; break; }
    }

    text = text.trim();
    if (!text) return null;
    return { time: lineStart, text: text, words: valid ? words : null };
  }

  function parseLine(line) {
    var s = String(line == null ? '' : line);

    var msLine = MS_LINE_RE.exec(s);
    if (msLine) {
      var msStart = parseInt(msLine[1], 10) / 1000;
      var msRest = msLine[3];
      if (/<\d+,\d+/.test(msRest)) return finalizeWords(parseWordLine(msStart, msRest, ANGLE_WORD_RE, true), msStart);
      if (/\(\d+,\d+/.test(msRest)) return finalizeWords(parseWordLine(msStart, msRest, PAREN_WORD_RE, false), msStart);
      var msText = msRest.trim();
      return msText ? { time: msStart, text: msText, words: null } : null;
    }

    if (/<\d+,\d+/.test(s)) {
      var awMarks = collectMarks(s);
      var awTime = null;
      var a0;
      for (a0 = 0; a0 < awMarks.length; a0++) {
        if (!awMarks[a0].isAngle) { awTime = awMarks[a0].time; break; }
      }
      if (awTime !== null) {
        var wIdx = s.search(/<\d+,\d+/);
        var cut = 0;
        for (a0 = 0; a0 < awMarks.length; a0++) {
          if (!awMarks[a0].isAngle && awMarks[a0].endIndex <= wIdx) cut = awMarks[a0].endIndex;
        }
        return finalizeWords(parseWordLine(awTime, s.slice(cut), ANGLE_WORD_RE, true), awTime);
      }
    }

    var marks = collectMarks(line);
    if (!marks.length) return null;

    var lineTime = null;
    var hasAngle = false;
    var i;
    for (i = 0; i < marks.length; i++) {
      if (!marks[i].isAngle && lineTime === null) lineTime = marks[i].time;
      if (marks[i].isAngle) hasAngle = true;
    }
    if (lineTime === null) return null;

    function markTime(mk) {
      if (hasAngle) return mk.isAngle ? mk.time : lineTime;
      return mk.time;
    }

    var text = '';
    var words = [];
    var pos = 0;

    function push(seg, s, e) {
      if (!seg) return;
      if (typeof s !== 'number') s = lineTime;
      words.push({ text: seg, start: s, end: (typeof e === 'number' && e > s) ? e : null });
    }

    for (i = 0; i < marks.length; i++) {
      text += line.slice(pos, marks[i].index);
      if (i < marks.length - 1) {
        push(line.slice(marks[i].endIndex, marks[i + 1].index), markTime(marks[i]), markTime(marks[i + 1]));
      }
      pos = marks[i].endIndex;
    }
    text += line.slice(pos);
    push(line.slice(marks[marks.length - 1].endIndex), markTime(marks[marks.length - 1]), null);

    text = text.trim();
    if (!text) return null;

    for (i = 0; i < words.length; i++) {
      if (words[i].end !== null) continue;
      for (var k = i + 1; k < words.length; k++) {
        if (typeof words[k].start === 'number' && words[k].start > words[i].start) {
          words[i].end = words[k].start;
          break;
        }
      }
    }

    var valid = false;
    for (i = 0; i < words.length; i++) {
      if (words[i].end !== null && words[i].text.trim()) { valid = true; break; }
    }

    return { time: lineTime, text: text, words: valid ? words : null };
  }

  function applyOffset(lyrics, offsetSec) {
    if (!lyrics || !offsetSec) return lyrics;
    for (var i = 0; i < lyrics.length; i++) {
      var l = lyrics[i];
      if (typeof l.time === 'number') l.time -= offsetSec;
      if (!l.words) continue;
      for (var j = 0; j < l.words.length; j++) {
        var w = l.words[j];
        if (typeof w.start === 'number') w.start -= offsetSec;
        if (typeof w.end === 'number') w.end -= offsetSec;
      }
    }
    return lyrics;
  }

  function buildInner(text, words, karaoke, escapeFn) {
    var esc = escapeFn || defaultEscape;
    if (!karaoke) return esc(text);
    if (!words || !words.length) {
      return splitChars(esc(text))
        .map(function (tok) {
          return /^\s+$/.test(tok) ? tok : '<span class="lyr-char">' + tok + '</span>';
        })
        .join('');
    }

    var out = '';
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var toks = splitChars(esc(w.text));
      var total = 0;
      var j;
      for (j = 0; j < toks.length; j++) if (!/^\s+$/.test(toks[j])) total++;

      var s = (typeof w.start === 'number') ? w.start : null;
      var e = (typeof w.end === 'number' && s !== null && w.end > s) ? w.end : null;
      var idx = 0;

      for (j = 0; j < toks.length; j++) {
        var tok = toks[j];
        if (/^\s+$/.test(tok)) { out += tok; continue; }
        var cs = null, ce = null;
        if (s !== null) {
          if (e !== null && total > 0) {
            cs = s + (e - s) * (idx / total);
            ce = s + (e - s) * ((idx + 1) / total);
          } else {
            cs = s;
          }
          idx++;
        }
        out += '<span class="lyr-char"'
          + (cs !== null ? ' data-s="' + cs.toFixed(3) + '"' : '')
          + (ce !== null ? ' data-e="' + ce.toFixed(3) + '"' : '')
          + '>' + tok + '</span>';
      }
    }
    return out;
  }

  function applyProgress(chars, t, lineStart, lineEnd) {
    var n = chars.length;
    if (!n) return;
    var span = (typeof lineEnd === 'number' && lineEnd > lineStart)
      ? (lineEnd - lineStart) : 0.001;
    span = Math.max(0.001, span);
    var ratio = Math.max(0, Math.min(1, (t - lineStart) / span));

    for (var i = 0; i < n; i++) {
      var el = chars[i];
      if (!el.dataset) continue;
      var s = parseFloat(el.dataset.s);
      var e = parseFloat(el.dataset.e);
      var p;
      if (isFinite(s) && isFinite(e) && e > s) {
        p = (t - s) / (e - s);
      } else if (isFinite(s)) {
        p = (t - s) / Math.max(0.001, lineEnd - s);
      } else {
        p = ratio * n - i;
      }
      p = p < 0 ? 0 : (p > 1 ? 1 : p);
      el.style.setProperty('--p', (p * 100).toFixed(1) + '%');
    }
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtLrcTime(t) {
    if (!isFinite(t) || t < 0) t = 0;
    var m = Math.floor(t / 60);
    var sec = t - m * 60;
    var str = sec.toFixed(2);
    if (sec < 10) str = '0' + str;
    return '[' + pad2(m) + ':' + str + ']';
  }

  function toPlainLrc(text) {
    var lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/);
    var out = [];
    var hit = false;
    for (var i = 0; i < lines.length; i++) {
      var r = parseLine(lines[i]);
      if (!r) continue;
      if (r.words && r.words.length) hit = true;
      out.push(fmtLrcTime(r.time) + r.text);
    }
    if (!hit || !out.length) return null;
    return out.join('\n');
  }

  function buildLinesSync(lines, karaoke, escapeFn) {
    var out = '';
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      var pairCls = l.paired ? ' ' + l.paired : '';
      var inner = buildInner(l.text, l.words, karaoke, escapeFn);
      out += '<div class="lyric-line' + pairCls + '" data-index="' + i + '" data-time="' + l.time + '">' + inner + '</div>';
    }
    return out;
  }

  var _wk = null, _wkTried = false, _wkSeq = 0, _wkPending = {};
  function _ensureWorker() {
    if (_wkTried) return _wk;
    _wkTried = true;
    try {
      _wk = new Worker('js/workers/lyrics-worker.js');
      _wk.onmessage = function(e) {
        var m = e.data || {};
        var cb = _wkPending[m.id];
        if (!cb) return;
        cb.resolve(m.ok ? m.html : null);
      };
      _wk.onerror = function() {
        for (var k in _wkPending) {
          var cb = _wkPending[k];
          clearTimeout(cb.timer);
          cb.resolve(null);
        }
        _wkPending = {};
        _wk = null;
        _wkTried = false;
      };
    } catch (e) { _wk = null; }
    return _wk;
  }

  function buildLinesAsync(lines, karaoke, escapeFn, escapeMode) {
    var w = _ensureWorker();
    if (!w || !lines || !lines.length) {
      return Promise.resolve(buildLinesSync(lines, karaoke, escapeFn));
    }
    return new Promise(function(resolve) {
      var id = ++_wkSeq;
      var settled = false;
      var fallback = function() {
        if (settled) return;
        settled = true;
        delete _wkPending[id];
        resolve(buildLinesSync(lines, karaoke, escapeFn));
      };
      var timer = setTimeout(fallback, 400);
      _wkPending[id] = {
        timer: timer,
        resolve: function(html) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          delete _wkPending[id];
          resolve(html != null ? html : buildLinesSync(lines, karaoke, escapeFn));
        }
      };
      try {
        w.postMessage({
          id: id, op: 'build', karaoke: !!karaoke, escape: escapeMode || 'default',
          lines: lines.map(function(l) {
            return { text: l.text, words: l.words, paired: l.paired, time: l.time };
          })
        });
      } catch (e) { fallback(); }
    });
  }

  window.FPKaraoke = {
    parseLine: parseLine,
    applyOffset: applyOffset,
    buildInner: buildInner,
    buildLinesSync: buildLinesSync,
    buildLinesAsync: buildLinesAsync,
    applyProgress: applyProgress,
    splitChars: splitChars,
    toPlainLrc: toPlainLrc
  };
})();
