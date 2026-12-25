/**
 * layout-lyrics.js - 歌词布局（Layout 4）
 * 基于 foo_ui_webview2 lyrics.get API
 * 支持：外置 .lrc/.txt 文件、内嵌标签、配置歌词
 */

(function() {
  'use strict';

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }
  function Tf(zh, a) { return (window.FPrismI18n && window.FPrismI18n.tf) ? window.FPrismI18n.tf(zh, a) : zh; }

  var localStorage = (window.FPrismStorage && typeof window.FPrismStorage.getItem === 'function')
    ? window.FPrismStorage : window.localStorage;

  function getInvoke() {
    if (window.fb2k && typeof window.fb2k.invoke === 'function') {
      return (m, p) => window.fb2k.invoke(m, p || {});
    }
    if (window.fb && typeof window.fb.invoke === 'function') {
      return (m, p) => window.fb.invoke(m, p || {});
    }
    if (typeof window.invoke === 'function') {
      return (m, p) => window.invoke(m, p || {});
    }
    return null;
  }
  function getOnEvent() {
    if (window.fb2k && typeof window.fb2k.on === 'function') {
      return (e, h) => window.fb2k.on(e, h);
    }
    if (window.fb && typeof window.fb.on === 'function') {
      return (e, h) => window.fb.on(e, h);
    }
    if (typeof window.onEvent === 'function') {
      return window.onEvent;
    }
    return () => () => {};
  }
  function unwrapTrackRes(r) {
    if (!r) return null;
    if (r.track !== undefined) return r.track || null;
    return (r.path || r.handle || r.absolutePath || r.title) ? r : null;
  }

  let _initialized = false;
  let _instance = null;
  let _loadSeq = 0;

  class LyricsLayout {
    constructor() {
      this.currentLine = -1;
      this.lyrics = [];
      this.synced = false;
      this.source = null;
      this.area = null;
      this.content = null;
      this.lastTrack = null;
      this._trackLength = 0;
      this.invoke = getInvoke();
      this.onEvent = getOnEvent();
      this._lyricsSeq = 0;
      this._unsubscribers = [];
      this._lyricsRetryCount = 0;
      this._lyricsRetryTimer = null;
      this._autoFetchedKey = '';
      this.karaoke = localStorage.getItem('lyrics-karaoke') !== 'false';
      this.swapped = false;
      this._ro = null;
    }

    init() {
      if (_initialized) return Promise.resolve();
      _initialized = true;

      this.area = document.getElementById('lyrics-area');
      this.content = document.getElementById('lyrics-content');
      if (!this.area || !this.content) {
        return Promise.resolve();
      }

      this._bindEvents();
      const kBtn = document.getElementById('lyrics-toggle-karaoke');
      if (kBtn) {
        kBtn.classList.toggle('active', this.karaoke);
        kBtn.onclick = () => this.toggleKaraoke();
      }
      const sBtn = document.getElementById('lyrics-swap-btn');
      if (sBtn) {
        this.swapped = localStorage.getItem('lyrics-swap') === 'true';
        this._applySwap();
        sBtn.onclick = () => this.toggleSwap();
      }
      const kBtn5 = document.getElementById('cd-toggle-karaoke');
      if (kBtn5) {
        kBtn5.classList.toggle('active', this.karaoke);
        kBtn5.addEventListener('click', () => this.toggleKaraoke());
      }
      this._startLayoutWatch();
      this._showLoading();
      var _curKey = '';
      try {
        var _ct = (window.App && window.App.curTrack) || null;
        _curKey = _ct ? String(_ct.absolutePath || _ct.path || '') + '|' + String(_ct.subsong || 0) : '';
      } catch (e) {}
      if (this._lastClearTrack !== _curKey) {
        this._lastClearTrack = _curKey;
        if (window.FPLyricsLoader && window.FPLyricsLoader.clearAutoFetchCache) {
          window.FPLyricsLoader.clearAutoFetchCache();
        }
      }
      const p = this._loadLyrics();
      this._refreshTrackLength();
      return p;
    }

    async _refreshTrackLength() {
      if (!this.invoke) return;
      try {
        const t = unwrapTrackRes(await this.invoke('playback.getCurrentTrack', {}));
        var _dur = t ? (typeof t.length === 'number' && t.length > 0 ? t.length : t.duration) : 0;
        if (t && typeof _dur === 'number' && _dur > 0) {
          this._trackLength = _dur;
        }
      } catch (e) {  }
    }

_bindEvents() {
      this._unsubscribers.push(
        (() => { const h = () => this._loadLyrics(); window.addEventListener('fp-lyrics-changed', h); return () => window.removeEventListener('fp-lyrics-changed', h); })(),
        this.onEvent('playback:trackChanged', () => {
          this._loadLyrics();
          this._refreshTrackLength();
        }),
        this.onEvent('playback:time', (e) => {
          const t = (e && (e.time ?? e.position)) ?? (typeof e === 'number' ? e : null);
          if (t != null) this._updateLine(t);
          this._startKaraokeRaf();
        }),
        this.onEvent('playback:stateChanged', (e) => {
          const st = e && (e.state ?? e.stateText);
          if (e && typeof e.duration === 'number') this._trackLength = e.duration;
          if (st === 'playing' || st === 'Playing') {
            this._startKaraokeRaf();
            this._kickLyricReload();
          }
          else if (st === 'paused' || st === 'stopped' || st === 'Paused' || st === 'Stopped') this._stopKaraokeRaf();
        }),
        this.onEvent('library:itemsModified', () => this._kickLyricReload()),
        this.onEvent('metadb:changed', () => this._kickLyricReload())
      );
    }

    async _loadLyrics(retry) {
      if (!this.invoke) {
        this._showEmpty('API 不可用');
        return;
      }
      if (!retry) {
        this.lyrics = [];
        this.currentLine = -1;
        this._lyricsRetryCount = 0;
        if (this._lyricsRetryTimer) {
          clearTimeout(this._lyricsRetryTimer);
          this._lyricsRetryTimer = null;
        }
      }
      this._lyricsSeq = ++_loadSeq;
      const mySeq = this._lyricsSeq;
      try {
        const trackInfo = unwrapTrackRes(await this.invoke('playback.getCurrentTrack', {}));
        if (trackInfo && trackInfo.path) this.lastTrack = trackInfo;
        if (mySeq !== _loadSeq) return;

        var Loader = window.FPLyricsLoader;
        var result = null;
        if (Loader && Loader.isCueTrack(trackInfo)) {
          result = await Loader.loadCue(this.invoke, trackInfo);
        } else {
          result = await Loader.loadFull(this.invoke);
        }
        if (mySeq !== _loadSeq) return;

        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this._trackLength = result.trackLength || 0;
          this._render(result.wordText || result.lrcText);
          this._lyricsRetryCount = 0;
        } else {
          this._showEmpty();
          if (!retry) this._scheduleLyricRetry();
        }
      } catch (e) {
        if (mySeq !== _loadSeq) return;
        this._showEmpty();
        if (!retry) this._scheduleLyricRetry();
      }
    }

    async _reloadLocalLyrics() {
      const mySeq = this._lyricsSeq;
      try {
        var Loader = window.FPLyricsLoader;
        if (!Loader) return false;
        var result = await Loader.reloadLocal(this.invoke);
        if (mySeq !== this._lyricsSeq) return false;
        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this._trackLength = result.trackLength || 0;
          this._render(result.wordText || result.lrcText);
          return true;
        }
        return false;
      } catch (e) { return false; }
    }

    async _tryAutoFetchLyrics() {
      const mySeq = this._lyricsSeq;
      try {
        var Loader = window.FPLyricsLoader;
        if (!Loader) return false;
        var result = await Loader.tryAutoFetch(this.invoke);
        if (mySeq !== this._lyricsSeq) return false;
        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this._trackLength = result.trackLength || 0;
          this._render(result.wordText || result.lrcText);
          return true;
        }
        return false;
      } catch (e) { return false; }
    }

    _scheduleLyricRetry() {
      if (this._lyricsRetryTimer) { clearTimeout(this._lyricsRetryTimer); this._lyricsRetryTimer = null; }
      var delays = (window.FP_LYRIC_RETRY_DELAYS || [3000, 6000, 10000, 15000, 20000, 30000, 45000, 60000]);
      var idx = this._lyricsRetryCount || 0;
      if (idx >= delays.length) { this._lyricsRetryCount = 0; return; }
      this._lyricsRetryCount = idx + 1;
      var mySeq = this._lyricsSeq;
      this._lyricsRetryTimer = setTimeout(() => {
        this._lyricsRetryTimer = null;
        if (mySeq !== this._lyricsSeq) return;
        this._reloadLocalLyrics().then((found) => {
          if (found) return;
          Promise.resolve(this._tryAutoFetchLyrics()).then((f2) => {
            if (!f2 && (!this.lyrics || this.lyrics.length === 0)) this._scheduleLyricRetry();
          }).catch(() => { this._scheduleLyricRetry(); });
        }).catch(() => {});
      }, delays[idx]);
    }

    _kickLyricReload() {
      if (this.lyrics && this.lyrics.length > 0) return;
      this._lyricsRetryCount = 0;
      if (this._lyricsRetryTimer) { clearTimeout(this._lyricsRetryTimer); this._lyricsRetryTimer = null; }
      this._reloadLocalLyrics().then((found) => {
        if (found) return;
        Promise.resolve(this._tryAutoFetchLyrics()).then((f2) => {
          if (!f2 && (!this.lyrics || this.lyrics.length === 0)) this._scheduleLyricRetry();
        }).catch(() => { this._scheduleLyricRetry(); });
      }).catch(() => {});
    }

    _hasLrcTimestamps(text) {
      if (!text) return false;
      const re = /\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/;
      return re.test(text);
    }

    _render(text) {
      const offMatch = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(text);
      const offsetSec = offMatch ? parseInt(offMatch[1], 10) / 1000 : 0;
      const lines = text.split(/\r?\n/);
      if (!this._hasLrcTimestamps(text)) {
        this.lyrics = lines
          .map(l => l.trim())
          .filter(l => l && !/^\[(ti|ar|al|by|offset|length|re|ve|tool):/i.test(l))
          .map(l => ({ time: 0, text: l.replace(/<\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim(), words: null }))
          .filter(l => l.text.length > 0);
        this.synced = false;
      } else {
        this.lyrics = lines
          .map(l => this._parseLrc(l))
          .filter(l => l && l.text.length > 0);
        if (window.FPKaraoke) window.FPKaraoke.applyOffset(this.lyrics, offsetSec);
        else this.lyrics.forEach(l => { l.time -= offsetSec; });
      }
      this.currentLine = -1;

      if (!this.lyrics.length) {
        this._showEmpty();
        return;
      }

      for (let i = 0; i < this.lyrics.length - 1; i++) {
        if (this.lyrics[i].time === this.lyrics[i + 1].time) {
          this.lyrics[i].paired = 'first';
          this.lyrics[i + 1].paired = 'last';
        }
      }

      const karaoke = this.karaoke && this.synced;
      const gen = (this._renderGen = (this._renderGen || 0) + 1);
      const buildPromise = (window.FPKaraoke && window.FPKaraoke.buildLinesAsync)
        ? window.FPKaraoke.buildLinesAsync(this.lyrics, karaoke, (s) => this._escape(s), 'default')
        : Promise.resolve(this.lyrics.map((l, i) => {
            const inner = window.FPKaraoke
              ? window.FPKaraoke.buildInner(l.text, l.words, karaoke, (s) => this._escape(s))
              : this._escape(l.text);
            return `<div class="lyric-line${l.paired ? ' ' + l.paired : ''}" data-index="${i}" data-time="${l.time}">${inner}</div>`;
          }).join(''));
      buildPromise.then((html) => {
        if (gen !== this._renderGen || this._destroyed) return;
        const tag = this.synced ? T('♪ 同步歌词') : T('♪ 纯文本歌词');
        const sourceLabel = this._sourceLabel(this.source);
        const meta = `<div class="lyric-meta">${tag} · ${Tf('来源：{0}', sourceLabel)}</div>`;
        this.content.innerHTML = html + meta;
        this._updateLine(0);
      });
    }

    _sourceLabel(src) {
      if (!src) return '未知';
      if (src.startsWith('file:')) return '外置文件';
      if (src === 'embedded' || src.startsWith('embedded:')) return '内嵌标签';
      if (src === 'config') return '配置';
      return src;
    }

    _parseLrc(line) {
      if (window.FPKaraoke) return window.FPKaraoke.parseLine(line);
      const re = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
      const times = [];
      let m;
      while ((m = re.exec(line)) !== null) {
        times.push(parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3)) / 1000 : 0));
      }
      const text = line.replace(re, '').replace(/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
      if (times.length === 0) return null;
      return { time: times[0], text };
    }

    _resolveActive(currentTime) {
      if (!this.lyrics.length) return -1;
      if (this.synced) {
        let lo = 0, hi = this.lyrics.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (this.lyrics[mid].time <= currentTime) { lo = mid + 1; }
          else { hi = mid - 1; }
        }
        return hi < 0 ? -1 : hi;
      }
      const total = this._trackLength || 0;
      if (total > 0) {
        return Math.min(this.lyrics.length - 1, Math.floor((currentTime / total) * this.lyrics.length));
      }
      return 0;
    }

    _syncLine(t) {
      if (!this.lyrics.length || t == null || this._lyricsSeq !== _loadSeq) return;
      const active = this._resolveActive(t);
      const changed = active !== this.currentLine;
      if (changed) this.currentLine = active;
      if (this.karaoke && this.synced && active >= 0) this._updateKaraoke(active, t);
      if (!changed) return;
      const lines = this.content.querySelectorAll('.lyric-line');
      lines.forEach((el, i) => {
        el.classList.toggle('active', i === active);
        el.classList.toggle('passed', i < active);
      });
      if (active >= 0 && this.lyrics[active].paired === 'first' && active + 1 < lines.length) {
        lines[active + 1].classList.add('active');
        lines[active + 1].classList.remove('passed');
      } else if (active > 0 && this.lyrics[active].paired === 'last') {
        lines[active - 1].classList.add('active');
        lines[active - 1].classList.remove('passed');
      }
      this._scrollToActive(active);
    }

    _updateLine(currentTime) {
      if (!this.lyrics.length || currentTime == null || this._lyricsSeq !== _loadSeq) return;
      this._lastTime = currentTime;
      this._lastClock = performance.now();
      this._syncLine(currentTime);
    }

    _startKaraokeRaf() {
      if (this._karaokeRaf || !this.karaoke || !this.synced || !this.lyrics.length) return;
      this._lastClock = performance.now();
      const MAX_INTERP = 1.5;
      const loop = (now) => {
        if (!this._karaokeRaf) return;
        if (this.karaoke && this.synced && this.lyrics.length && this._lastTime != null) {
          const elapsed = (now - this._lastClock) / 1000;
          if (elapsed >= 0 && elapsed <= MAX_INTERP) {
            this._syncLine(this._lastTime + elapsed);
          }
        }
        this._karaokeRaf = requestAnimationFrame(loop);
      };
      this._karaokeRaf = requestAnimationFrame(loop);
    }

    _stopKaraokeRaf() {
      if (this._karaokeRaf) {
        cancelAnimationFrame(this._karaokeRaf);
        this._karaokeRaf = null;
      }
    }

    _updateKaraoke(active, currentTime) {
      const cur = this.lyrics[active];
      if (!cur || !cur.text) return;
      let chars = this._karChars;
      const head = chars && chars[0];
      if (this._karIdx !== active || !chars || !head || !head.isConnected) {
        const el = this.content.querySelector(`.lyric-line[data-index="${active}"]`);
        if (!el) return;
        chars = el.querySelectorAll('.lyr-char');
        this._karChars = chars;
        this._karIdx = active;
      }
      const n = chars.length;
      if (!n) return;
      const start = cur.time;
      const next = this.lyrics[active + 1];
      const end = (next && typeof next.time === 'number' && next.time > start) ? next.time : (this._trackLength || start);
      if (window.FPKaraoke) {
        window.FPKaraoke.applyProgress(chars, currentTime, start, end);
        return;
      }
      const span = Math.max(0.001, end - start);
      const ratio = Math.max(0, Math.min(1, (currentTime - start) / span));
      const fill = ratio * n;
      for (let i = 0; i < n; i++) {
        let p = fill - i;
        p = p < 0 ? 0 : (p > 1 ? 1 : p);
        chars[i].style.setProperty('--p', (p * 100).toFixed(1) + '%');
      }
    }

    toggleKaraoke() {
      this.karaoke = !this.karaoke;
      localStorage.setItem('lyrics-karaoke', String(this.karaoke));
      const container = this.lyrics && this.lyrics.length ? this.lyrics : null;
      if (this.source || container) {
        this._reapplyKaraoke();
      }
      const btn = document.getElementById('lyrics-toggle-karaoke');
      if (btn) btn.classList.toggle('active', this.karaoke);
      const btn5 = document.getElementById('cd-toggle-karaoke');
      if (btn5) btn5.classList.toggle('active', this.karaoke);
    }

    _applySwap() {
      const view = document.getElementById('view-nowplaying');
      if (view) view.setAttribute('data-lyr-swap', this.swapped ? 'true' : 'false');
    }

    toggleSwap() {
      this.swapped = !this.swapped;
      localStorage.setItem('lyrics-swap', String(this.swapped));
      this._applySwap();
    }

    _reapplyKaraoke() {
      if (!this.lyrics.length) return;
      const karaoke = this.karaoke && this.synced;
      const meta = this.content.querySelector('.lyric-meta');
      const metaHtml = meta ? meta.outerHTML : '';
      const gen = (this._renderGen = (this._renderGen || 0) + 1);
      const buildPromise = (window.FPKaraoke && window.FPKaraoke.buildLinesAsync)
        ? window.FPKaraoke.buildLinesAsync(this.lyrics, karaoke, (s) => this._escape(s), 'default')
        : Promise.resolve(this.lyrics.map((l, i) => {
            const inner = window.FPKaraoke
              ? window.FPKaraoke.buildInner(l.text, l.words, karaoke, (s) => this._escape(s))
              : this._escape(l.text);
            return `<div class="lyric-line${l.paired ? ' ' + l.paired : ''}" data-index="${i}" data-time="${l.time}">${inner}</div>`;
          }).join(''));
      buildPromise.then((html) => {
        if (gen !== this._renderGen || this._destroyed) return;
        this.content.innerHTML = html + metaHtml;
        this.currentLine = -1;
        this._updateLine(this._lastTime != null ? this._lastTime : 0);
      });
    }

    _scrollToActive(active) {
      const el = this.content.querySelector(`.lyric-line[data-index="${active}"]`);
      if (!el || !this.content) return;
      const top = el.offsetTop - this.content.clientHeight / 2 + el.offsetHeight / 2;
      this.content.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }

    _startLayoutWatch() {
      if (typeof ResizeObserver !== 'function' || !this.content) return;
      this._stopLayoutWatch();
      let lastH = 0;
      this._ro = new ResizeObserver(() => {
        const h = this.content ? this.content.clientHeight : 0;
        if (!h || Math.abs(h - lastH) < 8) return;
        lastH = h;
        if (this.currentLine >= 0) this._scrollToActive(this.currentLine);
      });
      this._ro.observe(this.content);
    }

    _stopLayoutWatch() {
      if (this._ro) { try { this._ro.disconnect(); } catch (e) {} this._ro = null; }
    }

    _showEmpty(msg) {
      this.lyrics = [];
      this.currentLine = -1;
      this._renderGen = (this._renderGen || 0) + 1;
      this.content.innerHTML = `<div id="lyrics-empty">♪ ${this._escape(msg || T('暂无歌词'))}</div>`;
    }

    _showLoading() {
      this._renderGen = (this._renderGen || 0) + 1;
      this.content.innerHTML = '<div id="lyrics-loading">' + T('♪ 加载歌词中…') + '</div>';
    }

    _escape(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    destroy() {
      this._destroyed = true;
      this._unsubscribers.forEach(fn => { try { fn(); } catch (e) {} });
      this._unsubscribers = [];
      this._stopKaraokeRaf();
      this._stopLayoutWatch();
      if (this._lyricsRetryTimer) { clearTimeout(this._lyricsRetryTimer); this._lyricsRetryTimer = null; }
      if (this.content) this.content.innerHTML = '';
      this.lyrics = [];
      this.currentLine = -1;
    }
  }

  async function loadLyricsLayout() {
    if (_instance) return _instance;
    _instance = new LyricsLayout();
    await _instance.init();
    return _instance;
  }

  function unloadLyricsLayout() {
    if (_instance) {
      _instance.destroy();
      _instance = null;
      _initialized = false;
    }
  }

  window.LyricsLayout = LyricsLayout;
  window.loadLyricsLayout = loadLyricsLayout;
  window.unloadLyricsLayout = unloadLyricsLayout;
})();
