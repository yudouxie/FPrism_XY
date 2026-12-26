/**
 * lyric-tools.js - 歌词编辑框用的文本处理（不碰界面）
 *   平移时间戳 / 清除时间戳 / 整理格式 / 给一行打轴 / 往文本框里写入且保留 Ctrl+Z
 * 对外：window.FPLyricTools
 */
(function () {
  'use strict';

  // [mm:ss.xx]（行时间）与 <mm:ss.xx>（逐字时间）；小数可有可无，位数 1~3，分隔符 . 或 :
  var TS_RE = /([\[<])(\d{1,3}):(\d{1,2})(?:([.:])(\d{1,3}))?([\]>])/g;
  var LEAD_TS_RE = /^\s*(?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*)+/;
  var META_RE = /^\s*\[[A-Za-z#]+\s*:.*\]\s*$/;       // [ar:xx] [ti:xx] [offset:xx] 这类标签行

  function pad(n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; }
  function paired(o, c) { return (o === '[') === (c === ']'); }

  // 把一行里的所有时间戳平移 delta 毫秒（小于 0 的按 0），保持原来的小数位数
  function shiftLine(line, delta) {
    var hit = 0;
    var text = line.replace(TS_RE, function (m, o, mm, ss, sep, fr, c) {
      if (!paired(o, c)) return m;
      hit++;
      var n = fr ? fr.length : 2, unit = Math.pow(10, 3 - n);
      var ms = (+mm) * 60000 + (+ss) * 1000 + (fr ? Math.round(+fr * unit) : 0);
      ms = Math.max(0, ms + delta);
      ms = Math.round(ms / unit) * unit;
      var f = Math.round((ms % 1000) / unit);
      return o + pad(Math.floor(ms / 60000), 2) + ':' + pad(Math.floor(ms % 60000 / 1000), 2) + (sep || '.') + pad(f, n) + c;
    });
    return { text: text, hit: hit };
  }

  // 平移一段文字（多行）：返回 { text, lines }（lines = 实际带时间戳而被平移的行数）
  function shiftText(text, delta) {
    var lines = 0;
    var out = text.split('\n').map(function (ln) {
      var r = shiftLine(ln, delta);
      if (r.hit) lines++;
      return r.text;
    }).join('\n');
    return { text: out, lines: lines };
  }

  // 去掉全部时间戳（行时间和逐字时间），其它内容原样保留
  function stripStamps(text) {
    return text.split('\n').map(function (ln) {
      var had = /^\s*[\[<]\d/.test(ln);
      var out = ln.replace(TS_RE, function (m, o, mm, ss, sep, fr, c) { return paired(o, c) ? '' : m; });
      return had && out !== ln ? out.replace(/^\s+/, '') : out;
    }).join('\n');
  }

  // 整理格式：统一换行、去零宽字符、去每行首尾空白、删空行、时间戳写成 [mm:ss.xx]（小数位数不变）
  function tidy(text) {
    text = String(text || '').replace(/[\uFEFF\u200B-\u200D\u2060]/g, '');
    var out = text.split(/\r\n|\r|\n/).map(function (ln) {
      ln = ln.trim();
      return ln.replace(TS_RE, function (m, o, mm, ss, sep, fr, c) {
        if (!paired(o, c)) return m;
        return o + pad(mm, 2) + ':' + pad(ss, 2) + (fr ? '.' + fr : '') + c;
      });
    }).filter(function (ln) { return ln !== ''; });
    return out.join('\n');
  }

  // 秒 → [mm:ss.xx]
  function stampOf(seconds) {
    var cs = Math.max(0, Math.round(seconds * 100));
    return '[' + pad(Math.floor(cs / 6000), 2) + ':' + pad(Math.floor(cs % 6000 / 100), 2) + '.' + pad(cs % 100, 2) + ']';
  }

  // 这一行能不能打轴：要有歌词文字（空行、只有时间戳、[ar:]之类的标签行都不算）
  function isLyricLine(line) {
    if (META_RE.test(line)) return false;
    return line.replace(LEAD_TS_RE, '').trim() !== '';
  }

  // 给一行打上时间戳（替掉行首原有的时间戳）
  function stampLine(line, seconds) {
    return stampOf(seconds) + line.replace(LEAD_TS_RE, '').replace(/^\s+/, '');
  }

  // 行首第一个时间戳（毫秒）；没有就返回 null。双语歌词的原文和译文通常是同一个时间戳的相邻两行
  function timeOf(line) {
    var m = /^\s*\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/.exec(line);
    if (!m) return null;
    var fr = m[3] ? Math.round(+m[3] * Math.pow(10, 3 - m[3].length)) : 0;
    return (+m[1]) * 60000 + (+m[2]) * 1000 + fr;
  }

  // 范围 [s,e)（整行）向前后扩：边上的行如果和邻行时间戳相同，就一起算进来（双语的原文 + 译文）
  function pairRange(v, s, e) {
    var lines = v.split('\n'), starts = [], pos = 0;
    lines.forEach(function (l) { starts.push(pos); pos += l.length + 1; });
    function idxOf(p) {
      var lo = 0, hi = starts.length - 1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (starts[mid] <= p) lo = mid; else hi = mid - 1; }
      return lo;
    }
    var a = idxOf(s), b = idxOf(e), t = timeOf(lines[a]);
    if (t !== null) while (a > 0 && timeOf(lines[a - 1]) === t) a--;
    t = timeOf(lines[b]);
    if (t !== null) while (b < lines.length - 1 && timeOf(lines[b + 1]) === t) b++;
    return [starts[a], starts[b] + lines[b].length];
  }

  // 文本框里 [s,e) 换成 text，用 execCommand 保留 Ctrl+Z；不行再直接改值。写完后选中新内容
  function replaceRange(ta, s, e, text) {
    var before = ta.value;
    ta.focus();
    ta.setSelectionRange(s, e);
    var ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (x) { }
    if (!ok || ta.value !== before.slice(0, s) + text + before.slice(e)) {
      ta.value = before;
      ta.setRangeText(text, s, e, 'select');
    }
    ta.setSelectionRange(s, s + text.length);
  }

  // 选区涉及的整行范围 [s,e)；选区正好止于下一行行首时不算那一行
  function lineRange(ta) {
    var v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    var s = v.lastIndexOf('\n', a - 1) + 1;
    var e = v.indexOf('\n', b > a ? b - 1 : b);
    return [s, e < 0 ? v.length : e];
  }

  // 让某个位置所在的行出现在文本框可见区域里
  function showCaret(ta, pos) {
    var idx = ta.value.slice(0, pos).split('\n').length - 1;
    var lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    var top = idx * lh;
    if (top < ta.scrollTop || top + lh * 2 > ta.scrollTop + ta.clientHeight) ta.scrollTop = Math.max(0, top - ta.clientHeight / 2);
  }

  window.FPLyricTools = {
    shiftText: shiftText, stripStamps: stripStamps, tidy: tidy,
    isLyricLine: isLyricLine, stampLine: stampLine, pairRange: pairRange, timeOf: timeOf,
    replaceRange: replaceRange, lineRange: lineRange, showCaret: showCaret
  };
})();
