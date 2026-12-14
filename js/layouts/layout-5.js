/**
 * layout-5.js - 布局 5：CD 旋转 + 歌词 + 信息 + 控制条
 */

(function() {
  'use strict';

  var localStorage = (window.FPrismStorage && typeof window.FPrismStorage.getItem === 'function')
    ? window.FPrismStorage : window.localStorage;

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }
  function Tf(zh, a) { return (window.FPrismI18n && window.FPrismI18n.tf) ? window.FPrismI18n.tf(zh, a) : zh; }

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

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  let _instance = null;
  let _initPromise = null;
  let _loadSeq = 0;

  class LayoutCD {
    constructor() {
      this.invoke = getInvoke();
      this.onEvent = getOnEvent();
      this._lyricsSeq = 0;

      this.position = localStorage.getItem('cd-position') || 'left';
      this.showInfo = localStorage.getItem('cd-show-info') !== 'false';
      this.showLyrics = localStorage.getItem('cd-show-lyrics') !== 'false';
      this.useDisc = localStorage.getItem('cd-use-disc') !== 'false';

      this.view = null;
      this.isPlaying = false;
      this.trackLength = 0;
      this.currentTime = 0;
      this.playbackOrder = 0;

      this.lyrics = [];
      this.currentLine = -1;
      this.synced = false;
      this.lastTrack = null;
      this._lyricsRetryCount = 0;
      this._lyricsRetryTimer = null;
      this._autoFetchedKey = '';
      this._coverRetryTimer = null;
      this._coverRetryCount = 0;
      this.karaoke = (window.FPrismStorage || window.localStorage).getItem('lyrics-karaoke') !== 'false';

      this._unsubscribers = [];
      this._tickHandle = null;
      this._uiAbort = null;
      this._ro = null;
      this._onWinResize = null;
      this._stacked = null;
    }

    init() {
      if (_initPromise) return _initPromise;
      _initPromise = (async () => {
        this._bindElements();
        this._bindUIEvents();
        this._applyState();
        this._syncOrientation();
        this._startOrientationWatch();
        this._bindPlaybackEvents();
        try {
          const st = await this._invokeSafe('playback.getState');
          const s = st && (st.state ?? st.stateText);
          if (this.view && s) {
            this.view.setAttribute('data-cd-state', s === 'playing' ? 'playing' : 'paused');
          }
          if (s === 'playing') this._startKaraokeRaf();
        } catch (e) {  }
        if (window.FPLyricsLoader && window.FPLyricsLoader.clearAutoFetchCache) {
          window.FPLyricsLoader.clearAutoFetchCache();
        }
        await this._loadCurrent();
        return this;
      })();
      return _initPromise;
    }

    _bindElements() {
      this.view = document.getElementById('view-nowplaying');
      this.btnPosLeft = document.getElementById('cd-pos-left');
      this.btnPosRight = document.getElementById('cd-pos-right');
      this.btnToggleInfo = document.getElementById('cd-toggle-info');
      this.btnToggleLyrics = document.getElementById('cd-toggle-lyrics');
      this.btnToggleDisc = document.getElementById('cd-toggle-disc');
      this.coverImg = document.getElementById('cd-cover-img');
      this.discRotation = document.getElementById('cd-disc-rotation');
      this.discLabel = document.querySelector('#cd-disc .cd-disc-text');
      this.title = document.getElementById('cd-title');
      this.lyricsArea = document.getElementById('cd-lyrics-area');
      this.lyricsContent = document.getElementById('cd-lyrics-content');
      this.middleRow = document.getElementById('cd-middle-row');
    }

    _bindUIEvents() {
      this._uiAbort = new AbortController();
      const sig = this._uiAbort.signal;
      this.btnPosLeft?.addEventListener('click', () => this.setPosition(this.btnPosLeft?.dataset.pos), { signal: sig });
      this.btnPosRight?.addEventListener('click', () => this.setPosition(this.btnPosRight?.dataset.pos), { signal: sig });
      this.btnToggleInfo?.addEventListener('click', () => this.toggleInfo(), { signal: sig });
      this.btnToggleLyrics?.addEventListener('click', () => this.toggleLyrics(), { signal: sig });
      this.btnToggleDisc?.addEventListener('click', () => this.toggleDisc(), { signal: sig });
      this.btnToggleKaraoke = document.getElementById('cd-toggle-karaoke');
      this.btnToggleKaraoke?.addEventListener('click', () => this.toggleKaraoke(), { signal: sig });
    }

    _bindPlaybackEvents() {
      const subs = [
        this.onEvent('playback:trackChanged', () => this._loadCurrent()),
        this.onEvent('metadb:changed', () => { this._updateCover(); this._kickLyricReload(); }),
        window.addEventListener('ncm-cover-ready', () => {
          if (this._pendingNcmCover) this._updateCover();
        }),
        this.onEvent('playback:stateChanged', (e) => {
          const st = e && (e.state ?? e.stateText);
          if (this.view) this.view.setAttribute('data-cd-state', st === 'playing' ? 'playing' : 'paused');
          if (st === 'playing') {
            this._startKaraokeRaf();
            this._kickLyricReload();
          }
          else if (st === 'paused' || st === 'stopped') this._stopKaraokeRaf();
        }),
        this.onEvent('library:itemsModified', () => this._kickLyricReload()),
        this.onEvent('playback:time', (e) => {
          const t = (e && (e.time ?? e.position)) ?? (typeof e === 'number' ? e : null);
          if (t == null) return;
          this.currentTime = t;
          if (e && e.duration) this.trackLength = e.duration;
          this._updateLine(t);
          this._startKaraokeRaf();
        }),
      ];
      this._unsubscribers.push(...subs.filter(s => typeof s === 'function'));
    }

    _applyState() {
      if (!this.view) return;
      this.view.setAttribute('data-position', this.position);
      this.view.setAttribute('data-show-info', String(this.showInfo));
      this.view.setAttribute('data-show-lyrics', String(this.showLyrics));
      this.btnPosLeft?.classList.toggle('active', this.position === 'left' || this.position === 'top');
      this.btnPosRight?.classList.toggle('active', this.position === 'right' || this.position === 'bottom');
      this.btnToggleInfo?.classList.toggle('active', this.showInfo);
      this.btnToggleLyrics?.classList.toggle('active', this.showLyrics);
      this.btnToggleDisc?.classList.toggle('active', this.useDisc);
      this.btnToggleKaraoke?.classList.toggle('active', this.karaoke);
    }

    setPosition(pos) {
      if (['left', 'right', 'top', 'bottom'].indexOf(pos) < 0) return;
      this.position = pos;
      localStorage.setItem('cd-position', pos);
      this._applyState();
    }

    _isStacked() {
      if (!this.middleRow) return false;
      const fd = getComputedStyle(this.middleRow).flexDirection || 'row';
      return fd === 'column' || fd === 'column-reverse';
    }

    _migratePosition(stacked) {
      const next = stacked
        ? ({ left: 'top',  right: 'bottom' })[this.position]
        : ({ top:  'left', bottom: 'right'  })[this.position];
      if (!next) return;
      this.position = next;
      localStorage.setItem('cd-position', next);
    }

    _renderPosButtons(stacked) {
      const ico = (n) => (typeof window.icon === 'function' ? window.icon(n) : '');
      const set = (btn, pos, text, iconName, tip, iconFirst) => {
        if (!btn) return;
        btn.dataset.pos = pos;
        btn.dataset.tip = tip;
        const svg = ico(iconName);
        btn.innerHTML = iconFirst ? `${svg} ${text}` : `${text} ${svg}`;
      };
      if (stacked) {
        set(this.btnPosLeft,  'top',    T('上'), 'prev', T('CD 在上'), true);
        set(this.btnPosRight, 'bottom', T('下'), 'next', T('CD 在下'), false);
      } else {
        set(this.btnPosLeft,  'left',  T('左'), 'prev', T('左方位'), true);
        set(this.btnPosRight, 'right', T('右'), 'next', T('右方位'), false);
      }
    }

    _syncOrientation() {
      const stacked = this._isStacked();
      if (stacked === this._stacked) return;
      this._stacked = stacked;
      this._migratePosition(stacked);
      this._renderPosButtons(stacked);
      this._applyState();
    }

    _startOrientationWatch() {
      if (typeof ResizeObserver !== 'undefined' && this.view) {
        this._ro = new ResizeObserver(() => this._syncOrientation());
        this._ro.observe(this.view);
        return;
      }
      this._onWinResize = () => this._syncOrientation();
      window.addEventListener('resize', this._onWinResize);
    }

    toggleInfo() {
      this.showInfo = !this.showInfo;
      localStorage.setItem('cd-show-info', String(this.showInfo));
      this._applyState();
    }

    toggleLyrics() {
      this.showLyrics = !this.showLyrics;
      localStorage.setItem('cd-show-lyrics', String(this.showLyrics));
      this._applyState();
    }
    toggleDisc() {
      this.useDisc = !this.useDisc;
      localStorage.setItem('cd-use-disc', String(this.useDisc));
      this._applyState();
      this._updateCover();
    }

    async _loadCurrent() {
      const seq = ++_loadSeq;
      try {
        const track = unwrapTrackRes(await this._invokeSafe('playback.getCurrentTrack'));
        if (seq !== _loadSeq) return;
        if (track && track.path) {
          this.lastTrack = track;
          this._coverRetryCount = 0;
          if (this._coverRetryTimer) { clearTimeout(this._coverRetryTimer); this._coverRetryTimer = null; }
          var _dur = (typeof track.length === 'number' && track.length > 0) ? track.length : track.duration;
          if (typeof _dur === 'number' && _dur > 0) this.trackLength = _dur;
          this._updateCover();
          this._loadLyrics();
        } else {
          this._showEmpty();
        }
      } catch (e) {
      }
    }

    async _updateCover() {
      try {
        var isNcm = window.ncmNowPlaying && window.ncmNowPlaying.active && window.ncmNowPlaying.cover;
        if (isNcm) {
          var lc = window.ncmNowPlaying.cover;
          if (this.coverImg) {
            this.coverImg.onerror = () => this.coverImg.classList.remove('show');
            this.coverImg.src = lc;
            this.coverImg.classList.add('show');
          }
          if (this.discRotation && lc) {
            this.discRotation.style.backgroundImage = 'url("' + lc + '")';
            this.discRotation.classList.add('has-cover');
          }
          if (this.discLabel) this.discLabel.textContent = '';
          if (!window.__ncmCoverTs) this._pendingNcmCover = true;
          return;
        }
        this._pendingNcmCover = false;
        const track = unwrapTrackRes(await this._invokeSafe('playback.getCurrentTrack'));
        if (!track || !track.path || !this.coverImg) {
          if (this.coverImg) {
            this.coverImg.classList.remove('show');
            this.coverImg.src = '';
          }
          return;
        }
        var coverUrl = null;
        try {
          var _p = (typeof window.FPCurArtGet === 'function')
            ? window.FPCurArtGet('front', track && track.path)
            : fb.artwork.getCurrent('front');
          var _r = await _p;
          if (_r && _r.available && _r.dataUrl && /^data:image\//i.test(_r.dataUrl)) coverUrl = _r.dataUrl;
        } catch (e) {  }
        if (coverUrl) {
          this.coverImg.src = coverUrl;
          this.coverImg.classList.add('show');
          this._coverRetryCount = 0;
          if (this._coverRetryTimer) { clearTimeout(this._coverRetryTimer); this._coverRetryTimer = null; }
        } else {
          this.coverImg.classList.remove('show');
          this.coverImg.src = '';
          if (this.discRotation) {
            this.discRotation.style.backgroundImage = '';
            this.discRotation.classList.remove('has-cover');
            if (typeof window.removeDiscArcText === 'function') {
              window.removeDiscArcText(this.discRotation);
            }
          }
          if (this.discLabel) this.discLabel.textContent = '♫';
          this._scheduleCoverRetry();
          return;
        }
        var discUrl = null;
        var hasDedicatedDisc = false;
        if (this.useDisc) {
          try {
            var _dp = (typeof window.FPCurArtGet === 'function')
              ? window.FPCurArtGet('disc', track && track.path)
              : fb.artwork.getCurrent('disc');
            var _dr = await _dp;
            if (_dr && _dr.available && _dr.dataUrl && /^data:image\//i.test(_dr.dataUrl)) discUrl = _dr.dataUrl;
          } catch (e) {  }
          if (discUrl) hasDedicatedDisc = true;
        }
        discUrl = discUrl || coverUrl;
        if (!discUrl && window.ncmNowPlaying && window.ncmNowPlaying.active && window.ncmNowPlaying.cover) {
          discUrl = window.ncmNowPlaying.cover;
        }
        if (this.discRotation && discUrl) {
          this.discRotation.style.backgroundImage = `url(${discUrl})`;
          this.discRotation.style.backgroundSize = 'cover';
          this.discRotation.style.backgroundPosition = 'center';
          this.discRotation.classList.add('has-cover');
          if (!hasDedicatedDisc && typeof window.applyDiscArcText === 'function') {
            const dr = this.discRotation;
            requestAnimationFrame(function() { window.applyDiscArcText(dr); });
          } else if (typeof window.removeDiscArcText === 'function') {
            window.removeDiscArcText(this.discRotation);
          }
        }
        if (this.discLabel && this.title) {
          const t = this.title.textContent || '♫';
          this.discLabel.textContent = t.charAt(0).toUpperCase();
        }
      } catch (e) {
        if (this.coverImg) {
          this.coverImg.classList.remove('show');
          this.coverImg.src = '';
        }
      }
    }

    async _fetchArtworkCandidate(method, params, timeoutMs) {
      let timer = null;
      try {
        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs || 3000);
        });
        const res = await Promise.race([this._invokeSafe(method, params), timeoutPromise]);
        if (timer) { clearTimeout(timer); timer = null; }
        return this._extractDataUrl(res);
      } catch (e) {
        if (timer) clearTimeout(timer);
        return null;
      }
    }

    async _fetchArtwork(candidates) {
      for (const c of candidates) {
        const url = await this._fetchArtworkCandidate(c.method, c.params, c.timeout);
        if (url) return url;
      }
      return null;
    }

    _extractDataUrl(r) {
      if (!r) return null;
      if (typeof r === 'string') {
        if (r.startsWith('data:image')) return r;
        if (r.startsWith('fb2k://')) return null;
        return null;
      }
      if (typeof r === 'object') {
        const u = r.dataUrl || r.url || r.data || r.image;
        if (typeof u === 'string' && u.startsWith('data:image')) return u;
        if (r.available === false) return null;
      }
      return null;
    }

    _scheduleCoverRetry() {
      if (this._coverRetryTimer) { clearTimeout(this._coverRetryTimer); this._coverRetryTimer = null; }
      var delays = [1000, 2500, 5000, 10000];
      var idx = this._coverRetryCount || 0;
      if (idx >= delays.length) { this._coverRetryCount = 0; return; }
      this._coverRetryCount = idx + 1;
      this._coverRetryTimer = setTimeout(async () => {
        this._coverRetryTimer = null;
        try {
          const cur = unwrapTrackRes(await this._invokeSafe('playback.getCurrentTrack'));
          if (!cur || !cur.path) return;
          if (this.lastTrack && cur.path !== this.lastTrack.path) return;
          if (this.coverImg && this.coverImg.classList.contains('show') && this.coverImg.src) return;
          await this._updateCover();
        } catch (e) {  }
      }, delays[idx]);
    }

    _showEmpty() {
      if (this.coverImg) {
        this.coverImg.classList.remove('show');
        this.coverImg.src = '';
      }
      this._showNoLyrics();
    }

    async _loadLyrics(retry) {
      if (!this.lyricsContent) return;
      if (!retry) {
        this.lyrics = [];
        this.currentLine = -1;
        this._lyricsRetryCount = 0;
        if (this._lyricsRetryTimer) {
          clearTimeout(this._lyricsRetryTimer);
          this._lyricsRetryTimer = null;
        }
        this.lyricsContent.innerHTML = '<div class="lyric-line">' + T('♪ 加载歌词中…') + '</div>';
        this.lyricsContent.classList.remove('no-lyrics');
        this._renderGen = (this._renderGen || 0) + 1;
      }
      this._lyricsSeq = ++_loadSeq;
      const seq = this._lyricsSeq;
      try {
        var _curForCue = unwrapTrackRes(await this._invokeSafe('playback.getCurrentTrack'));
        var Loader = window.FPLyricsLoader;
        var result = null;
        if (Loader && Loader.isCueTrack(_curForCue)) {
          result = await Loader.loadCue(this._invokeSafe.bind(this), _curForCue);
        } else {
          result = await Loader.loadFull(this._invokeSafe.bind(this));
        }
        if (seq !== _loadSeq) return;

        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this._render(result.wordText || result.lrcText);
          this._lyricsRetryCount = 0;
        } else {
          this._showNoLyrics();
          if (!retry) this._scheduleLyricRetry();
        }
      } catch (e) {
        if (seq !== _loadSeq) return;
        this._showNoLyrics();
        if (!retry) this._scheduleLyricRetry();
      }
    }

    async _reloadLocalLyrics() {
      const seq = this._lyricsSeq;
      try {
        var Loader = window.FPLyricsLoader;
        if (!Loader) return false;
        var result = await Loader.reloadLocal(this._invokeSafe.bind(this));
        if (seq !== this._lyricsSeq) return false;
        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
          this._render(result.wordText || result.lrcText);
          return true;
        }
        return false;
      } catch (e) { return false; }
    }

    async _tryAutoFetchLyrics() {
      const seq = this._lyricsSeq;
      try {
        var Loader = window.FPLyricsLoader;
        if (!Loader) return false;
        var result = await Loader.tryAutoFetch(this._invokeSafe.bind(this));
        if (seq !== this._lyricsSeq) return false;
        if (result && result.lrcText) {
          this.synced = result.synced;
          this.source = result.source;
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
      var seq = this._lyricsSeq;
      this._lyricsRetryTimer = setTimeout(() => {
        this._lyricsRetryTimer = null;
        if (seq !== this._lyricsSeq) return;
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

    _render(text) {
      const offMatch = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(text);
      const offsetSec = offMatch ? parseInt(offMatch[1], 10) / 1000 : 0;
      const lines = text.split(/\r?\n/);
      this._plainText = !/\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text);
      if (this._plainText) {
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
        this._showNoLyrics();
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
        ? window.FPKaraoke.buildLinesAsync(this.lyrics, karaoke, escapeHtml, 'quot')
        : Promise.resolve(this.lyrics.map((l, i) => {
            const inner = window.FPKaraoke
              ? window.FPKaraoke.buildInner(l.text, l.words, karaoke, escapeHtml)
              : escapeHtml(l.text);
            return `<div class="lyric-line${l.paired ? ' ' + l.paired : ''}" data-index="${i}" data-time="${l.time}">${inner}</div>`;
          }).join(''));
      buildPromise.then((html) => {
        if (gen !== this._renderGen || this._destroyed) return;
        const meta = this._plainText
          ? '<div class="lyric-meta">' + T('♪ 纯文本歌词') + ' · ' + Tf('来源：{0}', this._sourceLabel(this.source)) + '</div>'
          : '';
        this.lyricsContent.innerHTML = (html || ('<div class="lyric-line">' + T('♪ 暂无歌词') + '</div>')) + meta;
        this.lyricsContent.classList.remove('no-lyrics');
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
      const total = this.trackLength || 0;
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
      const lines = this.lyricsContent.querySelectorAll('.lyric-line');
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
        const el = this.lyricsContent.querySelector(`.lyric-line[data-index="${active}"]`);
        if (!el) return;
        chars = el.querySelectorAll('.lyr-char');
        this._karChars = chars;
        this._karIdx = active;
      }
      const n = chars.length;
      if (!n) return;
      const start = cur.time;
      const next = this.lyrics[active + 1];
      const end = (next && typeof next.time === 'number' && next.time > start) ? next.time : (this.trackLength || start);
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
      (window.FPrismStorage || window.localStorage).setItem('lyrics-karaoke', String(this.karaoke));
      this._reapplyKaraoke();
      const btn = document.getElementById('cd-toggle-karaoke');
      if (btn) btn.classList.toggle('active', this.karaoke);
      const btn4 = document.getElementById('lyrics-toggle-karaoke');
      if (btn4) btn4.classList.toggle('active', this.karaoke);
    }

    _reapplyKaraoke() {
      if (!this.lyrics.length) return;
      const karaoke = this.karaoke && this.synced;
      const gen = (this._renderGen = (this._renderGen || 0) + 1);
      const buildPromise = (window.FPKaraoke && window.FPKaraoke.buildLinesAsync)
        ? window.FPKaraoke.buildLinesAsync(this.lyrics, karaoke, escapeHtml, 'quot')
        : Promise.resolve(this.lyrics.map((l, i) => {
            const inner = window.FPKaraoke
              ? window.FPKaraoke.buildInner(l.text, l.words, karaoke, escapeHtml)
              : escapeHtml(l.text);
            return `<div class="lyric-line${l.paired ? ' ' + l.paired : ''}" data-index="${i}" data-time="${l.time}">${inner}</div>`;
          }).join(''));
      buildPromise.then((html) => {
        if (gen !== this._renderGen || this._destroyed) return;
        this.lyricsContent.innerHTML = html;
        this.currentLine = -1;
        this._updateLine(this._lastTime != null ? this._lastTime : 0);
      });
    }

    _scrollToActive(active) {
      const el = this.lyricsContent.querySelector(`.lyric-line[data-index="${active}"]`);
      if (!el || !this.lyricsContent) return;
      const top = el.offsetTop - this.lyricsContent.clientHeight / 2 + el.offsetHeight / 2;
      this.lyricsContent.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }

    _showNoLyrics() {
      this._renderGen = (this._renderGen || 0) + 1;
      if (this.lyricsContent) {
        this.lyricsContent.innerHTML = '<div class="lyric-line">♪ ' + T('暂无歌词') + '</div>';
        this.lyricsContent.classList.add('no-lyrics');
      }
      this.lyrics = [];
      this.currentLine = -1;
    }

    _invoke(method, params) {
      if (!this.invoke) return Promise.reject(new Error('API 不可用'));
      return this.invoke(method, params);
    }
    _invokeSafe(method, params) {
      return this._invoke(method, params).catch(e => {
        return null;
      });
    }

    destroy() {
      this._destroyed = true;
      this._unsubscribers.forEach(fn => { try { fn(); } catch (e) {} });
      this._unsubscribers = [];
      if (this._lyricsRetryTimer) { clearTimeout(this._lyricsRetryTimer); this._lyricsRetryTimer = null; }
      if (this._coverRetryTimer) { clearTimeout(this._coverRetryTimer); this._coverRetryTimer = null; }
      if (this._uiAbort) { this._uiAbort.abort(); this._uiAbort = null; }
      if (this._ro) { this._ro.disconnect(); this._ro = null; }
      if (this._onWinResize) { window.removeEventListener('resize', this._onWinResize); this._onWinResize = null; }
      if (this._tickHandle) {
        clearInterval(this._tickHandle);
        this._tickHandle = null;
      }
      this._stopKaraokeRaf();
      if (this.view) this.view.removeAttribute('data-cd-state');
    }
  }

  async function loadLayout5() {
    if (_instance) return _instance;
    _instance = new LayoutCD();
    await _instance.init();
    return _instance;
  }
  function unloadLayout5() {
    if (_instance) {
      _instance.destroy();
      _instance = null;
      _initPromise = null;
    }
  }

  window.LayoutCD = LayoutCD;
  window.loadLayout5 = loadLayout5;
  window.unloadLayout5 = unloadLayout5;
})();
