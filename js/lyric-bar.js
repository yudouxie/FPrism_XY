/**
 * lyric-bar.js - 控制栏上方的单行歌词栏
 * 只显示当前这一句；无歌词时整栏收起；长句横向滚动（滚动时长 = 这一句的时长）。
 * 显示条件由 CSS 决定（非“正在播放”页、非视频页）；这里负责读歌词、切句、取色和开关。
 */
(function () {
  'use strict';

  var KEY = 'fb2k_lyric_bar';
  var HOLD_MS = 400;          // 长句滚动前后各停留
  var FIXED_SPEED = 60;       // 没有句子时长时的滚动速度 px/s

  var bar, view, txt, txt2;
  var enabled = true;
  var dismissed = false;      // 双击隐藏：只对当前曲目有效
  var playing = false;        // 暂停或停止时收起（与频谱一致）
  var lines = [];
  var rawText = '';           // 当前歌词的原文（右击播放键编辑时预填）
  var synced = false;
  var trackLength = 0;
  var curIdx = -2;
  var seq = 0;
  var retryTimer = null, retryCount = 0;
  var anims = [];
  var lastGrad = '';
  var invoke = null, onEvent = null;

  function getInvoke() {
    if (window.fb2k && typeof window.fb2k.invoke === 'function') return function (m, p) { return window.fb2k.invoke(m, p || {}); };
    if (window.fb && typeof window.fb.invoke === 'function') return function (m, p) { return window.fb.invoke(m, p || {}); };
    return null;
  }
  function getOnEvent() {
    if (window.fb2k && typeof window.fb2k.on === 'function') return function (e, h) { return window.fb2k.on(e, h); };
    if (window.fb && typeof window.fb.on === 'function') return function (e, h) { return window.fb.on(e, h); };
    return null;
  }
  function unwrapTrack(r) {
    if (!r) return null;
    if (r.track !== undefined) return r.track || null;
    return (r.path || r.title) ? r : null;
  }

  // ---------- 显示开关 ----------
  function refreshShow() {
    var on = enabled && playing && !dismissed && lines.length > 0;
    document.body.dataset.lyricBar = on ? 'on' : 'off';
  }

  // ---------- 取色：与控制栏频谱同一套色相，但中间/两边对调 ----------
  function applyColors() {
    if (typeof window.FPSpectrumHue !== 'function') return;
    var h = window.FPSpectrumHue();
    var sat = h.neutral ? 0 : 85;       // 与控制栏频谱柱同一饱和度、亮度、透明度（0.92）
    var light = 60;
    var stops = [];
    for (var i = 0; i <= 8; i++) {
      var p = i / 8;
      var d = Math.abs(p - 0.5) * 2;          // 中间 0，两边 1
      stops.push('hsla(' + Math.round(h.start + d * h.span) + ',' + sat + '%,' + light + '%,0.92) ' + Math.round(p * 100) + '%');
    }
    var g = 'linear-gradient(90deg,' + stops.join(',') + ')';
    if (g !== lastGrad) { lastGrad = g; txt.style.backgroundImage = g; txt2.style.backgroundImage = g; }
    txt.classList.add('lb-grad'); txt2.classList.add('lb-grad');
  }

  // ---------- 歌词解析 ----------
  function parseText(text) {
    var offM = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(text);
    var offset = offM ? parseInt(offM[1], 10) / 1000 : 0;
    var raw = text.split(/\r?\n/);
    var hasTs = /\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text);
    var out;
    if (!hasTs) {
      out = raw.map(function (l) { return l.trim(); })
        .filter(function (l) { return l && !/^\[(ti|ar|al|by|offset|length|re|ve|tool):/i.test(l); })
        .map(function (l) { return { time: 0, text: l.replace(/<\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim() }; })
        .filter(function (l) { return l.text.length > 0; });
      return { lines: out, synced: false };
    }
    out = raw.map(function (l) {
      if (window.FPKaraoke) return window.FPKaraoke.parseLine(l);
      var re = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g, m, t = null;
      while ((m = re.exec(l)) !== null) {
        if (t === null) t = parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) / 1000 : 0);
      }
      var tx = l.replace(re, '').replace(/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
      return t === null ? null : { time: t, text: tx };
    }).filter(function (l) { return l && l.text.length > 0; });
    if (window.FPKaraoke) window.FPKaraoke.applyOffset(out, offset);
    else out.forEach(function (l) { l.time -= offset; });
    return { lines: out, synced: true };
  }

  function resolveIdx(t) {
    if (!lines.length) return -1;
    if (synced) {
      var lo = 0, hi = lines.length - 1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (lines[mid].time <= t) lo = mid + 1; else hi = mid - 1;
      }
      return hi;
    }
    if (trackLength > 0) return Math.min(lines.length - 1, Math.floor((t / trackLength) * lines.length));
    return 0;
  }

  // ---------- 显示一句 ----------
  function stopAnim() {
    anims.forEach(function (a) { try { a.cancel(); } catch (e) {} });
    anims = [];
    txt.style.transform = ''; txt2.style.transform = '';
  }

  function showLine(idx) {
    stopAnim();
    var line = idx >= 0 ? lines[idx] : null;
    var dual = !!(line && line.text2);       // 同一时间有两行（原文 + 译文）：上下两行显示
    txt.textContent = line ? line.text : '';
    txt2.textContent = dual ? line.text2 : '';
    view.classList.toggle('lb-dual', dual);
    txt.parentNode.classList.remove('lb-scroll'); txt2.parentNode.classList.remove('lb-scroll');
    if (!line) return;
    applyColors();
    [txt, txt2].forEach(function (el) { el.classList.remove('lb-in'); void el.offsetWidth; el.classList.add('lb-in'); });
    fitLine(idx);
  }

  // 放不下就走马灯：左对齐后向左滚，滚动时长 = 这一句的时长（下一句开始时刚好滚完）；双语时两行各自判断
  function fitLine(idx) {
    stopAnim();
    var line = idx >= 0 ? lines[idx] : null;
    fitRow(txt, idx);
    if (line && line.text2) fitRow(txt2, idx);
  }
  function fitRow(el, idx) {
    var row = el.parentNode;
    row.classList.remove('lb-scroll');
    var over = el.offsetWidth - row.clientWidth;
    if (over <= 0 || idx < 0) return;
    row.classList.add('lb-scroll');
    var dur;
    if (synced && idx + 1 < lines.length) dur = (lines[idx + 1].time - lines[idx].time) * 1000 - 2 * HOLD_MS;
    else dur = over / FIXED_SPEED * 1000;
    dur = Math.max(1200, dur);
    var total = dur + 2 * HOLD_MS;
    anims.push(el.animate(
      [{ transform: 'translateX(0)', offset: 0 },
       { transform: 'translateX(0)', offset: HOLD_MS / total },
       { transform: 'translateX(' + (-over) + 'px)', offset: 1 - HOLD_MS / total },
       { transform: 'translateX(' + (-over) + 'px)', offset: 1 }],
      { duration: total, easing: 'linear', fill: 'forwards' }));
  }

  function onTime(t) {
    if (!lines.length) return;
    var idx = resolveIdx(t);
    if (idx === curIdx) return;
    curIdx = idx;
    showLine(idx);
  }

  // ---------- 读歌词 ----------
  function clearLyrics() {
    lines = []; curIdx = -2; synced = false; rawText = '';
    stopAnim(); txt.textContent = ''; txt2.textContent = ''; view.classList.remove('lb-dual');
    document.body.dataset.lyricBarTall = 'off';
    refreshShow();
  }

  // 同一时间的两行（原文 + 译文）并成一条：text 是第一行，text2 是第二行（再多的忽略）
  function mergePairs(arr) {
    var out = [];
    arr.forEach(function (l) {
      var prev = out[out.length - 1];
      if (prev && prev.time === l.time) { if (!prev.text2) prev.text2 = l.text; }
      else out.push(l);
    });
    return out;
  }

  function applyResult(result) {
    if (!result || !result.lrcText) return false;
    var p = parseText(result.lrcText);
    if (!p.lines.length) return false;
    rawText = String(result.lrcText);
    synced = p.synced && result.synced !== false;
    lines = synced ? mergePairs(p.lines) : p.lines;
    document.body.dataset.lyricBarTall = lines.some(function (l) { return l.text2; }) ? 'on' : 'off';      // 这首有双语就整首用高栏
    trackLength = result.trackLength || trackLength || 0;
    curIdx = -2;
    refreshShow();
    syncPos();
    return true;
  }

  // 暂停或刚加载好时不会有 time 事件，主动取一次当前位置（同时拿到时长，供无时间轴歌词估算）
  function syncPos() {
    invoke('playback.getPosition').then(function (p) {
      if (!p) return;
      if (p.duration > 0) trackLength = p.duration;
      if (p.position != null) onTime(p.position);
    }).catch(function () { });
  }

  async function load() {
    var mySeq = ++seq;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    retryCount = 0;
    dismissed = false;
    clearLyrics();
    if (!enabled) return;      // 歌词栏关着就不读也不搜；打开时再补载这首
    var Loader = window.FPLyricsLoader;
    if (!invoke || !Loader) return;
    try {
      var track = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (mySeq !== seq || !track) return;
      var result = Loader.isCueTrack(track) ? await Loader.loadCue(invoke, track) : await Loader.loadFull(invoke);
      if (mySeq !== seq) return;
      if (applyResult(result)) return;
    } catch (e) { }
    if (mySeq === seq) scheduleRetry();
  }

  function scheduleRetry() {
    if (retryTimer) clearTimeout(retryTimer);
    var delays = window.FP_LYRIC_RETRY_DELAYS || [3000, 6000, 10000, 15000, 20000, 30000, 45000, 60000];
    if (retryCount >= delays.length) return;
    var mySeq = seq;
    retryTimer = setTimeout(async function () {
      retryTimer = null;
      if (mySeq !== seq || lines.length || !enabled) return;
      var Loader = window.FPLyricsLoader, found = false;
      try {
        var r = await Loader.reloadLocal(invoke);
        if (mySeq !== seq) return;
        found = applyResult(r);
        if (!found) {
          r = await Loader.tryAutoFetch(invoke);
          if (mySeq !== seq) return;
          found = applyResult(r);
        }
      } catch (e) { }
      if (!found && mySeq === seq) scheduleRetry();
    }, delays[retryCount++]);
  }

  // ---------- 初始化 ----------
  function bind() {
    onEvent('playback:trackChanged', function () { load(); });
    onEvent('playback:time', function (e) {
      var t = (e && (e.time != null ? e.time : e.position));
      if (t == null && typeof e === 'number') t = e;
      if (t != null) onTime(t);
    });
    onEvent('playback:stateChanged', function (e) {
      var st = e && (e.state != null ? e.state : e.stateText);
      if (e && typeof e.duration === 'number') trackLength = e.duration;
      var s = String(st || '').toLowerCase();
      if (s) { playing = s === 'playing'; refreshShow(); }
      if (s === 'stopped') { seq++; clearLyrics(); return; }
      anims.forEach(function (a) { if (s === 'paused') a.pause(); else if (s === 'playing') a.play(); });
    });
    if (typeof ResizeObserver === 'function') new ResizeObserver(function () { if (lines.length && curIdx >= 0) fitLine(curIdx); }).observe(view);
    window.addEventListener('fp-lyrics-changed', function () { load(); });
    bar.addEventListener('dblclick', function () { dismissed = true; refreshShow(); if (window.toast) window.toast('歌词栏已临时关闭', 'info'); });
    var chk = document.getElementById('chkLyricBar');
    if (chk) {
      chk.checked = enabled;
      chk.addEventListener('change', function () {
        enabled = chk.checked;
        try { localStorage.setItem(KEY, enabled ? 'true' : 'false'); } catch (e) { }
        refreshShow();
        if (enabled && !lines.length) load();
      });
    }
    // 换主题或换曲（封面取色随之变化）时，根节点的主题属性或样式变量会变，此时重新取色；平时不动
    var colorTimer = null;
    new MutationObserver(function () {
      if (colorTimer) clearTimeout(colorTimer);
      colorTimer = setTimeout(function () { colorTimer = null; if (lines.length && curIdx >= 0) applyColors(); }, 300);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    invoke('playback.getState').then(function (st) {
      playing = !!st && st.state === 'playing';
      refreshShow();
    }).catch(function () { });
    load();
  }

  function init() {
    bar = document.getElementById('lyric-bar');
    if (!bar) return;
    view = bar.querySelector('.lb-view');
    txt = bar.querySelector('.lb-text');
    txt2 = bar.querySelector('.lb-text2');
    try { enabled = localStorage.getItem(KEY) !== 'false'; } catch (e) { enabled = true; }
    document.body.dataset.lyricBar = 'off';
    var tries = 0;
    (function wait() {
      invoke = getInvoke(); onEvent = getOnEvent();
      if (invoke && onEvent && window.FPLyricsLoader) { bind(); return; }
      if (++tries < 40) setTimeout(wait, 500);
    })();
  }

  window.FPLyricBar = {
    rawText: function () { return rawText; },
    isEnabled: function () { return enabled; },
    toggle: function () {      // 侧栏按钮用：开/关单行歌词栏，与设置里的复选框同步；双击临时关掉的，点一下先拉起来
      if (enabled && dismissed) { dismissed = false; refreshShow(); return true; }
      enabled = !enabled;
      try { localStorage.setItem(KEY, enabled ? 'true' : 'false'); } catch (e) { }
      var c = document.getElementById('chkLyricBar'); if (c) c.checked = enabled;
      refreshShow();
      if (enabled && !lines.length) load();
      return enabled;
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
