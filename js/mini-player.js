/* mini-player.js — 迷你控制条逻辑，运行在独立 popup 窗口（profile: 'miniPlayer'），拥有自己的 fb 对象 */

(function() {
  'use strict';

  var fb = window.fb || window.fb2k;
  function invoke(m, p) { if (fb && fb.invoke) return fb.invoke(m, p); return Promise.resolve(); }
  function onEvent(ev, h) { if (fb && fb.on) return fb.on(ev, h); return function(){}; }
  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }

  var els = {};
  var playing = false;
  var _curDur = 0;
  var _seekDirty = false;
  var _pollStarted = false;

  function $(id) { return document.getElementById(id); }

  var THEME_CFG_FILE = 'foo_ui_webview2.dll_FPrism_XY.cfg';
  var OLD_THEME_CFG_FILE = 'foo_ui_webview2.dll_FPrism_WUI.cfg';
  var _cfgData = null;
  var _cfgLoaded = false;
  var _cfgTimer = null;
  var _cfgPath = '';
  var _cfgFlushing = false;
  var _cfgPending = false;

  function _ensureCfgPath() {
    if (_cfgPath) return Promise.resolve(_cfgPath);
    return invoke('misc.getProfilePath').then(function(r) {
      var profile = (r && (r.path || r.value || r.profilePath)) || '';
      profile = String(profile).replace(/[\\\/]+$/, '');
      _cfgPath = profile + '\\configuration\\' + THEME_CFG_FILE;
      return _cfgPath;
    }).catch(function() { return ''; });
  }

  function _ensureCfgLoaded() {
    return _ensureCfgPath().then(function(path) {
      if (!path) { _cfgData = {}; _cfgLoaded = true; return _cfgData; }
      if (_cfgLoaded) return _cfgData;
      function readObj(pth) {
        return invoke('file.read', { path: pth }).then(function(r) {
          var content = (r && typeof r === 'object') ? (r.content || '') : (typeof r === 'string' ? r : '');
          if (!content || !content.trim()) return null;
          try {
            var parsed = JSON.parse(content);
            return (parsed && typeof parsed === 'object') ? parsed : null;
          } catch (e) { return null; }
        }).catch(function() { return null; });
      }
      return readObj(path).then(function(obj) {
        if (obj) return obj;
        return readObj(path.replace(THEME_CFG_FILE, OLD_THEME_CFG_FILE));
      }).then(function(obj) {
        _cfgData = obj || {};
        _cfgLoaded = true;
        return _cfgData;
      });
    });
  }

  function _scheduleCfgFlush() {
    clearTimeout(_cfgTimer);
    _cfgTimer = setTimeout(_flushCfg, 300);
  }

  function _flushCfg() {
    _ensureCfgPath().then(function(path) {
      if (!path || !_cfgData) return;
      if (_cfgFlushing) { _cfgPending = true; return; }
      _cfgFlushing = true;
      _cfgPending = false;
      return invoke('file.read', { path: path }).then(function(r) {
        var content = (r && typeof r === 'object') ? (r.content || '') : (typeof r === 'string' ? r : '');
        if (content && content.trim()) {
          try {
            var parsed = JSON.parse(content);
            if (parsed && typeof parsed === 'object') {
              var own = _cfgData;
              _cfgData = parsed;
              var k;
              for (k in own) {
                if (Object.prototype.hasOwnProperty.call(own, k)) _cfgData[k] = own[k];
              }
            }
          } catch (e) {}
        }
        var out = JSON.stringify(_cfgData, null, 2);
        return invoke('file.write', { path: path, content: out });
      }).then(function() {
        _cfgFlushing = false;
        if (_cfgPending) { _cfgPending = false; _flushCfg(); }
      }).catch(function(e) {
        _cfgFlushing = false;
        if (_cfgPending) { _cfgPending = false; _flushCfg(); }
      });
    });
  }

  function cfgGetItem(key) {
    return (_cfgData && Object.prototype.hasOwnProperty.call(_cfgData, key)) ? _cfgData[key] : null;
  }

  function cfgSetItem(key, value) {
    var v = String(value);
    var changed = !_cfgData || !Object.prototype.hasOwnProperty.call(_cfgData, key) || _cfgData[key] !== v;
    _ensureCfgLoaded().then(function() {
      if (!Object.prototype.hasOwnProperty.call(_cfgData, key) || _cfgData[key] !== v) {
        _cfgData[key] = v;
        _scheduleCfgFlush();
      }
    }).catch(function() {});
    return changed;
  }

  function flushCfgNow() {
    clearTimeout(_cfgTimer);
    _flushCfg();
  }

  function fmt(t) {
    if (!isFinite(t) || t < 0 || t == null) return '0:00';
    t = Math.floor(t);
    var s = t % 60;
    var m = Math.floor(t / 60) % 60;
    var h = Math.floor(t / 3600);
    return h > 0 ? (h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0'))
                 : (m + ':' + String(s).padStart(2, '0'));
  }

  function setIcon(el, name) {
    if (el && window.icon) el.innerHTML = window.icon(name);
  }

  function setCover(dataUrl) {
    var img = els.coverImg, fbEl = els.coverFallback;
    var ok = dataUrl && /^data:image\//i.test(dataUrl);
    if (ok) {
      img.style.backgroundImage = 'url("' + dataUrl.replace(/"/g, '\\"') + '")';
      img.style.display = 'block';
      if (fbEl) fbEl.style.display = 'none';
    } else {
      img.style.backgroundImage = '';
      img.style.display = 'none';
      if (fbEl) fbEl.style.display = 'flex';
    }
  }

  function updatePlayBtn() {
    setIcon(els.play, playing ? 'pause' : 'play');
  }

  function updateMuteBtn(vol) {
    setIcon(els.mute, (vol == null || vol <= 0) ? 'mute' : 'vol');
  }

  function refreshState() {
    invoke('playback.getState').then(function(r) {
      if (r && typeof r.state !== 'undefined') {
        playing = (r.state === 'playing');
        updatePlayBtn();
      }
    }).catch(function(){});
  }

  function refreshTrack() {
    invoke('playback.getCurrentTrack').then(function(_res) {
      var tr = _res && _res.track !== undefined ? _res.track : _res;
      if (tr && tr.title) {
        els.title.textContent = tr.title;
        var meta = [];
        if (tr.artist) meta.push(tr.artist);
        if (tr.album) meta.push(tr.album);
        els.artist.textContent = meta.join(' · ') || '—';
      } else {
        els.title.textContent = T('未在播放');
        els.artist.textContent = '—';
      }
    }).catch(function(){});
    invoke('artwork.getCurrent', { type: 'front' }).then(function(r) {
      setCover(r && r.available ? r.dataUrl : null);
    }).catch(function(){ setCover(null); });
  }

  function refreshVol() {
    invoke('playback.getVolume').then(function(r) {
      if (r && typeof r.volume !== 'undefined') updateMuteBtn(r.volume);
    }).catch(function(){});
  }

  function startPoll() {
    if (_pollStarted) return;
    _pollStarted = true;
    // 进度用 playback:time 事件推送（不带 path），不轮询 getPosition——后者携带 UNC 路径会触发宿主 NAS 共享探测
    function render(pos, dur, instant) {
      if (dur > 0) _curDur = dur;
      if (_seekDirty) return;
      var de = document.documentElement;
      if (instant) {
        de.classList.add('progress-instant');
        setTimeout(function() { de.classList.remove('progress-instant'); }, 60);
      }
      els.cur.textContent = fmt(pos);
      if (dur > 0) els.dur.textContent = fmt(dur);
      var pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
      els.progFill.style.width = pct + '%';
      els.progThumb.style.left = pct + '%';
    }
    onEvent('playback:time', function(d) {
      if (d && d.position != null) render(d.position, _curDur);
    });
    // 定位（拖动进度条/跳转）后立即反映，不等下一次 time 事件
    onEvent('playback:seeked', function(d) {
      if (d && d.position != null) render(d.position, _curDur, true);
    });
    onEvent('playback:stopped', function() {
      _curDur = 0;
      render(0, 0, true);
    });
    onEvent('playback:trackChanged', function() {
      // 事件载荷不含 duration，切歌时按需查询一次
      invoke('playback.getPosition').then(function(p) {
        if (!p) return;
        if (p.duration > 0) _curDur = p.duration;
        if (p.position != null) render(p.position, _curDur);
      }).catch(function(){});
    });
    // 启动时（含暂停中/重启恢复）先渲染一次当前位置与时长
    invoke('playback.getPosition').then(function(p) {
      if (!p) return;
      if (p.duration > 0) _curDur = p.duration;
      if (p.position != null) render(p.position, _curDur);
    }).catch(function(){});
  }

  function bind() {
    els.prev.addEventListener('click', function(){ invoke('playback.previous').catch(function(){}); });
    els.next.addEventListener('click', function(){ invoke('playback.next').catch(function(){}); });
    els.play.addEventListener('click', function() {
      invoke('playback.playOrPause').then(function(r) {
        if (r && typeof r.isPlaying !== 'undefined') { playing = !!r.isPlaying; updatePlayBtn(); }
        else refreshState();
      }).catch(function(){ refreshState(); });
    });
    els.mute.addEventListener('click', function() {
      invoke('playback.toggleMute').catch(function(){});
      refreshVol();
    });
    els.show.addEventListener('click', function() {
      invoke('window.focus', { windowId: 'main' }).catch(function(){});
    });
    els.close.addEventListener('click', function() {
      invoke('window.getBounds').then(function(r) {
        if (r) {
          var b = {};
          if (isFinite(r.x)) b.x = Math.round(r.x);
          if (isFinite(r.y)) b.y = Math.round(r.y);
          if (isFinite(r.width)) b.width = Math.round(r.width);
          if (isFinite(r.height)) b.height = Math.round(r.height);
          writeBounds(b);
        }
        flushCfgNow();
        invoke('window.close').catch(function(){});
      }).catch(function() { flushCfgNow(); invoke('window.close').catch(function(){}); });
    });

    var prog = els.prog;
    prog.addEventListener('mousedown', function(e) {
      if (_curDur <= 0) return;
      _seekDirty = true;
      document.documentElement.classList.add('progress-instant');
      seek(e);
      function move(ce) { seek(ce); }
      function up() {
        _seekDirty = false;
        document.documentElement.classList.remove('progress-instant');
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      }
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    function seek(e) {
      var rect = prog.getBoundingClientRect();
      var pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      els.progFill.style.width = (pct * 100) + '%';
      els.progThumb.style.left = (pct * 100) + '%';
      els.cur.textContent = fmt(pct * _curDur);
      invoke('playback.setPosition', { position: pct * _curDur }).catch(function(){});
    }

    function applyDragRegions() {
      var root = els.root;
      var ctrls = els.controls;
      if (!root || !ctrls) return;
      var r = root.getBoundingClientRect();
      var c = ctrls.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var regions = [];
      if (c.top > r.top + 2) regions.push({ x: 0, y: 0, width: r.width, height: c.top - r.top });
      var bottomTop = c.bottom - r.top;
      var bottomH = r.height - (c.bottom - r.top);
      if (bottomH > 2) regions.push({ x: 0, y: bottomTop, width: r.width, height: bottomH });
      var rightW = r.right - c.right;
      if (rightW > 2) regions.push({ x: c.right - r.left, y: c.top - r.top, width: rightW, height: c.bottom - c.top });
      var leftW = c.left - r.left;
      if (leftW > 2) regions.push({ x: 0, y: c.top - r.top, width: leftW, height: c.bottom - c.top });
      invoke('window.setDragRegions', { regions: regions }).catch(function(){});
    }
    applyDragRegions();
    window._mpApplyDrag = applyDragRegions;

    var dragEls = document.querySelectorAll('.mp-drag');
    for (var i = 0; i < dragEls.length; i++) {
      dragEls[i].addEventListener('mousedown', function(e) {
        if (e.button !== 0) return;
        if (e.target.closest && e.target.closest('#mp-prog')) return;
        e.preventDefault();
        invoke('window.startDrag').catch(function(){});
      });
    }

    els.resizeHandle.addEventListener('mousedown', function(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      invoke('window.startResize', { edge: 'bottom-right' }).catch(function(){});
    });
  }

  function bindEvents() {
    onEvent('playback:stateChanged', function(d) {
      if (d && typeof d.state !== 'undefined') {
        playing = (d.state === 'playing');
        updatePlayBtn();
      }
    });
    onEvent('playback:trackChanged', function() { refreshTrack(); });
    onEvent('metadb:changed', function() {
      invoke('artwork.getCurrent', { type: 'front' }).then(function(r) {
        if (r && r.available && r.dataUrl) setCover(r.dataUrl);
      }).catch(function() {});
    });
    onEvent('playback:volumeChanged', function(d) {
      if (d && typeof d.volume !== 'undefined') updateMuteBtn(d.volume);
    });

    // 迷你窗存在时，托盘点击由这里负责（主窗口最小化后页面会被挂起，它自己的处理代码不一定能跑）
    // 主窗口已最小化 → 还原并提到前台
    function mainMinimized() {
      return invoke('window.getAllWindows').then(function(r) {
        var list = (r && (r.items || r.windows)) || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i].windowId === 'main' || list[i].isMain) {
            var lc = list[i].shell && list[i].shell.lifecycle;
            return !!(lc && lc.minimized);
          }
        }
        return false;
      });
    }
    function focusMain() { return invoke('window.focus', { windowId: 'main' }).catch(function() {}); }
    function stampRestore() {
      return invoke('misc.getProfilePath').then(function(r) {
        var prof = String((r && (r.path || r.value || r.profilePath)) || '').replace(/[\\\/]+$/, '');
        if (!prof) return;
        return invoke('file.write', { path: prof + '\\wsh-data\\tray-restore.ts', content: String(Date.now()) });
      }).catch(function() {});
    }
    function restoreMain() {
      return stampRestore().then(function() {
        return invoke('window.restore', { windowId: 'main' }).then(focusMain).catch(focusMain);
      });
    }
    onEvent('tray:click', function(d) {
      var b = d && d.button;
      if (b !== undefined && b !== null && b !== 0 && b !== 'left') return;
      // 只负责“主窗口已最小化 → 还原”；“不最小化时点托盘 → 最小化”由主窗口页面自己做（对别的窗口发最小化命令不一定生效）
      mainMinimized().then(function(min) { if (min) restoreMain(); }).catch(focusMain);
    });
    onEvent('tray:menuItemClicked', function(d) {
      var id = d && d.id;
      if (id === 'tray_show') {
        mainMinimized().then(function(min) { if (min) restoreMain(); else focusMain(); }).catch(focusMain);
      }
    });
  }

  function bindKeyboard() {
    document.addEventListener('keydown', function(e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      var code = e.code;
      if (code === 'ArrowLeft') {
        e.preventDefault();
        invoke('playback.previous').catch(function(){});
      } else if (code === 'ArrowRight') {
        e.preventDefault();
        invoke('playback.next').catch(function(){});
      } else if (code === 'ArrowUp' || code === 'ArrowDown') {
        e.preventDefault();
        var dir = code === 'ArrowUp' ? 1 : -1;
        invoke('playback.getVolume').then(function(r) {
          var api = r && typeof r.volume !== 'undefined' ? Math.round(r.volume) : 0;
          var slider = Math.round(Math.sqrt(Math.min(100, api) / 100) * 100);
          slider = Math.max(0, Math.min(100, slider + dir * 2));
          var newApi = Math.round(Math.pow(slider / 100, 2) * 100);
          invoke('playback.setVolume', { volume: newApi }).catch(function(){});
          updateMuteBtn(newApi);
        }).catch(function(){});
      }
    });
  }

  function readBounds() {
    try { return JSON.parse(cfgGetItem('fb2k_mini_bounds')) || null; }
    catch (e) { return null; }
  }
  function writeBounds(b) {
    if (!b) return;
    try { cfgSetItem('fb2k_mini_bounds', JSON.stringify(b)); } catch (e) {}
  }

  function restoreBounds() {
    _ensureCfgLoaded().then(function() {
      var b = readBounds();
      if (!b) return;
      var p = {};
      if (isFinite(b.x)) p.x = Math.round(b.x);
      if (isFinite(b.y)) p.y = Math.round(b.y);
      if (isFinite(b.width) && b.width > 0) p.width = Math.round(b.width);
      if (isFinite(b.height) && b.height > 0) p.height = Math.round(b.height);
      invoke('window.setBounds', p).catch(function() {});
    }).catch(function() {});
  }

  var _saveTimer = null;
  function scheduleSave() {
    if (_saveTimer) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(function() {
      _saveTimer = null;
      invoke('window.getBounds').then(function(r) {
        if (!r) return;
        var b = {};
        if (isFinite(r.x)) b.x = Math.round(r.x);
        if (isFinite(r.y)) b.y = Math.round(r.y);
        if (isFinite(r.width)) b.width = Math.round(r.width);
        if (isFinite(r.height)) b.height = Math.round(r.height);
        writeBounds(b);
      }).catch(function() {});
    }, 800);
  }
  function saveBoundsOnChange() {
    onEvent('window:stateChanged', function() { scheduleSave(); });
    document.addEventListener('beforeunload', function() { scheduleSave(); });
  }

  function applyTheme(forceTheme) {
    var theme = forceTheme || localStorage.getItem('fb2k_theme') || 'dark';
    if (theme !== 'light' && theme !== 'light1' && theme !== 'light2' && theme !== 'light3' &&
        theme !== 'light4' && theme !== 'dark1' && theme !== 'dark2' && theme !== 'dark3' &&
        theme !== 'dark4') theme = 'dark';
    document.documentElement.setAttribute('data-theme', theme);
    applyAccent(forceTheme);
  }

  function loadThemeFromCfg() {
    _ensureCfgLoaded().then(function() {
      var t = cfgGetItem('fb2k_theme');
      if (t) {
        try { localStorage.setItem('fb2k_theme', t); } catch (e) {}
        applyTheme(t);
      }
    }).catch(function() {});
  }

  function loadScaleFromCfg() {
    if (!window.UiScale) return;
    _ensureCfgLoaded().then(function() {
      window.UiScale.init({
        getPercent: function() { return cfgGetItem('fb2k_ui_scale'); }
      });
    }).catch(function() {});
  }

  function applyAccent(forceTheme) {
    var root = document.documentElement;
    var blend = document.getElementById('mp-blend');
    var raw = null, hex = null;
    try {
      raw = localStorage.getItem('fb2k_accent_hue');
      hex = localStorage.getItem('fb2k_accent_hex');
    } catch (e) {}
    var theme = forceTheme || document.documentElement.getAttribute('data-theme') || 'dark';
    var isLight = theme === 'light' || theme === 'light1' || theme === 'light2' || theme === 'light3' || theme === 'light4';

    // 自选：直接用用户选的颜色
    if (/^#[0-9a-f]{6}$/i.test(hex || '')) {
      root.style.setProperty('--mp-accent', hex);
      root.style.setProperty('--mp-accent2', 'color-mix(in srgb, ' + hex + ' 75%, #fff)');
      if (blend) {
        blend.style.background = hex;
        blend.style.opacity = isLight ? '0.18' : '0.25';
      }
      return;
    }
    // 默认：回到 CSS 里主题自带的颜色
    if (raw === null || raw === '' || isNaN(parseFloat(raw))) {
      root.style.removeProperty('--mp-accent');
      root.style.removeProperty('--mp-accent2');
      if (blend) { blend.style.opacity = '0'; }
      return;
    }
    // 自动：封面色相
    var h = Math.round(parseFloat(raw));
    var light = isLight ? '40%' : '55%';
    root.style.setProperty('--mp-accent', 'hsl(' + h + ', 80%, ' + light + ')');
    root.style.setProperty('--mp-accent2', 'hsl(' + h + ', 70%, ' + (isLight ? '58%' : '65%') + ')');
    if (blend) {
      blend.style.background = 'hsl(' + h + ', 60%, 50%)';
      blend.style.opacity = isLight ? '0.18' : '0.25';
    }
  }

  function loadLangFromCfg() {
    if (!window.FPrismI18n) return;
    _ensureCfgLoaded().then(function() {
      var v = cfgGetItem('fb2k_lang');
      if (v) {
        try { localStorage.setItem('fb2k_lang', v); } catch (e) {}
        window.FPrismI18n.setMode(v, false);
      }
    }).catch(function() {});
  }

  function init() {
    els = {
      root: $('mp-root'),
      controls: $('mp-controls'),
      resizeHandle: $('mp-resize'),
      coverImg: $('mp-cover-img'),
      coverFallback: $('mp-cover-fallback'),
      title: $('mp-title'),
      artist: $('mp-artist'),
      cur: $('mp-cur'),
      dur: $('mp-dur'),
      prog: $('mp-prog'),
      progFill: $('mp-prog-fill'),
      progThumb: $('mp-prog-thumb'),
      play: $('mp-play'),
      prev: $('mp-prev'),
      next: $('mp-next'),
      mute: $('mp-mute'),
      show: $('mp-show'),
      close: $('mp-close'),
    };
    setIcon(els.show, 'home');
    setIcon(els.prev, 'prev');
    setIcon(els.next, 'next');
    setIcon(els.play, 'play');
    setIcon(els.mute, 'vol');
    setIcon(els.close, 'close');

    applyTheme();
    loadThemeFromCfg();
    loadScaleFromCfg();
    loadLangFromCfg();
    window.addEventListener('storage', function(e) {
      if (e.key === 'fb2k_theme') applyTheme();
      if (e.key === 'fb2k_accent_hue' || e.key === 'fb2k_accent_hex') applyAccent();
      if (e.key === 'fb2k_ui_scale' && window.UiScale) window.UiScale.apply(e.newValue);
      if (e.key === 'fb2k_lang' && window.FPrismI18n) {
        window.FPrismI18n.setMode(e.newValue, false);
        refreshTrack();
      }
    });

    document.addEventListener('contextmenu', function(e) { e.preventDefault(); }, true);
    document.addEventListener('mousedown', function(e) {
      if (e.button === 2) e.preventDefault();
    }, true);

    bind();
    bindEvents();
    bindKeyboard();
    refreshState();
    refreshTrack();
    refreshVol();
    startPoll();

    restoreBounds();
    saveBoundsOnChange();

    setTimeout(function() {
      if (typeof window._mpApplyDrag === 'function') window._mpApplyDrag();
    }, 300);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
