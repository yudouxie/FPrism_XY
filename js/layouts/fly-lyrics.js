/**
 * fly-lyrics.js - 布局7（极简大字）飞散歌词效果
 * 元素创建时放在屏幕外，分配到有效位置后才移入可视区
 */

(function() {
  'use strict';

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }
  function Tf(zh, a) { return (window.FPrismI18n && window.FPrismI18n.tf) ? window.FPrismI18n.tf(zh, a) : zh; }

  function getInvoke() {
    if (window.fb2k && typeof window.fb2k.invoke === 'function')
      return (m, p) => window.fb2k.invoke(m, p || {});
    if (window.fb && typeof window.fb.invoke === 'function')
      return (m, p) => window.fb.invoke(m, p || {});
    if (typeof window.invoke === 'function')
      return (m, p) => window.invoke(m, p || {});
    return null;
  }
  function getOnEvent() {
    if (window.fb2k && typeof window.fb2k.on === 'function')
      return (e, h) => window.fb2k.on(e, h);
    if (window.fb && typeof window.fb.on === 'function')
      return (e, h) => window.fb.on(e, h);
    if (typeof window.onEvent === 'function')
      return window.onEvent;
    return () => () => {};
  }
  function unwrapTrackRes(r) {
    if (!r) return null;
    if (r.track !== undefined) return r.track || null;
    return (r.path || r.handle || r.absolutePath || r.title) ? r : null;
  }

  let _instance = null;
  let _initialized = false;
  const OFFSCREEN = -99999;

  class FlyLyrics {
    constructor() {
      this.container = null;
      this.lines = [];
      this.currentIdx = -1;
      this.synced = false;
      this.trackLength = 0;
      this._unsub = [];
      this._seq = 0;
      this.invoke = getInvoke();
      this.onEvent = getOnEvent();
      this._animId = null;
      this._lastFrame = 0;
      this._time = 0;
      this._resizeTimer = null;
      this._layoutPending = false;
      this._lyricRetryCount = 0;
      this._lyricRetryTimer = null;
    }

    init() {
      if (_initialized) return;
      if (!this.invoke) {  return; }
      _initialized = true;
      this.container = document.getElementById('minimal-fly-lyrics');
      if (!this.container) {  return; }
      this._bindEvents();
      this._startAnim();
      this.load();
    }

    _bindEvents() {
      this._unsub.push(
        (() => { const h = () => this.load(); window.addEventListener('fp-lyrics-changed', h); return () => window.removeEventListener('fp-lyrics-changed', h); })(),
        this.onEvent('playback:trackChanged', () => this.load()),
        this.onEvent('playback:time', (e) => {
          const t = (e && (e.time ?? e.position)) ?? (typeof e === 'number' ? e : null);
          if (t != null) this._update(t);
        }),
        this.onEvent('playback:stateChanged', (e) => {
          const st = e && (e.state ?? e.stateText);
          if (e && typeof e.duration === 'number') this.trackLength = e.duration;
          const playing = st === 'playing' || st === 'Playing' || (e && (e.isPlaying === true || e.playing === true));
          if (playing) this._kickLyricReload();
        }),
        this.onEvent('library:itemsModified', () => this._kickLyricReload()),
        this.onEvent('metadb:changed', () => this._kickLyricReload())
      );
      this._onResize = () => {
        if (this._resizeTimer) clearTimeout(this._resizeTimer);
        this._resizeTimer = setTimeout(() => this._scheduleLayout(), 150);
      };
      window.addEventListener('resize', this._onResize);
    }

    _startAnim() {
      if (this._animId) return;
      this._lastFrame = performance.now();
      const loop = (now) => {
        const dt = Math.min(0.05, (now - this._lastFrame) / 1000);
        this._lastFrame = now;
        this._tick(dt);
        this._animId = requestAnimationFrame(loop);
      };
      this._animId = requestAnimationFrame(loop);
    }

    _stopAnim() {
      if (this._animId) {
        cancelAnimationFrame(this._animId);
        this._animId = null;
      }
    }

    _tick(dt) {
      this._time += dt;
      if (this._layoutPending) this._doLayout();

      const cw = this.container ? this.container.clientWidth : 0;
      const ch = this.container ? this.container.clientHeight : 0;
      if (!cw || !ch) return;
      const margin = 10;

      for (let i = 0; i < this.lines.length; i++) {
        const l = this.lines[i];
        if (!l.el) continue;
        if (l._x <= OFFSCREEN / 2) continue;
        const isActive = l.el.classList.contains('active');
        const w = l.el.offsetWidth;
        const h = l.el.offsetHeight;
        if (!w || !h) continue;
        const tooWide = w >= cw - margin * 2;

        if (isActive) {
          if (l._x < margin) l._x = margin;
          if (l._x + w > cw - margin) l._x = cw - w - margin;
          if (l._y < margin) l._y = margin;
          if (l._y + h > ch - margin) l._y = ch - h - margin;
          const floatY = Math.sin(this._time * 1.6) * 8;
          l.el.style.transform = 'translate(' + l._x + 'px,' + (l._y + floatY) + 'px) rotate(' + l._rot + 'deg)';
        } else {
          l._x += l._vx * dt;
          l._y += l._vy * dt;
          if (tooWide) {
            l._x = margin;
          } else {
            if (l._x < margin) { l._x = margin; l._vx = Math.abs(l._vx); }
            if (l._x + w > cw - margin) { l._x = cw - w - margin; l._vx = -Math.abs(l._vx); }
          }
          if (l._y < margin) { l._y = margin; l._vy = Math.abs(l._vy); }
          if (l._y + h > ch - margin) { l._y = ch - h - margin; l._vy = -Math.abs(l._vy); }
          l.el.style.transform = 'translate(' + l._x + 'px,' + l._y + 'px) rotate(' + l._rot + 'deg)';
        }
      }
    }

    _scheduleLayout() {
      this._layoutPending = true;
    }

    _doLayout() {
      if (!this.lines.length || !this.container) {
        this._layoutPending = false;
        return;
      }
      const cw = this.container.clientWidth;
      const ch = this.container.clientHeight;
      if (!cw || !ch) return;
      for (let i = 0; i < this.lines.length; i++) {
        const el = this.lines[i].el;
        if (!el || !el.offsetWidth || !el.offsetHeight) return;
      }
      this._layoutPending = false;
      this._assignPositions(this.lines, cw, ch);
    }

    _assignPositions(lines, cw, ch) {
      const cols = 6, rows = 4;
      const margin = 10;
      const indexed = lines.map((l) => ({ l, len: (l.text || '').length }));
      indexed.sort((a, b) => b.len - a.len);
      const colPriority = [2, 3, 1, 4, 0, 5];
      const zones = [];
      for (let r = 0; r < rows; r++) {
        for (let pi = 0; pi < colPriority.length; pi++) {
          zones.push({ c: colPriority[pi], r });
        }
      }
      const zoneW = (cw - margin * 2) / cols;
      const zoneH = (ch - margin * 2) / rows;
      indexed.forEach((item, idx) => {
        const zone = zones[idx % zones.length];
        const l = item.l;
        const elW = l.el.offsetWidth;
        const elH = l.el.offsetHeight;
        const maxX = cw - margin - elW;
        const zxStart = margin + zone.c * zoneW;
        const xMin = Math.max(margin, zxStart);
        const xMax = Math.min(maxX, zxStart + zoneW - 5);
        l._x = xMax > xMin ? xMin + Math.random() * (xMax - xMin) : margin;
        const maxY = ch - margin - elH;
        const zyStart = margin + zone.r * zoneH;
        const yMin = Math.max(margin, zyStart);
        const yMax = Math.min(maxY, zyStart + zoneH - 5);
        l._y = yMax > yMin ? yMin + Math.random() * (yMax - yMin) : margin;
        const speed = 25 + Math.random() * 45;
        const angle = Math.random() * Math.PI * 2;
        l._vx = Math.cos(angle) * speed;
        l._vy = Math.sin(angle) * speed;
      });
    }

    async load() {
      const mySeq = ++this._seq;
      if (this._lyricRetryTimer) { clearTimeout(this._lyricRetryTimer); this._lyricRetryTimer = null; }
      this._lyricRetryCount = 0;
      this.lines = [];
      this.currentIdx = -1;
      this._layoutPending = false;
      if (this.container) this.container.innerHTML = '';

      try {
        const trackInfo = unwrapTrackRes(await this.invoke("playback.getCurrentTrack", {}));
        var Loader = window.FPLyricsLoader;
        var result = null;
        if (Loader && Loader.isCueTrack(trackInfo)) {
          result = await Loader.loadCue(this.invoke, trackInfo);
        } else {
          result = await Loader.loadFull(this.invoke);
        }
        if (mySeq !== this._seq) return;

        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this.trackLength = result.trackLength || 0;
          this._render(result.lrcText);
        }
      } catch (e) {  }
      finally {
        if (mySeq === this._seq && (!this.lines || this.lines.length === 0)) {
          this._scheduleLyricRetry();
        }
      }
    }

    async _reloadLocalLyrics() {
      const mySeq = this._seq;
      try {
        var Loader = window.FPLyricsLoader;
        if (!Loader) return false;
        var result = await Loader.reloadLocal(this.invoke);
        if (mySeq !== this._seq) return false;
        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this.trackLength = result.trackLength || 0;
          this._render(result.lrcText);
          return true;
        }
        return false;
      } catch (e) { return false; }
    }

    _scheduleLyricRetry() {
      if (this._lyricRetryTimer) { clearTimeout(this._lyricRetryTimer); this._lyricRetryTimer = null; }
      var delays = (window.FP_LYRIC_RETRY_DELAYS || [3000, 6000, 10000, 15000, 20000, 30000, 45000, 60000]);
      var idx = this._lyricRetryCount || 0;
      if (idx >= delays.length) { this._lyricRetryCount = 0; return; }
      this._lyricRetryCount = idx + 1;
      this._lyricRetryTimer = setTimeout(() => {
        this._lyricRetryTimer = null;
        this._reloadLocalLyrics().then((found) => {
        if (found) return;
        Promise.resolve(this._tryAutoFetchLyrics()).then(() => {
          if (!this.lines || this.lines.length === 0) this._scheduleLyricRetry();
        }).catch(() => { this._scheduleLyricRetry(); });
      }).catch(() => {});
      }, delays[idx]);
    }

    _kickLyricReload() {
      if (this.lines && this.lines.length > 0) return;
      this._lyricRetryCount = 0;
      if (this._lyricRetryTimer) { clearTimeout(this._lyricRetryTimer); this._lyricRetryTimer = null; }
      this._reloadLocalLyrics().then((found) => {
        if (found) return;
        Promise.resolve(this._tryAutoFetchLyrics()).then(() => {
          if (!this.lines || this.lines.length === 0) this._scheduleLyricRetry();
        }).catch(() => { this._scheduleLyricRetry(); });
      }).catch(() => {});
    }

    async _tryAutoFetchLyrics() {
      var Loader = window.FPLyricsLoader;
      if (!Loader || typeof Loader.tryAutoFetch !== 'function') return;
      var mySeq = this._seq;
      try {
        var result = await Loader.tryAutoFetch(this.invoke);
        if (mySeq !== this._seq) return;
        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this.trackLength = result.trackLength || 0;
          this._render(result.lrcText);
        }
      } catch (e) {  }
    }

    _parseLrc(line) {
      const re = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
      const times = [];
      let m;
      while ((m = re.exec(line)) !== null) {
        times.push(
          parseInt(m[1], 10) * 60 +
          parseInt(m[2], 10) +
          (m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) / 1000 : 0)
        );
      }
      const text = line.replace(re, '').replace(/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
      if (times.length === 0) return null;
      return { time: times[0], text };
    }

    _render(text) {
      const offMatch = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(text);
      const offsetSec = offMatch ? parseInt(offMatch[1], 10) / 1000 : 0;
      const raw = text.split(/\r?\n/)
        .map(l => this._parseLrc(l))
        .filter(l => l && l.text.length > 0)
        .map(l => { l.time -= offsetSec; return l; });
      const plainText = !/\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text);
      const lines = plainText
        ? text.split(/\r?\n/)
            .map(l => l.trim())
            .filter(l => l && !/^\[(ti|ar|al|by|offset|length|re|ve|tool):/i.test(l))
            .map(l => ({ time: 0, text: l.replace(/<\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim() }))
            .filter(l => l.text.length > 0)
        : raw;
      if (!lines.length) return;
      this.lines = lines;

      const frag = document.createDocumentFragment();
      lines.forEach((l) => {
        const el = document.createElement('div');
        el.className = 'fly-line';
        el.textContent = l.text;
        el.style.transform = 'translate(' + OFFSCREEN + 'px,' + OFFSCREEN + 'px)';
        l._rot = (Math.random() - 0.5) * 24;
        l._x = OFFSCREEN;
        l._y = OFFSCREEN;
        l._vx = 0;
        l._vy = 0;
        l.el = el;
        frag.appendChild(el);
      });
      this.container.appendChild(frag);
      this._update(0);
      if (plainText) {
        const old = this.container.querySelector('.fly-meta');
        if (old) old.remove();
        const meta = document.createElement('div');
        meta.className = 'lyric-meta fly-meta';
        meta.textContent = T('♪ 纯文本歌词') + ' · ' + Tf('来源：{0}', this._sourceLabel(this.source));
        this.container.appendChild(meta);
      }
      this._scheduleLayout();
    }

    _sourceLabel(src) {
      if (!src) return '未知';
      if (src.startsWith('file:')) return '外置文件';
      if (src === 'embedded' || src.startsWith('embedded:')) return '内嵌标签';
      if (src === 'config') return T('配置');
      return src;
    }

    _resolve(time) {
      if (!this.lines.length) return -1;
      if (this.synced) {
        let lo = 0, hi = this.lines.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (this.lines[mid].time <= time) lo = mid + 1;
          else hi = mid - 1;
        }
        return hi < 0 ? -1 : hi;
      }
      const total = this.trackLength || 0;
      if (total > 0)
        return Math.min(this.lines.length - 1, Math.floor((time / total) * this.lines.length));
      return 0;
    }

    _update(time) {
      if (!this.lines.length) return;
      const idx = this._resolve(time);
      if (idx === this.currentIdx) return;
      this.currentIdx = idx;
      const nearCount = 8;
      const farCount = 10;
      for (let i = 0; i < this.lines.length; i++) {
        const el = this.lines[i].el;
        if (!el) continue;
        el.classList.remove('active', 'upcoming', 'far', 'passed');
        if (i === idx) {
          el.classList.add('active');
        } else if (i < idx) {
          el.classList.add('passed');
        } else if (i <= idx + nearCount) {
          el.classList.add('upcoming');
        } else if (i <= idx + nearCount + farCount) {
          el.classList.add('upcoming', 'far');
        }
      }
    }

    destroy() {
      this._stopAnim();
      if (this._resizeTimer) clearTimeout(this._resizeTimer);
      if (this._lyricRetryTimer) { clearTimeout(this._lyricRetryTimer); this._lyricRetryTimer = null; }
      if (this._onResize) window.removeEventListener('resize', this._onResize);
      this._unsub.forEach(fn => { try { fn(); } catch (e) {} });
      this._unsub = [];
      this._seq++;
      this._layoutPending = false;
      if (this.container) this.container.innerHTML = '';
      this.lines = [];
      this.currentIdx = -1;
      this._time = 0;
    }
  }

  async function loadFlyLyrics() {
    if (_instance) {
      _instance._scheduleLayout();
      return _instance;
    }
    _instance = new FlyLyrics();
    _instance.init();
    return _instance;
  }

  function unloadFlyLyrics() {
    if (_instance) {
      _instance.destroy();
      _instance = null;
      _initialized = false;
    }
  }

  window.loadFlyLyrics = loadFlyLyrics;
  window.unloadFlyLyrics = unloadFlyLyrics;
})();
