/**
 * app.js - foo_ui_webview2 Theme 主应用逻辑（双栏版）
 * 标题栏 / 控制栏自由切换
 */

(function() {
  'use strict';

  const fb = window.fb || window.fb2k;
  var _lastMutAt = 0;   // 主题最近一次改动列表 / 执行菜单命令的时间，用来分辨“曲目是主题加的”还是“外部（资源管理器双击等）加的”
  function invoke(m, p) {
    if (/^playlist\.(?!get|find|is|has|query|list)|^(discovery\.executeMainMenuCommand|menu\.runMainMenuCommand)$/.test(m)) _lastMutAt = Date.now();
    if (fb && fb.invoke) return fb.invoke(m, p || {});
    return Promise.reject(new Error('API 不可用'));
  }
  function onEvent(event, handler) {
    if (fb && fb.on) return fb.on(event, handler);
    return function() {};
  }

  // 专辑缓存键在 JS 里算 CRC32（同 eole 的 $crc32(%album artist%##%album%)），避免逐专辑跑 titleformat（按路径求值会逐曲打开文件）
  var _crcTab = null;
  function _crc32u(str) {
    if (!_crcTab) {
      _crcTab = [];
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        _crcTab[n] = c >>> 0;
      }
    }
    var s = String(str || '');
    if (window.TextEncoder) {
      var bytes = new TextEncoder().encode(s);
      var crc = 0xFFFFFFFF;
      for (var i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ _crcTab[(crc ^ bytes[i]) & 0xFF];
      return (crc ^ 0xFFFFFFFF) >>> 0;
    }
    var crc2 = 0xFFFFFFFF;
    for (var j = 0; j < s.length; j++) {
      crc2 = (crc2 >>> 8) ^ _crcTab[(crc2 ^ (s.charCodeAt(j) & 0xFF)) & 0xFF];
    }
    return (crc2 ^ 0xFFFFFFFF) >>> 0;
  }

  function plListFrom(r) {
    if (Array.isArray(r)) return r;
    if (r && Array.isArray(r.playlists)) return r.playlists;
    return [];
  }

  function jitTrackId(url) {
    var s = String(url || '');
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return 'u' + (h >>> 0).toString(36) + '_' + s.length.toString(36);
  }

  function trackFromRes(r) {
    if (!r) return null;
    if (r.track !== undefined) return r.track || null;
    return (r.path || r.handle || r.absolutePath || r.title) ? r : null;
  }
  window.FPTrackFromRes = trackFromRes;

  if (fb && fb.file && fb.file.readBinary) {
    var _origReadBinary = fb.file.readBinary;
    fb.file.readBinary = function(path) {
      return _origReadBinary(path).catch(function(err) {
        if (err && (err.message === 'Request timeout' || err.message.indexOf('timeout') >= 0)) {
          throw err;
        }

        return invoke('file.read', { path: path, encoding: 'binary' }).then(function(response) {
          var content = response && response.content ? response.content : response;
          if (typeof content !== 'string') {
            throw new TypeError('file.read 未返回 base64 内容: ' + JSON.stringify(response));
          }
          var binaryStr = atob(content);
          var bytes = new Uint8Array(binaryStr.length);
          for (var i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);
          return bytes;
        });
      });
    };
  }

  var THEME_CFG_FILE = 'foo_ui_webview2.dll_FPrism_XY.cfg';
  var OLD_THEME_CFG_FILE = 'foo_ui_webview2.dll_FPrism_WUI.cfg'; // 原版主题的配置文件，仅在新文件不存在时读取一次作为初始值

  function SettingsStorage() {
    this._data = {};
    this._loaded = false;
    this._path = '';
    this._timer = null;
    this._flushing = false;
    this._pendingFlush = false;
    var self = this;
    this._ready = invoke('misc.getProfilePath')
      .then(function(r) {
        var profile = (r && (r.path || r.value || r.profilePath)) || '';
        profile = String(profile).replace(/[\\\/]+$/, '');
        self._path = profile + '\\configuration\\' + THEME_CFG_FILE;
        return self._loadFromFile();
      })
      .catch(function() { self._loaded = true; });
    if (typeof window !== 'undefined') {
      var doFlush = function() { self.flushNow(); };
      window.addEventListener('pagehide', doFlush);
      window.addEventListener('beforeunload', doFlush);
    }
  }

  SettingsStorage.prototype.getItem = function(key) {
    return Object.prototype.hasOwnProperty.call(this._data, key) ? this._data[key] : null;
  };

  SettingsStorage.prototype.setItem = function(key, value) {
    var v = String(value);
    if (key === 'fb2k_accent_hue') {
      try { window.localStorage.setItem(key, v); } catch (e) {}
      return;
    }
    var changed = !Object.prototype.hasOwnProperty.call(this._data, key) || this._data[key] !== v;
    if (changed) {
      this._data[key] = v;
      this._scheduleFlush();
    }
    if (key === 'fb2k_theme' || key === 'fb2k_ui_scale' || key === 'fb2k_lang') {
      try { window.localStorage.setItem(key, v); } catch (e) {}
    }
  };

  SettingsStorage.prototype.removeItem = function(key) {
    if (key === 'fb2k_accent_hue') {
      try { window.localStorage.removeItem(key); } catch (e) {}
      return;
    }
    if (Object.prototype.hasOwnProperty.call(this._data, key)) {
      delete this._data[key];
      this._scheduleFlush();
      if (key === 'fb2k_theme' || key === 'fb2k_ui_scale' || key === 'fb2k_lang') {
        try { window.localStorage.removeItem(key); } catch (e) {}
      }
    }
  };

  SettingsStorage.prototype.clear = function() {
    this._data = {};
    this._scheduleFlush();
  };

  SettingsStorage.prototype.key = function(i) {
    var keys = Object.keys(this._data);
    return (i >= 0 && i < keys.length) ? keys[i] : null;
  };

  Object.defineProperty(SettingsStorage.prototype, 'length', {
    get: function() { return Object.keys(this._data).length; }
  });

  SettingsStorage.prototype.ready = function() {
    return this._ready;
  };

  SettingsStorage.prototype._loadFromFile = function() {
    var self = this;
    function readObj(path) {
      return invoke('file.read', { path: path }).then(function(r) {
        var content = (r && typeof r === 'object') ? (r.content || '') : (typeof r === 'string' ? r : '');
        if (!content || !content.trim()) return null;
        try {
          var parsed = JSON.parse(content);
          return (parsed && typeof parsed === 'object') ? parsed : null;
        } catch (e) { return null; }
      }).catch(function() { return null; });
    }
    return readObj(this._path)
      .then(function(obj) {
        if (obj) return obj;
        // 新配置文件还不存在：从原版主题的配置文件取一份初始值（之后只写新文件）
        var oldPath = self._path.replace(THEME_CFG_FILE, OLD_THEME_CFG_FILE);
        return readObj(oldPath).then(function(old) {
          if (old) self._scheduleFlush();
          return old;
        });
      })
      .then(function(obj) {
        self._data = obj || {};
        if (Object.prototype.hasOwnProperty.call(self._data, 'fb2k_accent_hue')) {
          delete self._data['fb2k_accent_hue'];
          self._scheduleFlush();
        }
        self._loaded = true;
        if (!Object.keys(self._data).length) {
          self._migrateFromNative();
        }
        self._broadcastThemeKeys();
        return self._data;
      });
  };

  SettingsStorage.prototype._broadcastThemeKeys = function() {
    var self = this;
    try {
      if (this._data.fb2k_theme) window.localStorage.setItem('fb2k_theme', this._data.fb2k_theme);
      if (this._data.fb2k_ui_scale) window.localStorage.setItem('fb2k_ui_scale', this._data.fb2k_ui_scale);
      if (this._data.fb2k_lang) window.localStorage.setItem('fb2k_lang', this._data.fb2k_lang);
    } catch (e) {}
  };

  SettingsStorage.prototype._migrateFromNative = function() {
    try {
      var native = window.localStorage;
      var changed = false;
      var key;
      for (var i = 0; i < native.length; i++) {
        key = native.key(i);
        if (key && key !== 'fb2k_accent_hue' && (
              String(key).indexOf('fb2k_') === 0 ||
              String(key).indexOf('cd-') === 0 ||
              String(key).indexOf('lyrics-') === 0 ||
              String(key).indexOf('bio_') === 0
            ) &&
            !Object.prototype.hasOwnProperty.call(this._data, key)) {
          this._data[key] = native.getItem(key);
          changed = true;
        }
      }
      if (changed) this._scheduleFlush();
    } catch (e) {
    }
  };

  SettingsStorage.prototype._scheduleFlush = function() {
    var self = this;
    clearTimeout(this._timer);
    this._timer = setTimeout(function() { self._flush(); }, 300);
  };

  SettingsStorage.prototype._flush = function() {
    var self = this;
    if (!this._path) return;
    if (this._flushing) {
      this._pendingFlush = true;
      return;
    }
    this._flushing = true;
    this._pendingFlush = false;
    invoke('file.write', { path: self._path, content: JSON.stringify(self._data, null, 2) })
      .catch(function(e) {
      })
      .then(function() {
        self._flushing = false;
        if (self._pendingFlush) {
          self._pendingFlush = false;
          self._flush();
        }
      });
  };

  SettingsStorage.prototype.flushNow = function() {
    clearTimeout(this._timer);
    this._flush();
  };

  var localStorage = new SettingsStorage();
  window.FPrismStorage = localStorage;

  const $ = (s, p) => (p || document).querySelector(s);
  const $$ = (s, p) => Array.from((p || document).querySelectorAll(s));

  function fmtTime(s) {
    if (!s || isNaN(s)) return '0:00';
    return `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, '0')}`;
  }

  // 分组汇总时长：不到 1 小时 m:ss；1 小时以上 h:mm:ss；满 24 小时再拆出“天”
  function fmtTimeLong(s) {
    if (!s || isNaN(s)) return '0:00';
    s = Math.floor(s);
    var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
    var p2 = function(n) { return String(n).padStart(2, '0'); };
    if (d > 0) return Tf('{0} 天', d) + ' ' + h + ':' + p2(m) + ':' + p2(ss);
    if (h > 0) return h + ':' + p2(m) + ':' + p2(ss);
    return m + ':' + p2(ss);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function winCmp(a, b) {
    a = String(a == null ? '' : a);
    b = String(b == null ? '' : b);
    function typeOf(c) {
      var code = c.charCodeAt(0);
      if (c >= '0' && c <= '9') return 1;
      if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) return 2;
      if (code >= 0x4E00 && code <= 0x9FFF) return 3;
      if ((code >= 0x3040 && code <= 0x30FF) || (code >= 0xAC00 && code <= 0xD7AF)) return 4;
      return 0;
    }
    var i = 0, j = 0;
    while (i < a.length && j < b.length) {
      var ca = a.charAt(i), cb = b.charAt(j);
      if (ca >= '0' && ca <= '9' && cb >= '0' && cb <= '9') {
        var na = '', nb = '';
        while (i < a.length && a.charAt(i) >= '0' && a.charAt(i) <= '9') na += a.charAt(i++);
        while (j < b.length && b.charAt(j) >= '0' && b.charAt(j) <= '9') nb += b.charAt(j++);
        var diff = parseInt(na, 10) - parseInt(nb, 10);
        if (diff !== 0) return diff;
        continue;
      }
      var ta = typeOf(ca), tb = typeOf(cb);
      if (ta !== tb) return ta - tb;
      if (ta === 2) {
        var la = ca.toLowerCase(), lb = cb.toLowerCase();
        if (la !== lb) return la < lb ? -1 : 1;
      } else if (ta === 3) {
        var c = ca.localeCompare(cb, 'zh-CN');
        if (c !== 0) return c;
      } else {
        if (ca !== cb) return ca < cb ? -1 : 1;
      }
      i++; j++;
    }
    return a.length - b.length;
  }

  // 首字索引取第一个有效字符（跳过开头空格/引号/括号），数字/汉字/假名/谚文原样，拉丁统一大写以合并 a 与 A
  function _firstKey(name) {
    var s = String(name == null ? '' : name).trim();
    var k = 0;
    while (k < s.length && !/[0-9A-Za-z\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/.test(s.charAt(k))) k++;
    var ch = s.charAt(k) || '#';
    if (ch >= 'a' && ch <= 'z') return ch.toUpperCase();
    return ch;
  }

  function toast(msg, type, dur) {
    let c = $('#toastContainer');
    if (!c) { c = document.createElement('div'); c.id = 'toastContainer'; document.body.appendChild(c); }
    const t = document.createElement('div');
    t.className = `toast toast-${type || 'info'}`;
    t.textContent = T(msg);
    // 提示放在顶栏，窗口控制按钮左侧，同一时间只显示一条；从按钮处向左滑出，再向左滑走
    var _rx = 140, _top = 0, _h = 0;
    ['#tb-win-controls', '#tb-win-controls-cb'].forEach(function (s) {
      var w = $(s);
      if (!w) return;
      var r = w.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { _rx = Math.max(12, Math.round(window.innerWidth - r.left)); _top = Math.round(r.top); _h = Math.round(r.height); }
    });
    c.style.right = _rx + 'px';
    c.style.top = _top + 'px';
    c.style.height = (_h || 32) + 'px';
    t.title = t.textContent;
    c.querySelectorAll('.toast').forEach(function (o) { clearTimeout(o._tm); o.remove(); });
    c.appendChild(t);
    t._tm = setTimeout(() => { t.classList.add('toast-leave'); setTimeout(() => t.remove(), 400); }, (dur || 3000) * 2);
    return t;
  }
  window.toast = toast;

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }
  function Tf(zh, a, b, c) { return (window.FPrismI18n && window.FPrismI18n.tf) ? window.FPrismI18n.tf(zh, a, b, c) : zh; }
  function i18nApply(el) { if (window.FPrismI18n && window.FPrismI18n.apply && el) window.FPrismI18n.apply(el); }

  function fpDialog(opts) {
    return new Promise(function (resolve) {
      const mask = document.createElement('div');
      mask.className = 'fp-dialog-mask';
      const box = document.createElement('div');
      box.className = 'fp-dialog';
      if (opts.message) {
        const msg = document.createElement('div');
        msg.className = 'fp-dialog-msg';
        msg.textContent = opts.message;
        box.appendChild(msg);
      }
      let input = null;
      if (opts.input) {
        input = document.createElement('input');
        input.className = 'fp-dialog-input';
        input.type = 'text';
        input.value = opts.value == null ? '' : String(opts.value);
        box.appendChild(input);
      }
      const actions = document.createElement('div');
      actions.className = 'fp-dialog-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'fp-dialog-btn';
      cancelBtn.textContent = T('取消');
      const okBtn = document.createElement('button');
      okBtn.className = 'fp-dialog-btn primary';
      okBtn.textContent = T('确定');
      actions.appendChild(cancelBtn);
      actions.appendChild(okBtn);
      box.appendChild(actions);
      mask.appendChild(box);
      document.body.appendChild(mask);

      const okValue = function () { return opts.input ? input.value : true; };
      const cancelValue = function () { return opts.input ? null : false; };
      let closed = false;
      function close(val) {
        if (closed) return;
        closed = true;
        mask.removeEventListener('keydown', onKey);
        if (mask.parentNode) mask.parentNode.removeChild(mask);
        resolve(val);
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(cancelValue()); }
        else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(okValue()); }
        else { e.stopPropagation(); }
      }
      mask.addEventListener('keydown', onKey);
      mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(cancelValue()); });
      cancelBtn.addEventListener('click', function () { close(cancelValue()); });
      okBtn.addEventListener('click', function () { close(okValue()); });

      if (input) { input.focus(); input.select(); } else { okBtn.focus(); }
    });
  }
  function fpConfirm(message) { return fpDialog({ message: message }); }
  function fpPrompt(message, value) { return fpDialog({ message: message, input: true, value: value }); }

  function removeDiscArcText(el) {
    const canvas = el && el.querySelector('.disc-arc-text');
    if (canvas) canvas.remove();
  }

  function applyDiscArcText(el) {
    if (!el) return;
    removeDiscArcText(el);

    const rect = el.getBoundingClientRect();
    const size = rect.width;
    if (size <= 0 || isNaN(size)) {
      requestAnimationFrame(function() { applyDiscArcText(el); });
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.className = 'disc-arc-text';
    canvas.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:2;display:block;';
    el.appendChild(canvas);

    const dpr = window.devicePixelRatio || 1;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const cx = size / 2;
    const cy = size / 2;
    const radius = size / 2;

    const text = 'HQ RECORDINGS \u2022 \u2117 & \u00A9 2026 \u2022 ALL RIGHTS RESERVED \u2022 MADE IN CHINA \u2022 HQCD-001 \u2022 IFPI L123 \u2022 IFPI 4567 \u2022 WWW.HENANZHENGS.COM \u2022 CAT# HQCD-001 \u2022 BARCODE: 8 2210888 \u2022 Foobar2000 \u2022 ';
    const fontSize = Math.max(3.5, radius * 0.044);
    const textRadius = radius * 0.96;

    ctx.font = Math.floor(fontSize) + 'px Arial';
    ctx.fillStyle = 'rgba(80, 80, 80, 0.78)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const charWidth = fontSize * 0.48;
    const charArc = charWidth / textRadius;

    const angleStart = -200 * Math.PI / 180;
    const angleEnd = 20 * Math.PI / 180;
    const totalAngle = angleEnd - angleStart;

    const totalTextArc = text.length * charArc;
    let displayText = text;
    if (totalTextArc > totalAngle) {
      const endIdx = Math.floor(totalAngle / charArc);
      displayText = text.substring(0, endIdx);
    }
    const finalTotalArc = displayText.length * charArc;
    let curAngle = angleStart + (totalAngle - finalTotalArc) / 2;

    ctx.save();
    for (let i = 0; i < displayText.length; i++) {
      if (curAngle > angleEnd) break;
      const ch = displayText[i];
      const x = cx + textRadius * Math.cos(curAngle);
      const y = cy + textRadius * Math.sin(curAngle);
      if (ch !== ' ') {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(curAngle + Math.PI / 2);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      }
      curAngle += charArc;
    }
    ctx.restore();
  }

  async function buildMainMenu() {
    try {
      var wantZh = !(window.FPrismI18n && window.FPrismI18n.lang === 'en');
      var menuResp = await invoke('menu.getMainMenu', wantZh ? { locale: 'zh', withAvailability: true } : { withAvailability: true });
      var cmdResp = await invoke('discovery.getMainMenuCommands', {});
      var menuItems = menuResp?.items || menuResp?.menu || menuResp?.children || [];
      if (menuItems.length === 0) throw new Error('getMainMenu 返回空');

      var cmdIdx = {};
      if (cmdResp?.commands) {
        cmdResp.commands.forEach(function(c) {
          var entry = { guid: c.guid, subGuid: c.subGuid || '' };
          cmdIdx[c.name] = entry;
          if (c.path && c.path !== c.name) cmdIdx[c.path] = entry;
          if (c.commandId != null) cmdIdx['@' + c.commandId] = entry;
        });
      }

      var _rootMap = {
        'File': '文件', 'Playback': '播放', 'View': '视图', 'Edit': '编辑',
        'Utilities': '工具', 'Help': '帮助', 'Library': '媒体库'
      };

      function buildMenu(items) {
        var out = [];
        items.forEach(function(it) {
          if (it.type === 'separator') { out.push({ type: 'separator' }); return; }
          var label = (it.displayLabel || it.label || '').trim();
          if (wantZh) label = _rootMap[label] || label;
          label = label || '?';
          var rawLabel = label;
          if (window.FPrismMenuI18n) label = window.FPrismMenuI18n.tr(label) || label;
          var kids = it.children && it.children.length > 0 ? buildMenu(it.children) : null;
          var off = it.enabled === false || it.available === false;
          // 子项全部不可用的分组（如无选中项时的“所选项”）：与原生一致，显示为灰色的单项“xxx...”
          if (kids && !off) {
            var live = function(arr) { return arr.some(function(k) { return k.type !== 'separator' && (k.children ? live(k.children) : !k.disabled); }); };
            if (!live(kids)) { off = true; if (rawLabel === 'Selection') label += '...'; }
          }
          if (off) kids = null;
          out.push({ disabled: off, label: label, raw: rawLabel, children: kids, cmdId: it.commandId, guid: it.guid, subGuid: it.subGuid });
        });
        return out;
      }

      return { menuItems: buildMenu(menuItems), cmdIdx: cmdIdx };
    } catch (e) {
      return { menuItems: [], cmdIdx: {} };
    }
  }

  var _mainMenuCmdCache = null;
  async function resolveMenuCommand(matchers, fallback) {
    var list = _mainMenuCmdCache;
    try {
      if (!list) {
        var resp = await invoke('discovery.getMainMenuCommands', {});
        list = (resp && resp.commands) || [];
        _mainMenuCmdCache = list;
      }
      for (var i = 0; i < matchers.length; i++) {
        var pats = matchers[i];
        for (var j = 0; j < list.length; j++) {
          var c = list[j];
          if (!c || !c.guid) continue;
          var hay = String(c.path || '') + '\u0002' + String(c.name || '');
          var hit = true;
          for (var k = 0; k < pats.length; k++) {
            if (!pats[k].test(hay)) { hit = false; break; }
          }
          if (hit) return { guid: c.guid, subGuid: c.subGuid || '' };
        }
      }
      _mainMenuCmdCache = null;
    } catch (e) {
      _mainMenuCmdCache = null;
    }
    return fallback ? { guid: fallback.guid, subGuid: fallback.subGuid || '' } : null;
  }

  var _thumbDir = null;
  async function _getThumbDir() {
    if (_thumbDir) return _thumbDir;
    try {
      var r = await fb.misc.getProfilePath();
      var profile = r.path || r.value;
      _thumbDir = profile + '\\wsh-data\\eole-img-cache\\';
      await fb.file.mkdir(_thumbDir).catch(function() {});
      return _thumbDir;
    } catch (e) { return null; }
  }

  const _coverLru = new Map();
  // 所有 IPC 都可能永不 resolve；不设超时就会卡死 _thumbWriteBusy，整条写盘队列停摆
  function _withTimeout(p, ms, fallback) {
    return Promise.race([
      Promise.resolve(p).catch(function() { return fallback; }),
      new Promise(function(resolve) { setTimeout(function() { resolve(fallback); }, ms); })
    ]);
  }
  function _coverLruMax() {
    try { return (App._plViewMode === 'albums') ? 720 : 200; } catch (e) { return 200; }
  }
  function _lruTouch(key, val) {
    var max = _coverLruMax();
    if (_coverLru.has(key)) _coverLru.delete(key);
    else while (_coverLru.size >= max) {
      const firstKey = _coverLru.keys().next().value;
      _coverLru.delete(firstKey);
    }
    _coverLru.set(key, val);
  }

  function getFb2kCoverUrlBatch(paths, type, maxSize) {
    if (!paths || !paths.length) return Promise.resolve([]);
    type = type || 'front'; maxSize = maxSize || 400;
    var uncached = [], idxMap = [], result = new Array(paths.length);
    paths.forEach(function(p, i) {
      if (!p) { result[i] = null; return; }
      var key = p + '|' + type + '|' + maxSize;
      if (_coverLru.has(key)) { result[i] = _coverLru.get(key); }
      else { uncached.push(p); idxMap.push(i); }
    });
    if (!uncached.length) return Promise.resolve(result);
    // getFb2kUrlByPathBatch 一次最多 100 条（超限整批 INVALID_PARAMS），此处统一切片、串行低优先级推进
    var _batchMax = 100;
    var chain = Promise.resolve();
    for (var off = 0; off < uncached.length; off += _batchMax) {
      (function(off) {
        var part = uncached.slice(off, off + _batchMax);
        chain = chain.then(function() {
          return fb.artwork.getFb2kUrlByPathBatch(part, { type: type, maxSize: maxSize }).then(function(r) {
            var artworks = r && r.artworks ? r.artworks : [];
            // artworks 与 paths 同序、每条一行：按输入下标映射，不要用 entry.path 反查（组件会规范化路径，落空会误判无封面）
            for (var i = 0; i < part.length; i++) {
              var entry = artworks[i];
              if (entry && entry.available !== false && typeof entry.dataUrl === 'string' && entry.dataUrl) {
                _lruTouch(part[i] + '|' + type + '|' + maxSize, entry.dataUrl);
                result[idxMap[off + i]] = entry.dataUrl;
              } else if (result[idxMap[off + i]] === undefined) {
                result[idxMap[off + i]] = null;
              }
            }
          }).catch(function() {});
        });
      })(off);
    }
    return chain.then(function() { return result; });
  }

  function setBtnIcon(btn, name) {
    var span = btn.querySelector('span.svg-icon');
    if (span) {
      span.setAttribute('class', 'svg-icon svg-' + name);
      var svg = span.querySelector('svg');
      if (svg) {
        svg.setAttribute('class', 'svg-icon svg-' + name);
        svg.innerHTML = ICONS[name] || '';
      }
    }
  }

  function trackToMenuHandle(t) {
    if (!t) return null;
    var p = String(typeof t === 'string' ? t : (t.path || t.absolutePath || '')) || '';
    if (!p) return null;
    var sub = -1;
    if (typeof t === 'object') {
      var v = parseInt(t.subsong, 10);
      if (!isNaN(v)) sub = v;
      if (sub < 0) {
        var m = /subsong:(\d+)/i.exec(String(t.handle || t.fullPath || t.id || ''));
        if (m) sub = parseInt(m[1], 10);
      }
    }
    if (sub < 0) {
      var pm = /subsong:(\d+)/i.exec(p);
      if (pm) sub = parseInt(pm[1], 10);
    }
    if (sub > 0 && !/\|subsong:/i.test(p)) {
      p = p.replace(/\|[^|]*$/, '') + '|subsong:' + sub;
    }
    return { path: p, subsong: sub > 0 ? sub : 0 };
  }

  // 库查询的一行 → addHandles 要的 { path, subsong }：路径里不能带“|subsong:N”后缀，子曲目编号单独给。
  // （trackToMenuHandle 返回的是右键菜单用的格式——路径带后缀——直接交给 addHandles 会变成“xxx.cue|subsong:8”这个不存在的文件。）
  // 搜索结果里显示的编码：优先用库里的 codec 字段（Monkey's Audio 简写成 APE），没有时退回文件扩展名（cue / iso 等容器不算）
  function srCodecLabel(t) {
    var c = String((t && (t.codec || t.encoding)) || '').trim();
    if (/monkey/i.test(c)) return 'APE';
    if (c) return c.toUpperCase();
    var m = /\.([a-z0-9]{2,5})(?:\|subsong:\d+)?$/i.exec(String((t && (t.absolutePath || t.path)) || ''));
    var ext = m ? m[1].toLowerCase() : '';
    return (ext && !/^(cue|iso|m3u8?|pls)$/.test(ext)) ? ext.toUpperCase() : '';
  }

  function libRowToHandle(t) {
    if (!t) return null;
    var raw = String(t.absolutePath || t.path || '');
    if (!raw) return null;
    var sub = parseInt(t.subsong, 10);
    var m = /\|subsong:(\d+)/i.exec(raw);
    if ((isNaN(sub) || sub <= 0) && m) sub = parseInt(m[1], 10);
    if (isNaN(sub) || sub < 0) sub = 0;
    return { path: raw.replace(/\|subsong:\d*$/i, '').replace(/\|subsong:\d+/i, ''), subsong: sub };
  }

  // 发给 addHandles 的曲目清单：统一成 { path, subsong }（路径不带“|subsong:N”后缀），
  // 并去掉“同一文件另有 CUE 分轨”的整轨，避免整轨与分轨同时进列表。
  // “过滤整轨与 CUE 重复”总开关（设置 → 播放列表与媒体库，默认开）：
  // 开：主题自己剔除“同一文件另有 CUE 分轨”的整轨；关：一律不过滤，交给 foobar2000 原生 / foo_cuefixer。
  function cueFilterOn() {
    try { return localStorage.getItem('fb2k_cue_filter') !== 'false'; } catch (e) { return true; }
  }

  // 每首歌一个单独文件、另配一个 CUE 的专辑：CUE 的分轨条目（还没读出标题）与同目录的单曲文件是同一批歌，只留单曲文件。
  // 判断：同目录下的单曲文件数 ≥ 2，且不少于该 CUE 分轨数的 80%（不看分轨有没有读出标题：读出来了也是同一批歌）。
  // “一个整轨 + 一个 CUE”（单曲文件只有 1 个）不会命中，仍然保留 CUE 分轨、去掉整轨。受“过滤整轨与 CUE 重复”开关控制。
  function dropRedundantCueRows(list) {
    list = list || [];
    if (!cueFilterOn()) return list;
    var stripP = function(r) { return String((r && (r.absolutePath || r.path)) || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\//g, '\\'); };
    var dirOf = function(p) { return p.substring(0, p.lastIndexOf('\\')).toLowerCase(); };
    var groups = {}, real = {};
    list.forEach(function(r) {
      if (!r) return;
      var p = stripP(r);
      if (/\.cue$/i.test(p)) {
        var k = p.toLowerCase(); (groups[k] = groups[k] || []).push(r);
      } else if (!(parseInt(r.subsong, 10) > 0)) {
        var d = dirOf(p); real[d] = (real[d] || 0) + 1;
      }
    });
    var drop = new Set();
    Object.keys(groups).forEach(function(k) {
      var n = real[dirOf(k)] || 0, g = groups[k];
      if (n >= 2 && n >= g.length * 0.8) g.forEach(function(r) { drop.add(r); });
    });
    return drop.size ? list.filter(function(r) { return !drop.has(r); }) : list;
  }

  // 剔除“幽灵”CUE 分轨：库里有条 CUE 分轨条目没读出信息（无编码、时长为 0），而同一首歌（同专辑、同曲号、同标题）已有正常条目
  function dropPhantomRows(list) {
    if (!cueFilterOn()) return list || [];
    var keyOf = function(r) { return [r.album, r.discNumber, r.trackNumber, r.title].join('\u0001').toLowerCase(); };
    var isPhantom = function(r) { return !(parseFloat(r.duration) > 0) && !String(r.codec || '').trim() && (parseInt(r.subsong, 10) > 0 || /\.cue(\||$)/i.test(String(r.absolutePath || r.path || ''))); };
    // 只有标题和曲号都读出来的条目才拿来比对；标签全空的条目键值相同，会被互相误判成重复
    var hasKey = function(r) { return String(r.title || '').trim() !== '' && (parseInt(r.trackNumber, 10) || 0) > 0; };
    var good = new Set();
    (list || []).forEach(function(r) { if (r && !isPhantom(r) && hasKey(r)) good.add(keyOf(r)); });
    return dropRedundantCueRows((list || []).filter(function(r) { return !(r && isPhantom(r) && hasKey(r) && good.has(keyOf(r))); }));
  }

  // 库查询结果去重（受“过滤整轨与 CUE 重复”开关控制）：先去幽灵 CUE 分轨，再去“同一文件另有 CUE 分轨”的整轨。
  // 展开、统计命中数、加入列表都用它，三处结果一致。
  function cueDedupeRows(list) {
    list = dropPhantomRows(list);
    if (!cueFilterOn()) return list;
    var norm = function(p) {
      return String(p || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\.[^.\\/]+$/, '').toLowerCase();
    };
    var subBase = new Set();
    list.forEach(function(r) { var h = libRowToHandle(r); if (h && h.path && h.subsong > 0) { var b = norm(h.path); if (b) subBase.add(b); } });
    return dropEmbeddedCueDupes(list.filter(function(r) { var h = libRowToHandle(r); return h && h.path && !(h.subsong <= 0 && subBase.has(norm(h.path))); }));
  }

  // 同一张唱片既有外部 .cue 的分轨（X.cue|subsong:N），又有音频文件内嵌 CUE 的分轨（X.flac|subsong:N）：是同一批曲目。
  // foobar2000 加入列表时只收 .cue 那一份，所以这里只留 .cue 的，避免数量对不上。受“过滤整轨与 CUE 重复”开关控制。
  function dropEmbeddedCueDupes(list) {
    list = list || [];
    if (!cueFilterOn()) return list;
    var baseOf = function(p) { return String(p || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\.[^.\\\/]+$/, '').toLowerCase(); };
    var cueRows = {};
    list.forEach(function(r) {
      var h = libRowToHandle(r);
      if (h && h.path && h.subsong > 0 && /\.cue$/i.test(h.path)) cueRows[baseOf(h.path) + '|' + h.subsong] = r;
    });
    if (!Object.keys(cueRows).length) return list;
    return list.filter(function(r) {
      var h = libRowToHandle(r);
      if (!(h && h.path && h.subsong > 0 && !/\.cue$/i.test(h.path))) return true;
      var c = cueRows[baseOf(h.path) + '|' + h.subsong];
      if (!c) return true;
      c._altRow = r;   // 记住内嵌 CUE 的那份：.cue 那份加不进去时拿来补
      return false;
    });
  }

  // 曲目标签读不出来时（库还没读完信息，只有文件名），从文件名开头的数字当曲号，
  // 让“09.春花秋月.flac”这类文件能按曲号排在一起，而不是乱序。
  function fileNameTrackNo(r) {
    var p = String((r && (r.absolutePath || r.path)) || '').replace(/\|subsong:\d+/i, '');
    var base = p.split(/[\\\/]/).pop() || '';
    var m = /^\s*(\d{1,3})(?!\d)/.exec(base);
    return m ? parseInt(m[1], 10) : 0;
  }
  function rowTrackNo(r) {
    var n = parseInt(r && r.trackNumber, 10);
    return (!isNaN(n) && n > 0) ? n : fileNameTrackNo(r);
  }
  // 有曲目缺曲号标签时（库还没读出信息），按 目录 → 碟号 → 曲号（缺的取文件名数字）→ 文件名 排序，
  // 这样多个目录一起发送时，每个目录的曲目也各自排在一起、顺序正确；
  // 所有曲目都有曲号时保持查询返回的顺序（用户指定的排序不受影响）。
  function fallbackTrackSort(rows) {
    if (!rows || rows.length < 2) return rows;
    var missing = false;
    for (var i = 0; i < rows.length; i++) {
      if (!(parseInt(rows[i].trackNumber, 10) > 0)) { missing = true; break; }
    }
    if (!missing) return rows;
    var cmp = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    var dirOf = function(r) {
      var p = String(r.absolutePath || r.path || '').replace(/\|subsong:\d+/i, '').replace(/\//g, '\\');
      return p.substring(0, p.lastIndexOf('\\'));
    };
    return rows.map(function(r, i) { return { r: r, i: i, d: dirOf(r) }; }).sort(function(x, y) {
      if (x.d !== y.d) return cmp.compare(x.d, y.d);
      var dx = parseInt(x.r.discNumber, 10) || 1, dy = parseInt(y.r.discNumber, 10) || 1;
      if (dx !== dy) return dx - dy;
      var tx = rowTrackNo(x.r), ty = rowTrackNo(y.r);
      if (tx !== ty) return tx - ty;
      var c = cmp.compare(String(x.r.absolutePath || x.r.path || '').replace(/\|subsong:\d+/i, ''), String(y.r.absolutePath || y.r.path || '').replace(/\|subsong:\d+/i, ''));
      if (c) return c;
      var sx = parseInt(x.r.subsong, 10) || 0, sy = parseInt(y.r.subsong, 10) || 0;
      return (sx - sy) || (x.i - y.i);
    }).map(function(o) { return o.r; });
  }

  // 标签信息还没读取：CUE 分轨看标题是否为空（CUE 分轨的时长在库里常为 0，不能用）；普通文件看时长是否为 0
  function isUnreadRow(r) {
    if (/\.cue(\||$)/i.test(String(r.absolutePath || r.path || ''))) return !String(r.title || '').trim();
    return !(parseFloat(r.duration) > 0);
  }

  function cleanAddHandles(list) {
    return fallbackTrackSort(cueDedupeRows(list)).map(function(r) {
      var h = libRowToHandle(r);
      if (h && r && r._altRow) { var a = libRowToHandle(r._altRow); if (a && a.path) h.alt = a; }
      return h;
    }).filter(function(h) { return h && h.path; });
  }
  // 发给 addHandles 的只要 { path, subsong }，不带备选信息
  function plainH(handles) { return handles.map(function(h) { return { path: h.path, subsong: (parseInt(h.subsong, 10) > 0 ? parseInt(h.subsong, 10) : 0) }; }); }

  function menuHoverBg() {
    try {
      var _cs = getComputedStyle(document.documentElement);
      var _hc = (_cs.getPropertyValue('--bg-hover-c').trim() || '37 58 94').split(' ').map(Number);
      var _lum = (_hc[0] || 0) + (_hc[1] || 0) + (_hc[2] || 0);
      return _lum > 400 ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.13)';
    } catch (e) { return 'rgba(255,255,255,0.13)'; }
  }

  async function showPlaylistSelectionMenu(e, playlistIdx, idxs, selfItems) {
    if (!idxs || !idxs.length) return;
    try {
      await invoke('playlist.setActive', { playlist: playlistIdx }).catch(function(){});
      await invoke('playlist.setSelection', { playlist: playlistIdx, indices: idxs, clearOthers: true }).catch(function(){});
    } catch (err) {  }
    var sorted = idxs.slice().sort(function(a, b) { return a - b; });
    var clipSel = function() { App._plSelected = {}; sorted.forEach(function(i) { App._plSelected[i] = true; }); };
    var removeItem = { label: '移出列表', _onClick: function() { App._plRemoveTracks(playlistIdx, sorted); } };
    var commonItems = [
      { label: '复制曲目 (Ctrl+C)', _onClick: function() { clipSel(); App._plCopyTracks(false); } },
      { label: '剪切曲目 (Ctrl+X)', _onClick: function() { clipSel(); App._plCopyTracks(true); } },
      { label: '粘贴曲目 (Ctrl+V)', _onClick: function() { App._plPasteTracks(); } }
    ];
    var plFoldItems = [];
    if (App._plViewMode !== 'albums') {
      var anyCollapsed = !!(App._plCollapsed && App._plCollapsed.size);
      plFoldItems.push(anyCollapsed
        ? { label: '全部展开', _onClick: function() { App._plExpandAll(); } }
        : { label: '全部折叠', _onClick: function() { App._plCollapseAll(); } });
    }
    // “移出列表”排第二（前面只放折叠 / 刷新这类一项），其余自带项、复制剪切粘贴依次在后
    var baseItems = plFoldItems.concat(selfItems || []);
    showCtxMenu(e, { mode: 'selection', selfItems: baseItems.slice(0, 1).concat([removeItem], baseItems.slice(1), commonItems) });
  }

  var _activeCtxMenu = null;

  function bindMenuAutoHide(o) {
    var delay = o.delay == null ? 500 : o.delay;
    var grace = Date.now() + 400;
    var firstDelay = o.firstDelay == null ? 1500 : o.firstDelay;
    var timer = null;
    var suspended = false;
    var dead = false;
    var entered = false;

    function pointIn(el, x, y) {
      if (!el || !el.isConnected) return false;
      var r = el.getBoundingClientRect();
      if (!r.width && !r.height) return false;
      return x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4;
    }
    function hit(x, y) {
      var ps = (typeof o.getPanels === 'function' ? o.getPanels() : null) || [o.root];
      for (var i = 0; i < ps.length; i++) if (pointIn(ps[i], x, y)) return true;
      return false;
    }
    function cancel() { if (timer) { clearTimeout(timer); timer = null; } }
    function alive() { return !!(o.root && o.root.isConnected); }
    function close() {
      if (dead) return;
      cancel();
      dead = true;
      try { o.onClose(); } catch (e) {}
    }
    function onMove(ev) {
      if (dead || suspended) return;
      if (!alive()) { destroy(); return; }
      if (ev.clientX == null || Date.now() < grace) return;
      if (hit(ev.clientX, ev.clientY)) { entered = true; cancel(); return; }
      if (timer) return;
      if (typeof o.onLeave === 'function') { try { o.onLeave(); } catch (e) {} }
      var d = entered ? delay : firstDelay;
      timer = setTimeout(close, d);
    }
    function onKey(ev) {
      if (dead) return;
      if (!alive()) { destroy(); return; }
      if (ev.key === 'Escape' || ev.key === 'Esc') { ev.preventDefault(); close(); }
    }
    function onDown(ev) {
      if (dead || suspended) return;
      if (!alive()) { destroy(); return; }
      var t = ev.target;
      if (t && t.closest && t.closest('[data-dommenu]')) return;
      close();
    }
    function onBlur() { if (!suspended) close(); }
    function onResize() { if (!suspended) close(); }

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize);
    function destroy() {
      dead = true;
      cancel();
      if (suspendTimer) { clearTimeout(suspendTimer); suspendTimer = null; }
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize);
    }
    var suspendTimer = null;
    return {
      destroy: destroy,
      cancel: cancel,
      close: function () { suspended = false; close(); },
      suspend: function () {
        suspended = true;
        cancel();
        if (suspendTimer) clearTimeout(suspendTimer);
        suspendTimer = setTimeout(function () { suspendTimer = null; suspended = false; }, 3000);
      },
      resume: function () {
        if (suspendTimer) { clearTimeout(suspendTimer); suspendTimer = null; }
        suspended = false;
      }
    };
  }

  async function showCtxMenu(e, opts) {
    e.preventDefault();
    if (_activeCtxMenu) { try { _activeCtxMenu(); } catch (ex) {} _activeCtxMenu = null; }
    var ctxResp;
    if (opts.mode === 'selection') {
      try { ctxResp = await invoke('menu.getContextMenu', { mode: 'selection' }); } catch (ex) {}
    } else {
      var buildOpts = { mode: opts.mode || 'handles' };
      if (buildOpts.mode === 'handles') buildOpts.handles = (opts.handles || []).slice(0, 50);
      try { ctxResp = await invoke('menu.getContextMenu', buildOpts); } catch (ex) {}
    }
    if (!ctxResp || !ctxResp.items || !ctxResp.items.length) {
      var np = invoke('menu.showNativePopup', { mode: opts.mode }).catch(function(){});
      if (opts.mode === 'selection' && opts.onClose) {
        return np.then(function(){ opts.onClose(); });
      }
      return np;
    }
    function positionSub(li, sub) {
      try {
        sub.style.display = 'block';
        var lr = li.getBoundingClientRect();
        var subW = sub.offsetWidth;
        var subH = sub.offsetHeight;
        var gap = 4;
        var left = lr.right + gap;
        if (left + subW > window.innerWidth) left = lr.left - subW - gap;
        left = Math.max(4, left);
        var top = lr.top - 4;
        if (top + subH > window.innerHeight) top = window.innerHeight - subH - gap;
        top = Math.max(4, top);
        sub.style.left = left + 'px';
        sub.style.top = top + 'px';
        sub.style.right = 'auto';
      } catch (e) {}
    }

    var _openSubs = [];
    var menuUI = null;
    function hideLevel(lv) {
      for (var i = lv; i < _openSubs.length; i++) {
        if (_openSubs[i]) { _openSubs[i].style.display = 'none'; _openSubs[i] = null; }
      }
      _openSubs.length = lv;
    }
    function showSub(sub, li, lv) {
      hideLevel(lv);
      positionSub(li, sub);
      _openSubs[lv] = sub;
    }

    function buildMenu(items, lv) {
      lv = lv || 0;
      var ul = document.createElement('ul');
      ul.style.cssText = 'list-style:none;margin:0;padding:0;';
      items.forEach(function(it) {
        if (it.type === 'separator' || it.type === 'divider') {
          var sep = document.createElement('li');
          sep.style.cssText = 'height:1px;background:rgba(255,255,255,0.40);margin:5px 10px;';
          ul.appendChild(sep);
          return;
        }
        var label = it.displayLabel || it.label || '';
        if (/^(删除文件|Delete files?|Delete file\(s\))$/i.test(label)) label = '删除文件（慎重）';
        if (/^(Copy|复制)$/.test(label) && !it._onClick) label = '复制文件到剪贴板';   // foobar 原生“复制”是把文件放进系统剪贴板，与主题的 Ctrl+C（复制曲目）区分
        if (!label) return;
        var rawLabel = label;
        if (!it._onClick && window.FPrismMenuI18n) label = window.FPrismMenuI18n.tr(label) || label;
        var kids = it.children || it.submenu;
        var hasSub = kids && kids.length > 0;
        var li = document.createElement('li');
        li.style.cssText = 'padding:3px 14px;cursor:pointer;display:flex;align-items:center;white-space:nowrap;position:relative;color:var(--text-primary,#ddd);background:transparent;';
        li.onmouseenter = function() {
          this.style.background = menuHoverBg();
          var sub = this._ctxSub;
          if (sub) showSub(sub, this, lv);
          else hideLevel(lv);
        };
        li.onmouseleave = function() {
          this.style.background = '';
        };
        var txt = document.createElement('span');
        txt.textContent = label;
        txt.style.flex = '1';
        li.appendChild(txt);
        if (hasSub) {
          var arrow = document.createElement('span');
          arrow.textContent = '▶';
          arrow.style.cssText = 'margin-left:16px;font-size:10px;opacity:0.6;';
          li.appendChild(arrow);
          var subMenu = document.createElement('div');
          subMenu.className = 'ctx-sub';
          subMenu.setAttribute('data-dommenu', '1');
          subMenu.style.cssText = 'display:none;position:fixed;max-height:calc(100vh - 16px);overflow-y:auto;background:rgb(var(--bg-card-c, 30 42 74) / var(--menu-bg-alpha, 0.92));-webkit-backdrop-filter:blur(100px);backdrop-filter:blur(100px);border:1px solid var(--border-color,rgba(255,255,255,0.08));border-radius:8px;padding:4px 0;min-width:160px;box-shadow:0 8px 24px rgba(0,0,0,0.4);z-index:100000;font-size:13px;';
          subMenu.addEventListener('scroll', function () {
            hideLevel(lv + 1);
          }, { passive: true });
          var subUl = buildMenu(kids, lv + 1);
          subUl.style.padding = '4px 0';
          subMenu.appendChild(subUl);
          document.body.appendChild(subMenu);
          i18nApply(subMenu);
          li._ctxSub = subMenu;
        } else if (typeof it._onClick === 'function') {
          (function(fn) {
            li.onclick = function(ce) {
              ce.stopPropagation();
              if (menuUI) menuUI.suspend();
              closeCtxMenu();
              fn();
            };
          })(it._onClick);
        } else {
          (function(cmdId, opts, lbl) {
            li.onclick = function(ce) {
              ce.stopPropagation();
              if (menuUI) menuUI.suspend();
              // “打开所在文件夹”：CUE 分轨的路径带“|subsong:N”，foobar 自带命令可能把它当文件夹而报错；改为与库原生界面一致：定位到 CUE 所指的音频文件（分轨则是该轨的文件），取不到时才定位 CUE 本身
              if (opts.mode === 'handles' && opts.handles && opts.handles.length && /open containing folder|所在的?文件夹|文件位置|所在位置/i.test(lbl) && fb && fb.shell && fb.shell.showInExplorer) {
                var _h0 = opts.handles[0];
                var _cuePath = String(_h0.path || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d*$/i, '');
                if (_cuePath) {
                  var _full = parseInt(_h0.subsong, 10) > 0 ? _cuePath + '|subsong:' + parseInt(_h0.subsong, 10) : _cuePath;
                  var _reveal = function(rp) { fb.shell.showInExplorer(rp).catch(function() {}); closeCtxMenu(); };
                  if (!/\.cue$/i.test(_cuePath)) { _reveal(_cuePath); return; }
                  // 与库原生界面一致：整轨 + CUE 定位到 CUE；每轨各有音频文件的分轨，定位到该轨自己的文件
                  var _clean = function(r) { return (r && r.success !== false && r.result) ? String(r.result).replace(/^file:\/{1,3}/i, '').trim() : ''; };
                  invoke('library.query', { query: '%path% IS "' + _cuePath.replace(/"/g, '""') + '"', limit: 2000 }).then(function(qr) {
                    var rows = (qr && (qr.tracks || qr.items)) || [];
                    var keys = rows.map(function(r) { var h = libRowToHandle(r); return h && h.subsong > 0 ? h.path + '|subsong:' + h.subsong : ''; }).filter(Boolean);
                    if (keys.indexOf(_full) < 0) keys.push(_full);
                    return invoke('titleformat.evalBatch', { paths: keys, pattern: '%__referenced_file%' }).then(function(res) {
                      var rs = (res && res.results) || [];
                      var mine = '', seen = {};
                      keys.forEach(function(k, i) { var f = _clean(rs[i]); if (f && f !== '?') seen[f.toLowerCase()] = 1; if (k === _full) mine = f; });
                      var many = Object.keys(seen).length > 1;
                      _reveal(many && mine && mine !== '?' ? mine : _cuePath);
                    });
                  }).catch(function() { _reveal(_cuePath); });
                  return;
                }
              }
              if (cmdId != null) {
                var runNative = function() {
                  if (opts.mode === 'selection') {
                    return invoke('menu.runContextCommandById', { id: cmdId, mode: 'selection' });
                  } else if (opts.mode === 'handles') {
                    return invoke('menu.runContextCommandById', { id: cmdId, mode: 'handles', handles: opts.handles });
                  }
                  return invoke('menu.runContextCommandById', { id: cmdId, mode: opts.mode || 'auto' });
                };
                // foobar 自带菜单里“发送 / 添加到播放列表”这类命令会写进列表：当前列表被锁定时拦下（加入播放队列、新建列表不受影响）
                if (/(add|send)\s+to\s+(the\s+)?(current\s+)?play\s?list|发送到.*播放列表|添加到.*播放列表/i.test(lbl) && !/new|新建|queue|队列/i.test(lbl)) {
                  App._plProtBlock(opts.mode === 'selection' && App._ctxPrevPl >= 0 ? App._ctxPrevPl : App.curPl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。')).then(function(blocked) {
                    if (blocked) { closeCtxMenu(); return; }
                    runNative().catch(function(){}).then(function(){ closeCtxMenu(); });
                  });
                  return;
                }
                runNative().catch(function(){}).then(function() {
                  closeCtxMenu();
                  // 删除磁盘文件后，库里的搜索结果自动刷新（foobar 把条目从库里移除需要一点时间，分两次刷）
                });
              } else {
                closeCtxMenu();
              }
            };
          })(it.commandId, opts, rawLabel);
        }
        ul.appendChild(li);
      });
      return ul;
    }

    var _ctxClosed = false;
    function closeCtxMenu() {
      if (_ctxClosed) return;
      _ctxClosed = true;
      if (_activeCtxMenu === closeCtxMenu) _activeCtxMenu = null;
      if (menuUI) menuUI.destroy();
      if (menuRoot.parentNode) menuRoot.parentNode.removeChild(menuRoot);
      var subs = document.body.querySelectorAll('.ctx-sub');
      for (var si = 0; si < subs.length; si++) { var sp = subs[si].parentNode; if (sp) sp.removeChild(subs[si]); }
      hideLevel(0);
      if (opts.onClose) { try { opts.onClose(); } catch (e) {} }
    }

    var menuRoot = document.createElement('div');
    menuRoot.setAttribute('data-dommenu', '1');
    menuRoot.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;max-height:calc(100vh - 16px);overflow-y:auto;background:rgb(var(--bg-card-c, 30 42 74) / var(--menu-bg-alpha, 0.92));-webkit-backdrop-filter:blur(100px);backdrop-filter:blur(100px);border:1px solid var(--border-color,rgba(255,255,255,0.08));border-radius:8px;padding:4px 0;min-width:160px;box-shadow:0 8px 32px rgba(0,0,0,0.5);font-size:13px;';
    menuRoot.addEventListener('scroll', function () {
      hideLevel(0);
    }, { passive: true });
    var topItems = (opts.selfItems || []).slice();
    var allItems = topItems.length
      ? topItems.concat([{ type: 'separator' }]).concat(ctxResp.items)
      : ctxResp.items;
    menuRoot.appendChild(buildMenu(allItems));
    document.body.appendChild(menuRoot);
    i18nApply(menuRoot);
    var menuW = menuRoot.offsetWidth;
    var menuH = menuRoot.offsetHeight;
    var left = e.clientX;
    var top = e.clientY;
    if (left + menuW > window.innerWidth) left = window.innerWidth - menuW - 8;
    if (top + menuH > window.innerHeight) top = window.innerHeight - menuH - 8;
    menuRoot.style.left = Math.max(0, left) + 'px';
    menuRoot.style.top = Math.max(0, top) + 'px';
    menuUI = bindMenuAutoHide({
      root: menuRoot,
      getPanels: function () {
        var ps = [menuRoot];
        for (var i = 0; i < _openSubs.length; i++) if (_openSubs[i]) ps.push(_openSubs[i]);
        return ps;
      },
      onLeave: function () { hideLevel(0); },
      onClose: closeCtxMenu,
      delay: 500
    });
    _activeCtxMenu = closeCtxMenu;
  }

  const App = {
    curPl: 0,
    _userPl: -1,
    plTrackCount: 0,
    curTrack: null,
    playing: false,
    vol: 80,
    muted: false,
    _preMuteVol: 80,
    order: 0,
    barMode: 'auto',
    showClassicButtons: false,
    libNativeMenu: false,
    plLevelBadge: false,
    codecIcon: false,
    showSpectrum: true,
    theme: 'dark',
    spectrumSubscriptionId: null,
    spectrumUnsub: null,
    spectrumData: null,
    spectrumBands: 64,
    spectrumColorSource: 'theme',
    spectrumBaseHue: 200,
    spectrumOpacity: 0.30,
    spectrumStyle: 'bar',
    spectrumGlow: false,
    lastTime: -1,
    _cbVolDragging: false,
    _cdVolDragging: false,
    blurBgEnabled: true,
    bgSource: 'cover',
    bgOpacity: 20,
    blendEnabled: true,
    controlBarBottom: true,
    blendColor: 'rgba(135, 135, 135, 0.3)',
    blendOpacity: 30,
    blendAuto: true,
    _coverUrl: null,
    _coverAccentHue: null,
    _coverNeutral: false,   // 封面基本是黑白灰：频谱不取色相，保持中性灰
    _treeIdCounter: 0,
    _treeItems: [],
    async init() {
      try {
        const info = await invoke('config.getVersionInfo');
      } catch (e) {
      }

      this._installAllSmoothWheels();
      this._libScrollWatch();

      try {
        await localStorage.ready();
      } catch (e) {
      }

      // 旧版折叠状态以完整路径为键（可达 500KB+，且会被镜像进面板配置反复落盘），启动时一次性改写为短哈希
      try {
        var _foldRaw = localStorage.getItem('fb2k_pl_collapsed') || '';
        if (_foldRaw.length > 40000) {
          var _foldObj = JSON.parse(_foldRaw) || {};
          var _selfFold = this;
          Object.keys(_foldObj).forEach(function(k) {
            if (k.indexOf('auto_') === 0) return;
            var v = _foldObj[k];
            if (Array.isArray(v)) _foldObj[k] = v.map(function(x) { return _selfFold._compactAlbumKey(x); });
          });
          localStorage.setItem('fb2k_pl_collapsed', JSON.stringify(_foldObj));
        }
      } catch (e) {
      }

      if (window.FPrismI18n) {
        var _savedLang = localStorage.getItem('fb2k_lang');
        if (_savedLang) window.FPrismI18n.setMode(_savedLang, false);
      }

      this.loadBarSettings();
      this._detectPanelMode();
      document.documentElement.setAttribute('data-theme', this.theme);
      this.syncSpectrumUI();
      var specChk = $('#chkShowSpectrum');
      if (specChk) specChk.checked = this.showSpectrum;
      var fsSpecChk = $('#chkFsSpectrum');
      if (fsSpecChk) fsSpecChk.checked = this.fsSpectrum;
      this._initSidebarAutoHide();
      var cbChk = $('#chkClassicButtons');
      if (cbChk) cbChk.checked = this.showClassicButtons;
      this._applyClassicButtons();
      this.libNativeMenu = localStorage.getItem('fb2k_lib_native_menu') === 'true';
      var libNmChk = $('#chkLibNativeMenu');
      if (libNmChk) libNmChk.checked = this.libNativeMenu;
      var cueFilChk = $('#chkCueFilter');
      if (cueFilChk) cueFilChk.checked = cueFilterOn();
      this.plLevelBadge = localStorage.getItem('fb2k_pl_level_badge') === 'true';
      var plLvChk = $('#chkPlLevelBadge');
      if (plLvChk) plLvChk.checked = this.plLevelBadge;
      this.codecIcon = localStorage.getItem('fb2k_codec_icon') === 'true';
      var codecIconChk = $('#chkCodecIcon');
      if (codecIconChk) codecIconChk.checked = this.codecIcon;
      this.isoGenXml = localStorage.getItem('fb2k_iso_gen_xml') === 'true';
      var isoGenChk = $('#chkIsoGenXml');
      if (isoGenChk) isoGenChk.checked = this.isoGenXml;
      this.enableVideo = localStorage.getItem('fb2k_enable_video') !== 'false';
      var vChk = $('#chkEnableVideo');
      if (vChk) vChk.checked = this.enableVideo;
      this._toggleVideoNav(this.enableVideo);
      var snapChk = $('#chkWinSnap'); if (snapChk) snapChk.checked = localStorage.getItem('fb2k_win_snap') !== 'false';

      this.bindTopbar();
      this.bindNav();
      this.bindLibFilter();
      this.bindTitlebarButtons();
      this.bindControlBar();
      this.bindPlayback();
      this.bindVideoView();
      // 启动时不再预热本地代理（会拉起 node / 云服务进程）；首次真正用到时才启动。
      // 需要旧行为时在设置里把 fb2k_proxy_warmup 设为 true
      if (localStorage.getItem('fb2k_proxy_warmup') === 'true') this._getProxyBase().catch(function() {});
      setInterval(function() {
        fetch('http://127.0.0.1:3001/ping').catch(function() {});
      }, 30000);
      window.addEventListener('pagehide', function() {
        navigator.sendBeacon('http://127.0.0.1:3001/shutdown');
      });
      var self2 = this;
      document.addEventListener('visibilitychange', function() {
        if (document.visibilityState !== 'visible') return;
        fetch('http://127.0.0.1:3001/ping').catch(function() {});
        var _proxyWasUsed = !!self2._cachedProxyBase;
        self2._cachedProxyBase = null;
        if (_proxyWasUsed || localStorage.getItem('fb2k_proxy_warmup') === 'true') {
          setTimeout(function() {
            self2._getProxyBase().catch(function() {});
          }, 500);
        }
      });
      this.bindProgress();
      this.bindVolume();
      this._bindControlBarMetrics();
      this.bindEvents();
      this.initBio();
      this.blockGlobalContextMenu();
      this._scheduleLibPreload();
      this._initStarryBackground();
      this._plColumns = this._loadPlColumns();
      var self = this;
      var plContainer = $('#playlistContainer');
      if (plContainer) {
        this._plContainer = plContainer;
        this._bindPlFollowTracking();
        this._plScrollReturnWatch();
        plContainer.addEventListener('mouseenter', function() { plContainer.classList.add('scb-hover'); });
        plContainer.addEventListener('mouseleave', function() { plContainer.classList.remove('scb-hover'); });
        this._plSelected = {};
        var _plCardClickTimer = null;
        var _plDblPending = false;
        var _plMdAlbum = null;
        var _plMdTime = 0;
        plContainer.addEventListener('mousedown', e => {
          if (e.button !== 0) return;
          var card = e.target.closest('.pl-album-card');
          if (!card) return;
          var now = Date.now();
          var album = card.dataset.album;
          if (_plMdAlbum != null && album === _plMdAlbum && (now - _plMdTime) < 350) {
            if (_plCardClickTimer) { clearTimeout(_plCardClickTimer); _plCardClickTimer = null; }
            _plMdAlbum = null;
            _plDblPending = true;
            var groups = this._plViewMode === 'albums' ? (this._plGridGroups || {}) : (this._plGroups || {});
            var g = groups[album];
            var ft = g && g.tracks && g.tracks.length ? (this._plItems ? this._plItems[g.tracks[0]] : null) : null;
            var idx = (ft && ft._rawIndex != null) ? ft._rawIndex : (g && g.tracks && g.tracks.length ? g.tracks[0] : null);
            if (!card.classList.contains('expanded')) this._togglePlAlbumCard(card);
            if (idx != null && !isNaN(idx)) {
              this._playLocalTrack(this._localPl(), idx);
            }
            return;
          }
          _plMdAlbum = album;
          _plMdTime = now;
        });
        plContainer.addEventListener('click', e => {
          var exTrack = e.target.closest('.ex-track');
          var card = e.target.closest('.pl-album-card');
          var group = e.target.closest('.pl-group-header');
          var track = e.target.closest('.pl-track');
          var ratingSpan = e.target.closest('span[data-col="rating"]');
          if (ratingSpan && track) {
            var rPath = track.dataset.path || '';
            if (rPath) {
              var previewR = parseInt(ratingSpan.getAttribute('data-preview'), 10) || 0;
              var curR = this._ratingCache && this._ratingCache[rPath] != null ? this._ratingCache[rPath] : 0;
              var newR = (previewR === 0 || previewR === curR) ? 0 : previewR;
              this._setTrackRating(rPath, newR, ratingSpan);
            }
            return;
          }
          if (_plDblPending) {
            _plDblPending = false;
            return;
          }
          if (exTrack) {
            if (_plCardClickTimer) { clearTimeout(_plCardClickTimer); _plCardClickTimer = null; }
            this._playPlExpandedTrack(exTrack);
            return;
          }
          if (card) {
            if (_plCardClickTimer) clearTimeout(_plCardClickTimer);
            _plCardClickTimer = setTimeout(() => {
              _plCardClickTimer = null;
              this._togglePlAlbumCard(card);
            }, 250);
            return;
          }
          // 分组头也在 pointerdown 里切换（见下），这里不再处理
          if (group) return;
          // 行交互统一在 pointerdown 里按数据身份（索引+路径）判定，不用 click：DOM 重建后 click/dblclick 会落到容器上，表现为点了没反应
          if (track) return;
        });
        plContainer.addEventListener('pointerdown', e => {
          if (e.button !== 0) return;
          if (e.target.closest('span[data-col="rating"]')) return;
          var groupEl = e.target.closest('.pl-group-header');
          if (groupEl) return;     // 分组头的按下/拖动/单击由 _plInitDragReorder 统一处理
          var track = e.target.closest('.pl-track');
          if (!track) return;
          var idx = parseInt(track.dataset.idx, 10);
          if (isNaN(idx)) return;
          var now = Date.now();
          var key = String(idx) + '|' + (track.dataset.path || '');
          var isDbl = this._plPtrKey === key &&
            (now - (this._plPtrTs || 0) < 500) &&
            Math.abs(e.clientX - (this._plPtrX || 0)) < 8 &&
            Math.abs(e.clientY - (this._plPtrY || 0)) < 8;
          this._plPtrKey = isDbl ? null : key;
          this._plPtrTs = isDbl ? 0 : now;
          this._plPtrX = e.clientX;
          this._plPtrY = e.clientY;
          if (isDbl) {
            this._plSelected = {};          // 双击播放：不把这首留在选中状态，否则播到下一首后它还显示为选中
            this._plLastIdx = idx;          // 仅保留为 Shift 连选的起点
            this._syncPlSelectionClasses();
            this._playLocalTrack(this._localPl(), idx);
            return;
          }
          this._plApplyPlSelection(idx, e.ctrlKey, e.shiftKey);
        });
        plContainer.addEventListener('mousemove', e => {
          var ratingSpan = e.target.closest('span[data-col="rating"]');
          if (this._ratingHoverSpan && this._ratingHoverSpan !== ratingSpan) {
            this._restoreRatingDisplay(this._ratingHoverSpan);
            this._ratingHoverSpan = null;
          }
          if (!ratingSpan) {
            plContainer.style.cursor = '';
            return;
          }
          var starEl = e.target.closest('.star');
          var previewR;
          if (starEl) {
            previewR = parseInt(starEl.dataset.n, 10) || 0;
          } else {
            var rect = ratingSpan.getBoundingClientRect();
            var x = e.clientX - rect.left;
            var starW = rect.width / 5;
            previewR = Math.min(5, Math.max(0, Math.floor(x / starW) + 1));
            if (x < starW * 0.4) previewR = 0;
          }
          ratingSpan.setAttribute('data-preview', previewR);
          ratingSpan.querySelectorAll('.star').forEach(function(s, idx) {
            var n = idx + 1;
            if (n <= previewR) {
              s.classList.add('active');
              s.textContent = '★';
            } else {
              s.classList.remove('active');
              s.textContent = '☆';
            }
          });
          this._ratingHoverSpan = ratingSpan;
          plContainer.style.cursor = 'pointer';
        });
        plContainer.addEventListener('mouseleave', () => {
          if (this._ratingHoverSpan) {
            this._restoreRatingDisplay(this._ratingHoverSpan);
            this._ratingHoverSpan = null;
          }
          plContainer.style.cursor = '';
        });
        var npRatingView = $('#view-nowplaying');
        if (npRatingView) {
          npRatingView.addEventListener('mousemove', e => {
            var ratingEl = e.target.closest('.np-rating');
            if (this._npRatingHover && this._npRatingHover !== ratingEl) {
              this._restoreNpRating(this._npRatingHover);
              this._npRatingHover = null;
            }
            if (!ratingEl || !ratingEl.dataset.path) return;
            var starEl = e.target.closest('.star');
            var previewR;
            if (starEl) {
              previewR = parseInt(starEl.dataset.n, 10) || 0;
            } else {
              var rect = ratingEl.getBoundingClientRect();
              var x = e.clientX - rect.left;
              var starW = rect.width / 5;
              previewR = Math.min(5, Math.max(0, Math.floor(x / starW) + 1));
              if (x < starW * 0.4) previewR = 0;
            }
            ratingEl.querySelectorAll('.star').forEach(function(s, idx) {
              var n = idx + 1;
              if (n <= previewR) { s.classList.add('active'); s.textContent = '★'; }
              else { s.classList.remove('active'); s.textContent = '☆'; }
            });
            this._npRatingHover = ratingEl;
            ratingEl.style.cursor = 'pointer';
          });
          npRatingView.addEventListener('click', e => {
            var ratingEl = e.target.closest('.np-rating');
            if (!ratingEl || !ratingEl.dataset.path) return;
            var starEl = e.target.closest('.star');
            if (!starEl) return;
            e.stopPropagation();
            var newR = parseInt(starEl.dataset.n, 10) || 0;
            var path = ratingEl.dataset.path;
            var curR = this._ratingCache && this._ratingCache[path] != null ? this._ratingCache[path] : 0;
            if (newR === curR) newR = 0;
            this._setTrackRating(path, newR, null);
            this._updateNpRating(path);
          });
          npRatingView.addEventListener('mouseleave', () => {
            if (this._npRatingHover) {
              this._restoreNpRating(this._npRatingHover);
              this._npRatingHover = null;
            }
          });
        }
        plContainer.addEventListener('contextmenu', async e => {
          var group = e.target.closest('.pl-group-header');
          var tr = e.target.closest('.pl-track');
          var card = e.target.closest('.pl-album-card');
          var exTrack = e.target.closest('.ex-track');

          if (group || tr || card || exTrack) {
            e.preventDefault();
            e.stopPropagation();
          } else if (e.target.closest('#plScrollContent')) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }

          if (exTrack) {
            var exIdx = parseInt(exTrack.dataset.idx);
            if (isNaN(exIdx)) return;
            showPlaylistSelectionMenu(e, this.curPl, [exIdx]);
            return;
          }

          if (card) {
            var albumKey = card.dataset.album;
            if (!albumKey) return;
            try {
              var cardAllItems = self._plTrackData || (await invoke('playlist.getTracks', { playlist: self.curPl, start: 0, count: 99999 })).tracks || [];
              var grpG = (self._plGridGroups && self._plGridGroups[albumKey]) || null;
              var cardIdxs = (grpG && grpG.tracks ? grpG.tracks : []).map(function(i) {
                var t = self._plItems && self._plItems[i];
                return (t && t._rawIndex != null) ? t._rawIndex : i;
              });
              if (!cardIdxs.length) {
                var plainAlbum = (grpG && grpG.album) || albumKey.split('||')[0];
                cardAllItems.forEach(function(t, i) {
                  if (t && t.album === plainAlbum) cardIdxs.push(i);
                });
              }
              if (cardIdxs.length) {
                var cardRefreshItems = [{
                  label: '刷新此图',
                  _onClick: function() { self._refreshPlCardImage(card); },
                }];
                showPlaylistSelectionMenu(e, self.curPl, cardIdxs, cardRefreshItems);
              }
            } catch (err) {  }
            return;
          }

          if (group) {
            var groupAlbum = group.dataset.album;
            if (!groupAlbum) return;
            try {
              this._plSelected = {};
              var albumTrackIndices = [];
              var grpH = this._plGroups && this._plGroups[groupAlbum];
              if (grpH && grpH.tracks && grpH.tracks.length) {
                grpH.tracks.forEach(function(i) {
                  var t = self._plItems && self._plItems[i];
                  var raw = (t && t._rawIndex != null) ? t._rawIndex : i;
                  self._plSelected[raw] = true;
                  albumTrackIndices.push(raw);
                });
              } else if (this._plLayout) {
                for (var li = 0; li < this._plLayout.length; li++) {
                  var layItem = this._plLayout[li];
                  if (layItem.type === 'track' && layItem.album === groupAlbum) {
                    this._plSelected[layItem.index] = true;
                    albumTrackIndices.push(layItem.index);
                  }
                }
              }
              var sc2 = this._plScrollContent;
              if (sc2) {
                sc2.querySelectorAll('.pl-track').forEach(r => {
                  var ri = parseInt(r.dataset.idx);
                  r.classList.toggle('selected', !!this._plSelected[ri]);
                });
              }
              if (albumTrackIndices.length) {
                var grpRefreshItems = [{
                  label: '刷新此图',
                  _onClick: function() { self._refreshPlGroupCover(group); },
                }];
                showPlaylistSelectionMenu(e, this.curPl, albumTrackIndices, grpRefreshItems);
              }
            } catch (err) {  }
            return;
          }

          if (!tr) return;
          var idx = parseInt(tr.dataset.idx);
          if (isNaN(idx)) return;
          var selIndices;
          if (this._plSelected && this._plSelected[idx]) {
            selIndices = Object.keys(this._plSelected).map(Number);
          } else {
            selIndices = [idx];
          }
          showPlaylistSelectionMenu(e, this.curPl, selIndices);
        });
        document.addEventListener('keydown', function plSelectAll(e) {
          if (!e.ctrlKey || (e.key !== 'a' && e.key !== 'A')) return;
          var plSection = document.querySelector('#view-playlist.active');
          if (!plSection || !self._plLayout) return;
          e.preventDefault();
          self._plSelected = {};
          if (self._plLayout) {
            for (var i = 0; i < self._plLayout.length; i++) {
              if (self._plLayout[i].type === 'track') {
                self._plSelected[self._plLayout[i].index] = true;
              }
            }
          }
          var sc = self._plScrollContent;
          if (sc) {
            sc.querySelectorAll('.pl-track').forEach(function(r) {
              var ri = parseInt(r.dataset.idx);
              if (self._plSelected[ri]) r.classList.add('selected');
            });
          }
          self._syncHostSelection();
        });
        // Ctrl+C / Ctrl+X / Ctrl+V：在播放列表之间复制、移动曲目（粘贴时跳过目标列表里已有的）
        document.addEventListener('keydown', function plClip(e) {
          if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
          var k = String(e.key || '').toLowerCase();
          if (k !== 'c' && k !== 'x' && k !== 'v') return;
          if (!document.querySelector('#view-playlist.active')) return;
          var t = e.target;
          if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
          if (k !== 'v') { try { if (String(window.getSelection() || '').length) return; } catch (x) {} }
          e.preventDefault();
          if (k === 'v') self._plPasteTracks(); else self._plCopyTracks(k === 'x');
        });
        this._initPlColumnResize();
        this._plInitDragReorder(plContainer);
      }

      $('#btnNewPlaylist')?.addEventListener('click', async () => {
        const name = await fpPrompt(T('新播放列表名称:'));
        if (name) {
          var cr = await invoke('playlist.create', { name });
          await this.refreshPlList();
          // 焦点转到新列表（与下拉框手动切换走同一条路：清搜索/排序、设为活动列表、重画）
          var nidx = cr && (cr.index != null ? cr.index : cr.playlist);
          var psel = $('#playlistSelect');
          if (nidx != null && psel && [...psel.options].some(function(o) { return o.value === String(nidx); })) {
            psel.value = String(nidx);
            if (psel.onchange) psel.onchange();
          }
          toast('已创建', 'success');
        }
      });
      $('#btnDeletePlaylist')?.addEventListener('click', async () => {
        try {
          const list = plListFrom(await invoke('playlist.getAll'));
          const nonBuffer = list.filter(p => !this._isBufferPlName(p.name));
          if (nonBuffer.length <= 1) {
            toast('至少保留一个播放列表', 'error');
            return;
          }
          const curPl = list.find(p => p.index === this.curPl);
          const curName = curPl?.name || '';
          if (this._isBufferPlName(curName)) {
            toast('流媒体缓冲列表不可删除', 'error');
            return;
          }
          if (curName === '默认列表') {
            toast('默认列表不可删除', 'error');
            return;
          }
          if (await this._plProtBlock(this.curPl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) return;
        } catch (e) {}
        if (await fpConfirm(T('删除？'))) {
          await invoke('playlist.remove', { playlist: this.curPl });
          try {
            const arr = plListFrom(await invoke('playlist.getAll'));
            var defIdx = null;
            var defName = null;
            arr.forEach(function(pl) { if (defIdx === null && this._isDefaultPlName(pl.name)) { defIdx = pl.index; defName = String(pl.name); } }, this);

            if (defIdx != null) {
              this.curPl = defIdx;
              this._userPl = defIdx;
              this._savePl();
              this._plDeleteJumpGuard = Date.now() + 1200;
              await invoke('playlist.setActive', { playlist: defIdx }).catch(function() {});
              toast('已删除，切换至默认清单', 'success');
            } else {
              toast('已删除', 'success');
            }
          } catch (e) { toast('已删除', 'success'); }
          this.refreshPlList();
          this.refreshPl();
        }
      });
      $('#btnPlProtect')?.addEventListener('click', async () => {
        try {
          const arr = plListFrom(await invoke('playlist.getAll'));
          const cur = arr.find(p => String(p.index) === String(this.curPl));
          if (!cur || !cur.guid || this._isBufferPlName(cur.name)) return;
          if (this._isDefaultPlName(cur.name)) { toast(T('默认播放列表不能上锁'), 'error', 4000); return; }
          const on = this._protToggle(String(cur.guid));
          toast(on ? '已设为保护列表' : '已取消保护', 'success');
          this._updateProtBtn(arr);
        } catch (e) {}
      });
      $('#playlistSelect')?.addEventListener('change', () => { setTimeout(() => this._updateProtBtn(), 150); });
      $('#btnRenamePlaylist')?.addEventListener('click', async () => {
        const sel = $('#playlistSelect');
        const opt = sel?.selectedOptions?.[0];
        if (!opt || opt.getAttribute('data-buffer') === '1') { toast('流媒体缓冲列表不可重命名', 'error'); return; }
        const curName = String(opt.getAttribute('data-raw-name') || opt.textContent || '')
          .replace(/[⚡🔒\s\uFFFD]+$/g, '')
          .trim();
        const name = await fpPrompt(T('重命名播放列表:'), curName);
        if (name && name !== curName) {
          try {
            await invoke('playlist.rename', { playlist: this.curPl, name: name });
            this.refreshPlList();
            toast('已重命名', 'success');
          } catch (e) { toast('重命名失败', 'error'); }
        }
      });
      $('#btnPlayAll')?.addEventListener('click', async () => {
        if (this.plTrackCount > 0) {
          this._playLocalTrack(this._localPl(), this._plFirstVisibleIndex());
          toast('开始播放', 'success');
        }
      });
      $('#btnClearPlaylist')?.addEventListener('click', async () => {
        if (await this._plProtBlock(this.curPl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) return;
        try {
          const info = await invoke('playlist.isAutoplaylist', { playlist: this.curPl });
          if (info && info.isAutoplaylist) {
            if (await fpConfirm(T('此为智能列表，是否转为普通列表再清空？'))) {
              await invoke('playlist.removeAutoplaylist', { playlist: this.curPl });
              await invoke('playlist.clear', { playlist: this.curPl });
              toast('已清空', 'success');
              this.refreshPlList();
              this.refreshPl();
            }
          } else {
            if (await fpConfirm(T('清空？'))) { await invoke('playlist.clear', { playlist: this.curPl }); this.refreshPl(); toast('已清空', 'success'); }
          }
        } catch (e) { toast('清空失败', 'error'); }
      });
      this._plSearchQuery = '';
      this._plSearchMatches = {};
      this._plSearchCurrent = -1;
      this._plSearchOrder = [];
      var plSearchInput = $('#plSearch');
      var plSearchWrap = document.querySelector('.pl-search-wrap');
      if (plSearchInput) {
        var self = this;
        var _searchTimer = null;
        self._imeSafe(plSearchInput, function() {
          var q = plSearchInput.value.trim();
          if (plSearchWrap) plSearchWrap.classList.toggle('has-value', q.length > 0);
          clearTimeout(_searchTimer);
          _searchTimer = setTimeout(function() { self._plSearch(q); }, 200);
        });
        plSearchInput.addEventListener('keydown', function(e) {
          if (e.isComposing) return;
          if (e.key === 'Enter') { e.preventDefault(); self._plSearchNext(); }
          else if (e.key === 'Escape') { this.value = ''; if (plSearchWrap) plSearchWrap.classList.remove('has-value'); self._plSearch(''); this.blur(); }
        });
      }
      $('#plSearchClear')?.addEventListener('click', function() {
        if (plSearchInput) { plSearchInput.value = ''; plSearchInput.focus(); }
        if (plSearchWrap) plSearchWrap.classList.remove('has-value');
        self._plSearch('');
      });
      $('#btnAddFiles')?.addEventListener('click', () => this._plAddFilesDialog());
      $('#btnAddFolder')?.addEventListener('click', () => this._plAddFolderDialog());
      this._plViewMode = localStorage.getItem('fb2k_pl_view_mode') || 'list';
      // 组顺序不再是持久状态：显示永远按播放列表的真实顺序（组按首次出现的先后）。
      // “按组名/艺术家/日期/文件夹整理”是一次性命令，整理后写进播放列表（见 _plSortGroupsOnce）
      this._plSortBy = 'order';
      try { localStorage.removeItem('fb2k_pl_sort'); localStorage.removeItem('fb2k_pl_grid_sort'); } catch (e) {}
      // 分组方式（优先级高于排序）：none = 不分组（平铺）
      var savedGroup = localStorage.getItem('fb2k_pl_group');
      this._plGroupBy = (savedGroup === 'none' || savedGroup === 'artist' || savedGroup === 'albumartist' || savedGroup === 'folder') ? savedGroup : 'album';
      this._plGroupOptions = [
        { id: 'none',   name: '不分组' },
        { id: 'album',  name: '专辑' },
        { id: 'artist', name: '艺术家' },
        { id: 'albumartist', name: '专辑艺术家' },
        { id: 'folder', name: '文件夹' }
      ];
      // 组排序：只决定各个组之间的先后
      this._plSortOptions = [
        { id: 'album',  name: '专辑' },
        { id: 'artist', name: '艺术家' },
        { id: 'albumartist', name: '专辑艺术家' },
        { id: 'folder', name: '文件夹' },
        { id: 'date',   name: '日期' }
      ];
      var gs = parseInt(localStorage.getItem('fb2k_pl_grid_size'), 10);
      this._plGridSize = (isFinite(gs) && gs >= 140 && gs <= 400) ? gs : 220;
      document.documentElement.style.setProperty('--pl-grid-min', this._plGridSize + 'px');
      var gsInput = $('#plGridSize'), gsVal = $('#plGridSizeVal'), gsWrap = $('#plGridSizeWrap');
      if (gsInput) gsInput.value = this._plGridSize;
      if (gsVal) gsVal.textContent = this._plGridSize;
      if (gsInput) {
        gsInput.addEventListener('input', () => {
          var v = parseInt(gsInput.value, 10) || 220;
          if (gsVal) gsVal.textContent = v;
          document.documentElement.style.setProperty('--pl-grid-min', v + 'px');
          var exp = document.querySelectorAll('.pl-album-expanded');
          if (exp.length) {
            exp.forEach(function(e) { e.remove(); });
            document.querySelectorAll('.pl-album-card.expanded').forEach(function(c) { c.classList.remove('expanded'); });
          }
        });
        gsInput.addEventListener('change', () => {
          var v = parseInt(gsInput.value, 10) || 220;
          this._plGridSize = v;
          localStorage.setItem('fb2k_pl_grid_size', String(v));
          document.documentElement.style.setProperty('--pl-grid-min', v + 'px');
          if (this._plExpandedAlbum && this._plViewMode === 'albums') {
            this.refreshPl();
          }
        });
      }
      var syncGridSizeCtrl = function(mode) {
        if (gsWrap) gsWrap.style.display = (mode === 'albums') ? 'inline-flex' : 'none';
        var tb = document.getElementById('plToolbar') || document.querySelector('.view-toolbar');
        if (tb) tb.classList.toggle('pl-grid-mode', mode === 'albums');
        if (self && self._plScheduleDensity) self._plScheduleDensity();
      };
      syncGridSizeCtrl(this._plViewMode);
      this._initPlToolbarDensity();
      function syncViewBtns(mode) {
        var g = $('#btnPlViewGrid'), l = $('#btnPlViewList');
        if (g) g.classList.toggle('active', mode === 'albums');
        if (l) l.classList.toggle('active', mode === 'list');
      }
      syncViewBtns(this._plViewMode);
      $('#btnPlViewGrid')?.addEventListener('click', () => {
        this._plViewMode = 'albums';
        localStorage.setItem('fb2k_pl_view_mode', 'albums');
        syncViewBtns('albums');
        syncGridSizeCtrl('albums');
        this.refreshPl();
      });
      $('#btnPlViewList')?.addEventListener('click', () => {
        this._plViewMode = 'list';
        localStorage.setItem('fb2k_pl_view_mode', 'list');
        syncViewBtns('list');
        syncGridSizeCtrl('list');
        this.refreshPl();
      });
      this._syncPlSortLabel();
      $('#btnPlSort')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this._togglePlSortDropdown($('#btnPlSort'));
      });
      document.addEventListener('click', function() {
        var dd = $('#plSortDropdown');
        if (dd) dd.remove();
        var b = $('#btnPlSort');
        if (b) b.classList.remove('active');
      });
      $('#btnQueueSaveAs')?.addEventListener('click', async () => {
        try {
          const q = await invoke('queue.get');
          const hs = ((q && q.items) || []).map(it => libRowToHandle({ absolutePath: it.absolutePath || it.path, subsong: it.subsong })).filter(Boolean);
          if (!hs.length) { toast('队列为空', 'info'); return; }
          this._sendHandlesToNewPlaylist(hs, '播放队列');
        } catch (e) { toast('操作失败', 'error'); }
      });
      $('#btnClearQueue')?.addEventListener('click', async () => {
        await invoke('queue.clear'); this.refreshQueue(); toast('已清空', 'info');
      });

      var _plResizeTimer = null;
      window.addEventListener('resize', () => {
        if (this._plViewMode !== 'albums') return;
        if (!this._plExpandedAlbum) return;
        clearTimeout(_plResizeTimer);
        _plResizeTimer = setTimeout(() => {
          if (this._plViewMode !== 'albums' || !this._plExpandedAlbum) return;
          var _vk = window.innerWidth + 'x' + window.innerHeight;
          if (_vk === this._plGridBuiltKey) return;
          this._plGridBuiltKey = _vk;
          document.querySelectorAll('.pl-album-expanded').forEach(function(e) { e.remove(); });
          document.querySelectorAll('.pl-album-card.expanded').forEach(function(c) { c.classList.remove('expanded'); });
          this.refreshPl();
        }, 250);
      });

      $('#chkSidebarAutoHide')?.addEventListener('change', e => {
        this._setSidebarAutoHide(e.target.checked);
      });
      $('#chkClassicButtons')?.addEventListener('change', e => {
        this.showClassicButtons = e.target.checked;
        localStorage.setItem('fb2k_classic_btns', this.showClassicButtons);
        this._applyClassicButtons();
      });
      $('#chkCueFilter')?.addEventListener('change', e => { localStorage.setItem('fb2k_cue_filter', e.target.checked ? 'true' : 'false'); });
      $('#chkLibNativeMenu')?.addEventListener('change', e => {
        this.libNativeMenu = e.target.checked;
        localStorage.setItem('fb2k_lib_native_menu', this.libNativeMenu);
      });
      $('#chkPlLevelBadge')?.addEventListener('change', e => {
        this.plLevelBadge = e.target.checked;
        localStorage.setItem('fb2k_pl_level_badge', this.plLevelBadge);
        if (this._plViewMode === 'albums') this.refreshPl();
      });
      window.addEventListener('joy:badge', () => this._refreshCodecBadges());
      $('#chkCodecIcon')?.addEventListener('change', e => {
        this.codecIcon = e.target.checked;
        localStorage.setItem('fb2k_codec_icon', this.codecIcon);
        this._refreshCodecBadges();
      });
      $('#chkIsoGenXml')?.addEventListener('change', e => {
        this.isoGenXml = e.target.checked;
        localStorage.setItem('fb2k_iso_gen_xml', this.isoGenXml);
      });
      try {
        var _mtr = $('#menuTrMount'), _mtrChk = $('#chkMenuTr');
        if (_mtr && _mtrChk && window.FPrismMenuI18n) {
          var MT = window.FPrismMenuI18n;
          var _mtrDraw = function() {
            _mtr.hidden = !_mtrChk.checked;
            if (!_mtrChk.checked) return;
            var a = document.activeElement; if (a && _mtr.contains(a)) return;
            MT.render(_mtr);
          };
          _mtrChk.checked = MT.enabled();
          _mtrChk.addEventListener('change', function() { MT.setEnabled(_mtrChk.checked); _mtrDraw(); });
          _mtrDraw();
          MT.subscribe(_mtrDraw);
          if (window.FPrismI18n && window.FPrismI18n.subscribe) window.FPrismI18n.subscribe(_mtrDraw);
        }
      } catch (ex) {}
      $('#chkWinSnap')?.addEventListener('change', e => {
        localStorage.setItem('fb2k_win_snap', e.target.checked ? 'true' : 'false');
      });
      $('#chkEnableVideo')?.addEventListener('change', e => {
        this.enableVideo = e.target.checked;
        localStorage.setItem('fb2k_enable_video', this.enableVideo);
        this._toggleVideoNav(this.enableVideo);
      });
      $('#chkShowSpectrum')?.addEventListener('change', e => {
        setTimeout(() => this._syncSpectrumColorGate(), 0);
        this.showSpectrum = e.target.checked;
        var effective = this.barMode;
        if (effective === 'auto') {
          var activeView = $('.view.active');
          effective = (activeView && activeView.id === 'view-nowplaying') ? 'titlebar' : 'controlbar';
        }
        this.updateControlBarSpectrum(effective);
        localStorage.setItem('fb2k_show_spec', this.showSpectrum);
      });
      $('#selSpectrumCbDir')?.addEventListener('change', e => {
        this.spectrumCbDir = e.target.value;
        localStorage.setItem('fb2k_spec_cb_dir', this.spectrumCbDir);
      });
      $('#selSpectrumBands')?.addEventListener('change', e => {
        this.spectrumBands = parseInt(e.target.value);
        localStorage.setItem('fb2k_spec_bands', this.spectrumBands);
        if (this.spectrumActive) { this.stopSpectrum(); this.startSpectrum(); }
      });
      $('#colorSpectrumBase')?.addEventListener('input', e => {
        var hex = e.target.value;
        var r = parseInt(hex.slice(1,3), 16), g = parseInt(hex.slice(3,5), 16), b = parseInt(hex.slice(5,7), 16);
        var max = Math.max(r, g, b), min = Math.min(r, g, b);
        var hue = 0;
        if (max !== min) {
          var d = max - min;
          if (max === r) hue = ((g - b) / d + (g < b ? 6 : 0)) * 60;
          else if (max === g) hue = ((b - r) / d + 2) * 60;
          else hue = ((r - g) / d + 4) * 60;
        }
        this.spectrumBaseHue = Math.round(hue);
        localStorage.setItem('fb2k_spec_hue', this.spectrumBaseHue);
        localStorage.setItem('fb2k_spec_hex', hex);
        this._specInfoAt = 0;
      });
      $('#rangeSpectrumOpacity')?.addEventListener('input', e => {
        this.spectrumOpacity = parseInt(e.target.value) / 100;
        $('#lblSpectrumOpacity').textContent = Math.round(this.spectrumOpacity * 100) + '%';
        localStorage.setItem('fb2k_spec_opacity', this.spectrumOpacity);
        var cbCanvas = $('#cb-spectrum');
        if (cbCanvas) cbCanvas.style.opacity = this.spectrumOpacity;
        var npCanvas = $('#spectrumCanvas');
        if (npCanvas) npCanvas.style.opacity = this.spectrumOpacity;
        var fsCanvas = $('#fs-spectrum');
        if (fsCanvas) fsCanvas.style.opacity = this.spectrumOpacity;
        var specBgCanvas = $('#spectrumBgCanvas');
        if (specBgCanvas) specBgCanvas.style.opacity = this.spectrumOpacity;
      });
      $('#selSpectrumColorSrc')?.addEventListener('change', e => {
        this.spectrumColorSource = e.target.value;
        localStorage.setItem('fb2k_spec_colorsrc', this.spectrumColorSource);
        this._specInfoAt = 0;
      });
      function updateColorPickerVisibility() {
        var src = $('#selSpectrumColorSrc')?.value || 'custom';
        var picker = $('#colorSpectrumBase')?.closest('label');
        if (picker) picker.style.display = src === 'custom' ? '' : 'none';
      }
      $('#selSpectrumColorSrc')?.addEventListener('change', updateColorPickerVisibility);
      setTimeout(updateColorPickerVisibility, 0);

      $('#chkSpectrumLedStyle')?.addEventListener('change', e => {
        this.spectrumStyle = e.target.checked ? 'led' : 'bar';
        localStorage.setItem('fb2k_spec_style', this.spectrumStyle);
      });
      $('#chkSpectrumGlow')?.addEventListener('change', e => {
        this.spectrumGlow = e.target.checked;
        localStorage.setItem('fb2k_spec_glow', this.spectrumGlow);
      });
      var resetBtn = $('#btnResetSettings');
      if (resetBtn) {
        var resetArmed = false, resetTimer = null;
        var label = function(zh) {
          return (window.FPrismI18n && typeof window.FPrismI18n.t === 'function') ? window.FPrismI18n.t(zh) : zh;
        };
        var disarm = function() {
          resetArmed = false;
          resetBtn.textContent = label('全部恢复默认值');
          resetBtn.classList.remove('armed');
        };
        resetBtn.addEventListener('click', function() {
          if (!resetArmed) {
            resetArmed = true;
            resetBtn.textContent = label('再点一次确认恢复');
            resetBtn.classList.add('armed');
            clearTimeout(resetTimer);
            resetTimer = setTimeout(disarm, 4000);
            return;
          }
          clearTimeout(resetTimer);
          resetBtn.textContent = label('正在恢复…');
          resetBtn.disabled = true;
          this._resetAllSettings();
        }.bind(this));
      }
      $('#chkFsSpectrum')?.addEventListener('change', e => {
        setTimeout(() => this._syncSpectrumColorGate(), 0);
        this.fsSpectrum = e.target.checked;
        localStorage.setItem('fb2k_fs_spec', this.fsSpectrum ? 'true' : 'false');
        if (this._npFullscreen) {
          var _fs = document.getElementById('fs-spectrum');
          if (_fs) _fs.style.display = this.fsSpectrum ? 'block' : 'none';
          this._reconcileSpectrum();
        }
      });

      const savedTextBright = localStorage.getItem('fb2k_text_bright') || this._themeFactoryProfile(this.theme).fb2k_text_bright;
      const savedBgBright = localStorage.getItem('fb2k_bg_bright');

      const _adjustBrightness = (hex, factor) => {
        var r = parseInt(hex.slice(1, 3), 16);
        var g = parseInt(hex.slice(3, 5), 16);
        var b = parseInt(hex.slice(5, 7), 16);
        if (factor <= 1) {
          r = Math.round(r * factor);
          g = Math.round(g * factor);
          b = Math.round(b * factor);
        } else {
          var t = factor - 1;
          r = Math.round(r + (255 - r) * t);
          g = Math.round(g + (255 - g) * t);
          b = Math.round(b + (255 - b) * t);
        }
        return 'rgb(' + r + ',' + g + ',' + b + ')';
      };

      const applyBrightness = () => {
        const tb = parseInt($('#rangeTextBright')?.value || '100') / 100;
        const bb = parseInt($('#rangeBgBright')?.value || '100') / 100;
        const root = document.documentElement;

        if (tb === 1) {
          root.style.removeProperty('--text-primary');
          root.style.removeProperty('--text-secondary');
        } else {
          root.style.removeProperty('--text-primary');
          root.style.removeProperty('--text-secondary');
          const cs = getComputedStyle(root);
          const origPrimary = cs.getPropertyValue('--text-primary').trim();
          const origSecondary = cs.getPropertyValue('--text-secondary').trim();
          root.style.setProperty('--text-primary', _adjustBrightness(origPrimary, tb));
          root.style.setProperty('--text-secondary', _adjustBrightness(origSecondary, tb));
        }

        const baseAlpha = this.blurBgEnabled ? (this._isLightTheme(this.theme) ? 0.8 : 0.2) : 1;
        const ba = Math.max(0.12, Math.min(1, baseAlpha * (0.5 + bb * 0.5)));
        root.style.setProperty('--bg-alpha', String(ba));
        var cardAlpha = Math.max(0.15, ba * 0.3);
        root.style.setProperty('--bg-card-alpha', String(cardAlpha));
        this._scheduleTrayMenu();
      };
      this._applyBrightness = applyBrightness;

      if (savedTextBright) { $('#rangeTextBright').value = savedTextBright; }
      if (savedBgBright) { $('#rangeBgBright').value = savedBgBright; }
      applyBrightness();
      $('#lblTextBright').textContent = $('#rangeTextBright').value + '%';
      $('#lblBgBright').textContent = $('#rangeBgBright').value + '%';
      $('#rangeTextBright')?.addEventListener('input', e => {
        $('#lblTextBright').textContent = e.target.value + '%';
        localStorage.setItem('fb2k_text_bright', e.target.value);
        applyBrightness();
      });
      $('#rangeBgBright')?.addEventListener('input', e => {
        $('#lblBgBright').textContent = e.target.value + '%';
        localStorage.setItem('fb2k_bg_bright', e.target.value);
        applyBrightness();
      });

      var _legacyFontScale = localStorage.getItem('fb2k_font_scale');
      if (_legacyFontScale !== null) {
        if (localStorage.getItem('fb2k_ui_scale') === null) {
          var _fsV = parseInt(_legacyFontScale, 10);
          if (isFinite(_fsV) && _fsV !== 100) {
            localStorage.setItem('fb2k_ui_scale', Math.max(75, Math.min(150, _fsV)));
          }
        }
        localStorage.removeItem('fb2k_font_scale');
      }

      var savedUiScale = localStorage.getItem('fb2k_ui_scale');
      var _rngUi = $('#rangeUiScale');
      var _lblUi = $('#lblUiScale');
      if (_rngUi && savedUiScale) { _rngUi.value = savedUiScale; }
      if (_lblUi) { _lblUi.textContent = (savedUiScale || '100') + '%'; }
      this._uiPct = (parseInt(savedUiScale, 10) >= 50 && parseInt(savedUiScale, 10) <= 300) ? parseInt(savedUiScale, 10) : 100;
      if (window.UiScale) {
        window.UiScale.init({
          getPercent: function () { return localStorage.getItem('fb2k_ui_scale'); }
        });

        var _presetBtns = $$('#view-settings [data-ui-scale]');
        var _syncPresetUI = function (pct) {
          _presetBtns.forEach(function (b) {
            b.classList.toggle('active', parseInt(b.getAttribute('data-ui-scale'), 10) === parseInt(pct, 10));
          });
        };
        var _lastUiScale = null;
        var _commitUiScale = function (pct) {
          pct = parseInt(pct, 10);
          if (isNaN(pct) || pct < window.UiScale.MIN || pct > window.UiScale.MAX) pct = window.UiScale.DEFAULT;
          if (_rngUi) _rngUi.value = pct;
          if (_lblUi) _lblUi.textContent = pct + '%';
          _syncPresetUI(pct);
          if (pct === _lastUiScale) return;
          _lastUiScale = pct;
          localStorage.setItem('fb2k_ui_scale', pct);
          window.UiScale.apply(pct);
          App._applyWindowMinSize(pct);
        };

        _rngUi?.addEventListener('input', e => { if (_lblUi) _lblUi.textContent = e.target.value + '%'; });
        _rngUi?.addEventListener('change', e => { _commitUiScale(e.target.value); });
        _rngUi?.addEventListener('keyup', e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' ||
              e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown' ||
              e.key === 'Home' || e.key === 'End') _commitUiScale(e.target.value);
        });
        _presetBtns.forEach(function (b) {
          b.addEventListener('click', function () { _commitUiScale(b.getAttribute('data-ui-scale')); });
        });
        _syncPresetUI(_rngUi ? _rngUi.value : (savedUiScale || window.UiScale.DEFAULT));
      }

      this._loadPlaySettings();
      $('#chkFollowCursor')?.addEventListener('change', e => {
        invoke('config.setCursorFollowPlayback', { enabled: e.target.checked }).catch(() => {});
      });

      this._initTray();
      $('#chkUseTray')?.addEventListener('change', e => {
        this._applyTray(e.target.checked);
      });
      $('#chkCursorFollowPlayback')?.addEventListener('change', e => {
        invoke('config.setPlaybackFollowCursor', { enabled: e.target.checked }).catch(() => {});
      });
      $('#selReplaygain')?.addEventListener('change', e => {
        invoke('config.setReplaygainMode', { mode: parseInt(e.target.value) }).catch(() => {});
      });

      $('#selTheme')?.addEventListener('change', e => {
        this.setTheme(e.target.value);
      });

      var _langSel = $('#selLang');
      if (_langSel) {
        _langSel.value = (window.FPrismI18n && window.FPrismI18n.mode) || 'auto';
        _langSel.addEventListener('change', e => {
          if (!window.FPrismI18n) return;
          window.FPrismI18n.setMode(e.target.value);
          try { if (window.FPrismStorage && window.FPrismStorage.flushNow) window.FPrismStorage.flushNow(); } catch (err) {}
          setTimeout(function () { try { location.reload(); } catch (err) {} }, 500);
        });
      }
      if (window.FPrismI18n && typeof window.FPrismI18n.subscribe === 'function') {
        window.FPrismI18n.subscribe(() => {
          var sels = document.querySelectorAll('select');
          for (var i = 0; i < sels.length; i++) {
            if (sels[i].dataset && sels[i].dataset.customSelect) this._refreshCustomSelect(sels[i]);
          }
        });
      }

      $('#chkBlurBg')?.addEventListener('change', e => {
        this.blurBgEnabled = e.target.checked;
        localStorage.setItem('fb2k_blur_bg', this.blurBgEnabled);
        $('#rangeBlurBg').disabled = !this.blurBgEnabled;
        var selBg = $('#selBgSource');
        if (selBg) selBg.disabled = !this.blurBgEnabled;
        this._updateBgOpacityVisibility();
        this.updateBackground();
      });
      $('#selBgSource')?.addEventListener('change', e => {
        this.bgSource = e.target.value === 'artist' ? 'artist' : 'cover';
        localStorage.setItem('fb2k_bg_source', this.bgSource);
        this.blurBgAmount = this._defaultBlurForBgSource(this.bgSource);
        localStorage.setItem('fb2k_blur_bg_amount', this.blurBgAmount);
        var rangeEl = $('#rangeBlurBg');
        if (rangeEl) rangeEl.value = this.blurBgAmount;
        var lblEl = $('#lblBlurBgVal');
        if (lblEl) lblEl.textContent = this.blurBgAmount + '%';
        this._updateBgOpacityVisibility();
        this.updateBackground();
      });
      $('#rangeBlurBg')?.addEventListener('input', e => {
        this.blurBgAmount = parseInt(e.target.value);
        localStorage.setItem('fb2k_blur_bg_amount', this.blurBgAmount);
        $('#lblBlurBgVal').textContent = this.blurBgAmount + '%';
        this.updateBackground();
      });
      $('#rangeBgOpacity')?.addEventListener('input', e => {
        this.bgOpacity = parseInt(e.target.value, 10);
        localStorage.setItem('fb2k_bg_opacity', this.bgOpacity);
        $('#lblBgOpacityVal').textContent = this.bgOpacity + '%';
        this.updateBackground();
      });
      $('#chkBlend')?.addEventListener('change', e => {
        this.blendEnabled = e.target.checked;
        localStorage.setItem('fb2k_blend', this.blendEnabled);
        $('#chkBlendAuto').disabled = !this.blendEnabled;
        $('#colorBlend').disabled = !this.blendEnabled;
        $('#rangeBlend').disabled = !this.blendEnabled;
        this.updateBackground();
      });
      $('#colorBlend')?.addEventListener('input', e => {
        const hex = e.target.value;
        const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
        this.blendColor = `rgba(${r},${g},${b},${this.blendOpacity/100})`;
        localStorage.setItem('fb2k_blend_color', this.blendColor);
        localStorage.setItem('fb2k_blend_hex', hex);
        this.updateBackground();
      });
      $('#rangeBlend')?.addEventListener('input', e => {
        this.blendOpacity = parseInt(e.target.value);
        const hex = $('#colorBlend')?.value || '#878787';
        const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
        this.blendColor = `rgba(${r},${g},${b},${this.blendOpacity/100})`;
        localStorage.setItem('fb2k_blend_opacity', this.blendOpacity);
        localStorage.setItem('fb2k_blend_color', this.blendColor);
        $('#lblBlendVal').textContent = this.blendOpacity + '%';
        this.updateBackground();
      });
      $('#chkBlendAuto')?.addEventListener('change', e => {
        this.blendAuto = e.target.checked;
        localStorage.setItem('fb2k_blend_auto', this.blendAuto);
        this.updateBackground();
      });

      // 强调色：自动 / 默认 / 自选
      var _am = $('#selAccentMode'), _ac = $('#colorAccent');
      if (_am) {
        _am.value = localStorage.getItem('fb2k_accent_mode') || 'auto';
        this._refreshCustomSelect(_am);
        _am.addEventListener('change', e => {
          localStorage.setItem('fb2k_accent_mode', e.target.value);
          this._applyAccent();
        });
      }
      if (_ac) {
        _ac.value = localStorage.getItem('fb2k_accent_hex') || '#acacac';
        _ac.addEventListener('input', e => {
          localStorage.setItem('fb2k_accent_hex', e.target.value);
          localStorage.setItem('fb2k_accent_mode', 'custom');
          if (_am) _am.value = 'custom';
          this._applyAccent();
        });
      }
      // 启动时按已保存的强调色设置立即应用一次（否则要等换歌或动设置才生效）
      this._applyAccent();
      // 列表自动定位到正在播放（默认关）
      var _fp = $('#chkFollowPlaying');
      if (_fp) {
        _fp.checked = this._followOn();
        _fp.addEventListener('change', e => this.setFollow(e.target.checked));
      }
      // 播放页右上圆点、歌词小工具：自动隐藏
      var _nt = $('#chkNpToolsAutoHide');
      var _ntOn = localStorage.getItem('fb2k_np_tools_autohide') === 'true';
      document.body.classList.toggle('np-tools-autohide', _ntOn);
      // 自动隐藏时：鼠标进入播放页顶部 64px 区域，整排小工具一起显示（不必精确对准小按钮）
      var _npv = document.getElementById('view-nowplaying');
      if (_npv && !_npv._toolsZoneBound) {
        _npv._toolsZoneBound = true;
        _npv.addEventListener('mousemove', function(ev) {
          if (!document.body.classList.contains('np-tools-autohide')) return;
          var inZone = (ev.clientY - _npv.getBoundingClientRect().top) < 64;
          if (inZone !== _npv.classList.contains('np-tools-show')) _npv.classList.toggle('np-tools-show', inZone);
        }, { passive: true });
        _npv.addEventListener('mouseleave', function() { _npv.classList.remove('np-tools-show'); });
      }
      if (_nt) {
        _nt.checked = _ntOn;
        _nt.addEventListener('change', e => {
          localStorage.setItem('fb2k_np_tools_autohide', e.target.checked ? 'true' : 'false');
          document.body.classList.toggle('np-tools-autohide', e.target.checked);
        });
      }
      // 隐藏滚动条（默认显示）
      var _hs = $('#chkHideScrollbar');
      var _hsOn = localStorage.getItem('fb2k_hide_scrollbar') === 'true';
      document.body.classList.toggle('hide-scrollbar', _hsOn);
      document.documentElement.classList.toggle('hide-scrollbar', _hsOn);
      if (_hs) {
        _hs.checked = _hsOn;
        _hs.addEventListener('change', e => {
          localStorage.setItem('fb2k_hide_scrollbar', e.target.checked ? 'true' : 'false');
          document.body.classList.toggle('hide-scrollbar', e.target.checked);
          document.documentElement.classList.toggle('hide-scrollbar', e.target.checked);
        });
      }
      // 不使用悬停提示：关闭自定义提示（data-tip），并把原生 title 提示摘掉（鼠标移过时摘，关掉开关时还原）
      var _nt = $('#chkNoTips');
      var _ntOn = localStorage.getItem('fb2k_no_tips') === 'true';
      document.body.classList.toggle('no-tips', _ntOn);
      if (_nt) {
        _nt.checked = _ntOn;
        _nt.addEventListener('change', e => {
          localStorage.setItem('fb2k_no_tips', e.target.checked ? 'true' : 'false');
          document.body.classList.toggle('no-tips', e.target.checked);
          if (e.target.checked) {
            var _q = document.querySelector('.quick-tip.show'); if (_q) _q.classList.remove('show');
          } else {
            document.querySelectorAll('[data-title-off]').forEach(function(x) { x.title = x.getAttribute('data-title-off'); x.removeAttribute('data-title-off'); });
          }
        });
      }
      document.body.addEventListener('mouseover', function(ev) {
        if (!document.body.classList.contains('no-tips')) return;
        var el = ev.target.closest && ev.target.closest('[title]');
        while (el) {
          if (el.title) { el.setAttribute('data-title-off', el.title); el.title = ''; }
          el = el.parentElement && el.parentElement.closest('[title]');
        }
      }, true);
      // 歌词保存位置（自动下载歌词后写到哪）
      var _ls = $('#selLyricSave');
      var _lsv = localStorage.getItem('fb2k_lyric_save');
      if (_lsv !== 'embedded' && _lsv !== 'trackdir') _lsv = 'folder';
      var _applyLyricSave = function(v) {
        try { if (window.autoLyricsConfig) window.autoLyricsConfig.set('saveMode', v); } catch (e) {}
      };
      _applyLyricSave(_lsv);
      if (_ls) {
        _ls.value = _lsv;
        this._refreshCustomSelect(_ls);
        _ls.addEventListener('change', e => {
          localStorage.setItem('fb2k_lyric_save', e.target.value);
          _applyLyricSave(e.target.value);
        });
      }
      // 启动时显示的页面
      var _sv = $('#selStartView');
      if (_sv) {
        var _svv = localStorage.getItem('fb2k_start_view');
        _sv.value = ['library', 'playlist', 'last'].indexOf(_svv) >= 0 ? _svv : 'nowplaying';
        // 同步一份到真实 localStorage，供下次启动在首帧前读取（旧配置也会补上）
        try { window.localStorage.setItem('fp_start_eff', _sv.value === 'last' ? (localStorage.getItem('fb2k_last_view') || 'nowplaying') : _sv.value); } catch (err) {}
        this._refreshCustomSelect(_sv);
        _sv.addEventListener('change', e => {
          localStorage.setItem('fb2k_start_view', e.target.value);
          var eff = e.target.value === 'last' ? (localStorage.getItem('fb2k_last_view') || 'nowplaying') : e.target.value;
          try { window.localStorage.setItem('fp_start_eff', eff); } catch (err) {}
        });
      }
      // 只使用小控件：播放列表工具栏固定用图标按钮
      var _cc = $('#chkCompactCtl');
      if (_cc) {
        _cc.checked = localStorage.getItem('fb2k_compact_only') === 'true';
        _cc.addEventListener('change', e => {
          localStorage.setItem('fb2k_compact_only', e.target.checked ? 'true' : 'false');
          this._plUpdateToolbarDensity(true);
          if (this._libCfgUpdate) this._libCfgUpdate();
        });
      }
      // 左边栏显示模式
      var _sm = $('#selSidebarMode');
      if (_sm) {
        _sm.value = localStorage.getItem('fb2k_sidebar_mode') === 'icons' ? 'icons' : 'text';
        this._refreshCustomSelect(_sm);
        _sm.addEventListener('change', e => {
          localStorage.setItem('fb2k_sidebar_mode', e.target.value === 'icons' ? 'icons' : 'text');
          this._applySidebarMode();
        });
      }
      this._applySidebarMode();
      // 媒体库“媒体库配置”按钮：与标题同一行放不下时收成图标；设置里勾了“只使用小控件”则一直是图标
      (function(self) {
        var libView = document.getElementById('view-library');
        if (!libView) return;
        var busy = false;
        var update = function() {
          if (busy || !libView.offsetWidth) return;
          busy = true;
          try {
            var bar = libView.querySelector('.lib-toolbar'), h2 = libView.querySelector('.view-header h2');
            var wrapped = function() { return bar && h2 && bar.offsetTop > h2.offsetTop + 4; };
            // 量“带文字时的自然宽度”：先关掉过渡动画并去掉图标化，量完再决定
            libView.classList.add('lib-measuring');
            libView.classList.remove('lib-cfg-compact', 'lib-tabs-icons', 'lib-search-collapsed', 'lib-search-expanded');
            var compactOnly = localStorage.getItem('fb2k_compact_only') === 'true';
            var hdr = libView.querySelector('.view-header'), line = libView.querySelector('.tabs-line');
            // 先缩按钮、最后才换行：左边（标题，或筛选按钮 + 路径选项 + 搜索框排成一行）要的宽度 + 间隙 + 右边“定位 + 四个标签”带文字的宽度，
            // 超过标题区宽度，就把标签和“库配置 / 库检查”一起收成图标；收成图标还放不下，才轮到搜索框换行
            var tight = false;
            if (hdr && line) {
              var h2 = hdr.querySelector('h2'), row2 = libView.querySelectorAll('.lib-tb-row')[1];
              var leftMin = h2 ? h2.scrollWidth : 0;
              if (row2) {
                var kids = [].filter.call(row2.children, function(k) { return k.offsetWidth > 0; });
                var rowGap = parseFloat(getComputedStyle(row2).columnGap) || 0;
                var oneLine = kids.reduce(function(s, k) { return s + k.offsetWidth; }, 0) + rowGap * Math.max(0, kids.length - 1);
                leftMin = Math.max(leftMin, oneLine);
              }
              tight = leftMin + 10 + line.getBoundingClientRect().width > hdr.getBoundingClientRect().width + 0.5;
            }
            if (compactOnly || tight) {
              libView.classList.add('lib-tabs-icons', 'lib-cfg-compact');
            } else if (wrapped()) {
              libView.classList.add('lib-cfg-compact');
              if (wrapped()) libView.classList.remove('lib-cfg-compact');
            }
            // 收成图标后左边一整行（含搜索框）还是放不下：搜索框收成放大镜，不换行
            var searchTight = false;
            if (hdr && line) {
              var r2 = libView.querySelectorAll('.lib-tb-row')[1];
              if (r2) {
                var ks = [].filter.call(r2.children, function(k) { return k.offsetWidth > 0; });
                var rg = parseFloat(getComputedStyle(r2).columnGap) || 0;
                var one = ks.reduce(function(s, k) { return s + k.offsetWidth; }, 0) + rg * Math.max(0, ks.length - 1);
                searchTight = one + 10 + line.getBoundingClientRect().width > hdr.getBoundingClientRect().width + 0.5;
              }
            }
            libView.classList.toggle('lib-search-collapsed', searchTight);
            if (searchTight && self._libSearchExpanded === true) libView.classList.add('lib-search-expanded');
            else if (!searchTight) self._libSearchExpanded = false;
            var _st = document.getElementById('btnLibSearchToggle'), _si = document.getElementById('libSearch');
            if (_st && _si) _st.classList.toggle('active', !!_si.value);
            void libView.offsetWidth;   // 在关着过渡的状态下先算出最终样式，再放开过渡：否则每次量完都会从“带文字”动画过渡到图标，缩放时就一直闪
            libView.classList.remove('lib-measuring');
          } catch (e) {}
          busy = false;
        };
        // 搜索框宽度 = “全部”按钮 + 间隙 + “路径”选项（文件夹视图里有路径选项时）：换行后上下左右边对齐，一行也放得更紧凑，迟一点才换行
        var syncSw = function() {
          var fb = document.getElementById('libFilterBtn'), po = document.getElementById('libPathOpt');
          var gap = parseFloat(getComputedStyle(fb && fb.parentNode || libView).columnGap) || 0;
          var w = (fb && fb.offsetWidth && po && po.offsetWidth) ? fb.offsetWidth + gap + po.offsetWidth : 0;
          libView.style.setProperty('--lib-sw', w ? w + 'px' : '');
          if (!w) libView.style.removeProperty('--lib-sw');
        };
        if (typeof ResizeObserver === 'function') {
          var _swRo = new ResizeObserver(syncSw);
          ['libFilterBtn', 'libPathOpt'].forEach(function(id) { var el = document.getElementById(id); if (el) _swRo.observe(el); });
        }
        syncSw();
        var _tg = document.getElementById('btnLibSearchToggle'), _in = document.getElementById('libSearch');
        var _collapse = function() {
          if (!self._libSearchExpanded) return;
          if (_in && (_in.value || document.activeElement === _in)) return;
          self._libSearchExpanded = false;
          update();
        };
        if (_tg && _in) {
          _tg.addEventListener('click', function() { self._libSearchExpanded = true; update(); _in.focus(); });
          _in.addEventListener('blur', function() { setTimeout(_collapse, 200); });
          _in.addEventListener('keydown', function(e) { if (e.key === 'Escape' && !e.isComposing && !_in.value) _collapse(); });
          _in.addEventListener('input', function() { _tg.classList.toggle('active', !!_in.value); });
        }
        self._libCfgUpdate = update;
        if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(libView);
        window.addEventListener('resize', update);
      })(this);
      // 曲目搜索行：搜索框被挤到太窄时，“使用提示 / 语法提示”两个按钮收成只剩“?”
      (function() {
        var row = document.querySelector('#view-search .search-row');
        var input = document.getElementById('searchInput');
        if (!row || !input) return;
        var toggles = row.querySelectorAll('.sh-toggle');
        var labels = Array.prototype.map.call(toggles, function(el) { return el.textContent; });
        var update = function() {
          if (!row.offsetWidth) return;
          row.classList.remove('sr-compact');
          var tight = input.offsetWidth < 280;
          if (tight) row.classList.add('sr-compact');
          Array.prototype.forEach.call(toggles, function(el, i) {
            if (tight && !el.getAttribute('title')) { el.setAttribute('title', el.textContent.replace(/^[?？]\s*/, '')); el.dataset.srTitle = '1'; }
            else if (!tight && el.dataset.srTitle) { el.removeAttribute('title'); delete el.dataset.srTitle; }
          });
        };
        if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(row);
        window.addEventListener('resize', update);
      })();
      // 手动定位：按钮 + Ctrl+J
      document.addEventListener('click', e => {
        if (!e.target.closest) return;
        if (e.target.closest('#btnPlLocate')) this._locateInPlaylistEnsure();
        else if (e.target.closest('#btnLibLocate')) this._locateInLibrary();
        else if (e.target.closest('#btnLibConfig')) this.runMediaLibraryConfig();
        else if (e.target.closest('#btnLibReadTags')) this._libReadAllTags();
        else if (e.target.closest('#btnSearchExpandAll')) this._searchExpandAll();
        else if (e.target.closest('#btnSearchCollapseAll')) this._searchCollapseAll();
      });
      document.addEventListener('keydown', e => {
        if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'j' || e.key === 'J')) {
          e.preventDefault();
          this._onLocateClick();
        }
      });

      $('#selTheme').value = this.theme;
      $('#chkBlurBg').checked = this.blurBgEnabled;
      var selBgInit = $('#selBgSource');
      if (selBgInit) {
        selBgInit.value = this.bgSource === 'artist' ? 'artist' : 'cover';
        selBgInit.disabled = !this.blurBgEnabled;
      }
      $('#rangeBlurBg').value = this.blurBgAmount;
      $('#lblBlurBgVal').textContent = this.blurBgAmount + '%';
      $('#rangeBlurBg').disabled = !this.blurBgEnabled;
      var rangeOpInit = $('#rangeBgOpacity');
      if (rangeOpInit) rangeOpInit.value = this.bgOpacity;
      var lblOpInit = $('#lblBgOpacityVal');
      if (lblOpInit) lblOpInit.textContent = this.bgOpacity + '%';
      this._updateBgOpacityVisibility();
      $('#chkBlend').checked = this.blendEnabled;
      (function() {
        var c = document.createElement('canvas');
        c.width = 256; c.height = 256;
        var ctx = c.getContext('2d');
        var imgData = ctx.createImageData(256, 256);
        var data = imgData.data;
        for (var i = 0; i < data.length; i += 4) {
          var v = Math.random() * 255 | 0;
          data[i] = data[i+1] = data[i+2] = v;
          data[i+3] = 60;
        }
        ctx.putImageData(imgData, 0, 0);
        var grainUrl = c.toDataURL('image/png');
        $('#bg-grain').style.backgroundImage = 'url(' + grainUrl + ')';
        $('#bg-grain').style.backgroundRepeat = 'repeat';
      })();
      this.grainEnabled = localStorage.getItem('fb2k_grain') !== 'false';
      this.grainStrength = parseFloat(localStorage.getItem('fb2k_grain_str') || '0.3');
      $('#chkGrain').checked = this.grainEnabled;
      $('#rangeGrain').value = this.grainStrength;
      $('#rangeGrain').disabled = !this.grainEnabled;
      $('#lblGrainVal').textContent = Math.round(this.grainStrength * 100) + '%';
      $('#bg-grain').style.opacity = this.grainEnabled ? this.grainStrength : 0;
      $('#chkGrain')?.addEventListener('change', e => {
        this.grainEnabled = e.target.checked;
        localStorage.setItem('fb2k_grain', this.grainEnabled);
        $('#rangeGrain').disabled = !this.grainEnabled;
        $('#bg-grain').style.opacity = this.grainEnabled ? this.grainStrength : 0;
      });
      $('#rangeGrain')?.addEventListener('input', e => {
        this.grainStrength = parseFloat(e.target.value);
        localStorage.setItem('fb2k_grain_str', this.grainStrength);
        $('#lblGrainVal').textContent = Math.round(this.grainStrength * 100) + '%';
        $('#bg-grain').style.opacity = this.grainStrength;
      });
      this._initWinOpacity();
      const _hex = localStorage.getItem('fb2k_blend_hex') || '#878787';
      $('#colorBlend').value = _hex;
      $('#rangeBlend').value = this.blendOpacity;
      $('#lblBlendVal').textContent = this.blendOpacity + '%';
      $('#chkBlendAuto').checked = this.blendAuto;
      $('#chkBlendAuto').disabled = !this.blendEnabled;
      $('#colorBlend').disabled = !this.blendEnabled;
      $('#rangeBlend').disabled = !this.blendEnabled;

      $('#btnSettings')?.addEventListener('click', () => {
        invoke('misc.showPreferences').catch(() => {});
      });
      document.getElementById('btnLyricBar')?.addEventListener('click', function() {
        if (!window.FPLyricBar || !window.FPLyricBar.toggle) return;
        var on = window.FPLyricBar.toggle();
        if (window.toast) window.toast(on ? '歌词栏已开启' : '歌词栏已关闭', 'info');
      });
      document.getElementById('btnFacetView')?.addEventListener('click', async function() {
        var cmd = await resolveMenuCommand(
          [[/refacets/i], [/分面/]],
          { guid: '{4081D650-4673-456A-A1FB-D60753166E97}' });
        if (!cmd || !cmd.guid) return;
        var params = { guid: cmd.guid };
        if (cmd.subGuid) params.subGuid = cmd.subGuid;
        invoke('discovery.executeMainMenuCommand', params).catch(function() {});
      });

      (function() {
        var tipEl, timer, curEl;
        var body = document.body;

        function showTip(text, anchor) {
          if (!tipEl) {
            tipEl = document.createElement('div');
            tipEl.className = 'quick-tip';
            body.appendChild(tipEl);
          }
          tipEl.textContent = text;
          tipEl.classList.add('show');
          var r = anchor.getBoundingClientRect();
          var tw = tipEl.offsetWidth;
          var th = tipEl.offsetHeight;
          var left = r.left;
          var top = r.bottom + 6;
          if (top + th > window.innerHeight - 4) top = r.top - th - 6;
          if (left + tw > window.innerWidth - 4) left = window.innerWidth - tw - 4;
          if (left < 4) left = 4;
          tipEl.style.left = left + 'px';
          tipEl.style.top = top + 'px';
        }
        function hideTip() {
          if (tipEl) {
            tipEl.classList.remove('show');
            tipEl.textContent = '';
          }
          if (curEl) {
            curEl.title = curEl.getAttribute('data-title-backup') || '';
            curEl.removeAttribute('data-title-backup');
            curEl = null;
          }
        }

        body.addEventListener('mouseover', function(ev) {
          var el = ev.target.closest('[data-tip]');
          if (!el) { clearTimeout(timer); hideTip(); return; }
          if (el === curEl) return;
          hideTip();
          curEl = el;
          if (el.title) {
            el.setAttribute('data-title-backup', el.title);
            el.title = '';
          }
          clearTimeout(timer);
          timer = setTimeout(function() {
            if (body.classList.contains('no-tips')) return;
            var tipText = el.getAttribute('data-tip');
            // 控件上看得见的文字与提示完全相同 → 不再重复提示（图标模式 / 窄窗口里文字被隐藏时 innerText 为空，仍会提示）
            var vis = String(el.innerText || '').replace(/\s+/g, ' ').trim();
            if (vis && vis === String(tipText || '').replace(/\s+/g, ' ').trim()) return;
            showTip(tipText, el);
          }, 200);
        }, true);
        body.addEventListener('mouseout', function(ev) {
          var el = ev.target.closest('[data-tip]');
          if (el && (ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest('[data-tip]') === el)) return;
          clearTimeout(timer);
          hideTip();
        }, true);
        window.addEventListener('scroll', hideTip, true);
      })();

      let savedLayout = localStorage.getItem('fb2k_np_layout') || 'classic';
      if (savedLayout === 'folia') { savedLayout = 'classic'; localStorage.setItem('fb2k_np_layout', 'classic'); }   // Folia 布局已移除
      const npView = $('#view-nowplaying');
      if (npView) npView.dataset.layout = savedLayout;
      $$('.np-layout-dot').forEach(dot => {
        dot.classList.toggle('active', dot.dataset.layout === savedLayout);
        dot.addEventListener('click', () => {
          const visDots = $$('.np-layout-dot').filter(d => d.offsetParent !== null);
          const fromIdx = visDots.findIndex(d => d.classList.contains('active'));
          const toIdx = visDots.indexOf(dot);
          let dir = 0;
          if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) dir = toIdx > fromIdx ? 1 : -1;
          this._switchNpLayout(dot.dataset.layout, dir);
        });
      });
      const npDotBar = document.querySelector('.np-topbar');
      if (npDotBar) {
        let _npDotWheelLock = false;
        npDotBar.addEventListener('wheel', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (_npDotWheelLock) return;
          const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
          if (delta === 0) return;
          const dir = delta > 0 ? 1 : -1;
          const dots = $$('.np-layout-dot').filter(d => d.offsetParent !== null);
          if (dots.length < 2) return;
          const cur = dots.findIndex(d => d.classList.contains('active'));
          if (cur < 0) return;
          const next = (cur + dir + dots.length) % dots.length;
          this._switchNpLayout(dots[next].dataset.layout, dir);
          _npDotWheelLock = true;
          setTimeout(() => { _npDotWheelLock = false; }, 200);
        }, { passive: false });
      }
      if (savedLayout === 'lyrics' && window.loadLyricsLayout) {
        window.loadLyricsLayout().catch(e => {});
      }
      if (savedLayout === 'layout5' && window.loadLayout5) {
        window.loadLayout5().catch(e => {});
      }
      if (savedLayout === 'minimal' && window.loadFlyLyrics) {
        window.loadFlyLyrics().catch(e => {});
      }
      if (savedLayout === 'joy' && window.loadJoyLayout) {
        window.loadJoyLayout();
      }

      this.applyBarMode();

      invoke('playback.getPlaybackOrder').then(r => {
        if (r && r.order != null) { this.order = r.order; this.updateOrderBtn(r.order); }
      }).catch(() => {});

      const lastPl = localStorage.getItem('fb2k_last_playlist');
      if (lastPl !== null) this.curPl = parseInt(lastPl);
      const userPl = localStorage.getItem('fb2k_user_pl');
      if (userPl !== null) this._userPl = parseInt(userPl);
      await this.refreshPlList();
      this._restoreLocalPlOnStart();
      this._cleanupStaleMenuList();
      setTimeout(() => { this.refreshPl(); }, 100);
      await this.refreshTrack();
      this.pollTime();
      this.bindSearch();

      this._initCustomSelects();
    },
    loadBarSettings() {
      this.barMode = 'auto';
      this.showClassicButtons = localStorage.getItem('fb2k_classic_btns') === 'true';
      this.showSpectrum = localStorage.getItem('fb2k_show_spec') !== 'false';
      this.controlBarBottom = true;   // 控制栏固定在底部
      this.theme = localStorage.getItem('fb2k_theme') || 'dark';
      this.spectrumBands = parseInt(localStorage.getItem('fb2k_spec_bands')) || 64;
      this.spectrumColorSource = localStorage.getItem('fb2k_spec_colorsrc') === 'custom' ? 'custom' : 'theme';   // 旧版的 'cover' 视为跟随主题色
      this.spectrumBaseHue = parseInt(localStorage.getItem('fb2k_spec_hue')) || 200;
      this.spectrumOpacity = parseFloat(localStorage.getItem('fb2k_spec_opacity')) || parseFloat(this._themeFactoryProfile(this.theme).fb2k_spec_opacity) || 0.30;
      this.spectrumStyle = localStorage.getItem('fb2k_spec_style') || 'bar';
      this.spectrumGlow = localStorage.getItem('fb2k_spec_glow') === 'true';
      var _cbd = localStorage.getItem('fb2k_spec_cb_dir');
      this.spectrumCbDir = (_cbd === 'up' || _cbd === 'down') ? _cbd : 'center';   // 控制栏频谱方向（默认居中）
      this.fsSpectrum = localStorage.getItem('fb2k_fs_spec') === 'true';
      this.blurBgEnabled = localStorage.getItem('fb2k_blur_bg') !== 'false';
      this.bgSource = localStorage.getItem('fb2k_bg_source') === 'artist' ? 'artist' : 'cover';
      var storedBlurAmount = parseInt(localStorage.getItem('fb2k_blur_bg_amount'), 10);
      this.blurBgAmount = isNaN(storedBlurAmount) ? (this.bgSource === 'artist' ? 0 : 15) : storedBlurAmount;
      var storedBgOpacity = parseInt(localStorage.getItem('fb2k_bg_opacity'), 10);
      this.bgOpacity = isNaN(storedBgOpacity) ? 20 : Math.max(0, Math.min(100, storedBgOpacity));
      this.blendEnabled = localStorage.getItem('fb2k_blend') !== 'false';
      this.blendColor = localStorage.getItem('fb2k_blend_color') || 'rgba(135, 135, 135, 0.6)';
      var storedBlendOp = parseInt(localStorage.getItem('fb2k_blend_opacity'), 10);
      this.blendOpacity = isNaN(storedBlendOp) ? 60 : storedBlendOp;
      this.blendAuto = localStorage.getItem('fb2k_blend_auto') === 'true';
    },
    bindTopbar() {
      let _dragStartX = 0, _dragStartY = 0;
      $('#topbar')?.addEventListener('mousedown', e => {
        if (e.target.closest('.tb-btn') || e.target.closest('.cb-btn') || e.target.closest('#tb-menu-icon') || e.target.closest('#tb-now-link') || e.target.closest('#tb-np-info') || e.target.closest('#cb-controls') || (e.target.closest('#tb-controlbar') && document.body.dataset.cbBottom === 'true')) return;
        _dragStartX = e.clientX;
        _dragStartY = e.clientY;
        const onMove = (ev) => {
          if (Math.abs(ev.clientX - _dragStartX) > 4 || Math.abs(ev.clientY - _dragStartY) > 4) {
            document.removeEventListener('mousemove', onMove);
            invoke('window.startDrag').catch(() => {});
          }
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', () => document.removeEventListener('mousemove', onMove), { once: true });
      });
      $('#topbar')?.addEventListener('dblclick', e => {
        if (e.target.closest('.tb-btn') || e.target.closest('.cb-btn')) return;
        invoke('window.toggleMaximize').catch(() => {});
      });
      $('#topbar')?.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
      });
      // 右击标题栏的软件图标：在“当前主题”和“上一个主题”之间来回切换
      $('#tb-menu-icon')?.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        var back = null;
        try { back = localStorage.getItem('fb2k_theme_prev'); } catch (e2) {}
        var sel = $('#selTheme');
        if (!back || back === this.theme || !sel || !Array.prototype.some.call(sel.options, function(o) { return o.value === back; })) return;
        this.setTheme(back);
      });
      $('#tb-menu-icon')?.addEventListener('click', async e => {
        try {
          var { menuItems, cmdIdx } = await buildMainMenu();
          if (!menuItems.length) throw new Error('empty menu');
          this.showDomMainMenu(menuItems, cmdIdx, e);
        } catch (_) {
        }
      });
    },
    // 标题栏大头针：窗口始终置顶（记住选择）
    _setPin(on, noSave) {
      window.__fpPin = !!on;
      $$('.tb-pin').forEach(function(b) { b.classList.toggle('on', !!on); });
      if (!noSave) { try { localStorage.setItem('fb2k_pin', on ? 'true' : 'false'); } catch (e) {} }
      invoke('window.setAlwaysOnTop', { enabled: !!on }).catch(function() {});
    },
    bindTitlebarButtons() {
      try { if (localStorage.getItem('fb2k_pin') === 'true') this._setPin(true, true); } catch (e) {}
      $$('.tb-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const action = btn.dataset.action;
          if (action === 'pin') App._setPin(!window.__fpPin);
          else if (action === 'minimize') invoke('window.minimize').catch(() => {});
          else if (action === 'maximize') {
            invoke('window.toggleMaximize').then(r => {
              var m = App._pickMaxFlag(r);
              if (m === null) m = !App._winMax;      // 返回值里没有状态时，按上一次状态翻转
              App._syncMaxBtns(m);
            }).catch(() => {});
          } else if (action === 'close') invoke('window.close').catch(() => {});
        });
      });
      onEvent('window:stateChanged', (d) => {
        var m = this._pickMaxFlag(d);
        if (m !== null) this._syncMaxBtns(m);
      });
      // 启动时的初始状态：先按上次记住的状态显示（foobar2000 会按上次的窗口状态启动），
      // 再依次试几个可能提供窗口状态的接口，拿到明确答案就以它为准；都不支持就保持记住的状态
      var _stored = localStorage.getItem('fb2k_win_max');
      if (_stored === '1' || _stored === '0') this._syncMaxBtns(_stored === '1');
      var _self = this;
      (async function() {
        var apis = ['window.isMaximized', 'window.getState', 'window.getWindowState', 'window.getBounds'];
        for (var i = 0; i < apis.length; i++) {
          try {
            var r = await invoke(apis[i]);
            var m = _self._pickMaxFlag(r);
            if (m !== null) { _self._syncMaxBtns(m); return; }
          } catch (e) {}
        }
      })();
    },
    // 从事件载荷/调用返回值里取“是否最大化”，取不到返回 null
    _pickMaxFlag: function(d) {
      if (typeof d === 'boolean') return d;
      if (!d || typeof d !== 'object') return null;
      var v = d.isMaximized, k;
      if (typeof v !== 'boolean') v = d.maximized;
      if (typeof v === 'boolean') return v;
      k = String(d.state || d.windowState || d.mode || '').toLowerCase();
      if (k) return k.indexOf('maxim') >= 0;
      return null;
    },
    // 最大化 / 还原按钮：图标、悬停提示、title 一起切换（还原图标缺失时用内置的双方框）
    _syncMaxBtns: function(m) {
      m = !!m;
      this._winMax = m;
      try { localStorage.setItem('fb2k_win_max', m ? '1' : '0'); } catch (e) {}
      try { if (typeof ICONS === 'object' && ICONS && !ICONS.restore) ICONS.restore = '<rect x="3" y="8" width="13" height="13" rx="1"/><path d="M8 8V4a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-4"/>'; } catch (e) {}
      $$('.tb-btn[data-action="maximize"]').forEach(btn => {
        setBtnIcon(btn, m ? 'restore' : 'max');
        var tip = m ? '还原' : '最大化';
        btn.dataset.tip = T(tip);
        btn.dataset.i18nTip = tip;
        btn.title = '';
      });
    },
    bindControlBar() {
      $$('.cb-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const action = btn.dataset.action;
          if (action === 'play') this.togglePlay();
          else if (action === 'prev') this._prevTrack();
          else if (action === 'next') this._nextTrack();
          else if (action === 'stop') this._stopPlayback();
          else if (action === 'order') this.cycleOrder();
        });
      });
      $('#cb-progress-bar')?.addEventListener('mousedown', e => {
        const rect = e.currentTarget.getBoundingClientRect();
        const pct = (e.clientX - rect.left) / rect.width;
        const total = $('#cb-duration')?.textContent || '3:00';
        const parts = total.split(':');
        const dur = parseInt(parts[0]) * 60 + parseFloat(parts[1]) || 180;
        invoke('playback.setPosition', { position: pct * dur }).catch(() => {});
      });
      $('#cb-mute-icon')?.addEventListener('click', () => { this.toggleMute(); });
    },
    _bindControlBarMetrics() {
      var grp = document.getElementById('cb-button-group');
      var t = document.getElementById('cb-time');
      var d = document.getElementById('cb-duration');
      if (!grp && !t && !d) return;
      var sync = this._syncControlBarMetrics.bind(this);
      this._cbMetricsSync = sync;
      sync();
      if (typeof ResizeObserver === 'function') {
        this._cbMetricsRO = new ResizeObserver(sync);
        [grp, t, d].forEach(function(el) { if (el) this._cbMetricsRO.observe(el); }, this);
      }
      window.addEventListener('resize', sync);
    },
    _syncControlBarMetrics() {
      var st = document.body.style;
      var grp = document.getElementById('cb-button-group');
      var t = document.getElementById('cb-time');
      var d = document.getElementById('cb-duration');
      if (grp) {
        var w = grp.offsetWidth;
        if (w > 0) {
          st.setProperty('--cb-group-w', w + 'px');
          st.setProperty('--cb-group-half', (w / 2) + 'px');
        }
      }
      if (t) {
        var tw = t.offsetWidth;
        if (tw > 0) st.setProperty('--cb-time-w', tw + 'px');
      }
      if (d) {
        if (getComputedStyle(d).display === 'none') {
          st.setProperty('--cb-dur-w', '0px');
        } else if (d.offsetWidth > 0) {
          st.setProperty('--cb-dur-w', d.offsetWidth + 'px');
        }
      }
    },
    _refreshCustomSelect(sel) {
      if (!sel) return;
      var wrap = sel.nextElementSibling;
      if (wrap && wrap.classList.contains('custom-select-wrap')) {
        var trigger = wrap.querySelector('.custom-select-trigger');
        if (trigger && sel.selectedIndex >= 0) {
          trigger.textContent = sel.options[sel.selectedIndex].textContent.replace(/[ ⚡🔒]+$/g, '');
        }
      }
    },
    _isLightTheme(name) {
      return name === 'light' || name === 'light1' || name === 'light2' || name === 'light3' || name === 'light4';
    },
    _defaultBlurForBgSource(source) {
      return source === 'artist' ? 0 : 100;
    },
    _updateBgOpacityVisibility() {
      var wrap = $('#wrapBgOpacity');
      if (!wrap) return;
      var show = (this.bgSource === 'artist') && (this.blurBgEnabled !== false);
      wrap.style.display = show ? '' : 'none';
    },
    _themeBgPreset: {
      dark:   { blur: false, blend: false, grain: false },
      light:  { blur: false, blend: false, grain: false },
      dark1:  { blur: false, blend: false, grain: false },   // 中性深色：不带任何效果
      light1: { blur: false, blend: false, grain: false },   // 中性浅色：不带任何效果
      dark2:  { blur: true,  blend: true,  grain: false },
      light2: { blur: true,  blend: true,  grain: false },
      dark3:  { blur: true,  blend: true,  grain: true  },
      light3: { blur: true,  blend: true,  grain: true  },
      dark4:  { blur: true,  blend: false, grain: false, bgSource: 'artist' },
      light4: { blur: true,  blend: false, grain: false, bgSource: 'artist' },
    },
    _applyThemeBackgroundPreset(name) {
      var p = this._themeBgPreset[name] || this._themeBgPreset.dark;
      this.blurBgEnabled = p.blur;
      localStorage.setItem('fb2k_blur_bg', this.blurBgEnabled);
      var blurEl = $('#chkBlurBg');
      if (blurEl) blurEl.checked = this.blurBgEnabled;
      $('#rangeBlurBg').disabled = !this.blurBgEnabled;
      this.bgSource = (p.bgSource === 'artist') ? 'artist' : 'cover';
      localStorage.setItem('fb2k_bg_source', this.bgSource);
      var bgSrcEl = $('#selBgSource');
      if (bgSrcEl) {
        bgSrcEl.value = this.bgSource;
        bgSrcEl.disabled = !this.blurBgEnabled;
        this._refreshCustomSelect(bgSrcEl);
      }
      this.blurBgAmount = this._defaultBlurForBgSource(this.bgSource);
      localStorage.setItem('fb2k_blur_bg_amount', this.blurBgAmount);
      var rangeBlurEl = $('#rangeBlurBg');
      if (rangeBlurEl) rangeBlurEl.value = this.blurBgAmount;
      var lblBlurEl = $('#lblBlurBgVal');
      if (lblBlurEl) lblBlurEl.textContent = this.blurBgAmount + '%';
      this._updateBgOpacityVisibility();
      this.blendEnabled = p.blend;
      localStorage.setItem('fb2k_blend', this.blendEnabled);
      var blendEl = $('#chkBlend');
      if (blendEl) blendEl.checked = this.blendEnabled;
      $('#chkBlendAuto').disabled = !this.blendEnabled;
      $('#colorBlend').disabled = !this.blendEnabled;
      $('#rangeBlend').disabled = !this.blendEnabled;
      this.grainEnabled = p.grain;
      localStorage.setItem('fb2k_grain', this.grainEnabled);
      var grainEl = $('#chkGrain');
      if (grainEl) grainEl.checked = this.grainEnabled;
      $('#rangeGrain').disabled = !this.grainEnabled;
      var grainLayer = $('#bg-grain');
      var grainStrength = (this.grainStrength != null) ? this.grainStrength : 0.3;
      if (grainLayer) grainLayer.style.opacity = this.grainEnabled ? grainStrength : 0;
      this.updateBackground();
    },
    // ---- 窗口不透明度：用亚克力背景 + 透明的 WebView 背景 + 页面各背景层半透明实现。需要 Windows 11；面板模式不支持。
    // 滑块保存的值（0–100）；开关关闭时实际按 100%（不透明）处理，滑块的值仍保留
    _winOpacityRaw() {
      var v = parseInt(localStorage.getItem('fb2k_win_opacity'), 10);
      if (isNaN(v)) v = parseInt(this._themeFactoryProfile(this.theme).fb2k_win_opacity, 10);
      return Math.max(0, Math.min(100, isNaN(v) ? 100 : v));
    },
    _winAcrylicOn() {
      var a = localStorage.getItem('fb2k_win_acrylic');
      if (a === 'true') return true;
      if (a === 'false') return false;
      if (isNaN(parseInt(localStorage.getItem('fb2k_win_opacity'), 10))) return this._themeFactoryProfile(this.theme).fb2k_win_acrylic === 'true';   // 什么都没存过：用该主题的出厂设置
      return this._winOpacityRaw() < 100;   // 旧版没有这个开关：滑块不是 100% 就当作已开启
    },
    _winOpacityPct() { return this._winAcrylicOn() ? this._winOpacityRaw() : 100; },
    _syncWinOpacityUI() {
      var raw = this._winOpacityRaw(), on = this._winAcrylicOn(), panel = !!this._isPanelMode;
      var c = $('#chkWinAcrylic'), r = $('#rangeWinOpacity'), l = $('#lblWinOpacity');
      if (c) { c.checked = on; c.disabled = panel; }
      if (r) { r.value = raw; r.disabled = panel || !on; }
      if (l) l.textContent = raw + '%';
    },
    _setWinOpacityHint(unsupported) {
      var el = $('#hintWinOpacity');
      if (!el) return;
      var key = unsupported ? '此系统或当前模式不支持窗口透明（需要 Windows 11）' : '需要 Windows 11（亚克力效果，透出后方模糊的画面）。';
      el.textContent = T(key);
    },
    // full = true：重新向软件申请云母和透明背景（换主题、启动、从 100% 调到其它）；否则只改透明度数值
    _applyWindowOpacity(full) {
      var self = this, root = document.documentElement;
      var pct = this._winOpacityPct();
      if (this._isPanelMode) { root.style.setProperty('--win-alpha', '1'); this._setWinOpacityHint(true); return; }
      var seq = this._winOpSeq = (this._winOpSeq || 0) + 1;
      if (pct >= 100) {
        root.style.setProperty('--win-alpha', '1');
        if (this._winBackdropOn !== false) {
          this._winBackdropOn = false;
          invoke('window.setMica', { enabled: false }).catch(function () {})
            .then(function () { return invoke('window.setBackgroundTransparency', { transparent: false }); }).catch(function () {});
        }
        this._setWinOpacityHint(false);
        return;
      }
      if (this._winBackdropOn === true && !full) {
        root.style.setProperty('--win-alpha', String(pct / 100));
        return;
      }
      var light = this._isLightTheme(this.theme);
      invoke('window.setBackgroundTransparency', { transparent: true })
        .then(function () { return self._winBackdropCall(true, !light); })
        .then(function (res) {
          if (seq !== self._winOpSeq) return;
          if (res && res.success === false) throw new Error('refused');
          self._winBackdropOn = true;
          self._winRetry = 0;
          root.style.setProperty('--win-alpha', String(self._winOpacityPct() / 100));
          self._setWinOpacityHint(false);
        })
        .catch(function () {
          if (seq !== self._winOpSeq) return;
          // 软件刚启动时宿主窗口可能还没准备好，第一次申请会失败：稍后自动重试几次，再判定为不支持
          var delays = [400, 1200, 3000];
          if ((self._winRetry || 0) < delays.length) {
            var d = delays[self._winRetry || 0];
            self._winRetry = (self._winRetry || 0) + 1;
            setTimeout(function () { if (seq === self._winOpSeq) self._applyWindowOpacity(true); }, d);
            return;
          }
          // 申请失败（系统不支持、面板模式…）：退回不透明，免得背后露出黑底或白底
          self._winBackdropOn = false;
          root.style.setProperty('--win-alpha', '1');
          self._setWinOpacityHint(true);
          invoke('window.setBackgroundTransparency', { transparent: false }).catch(function () {});
        });
    },
    // 打开 / 关闭背景特效（只用亚克力，能透出后方模糊的画面）
    _winBackdropCall(enabled, dark) {
      if (enabled) return invoke('window.setAcrylic', { enabled: true, darkMode: dark });
      return invoke('window.setMica', { enabled: false });   // 文档：enabled=false 会移除 setMica 或 setAcrylic 设置的背景
    },
    _initWinOpacity() {
      var self = this, r = $('#rangeWinOpacity');
      this._syncWinOpacityUI();
      var chk = $('#chkWinAcrylic');
      if (chk) {
        chk.addEventListener('change', function (e) {
          localStorage.setItem('fb2k_win_acrylic', e.target.checked ? 'true' : 'false');
          if (e.target.checked && self._winOpacityRaw() >= 100) localStorage.setItem('fb2k_win_opacity', 50);
          self._winRetry = 0;
          self._syncWinOpacityUI();
          self._applyWindowOpacity(true);
        });
      }
      if (r) {
        r.addEventListener('input', function (e) {
          var v = parseInt(e.target.value, 10);
          localStorage.setItem('fb2k_win_opacity', v);
          var l = $('#lblWinOpacity'); if (l) l.textContent = v + '%';
          self._winRetry = 0;
          self._applyWindowOpacity(self._winBackdropOn !== true);
        });
      }
      this._applyWindowOpacity(true);
    },
    // ---- 每个颜色主题各自保存一套“颜色与背景”设置（背景图、模糊、基调色叠加、强调色、噪点）----
    _themeProfileKeys: [
      'fb2k_blur_bg', 'fb2k_bg_source', 'fb2k_blur_bg_amount', 'fb2k_bg_opacity',
      'fb2k_blend', 'fb2k_blend_color', 'fb2k_blend_hex', 'fb2k_blend_opacity', 'fb2k_blend_auto',
      'fb2k_accent_mode', 'fb2k_accent_hex', 'fb2k_grain', 'fb2k_grain_str', 'fb2k_win_opacity', 'fb2k_win_acrylic', 'fb2k_spec_opacity',
      'fb2k_spec_colorsrc', 'fb2k_spec_hex', 'fb2k_spec_hue', 'fb2k_text_bright', 'fb2k_bg_bright'
    ],
    _readThemeProfiles() {
      try { var o = JSON.parse(localStorage.getItem('fb2k_theme_profiles') || '{}'); return (o && typeof o === 'object') ? o : {}; }
      catch (e) { return {}; }
    },
    // 把当前这套设置存到主题 name 名下
    _saveThemeProfile(name) {
      if (!name) return;
      var all = this._readThemeProfiles(), p = {};
      this._themeProfileKeys.forEach(function (k) { var v = localStorage.getItem(k); if (v !== null && v !== undefined) p[k] = v; });
      all[name] = p;
      localStorage.setItem('fb2k_theme_profiles', JSON.stringify(all));
    },
    // 没存过的主题：出厂值。“深色默认”是第一套（背景图开、封面、模糊 15%、基调色叠加 60%…）；其它主题沿用原来的预设开关
    _themeFactoryProfile(name) {
      var pre = this._themeBgPreset[name] || this._themeBgPreset.dark;
      var src = (pre.bgSource === 'artist') ? 'artist' : 'cover';
      var p = {
        fb2k_blur_bg: String(pre.blur), fb2k_bg_source: src,
        fb2k_blur_bg_amount: String(src === 'artist' ? 0 : 100), fb2k_bg_opacity: '20',
        fb2k_blend: String(pre.blend), fb2k_blend_hex: '#878787', fb2k_blend_opacity: '30',
        fb2k_blend_color: 'rgba(135, 135, 135, 0.3)', fb2k_blend_auto: 'true',
        fb2k_accent_mode: 'auto', fb2k_accent_hex: '#acacac',
        fb2k_grain: String(pre.grain), fb2k_grain_str: '0.3',
        fb2k_win_opacity: '50', fb2k_spec_opacity: (name === 'dark1' || name === 'light1') ? '0.7' : '0.3', fb2k_spec_colorsrc: 'theme', fb2k_spec_hex: '#00ccff', fb2k_spec_hue: '190',
        fb2k_text_bright: this._isLightTheme(name) ? '80' : '130', fb2k_bg_bright: '100', fb2k_win_acrylic: (name === 'dark1' || name === 'light1') ? 'true' : 'false'
      };
      // 两套中性主题：基调色、强调色都固定为纯灰，不跟封面变色（频谱也因此保持中性灰）
      if (name === 'dark1') {
        p.fb2k_accent_mode = 'custom'; p.fb2k_accent_hex = '#c8c8c8';
        p.fb2k_blend_hex = '#787878'; p.fb2k_blend_color = 'rgba(120, 120, 120, 0.3)'; p.fb2k_blend_auto = 'false';
      } else if (name === 'light1') {
        p.fb2k_accent_mode = 'custom'; p.fb2k_accent_hex = '#555555';
        p.fb2k_blend_hex = '#a8a8a8'; p.fb2k_blend_color = 'rgba(168, 168, 168, 0.3)'; p.fb2k_blend_auto = 'false';
      }
      if (name === 'dark') {   // 深色默认：文字亮度 130、背景亮度 100、封面背景模糊 15%、基调色叠加 40%（手动灰色）、强调色用主题原色、噪点 30%、窗口不透明、频谱透明度 70%
        p.fb2k_text_bright = '130'; p.fb2k_bg_bright = '100';
        p.fb2k_blur_bg = 'true'; p.fb2k_bg_source = 'cover'; p.fb2k_blur_bg_amount = '15';
        p.fb2k_blend = 'true'; p.fb2k_blend_auto = 'false'; p.fb2k_blend_opacity = '40';
        p.fb2k_blend_hex = '#878787'; p.fb2k_blend_color = 'rgba(135, 135, 135, 0.4)';
        p.fb2k_accent_mode = 'theme';
        p.fb2k_grain = 'true'; p.fb2k_grain_str = '0.3';
        p.fb2k_win_acrylic = 'false'; p.fb2k_win_opacity = '50';
        p.fb2k_spec_colorsrc = 'theme'; p.fb2k_spec_opacity = '0.7';
      }
      return p;
    },
    // 把一套设置写进存储，并刷新界面控件与背景
    _loadThemeProfile(name) {
      var self = this, all = this._readThemeProfiles();
      var p = all[name] || this._themeFactoryProfile(name);
      this._themeProfileKeys.forEach(function (k) {
        if (p[k] === undefined || p[k] === null) {
          if (k === 'fb2k_text_bright' || k === 'fb2k_bg_bright') localStorage.setItem(k, self._themeFactoryProfile(name)[k]);   // 旧存档没有亮度：用该主题的出厂值
          else if (k.indexOf('fb2k_spec_') !== 0) localStorage.removeItem(k);                                                      // 没有频谱项：保持当前值
        } else localStorage.setItem(k, p[k]);
      });
      this._syncThemeProfileUI();
    },
    _syncThemeProfileUI() {
      var self = this, ls = localStorage;
      this.blurBgEnabled = ls.getItem('fb2k_blur_bg') !== 'false';
      this.bgSource = ls.getItem('fb2k_bg_source') === 'artist' ? 'artist' : 'cover';
      var ba = parseInt(ls.getItem('fb2k_blur_bg_amount'), 10);
      this.blurBgAmount = isNaN(ba) ? (this.bgSource === 'artist' ? 0 : 15) : ba;
      var bo = parseInt(ls.getItem('fb2k_bg_opacity'), 10);
      this.bgOpacity = isNaN(bo) ? 20 : Math.max(0, Math.min(100, bo));
      this.blendEnabled = ls.getItem('fb2k_blend') !== 'false';
      this.blendColor = ls.getItem('fb2k_blend_color') || 'rgba(135, 135, 135, 0.6)';
      var bl = parseInt(ls.getItem('fb2k_blend_opacity'), 10);
      this.blendOpacity = isNaN(bl) ? 60 : bl;
      this.blendAuto = ls.getItem('fb2k_blend_auto') === 'true';
      this.grainEnabled = ls.getItem('fb2k_grain') !== 'false';
      var gs = parseFloat(ls.getItem('fb2k_grain_str'));
      this.grainStrength = isNaN(gs) ? 0.3 : gs;
      var setv = function (sel, v) { var el = $(sel); if (el) el.value = v; return el; };
      var setc = function (sel, v) { var el = $(sel); if (el) el.checked = v; return el; };
      var setd = function (sel, v) { var el = $(sel); if (el) el.disabled = v; };
      var settx = function (sel, v) { var el = $(sel); if (el) el.textContent = v; };
      setc('#chkBlurBg', this.blurBgEnabled);
      var sb = setv('#selBgSource', this.bgSource); setd('#selBgSource', !this.blurBgEnabled);
      if (sb) this._refreshCustomSelect(sb);
      setv('#rangeBlurBg', this.blurBgAmount); settx('#lblBlurBgVal', this.blurBgAmount + '%'); setd('#rangeBlurBg', !this.blurBgEnabled);
      setv('#rangeBgOpacity', this.bgOpacity); settx('#lblBgOpacityVal', this.bgOpacity + '%');
      this._updateBgOpacityVisibility();
      setc('#chkBlend', this.blendEnabled);
      setv('#colorBlend', ls.getItem('fb2k_blend_hex') || '#878787');
      setv('#rangeBlend', this.blendOpacity); settx('#lblBlendVal', this.blendOpacity + '%');
      setc('#chkBlendAuto', this.blendAuto);
      setd('#chkBlendAuto', !this.blendEnabled); setd('#colorBlend', !this.blendEnabled); setd('#rangeBlend', !this.blendEnabled);
      var am = setv('#selAccentMode', ls.getItem('fb2k_accent_mode') || 'auto');
      if (am) this._refreshCustomSelect(am);
      setv('#colorAccent', ls.getItem('fb2k_accent_hex') || '#acacac');
      setc('#chkGrain', this.grainEnabled);
      setv('#rangeGrain', this.grainStrength); setd('#rangeGrain', !this.grainEnabled);
      settx('#lblGrainVal', Math.round(this.grainStrength * 100) + '%');
      var gl = $('#bg-grain'); if (gl) gl.style.opacity = this.grainEnabled ? this.grainStrength : 0;
      this._applyAccent();
      this.updateBackground();
      this._syncWinOpacityUI();
      this._applyWindowOpacity(true);
      var tbv = ls.getItem('fb2k_text_bright') || this._themeFactoryProfile(this.theme).fb2k_text_bright;
      var bbv = ls.getItem('fb2k_bg_bright') || '100';
      setv('#rangeTextBright', tbv); settx('#lblTextBright', tbv + '%');
      setv('#rangeBgBright', bbv); settx('#lblBgBright', bbv + '%');
      if (this._applyBrightness) this._applyBrightness();
      var so = parseFloat(ls.getItem('fb2k_spec_opacity'));
      if (!isNaN(so) && so > 0) { this.spectrumOpacity = so; this._applySpectrumOpacityUI(); }
      this.spectrumColorSource = ls.getItem('fb2k_spec_colorsrc') === 'custom' ? 'custom' : 'theme';
      this.spectrumBaseHue = parseInt(ls.getItem('fb2k_spec_hue'), 10) || 200;
      this._specInfoAt = 0;
      this.syncSpectrumUI();
      var ss = $('#selSpectrumColorSrc'); if (ss) this._refreshCustomSelect(ss);
    },
    // 频谱颜色项：控制栏频谱和全屏频谱都没开时变暗（没在使用）
    _syncSpectrumColorGate() {
      var el = $('#specColorOpts'); if (!el) return;
      var c = $('#chkShowSpectrum'), f = $('#chkFsSpectrum');
      el.classList.toggle('dim', !((c && c.checked) || (f && f.checked)));
    },
    _applySpectrumOpacityUI() {
      var v = this.spectrumOpacity;
      var r = $('#rangeSpectrumOpacity'); if (r) r.value = Math.round(v * 100);
      var l = $('#lblSpectrumOpacity'); if (l) l.textContent = Math.round(v * 100) + '%';
      ['cb-spectrum', 'spectrumCanvas', 'fs-spectrum', 'spectrumBgCanvas'].forEach(function (id) {
        var c = document.getElementById(id); if (c) c.style.opacity = v;
      });
    },
    setTheme(name) {
      var prev = this.theme;
      // 换主题时整个界面做交叉淡入：起点 100% 旧界面，终点 100% 新界面（浏览器的“视图过渡”：先截一张旧界面的图，换完再叠淡出）
      if (prev && prev !== name && !this._themeVT && !this._themeVTApply && typeof document.startViewTransition === 'function') {
        try {
          this._themeVT = true;
          document.documentElement.style.setProperty('--vt-ms', '1000ms');
          document.documentElement.classList.add('theme-vt');   // 拍旧界面截图时先隐藏山脉等实时画布（见 style.css），回调里再去掉
          var _vt = document.startViewTransition(() => { document.documentElement.classList.remove('theme-vt'); this._themeVTApply = true; try { this.setTheme(name); } finally { this._themeVTApply = false; } });
          var _vtDone = () => { this._themeVT = false; document.documentElement.style.removeProperty('--vt-ms'); document.documentElement.classList.remove('theme-vt'); };
          _vt.finished.then(_vtDone, _vtDone);
          return;
        } catch (eVt) { this._themeVT = false; document.documentElement.classList.remove('theme-vt'); }
      }
      // 离开旧主题前，把它当前这套设置存起来；进入新主题时读它自己那套（没存过就用出厂值）
      if (prev && prev !== name) { try { this._saveThemeProfile(prev); } catch (e) {} }
      if (prev && prev !== name) { try { localStorage.setItem('fb2k_theme_prev', prev); } catch (e) {} }   // 记下上一个主题，供右击标题栏图标来回切换
      this.theme = name;
      localStorage.setItem('fb2k_theme', name);
      document.documentElement.setAttribute('data-theme', name);
      $('#selTheme').value = name;
      this._refreshCustomSelect($('#selTheme'));
      if (prev !== name) this._loadThemeProfile(name);
      if (this._applyBrightness) this._applyBrightness();
      this._scheduleTrayMenu();
    },
    applyBarMode() {
      var activeView = $('.view.active');
      var isVideo = activeView && activeView.id === 'view-video';
      var isNowPlaying = activeView && activeView.id === 'view-nowplaying';
      var topbar = $('#topbar');
      if (this._cbMetricsSync) setTimeout(this._cbMetricsSync, 0);
      if (isVideo) {
        if (topbar) topbar.dataset.mode = 'titlebar';
        document.body.removeAttribute('data-cb-bottom');
        this.updateControlBarSpectrum('');
        return;
      }
      if (!isNowPlaying) {
        if (topbar) topbar.dataset.mode = 'controlbar';
        document.body.setAttribute('data-cb-bottom', 'true');
        this.updateControlBarSpectrum('controlbar');
        return;
      }
      document.body.removeAttribute('data-cb-bottom');
      if (topbar) topbar.dataset.mode = 'titlebar';
      this.updateControlBarSpectrum('titlebar');
    },
    showDomMainMenu(menuItems, cmdIdx, e) {
      const old = document.getElementById('fb2k-dom-menu');
      if (old) old.remove();

      var _cs = getComputedStyle(document.documentElement);
      var _bg = 'rgb(var(--bg-card-c, 30 42 74) / var(--menu-bg-alpha, 0.92))';
      var _hC = (_cs.getPropertyValue('--bg-hover-c').trim() || '37 58 94').split(' ');
      var _hover = menuHoverBg();
      var _sep = 'rgba(' + _hC[0] + ',' + _hC[1] + ',' + _hC[2] + ',0.55)';
      var _txt = _cs.getPropertyValue('--text-primary').trim() || '#f0f0f0';
      var _txt2 = _txt;
      var _bd = 'var(--border-color, rgba(255,255,255,0.08))';

      const overlay = document.createElement('div');
      overlay.id = 'fb2k-dom-menu';
      overlay.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:99999;';
      var menuUI = null;
      function removeMainMenu() {
        if (menuUI) menuUI.destroy();
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (App._closeMainMenu === removeMainMenu) App._closeMainMenu = null;
      }
      App._closeMainMenu = removeMainMenu;
      overlay.addEventListener('click', ev => { if (ev.target === overlay) removeMainMenu(); });
      overlay.addEventListener('contextmenu', ev => { ev.preventDefault(); removeMainMenu(); });

      var iconRect = e.target.closest('#tb-menu-icon')?.getBoundingClientRect();
      var mx = iconRect ? iconRect.right + 2 : e.clientX;
      var my = iconRect ? iconRect.bottom + 2 : e.clientY;
      if (mx + 210 > window.innerWidth) mx = Math.max(4, window.innerWidth - 210);
      if (my + 40 > window.innerHeight) my = Math.max(4, iconRect ? iconRect.top - 4 : 40);

      var menu = document.createElement('div');
      menu.style.cssText = [
        'position:fixed', 'left:' + mx + 'px', 'top:' + my + 'px',
        'min-width:200px', 'max-height:80vh', 'overflow-y:auto',
        'background:' + _bg,
        'backdrop-filter:blur(100px)', '-webkit-backdrop-filter:blur(100px)',
        'border:1px solid ' + _bd,
        'border-radius:8px', 'padding:4px 0',
        'box-shadow:0 8px 32px rgba(0,0,0,0.5)',
        'z-index:100000', 'font-size:13px', 'color:' + _txt2
      ].join(';');
      menu.setAttribute('data-dommenu', '1');
      menu.addEventListener('click', ev => ev.stopPropagation());
      menu.addEventListener('scroll', function () { hideLevel(0); }, { passive: true });

      var _openSubs = [];
      function hideLevel(lv) {
        for (var i = lv; i < _openSubs.length; i++) {
          if (_openSubs[i]) { _openSubs[i].style.display = 'none'; _openSubs[i] = null; }
        }
        _openSubs.length = lv;
      }
      function showSub(sub, anchor, lv) {
        hideLevel(lv);
        var ar = anchor.getBoundingClientRect();
        sub.style.display = 'block';
        sub.style.left = (ar.right + 4) + 'px';
        if (ar.right + sub.offsetWidth + 4 > window.innerWidth)
          sub.style.left = Math.max(4, ar.left - sub.offsetWidth - 4) + 'px';
        sub.style.top = Math.max(0, Math.min(ar.top, window.innerHeight - sub.offsetHeight - 8)) + 'px';
        _openSubs[lv] = sub;
      }

      var _ITEM = [
        'padding:3px 14px', 'cursor:pointer',
        'display:flex', 'align-items:center', 'justify-content:space-between', 'gap:16px',
        'border-radius:4px', 'margin:0 4px', 'color:' + _txt2
      ].join(';');

      function renderItems(items, lv) {
        lv = lv || 0;
        var frag = document.createDocumentFragment();
        items.forEach(function(it) {
          if (it.type === 'separator') {
            var s = document.createElement('div'); s.style.cssText = 'height:1px;background:' + _sep + ';margin:5px 10px;'; frag.appendChild(s);
            return;
          }
          var el = document.createElement('div');
          el.style.cssText = _ITEM;
          el.innerHTML = '<span>' + escapeHtml(it.label) + '</span>';
          if (it.disabled) {
            el.style.opacity = '0.4';
            el.style.cursor = 'default';
            el.addEventListener('mouseenter', function() { hideLevel(lv); });
            frag.appendChild(el);
            return;
          }
          el.addEventListener('mouseenter', function() {
            this.style.background = _hover;
            this.style.color = _txt;
          });
          el.addEventListener('mouseleave', function() {
            this.style.background = 'transparent';
            this.style.color = _txt2;
          });
          if (!(it.children && it.children.length > 0)) {
            el.addEventListener('mouseenter', function() { hideLevel(lv); });
          }

          if (it.children && it.children.length > 0) {
            el.innerHTML += '<span style="font-size:10px;opacity:0.5">▶</span>';
            var sub = document.createElement('div');
            sub.setAttribute('data-dommenu', '1');
            sub.style.cssText = [
              'display:none', 'position:fixed', 'min-width:180px',
              'max-height:calc(100vh - 16px)', 'overflow-y:auto',
              'background:' + _bg,
              'backdrop-filter:blur(100px)', '-webkit-backdrop-filter:blur(100px)',
              'border:1px solid ' + _bd,
              'border-radius:8px', 'padding:4px 0',
              'box-shadow:0 4px 16px rgba(0,0,0,0.4)', 'z-index:100001', 'font-size:13px', 'color:' + _txt2
            ].join(';');
            sub.addEventListener('scroll', function () { hideLevel(lv + 1); }, { passive: true });
            sub.appendChild(renderItems(it.children, lv + 1));
            overlay.appendChild(sub);
            el.addEventListener('mouseenter', function() {
              showSub(sub, this, lv);
            });
            el.addEventListener('click', function(ev) {
              ev.stopPropagation();
              if (sub.style.display === 'block') { hideLevel(lv); return; }
              showSub(sub, this, lv);
            });
          } else {
            el.addEventListener('click', function(ev) {
              ev.stopPropagation();
              removeMainMenu();
              var label = it.label.replace(/\.\.\.$/g, '').trim();
              var cmd = (it.guid != null) ? { guid: it.guid, subGuid: it.subGuid || '' } : null;
              if (!cmd) {
                cmd = (it.cmdId != null ? cmdIdx['@' + it.cmdId] : null)
                   || cmdIdx[label]
                   || cmdIdx[it.label]
                   || (it.raw ? cmdIdx[it.raw] || cmdIdx[it.raw.replace(/\.\.\.$/g, '').trim()] : null);
                if (!cmd) {
                  var matches = Object.keys(cmdIdx).filter(function(k) {
                    return k.charAt(0) !== '@' && k.indexOf(label) === 0;
                  });
                  if (matches.length === 1) cmd = cmdIdx[matches[0]];
                }
              }
              if (cmd) {
                var params = { guid: cmd.guid };
                if (cmd.subGuid) params.subGuid = cmd.subGuid;
                App._guardProtectedMenuCmd(it.raw || it.label).then(function(blocked) {
                  if (blocked) return;
                  invoke('discovery.executeMainMenuCommand', params).catch(function() {});
                });
              } else {
                toast(Tf('未找到对应命令：{0}', label), 'warn');
              }
            });
          }
          frag.appendChild(el);
        });
        return frag;
      }

      menu.appendChild(renderItems(menuItems, 0));
      overlay.appendChild(menu);
      document.body.appendChild(overlay);

      menuUI = bindMenuAutoHide({
        root: menu,
        getPanels: function () {
          var ps = [menu];
          var icon = document.getElementById('tb-menu-icon');
          if (icon) ps.push(icon);
          for (var i = 0; i < _openSubs.length; i++) if (_openSubs[i]) ps.push(_openSubs[i]);
          return ps;
        },
        onLeave: function () { hideLevel(0); },
        onClose: removeMainMenu,
        delay: 450
      });
    },
    updateControlBarSpectrum(effectiveMode) {
      this._reconcileSpectrum(effectiveMode);
    },
    _initStarryBackground() {
      const container = $('#spectrumStarsContainer');
      if (!container || container.children.length > 0) return;
      const count = 200;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < count; i++) {
        const star = document.createElement('div');
        star.className = 'spec-star' + (Math.random() > 0.85 ? ' bright' : '');
        const size = Math.random() > 0.8 ? (2 + Math.random() * 1.5) : (1 + Math.random() * 1);
        star.style.width = size + 'px';
        star.style.height = size + 'px';
        star.style.left = Math.random() * 100 + '%';
        star.style.top = Math.random() * 70 + '%';
        star.style.setProperty('--dur', (2 + Math.random() * 4) + 's');
        star.style.setProperty('--delay', (Math.random() * 5) + 's');
        star.style.setProperty('--min-op', (0.1 + Math.random() * 0.3).toFixed(2));
        frag.appendChild(star);
      }
      container.appendChild(frag);
      const spawnShooting = () => {
        const ss = document.createElement('div');
        ss.className = 'spec-shooting-star';
        ss.style.left = (10 + Math.random() * 40) + '%';
        ss.style.top = (5 + Math.random() * 30) + '%';
        container.appendChild(ss);
        requestAnimationFrame(() => ss.classList.add('active'));
        setTimeout(() => ss.remove(), 1300);
        setTimeout(spawnShooting, 6000 + Math.random() * 6000);
      };
      setTimeout(spawnShooting, 3000);
    },
    _reconcileSpectrum(effectiveMode) {
      const cbCanvas = $('#cb-spectrum');
      const npArea = $('#spectrum-area');
      const npCanvas = $('#spectrumCanvas');
      var mode = effectiveMode || this.barMode;

      var needCb = mode === 'controlbar' && this.showSpectrum && !!cbCanvas;
      var activeView = $('.view.active');
      var isNpActive = activeView && activeView.id === 'view-nowplaying';
      var needNp = this.showSpectrum && !!npArea && !!npCanvas && isNpActive && !this._npFullscreen;
      var npView = $('#view-nowplaying');
      var isSpectrumLayout = npView && npView.dataset.layout === 'spectrum';
      var isJoyLayout = npView && npView.dataset.layout === 'joy';
      var isClassicLayout = npView && npView.dataset.layout === 'classic';
      var vuArea = $('#vu-area');
      // 经典布局（布局1）下方用自绘 VU 表替代内置频谱，不再绘制隐藏的频谱画布
      if (isClassicLayout || isJoyLayout) needNp = false;
      var needVu = this.showSpectrum && !!vuArea && isNpActive && !this._npFullscreen && isClassicLayout;
      var fsCanvas = $('#fs-spectrum');
      var needFs = this._npFullscreen && this.fsSpectrum && !!fsCanvas && !isSpectrumLayout;
      var specBgCanvas = $('#spectrumBgCanvas');
      var needSpecBg = isSpectrumLayout && isNpActive && !!specBgCanvas;

      if (cbCanvas) {
        cbCanvas.classList.toggle('is-visible', needCb);
        if (needCb) cbCanvas.style.opacity = this.spectrumOpacity;
      }
      if (npArea) {
        npArea.classList.toggle('hidden', !needNp);
        if (needNp && npCanvas) npCanvas.style.opacity = this.spectrumOpacity;
      }
      if (vuArea) vuArea.classList.toggle('hidden', !needVu);
      if (fsCanvas) fsCanvas.style.opacity = this.spectrumOpacity;
      if (specBgCanvas) specBgCanvas.style.opacity = this.spectrumOpacity;

      if (needCb || needNp || needFs || needSpecBg) {
        this.startSpectrum();
      } else {
        this.stopSpectrum();
      }
    },
    startSpectrum() {
      if (this.spectrumSubscriptionId) return;
      this.spectrumActive = true;
      const bands = this.spectrumBands;
      this._specSmooth = [];
      invoke('audio.subscribeSpectrum', { bands, fps: 30, scale: 'db', fftSize: 2048, event: 'audio:spectrum' }).then(r => {
        if (r && r.success) {
          this.spectrumSubscriptionId = r.subscriptionId || true;
          this._specScale = r.scale || 'db';
          this.spectrumData = new Array(bands).fill(this._specScale === 'weighted' ? 0 : -100);
          this.spectrumUnsub = onEvent('audio:spectrum', (payload) => {
            var s = payload && payload.spectrum;
            if (s && typeof s.length === 'number') this.spectrumData = s;
          });
          this.drawSpectrumLoop();
        } else {
          this.spectrumActive = false;
        }
      }).catch(() => {
        this.spectrumActive = false;
      });
    },
    stopSpectrum() {
      this.spectrumActive = false;
      if (this._specRafId) { cancelAnimationFrame(this._specRafId); this._specRafId = null; }
      if (this.spectrumUnsub) { this.spectrumUnsub(); this.spectrumUnsub = null; }
      if (this.spectrumSubscriptionId) {
        invoke('audio.unsubscribeSpectrum', { subscriptionId: this.spectrumSubscriptionId }).catch(() => {});
        this.spectrumSubscriptionId = null;
      }
      this.spectrumData = null;
    },
    _setNpLayoutState(layout) {
      const npView = $('#view-nowplaying');
      const savedCdState = npView ? npView.dataset.cdState : null;
      localStorage.setItem('fb2k_np_layout', layout);
      if (npView) npView.dataset.layout = layout;
      $$('.np-layout-dot').forEach(d => d.classList.toggle('active', d.dataset.layout === layout));
      return savedCdState;
    },
    _syncNpLayoutModules(layout, savedCdState) {
      const npView = $('#view-nowplaying');
      if (layout === 'lyrics' && window.loadLyricsLayout) {
        window.loadLyricsLayout().catch(e => {});
      } else if (layout !== 'lyrics' && window.unloadLyricsLayout) {
        window.unloadLyricsLayout();
      }
      if (layout === 'layout5' && window.loadLayout5) {
        window.loadLayout5().catch(e => {});
      } else if (layout !== 'layout5' && window.unloadLayout5) {
        window.unloadLayout5();
      }
      if (layout === 'minimal' && window.loadFlyLyrics) {
        window.loadFlyLyrics().catch(e => {});
      } else if (layout !== 'minimal' && window.unloadFlyLyrics) {
        window.unloadFlyLyrics();
      }
      if (layout === 'joy' && window.loadJoyLayout) {
        window.loadJoyLayout();
      } else if (layout !== 'joy' && window.unloadJoyLayout) {
        window.unloadJoyLayout();
      }
      if (layout === 'classic' || layout === 'immersive' || layout === 'joy') {
        if (savedCdState && npView) npView.dataset.cdState = savedCdState;
        document.querySelectorAll('#cl1-disc, #cover-art').forEach(el => {
          el.style.transition = 'none';
        });
        void (npView || document.body).offsetHeight;
        if (this.playing && npView) {
          this._restartCdAnimation();
        } else if (savedCdState === 'playing' && npView) {
          npView.dataset.cdState = 'paused';
        }
        requestAnimationFrame(() => { this.refreshCl1Disc(); });
      }
      this._reconcileSpectrum();
    },
    _applyNpLayout(layout) {
      const savedCdState = this._setNpLayoutState(layout);
      this._syncNpLayoutModules(layout, savedCdState);
    },
    _switchNpLayout(layout, dir) {
      var npView = $('#view-nowplaying');
      var token = (this._npLayoutToken || 0) + 1;
      this._npLayoutToken = token;
      var sameLayout = npView && npView.dataset.layout === layout;
      var reduceMotion = !!(window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      var savedCdState = this._setNpLayoutState(layout);
      if (reduceMotion || sameLayout) {
        this._syncNpLayoutModules(layout, savedCdState);
        return;
      }
      npView.dataset.npSlide = dir < 0 ? 'prev' : 'next';
      npView.classList.remove('np-slide-in');
      void npView.offsetWidth;
      npView.classList.add('np-slide-in');
      var self = this;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (self._npLayoutToken === token) self._syncNpLayoutModules(layout, savedCdState);
      }));
      if (this._npSlideTimer) clearTimeout(this._npSlideTimer);
      this._npSlideTimer = setTimeout(() => {
        if (npView) npView.classList.remove('np-slide-in');
        self._npSlideTimer = null;
      }, 260);
    },
    _extractCoverColors(source) {
      if (!source) return;
      var self = this;

      function tryExtract(withCors) {
        var img = new Image();
        if (withCors && typeof source === 'string' && !/^data:/i.test(source)) {
          img.crossOrigin = 'anonymous';
        }
        img.onload = function() {
          try {
            var c = document.createElement('canvas');
            c.width = 64; c.height = 64;
            var ctx = c.getContext('2d');
            ctx.drawImage(img, 0, 0, 64, 64);
            var d = ctx.getImageData(0, 0, 64, 64).data;
            var sinSum = 0, cosSum = 0, totalWeight = 0;
            var accentSinSum = 0, accentCosSum = 0, accentWeight = 0, chromN = 0;
            for (var i = 0; i < d.length; i += 4) {
              var r2 = d[i], g2 = d[i+1], b2 = d[i+2];
              var max = Math.max(r2, g2, b2), min = Math.min(r2, g2, b2);
              var light = (max + min) / 2 / 255;
              var sat = max === min ? 0 : ((max - min) / 255) / (1 - Math.abs(2 * light - 1));
              if (sat < 0.15 || light < 0.15 || light > 0.85) continue;
              var dd = max - min, hue = 0;
              if (max === r2) hue = ((g2 - b2) / dd + (g2 < b2 ? 6 : 0)) * 60;
              else if (max === g2) hue = ((b2 - r2) / dd + 2) * 60;
              else hue = ((r2 - g2) / dd + 4) * 60;
              var rad = hue * Math.PI / 180;
              var w = sat * (1 - Math.abs(2 * light - 1));
              chromN++;
              sinSum += Math.sin(rad) * w;
              cosSum += Math.cos(rad) * w;
              totalWeight += w;
              if (sat > 0.3 && light > 0.2 && light < 0.8) {
                accentSinSum += Math.sin(rad) * sat;
                accentCosSum += Math.cos(rad) * sat;
                accentWeight += sat;
              }
            }
            // 有色像素占比太低（<8%）= 封面本身是黑白灰：不能让零星几个彩色像素决定色相
            var neutral = totalWeight === 0 || chromN < (d.length / 4) * 0.08;
            self._coverNeutral = neutral;
            if (neutral) {
              self._coverAccentHue = null;
              self._applyAccent();
              self.updateBackground();
            } else if (totalWeight > 0) {
              function circularMean(sinS, cosS, w) {
                if (w === 0) return 0;
                return (Math.atan2(sinS / w, cosS / w) * 180 / Math.PI + 360) % 360;
              }
              if (accentWeight > 0) {
                self._coverAccentHue = Math.round(circularMean(accentSinSum, accentCosSum, accentWeight));
              } else {
                self._coverAccentHue = Math.round(circularMean(sinSum, cosSum, totalWeight));
              }
              self._applyAccent();
              self.updateBackground();
            }
          } catch (e) {
          }
        };
        img.onerror = function() {
          if (withCors) {
            tryExtract(false);
          }
        };
        img.src = source;
      }

      tryExtract(true);
    },
    async _detectPanelMode() {
      try {
        const r = await invoke('panel.getConfig', {});
        const cfg = r && r.config;
        if (cfg && (cfg.panelName !== undefined || cfg.transparentBackground !== undefined)) {
          this._isPanelMode = true;
          this._panelTransparentBg = !!cfg.transparentBackground;
          document.documentElement.classList.add('panel-mode');
        }
      } catch (e) {  }
      this._applyWindowMinSize();
      try { this._syncWinOpacityUI(); this._applyWindowOpacity(true); } catch (e) {}
    },
    // 窗口最小尺寸 = 基准 MIN_BASE_W×650 × 界面缩放比例（有窄体控件模式，所以基准宽度可以比以前窄）。
    // 首次启动（装好主题后第一次）窗口不小于 1350×650 × 缩放，之后用户想拖多小由最小尺寸限制。
    // 切换界面缩放时，窗口按新旧比例的倍数等比缩放（保持当前长宽比），直到碰到最小尺寸或屏幕可用区域为止；
    // 用户自己拖动窗口大小不受影响。画中画期间、最大化时不处理窗口大小。
    // 窗口接口（setMinSize / getBounds / setBounds）用物理像素，页面布局用 CSS 像素，所以要乘系统显示缩放 k。
    // 曲目搜索表格：窗口窄到放不下时，按与播放列表相同的顺序先隐藏次要列（文件名、流派、专辑艺术家、评分、编码、码率、年份，最后才是专辑）
    _srFitCols(viewId, hdrId) {
      var view = document.getElementById(viewId || 'view-search');
      var hdr = document.getElementById(hdrId || 'srColHeader');
      if (!view || !hdr || !hdr.offsetWidth) return;
      var box = hdr.querySelector('.sr-ch-cols');
      var ORDER = ['filename', 'genre', 'albumArtist', 'rating', 'format', 'bitrate', 'year', 'album'];
      ORDER.forEach(function(c) { view.classList.remove('sr-hide-' + c); });
      view.classList.remove('sr-hide-title');
      if (!box || !box.clientWidth) return;
      var MIN = { index: 36, title: 110, album: 90, artist: 80, genre: 64, year: 56, format: 56, bitrate: 70, duration: 56, rating: 70, filename: 90, albumArtist: 80 };
      var present = Array.prototype.map.call(box.children, function(el) { return el.dataset.col; });
      // 标题和文件名都在时，先隐藏靠右的那一个：文件名在标题左边就先隐藏标题
      var _fi = present.indexOf('filename'), _ti = present.indexOf('title');
      if (_fi >= 0 && _ti >= 0 && _fi < _ti) ORDER[0] = 'title';
      var hidden = {};
      var need = function() { return present.reduce(function(sum, c) { return sum + (hidden[c] ? 0 : (MIN[c] || 70)); }, 0); };
      for (var i = 0; i < ORDER.length; i++) {
        if (need() <= box.clientWidth) break;
        var c = ORDER[i];
        if (present.indexOf(c) >= 0) { hidden[c] = true; view.classList.add('sr-hide-' + c); }
      }
    },
    _applyWindowMinSize(pct) {
      if (this._isPanelMode || document.body.classList.contains('pip-video')) return;
      var startup = (pct == null);
      if (startup) pct = parseInt(localStorage.getItem('fb2k_ui_scale'), 10);
      if (!isFinite(pct) || pct < 50 || pct > 300) pct = 100;
      var oldPct = (this._uiPct != null) ? this._uiPct : pct;
      this._uiPct = pct;
      var MIN_BASE_W = 450;   // 试验用：先放开到很窄，找出可接受的最窄值后再定
      var dpiP = Promise.resolve(null);
      try { dpiP = invoke('window.getDpiScale').then(function (r) { return (r && r.scale > 0) ? r.scale : null; }).catch(function () { return null; }); } catch (e) {}
      dpiP.then(function (sc) {
        var k = sc || window.devicePixelRatio || 1;
        if (!(k > 0.5 && k < 6)) k = 1;
        var w = Math.round(MIN_BASE_W * pct / 100 * k), h = Math.round(650 * pct / 100 * k);
        // screen.availWidth 是 CSS 像素，换成物理像素再和窗口尺寸比
        var sw = window.screen && window.screen.availWidth * k, sh = window.screen && window.screen.availHeight * k;
        var hasScreen = sw >= 800 && sh >= 500;
        if (hasScreen) { w = Math.min(w, sw); h = Math.min(h, sh); }
        App._winMinSize = { width: w, height: h };
        // 首次启动：窗口不小于 1350×650（只做一次，做完记一个标记）
        var firstRun = startup && localStorage.getItem('fb2k_first_run_size') !== 'done';
        var fw = Math.round(1350 * pct / 100 * k), fh = Math.round(650 * pct / 100 * k);
        if (hasScreen) { fw = Math.min(fw, sw); fh = Math.min(fh, sh); }
        return invoke('window.setMinSize', { width: w, height: h }).then(function () {
          if (App._winMax) { if (firstRun) localStorage.setItem('fb2k_first_run_size', 'done'); return null; }
          return invoke('window.getBounds').then(function (b) {
            if (!b || !isFinite(b.width) || !isFinite(b.height) || b.width <= 0 || b.height <= 0) return;
            var f = startup ? 1 : (pct / oldPct);
            if (hasScreen) f = Math.min(f, sw / b.width, sh / b.height);   // 不超出屏幕
            f = Math.max(f, w / b.width, h / b.height);                    // 不小于最小尺寸（优先于屏幕上限）
            var nw = Math.round(b.width * f), nh = Math.round(b.height * f);
            if (firstRun) { nw = Math.max(nw, fw); nh = Math.max(nh, fh); }
            if (firstRun) localStorage.setItem('fb2k_first_run_size', 'done');
            if (Math.abs(nw - b.width) < 2 && Math.abs(nh - b.height) < 2) return;
            return invoke('window.setBounds', { x: b.x, y: b.y, width: nw, height: nh });
          });
        });
      }).catch(function () {});
    },
    _applyAccent() {
      var root = document.documentElement;
      var alpha = '1';
      if (this.blurBgEnabled) {
        alpha = this._isLightTheme(this.theme) ? '0.8' : '0.2';
      }
      root.style.setProperty('--bg-alpha', alpha);
      var cardA = Math.max(0.15, parseFloat(alpha) * 0.3);
      root.style.setProperty('--bg-card-alpha', String(cardA));

      var mode = localStorage.getItem('fb2k_accent_mode') || 'auto';
      var light = this._isLightTheme(this.theme);
      var rgbVar = '--accent-primary-rgb';
      if (mode === 'custom') {
        // 自选：直接用用户选的颜色
        var hex = localStorage.getItem('fb2k_accent_hex') || '#acacac';
        var rgb = [1, 3, 5].map(function (i) { return parseInt(hex.substr(i, 2), 16); }).join(', ');
        root.style.setProperty('--accent-primary', hex);
        root.style.setProperty('--accent-glow', 'rgba(' + rgb + ', ' + (light ? 0.18 : 0.3) + ')');
        root.style.setProperty(rgbVar, rgb);
        try { window.localStorage.setItem('fb2k_accent_hex', hex); window.localStorage.removeItem('fb2k_accent_hue'); } catch (e) {}
      } else if (mode === 'auto' && this._coverAccentHue !== null) {
        // 自动：跟随封面主色相
        var h = this._coverAccentHue;
        var accentLight = light ? '35%' : '55%';
        root.style.setProperty('--accent-primary', 'hsl(' + h + ', 80%, ' + accentLight + ')');
        root.style.setProperty('--accent-glow', 'hsla(' + h + ', 80%, ' + accentLight + ', 0.12)');
        root.style.removeProperty(rgbVar);
        try { window.localStorage.setItem('fb2k_accent_hue', String(h)); window.localStorage.removeItem('fb2k_accent_hex'); } catch (e) {}
      } else {
        // 默认（主题原色），或自动但取不到封面色
        root.style.removeProperty('--accent-primary');
        root.style.removeProperty('--accent-glow');
        root.style.removeProperty(rgbVar);
        try { window.localStorage.removeItem('fb2k_accent_hue'); window.localStorage.removeItem('fb2k_accent_hex'); } catch (e) {}
      }
      this._scheduleTrayMenu();
    },
    // 频谱是否应为中性灰：强调色中性，且（基调色叠加没开，或基调颜色也中性）。
    // 容差：RGB 三通道最大值与最小值之差 ≤ 3%（8/255）
    _isNeutralRgb(r, g, b) { return Math.max(r, g, b) - Math.min(r, g, b) <= 8; },
    _hexNeutral(hex) {
      var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
      if (!m) return false;
      var v = parseInt(m[1], 16);
      return this._isNeutralRgb((v >> 16) & 255, (v >> 8) & 255, v & 255);
    },
    _rgbHue(r, g, b) {
      var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, h = 0;
      if (d === 0) return 0;
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
      else if (max === g) h = ((b - r) / d + 2) * 60;
      else h = ((r - g) / d + 4) * 60;
      return Math.round(h);
    },
    _hexInfo(hex) {   // {neutral, hue}
      var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
      if (!m) return { neutral: true, hue: 0 };
      var v = parseInt(m[1], 16), r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
      return { neutral: this._isNeutralRgb(r, g, b), hue: this._rgbHue(r, g, b) };
    },
    // 频谱颜色来源 {neutral, hue}。
    // 自定义：用频谱自己的取色器（灰色 = 纯灰）。
    // 跟随主题色：先看强调色（自动 = 封面主色相 / 主题原色 / 自选）；强调色是灰再看基调色叠加；都是灰（容差 3%）= 纯灰。
    _spectrumColorInfo() {
      var now = performance.now();
      if (this._specInfoAt && now - this._specInfoAt < 400 && this._specInfoSrc === this.spectrumColorSource) return this._specInfoVal;
      var info = { neutral: true, hue: 0 };
      try {
        if (this.spectrumColorSource === 'custom') {
          var ci = this._hexInfo(localStorage.getItem('fb2k_spec_hex') || '#00ccff');
          info = { neutral: ci.neutral, hue: this.spectrumBaseHue };
        } else {
          var mode = localStorage.getItem('fb2k_accent_mode') || 'auto';
          var acc;
          if (mode === 'custom') {
            acc = this._hexInfo(localStorage.getItem('fb2k_accent_hex') || '#acacac');
          } else if (mode === 'auto' && this._coverAccentHue !== null) {
            acc = { neutral: false, hue: this._coverAccentHue };
          } else {   // 主题原色（或自动但封面取不到色）：读当前生效的强调色
            var probe = document.createElement('span');
            probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--accent-primary') || '';
            document.body.appendChild(probe);
            var m = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(getComputedStyle(probe).color);
            probe.remove();
            acc = m ? { neutral: this._isNeutralRgb(+m[1], +m[2], +m[3]), hue: this._rgbHue(+m[1], +m[2], +m[3]) } : { neutral: true, hue: 0 };
          }
          if (!acc.neutral) info = acc;
          else if (this.blendEnabled) {
            if (this.blendAuto && this._coverAccentHue !== null) info = { neutral: false, hue: this._coverAccentHue };
            else {
              var bi = this._hexInfo(localStorage.getItem('fb2k_blend_hex') || '#878787');
              if (!bi.neutral) info = bi;
            }
          }
        }
      } catch (e) {}
      this._specInfoAt = now; this._specInfoSrc = this.spectrumColorSource; this._specInfoVal = info;
      return info;
    },
    _hslToRgb(h, s, l) {
      h = h / 360; s = s / 100; l = l / 100;
      var a = s * Math.min(l, 1 - l);
      var f = function(n) {
        var k = (n + h * 12) % 12;
        return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      };
      return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255) };
    },
    syncSpectrumUI() {
      var dirSel = $('#selSpectrumCbDir');
      if (dirSel) dirSel.value = this.spectrumCbDir || 'center';
      var bandsSel = $('#selSpectrumBands');
      if (bandsSel) bandsSel.value = this.spectrumBands;
      var srcSel = $('#selSpectrumColorSrc');
      if (srcSel) {
        srcSel.value = this.spectrumColorSource;
        var picker = $('#colorSpectrumBase')?.closest('label');
        if (picker) picker.style.display = this.spectrumColorSource === 'custom' ? '' : 'none';
        var pk = $('#colorSpectrumBase');
        if (pk) pk.value = localStorage.getItem('fb2k_spec_hex') || '#00ccff';
      }
      var opacitySlider = $('#rangeSpectrumOpacity');
      if (opacitySlider) opacitySlider.value = Math.round(this.spectrumOpacity * 100);
      var opacityLbl = $('#lblSpectrumOpacity');
      if (opacityLbl) opacityLbl.textContent = Math.round(this.spectrumOpacity * 100) + '%';
      var ledChk = $('#chkSpectrumLedStyle');
      if (ledChk) ledChk.checked = this.spectrumStyle === 'led';
      var glowChk = $('#chkSpectrumGlow');
      if (glowChk) glowChk.checked = this.spectrumGlow;
      this._syncSpectrumColorGate();
    },
    _resetAllSettings() {
      var keys = [
        'fb2k_lang', 'fb2k_theme', 'fb2k_text_bright', 'fb2k_bg_bright', 'fb2k_ui_scale', 'fb2k_font_scale',
        'fb2k_show_theme', 'fb2k_show_sw', 'fb2k_classic_btns', 'fb2k_show_spec',
        'fb2k_spec_bands', 'fb2k_spec_hue', 'fb2k_spec_opacity', 'fb2k_spec_colorsrc',
        'fb2k_spec_style', 'fb2k_spec_glow', 'fb2k_fs_spec',
        'fb2k_bar_mode', 'fb2k_cb_bottom', 'fb2k_np_layout', 'fb2k_joy_orient', 'fb2k_joy_info', 'fb2k_joy_frame', 'fb2k_joy_case', 'fb2k_joy_bands', 'fb2k_joy_fps',
        'fb2k_blur_bg', 'fb2k_bg_source', 'fb2k_blur_bg_amount', 'fb2k_bg_opacity',
        'fb2k_blend', 'fb2k_blend_color', 'fb2k_blend_hex', 'fb2k_blend_opacity', 'fb2k_blend_auto',
        'fb2k_grain', 'fb2k_grain_str', 'fb2k_theme_profiles', 'fb2k_win_opacity', 'fb2k_win_acrylic', 'fb2k_compact_only', 'fb2k_sidebar_autohide',
        'fb2k_lib_native_menu', 'fb2k_cue_filter', 'fb2k_recent_lib_queries', 'fb2k_pl_level_badge', 'fb2k_codec_icon',
        'fb2k_iso_gen_xml', 'fb2k_enable_video', 'fb2k_use_tray',
        'fb2k_pl_view_mode', 'fb2k_pl_sort', 'fb2k_pl_grid_sort', 'fb2k_pl_grid_size',
        'fb2k_pl_columns', 'fb2k_pl_col_widths_g', 'fb2k_pl_col_aligns',
        'fb2k_bio_proxy', 'bio_layout_mode', 'bio_image_ratio', 'bio_swapped', 'bio_feather_edge',
        'fb2k_accent_mode', 'fb2k_accent_hex', 'fb2k_follow_playing', 'fb2k_sidebar_mode', 'fb2k_start_view', 'fb2k_last_view', 'fb2k_np_tools_autohide', 'fb2k_lyric_save', 'fb2k_lyric_bar', 'fb2k_hide_scrollbar', 'fb2k_no_tips', 'fb2k_pl_group'
      ];
      try { window.localStorage.removeItem('fp_start_eff'); } catch (e) {}
      try {
        for (var i = 0; i < keys.length; i++) localStorage.removeItem(keys[i]);
      } catch (e) {}
      location.reload();
    },
    // 左边栏显示模式：text = 图标加文字；icons = 仅图标
    _applySidebarMode() {
      // 用户选“仅图标”就一直是图标；选“图标加文字”时，窗口变窄会被自动换成图标（宽了再换回文字，这不是用户的选择，不存设置）
      var mode = (localStorage.getItem('fb2k_sidebar_mode') === 'icons' || this._sbAutoIcons) ? 'icons' : 'text';
      document.body.dataset.sidebarMode = mode;
      $$('#sidebar .nav-item').forEach(function(item) {
        if (mode === 'icons') {
          if (item.dataset.tip && !item.dataset.tipAuto) return;   // 已有自己的提示就不覆盖
          var lab = item.querySelector('[data-i18n]');
          var key = lab ? lab.getAttribute('data-i18n') : '';
          if (!key) return;
          // 用词条键作提示，语言切换时由 i18n 自动重新翻译
          item.dataset.i18nTip = key;
          item.dataset.tip = T(key);
          item.dataset.tipAuto = '1';
        } else if (item.dataset.tipAuto) {
          delete item.dataset.tip;
          delete item.dataset.i18nTip;
          delete item.dataset.tipAuto;
        }
      });
    },
    _initSidebarAutoHide() {
      var checked = localStorage.getItem('fb2k_sidebar_autohide') === 'true';
      var chk = $('#chkSidebarAutoHide');
      if (chk) chk.checked = checked;
      this._initSidebarOrientation();
      this._setSidebarAutoHide(checked);
    },
    _setSidebarAutoHide(enabled) {
      localStorage.setItem('fb2k_sidebar_autohide', enabled);
      this._sbAutoHideApplied = null;
      this._applySidebarLayout();
    },
    _applySidebarLayout() {
      var body = $('#app-body');
      if (!body) return;
      var r = document.documentElement.getBoundingClientRect();
      var w = r.width, h = r.height;
      if (!w || !h) return;
      // 窗口由宽变窄的几个节点（只看宽度，和窗口高度无关；每个节点回升 20px 才恢复，防止在边界上来回跳）：
      //   ① < 1160：边栏从“图标加文字”自动换成纯图标（不是用户的选择，不存设置）
      //   ② 工具栏被挤成小图标（由工具栏自己量宽决定）
      //   ③ < 700：底部播放控制右移、音量收成图标（body.cb-narrow）
      //   ④ < 506（= 最小宽度 450 + 纯图标边栏 56）：边栏隐藏。用户自己勾的“边栏自动隐藏”只影响④这一项
      var narrow = this._sbNarrow === true ? (w < 720) : (w < 700);
      this._sbNarrow = narrow;
      document.body.classList.toggle('cb-narrow', narrow);
      var sbHide = this._sbHideNarrow === true ? (w < 526) : (w < 506);
      this._sbHideNarrow = sbHide;
      var autoIcons = this._sbAutoIcons === true ? (w < 1180) : (w < 1160);
      if (autoIcons !== this._sbAutoIcons) {
        this._sbAutoIcons = autoIcons;
        this._applySidebarMode();
      }
      var userWant = localStorage.getItem('fb2k_sidebar_autohide') === 'true';
      var effective = sbHide || userWant;
      if (effective === this._sbAutoHideApplied) return;
      this._sbAutoHideApplied = effective;
      body.classList.toggle('sidebar-auto-hide', effective);
      if (effective) this._bindSidebarAutoHide(); else this._unbindSidebarAutoHide();
    },
    _initSidebarOrientation() {
      if (this._sbOrientationBound) return;
      this._sbOrientationBound = true;
      var self = this;
      var schedule = function () {
        if (self._sbOrientationRaf) return;
        self._sbOrientationRaf = requestAnimationFrame(function () {
          self._sbOrientationRaf = 0;
          self._applySidebarLayout();
        });
      };
      this._applySidebarLayout();
      if (typeof ResizeObserver === 'function') {
        this._sbOrientationRO = new ResizeObserver(schedule);
        this._sbOrientationRO.observe(document.documentElement);
      }
      window.addEventListener('resize', schedule);
    },
    _bindSidebarAutoHide() {
      this._unbindSidebarAutoHide();
      var self = this;
      var sidebar = $('#sidebar');
      var trigger = $('#sidebar-trigger');
      if (!sidebar || !trigger) return;

      var SHOW_DELAY = 200;   // 鼠标停留多久才弹出（防误触）
      var HIDE_DELAY = 500;   // 离开侧栏后多久收起
      var OUT_MARGIN = 50;    // 越过侧栏右缘多少像素就快速收起

      var hideTimer = null;
      var showTimer = null;

      function clearTimers() {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        if (showTimer) { clearTimeout(showTimer); showTimer = null; }
      }
      function doShow() {
        showTimer = null;
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        sidebar.classList.add('show');
      }
      function scheduleHide(delay) {
        if (hideTimer) clearTimeout(hideTimer);
        hideTimer = setTimeout(function() {
          hideTimer = null;
          sidebar.classList.remove('show');
        }, delay);
      }

      var onTriggerEnter = function() {
        if (sidebar.classList.contains('show')) {   // 已展开时移回左缘：保持，不重排
          if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
          return;
        }
        if (showTimer) clearTimeout(showTimer);
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        showTimer = setTimeout(doShow, SHOW_DELAY);
      };
      var onTriggerLeave = function() {
        if (showTimer) { clearTimeout(showTimer); showTimer = null; }
      };
      var onSidebarEnter = function() {
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      };
      var onSidebarLeave = function() { scheduleHide(HIDE_DELAY); };
      var onDocMove = function(e) {
        if (!sidebar.classList.contains('show')) return;
        if (sidebar.contains(e.target) || trigger.contains(e.target)) return;
        var right = sidebar.getBoundingClientRect().right;
        if (e.clientX > right + OUT_MARGIN) scheduleHide(HIDE_DELAY);
      };

      trigger.addEventListener('mouseenter', onTriggerEnter);
      trigger.addEventListener('mouseleave', onTriggerLeave);
      sidebar.addEventListener('mouseenter', onSidebarEnter);
      sidebar.addEventListener('mouseleave', onSidebarLeave);
      document.addEventListener('mousemove', onDocMove);

      this._autoHideListeners = {
        trigger: trigger, sidebar: sidebar, doc: document,
        onTriggerEnter: onTriggerEnter, onTriggerLeave: onTriggerLeave,
        onSidebarEnter: onSidebarEnter, onSidebarLeave: onSidebarLeave,
        onDocMove: onDocMove
      };
      this._autoHideCleanup = clearTimers;
    },
    _unbindSidebarAutoHide() {
      var L = this._autoHideListeners;
      if (L) {
        L.trigger.removeEventListener('mouseenter', L.onTriggerEnter);
        L.trigger.removeEventListener('mouseleave', L.onTriggerLeave);
        L.sidebar.removeEventListener('mouseenter', L.onSidebarEnter);
        L.sidebar.removeEventListener('mouseleave', L.onSidebarLeave);
        L.doc.removeEventListener('mousemove', L.onDocMove);
        this._autoHideListeners = null;
      }
      var sidebar = $('#sidebar');
      if (sidebar) sidebar.classList.remove('show');
      if (this._autoHideCleanup) { this._autoHideCleanup(); this._autoHideCleanup = null; }
    },
    _applyClassicButtons() {
      var wc = $('#tb-win-controls');
      if (wc) wc.classList.toggle('classic-std', this.showClassicButtons);
      var cb = $('#tb-win-controls-cb');
      if (cb) cb.classList.toggle('classic-std', this.showClassicButtons);
    },
    _toggleVideoNav(show) {
      var btn = document.querySelector('.nav-item[data-view="video"]');
      if (btn) btn.style.display = show ? '' : 'none';
    },
    drawSpectrumLoop() {
      const canvases = [$('#cb-spectrum'), $('#spectrumCanvas'), $('#fs-spectrum'), $('#spectrumBgCanvas')].filter(Boolean);
      if (!canvases.length || !this.spectrumActive) return;
      var bands = this.spectrumBands;
      this._specFrameCount = this._specFrameCount || 0;
      this._specSizeCache = this._specSizeCache || {};

      const draw = () => {
        if (!this.spectrumActive) return;
        this._specFrameCount++;
        var skipFrames = this.spectrumStyle === 'led' ? 3 : 2;
        if (this._specFrameCount % skipFrames) { this._specRafId = requestAnimationFrame(draw); return; }
        const data = this.spectrumData || [];
        var dpr = window.devicePixelRatio || 1;

        // dB→0..1（宿主不支持 db 档时退回 weighted 0..1）；非对称平滑：起得急、落得缓
        var DB_MIN = -60, DB_MAX = 6, ATTACK_KEEP = 0.12, DECAY_KEEP = 0.82;
        var isDb = this._specScale !== 'weighted';
        var smooth = this._specSmooth;
        if (!smooth || smooth.length !== bands) smooth = this._specSmooth = new Array(bands).fill(0);
        for (var bi0 = 0; bi0 < bands; bi0++) {
          var v0 = isDb ? (data[bi0] - DB_MIN) / (DB_MAX - DB_MIN) : (data[bi0] || 0);
          if (!(v0 > 0)) v0 = 0;
          else if (v0 > 1) v0 = 1;
          var cur0 = smooth[bi0];
          smooth[bi0] = v0 > cur0
            ? cur0 * ATTACK_KEEP + v0 * (1 - ATTACK_KEEP)
            : cur0 * DECAY_KEEP + v0 * (1 - DECAY_KEEP);
        }
        var glow = this.spectrumGlow;
        var gapPx = 1.5;
        var totalBars = bands * 2;   // 镜像双塔：低频在两侧，向中间对称铺开
        // 自定义：整圈彩虹 360°；封面取色：围绕封面色相 ±67.5°（共 135°）（整圈彩虹会看不出取色效果）
        var isThemeHue = this.spectrumColorSource !== 'custom';
        var cinfo = this._spectrumColorInfo();
        var hueStart = isThemeHue ? (((cinfo.hue - 67.5) % 360) + 360) % 360 : this.spectrumBaseHue;
        var hueSpan = isThemeHue ? 135 : 360;
        var specSat = cinfo.neutral ? 0 : 1;   // 颜色来源是中性灰：饱和度归零，频谱纯灰

        // 底部控制栏频谱（居中方向）：鼠标靠近中间的播放控制区时，左右两塔向两侧让出中间一段，移开后缓缓合拢
        // 感应范围比让位范围再向两边多出一截，鼠标快到按钮、总时长数字、静音喇叭时就开始让
        if (!this._cbGapBound) {
          var _bar = $('#tb-controlbar');
          var _grp = $('#cb-button-group');
          if (_bar && _grp) {
            this._cbGapBound = true;
            this._cbGapTarget = 0; this._cbGapCur = 0;
            var _selfGap = this;
            _bar.addEventListener('mousemove', function (e) {
              var cv = $('#cb-spectrum');
              if (!cv || cv.clientWidth < 1) { _selfGap._cbGapTarget = 0; return; }
              var cr = cv.getBoundingClientRect();
              var cx = cr.left + cr.width / 2;
              // 让位范围：播放按钮组 + 左边的总时长数字 + 右边的静音喇叭（看不见的元素宽度为 0，自动忽略）
              var half = 0;
              [_grp, $('#cb-duration'), $('#cb-mute-icon')].forEach(function (el) {
                if (!el) return;
                var r = el.getBoundingClientRect();
                if (r.width < 1) return;
                half = Math.max(half, Math.abs(r.left - cx), Math.abs(r.right - cx));
              });
              if (Math.abs(e.clientX - cx) <= half + 60) _selfGap._cbGapTarget = Math.max(0, Math.min(half + 22, cr.width * 0.4));
              else _selfGap._cbGapTarget = 0;
            });
            _bar.addEventListener('mouseleave', function () { _selfGap._cbGapTarget = 0; });
          }
        }
        if (this._cbGapCur !== this._cbGapTarget) {
          this._cbGapCur += (this._cbGapTarget - this._cbGapCur) * 0.35;
          if (Math.abs(this._cbGapTarget - this._cbGapCur) < 0.5) this._cbGapCur = this._cbGapTarget;
        }

        for (var ci = 0; ci < canvases.length; ci++) {
          var canvas = canvases[ci];
          if (!canvas || !canvas.parentNode) continue;
          if (canvas.offsetParent === null && canvas.clientWidth === 0) continue;
          var ctx = canvas.getContext('2d');
          var w = canvas.clientWidth;
          var h = canvas.clientHeight;
          if (w < 1 || h < 1) continue;
          var isFullscreenBg = canvas.id === 'spectrumBgCanvas' || canvas.id === 'fs-spectrum';
          var canvasDpr = isFullscreenBg ? 1 : dpr;

          var cached = this._specSizeCache[ci];
          if (!cached || cached.w !== w || cached.h !== h || cached.dpr !== canvasDpr) {
            canvas.width = w * canvasDpr;
            canvas.height = h * canvasDpr;
            this._specSizeCache[ci] = { w: w, h: h, dpr: canvasDpr };
          }
          ctx.setTransform(canvasDpr, 0, 0, canvasDpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          // 方向：只有底部控制栏频谱可选。up = 自下向上；down = 自上向下（瀑布）；center = 以进度线（垂直居中）为轴上下对称
          var dir = canvas.id === 'cb-spectrum' ? (this.spectrumCbDir || 'center') : 'up';
          // 中间让位：gapHalf = 半个柱间隙 +（悬停按钮时）额外让出的半宽；左塔在 [0, w/2-gapHalf]，右塔从 w/2+gapHalf 起
          var gapHalf = gapPx / 2 + (canvas.id === 'cb-spectrum' && dir === 'center' ? (this._cbGapCur || 0) : 0);
          var barW = ((w / 2 - gapHalf) - (bands - 1) * gapPx) / bands;
          if (barW < 0.3) continue;
          var xOf = function (i) { return i < bands ? i * (barW + gapPx) : w / 2 + gapHalf + (i - bands) * (barW + gapPx); };
          var barTop = function (hv) { return dir === 'down' ? 0 : dir === 'center' ? (h - hv) / 2 : h - hv; };

          if (this.spectrumStyle === 'led') {
            // LED 灯珠横向切片占满柱宽、纵向 3px 灯珠 + 1.5px 间隙（整块正方形在宽柱下会变形）
            var segH = 3;
            var segStep = segH + 1.5;
            var maxSegs = Math.max(1, Math.floor((h - segH) / segStep) + 1);

            for (var i = 0; i < totalBars; i++) {
              var bi = i < bands ? i : totalBars - 1 - i;
              var level = smooth[bi];
              var litCount = Math.round(level * maxSegs);
              var x = xOf(i);
              var hue = hueStart + bi * (hueSpan / bands);
              var hVal = level * h;
              var yTop0 = barTop(hVal);
              // 发光铺满整柱高度（与柱状同一套光晕），灯珠切片叠在光晕之上
              if (glow && hVal > 2) {
                ctx.fillStyle = 'hsla(' + hue + ', ' + (90*specSat) + '%, 60%, 0.16)';
                ctx.fillRect(x - 4, yTop0 - 4, barW + 8, hVal + 8);
                ctx.fillStyle = 'hsla(' + hue + ', ' + (90*specSat) + '%, 62%, 0.26)';
                ctx.fillRect(x - 2, yTop0 - 2, barW + 4, hVal + 4);
              }

              if (dir === 'center') {
                // 居中：从中线向上、向下各点亮一半灯珠
                var halfMax = Math.max(1, Math.floor(maxSegs / 2));
                var halfLit = Math.round(level * halfMax);
                for (var k = 0; k < halfLit; k++) {
                  var tk = k / halfMax;
                  ctx.fillStyle = 'hsla(' + hue + ', ' + (88*specSat) + '%, ' + (58 + (1 - tk) * 22) + '%, ' + (0.7 + (1 - tk) * 0.3) + ')';
                  ctx.fillRect(x, h / 2 - 0.75 - segH - k * segStep, barW, segH);
                  ctx.fillRect(x, h / 2 + 0.75 + k * segStep, barW, segH);
                }
              } else {
                for (var j = 0; j < maxSegs; j++) {
                  if (j >= litCount) continue;
                  var y = dir === 'down' ? j * segStep : h - segH - j * segStep;
                  var t = j / maxSegs;
                  ctx.fillStyle = 'hsla(' + hue + ', ' + (88*specSat) + '%, ' + (58 + (1 - t) * 22) + '%, ' + (0.7 + (1 - t) * 0.3) + ')';
                  ctx.fillRect(x, y, barW, segH);
                }
              }
            }
          } else {
            for (var i = 0; i < totalBars; i++) {
              var bi = i < bands ? i : totalBars - 1 - i;
              var hVal = smooth[bi] * h;
              if (hVal < 1) continue;
              var x = xOf(i);
              var hue = hueStart + bi * (hueSpan / bands);

              var yTop = barTop(hVal);
              if (glow && hVal > 2) {
                ctx.fillStyle = 'hsla(' + hue + ', ' + (90*specSat) + '%, 60%, 0.16)';
                ctx.fillRect(x - 4, yTop - 4, barW + 8, hVal + 8);
                ctx.fillStyle = 'hsla(' + hue + ', ' + (90*specSat) + '%, 62%, 0.26)';
                ctx.fillRect(x - 2, yTop - 2, barW + 4, hVal + 4);
              }
              ctx.fillStyle = 'hsla(' + hue + ', ' + (85*specSat) + '%, 60%, 0.92)';
              ctx.fillRect(x, yTop, barW, hVal);
            }
          }
        }
        this._specRafId = requestAnimationFrame(draw);
      };
      draw();
    },
    initBio() {
      this._bioArtist = '';
      this._bioMode = 'horiz';
      this._bioRatio = 40;
      this._bioSwapped = true;
      this._bioDragging = false;
      this._bioImageList = [];
      this._bioImageIndex = 0;
      this._bioSlideTimer = null;
      this._bioAuto = false;
      this._bioFeather = false;

      try {
        var m = localStorage.getItem('bio_layout_mode');
        if (m === 'horiz' || m === 'vert') { this._bioAuto = false; this._bioMode = m; }
        else if (m === 'auto') { this._bioAuto = true; }
        var r = parseInt(localStorage.getItem('bio_image_ratio'), 10);
        if (r >= 10 && r <= 80) this._bioRatio = r;
        var s = localStorage.getItem('bio_swapped');
        if (s === 'true') this._bioSwapped = true;
        else if (s === 'false') this._bioSwapped = false;
        var feather = localStorage.getItem('bio_feather_edge');
        if (feather === 'true') this._bioFeather = true;
      } catch(e) {}

      this._initBioLayout();

      var cur = fb.state && fb.state.currentTrack;
      if (cur && cur.artist) {
        this.loadBio(cur.artist);
      } else {
        this._showBioState('empty');
      }
    },
    _initBioLayout() {
      var self = this;

      var btns = document.querySelectorAll('#view-intro .bio-mode-btn');
      btns.forEach(function(btn) {
        btn.addEventListener('click', function() {
          var mode = this.dataset.mode;
          if (mode === 'auto') { self._setBioMode('auto'); return; }
          if (mode === 'horiz' || mode === 'vert') { self._setBioMode(mode); }
          var swap = this.dataset.swap;
          if (swap === 'horiz' || swap === 'vert') {
            self._bioSwapped = !self._bioSwapped;
            self._applySwap();
          }
        });
      });
      this._updateModeBtn();
      this._applySwap();
      this._applyBioFeather();
      this._applyRatio();
      if (this._bioAuto) { this._applyAutoLayout(); }
      var autoCheck = function() { self._applyAutoCheck(); };
      window.addEventListener('resize', autoCheck);

      var imgPane = $('#bio-split-image');
      if (imgPane) {
        imgPane.addEventListener('wheel', function(e) {
          if (!self._bioImageList || self._bioImageList.length < 2) return;
          e.preventDefault();
          var len = self._bioImageList.length;
          if (e.deltaY > 0) {
            self._bioImageIndex = (self._bioImageIndex + 1) % len;
          } else {
            self._bioImageIndex = (self._bioImageIndex - 1 + len) % len;
          }
          self._setBioImage(self._bioImageIndex);
          if (self._bioSlideTimer) {
            clearInterval(self._bioSlideTimer);
            self._startBioSlideshow();
          }
        }, { passive: false });
      }

      var divider = $('#bio-split-divider');
      if (!divider) return;
      divider.addEventListener('mousedown', function(e) {
        e.preventDefault();
        self._bioDragging = true;
        divider.classList.add('dragging');
        document.body.style.cursor = self._bioMode === 'horiz' ? 'col-resize' : 'row-resize';
        document.body.style.userSelect = 'none';
      });

      document.addEventListener('mousemove', function(e) {
        if (!self._bioDragging) return;
        var split = $('#bio-split');
        if (!split) return;
        var rect = split.getBoundingClientRect();
        var ratio;
        if (self._bioMode === 'horiz') {
          var totalW = rect.width;
          var offsetX = e.clientX - rect.left;
          var dividerW = 5;
          ratio = Math.max(10, Math.min(80, (offsetX / totalW) * 100));
        } else {
          var totalH = rect.height;
          var offsetY = e.clientY - rect.top;
          dividerW = 5;
          ratio = Math.max(10, Math.min(80, (offsetY / totalH) * 100));
        }
        ratio = Math.round(ratio);
        self._bioRatio = ratio;
        self._applyRatio();
      });

      document.addEventListener('mouseup', function() {
        if (!self._bioDragging) return;
        self._bioDragging = false;
        var divider = $('#bio-split-divider');
        if (divider) divider.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        try { localStorage.setItem('bio_image_ratio', self._bioRatio); } catch(e) {}
      });
    },
    _applySwap() {
      var split = $('#bio-split');
      if (!split) return;
      split.classList.toggle('swapped', this._bioSwapped);
      this._applyRatio();
      try { localStorage.setItem('bio_swapped', this._bioSwapped); } catch(e) {}
    },
    _applyBioFeather() {
      var imgPane = $('#bio-split-image');
      if (imgPane) imgPane.classList.toggle('feathered', !!this._bioFeather);
    },
    _applyAutoLayout() {
      var split = $('#bio-split');
      if (!split) return;
      var rect = split.getBoundingClientRect();
      var target = rect.width > rect.height ? 'horiz' : 'vert';
      if (!this._bioAuto) return;
      var btn = document.querySelector('.bio-mode-btn[data-mode="' + target + '"]');
      if (btn) { btn.click(); this._bioAuto = true; }
    },
    _applyAutoCheck() {
      if (!this._bioAuto) return;
      var split = $('#bio-split');
      if (!split) return;
      var rect = split.getBoundingClientRect();
      var target = rect.width > rect.height ? 'horiz' : 'vert';
      if (target === this._bioMode) return;
      var btn = document.querySelector('.bio-mode-btn[data-mode="' + target + '"]');
      if (btn) { btn.click(); this._bioAuto = true; this._updateModeBtn(); }
    },
    _applyRatio() {
      var split = $('#bio-split');
      if (!split) return;
      var swapped = this._bioSwapped;
      var firstPane = swapped ? $('#bio-split-text') : $('#bio-split-image');
      var secondPane = swapped ? $('#bio-split-image') : $('#bio-split-text');
      if (!firstPane || !secondPane) return;
      if (this._bioMode === 'horiz') {
        firstPane.style.width = this._bioRatio + '%';
        firstPane.style.height = '100%';
        firstPane.style.flex = 'none';
        secondPane.style.flex = '1';
        secondPane.style.width = '';
        secondPane.style.height = '100%';
      } else {
        firstPane.style.height = this._bioRatio + '%';
        firstPane.style.width = '100%';
        firstPane.style.flex = 'none';
        secondPane.style.flex = '1';
        secondPane.style.height = '';
        secondPane.style.width = '100%';
      }
    },
    _setBioMode(mode) {
      if (mode === 'auto') {
        if (this._bioAuto) {
          this._bioAuto = false;
          this._updateModeBtn();
          try { localStorage.setItem('bio_layout_mode', this._bioMode); } catch(e) {}
        } else {
          this._bioAuto = true;
          this._applyAutoLayout();
          this._updateModeBtn();
          try { localStorage.setItem('bio_layout_mode', 'auto'); } catch(e) {}
        }
        return;
      }
      if (mode === this._bioMode) return;
      this._bioAuto = false;
      this._bioMode = mode;
      var split = $('#bio-split');
      if (split) {
        split.classList.remove('horiz', 'vert');
        split.classList.add(mode);
      }
      this._applyRatio();
      this._updateModeBtn();
      try { localStorage.setItem('bio_layout_mode', mode); } catch(e) {}
    },
    _updateModeBtn() {
      var btns = document.querySelectorAll('#view-intro .bio-mode-btn');
      btns.forEach(function(btn) {
        var mode = btn.dataset.mode;
        var swap = btn.dataset.swap;
        if (mode) {
          if (mode === 'auto') { btn.classList.toggle('active', this._bioAuto); }
          else { btn.classList.toggle('active', !this._bioAuto && mode === this._bioMode); }
        }
        if (swap) {
          btn.style.display = (swap === this._bioMode) ? '' : 'none';
        }
      }.bind(this));
    },
    _cleanArtist(name) {
      return name.replace(/[/\\|:]/g, '-').replace(/\*/g, 'x').replace(/"/g, "''").replace(/[<>]/g, '_').replace(/\?/g, '').replace(/^\./, '_').replace(/\.+$/, '').trim();
    },
    _md5(data) {
      var s = String(data);
      var safeAdd = function(x, y) { var lsw = (x & 0xFFFF) + (y & 0xFFFF); var msw = (x >> 16) + (y >> 16) + (lsw >> 16); return (msw << 16) | (lsw & 0xFFFF); };
      var bitRotateLeft = function(num, cnt) { return (num << cnt) | (num >>> (32 - cnt)); };
      var md5cmn = function(q, a, b, x, s, t) { return safeAdd(bitRotateLeft(safeAdd(safeAdd(a, q), safeAdd(x, t)), s), b); };
      var md5ff = function(a, b, c, d, x, s, t) { return md5cmn((b & c) | (~b & d), a, b, x, s, t); };
      var md5gg = function(a, b, c, d, x, s, t) { return md5cmn((b & d) | (c & ~d), a, b, x, s, t); };
      var md5hh = function(a, b, c, d, x, s, t) { return md5cmn(b ^ c ^ d, a, b, x, s, t); };
      var md5ii = function(a, b, c, d, x, s, t) { return md5cmn(c ^ (b | ~d), a, b, x, s, t); };
      var binlMD5 = function(x, len) {
        x[len >> 5] |= 0x80 << (len % 32);
        x[((len + 64) >>> 9 << 4) + 14] = len;
        var i, olda, oldb, oldc, oldd, a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
        for (i = 0; i < x.length; i += 16) {
          olda = a; oldb = b; oldc = c; oldd = d;
          a = md5ff(a, b, c, d, x[i], 7, -680876936); d = md5ff(d, a, b, c, x[i + 1], 12, -389564586); c = md5ff(c, d, a, b, x[i + 2], 17, 606105819); b = md5ff(b, c, d, a, x[i + 3], 22, -1044525330);
          a = md5ff(a, b, c, d, x[i + 4], 7, -176418897); d = md5ff(d, a, b, c, x[i + 5], 12, 1200080426); c = md5ff(c, d, a, b, x[i + 6], 17, -1473231341); b = md5ff(b, c, d, a, x[i + 7], 22, -45705983);
          a = md5ff(a, b, c, d, x[i + 8], 7, 1770035416); d = md5ff(d, a, b, c, x[i + 9], 12, -1958414417); c = md5ff(c, d, a, b, x[i + 10], 17, -42063); b = md5ff(b, c, d, a, x[i + 11], 22, -1990404162);
          a = md5ff(a, b, c, d, x[i + 12], 7, 1804603682); d = md5ff(d, a, b, c, x[i + 13], 12, -40341101); c = md5ff(c, d, a, b, x[i + 14], 17, -1502002290); b = md5ff(b, c, d, a, x[i + 15], 22, 1236535329);
          a = md5gg(a, b, c, d, x[i + 1], 5, -165796510); d = md5gg(d, a, b, c, x[i + 6], 9, -1069501632); c = md5gg(c, d, a, b, x[i + 11], 14, 643717713); b = md5gg(b, c, d, a, x[i], 20, -373897302);
          a = md5gg(a, b, c, d, x[i + 5], 5, -701558691); d = md5gg(d, a, b, c, x[i + 10], 9, 38016083); c = md5gg(c, d, a, b, x[i + 15], 14, -660478335); b = md5gg(b, c, d, a, x[i + 4], 20, -405537848);
          a = md5gg(a, b, c, d, x[i + 9], 5, 568446438); d = md5gg(d, a, b, c, x[i + 14], 9, -1019803690); c = md5gg(c, d, a, b, x[i + 3], 14, -187363961); b = md5gg(b, c, d, a, x[i + 8], 20, 1163531501);
          a = md5gg(a, b, c, d, x[i + 13], 5, -1444681467); d = md5gg(d, a, b, c, x[i + 2], 9, -51403784); c = md5gg(c, d, a, b, x[i + 7], 14, 1735328473); b = md5gg(b, c, d, a, x[i + 12], 20, -1926607734);
          a = md5hh(a, b, c, d, x[i + 5], 4, -378558); d = md5hh(d, a, b, c, x[i + 8], 11, -2022574463); c = md5hh(c, d, a, b, x[i + 11], 16, 1839030562); b = md5hh(b, c, d, a, x[i + 14], 23, -35309556);
          a = md5hh(a, b, c, d, x[i + 1], 4, -1530992060); d = md5hh(d, a, b, c, x[i + 4], 11, 1272893353); c = md5hh(c, d, a, b, x[i + 7], 16, -155497632); b = md5hh(b, c, d, a, x[i + 10], 23, -1094730640);
          a = md5hh(a, b, c, d, x[i + 13], 4, 681279174); d = md5hh(d, a, b, c, x[i], 11, -358537222); c = md5hh(c, d, a, b, x[i + 3], 16, -722521979); b = md5hh(b, c, d, a, x[i + 6], 23, 76029189);
          a = md5hh(a, b, c, d, x[i + 9], 4, -640364487); d = md5hh(d, a, b, c, x[i + 12], 11, -421815835); c = md5hh(c, d, a, b, x[i + 15], 16, 530742520); b = md5hh(b, c, d, a, x[i + 2], 23, -995338651);
          a = md5ii(a, b, c, d, x[i], 6, -198630844); d = md5ii(d, a, b, c, x[i + 7], 10, 1126891415); c = md5ii(c, d, a, b, x[i + 14], 15, -1416354905); b = md5ii(b, c, d, a, x[i + 5], 21, -57434055);
          a = md5ii(a, b, c, d, x[i + 12], 6, 1700485571); d = md5ii(d, a, b, c, x[i + 3], 10, -1894986606); c = md5ii(c, d, a, b, x[i + 10], 15, -1051523); b = md5ii(b, c, d, a, x[i + 1], 21, -2054922799);
          a = md5ii(a, b, c, d, x[i + 8], 6, 1873313359); d = md5ii(d, a, b, c, x[i + 15], 10, -30611744); c = md5ii(c, d, a, b, x[i + 6], 15, -1560198380); b = md5ii(b, c, d, a, x[i + 13], 21, 1309151649);
          a = md5ii(a, b, c, d, x[i + 4], 6, -145523070); d = md5ii(d, a, b, c, x[i + 11], 10, -1120210379); c = md5ii(c, d, a, b, x[i + 2], 15, 718787259); b = md5ii(b, c, d, a, x[i + 9], 21, -343485551);
          a = safeAdd(a, olda); b = safeAdd(b, oldb); c = safeAdd(c, oldc); d = safeAdd(d, oldd);
        }
        return [a, b, c, d];
      };
      var binl2hex = function(binarray) {
        var hexTab = '0123456789abcdef', str = '';
        for (var i = 0; i < binarray.length * 4; i++) {
          str += hexTab.charAt((binarray[i >> 2] >> ((i % 4) * 8 + 4)) & 0xF) + hexTab.charAt((binarray[i >> 2] >> ((i % 4) * 8)) & 0xF);
        }
        return str;
      };
      var str2binl = function(str) {
        var bytes = [];
        for (var i = 0; i < str.length; i++) {
          var cc = str.charCodeAt(i);
          if (cc < 128) bytes.push(cc);
          else if (cc < 2048) { bytes.push(192 | (cc >> 6)); bytes.push(128 | (cc & 63)); }
          else if (cc < 55296 || cc >= 57344) { bytes.push(224 | (cc >> 12)); bytes.push(128 | ((cc >> 6) & 63)); bytes.push(128 | (cc & 63)); }
          else { i++; cc = 65536 + ((cc & 1023) << 10) | (str.charCodeAt(i) & 1023); bytes.push(240 | (cc >> 18)); bytes.push(128 | ((cc >> 12) & 63)); bytes.push(128 | ((cc >> 6) & 63)); bytes.push(128 | (cc & 63)); }
        }
        var bin = [];
        for (var j = 0; j < bytes.length; j++) {
          bin[j >> 2] |= (bytes[j] & 255) << ((j % 4) << 3);
        }
        return bin;
      };
      var len = (function(s) { var n = 0; for (var i = 0; i < s.length; i++) { var cc = s.charCodeAt(i); if (cc < 128) n++; else if (cc < 2048) n += 2; else if (cc < 55296 || cc >= 57344) n += 3; else { i++; n += 4; } } return n; })(s);
      var bin = binlMD5(str2binl(s), len * 8);
      return binl2hex(bin);
    },
    _kugouSignature(params, data) {
      data = data || '';
      var secret = 'OIlwieks28dk2k092lksi2UIkp';
      var keys = Object.keys(params).sort();
      var parts = [];
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var v = typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k];
        parts.push(k + '=' + v);
      }
      var joined = parts.join('');
      var toHash = secret + joined + data + secret;
      return this._md5(toHash);
    },
    _kugouRandomString(len) {
      len = len || 16;
      var keyString = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      var result = '';
      for (var i = 0; i < len; i++) {
        result += keyString.charAt(Math.floor(Math.random() * keyString.length));
      }
      return result;
    },
    _getArtImgDir(artist) {
      var self = this;
      return fb.misc.getProfilePath().then(function(r) {
        var profile = r.path || r.value;
        var firstChar = artist.trim().charAt(0).toLowerCase();
        if (!firstChar) firstChar = '_';
        var cleanName = self._cleanArtist(artist).slice(0, 40);
        return profile + '\\yttm\\art_img\\' + firstChar + '\\' + cleanName + '\\';
      }).catch(function() { return null; });
    },
    _loadArtistImage(artist) {
      var img = $('#bio-artist-img');
      var placeholder = $('#bio-img-placeholder');
      var counter = $('#bio-image-counter');
      if (!img || !placeholder) return;
      img.style.display = 'none';
      img.src = '';
      placeholder.style.display = 'flex';

      this._stopBioSlideshow();
      this._bioImageList = [];
      this._bioImageIndex = 0;

      if (counter) { counter.textContent = ''; }
      if (!artist) return;
      var self = this;
      var exts = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];

      this._getArtImgDir(artist).then(function(dir) {
        if (!dir) return;
        return fb.file.list(dir).then(function(list) {
          var files = Array.isArray(list) ? list : (list && list.files ? list.files : []);
          if (!files || !files.length) {
            self._downloadArtistImages(artist);
            return;
          }

          var imageFiles = [];
          for (var i = 0; i < files.length; i++) {
            var fn = typeof files[i] === 'string' ? files[i] : (files[i].name || files[i].path || '');
            var lower = fn.toLowerCase();
            for (var e = 0; e < exts.length; e++) {
              if (lower.endsWith(exts[e])) { imageFiles.push(dir + fn); break; }
            }
          }
          if (!imageFiles.length) {
            self._downloadArtistImages(artist);
            return;
          }
          self._bioImageList = imageFiles;

          var startIdx = Math.floor(Math.random() * imageFiles.length);
          self._bioImageIndex = startIdx;
          self._setBioImage(startIdx);
          if (imageFiles.length > 1) {
            self._startBioSlideshow();
          }
        }).catch(function() {});
      });
    },
    _downloadArtistImages(artist, force) {
      var self = this;
      var artistName = String(artist == null ? '' : artist).trim();
      if (!artistName) return Promise.resolve();
      if (!force) {
        return new Promise(function(resolve) {
          var run = function() { self._downloadArtistImagesNow(artistName).then(resolve, resolve); };
          if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 3000 });
          else setTimeout(run, 800);
        });
      }
      return self._downloadArtistImagesNow(artistName, force);
    },
    _downloadArtistImagesNow(artistName, force) {
      var self = this;
      return self._getArtImgDir(artistName).then(function(dir) {
        if (!dir) return;
        return self._calcImgGetNo(dir, artistName, force).then(function(getNo) {
          if (!getNo) {
            return;
          }
          return self._fetchAndDownloadImages(artistName, dir, getNo);
        });
      }).catch(function() {});
    },
    _calcImgGetNo(dir, artistName, force) {
      var self = this;
      var updateTxt = dir + 'update.txt';
      var ex = 28 * 24 * 3600 * 1000;
      var a = self._cleanArtist(artistName);
      var escA = String(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var isLfmImg = function(fn) {
        if (a) {
          var re = new RegExp('^' + escA + '_[^.]+\\.(jpg|jpeg|png|webp|gif)$', 'i');
          if (re.test(fn)) return true;
          var re2 = new RegExp('^' + escA + '\\.(jpg|jpeg|png|webp|gif)$', 'i');
          if (re2.test(fn)) return true;
        }
        return /_?[a-f0-9]{32}\.jpg$/i.test(fn);
      };
      var countImgs = function() {
        return fb.file.list(dir).then(function(list) {
          var files = Array.isArray(list) ? list : (list && list.files ? list.files : []);
          var imNo = 0;
          for (var i = 0; i < files.length; i++) {
            var fn = typeof files[i] === 'string' ? files[i] : (files[i].name || '');
            if (isLfmImg(fn)) imNo++;
          }
          return imNo;
        }).catch(function() { return 0; });
      };
      return fb.file.exists(updateTxt).then(function(ex2) {
        if (!ex2 || !ex2.exists) return 5;
        return self._getFileMtime(updateTxt).then(function(mt) {
          if (!force && mt && (Date.now() - mt) <= ex) {
            return countImgs().then(function(imNo) {
              if (imNo <= 0) return 5;
              return 0;
            });
          }
          return countImgs().then(function(imNo) {
            var newImgNo = 5 - imNo;
            if (newImgNo > 0) return newImgNo;
            return 5;
          });
        }).catch(function() { return 5; });
      }).catch(function() { return 5; });
    },
    _fetchAndDownloadImages(artistName, dir, getNo) {
      var self = this;
      var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
      var updateTxt = dir + 'update.txt';
      toast(Tf('正在获取 {0} 的图片…', artistName), 'info');
      return self._ensureDir(dir).then(function() {
        return self._downloadMultiPlatformImages(artistName, dir).catch(function() { return false; });
      }).then(function(anyOk) {
        var a = self._cleanArtist(artistName);
        var done = 0, skip = 0, failed = 0;
        var url = 'https://www.last.fm/music/' + encodeURIComponent(artistName) + '/+images';
        var lfmReq = self._httpRequest(url, { responseType: 'text', headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } });
        var lfmTimeout = new Promise(function(resolve, reject) {
          setTimeout(function() { reject(new Error('last.fm 请求超时(8s)')); }, 8000);
        });
        return Promise.race([lfmReq, lfmTimeout]).then(function(resp) {
          var links = [];
          if (resp && resp.body) {
            var parser = new DOMParser();
            var doc;
            try { doc = parser.parseFromString(resp.body, 'text/html'); } catch (e) {}
            if (doc) {
              var imgs = doc.querySelectorAll('img');
              for (var i = 0; i < imgs.length; i++) {
                var src = imgs[i].getAttribute('src') || '';
                if (src.indexOf('avatar170s/') >= 0) links.push(src.replace('avatar170s/', ''));
              }
              links = Array.from(new Set(links));
            }
          }
          var tasks = links.slice(0, getNo).map(function(link) {
            var last = link.substring(link.lastIndexOf('/') + 1);
            var name = last || ('img' + Math.random().toString(16).slice(2, 8));
            return { url: link, path: dir + a + '_' + name + '.jpg' };
          });
          var chain = Promise.resolve();
          tasks.forEach(function(t) {
            chain = chain.then(function() {
              return fb.file.exists(t.path).then(function(ex) {
                if (ex && ex.exists) { skip++; return; }
                return self._downloadImageFile(t.url, t.path, UA).then(function(ok) {
                  if (ok) done++; else failed++;
                }).catch(function() { failed++; });
              }).catch(function() { failed++; });
            });
          });
          return chain;
        }).catch(function(e) {
          var msg = (e && e.message) || String(e);

          return Promise.resolve();
        }).then(function() {
          if (done > 0 || skip > 0) {
            fb.file.write(updateTxt, String(Date.now())).catch(function() {});
          }
          if (done) toast(Tf('已下载 {0} 张图片', done) + (skip ? Tf('（跳过 {0} 张已有）', skip) : '') + (failed ? Tf('（失败 {0} 张）', failed) : ''), 'success');
          else if (skip) toast('图片已存在，无需下载', 'info');
          else if (anyOk) toast('已下载图片', 'success');
          else if (failed) toast('图片下载失败', 'error');
          else toast('未找到可下载的图片', 'info');
          if (done || skip || anyOk) self._loadArtistImage(artistName);
        });
      });
    },
    _httpRequest(url, opts) {
      var self = this;
      opts = opts || {};
      if (/^https:/i.test(url)) {
        return self._bioProxyRequest(url, opts).catch(function(e) {
          return self._fetchFallbackChain(url, opts);
        });
      }
      return fb.http.request(url, opts).then(function(resp) {
        if (resp && resp.success && resp.body) return { status: resp.status || 200, body: resp.body, success: true };
        return Promise.reject(new Error((resp && resp.error) || 'http fail'));
      });
    },
    _httpPostRequest(url, bodyStr, opts) {
      opts = opts || {};
      var timeout = opts.timeout || 20000;
      return new Promise(function(resolve, reject) {
        var reqId = null, off = null, timer = null, done = false;
        function cleanup() {
          if (timer) { clearTimeout(timer); timer = null; }
          if (off) { off(); off = null; }
        }
        function finish(cb, val) { if (done) return; done = true; cleanup(); cb(val); }
        off = onEvent('http:response', function(data) {
          if (!data || !reqId || data.requestId !== reqId) return;
          if (data.success === false) { finish(reject, new Error(data.error || 'http.post fail')); return; }
          finish(resolve, data);
        });
        timer = setTimeout(function() {
          if (reqId) invoke('http.abort', { requestId: reqId }).catch(function() {});
          finish(reject, new Error('HTTP POST 超时(' + (timeout + 3000) + 'ms)'));
        }, timeout + 3000);
        invoke('http.post', {
          url: url, body: bodyStr, responseType: opts.responseType || 'text',
          timeout: timeout, headers: opts.headers || {}
        }).then(function(ack) {
          if (!ack || ack.success === false) { finish(reject, new Error((ack && ack.error) || 'http.post 分发失败')); return; }
          if (!ack.async) { finish(resolve, ack); return; }
          reqId = ack.requestId;
        }).catch(function(e) { finish(reject, e); });
      });
    },
    _fetchFallbackChain(url, opts) {
      var self = this;
      if (typeof fetch === 'function') {
        try {
          return fetch(url, { mode: 'cors', credentials: 'omit' }).then(function(resp) {
            if (!resp || !resp.ok) return Promise.reject(new Error('HTTP ' + (resp && resp.status)));
            var type = opts.responseType;
            if (type === 'arraybuffer' || type === 'binary') return resp.arrayBuffer();
            return resp.text();
          }).then(function(body) {
            return { status: 200, body: body, success: true };
          }).catch(function() {
            return self._httpFbFallback(url, opts);
          });
        } catch (e) {
          return self._httpFbFallback(url, opts);
        }
      }
      return self._httpFbFallback(url, opts);
    },
    _httpFbFallback(url, opts) {
      var self = this;
      var insecureOpts = Object.assign({}, opts || {}, { insecureTls: true });
      return fb.http.request(url, insecureOpts).then(function(resp) {
        if (resp && resp.success && resp.body) return { status: resp.status || 200, body: resp.body, success: true };
        return Promise.reject(new Error((resp && resp.error) || 'fb.http fail'));
      });
    },
    _probeHttp(port) {
      return fetch('http://127.0.0.1:' + port + '/ping', { mode: 'cors' })
        .then(function(r) { return !!(r && r.ok); })
        .catch(function() { return false; });
    },
    _ensureDownloadProxy() {
      var self = this;
      if (self._dlProxyStarting) return self._dlProxyStarting;
      self._dlProxyStarting = self._probeHttp(3001).then(function(ok) {
        if (ok) return true;
        return fb.misc.getProfilePath().then(function(r) {
          var profile = (r && (r.path || r.value || r.profilePath)) || '';
          profile = String(profile).replace(/[\\\/]+$/, '');
          var tmpl = (self._themeDirName || 'FPrism_WUI');
          var proxyPath = profile + '\\webview-ui\\' + tmpl + '\\download-proxy.js';
          var cmd = 'cmd /c start "" /b node "' + proxyPath + '"';
          return invoke('shell.exec', { command: cmd }).then(function() {
            return new Promise(function(res) { setTimeout(res, 1000); }).then(function() {
              return self._probeHttp(3001);
            });
          });
        });
      }).catch(function() { return false; }).then(function(ok) {
        self._dlProxyStarting = null;
        return ok;
      });
      return self._dlProxyStarting;
    },
    _getProxyBase() {
      var self = this;
      if (self._cachedProxyBase && (Date.now() - self._cachedProxyBase.t) < 30000) {
        return Promise.resolve(self._cachedProxyBase);
      }
      return self._ensureDownloadProxy().then(function() {
        self._cachedProxyBase = { base: 'http://127.0.0.1:3001', kind: 'standalone', t: Date.now() };
        try { localStorage.setItem('fb2k_bio_proxy', 'standalone'); } catch (e) {}
        return self._cachedProxyBase;
      });
    },
    _bioProxyRequest(url, opts) {
      var self = this;
      return self._getProxyBase().then(function(pb) {
        var proxy = pb.base + '/bioImage?url=' + encodeURIComponent(url);
        return fetch(proxy).then(function(resp) {
          if (!resp || !resp.ok) return Promise.reject(new Error('HTTP ' + (resp && resp.status)));
          return resp.arrayBuffer().then(function(ab) {
            var type = opts && opts.responseType;
            if (type === 'arraybuffer' || type === 'binary') return { status: 200, body: ab, success: true };
            return { status: 200, body: new TextDecoder('utf-8').decode(ab), success: true };
          });
        });
      });
    },
    _downloadImageFile(url, saveTo, ua) {
      var self = this;
      var dir = saveTo.replace(/[^\\/]+$/, '');
      return self._ensureDir(dir).then(function() {
        var opts = { responseType: 'arraybuffer' };
        if (ua) opts.headers = { 'User-Agent': ua, 'Accept-Language': 'en-US,en;q=0.9' };
        return self._httpRequest(url, opts).then(function(resp) {
          if (!resp || !resp.body) {
            return false;
          }
          var body = resp.body;
          if (body instanceof ArrayBuffer) {
            return fb.file.writeBinary(saveTo, new Uint8Array(body)).then(function() { return true; }).catch(function(e) {  return false; });
          } else if (body instanceof Uint8Array) {
            return fb.file.writeBinary(saveTo, body).then(function() { return true; }).catch(function(e) {  return false; });
          } else if (typeof body === 'string' && body.length) {
            var b64 = String(body).split(',')[1] || String(body);
            b64 = b64.replace(/\s+/g, '');
            return fb.file.write(saveTo, 'base64:' + b64, { encoding: 'binary' }).then(function() { return true; }).catch(function(e) {  return false; });
          }

          return false;
        }).catch(function(e) {
          return false;
        });
      });
    },
    _b64ToBytes(b64) {
      var clean = String(b64).split(',')[1] || String(b64);
      clean = clean.replace(/\s+/g, '');
      var bin;
      try { bin = atob(clean); } catch (e) { return new Uint8Array(); }
      var len = bin.length;
      var out = new Uint8Array(len);
      for (var i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
      return out;
    },
    _getFileMtime(path) {
      return fb.file.getInfo(path).then(function(r) {
        if (!r) return null;
        if (r.mtime) return new Date(r.mtime).getTime();
        if (r.mtimeMs) return r.mtimeMs;
        if (r.modified) return new Date(r.modified).getTime();
        if (r.modifiedTime) return new Date(r.modifiedTime).getTime();
        return null;
      }).catch(function() { return null; });
    },
    _ensureDir(dir) {
      var parts = (dir || '').split('\\');
      var cur = '';
      var chain = Promise.resolve();
      parts.forEach(function(p) {
        if (!p) return;
        cur = cur ? cur + '\\' + p : p;
        chain = chain.then(function() {
          return fb.file.exists(cur).then(function(ex) {
            if (ex && ex.exists) return;
            return fb.file.mkdir(cur).catch(function() {});
          }).catch(function() {
            return fb.file.mkdir(cur).catch(function() {});
          });
        });
      });
      return chain;
    },
    _setBioImage(index) {
      var img = $('#bio-artist-img');
      var placeholder = $('#bio-img-placeholder');
      var counter = $('#bio-image-counter');
      if (!img || !placeholder) return;
      var list = this._bioImageList;
      if (!list || !list.length || index < 0 || index >= list.length) return;

      var path = list[index];
      var self = this;
      fb.file.read(path, { encoding: 'binary' }).then(function(bin) {
        if (!bin || !bin.content) return;
        var lower = path.toLowerCase();
        var mime = 'image/jpeg';
        if (lower.endsWith('.png')) mime = 'image/png';
        else if (lower.endsWith('.webp')) mime = 'image/webp';
        else if (lower.endsWith('.gif')) mime = 'image/gif';
        else if (lower.endsWith('.bmp')) mime = 'image/bmp';
        img.src = 'data:' + mime + ';base64,' + bin.content;
        placeholder.style.display = 'none';
        img.style.display = 'block';
        if (counter) { counter.textContent = (index + 1) + ' / ' + list.length; }
      }).catch(function() {});
    },
    _startBioSlideshow() {
      this._stopBioSlideshow();
      var self = this;
      this._bioSlideTimer = setInterval(function() {
        if (!self._bioImageList || self._bioImageList.length < 2) return;
        self._bioImageIndex = (self._bioImageIndex + 1) % self._bioImageList.length;
        self._setBioImage(self._bioImageIndex);
      }, 10000);
    },
    _stopBioSlideshow() {
      if (this._bioSlideTimer) {
        clearInterval(this._bioSlideTimer);
        this._bioSlideTimer = null;
      }
    },
    _onBioContextMenu(e, type) {
      var self = this;
      var artist = this._bioArtist;
      if (!artist) return;

      var dirPromise;
      if (type === 'text') {
        dirPromise = this._getBioPath(artist).then(function(p) { return p ? p.file : null; });
      } else {
        dirPromise = this._getArtImgDir(artist);
      }
      var imgPath = null;
      if (type === 'image' && this._bioImageList && this._bioImageList.length > 0) {
        imgPath = this._bioImageList[this._bioImageIndex] || null;
      }

      var self2 = this;
      dirPromise.then(function(dir) {
        self2._renderBioContextMenu(e.clientX, e.clientY, dir, type, imgPath);
      }).catch(function() {
        self2._renderBioContextMenu(e.clientX, e.clientY, null, type, null);
      });
    },
    _onVideoContextMenu(e) {
      var self = this;
      document.querySelectorAll('.video-skip-menu').forEach(function(m) { m.remove(); });
      var menu = document.createElement('div');
      menu.className = 'video-skip-menu';

      var rowCk = document.createElement('label');
      rowCk.className = 'vsm-row vsm-check';
      var ck = document.createElement('input');
      ck.type = 'checkbox';
      ck.checked = !!self._vAutoSkip;
      rowCk.appendChild(ck);
      var ckLabel = document.createElement('span');
      ckLabel.textContent = '片头片尾自动跳过';
      rowCk.appendChild(ckLabel);
      menu.appendChild(rowCk);

      function parseMMSS(str) {
        if (str == null) return 0;
        str = String(str).trim();
        if (!str) return 0;
        var parts = str.split(':');
        var sec;
        if (parts.length >= 2) {
          var m = parseInt(parts[0], 10) || 0;
          var s = parseInt(parts[1], 10) || 0;
          sec = m * 60 + s;
        } else {
          sec = parseInt(parts[0], 10) || 0;
        }
        return sec > 0 ? sec : 0;
      }
      function toMMSS(sec) {
        if (!sec || sec <= 0) return '';
        var m = Math.floor(sec / 60);
        var s = sec % 60;
        return m + ':' + (s < 10 ? '0' : '') + s;
      }

      var rowIntro = document.createElement('label');
      rowIntro.className = 'vsm-row vsm-input';
      var spanIntro = document.createElement('span');
      spanIntro.textContent = '片头时长 (分:秒)';
      var inpIntro = document.createElement('input');
      inpIntro.type = 'text';
      inpIntro.inputMode = 'numeric';
      inpIntro.value = toMMSS(self._vSkipIntro);
      inpIntro.placeholder = '如 1:30';
      rowIntro.appendChild(spanIntro);
      rowIntro.appendChild(inpIntro);
      menu.appendChild(rowIntro);

      var rowOutro = document.createElement('label');
      rowOutro.className = 'vsm-row vsm-input';
      var spanOutro = document.createElement('span');
      spanOutro.textContent = '片尾时长 (分:秒)';
      var inpOutro = document.createElement('input');
      inpOutro.type = 'text';
      inpOutro.inputMode = 'numeric';
      inpOutro.value = toMMSS(self._vSkipOutro);
      inpOutro.placeholder = '如 1:00';
      rowOutro.appendChild(spanOutro);
      rowOutro.appendChild(inpOutro);
      menu.appendChild(rowOutro);

      function syncDisabled() {
        var on = ck.checked;
        inpIntro.disabled = !on;
        inpOutro.disabled = !on;
        rowIntro.classList.toggle('disabled', !on);
        rowOutro.classList.toggle('disabled', !on);
      }
      syncDisabled();
      (function() {
        var vp = $('#videoPlayer');
        var t = vp && isFinite(vp.currentTime) ? vp.currentTime : 0;
        var d = vp && isFinite(vp.duration) && vp.duration > 0 ? vp.duration : 0;
        if (self._vCurShowRemain) {
          var rem = Math.max(0, Math.floor(d - t));
          if (rem > 0) { self._vSkipOutro = rem; inpOutro.value = toMMSS(rem); }
        } else {
          var used = Math.floor(t);
          if (used > 0) { self._vSkipIntro = used; inpIntro.value = toMMSS(used); }
        }
      })();
      ck.addEventListener('change', function() {
        self._vAutoSkip = ck.checked;
        if (!self._vAutoSkip) { self._vSkipIntro = 0; self._vSkipOutro = 0; }
        syncDisabled();
      });
      inpIntro.addEventListener('input', function() {
        self._vSkipIntro = parseMMSS(inpIntro.value);
      });
      inpOutro.addEventListener('input', function() {
        self._vSkipOutro = parseMMSS(inpOutro.value);
      });

      document.body.appendChild(menu);
      i18nApply(menu);
      var mw = menu.offsetWidth, mh = menu.offsetHeight;
      var left = e.clientX, top = e.clientY;
      if (left + mw > window.innerWidth) left = window.innerWidth - mw - 8;
      if (top + mh > window.innerHeight) top = window.innerHeight - mh - 8;
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';

      function closeMenu(ev) {
        if (ev && ev.type === 'mousedown' && menu.contains(ev.target)) return;
        document.querySelectorAll('.video-skip-menu').forEach(function(m) { m.remove(); });
        document.removeEventListener('mousedown', closeMenu, true);
        document.removeEventListener('scroll', closeMenu, true);
      }
      setTimeout(function() { document.addEventListener('mousedown', closeMenu, true); }, 10);
      document.addEventListener('scroll', closeMenu, true);
    },
    _renderBioContextMenu(x, y, dir, type, imgPath) {
      var old = document.querySelector('.bio-ctx-menu');
      if (old) old.remove();

      var menu = document.createElement('div');
      menu.className = 'bio-ctx-menu';
      var hasDir = dir && typeof dir === 'string' && dir.trim();
      var hasImg = imgPath && typeof imgPath === 'string';
      var items = [];

      if (type === 'text') {
        items.push({ label: '打开所在位置', enabled: !!hasDir, dir: dir, img: null });
      } else {
        items.push({ label: '打开所在位置', enabled: !!(hasDir || hasImg), dir: dir, img: imgPath });
        items.push({ sep: true });
        items.push({ toggle: 'feather', label: '边缘羽化', checked: !!this._bioFeather });
      }

      var self = this;
      items.forEach(function(item) {
        if (item.sep) {
          var sepEl = document.createElement('div');
          sepEl.className = 'bio-ctx-sep';
          menu.appendChild(sepEl);
          return;
        }
        var el = document.createElement('div');
        if (item.toggle) {
          el.className = 'bio-ctx-item';
          el.textContent = (item.checked ? '✓ ' : '　') + T(item.label);
          el.addEventListener('click', function() {
            self._bioFeather = !self._bioFeather;
            self._applyBioFeather();
            try { localStorage.setItem('bio_feather_edge', self._bioFeather ? 'true' : 'false'); } catch(e) {}
            el.textContent = (self._bioFeather ? '✓ ' : '　') + T(item.label);
          });
          menu.appendChild(el);
          return;
        }
        el.className = 'bio-ctx-item' + (item.enabled ? '' : ' disabled');
        el.textContent = item.label;
        if (item.enabled) {
          el.addEventListener('click', function() {
            var targetPath = item.img || item.dir;
            if (targetPath) {
              fb.shell.showInExplorer(targetPath).catch(function() {});
            }
            document.querySelectorAll('.bio-ctx-menu').forEach(function(m) { m.remove(); });
          });
        }
        menu.appendChild(el);
      });

      document.body.appendChild(menu);
      i18nApply(menu);

      var mw = menu.offsetWidth;
      var mh = menu.offsetHeight;
      var left = x, top = y;
      if (left + mw > window.innerWidth) left = window.innerWidth - mw - 8;
      if (top + mh > window.innerHeight) top = window.innerHeight - mh - 8;
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';

      menu.setAttribute('data-dommenu', '1');
      var bioMenuUI = null;
      function removeBioMenu() {
        if (bioMenuUI) bioMenuUI.destroy();
        menu.remove();
      }
      bioMenuUI = bindMenuAutoHide({ root: menu, onClose: removeBioMenu, delay: 500 });
    },
    _getBioPath(artist) {
      var self = this;
      return fb.misc.getProfilePath().then(function(r) {
        var profile = r.path || r.value;
        var firstChar = artist.trim().charAt(0).toLowerCase();
        if (!firstChar) firstChar = '_';
        var cleanName = self._cleanArtist(artist);
        var dir = profile + '\\yttm\\biography\\lastfm\\' + firstChar + '\\';
        var file = dir + cleanName + '.txt';
        return { dir: dir, file: file };
      }).catch(function() { return null; });
    },
    _readBioFile(artist) {
      var self = this;
      return this._getBioPath(artist).then(function(p) {
        if (!p) return null;
        return fb.file.exists(p.file).then(function(ex) {
          if (!ex || !ex.exists) return self._tryReadDirect(p.file);
          return fb.file.read(p.file).then(function(r) {
            if (r.content && r.content.trim) return { con: r.content, fromCache: true };
            return null;
          }).catch(function() { return null; });
        }).catch(function() { return null; });
      });
    },
    _tryReadDirect(path) {
      return fb.file.read(path).then(function(r) {
        if (r.success === false || r.error) return null;
        if (r.content && r.content.trim) return { con: r.content, fromCache: true };
        return null;
      }).catch(function() { return null; });
    },
    _writeBioFile(artist, textContent) {
      return this._getBioPath(artist).then(function(p) {
        if (!p) return;
        return fb.file.mkdir(p.dir).then(function() {
          return fb.file.write(p.file, textContent).catch(function() {});
        }).catch(function() {
          return fb.file.write(p.file, textContent).catch(function() {});
        });
      });
    },
    loadBio(artist) {
      if (!artist) { this._showBioState('empty'); return; }
      var norm = artist.trim();
      if (!norm) { this._showBioState('empty'); return; }
      norm = norm.split(/[、，,;/]/)[0].trim();
      if (!norm) { this._showBioState('empty'); return; }
      var introEl = document.querySelector('#view-intro');
      var visible = introEl && introEl.classList.contains('active');
      if (!visible) {
        this._pendingBioArtist = norm;
        return;
      }
      this._pendingBioArtist = null;
      if (norm === this._bioArtist) return;
      this._bioArtist = norm;
      var self = this;
      this._showBioState('loading');

      this._readBioFile(norm).then(function(cached) {
        if (cached) {
          self._showBioUI(norm, cached.con);
          return;
        }
        return self._fetchLastfmBio(norm).then(function(text) {
          if (text) {
            self._writeBioFile(norm, text);
            self._showBioUI(norm, text);
            return;
          }

          return self._fetchKugouBio(norm).then(function(kText) {
            if (kText) {
              self._writeBioFile(norm, kText);
              self._showBioUI(norm, kText);
              return;
            }
            self._showBioImageOnly(norm);
          });
        }).catch(function(err) {
          self._showBioImageOnly(norm);
        });
      });
    },
    _bioParseDoc(html) {
      if (!html || html.length < 100) return null;
      var cache = this._bioDocCache || (this._bioDocCache = { key: '', doc: null });
      var key = html.length + '|' + html.slice(0, 48) + '|' + html.slice(-48);
      if (cache.key === key && cache.doc) return cache.doc;
      var parser = new DOMParser();
      var doc;
      try { doc = parser.parseFromString(html, 'text/html'); } catch (e) { return null; }
      cache.key = key; cache.doc = doc || null;
      return cache.doc;
    },
    _bioPageHasWiki(html) {
      if (!html || html.length < 100) return false;
      var doc = this._bioParseDoc(html);
      if (!doc) return false;
      var wiki = doc.querySelector('.wiki-content');
      if (!wiki) return false;
      var bioText = wiki.innerText.trim();
      if (!bioText) return false;
      var idx = bioText.indexOf('Read more on Last.fm');
      if (idx === 0) return false;
      if (idx > 0) bioText = bioText.slice(0, idx).trim();
      return bioText.length >= 20;
    },
    _fetchLastfmBio(artist) {
      var self = this;
      var zhUrl = 'https://www.last.fm/zh/music/' + encodeURIComponent(artist) + '/+wiki';
      var enUrl = 'https://www.last.fm/music/' + encodeURIComponent(artist) + '/+wiki';
      var fetchHtml = function(url) {
        return self._httpRequest(url, { responseType: 'text' }).then(function(r) {
          if (!r || !r.body) return null;
          return r.body;
        });
      };
      var fetchEn = function() {
        return fetchHtml(enUrl).then(function(h) {
          if (!h || !self._bioPageHasWiki(h)) return null;
          return self._formatBioText(h, artist);
        }).catch(function() { return null; });
      };
      return fetchHtml(zhUrl).then(function(zhHtml) {
        if (zhHtml && self._bioPageHasWiki(zhHtml)) return self._formatBioText(zhHtml, artist);

        return fetchEn();
      }).catch(function(e) {
        var msg = (e && e.message) || String(e);
        if (/Invalid URL/i.test(msg)) return fetchEn();

        return null;
      });
    },
    _searchKugouArtist(name) {
      var self = this;
      var params = {
        userid: '0', area_code: '1', appid: '1005', clientver: '11409',
        platform: 'AndroidFilter', dfid: '-', mid: this._kugouRandomString(16),
        uuid: this._kugouRandomString(16), clienttime: String(Math.floor(Date.now() / 1000)),
        token: '0', sec_aggre: '1', iscorrection: '1', privilegefilter: '0',
        requestid: '0', dopicfull: '1', tag: '', user_labels: '',
        page: '1', pagesize: '1', keyword: name
      };
      params.signature = this._kugouSignature(params);
      var qs = [];
      var keys = Object.keys(params);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var v = typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k];
        qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
      }
      var url = 'https://gateway.kugou.com/complexsearch/v3/search/song?' + qs.join('&');
      return self._httpRequest(url, {
        responseType: 'text',
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Referer': 'https://www.kugou.com/' }
      }).then(function(resp) {
        if (!resp || !resp.body) return null;
        var data;
        try { data = JSON.parse(resp.body); } catch (e) { return null; }
        if (!data || data.error_code !== 0) return null;
        var list = data.data && data.data.lists || [];
        if (!list.length) return null;
        var firstSong = list[0];
        var artistId = null;
        if (firstSong.Singers && Array.isArray(firstSong.Singers) && firstSong.Singers.length) {
          artistId = String(firstSong.Singers[0].id);
        } else if (firstSong.SingerId) {
          artistId = String(firstSong.SingerId);
        }
        return artistId;
      }).catch(function(e) {
        return null;
      });
    },
    _fetchKugouDetail(artistId) {
      var self = this;
      var url = 'https://gateway.kugou.com/kmr/v3/author';
      var params = {
        dfid: '-', mid: this._kugouRandomString(16), uuid: '-',
        appid: '1005', clientver: '20489', clienttime: String(Math.floor(Date.now() / 1000)),
        token: '0', userid: '0'
      };
      var body = { author_id: artistId };
      params.signature = this._kugouSignature(params, JSON.stringify(body));
      var qs = [];
      var keys = Object.keys(params);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var v = typeof params[k] === 'object' ? JSON.stringify(params[k]) : params[k];
        qs.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
      }
      var fullUrl = url + '?' + qs.join('&');
      var headers = {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'x-router': 'openapi.kugou.com',
        'kg-tid': '36',
        'User-Agent': 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi'
      };
      return self._httpPostRequest(fullUrl, JSON.stringify(body), { responseType: 'text', timeout: 25000, headers: headers }).then(function(resp) {
        if (!resp || !resp.body) return null;
        var response;
        try { response = JSON.parse(resp.body); } catch (e) { return null; }
        if (!response || (response.error_code !== 0 && response.errcode !== 0)) return null;
        var detail = response.data || {};
        var briefDesc = '';
        if (detail.long_intro && Array.isArray(detail.long_intro) && detail.long_intro.length) {
          var parts = [], accumulated = 0, maxLen = 5000;
          for (var i = 0; i < detail.long_intro.length; i++) {
            var content = (detail.long_intro[i].content || '').trim();
            if (!content) continue;
            if (accumulated + content.length > maxLen) {
              parts.push(content.slice(0, maxLen - accumulated) + '…');
              break;
            }
            parts.push(content);
            accumulated += content.length;
            if (accumulated >= maxLen) break;
          }
          briefDesc = parts.join('\n');
        } else if (detail.intro) {
          briefDesc = detail.intro;
        }
        var avatar = '';
        if (detail.sizable_avatar) {
          avatar = detail.sizable_avatar.replace(/\{size\}/g, '640');
          if (avatar.indexOf('http://') === 0) avatar = avatar.replace('http://', 'https://');
        }
        if (!briefDesc && !avatar) return null;
        return { text: briefDesc, img: avatar, id: String(detail.author_id || artistId) };
      }).catch(function(e) {
        return null;
      });
    },
    _fetchKugouBio(artist) {
      var self = this;
      return this._searchKugouArtist(artist).then(function(id) {
        if (!id) return null;
        return self._fetchKugouDetail(id).then(function(detail) {
          if (!detail || !detail.text) return null;
          return detail.text.trim();
        });
      });
    },
    _downloadMultiPlatformImages(artistName, dir) {
      var self = this;
      return self._getProxyBase().catch(function() {
        return { base: 'http://127.0.0.1:3001', kind: 'standalone' };
      }).then(function() {
        return self._downloadMultiPlatformImagesInner(artistName, dir);
      });
    },
    _downloadMultiPlatformImagesInner(artistName, dir) {
      var self = this;
      var a = self._cleanArtist(artistName);
      var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
      var platforms = [
        { source: 'kg' },
        { source: 'kw' },
        { source: 'tx' },
        { source: 'mg' }
      ];
      return self._getProxyBase().then(function(pb) {
        var base = pb.base;
        var artistPath = '/artistImage';
        return Promise.all(platforms.map(function(pf) {
        if (pf.source === 'kg') {
          return self._downloadKugouImage(artistName, dir);
        }
        var saveTo = dir + a + '_' + pf.source + '.jpg';
        return fb.file.exists(saveTo).then(function(ex) {
          if (ex && ex.exists) { return true; }
          var surl = base + artistPath + '?source=' + encodeURIComponent(pf.source) + '&name=' + encodeURIComponent(artistName);
          return fb.http.request(surl, { responseType: 'arraybuffer' }).then(function(resp) {
            if (!resp || !resp.success || !resp.body) {
              return false;
            }
            var bytes = resp.body;
            var u8 = (bytes instanceof Uint8Array) ? bytes : new Uint8Array(bytes);
            var st = resp.status || 0;
            var ct = String(resp.headers && (resp.headers['content-type'] || resp.headers['Content-Type']) || '').toLowerCase();
            var headStr = '';
            if (u8.length > 0) {
              var headBytes = u8.slice(0, Math.min(64, u8.length));
              for (var bi = 0; bi < headBytes.length; bi++) headStr += String.fromCharCode(headBytes[bi]);
            }
            var looksJson = /^\s*[{[]/.test(headStr);
            var looksImage = /^\x89PNG|^\xFF\xD8\xFF|^\x47\x49\x46|^\x42\x4D/.test(headStr);
            if (st !== 200 || (ct && ct.indexOf('json') >= 0) || looksJson || (!looksImage && u8.length < 2048)) {
              return false;
            }
            return fb.file.writeBinary(saveTo, u8).then(function() {
              return true;
            }).catch(function(e) {
              return false;
            });
          }).catch(function(e) {
            return false;
          });
        });
        })).then(function(results) {
          var any = results.some(function(ok) { return ok === true; });
          if (any) self._loadArtistImage(artistName);
          return any;
        });
      });
    },
    _downloadKugouImage(artist, dir) {
      var self = this;
      var a = self._cleanArtist(artist);
      return self._searchKugouArtist(artist).then(function(id) {
        if (!id) return null;
        return self._fetchKugouDetail(id).then(function(detail) {
          if (!detail || !detail.img) return null;
          var name = self._md5(detail.img) || ('kugou' + detail.id);
          var saveTo = dir + a + '_' + name + '.jpg';
          return fb.file.exists(saveTo).then(function(ex) {
            if (ex && ex.exists) return true;
            var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
            return self._downloadImageFile(detail.img, saveTo, UA).then(function(ok) {
              return ok;
            });
          });
        });
      }).catch(function(e) {
        return null;
      });
    },
    _formatBioText(html, artist) {
      if (!html || html.length < 100) return null;
      var doc = this._bioParseDoc(html);
      if (!doc) return null;
      var parts = [];
      var tags = [];
      var topTracks = [];
      var scrobbles = '';
      var counts = '';

      var tagEls = doc.querySelectorAll('li.tag, li[class*="tag"]');
      tagEls.forEach(function(el) { var t = el.innerText.trim(); if (t) tags.push(t); });
      tags = [...new Set(tags)].slice(0, 10);
      if (tags.length) { parts.push('Top Tags: ' + tags.join('\u200b, ')); parts.push(''); }

      var trackEls = doc.querySelectorAll('.chartlist-name');
      trackEls.forEach(function(el) { var n = el.innerText.trim(); if (n) topTracks.push(n); });
      if (topTracks.length) { parts.push('Top Tracks: ' + topTracks.slice(0, 8).join('\u200b, ')); parts.push(''); }

      var wiki = doc.querySelector('.wiki-content');
      if (wiki) {
        var bioText = wiki.innerText.trim();
        var idx = bioText.indexOf('Read more on Last.fm');
        if (idx > 0) bioText = bioText.slice(0, idx).trim();
        bioText = bioText.replace(/\n{3,}/g, '\n\n');
        if (bioText) { parts.push(bioText); parts.push(''); }
      }

      var scrobbleEls = doc.querySelectorAll('.header-metadata-tnew-title, .intabbr.js-abbreviated-counter');
      scrobbleEls.forEach(function(el) {
        var t = el.innerText.trim();
        if (t && (t.includes('scrobble') || t.includes('listener') || /\d/.test(t))) {
          if (!scrobbles) scrobbles = t; else counts = t;
        }
      });
      if (scrobbles || counts) parts.push('Last.fm: ' + (scrobbles || '') + ' ' + (counts || ''));

      var result = parts.join('\r\n').trim();
      return result || null;
    },
    _parseTagsFromText(text) {
      var match = text.match(/^Top Tags:\s*(.+)$/m);
      if (match) return match[1].split('\u200b,').map(function(s) { return s.trim(); }).filter(Boolean);
      return [];
    },
    _processBioText(text) {
      if (!text) return '';
      text = text.replace(/\\r\\n|\\n/g, '\n');   // 数据源里有的简介带着字面的 \n（反斜杠加 n），还原成换行
      var lines = text.split(/\r?\n|\r/);
      var cleaned = [];
      var lfmLine = null;
      var listPrefixes = [
        '最佳专辑:', '最佳单曲:', '相似艺术家:', '热门专辑:', '热门单曲:',
        'Top Albums:', 'Top Tracks:', 'Similar Artists:'
      ];
      var i, j, prefix;

      for (i = 0; i < lines.length; i++) {
        var l = (lines[i] || '').trim();
        if (!l) {
          if (cleaned.length && cleaned[cleaned.length - 1] !== '') cleaned.push('');
          continue;
        }
        l = l.replace(/\u200b,\s*/g, ', ').replace(/\u200b/g, '');
        l = l.replace(/^Genre:\s+/i, 'Genres: ');
        if (l.indexOf('Last.fm:') === 0 && !lfmLine) {
          lfmLine = l;
          continue;
        }
        var isListLine = false;
        for (j = 0; j < listPrefixes.length; j++) {
          prefix = listPrefixes[j];
          if (l.indexOf(prefix) === 0) {
            isListLine = true;
            cleaned.push('');
            var label = prefix.replace(/:$/, '').trim();
            var itemsStr = l.slice(prefix.length).trim();
            var items = itemsStr.split(/[,;]\s*/).filter(Boolean);
            cleaned.push(label + ':');
            for (var k = 0; k < items.length; k++) {
              cleaned.push((k + 1) + '. ' + items[k]);
            }
            cleaned.push('');
            break;
          }
        }
        if (isListLine) continue;
        var isPara = l.length >= 15 && /[。！？!?]$/.test(l) &&
          !/^\d{4}年/.test(l) &&
          !/^[\d一二三四五六七八九十]+[\.、]/.test(l) &&
          !/^[^：]{1,10}：/.test(l);
        if (isPara && cleaned.length) {
          var prevPara = cleaned[cleaned.length - 1];
          if (prevPara !== '' && prevPara.length >= 15 && /[。！？!?]$/.test(prevPara) &&
              !/^\d{4}年/.test(prevPara)) {
            cleaned.push('');
          }
        }
        cleaned.push(l);
      }
      if (lfmLine) cleaned.unshift(lfmLine);
      return cleaned.join('\r\n');
    },
    _bioLineType(line) {
      if (/^(最佳单曲|最佳专辑|相似艺术家|热门专辑|热门单曲|热门歌曲|Top Albums|Top Tracks|Similar Artists)\s*[：:]/.test(line)) return 'listhead';
      if (/^[^：:]{1,12}[：:]/.test(line) && !/^热门歌曲|^热门专辑|^音乐类|^获奖记录|^专辑|^单曲/.test(line)) return 'info';
      if (/^\d{4}年/.test(line)) return 'year';
      if (/^[\d一二三四五六七八九十]+[\.、]/.test(line)) return 'list';
      return 'para';
    },
    _bioLineEl(line, type) {
      var el = document.createElement('div');
      el.className = 'bio-line bio-line-' + type;
      var html = escapeHtml(line);
      html = html.replace(/《([^》]*)》/g, '<span class="bio-wk">《$1》</span>');
      var titleRe = /^(最佳单曲|最佳专辑|相似艺术家|热门专辑|热门单曲|热门歌曲|Top Albums|Top Tracks|Similar Artists)\s*[：:]/;
      if (titleRe.test(line)) {
        html = html.replace(/^([^：:]{1,16}[：:])/, '<span class="bio-key">$1</span>');
      } else if (type === 'info') {
        html = html.replace(/^([^：:]{1,12}[：:])/, '<span class="bio-key">$1</span>');
      } else if (type === 'year') {
        html = html.replace(/^(\d{4}年)/, '<span class="bio-year">$1</span>');
      }
      el.innerHTML = html;
      return el;
    },
    _renderBioRich(text) {
      var frag = document.createDocumentFragment();
      var lines = String(text || '').split(/\r?\n/);
      var prevType = '';
      for (var i = 0; i < lines.length; i++) {
        var line = (lines[i] || '').trim();
        if (!line) continue;
        var type = this._bioLineType(line);
        if (prevType !== '' && type !== prevType) {
          var sep = document.createElement('div');
          sep.className = 'bio-sec-divider';
          frag.appendChild(sep);
        }
        frag.appendChild(this._bioLineEl(line, type));
        prevType = type;
      }
      return frag;
    },
    _showBioUI(artist, textContent) {
      var content = $('#bio-content');
      var loading = $('#bio-loading');
      var empty = $('#bio-empty');
      var error = $('#bio-error');
      if (loading) loading.style.display = 'none';
      if (empty) empty.style.display = 'none';
      if (error) error.style.display = 'none';
      if (!content) return;

      content.style.display = 'flex';

      var textPane = $('#bio-split-text');
      var divider = $('#bio-split-divider');
      var imagePane = $('#bio-split-image');
      if (textPane) textPane.style.display = '';
      if (divider) divider.style.display = '';
      if (imagePane) imagePane.style.flex = '';
      var bioHeaderHome = document.querySelector('#bio-content .bio-header');
      if (textPane && bioHeaderHome && bioHeaderHome.parentElement !== textPane) {
        textPane.insertBefore(bioHeaderHome, textPane.firstChild);
      }

      var artistEl = $('#bio-artist');
      if (artistEl) artistEl.textContent = artist;

      var tagsEl = $('#bio-tags');
      if (tagsEl) {
        tagsEl.innerHTML = '';
        var tags = this._parseTagsFromText(textContent);
        tags.forEach(function(t) {
          var span = document.createElement('span');
          span.className = 'bio-tag';
          span.textContent = t;
          tagsEl.appendChild(span);
        });
      }

      var textEl = $('#bio-text');
      if (textEl) {
        textEl.innerHTML = '';
        textEl.appendChild(this._renderBioRich(this._processBioText(textContent)));
        textEl.scrollTop = 0;
      }

      var sourceEl = $('#bio-hdr-source');
      if (sourceEl) sourceEl.textContent = T('· 数据来源: Last.fm');

      this._loadArtistImage(artist);

      this._applyRatio();
    },
    _showBioImageOnly(artist) {
      var content = $('#bio-content');
      var loading = $('#bio-loading');
      var empty = $('#bio-empty');
      var error = $('#bio-error');
      if (loading) loading.style.display = 'none';
      if (empty) empty.style.display = 'none';
      if (error) error.style.display = 'none';
      if (!content) return;
      content.style.display = 'flex';

      var artistEl = $('#bio-artist');
      if (artistEl) artistEl.textContent = artist || '-';

      var bioContentEl = $('#bio-content');
      var bioSplitEl = $('#bio-split');
      var bioHeaderEl = bioContentEl && bioContentEl.querySelector('.bio-header');
      if (bioContentEl && bioHeaderEl && bioHeaderEl.parentElement !== bioContentEl) {
        bioContentEl.insertBefore(bioHeaderEl, bioSplitEl);
      }
      var textPane = $('#bio-split-text');
      var divider = $('#bio-split-divider');
      var imagePane = $('#bio-split-image');
      if (textPane) textPane.style.display = 'none';
      if (divider) divider.style.display = 'none';
      if (imagePane) imagePane.style.flex = '1';

      var tagsEl = $('#bio-tags');
      if (tagsEl) tagsEl.innerHTML = '';

      var textEl = $('#bio-text');
      if (textEl) { textEl.textContent = ''; textEl.scrollTop = 0; }

      var sourceEl = $('#bio-hdr-source');
      if (sourceEl) sourceEl.textContent = T('· 暂无简介');

      this._loadArtistImage(artist);
      this._applyRatio();
    },
    _showBioState(state, msg) {
      var content = $('#bio-content');
      var loading = $('#bio-loading');
      var empty = $('#bio-empty');
      var error = $('#bio-error');
      if (content) content.style.display = 'none';
      if (loading) loading.style.display = 'none';
      if (empty) empty.style.display = 'none';
      if (error) error.style.display = 'none';

      this._stopBioSlideshow();
      this._bioImageList = [];
      this._bioImageIndex = 0;
      var img = $('#bio-artist-img');
      var ph = $('#bio-img-placeholder');
      var ct = $('#bio-image-counter');
      if (img) { img.style.display = 'none'; img.src = ''; }
      if (ph) ph.style.display = 'flex';
      if (ct) ct.textContent = '';

      switch (state) {
        case 'loading':
          if (loading) loading.style.display = 'flex';
          break;
        case 'empty':
          if (empty) empty.style.display = 'flex';
          break;
        case 'error':
          if (error) {
            error.style.display = 'flex';
            var et = $('#bio-error-text');
            if (et) et.textContent = msg || '获取失败';
          }
          break;
      }
    },
    _loadSysInfo: async function() {
      var self = this;
      try {
        var infoEl = $('#sysInfo');
        if (!infoEl) return;

        var version = '';
        var arch = '';
        try {
          var ver = await invoke('config.getVersionInfo');
          if (ver) {
            if (typeof ver.foobar2000 === 'string') {
              version = ver.foobar2000;
            } else if (typeof ver.version === 'string') {
              version = ver.version;
            }
            if (ver.is64bit === true) arch = 'x64';
            else if (ver.is64bit === false) arch = 'x86';
          }
        } catch(e) {  }
        if (!version) version = '';
        version = version.replace(/^foobar2000\s*/i, '');

        var archStr = arch ? ' [' + arch + ']' : '';

        var forumUrl = (window.FPrismI18n && window.FPrismI18n.lang === 'en')
          ? 'https://hydrogenaudio.org/index.php?board=28.0'
          : 'https://www.cnblogs.com/asionwu';

        infoEl.innerHTML =
          '<div class="sysinfo-about">' +
            '<p class="sysinfo-ver">foobar2000 ' + version + '<span class="sysinfo-arch">' + archStr + '</span></p>' +
            '<p class="sysinfo-copy">(C) Peter Pawlowski ' + T('与贡献者') + '</p>' +
            '<p class="sysinfo-links">' +
              '<a href="#" id="sysInfoLicense">' + T('许可 & 参与人员') + '</a>' +
              '<span class="sysinfo-sep">|</span>' +
              '<a href="https://www.foobar2000.org" data-ext-url="https://www.foobar2000.org">' + T('官网') + '</a>' +
              '<span class="sysinfo-sep">|</span>' +
              '<a href="' + forumUrl + '" data-ext-url="' + forumUrl + '">' + T('Asion 博客') + '</a>' +
            '</p>' +
          '</div>';

        var licEl = $('#sysInfoLicense');
        if (licEl) {
          licEl.addEventListener('click', function(ev) {
            if (ev) ev.preventDefault();
            self._openFoobarLicenseDoc();
          });
        }

        Array.prototype.forEach.call(infoEl.querySelectorAll('a[data-ext-url]'), function(a) {
          a.addEventListener('click', function(ev) {
            if (ev) ev.preventDefault();
            var url = a.getAttribute('data-ext-url');
            if (!url) return;
            self._shellOpen(fb.shell.openExternal, url, 'openExternal').catch(function() {
              if (typeof toast === 'function') toast('无法打开链接', 'error');
            });
          });
        });
      } catch(e) {
        var el = $('#sysInfo');
        if (el) el.textContent = T('获取系统信息失败');
      }
    },
    _shellOpen: function(api, target, label) {
      return api(target).then(function(res) {
        if (res && res.success === false) throw new Error(res.error || label + ' failed');
      }).catch(function() {
        return invoke('shell.exec', { command: 'cmd /c start "" "' + target + '"' }).then(function(res) {
          if (res && res.success === false) throw new Error(res.error || 'exec failed');
        });
      });
    },
    _openFoobarLicenseDoc: function() {
      var self = this;
      var rel = '\\doc\\license.html';
      var norm = function(p) {
        return String(p == null ? '' : p).replace(/^file:\/{1,3}/i, '').replace(/\//g, '\\').replace(/\\+$/, '');
      };
      var pickPath = function(r) {
        if (!r) return '';
        return norm(typeof r === 'string' ? r : (r.path || r.value || r.profilePath || ''));
      };
      var parentOf = function(p) { return p.replace(/\\[^\\]*$/, ''); };
      var fail = function() {
        if (typeof toast === 'function') toast('无法打开 doc/license.html', 'error');
      };
      var firstExisting = function(list) {
        var i = 0;
        var next = function() {
          if (i >= list.length) return Promise.resolve('');
          var file = list[i++];
          return invoke('file.exists', { path: file }).then(function(e) {
            if (e && e.exists === true) return file;
            return next();
          }).catch(function() { return next(); });
        };
        return next();
      };

      Promise.all([
        fb.misc.getProfilePath().catch(function() { return null; }),
        fb.misc.getFoobarPath().catch(function() { return null; })
      ]).then(function(res) {
        var prof = pickPath(res[0]);
        var comp = pickPath(res[1]);
        var roots = [];
        if (prof) roots.push(parentOf(prof));
        if (comp) roots.push(/\.exe$/i.test(comp) ? parentOf(comp) : parentOf(parentOf(comp)));
        var list = [];
        roots.forEach(function(r) {
          var file = r ? r + rel : '';
          if (file && list.indexOf(file) < 0) list.push(file);
        });
        return firstExisting(list).then(function(hit) {
          if (hit) return hit;
          return self._resolveFoobarInstallRoot().then(function(root) {
            return root ? root + rel : '';
          });
        });
      }).then(function(file) {
        if (!file) { fail(); return; }
        return self._shellOpen(fb.shell.openWith, file, 'openWith').catch(fail);
      }).catch(fail);
    },
    _resolveFoobarInstallRoot: function() {
      var probe = '%temp%/fb2k_exe_path.txt';
      var cmd = 'cmd /c powershell -NoProfile -ExecutionPolicy Bypass -Command '
        + '"(Get-Process foobar2000 -ErrorAction SilentlyContinue | Select-Object -First 1).Path" '
        + '> "%temp%\\fb2k_exe_path.txt" 2>nul';
      return invoke('shell.exec', { command: cmd }).then(function() {
        return invoke('file.read', { path: probe });
      }).then(function(r) {
        var txt = r && (r.content || r.text);
        if (typeof txt !== 'string' || !txt.trim()) return '';
        var exe = norm(txt.trim().split(/\r?\n/)[0]);
        return /^[a-zA-Z]:\\/.test(exe) ? exe.replace(/\\[^\\]*$/, '') : '';
      }).catch(function() { return ''; });
    },
    _plMeasureToolbarNatural(bar) {
      var kids = Array.prototype.filter.call(bar.children, function (el) {
        return el.getClientRects().length > 0;
      });
      if (!kids.length) return 0;
      bar.classList.add('pl-measuring');
      var saved = kids.map(function (el) { return el.style.flexShrink; });
      kids.forEach(function (el) { el.style.flexShrink = '0'; });
      var first = kids[0].getBoundingClientRect();
      var last = kids[kids.length - 1].getBoundingClientRect();
      kids.forEach(function (el, i) { el.style.flexShrink = saved[i] || ''; });
      bar.classList.remove('pl-measuring');
      return Math.ceil(last.right - first.left);
    },
    _plUpdateToolbarDensity(force) {
      var view = document.getElementById('view-playlist');
      var bar = document.getElementById('plToolbar');
      if (!view || !bar || !view.classList.contains('active')) return;
      var avail = bar.clientWidth;
      if (!avail) return;
      this._plSortFit();
      if (!force && this._plDensityMeasured && avail === this._plDensityLastAvail) return;
      // TOL：量到的“自然宽度”有一个会撑满的元素，宽松时恰好等于可用宽度；高分屏（如 150%）小数像素经 ceil 会多出 1px，
      // 导致明明放得下却判成放不下，所以留 2px 的容差
      var MAX = 5, HYST = 12, TOL = 2;
      bar.classList.remove('search-wide');
      var setLevel = function (lv) {
        for (var i = 1; i <= MAX; i++) view.classList.toggle('plc-' + i, i <= lv);
      };
      var lv = 0;
      for (; lv < MAX; lv++) {
        setLevel(lv);
        var _nat = this._plMeasureToolbarNatural(bar);
        if (lv === 0) this._plDensityNeed0 = _nat;
        if (_nat <= avail + TOL) break;
      }
      if (lv > 0) {
        setLevel(lv - 1);
        if (this._plMeasureToolbarNatural(bar) + HYST <= avail + TOL) lv -= 1;
      }
      // 设置里勾了“只使用小控件”：至少用到图标按钮（级别 2），空间更紧时仍照常往更窄的级别走
      if (localStorage.getItem('fb2k_compact_only') === 'true' && lv < 2) lv = 2;
      setLevel(lv);
      this._plSortFit();
      this._plDensityLevel = lv;
      this._plDensityAt = { w: window.innerWidth, t: Date.now() };
      this._plDensityMeasured = true;
      this._plDensityLastAvail = avail;

      var input = document.getElementById('plSearch');
      if (input && document.activeElement === input) {
        var baseNeed = this._plMeasureToolbarNatural(bar);
        if (avail - baseNeed >= 100) bar.classList.add('search-wide');
      }
    },
    // 表头右边留出和列表滚动条一样的宽度，让表头各列与下面内容的列对齐
    _plSyncHeaderSbw() {
      var c = document.getElementById('playlistContainer'), h = document.getElementById('plHeader');
      if (!c || !h) return;
      var w = c.offsetWidth - c.clientWidth;
      h.style.paddingRight = w > 0 ? w + 'px' : '';
    },
    _initPlToolbarDensity() {
      var self = this;
      var bar = document.getElementById('plToolbar');
      if (!bar) return;
      var scc = document.getElementById('plScrollContent');
      if (scc && window.ResizeObserver) new ResizeObserver(function () { self._plSyncHeaderSbw(); }).observe(scc);
      window.addEventListener('resize', function () { self._plSyncHeaderSbw(); });
      var schedule = function (force) {
        if (self._plDensityRaf) cancelAnimationFrame(self._plDensityRaf);
        self._plDensityRaf = requestAnimationFrame(function () {
          self._plDensityRaf = 0;
          self._plUpdateToolbarDensity(force);
        });
      };
      this._plScheduleDensity = schedule;
      if (window.ResizeObserver) {
        this._plDensityRO = new ResizeObserver(schedule);
        this._plDensityRO.observe(bar);
      }
      window.addEventListener('resize', schedule);

      var input = document.getElementById('plSearch');
      var toggle = document.getElementById('btnPlSearchToggle');
      var collapse = function () {
        if (!bar.classList.contains('search-expanded')) return;
        bar.classList.remove('search-expanded');
        self._plUpdateToolbarDensity(true);
      };
      if (toggle && input) {
        toggle.addEventListener('click', function () {
          bar.classList.add('search-expanded');
          input.focus();
        });
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Escape') collapse();
        });
        input.addEventListener('blur', function () {
          if (!input.value) collapse();
          bar.classList.remove('search-wide');
          schedule(true);
        });
        input.addEventListener('focus', function () { schedule(true); });
      }
      schedule();
    },
    _applyStartView() {
      var mode = localStorage.getItem('fb2k_start_view') || 'nowplaying';
      var id = mode;
      if (mode === 'last') id = localStorage.getItem('fb2k_last_view') || 'nowplaying';
      if (['nowplaying', 'library', 'playlist', 'queue', 'search', 'intro', 'about', 'settings'].indexOf(id) < 0) id = 'nowplaying';
      try {
        if (id !== 'nowplaying') this._activateView(id);
      } finally {
        document.documentElement.removeAttribute('data-start-view');
      }
    },
    _activateView(id) {
      this._currentView = id;
      if (id !== 'library' && this._libMarkOn) {      // 离开媒体库：“定位”带出来的正在播放标记一并清掉
        this._libMarkOn = false;
        document.querySelectorAll('#libraryContainer .playing').forEach(el => el.classList.remove('playing'));
      }
      if (['nowplaying', 'library', 'playlist', 'queue', 'search', 'intro', 'about', 'settings'].indexOf(id) >= 0) {
        try { localStorage.setItem('fb2k_last_view', id); } catch (e) {}
        try {
          if ((localStorage.getItem('fb2k_start_view') || 'nowplaying') === 'last') window.localStorage.setItem('fp_start_eff', id);
        } catch (e) {}
      }
      $$('.nav-item').forEach(n => n.classList.remove('active'));
      const navItem = $(`.nav-item[data-view="${id}"]`);
      if (navItem) navItem.classList.add('active');
      $$('.view').forEach(v => v.classList.remove('active'));
      const v = $(`#view-${id}`);
      if (v) v.classList.add('active');
      if (id === 'playlist') {
        this.refreshPlList();
        if (this._plDirty === true || !this._plLoaded) {
          if (this._plLoaded) {
            if (this._plViewMode === 'albums') this._highlightPlayingInPlGrid(this.curTrack, !this._followOn());
            else this._plRefreshHighlights(!this._followOn());
          }
          this.refreshPl();
        } else if (this._plViewMode === 'albums') {
          this._highlightPlayingInPlGrid(this.curTrack, !this._followOn());
        } else {
          this._plRefreshHighlights(!this._followOn());
        }
        if (this._plScheduleDensity) this._plScheduleDensity();
      }
      if (id === 'library') {
        const savedTab = localStorage.getItem('fb2k_lib_tab') || 'folder';
        $$('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === savedTab));
        if (this._libLoaded) {
          this._highlightPlayingInLib(savedTab);
        } else {
          this.refreshLib(savedTab);
        }
      }
      if (id === 'queue') this.refreshQueue();
      if (id === 'about') this._loadSysInfo();
      if (id === 'intro' && this._pendingBioArtist) {
        var pending = this._pendingBioArtist;
        this._pendingBioArtist = null;
        this.loadBio(pending);
      }
      if (id === 'video') {
        fb.invoke('playback.pause').catch(function(){});
      } else {
        var vp = $('#videoPlayer');
        if (vp && vp.src) vp.pause();
      }
      this.applyBarMode();
    },
    bindNav() {
      $$('.nav-item[data-view]').forEach(item => {
        item.addEventListener('click', () => {
          this._activateView(item.dataset.view);
        });
      });
      $('#tb-now-link')?.addEventListener('click', () => this._activateView('nowplaying'));
      $('#tb-np-info')?.addEventListener('click', () => this._onLocateClick());
      $('#btnNavLocate')?.addEventListener('click', () => this._onLocateClick());
      $('#btnSidebarToggle')?.addEventListener('click', () => {
        var on = localStorage.getItem('fb2k_sidebar_autohide') === 'true';
        var chk = $('#chkSidebarAutoHide');
        if (chk) chk.checked = !on;
        this._setSidebarAutoHide(!on);
      });
      var chkPath = $('#chkLibPath');
      if (chkPath) {
        chkPath.checked = this._libPathOn();
        chkPath.addEventListener('change', () => {
          localStorage.setItem('fb2k_lib_search_path', chkPath.checked ? 'true' : 'false');
          if (this._libSearchQuery) this._applyLibSearch();     // 正在搜索时，按新范围重搜
        });
      }
      $$('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          $$('.tab-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const tab = btn.dataset.tab;
          localStorage.setItem('fb2k_lib_tab', tab);
          this.refreshLib(tab);        // 搜索词保留：换组织方式只是换展示，搜索结果不变
        });
      });
      $('#libSearch') && this._imeSafe($('#libSearch'), (e) => {
        this._libSearchQuery = e.target.value.trim().toLowerCase();
        this._libSearchRaw = e.target.value.trim();
        this._toggleSearchClear();
        this._applyLibSearch();
      });
      $('#libSearchClear')?.addEventListener('mousedown', (e) => {
        e.preventDefault();
        var sb = $('#libSearch');
        if (sb) { sb.value = ''; sb.focus(); }
        this._libSearchQuery = '';
        this._libSearchRaw = '';
        this._toggleSearchClear();
        this._applyLibSearch();
      });
      // 最近三次不同的查询词：显示在搜索提示的最上面，点击即用
      var RQ_KEY = 'fb2k_recent_lib_queries';
      var rqGet = function() { try { var a = JSON.parse(localStorage.getItem(RQ_KEY) || '[]'); return Array.isArray(a) ? a.slice(0, 3) : []; } catch (e) { return []; } };
      var rqRender = function() {
        var box = $('#lshRecent'), list = $('#lshRecentList');
        if (!box || !list) return;
        var a = rqGet();
        box.style.display = a.length ? '' : 'none';
        list.innerHTML = a.map(function(q) {
          return '<div class="lsh-item lsh-recent" data-query="' + escapeHtml(q) + '"><span class="lsh-code">' + escapeHtml(q) + '</span></div>';
        }).join('');
      };
      var rqSave = function() {
        var sb = $('#libSearch'), raw = sb ? sb.value.trim() : '';
        if (!raw) return;
        var a = rqGet().filter(function(x) { return x !== raw; });
        a.unshift(raw);
        try { localStorage.setItem(RQ_KEY, JSON.stringify(a.slice(0, 3))); } catch (e) {}
      };
      var showHint = function() { rqRender(); var hint = $('#libSearchHint'); if (hint) hint.style.display = ''; };
      var hideHint = function() { var hint = $('#libSearchHint'); if (hint) hint.style.display = 'none'; };
      $('#libSearch')?.addEventListener('focus', showHint);
      $('#libSearch')?.addEventListener('blur', () => {
        rqSave();
        setTimeout(hideHint, 150);
      });
      $('#libSearch')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) rqSave();
        // Esc：先收起提示框（输入法组合期间留给输入法；提示已收起时放行，不吞掉别处的 Esc）
        else if (e.key === 'Escape' && !e.isComposing) {
          var hint = $('#libSearchHint');
          if (hint && hint.style.display !== 'none') { e.preventDefault(); e.stopPropagation(); hideHint(); }
        }
      });
      // 鼠标移到搜索框上也显示提示；移开且输入框没有焦点时收起
      var lsWrap = document.querySelector('.lib-search-wrap');
      if (lsWrap) {
        lsWrap.addEventListener('mouseenter', showHint);
        lsWrap.addEventListener('mouseleave', () => { if (document.activeElement !== $('#libSearch')) hideHint(); });
      }
      $('#libSearchHint')?.addEventListener('mousedown', (e) => {
        var item = e.target.closest('.lsh-recent');
        if (!item) return;
        e.preventDefault();
        var q = item.dataset.query || '';
        var sb = $('#libSearch');
        if (sb) { sb.value = q; sb.focus(); }
        hideHint();
        this._libSearchQuery = q.trim().toLowerCase();
        this._libSearchRaw = q.trim();
        this._toggleSearchClear();
        this._applyLibSearch();
        rqSave();
      });
      document.querySelectorAll('#libSearchHint .lsh-item').forEach((item) => {
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          var q = item.dataset.query || '';
          var sb = $('#libSearch');
          if (sb) { sb.value = q; sb.focus(); }
          var hint = $('#libSearchHint');
          if (hint) hint.style.display = 'none';
          this._libSearchQuery = q.trim().toLowerCase();
          this._libSearchRaw = q.trim();
          this._toggleSearchClear();
          this._applyLibSearch();
        });
      });
    },
    // 输入法安全绑定：中文/日文输入法组合期间不触发即时搜索（组合期重渲染会让 IME 卡死）
    _imeSafe: function(input, run) {
      if (!input) return;
      var composing = false;
      input.addEventListener('compositionstart', function() { composing = true; });
      input.addEventListener('compositionend', function() {
        composing = false;
        try { run({ target: input }); } catch (e) { }
      });
      input.addEventListener('input', function(e) {
        if (composing || e.isComposing) return;
        run(e);
      });
    },
    _toggleSearchClear() {
      var wrap = document.querySelector('.lib-search-wrap');
      var sb = $('#libSearch');
      if (!wrap || !sb) return;
      if (sb.value.trim()) wrap.classList.add('has-value');
      else wrap.classList.remove('has-value');
    },
    _applyLibSearch() {
      var q = this._libSearchQuery || '';
      var ct = $('#libraryContainer');
      if (!ct) return;

      if (!q) { this._searchHitTracks = null; this._searchHitLeafDirs = null; this._refreshLibStats(); }
      this._renderHitInfo();

      var listItems = ct.querySelectorAll('.lib-list-item');
      if (listItems.length) {
        this._updateSearchBar();
        var rawL = this._libSearchRaw || '';
        if (!rawL) {
          this._searchQueryStr = null; this._searchPathSet = null; this._searchDirSet = null; this._searchDirCount = null;
          this._collapseListItems(ct);
          listItems.forEach(function(el) {
            el.style.display = '';
            var ce = el.querySelector('.item-count');
            if (ce && ce.dataset.orig != null) { ce.textContent = ce.dataset.orig; delete ce.dataset.orig; }   // 恢复搜索前的总曲目数
          });
          return;
        }
        if (this._searchTimer) clearTimeout(this._searchTimer);
        var selfL = this;
        this._searchTimer = setTimeout(function() { selfL._applyListSearch(rawL); }, 300);
        return;
      }

      var treeItems = ct.querySelectorAll('.lib-tree-item');
      if (!treeItems.length) return;

      var rawQ = this._libSearchRaw || '';

      if (!rawQ) {
        this._searchPathSet = null;
        this._searchDirSet = null;
        this._searchDirCount = null;
        this._searchQueryStr = null;
        this._searchExpandCount = 0;
        this._searchNoAuto = false; this._searchForceExpand = false;
        this._updateSearchBar();
        if (this._searchTimer) { clearTimeout(this._searchTimer); this._searchTimer = null; }
        if (this._treeStaleFor('')) { this.refreshLibFolder(ct); return; }   // 已展开层是按搜索过滤建的，清空搜索后重建
        treeItems.forEach(function(el) { el.style.display = ''; });
        this._restoreDirTrackCounts();
        return;
      }

      this._searchExpandCount = 0;
      this._searchNoAuto = false; this._searchForceExpand = false;
      if (this._searchTimer) clearTimeout(this._searchTimer);
      var self = this;
      this._searchTimer = setTimeout(function() {
        self._doFolderSearchQuery(rawQ);
      }, 300);
    },
    // 专辑 / 艺术家 / 流派列表：点击条目展开 / 收起它的曲目（受当前搜索和库过滤器限制，与双击加入列表的结果一致）
    _installListExpand(ct) {
      var self = this;
      ct.querySelectorAll('.lib-list-item').forEach(function(item) {
        if (item.querySelector('.item-chev')) return;
        var chev = document.createElement('span');
        chev.className = 'item-chev';
        chev.textContent = '▶';
        item.insertBefore(chev, item.firstChild);
        item.addEventListener('click', function() {
          if (item._expTimer) clearTimeout(item._expTimer);
          item._expTimer = setTimeout(function() { item._expTimer = null; self._toggleListItem(item); }, 280);
        });
        item.addEventListener('dblclick', function() {
          if (item._expTimer) { clearTimeout(item._expTimer); item._expTimer = null; }
        });
      });
    },
    _collapseListItems(ct) {
      if (!ct) return;
      ct.querySelectorAll('.lib-sub-track').forEach(function(r) { r.remove(); });
      ct.querySelectorAll('.lib-list-item').forEach(function(it) {
        it._subLoaded = false;
        var c = it.querySelector('.item-chev'); if (c) c.classList.remove('expanded');
      });
    },
    async _toggleListItem(item) {
      var chev = item.querySelector('.item-chev');
      var rows = [];
      var nx = item.nextElementSibling;
      while (nx && nx.classList.contains('lib-sub-track')) { rows.push(nx); nx = nx.nextElementSibling; }
      if (rows.length) {                       // 已展开：收起
        rows.forEach(function(r) { r.remove(); });
        if (chev) chev.classList.remove('expanded');
        return;
      }
      if (item._subLoading) return;
      item._subLoading = true;
      try {
        var ds = item.dataset, kind, query, sort;
        var esc = function(s) { return String(s || '').replace(/"/g, '\\"'); };
        if (ds.genre != null) { kind = 'genre'; query = '%genre% IS "' + esc(ds.genre) + '"'; sort = '%album%|$num($if2(%discnumber%,0),3)|$num($if2(%tracknumber%,0),4)'; }
        else if (ds.artist != null && ds.album == null) { kind = 'artist'; query = '%artist% IS "' + esc(ds.artist) + '"'; sort = '%album%|$num($if2(%discnumber%,0),3)|$num($if2(%tracknumber%,0),4)'; }
        else { kind = 'album'; query = this._albumItemQuery(item); sort = '$num($if2(%discnumber%,0),3)|$num($if2(%tracknumber%,0),4)'; }
        var activeQ = this._getActiveLibQuery();
        if (activeQ) query = '(' + query + ') AND ' + activeQ;
        var r = await invoke('library.query', { query: query, sort: sort, limit: 500000 });
        var tracks = (r && (r.tracks || r.items)) || [];
        tracks = fallbackTrackSort(cueDedupeRows(tracks));
        var frag = document.createDocumentFragment();
        var self = this;
        tracks.forEach(function(tr) {
          var h = libRowToHandle(tr); if (!h) return;
          var row = document.createElement('div');
          row.className = 'lib-sub-track';
          row.dataset.entry = h.subsong > 0 ? h.path + '|subsong:' + h.subsong : h.path;
          row.dataset.path = h.path;
          row.dataset.subsong = String(h.subsong || 0);
          var tn = parseInt(tr.trackNumber, 10);
          var meta = kind === 'artist' ? (tr.album || '') : (kind === 'genre' ? (tr.artist || '') : '');
          row.innerHTML = '<span class="sub-no">' + (isNaN(tn) ? '' : String(tn).padStart(2, '0')) + '</span>' +
            '<span class="sub-title">' + escapeHtml(tr.title || self._basenameNoExt(h.path) || '未知') + '</span>' +
            (meta ? '<span class="sub-meta">' + escapeHtml(String(Array.isArray(meta) ? meta.join(', ') : meta)) + '</span>' : '') +
            '<span class="sub-fmt">' + escapeHtml(srCodecLabel(tr)) + '</span>' +
            '<span class="sub-dur">' + ((tr.duration != null && tr.duration !== '') ? fmtTime(tr.duration) : '') + '</span>';
          row.addEventListener('dblclick', async function(e) {
            e.stopPropagation();
            try {
              await self._replaceAndPlay('曲目', tr.title || '', [h]);
            } catch (err) { toast('播放失败', 'error'); }
          });
          frag.appendChild(row);
        });
        item.parentNode.insertBefore(frag, item.nextSibling);
        if (chev) chev.classList.add('expanded');
      } catch (e) {
        toast('操作失败', 'error');
      } finally {
        item._subLoading = false;
      }
    },
    // 库搜索的查询：只按标题 / 艺术家 / 专辑匹配（含 %字段% 时按用户写的查询）
    _libQueryFromRaw(q, withPath) {
      if (/%[a-zA-Z0-9_]+%/.test(q)) return String(q).trim();
      var safeQ = String(q).replace(/"/g, '""');
      return '%title% HAS "' + safeQ + '" OR %artist% HAS "' + safeQ + '" OR %album% HAS "' + safeQ + '"' + (withPath ? ' OR %path% HAS "' + safeQ + '"' : '');
    },
    _libPathOn() { return localStorage.getItem('fb2k_lib_search_path') !== 'false'; },   // 文件夹视图的搜索范围是否包括路径（默认包括）
    // 专辑 / 艺术家 / 流派列表：按同一条查询的结果过滤，与“目录”视图、点条目加入列表的结果一致
    async _applyListSearch(rawQ) {
      var ct = $('#libraryContainer');
      if (!ct || !rawQ) return;
      try {
        var query = this._libQueryFromRaw(rawQ);
        this._searchQueryStr = query;
        this._searchPathSet = null; this._searchDirSet = null; this._searchDirCount = null;   // 目录视图的结果集作废，切回目录时重新查
        var r = await invoke('library.query', { query: query, limit: 500000 });
        if (this._searchQueryStr !== query || (this._libSearchRaw || '') !== rawQ) return;   // 期间又换了搜索词
        var tracks = cueDedupeRows((r && (r.tracks || r.items)) || []);
        this._searchHitTracks = tracks.length; this._searchHitLeafDirs = null; this._renderHitInfo();
        // 按匹配的曲目统计：每个专辑 / 艺术家 / 流派各有多少首命中（艺术家按每首曲目署名的艺术家值计，不含专辑艺术家）
        this._collapseListItems(ct);      // 展开的曲目是按旧搜索查出来的，收起
        var cnts = { album: {}, artist: {}, genre: {} };
        var albumSet = new Set();
        var byAlbum = {};
        var artistsOf = function(tr) {
          var a = tr.artists && tr.artists.length ? tr.artists : [tr.artist];
          return a.map(function(x) { return String(x == null ? '' : x).trim().toLowerCase(); }).filter(Boolean);
        };
        var addv = function(map, v, seen) {
          if (v == null) return;
          (Array.isArray(v) ? v : [v]).forEach(function(x) {
            x = String(x == null ? '' : x).trim().toLowerCase();
            if (!x) return;
            var parts = /[;；\/、]/.test(x) ? x.split(/[;；\/、]/).concat([x]) : [x];
            parts.forEach(function(s) {
              s = s.trim();
              if (!s || seen[s]) return;
              seen[s] = 1; map[s] = (map[s] || 0) + 1;
            });
          });
        };
        tracks.forEach(function(tr) {
          if (!tr) return;
          addv(cnts.album, tr.album, {}); addv(cnts.artist, tr.artist, {}); addv(cnts.genre, tr.genre, {});
          if (tr.album) {
            var ak = String(tr.album).trim().toLowerCase();
            (byAlbum[ak] = byAlbum[ak] || []).push(tr);
            albumSet.add(ak + '\u0001' + (String(tr.albumArtist || '').trim().toLowerCase() || artistsOf(tr)[0] || ''));
          }
        });
        ct.querySelectorAll('.lib-list-item').forEach(function(el) {
          var ds = el.dataset, map, key;
          if (ds.genre != null) { map = cnts.genre; key = ds.genre; }
          else if (ds.artist != null && ds.album == null) { map = cnts.artist; key = ds.artist; }
          else { map = cnts.album; key = ds.album; }
          var n;
          if (map === cnts.album) {
            // 同名专辑按“专辑艺术家”区分（没有专辑艺术家标签时用曲目艺术家），与双击 / 展开用的查询一致
            var lst = byAlbum[String(key || '').trim().toLowerCase()] || [];
            var arv = String(ds.albumArtist || '').trim().toLowerCase();
            n = !arv ? lst.length : lst.filter(function(tr) {
              var aa = String(tr.albumArtist || '').trim().toLowerCase();
              return aa ? aa === arv : artistsOf(tr).indexOf(arv) >= 0;
            }).length;
          } else n = map[String(key || '').trim().toLowerCase()] || 0;
          el.style.display = n > 0 ? '' : 'none';
          var ce = el.querySelector('.item-count');
          if (ce && n > 0) {
            if (ce.dataset.orig == null) ce.dataset.orig = ce.textContent;
            ce.textContent = n + ' 首';
          }
        });
        var albumEl = $('#libAlbumCount');
        if (albumEl) albumEl.textContent = Tf('{0} 专辑', albumSet.size);
      } catch (e) {}
    },
    async _doFolderSearchQuery(q) {
      var ct = $('#libraryContainer');
      if (!ct || !q) return;
      try {
        var query = this._libQueryFromRaw(q, this._libPathOn());
        this._searchQueryStr = query;
        var r = await invoke('library.query', { query: query, limit: 500000 });
        if (this._searchQueryStr !== query) return;      // 期间又输入了新的搜索，这次结果作废
        var tracks = (r && (r.tracks || r.items)) || [];

        var pathSet = new Set();
        var dirSet = new Set();
        var dirCount = {};
        var albumSet = new Set();
        var parentCount = {};
        for (var i = 0, len = tracks.length; i < len; i++) {
          var t = tracks[i];
          var p = (t && (t.absolutePath || t.path)) || '';
          if (!p) continue;
          if (p.length > 7 && p.charCodeAt(0) === 102 && p.charCodeAt(1) === 105 && p.charCodeAt(2) === 108 && p.charCodeAt(3) === 101 && p.indexOf('file:') === 0) {
            var si = p.indexOf('://');
            if (si !== -1) p = p.substring(si + 3);
          }
          if (p.indexOf('/') !== -1) p = p.split('/').join('\\');
          while (p.length > 3 && p.charCodeAt(p.length - 1) === 92) p = p.substring(0, p.length - 1);
          p = p.toLowerCase();                          // Windows 路径不分大小写：库里存的和目录列表给的大小写不一致时，也能对上

          pathSet.add(p);
          var a = (t && t.album) || '';
          if (a) albumSet.add(String(a).toLowerCase());
          var idx = p.lastIndexOf('\\');
          if (idx > 2) {
            var parent = p.substring(0, idx);
            parentCount[parent] = (parentCount[parent] || 0) + 1;
          }
        }
        for (var parent in parentCount) {
          var cnt = parentCount[parent];
          dirSet.add(parent);
          dirCount[parent] = (dirCount[parent] || 0) + cnt;
          var dir = parent;
          var guard = 0;
          while (guard < 30) {
            var di = dir.lastIndexOf('\\');
            if (di <= 2) break;
            dir = dir.substring(0, di);
            dirSet.add(dir);
            dirCount[dir] = (dirCount[dir] || 0) + cnt;
            guard++;
          }
        }
        this._searchPathSet = pathSet;
        this._searchDirSet = dirSet;
        this._searchDirCount = dirCount;
        this._searchExpandCount = 0;
        this._searchHitTracks = pathSet.size; this._searchHitLeafDirs = Object.keys(parentCount).length; this._renderHitInfo();
        this._searchNoAuto = false; this._searchForceExpand = false;

        var albumEl = $('#libAlbumCount');
        if (albumEl) albumEl.textContent = Tf('{0} 专辑', albumSet.size);

        if (this._treeStaleFor(this._searchQueryStr)) await this.refreshLibFolder(ct);   // 已展开层是按旧搜索建的，重建后再按新搜索展开
        this._applySearchFilterToTree();
      } catch (e) {
      }
    },
    _treeStaleFor(q) {
      return (this._treeItems || []).some(function(n) { return n && n.isDir && n.loaded && (n._sqFor || '') !== (q || ''); });
    },
    _applySearchFilterToTree() {
      if (this._searchFiltering) return;
      this._searchFiltering = true;

      var ct = $('#libraryContainer');
      if (!ct) { this._searchFiltering = false; return; }
      var pathSet = this._searchPathSet;
      var dirSet = this._searchDirSet;
      if (!pathSet || !dirSet) { this._searchFiltering = false; return; }

      var treeItems = ct.querySelectorAll('.lib-tree-item');
      var nodeMap = {};
      var self = this;
      (this._treeItems || []).forEach(function(t) {
        if (t.el && t.nodeId) nodeMap[t.nodeId] = t;
      });

      var smallHit = (dirSet.size <= 80 || !!self._searchForceExpand);
      self._searchHitDirs = dirSet.size;
      var visibleSet = new Set();
      var dirsToExpand = [];
      treeItems.forEach(function(el) {
        var node = nodeMap[el.dataset.nodeId];
        if (!node) return;
        var absPath = self._normLibPath(node.absPath || '').toLowerCase();
        if (node.isDir) {
          if (dirSet.has(absPath)) {
            visibleSet.add(el);
            // 命中的目录不多（如按曲名搜）时一路展开到最后一层；命中很多时只展开前两层、最多 5 个，避免一次读取太多
            var _par = node.parentId ? nodeMap[node.parentId] : null;
            if (!node.expanded && (!_par || _par.expanded) && (self._searchNoAuto ? false : smallHit ? self._searchExpandCount < (self._searchForceExpand ? 3000 : 200) : (node.depth <= 1 && self._searchExpandCount < 5))) {
              dirsToExpand.push(node);
            }
          }
        } else {
          if (pathSet.has(absPath)) {
            visibleSet.add(el);
            var cur = node;
            var guard = 0;
            while (cur && cur.parentId && guard < 50) {
              cur = nodeMap[cur.parentId];
              if (cur && cur.el) visibleSet.add(cur.el);
              else break;
              guard++;
            }
          }
        }
      });

      treeItems.forEach(function(el) {
        el.style.display = visibleSet.has(el) ? '' : 'none';
      });

      if (self._searchDirCount) {
        treeItems.forEach(function(el) {
          if (el.dataset.isDir !== '1') return;
          var node = nodeMap[el.dataset.nodeId];
          if (!node) return;
          var cnt = self._searchDirCount[self._normLibPath(node.absPath || '').toLowerCase()];
          if (cnt != null) {
            var cntEl = el.querySelector('.tree-count');
            if (cntEl) cntEl.textContent = Tf('{0} 首', cnt);
          }
        });
      }

      // 先放开重入保护再展开：已加载过的目录展开是同步完成的，它里面的再次过滤不能被挡掉，否则被收起过的目录重新展开后会把没命中的内容也显示出来
      this._searchFiltering = false;
      dirsToExpand.forEach(function(node) {
        self._searchExpandCount++;
        self._expandNode(node).catch(function() {});
      });
      this._updateSearchBar();
    },
    // 文件夹视图搜索时，在标签栏旁显示“全部展开 / 全部折叠”按钮；命中数见 _renderHitInfo
    _updateSearchBar() {
      var bar = $('#libSearchBar');
      if (!bar) return;
      var tabBtn = document.querySelector('.tabs-row .tab-btn.active');
      var on = !!(this._libSearchQuery && this._searchPathSet && tabBtn && tabBtn.dataset.tab === 'folder');
      bar.style.display = on ? '' : 'none';
      this._renderHitInfo();
      if (!on) return;
    },
    // 搜索命中数：显示在标题栏第三行靠左（与右边的专辑总数同一行），随搜索结果实时更新
    _renderHitInfo() {
      var el = $('#libHitInfo');
      if (!el) return;
      var n = this._searchHitTracks;
      if (!this._libSearchQuery || n == null) { el.style.display = 'none'; el.textContent = ''; return; }
      var tabBtn = document.querySelector('.tabs-row .tab-btn.active');
      var folder = !!(tabBtn && tabBtn.dataset.tab === 'folder') && this._searchHitLeafDirs != null;
      var collapsed = folder && (this._searchHitDirs || 0) > 80 && !this._searchForceExpand;
      el.textContent = !folder ? Tf('命中 {0} 首', n)
        : collapsed ? Tf('命中 {0} 首，{1} 个目录，已折叠', n, this._searchHitLeafDirs)
        : Tf('命中 {0} 首，{1} 个目录', n, this._searchHitLeafDirs);
      el.style.display = '';
    },
    _searchExpandAll() {
      this._searchNoAuto = false;
      this._searchForceExpand = true;
      this._searchExpandCount = 0;
      this._applySearchFilterToTree();
    },
    _searchCollapseAll() {
      this._searchNoAuto = true;
      this._searchForceExpand = false;
      (this._treeItems || []).forEach(function(n) { if (n && n.isDir && n.expanded && n.el && n.el.style.display !== 'none') App._collapseNode(n); });
    },
    _libFilterPresets: [
      { name: '全部', query: '' },
      { name: '无损', query: '"$info(encoding)" IS lossless' },
      { name: '有损', query: '"$info(encoding)" IS lossy' },
      { name: '无增益', query: '%replaygain_track_gain% MISSING' },
      { name: '从未播放', query: '%play_count% MISSING' },
      { name: '经常播放', query: '%play_count% GREATER 9' },
      { name: '最近添加', query: '%added% DURING LAST 2 WEEKS' },
      { name: '最近播放', query: '%last_played% DURING LAST 2 WEEKS' },
      { name: '最高评级', query: '%rating% IS 5' },
      { name: '正在播放艺术家', query: '', dynamic: 'nowplaying_artist' },
    ],
    _libFilter: null,
    _filterPathSet: null,
    _filterDirSet: null,
    bindLibFilter() {
      var btn = $('#libFilterBtn');
      if (!btn) return;
      var self = this;
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        self._toggleFilterDropdown(btn);
      });
      document.addEventListener('click', function() {
        var dd = $('#libFilterDropdown');
        if (dd) dd.remove();
        btn.classList.remove('active');
      });
    },
    _toggleFilterDropdown(btn) {
      var existing = $('#libFilterDropdown');
      if (existing) { existing.remove(); btn.classList.remove('active'); return; }
      btn.classList.add('active');
      var dd = document.createElement('div');
      dd.id = 'libFilterDropdown';
      dd.className = 'lib-filter-dropdown';
      var self = this;
      var curName = this._libFilter ? this._libFilter.name : '全部';
      this._libFilterPresets.forEach(function(f) {
        var item = document.createElement('div');
        item.className = 'lib-filter-item' + (f.name === curName ? ' selected' : '');
        item.innerHTML = '<span class="fi-check">✓</span><span>' + escapeHtml(T(f.name)) + '</span>';
        item.addEventListener('click', function(e) {
          e.stopPropagation();
          dd.remove();
          btn.classList.remove('active');
          self._applyLibFilter(f);
        });
        dd.appendChild(item);
      });
      document.body.appendChild(dd);
      var rect = btn.getBoundingClientRect();
      var ddRect = dd.getBoundingClientRect();
      var spaceBelow = window.innerHeight - rect.bottom - 8;
      var spaceAbove = rect.top - 8;
      if (ddRect.height > spaceBelow && spaceAbove > spaceBelow) {
        dd.style.top = (rect.top - ddRect.height - 4) + 'px';
        dd.style.maxHeight = Math.min(360, spaceAbove) + 'px';
      } else {
        dd.style.top = (rect.bottom + 4) + 'px';
        dd.style.maxHeight = Math.min(360, spaceBelow) + 'px';
      }
      dd.style.left = rect.left + 'px';
    },
    _syncPlSortLabel: function() {
      var label = $('#plSortLabel');
      if (!label) return;
      var id = this._plGroupBy || 'album';
      var opts = this._plGroupOptions || [];
      for (var i = 0; i < opts.length; i++) {
        if (opts[i].id === id) { label.textContent = T(opts[i].name); this._plSortFit(); return; }
      }
      label.textContent = T('专辑');
      this._plSortFit();
    },
    // 排序按钮分两档宽度：三个按钮 + 两个间隙（100px，对着标头右边三个按钮），内容放不下时用四个按钮 + 三个间隙（136px，对着标头四个按钮）
    _plSortFit: function() {
      var b = $('#btnPlSort');
      if (!b) return;
      var kids = b.children, n = 0;
      for (var i = 0; i < kids.length; i++) {
        var kc = getComputedStyle(kids[i]);
        n += kids[i].getBoundingClientRect().width + (parseFloat(kc.marginLeft) || 0) + (parseFloat(kc.marginRight) || 0);
      }
      if (!n) return;
      n += (parseFloat(getComputedStyle(b).columnGap) || 0) * (kids.length - 1) + 18;
      b.classList.toggle('pl-sort-wide', n > 100.5);
    },
    _togglePlSortDropdown: function(btn) {
      if (!btn) return;
      var existing = $('#plSortDropdown');
      if (existing) { existing.remove(); btn.classList.remove('active'); return; }
      btn.classList.add('active');
      var self = this;
      var dd = document.createElement('div');
      dd.id = 'plSortDropdown';
      dd.className = 'custom-select-panel pl-sort-panel open';
      dd.style.display = 'block';
      var addHead = function(text) {
        var hd = document.createElement('div');
        hd.className = 'pl-sort-head';
        hd.style.cssText = 'padding:6px 12px 2px;font-size:11px;opacity:.6;pointer-events:none;';
        hd.textContent = T(text);
        dd.appendChild(hd);
      };
      var addItem = function(opt, selected, onPick) {
        var item = document.createElement('div');
        item.className = 'custom-select-item' + (selected ? ' selected' : '');
        item.innerHTML = '<span class="fi-check">✓</span><span>' + escapeHtml(T(opt.name)) + '</span>';
        item.addEventListener('click', function(e) {
          e.stopPropagation();
          dd.remove();
          btn.classList.remove('active');
          // 选分组方式 = 真正按这个分组把同组曲目聚到一起并写进播放列表（不分组则不动列表）；
          // 再点一次当前项 = 重新整理一次（比如后来又添加了曲目）
          if (selected) { self._plApplyOrderFlow(); return; }
          onPick(opt.id);
          self._syncPlSortLabel();
          self._plApplyOrderFlow();
        });
        dd.appendChild(item);
      };
      // 分组方式（专辑网格视图固定按专辑分，不显示这一段）
      if (this._plViewMode !== 'albums') {
        addHead('分组方式');
        (this._plGroupOptions || []).forEach(function(opt) {
          addItem(opt, opt.id === self._plGroupBy, function(id) {
            self._plGroupBy = id;
            localStorage.setItem('fb2k_pl_group', id);
          });
        });
      }
      // 整理组顺序：一次性命令（不是状态，没有勾选）。按所选方式把各组排好并写进播放列表；
      // 组内顺序由表头点击整理。不分组时无组可排
      if (this._plViewMode === 'albums' || this._plGroupBy !== 'none') {
        addHead('分组排序');
        var _lastGs = self._plGroupSortLast;
        (this._plSortOptions || []).forEach(function(opt) {
          var item = document.createElement('div');
          item.className = 'custom-select-item';
          // 连续点同一项在升序 / 降序之间切换；上次用过的那一项右侧显示当前方向
          var arrow = (_lastGs && _lastGs.pl === self.curPl && _lastGs.id === opt.id) ? (_lastGs.dir === 'desc' ? '▼' : '▲') : '';
          item.innerHTML = '<span class="fi-check"></span><span>' + escapeHtml(T(opt.name)) + '</span>' +
            '<span style="margin-left:auto;padding-left:14px;opacity:.7;">' + arrow + '</span>';
          item.addEventListener('click', function(e) {
            e.stopPropagation();
            dd.remove();
            btn.classList.remove('active');
            self._plSortGroupsOnce(opt.id);
          });
          dd.appendChild(item);
        });
      }
      document.body.appendChild(dd);
      var rect = btn.getBoundingClientRect();
      var ddRect = dd.getBoundingClientRect();
      var left = rect.right - ddRect.width;
      left = Math.max(8, Math.min(left, window.innerWidth - ddRect.width - 8));
      var spaceBelow = window.innerHeight - rect.bottom - 8;
      var spaceAbove = rect.top - 8;
      if (ddRect.height > spaceBelow && spaceAbove > spaceBelow) {
        dd.style.top = (rect.top - ddRect.height - 4) + 'px';
      } else {
        dd.style.top = (rect.bottom + 4) + 'px';
      }
      dd.style.left = left + 'px';
    },
    _normLibPath(p) {
      if (!p) return '';
      p = String(p).replace(/^file:\/\/{1,3}/i, '').replace(/\//g, '\\').replace(/\\+$/, '');
      return p;
    },
    _applyLibFilter(filter) {
      this._libFilter = filter;
      var btn = $('#libFilterBtn');
      if (btn) {
        var label = btn.querySelector('.lib-filter-label');
        if (label) label.textContent = T(filter.name);
      }
      var self = this;
      var tab = this._libLastTab || 'folder';

      var query = filter.query || '';
      if (filter.dynamic === 'nowplaying_artist') {
        invoke('playback.getCurrentTrack').then(function(np) {
          var artist = (trackFromRes(np) || {}); artist = (artist.artist || artist.albumArtist) || '';
          if (Array.isArray(artist)) artist = artist[0] || '';
          artist = String(artist).trim();
          if (!artist) {
            toast('当前未播放或无艺术家信息', 'error');
            return;
          }
          var safeArtist = artist.replace(/"/g, '""');
          self._doApplyFilter(filter, '%artist% IS "' + safeArtist + '"', tab);
        }).catch(function() {
          toast('获取当前播放信息失败', 'error');
        });
        return;
      }

      if (!query) {
        this._filterPathSet = null;
        this._filterDirSet = null;
        this._filterDirCount = null;
        if (btn) btn.classList.remove('active');
        this._restoreFilterToTree();
        return;
      }
      this._doApplyFilter(filter, query, tab);
    },
    _doApplyFilter(filter, query, tab) {
      var self = this;
      var btn = $('#libFilterBtn');
      var labelEl = btn ? btn.querySelector('.lib-filter-label') : null;
      var origLabel = labelEl ? labelEl.textContent : '';
      if (labelEl) labelEl.textContent = T('过滤中...');
      if (btn) btn.style.pointerEvents = 'none';

      invoke('library.query', { query: query, limit: 500000 }).then(function(r) {
        var tracks = (r && (r.tracks || r.items)) || [];
        var pathSet = new Set();
        var dirSet = new Set();
        var dirCount = {};
        var albumSet = new Set();
        var parentCount = {};
        var total = tracks.length;
        var pos = 0;
        var BATCH = 8000;

        function processBatch() {
          var end = Math.min(pos + BATCH, total);
          for (var i = pos; i < end; i++) {
            var t = tracks[i];
            var p = (t && (t.absolutePath || t.path)) || '';
            if (!p) continue;
            if (p.length > 7 && p.charCodeAt(0) === 102 && p.charCodeAt(1) === 105 && p.charCodeAt(2) === 108 && p.charCodeAt(3) === 101 && p.indexOf('file:') === 0) {
              var si = p.indexOf('://');
              if (si !== -1) p = p.substring(si + 3);
            }
            if (p.indexOf('/') !== -1) p = p.split('/').join('\\');
            while (p.length > 3 && p.charCodeAt(p.length - 1) === 92) p = p.substring(0, p.length - 1);
            pathSet.add(p);
            var a = (t && t.album) || '';
            if (a) albumSet.add(String(a).toLowerCase());
            var idx = p.lastIndexOf('\\');
            if (idx > 2) {
              var parent = p.substring(0, idx);
              parentCount[parent] = (parentCount[parent] || 0) + 1;
            }
          }
          pos = end;
          if (labelEl) labelEl.textContent = Tf('过滤中 {0}%', Math.floor(pos / total * 100));
          if (pos < total) {
            setTimeout(processBatch, 0);
          } else {
            finishFilter();
          }
        }

        function finishFilter() {
          for (var parent in parentCount) {
            var cnt = parentCount[parent];
            dirSet.add(parent);
            dirCount[parent] = (dirCount[parent] || 0) + cnt;
            var dir = parent;
            var guard = 0;
            while (guard < 30) {
              var di = dir.lastIndexOf('\\');
              if (di <= 2) break;
              dir = dir.substring(0, di);
              dirSet.add(dir);
              dirCount[dir] = (dirCount[dir] || 0) + cnt;
              guard++;
            }
          }
          self._filterPathSet = pathSet;
          self._filterDirSet = dirSet;
          self._filterDirCount = dirCount;
          var albumEl = $('#libAlbumCount');
          if (albumEl) albumEl.textContent = Tf('{0} 专辑', albumSet.size);
          if (btn) {
            btn.classList.add('active');
            btn.style.pointerEvents = '';
          }
          if (labelEl) labelEl.textContent = T(filter.name);
          self._applyFilterToTree();
        }

        setTimeout(processBatch, 0);
      }).catch(function() {
        if (btn) btn.style.pointerEvents = '';
        if (labelEl) labelEl.textContent = origLabel;
        toast('过滤查询失败', 'error');
      });
    },
    _applyFilterToTree() {
      var tree = $('#libTree');
      if (!tree || !this._treeItems || !this._treeItems.length) {
        this._libLastLoad = 0;
        this.refreshLib(this._libLastTab || 'folder');
        return;
      }
      var dirSet = this._filterDirSet;
      var pathSet = this._filterPathSet;
      var dirCount = this._filterDirCount;
      for (var i = 0; i < this._treeItems.length; i++) {
        var node = this._treeItems[i];
        if (!node.el) continue;
        var abs = this._normLibPath(node.absPath || '');
        if (node.isDir) {
          if (dirSet && dirSet.has(abs)) {
            node.el.style.display = '';
            var cntEl = node.el.querySelector('.tree-count');
            if (cntEl && dirCount && dirCount[abs] != null) cntEl.textContent = Tf('{0} 首', dirCount[abs]);
          } else {
            node.el.style.display = 'none';
          }
        } else {
          node.el.style.display = (pathSet && pathSet.has(abs)) ? '' : 'none';
        }
      }
    },
    _restoreFilterToTree() {
      var tree = $('#libTree');
      if (!tree || !this._treeItems || !this._treeItems.length) {
        this._libLastLoad = 0;
        this.refreshLib(this._libLastTab || 'folder');
        return;
      }
      for (var i = 0; i < this._treeItems.length; i++) {
        var node = this._treeItems[i];
        if (!node.el) continue;
        node.el.style.display = '';
        if (node.isDir) {
          var cntEl = node.el.querySelector('.tree-count');
          if (cntEl && node.origTrackCnt > 0) cntEl.textContent = Tf('{0} 首', node.origTrackCnt);
        }
      }
      this._refreshLibStats();
    },
    _dirInFilter(absPath) {
      if (!this._filterDirSet) return true;
      if (!absPath) return false;
      return this._filterDirSet.has(this._normLibPath(absPath));
    },
    _fileInFilter(absPath) {
      if (!this._filterPathSet) return true;
      if (!absPath) return false;
      return this._filterPathSet.has(this._normLibPath(absPath));
    },
    _getMatchedTrackCount(absPath) {
      var p = this._normLibPath(absPath);
      if (this._searchDirCount && this._searchDirCount[p] != null) return this._searchDirCount[p];
      if (this._filterDirCount && this._filterDirCount[p] != null) return this._filterDirCount[p];
      return null;
    },
    _getActiveLibQuery() {
      var parts = [];
      if (this._libFilter && this._libFilter.query) parts.push('(' + this._libFilter.query + ')');
      if (this._searchQueryStr) parts.push('(' + this._searchQueryStr + ')');
      return parts.length ? parts.join(' AND ') : '';
    },
    _restoreDirTrackCounts() {
      var ct = $('#libraryContainer');
      if (!ct) return;
      var self = this;
      ct.querySelectorAll('.lib-tree-item.is-dir').forEach(function(el) {
        var node = (self._treeItems || []).find(function(t) { return t.el === el; });
        if (!node) return;
        var cntEl = el.querySelector('.tree-count');
        if (cntEl && node.origTrackCnt > 0) cntEl.textContent = Tf('{0} 首', node.origTrackCnt);
      });
    },
    async _aggregateFieldFromQuery(query, field) {
      try {
        var r = await invoke('library.query', { query: query, limit: 500000 });
        var tracks = (r && (r.tracks || r.items)) || [];
        var map = {};
        tracks.forEach(function(t) {
          var key = (t && t[field]) || '未知';
          if (Array.isArray(key)) key = key[0] || '未知';
          key = String(key);
          map[key] = (map[key] || 0) + 1;
        });
        var items = Object.keys(map).map(function(name) {
          return { name: name, trackCount: map[name] };
        });
        items.sort(function(a, b) { return b.trackCount - a.trackCount; });
        return items;
      } catch (e) {
        return [];
      }
    },
    updateTopbarTrack(track) {
    },
    bindPlayback() {
      $('#btnPlay')?.addEventListener('click', () => this.togglePlay());
      $('#btnNext')?.addEventListener('click', () => this._nextTrack());
      $('#btnPrev')?.addEventListener('click', () => this._prevTrack());
      $('#btnStop')?.addEventListener('click', () => this._stopPlayback());
      $('#btnOrder')?.addEventListener('click', () => this.cycleOrder());
      $('#cd-btn-play')?.addEventListener('click', () => this.togglePlay());
      $('#cd-btn-prev')?.addEventListener('click', () => this._prevTrack());
      $('#cd-btn-next')?.addEventListener('click', () => this._nextTrack());
      $('#cd-btn-stop')?.addEventListener('click', () => this._stopPlayback());
      $('#cd-btn-loop')?.addEventListener('click', () => this.cycleOrder());
      $('#minimalBtnPlay')?.addEventListener('click', () => this.togglePlay());
      $('#minimalBtnPrev')?.addEventListener('click', () => this._prevTrack());
      $('#minimalBtnNext')?.addEventListener('click', () => this._nextTrack());
      $('#minimalProgressBar')?.addEventListener('mousedown', e => {
        const rect = e.currentTarget.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const dur = (this.curTrack && this.curTrack.duration) || 0;
        if (dur <= 0) return;
        invoke('playback.setPosition', { position: pct * dur }).catch(() => {});
      });
      document.addEventListener('keydown', e => {
        if (e.target.tagName === 'INPUT') return;
        var activeView = $('.view.active');
        if (activeView && activeView.id === 'view-video' && this._video) {
          if (e.code === 'Space') { e.preventDefault(); this._video.togglePlay(); }
          if (e.code === 'ArrowRight') { e.preventDefault(); this._video.seekBy(5); }
          if (e.code === 'ArrowLeft') { e.preventDefault(); this._video.seekBy(-5); }
          if (e.code === 'ArrowUp') { e.preventDefault(); this._video.adjustVol(0.02); }
          if (e.code === 'ArrowDown') { e.preventDefault(); this._video.adjustVol(-0.02); }
          return;
        }
        if (e.code === 'Space') { e.preventDefault(); this.togglePlay(); }
        if (e.code === 'ArrowRight') { if (e.ctrlKey && !e.altKey && !e.shiftKey) { e.preventDefault(); this._nextGroup(); } else this._nextTrack(); }
        if (e.code === 'ArrowLeft') { if (e.ctrlKey && !e.altKey && !e.shiftKey) { e.preventDefault(); this._prevGroup(); } else this._prevTrack(); }
        if (e.code === 'ArrowUp') { e.preventDefault(); this.vol = Math.min(100, this.vol + 2); this.updVol(); invoke('playback.setVolume', { volume: this.volToApi(this.vol) }).catch(() => {}); }
        if (e.code === 'ArrowDown') { e.preventDefault(); this.vol = Math.max(0, this.vol - 2); this.updVol(); invoke('playback.setVolume', { volume: this.volToApi(this.vol) }).catch(() => {}); }
      });
      // 保留给页面的按键（页面刷新后会清空，所以每次启动都要重设）
      try { invoke('keyboard.setReservedKeys', { keys: ['Ctrl+O'] }).catch(function() {}); } catch (e) {}
      document.addEventListener('keydown', e => {
        if (e.target.tagName === 'INPUT') return;
        // 单字母快捷键只认“不带 Ctrl/Alt/Win”的按键（否则 Ctrl+S 保存列表时会连带触发“停播”）
        var _k = (e.ctrlKey || e.altKey || e.metaKey) ? '' : e.key;
        if (_k === 's' || _k === 'S') { this._stopPlayback(); }
        if (_k === 'm' || _k === 'M') { e.preventDefault(); this.toggleMute(); }
        if (_k === 'f' || _k === 'F') { e.preventDefault(); this._activateView('search'); }
        if (_k === 'l' || _k === 'L') { e.preventDefault(); this._activateView('library'); }
        if (_k === 'p' || _k === 'P') { e.preventDefault(); this._activateView('playlist'); }
        if (_k === 'q' || _k === 'Q') { e.preventDefault(); this._activateView('queue'); }
        if (_k === 'b' || _k === 'B') { e.preventDefault(); $('#btnSidebarToggle')?.click(); }
        if (_k === 'n' || _k === 'N') { e.preventDefault(); this._activateView('nowplaying'); }
        // Ctrl+O：foobar2000 自带“打开”会写进活动列表，绕过列表保护。这里把它保留给页面（见下面的 setReservedKeys），
        // 改走主题自己的“添加文件”（受保护的列表会被拦下）
        if ((e.key === 'o' || e.key === 'O') && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
          e.preventDefault();
          this._plAddFilesDialog();
        }
        if ((e.key === 'a' || e.key === 'A') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
          e.preventDefault();
          this._plAddFilesDialog();
        }
        if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
          e.preventDefault();
          this._plAddFolderDialog();
        }
        if (e.key === 'Delete' && !e.ctrlKey && !e.altKey && this._currentView === 'playlist' && this._plViewMode !== 'albums') {
          e.preventDefault();
          this._plRemoveSelected();
        }
        if (e.key === 'Escape') {
          if (typeof this._closeMainMenu === 'function') this._closeMainMenu();
          const overlay = document.querySelector('[data-ctx-overlay]');
          if (overlay) overlay.remove();
          // 没有菜单 / 弹窗要关时，Esc 清除播放列表里选中的曲目
          else if (this._currentView === 'playlist' && this._plSelected && Object.keys(this._plSelected).length
                   && !document.querySelector('.modal-mask, .fb-menu, .custom-select-panel[style*="block"]')) {
            this._plSelected = {};
            this._plLastIdx = null;
            this._syncPlSelectionClasses();
          }
        }
      });
    },
    async togglePlay() {
      try { const r = await invoke('playback.playOrPause'); this.playing = r.isPlaying; this.updatePlayBtn(); } catch (e) {}
    },
    updatePlayBtn() {
      var svgName = this.playing ? 'pause' : 'play';
      $('#btnPlayIcon').innerHTML = icon(svgName);
      $('#btnPlay').classList.toggle('is-paused', this.playing);
      $$('.cb-btn[data-action="play"]').forEach(b => { b.innerHTML = icon(svgName); b.classList.toggle('is-paused', this.playing); });
      var cdBtn = $('#cd-btn-play');
      if (cdBtn) {
        var cdPlayIcon = cdBtn.querySelector('#btnPlayIcon');
        if (cdPlayIcon) cdPlayIcon.innerHTML = icon(svgName);
        else cdBtn.innerHTML = icon(svgName);
        cdBtn.classList.toggle('is-paused', this.playing);
      }
      var minBtn = $('#minimalBtnPlay');
      if (minBtn) minBtn.innerHTML = icon(svgName);
    },
    _saveLocalOrder() {
      try { localStorage.setItem('fb2k_order_local', String(this.order)); } catch (e) {}
    },
    _applyLocalOrderNow() {
      try {
        var raw = localStorage.getItem('fb2k_order_local');
        if (raw === null) return;
        var v = parseInt(raw, 10);
        if ([0, 1, 2, 4].indexOf(v) < 0) return;
        invoke('playback.setPlaybackOrder', { order: v }).catch(() => {});
      } catch (e) {}
    },
    _toggleNowPlayingFullscreen() {
      var fs = document.body.classList.toggle('np-fullscreen');
      this._npFullscreen = fs;
      var fsSpec = document.getElementById('fs-spectrum');
      var npView = document.getElementById('view-nowplaying');
      var isSpecLayout = npView && npView.dataset.layout === 'spectrum';
      if (fsSpec) fsSpec.style.display = (fs && this.fsSpectrum && !isSpecLayout) ? 'block' : 'none';
      this._reconcileSpectrum();
      if (fs) {
        fb.invoke('window.enterFullscreen').catch(function(){});
      } else {
        fb.invoke('window.exitFullscreen').catch(function(){});
      }
    },
    _localPl() {
      return (this._userPl !== undefined && this._userPl >= 0) ? this._userPl : this.curPl;
    },
    async _restoreLocalPlOnStart() {
      try {
        const active = await invoke('playlist.getActive');
        if (!active || active.found === false) return;
        const activeName = String(active.name || '');
        const isBuf = this._isBufferPlName(activeName) || (await this._isBufferPlIndex(active.index));
        if (!isBuf) return;
        let target = (this._userPl !== undefined && this._userPl >= 0) ? this._userPl : this.curPl;
        if (target < 0) return;
        const tIsBuf = await this._isBufferPlIndex(target);
        if (tIsBuf) return;
        await invoke('playlist.setActive', { playlist: target }).catch(function() {});
        this.curPl = target;
        this._userPl = target;
        const sel = $('#playlistSelect');
        if (sel) sel.value = String(target);
      } catch (e) {  }
    },
    _isBufferPlName(name) {
      return /webview.*buffer|^buffer$|jitqueue|jit.*queue|流媒体/i.test(String(name == null ? '' : name).trim());
    },
    _isBufferPlIndex(index) {
      return invoke('playlist.getTracks', { playlist: index, start: 0, count: 8 })
        .then(function(r) {
          var items = (r && r.tracks) || [];
          if (!items.length) return false;
          var httpCount = 0;
          items.forEach(function(t) {
            var p = (t && (t.path || t.absolutePath)) || '';
            if (/^https?:\/\//i.test(p)) httpCount++;
          });
          return httpCount >= Math.ceil(items.length * 0.6);
        })
        .catch(function() { return false; });
    },
    async cycleOrder() {
      try {
        const o = await invoke('playback.getPlaybackOrder');
        const orders = [0, 1, 2, 4];
        var cur = o.order;
        var idx = orders.indexOf(cur);
        if (idx < 0) idx = 0;
        var next = orders[(idx + 1) % orders.length];
        await invoke('playback.setPlaybackOrder', { order: next });
        this.order = next;
        this.updateOrderBtn(next);
        this._saveLocalOrder();
      } catch (e) {}
    },
    _stopPlayback() {
      invoke('playback.stop').catch(() => {});
      if (this._userPl !== undefined && this._userPl >= 0) {
        invoke('playlist.setActive', { playlist: this._userPl }).catch(() => {});
      }
    },
    _playLocalTrack(pl, idx) {
      invoke('playlist.playTrack', { playlist: pl, index: idx }).catch(function() {});
    },
    _plFirstVisibleIndex() {
      var items = this._plTrackData || [];
      for (var i = 0; i < items.length; i++) {
        var t = items[i];
        if (t) return (t._rawIndex != null) ? t._rawIndex : i;
      }
      return 0;
    },
    _nextTrack() {
      invoke('playback.next').catch(() => {});
    },
    // 下一组 / 上一组：按播放列表页当前的“分组方式”（专辑 / 艺术家 / 专辑艺术家 / 文件夹）和显示顺序，
    // 跳到相邻一组的第一首并播放。dir = 1 下一组，-1 上一组。
    // 列表视图里显示的就是正在播放的列表时，用页面记下的显示顺序；否则按列表本身的顺序、同样的分组规则去找。
    // 不切视图、不抢前台：播放起来后各视图会照常跟随当前曲目
    _nextGroup() { return this._jumpGroup(1); },
    _prevGroup() { return this._jumpGroup(-1); },
    async _jumpGroup(dir) {
      var edge = dir > 0 ? '已是最后一组' : '已是第一组';
      try {
        var r = await invoke('playback.getCurrentTrackIndex');
        if (!r || r.found !== true || r.playlist == null || r.index == null) { toast(T('当前播放的曲目不在任何列表里'), 'info'); return; }
        var pl = Number(r.playlist), at = Number(r.index);
        // 1) 列表视图里显示的就是正在播放的列表：用页面记下的“当前显示顺序”（_plDispInfo.struct，含折叠的组）
        var di = this._plDispInfo;
        if (this._plViewMode !== 'albums' && di && Number(di.pl) === pl && !di.filtered && !this._plSearchQuery
            && Array.isArray(di.struct) && di.struct.length && !di.struct[0].flat) {
          var cur = -1;
          for (var gi = 0; gi < di.struct.length && cur < 0; gi++) {
            if (di.struct[gi].tracks.indexOf(at) >= 0) cur = gi;
          }
          if (cur >= 0) {
            for (var ni = cur + dir; ni >= 0 && ni < di.struct.length; ni += dir) {
              if (di.struct[ni].tracks.length) { this._playLocalTrack(pl, di.struct[ni].tracks[0]); return; }
            }
            toast(T(edge), 'info');
            return;
          }
        }
        // 2) 页面上不是这个列表：按列表本身的顺序，用同样的分组规则找
        var gby = this._plGroupBy || 'album';
        var self = this;
        var gk = function(t) {
          var path = (t && (t.absolutePath || t.path)) || '';
          if (gby === 'artist') return String((t && (t.artist || t.albumArtist)) || '').trim().toLowerCase();
          if (gby === 'albumartist') return String((t && (t.albumArtist || t.artist)) || '').trim().toLowerCase();
          if (gby === 'folder') return String(self._extractPlFolder(path)).toLowerCase();
          return (String((t && t.album) || '').trim() || self._folderLabel(path)).toLowerCase() + '||' + self._extractPlFolder(path).toLowerCase();
        };
        if (dir > 0) {
          var res = await invoke('playlist.getTracks', { playlist: pl, start: at, count: 100000 });
          var tracks = (res && res.tracks) || [];
          if (!tracks.length) return;
          var base = gk(tracks[0]);
          for (var i = 1; i < tracks.length; i++) {
            if (gk(tracks[i]) !== base) {
              this._playLocalTrack(pl, tracks[i].index != null ? Number(tracks[i].index) : at + i);
              return;
            }
          }
        } else {
          var res2 = await invoke('playlist.getTracks', { playlist: pl, start: 0, count: at + 1 });
          var tr2 = (res2 && res2.tracks) || [];
          if (tr2.length) {
            var j = tr2.length - 1, k0 = gk(tr2[j]);
            while (j >= 0 && gk(tr2[j]) === k0) j--;
            if (j >= 0) {
              var k1 = gk(tr2[j]);
              while (j >= 0 && gk(tr2[j]) === k1) j--;
              var tgt = tr2[j + 1];
              this._playLocalTrack(pl, tgt.index != null ? Number(tgt.index) : j + 1);
              return;
            }
          }
        }
        toast(T(edge), 'info');
      } catch (e) {}
    },
    _prevTrack() {
      invoke('playback.previous').catch(() => {});
    },
    updateOrderBtn(order) {
      var n = order != null ? order : this.order;
      var orderIcon = ['sequential', 'repeat', 'repeat1', 'repeat', 'shuffle'];
      var orderTitle = ['顺序播放', '列表循环', '单曲循环', '', '乱序播放'];
      var svgName = orderIcon[n] || 'repeat';
      var title = orderTitle[n] || '顺序播放';
      var btns = [document.getElementById('btnOrder'), document.getElementById('cb-btn-order'), document.getElementById('cd-btn-loop')];
      btns.forEach(function(b) {
        if (!b) return;
        b.innerHTML = icon(svgName);
        b.title = T(title);
        b.dataset.tip = T(title);
        b.classList.toggle('is-active', n !== 0);
      });
    },
    bindProgress() {
      var progressBars = ['#progressBar', '#cb-progress-bar', '#cd-progress-bar', '#minimalProgressBar'];
      var self = this;
      progressBars.forEach(function(sel) {
        var bar = document.querySelector(sel);
        if (!bar) return;
        bar.addEventListener('mousedown', function(e) {
          e.preventDefault();
          self._progressDragging = true;
          self._setProgressByBar(e, bar);
        });
      });
      document.addEventListener('mousemove', function(e) {
        if (self._progressDragging) {
          var bars = progressBars.map(function(s) { return document.querySelector(s); }).filter(Boolean);
          for (var i = 0; i < bars.length; i++) {
            var r = bars[i].getBoundingClientRect();
            if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top - 13 && e.clientY <= r.bottom + 13) {
              self._setProgressByBar(e, bars[i]);
              break;
            }
          }
        }
      });
      document.addEventListener('mouseup', function() { self._progressDragging = false; });
    },
    _setProgressByBar(e, bar) {
      if (!bar) return;
      const rect = bar.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const dur = (this.curTrack && this.curTrack.duration) || 0;
      if (dur <= 0) return;
      invoke('playback.setPosition', { position: pct * dur }).catch(() => {});
    },
    pollTime() {
      // 进度用 playback:time 事件推送（载荷仅 position、无 path，窗口隐藏即停发）；不轮询 getPosition——其响应带 UNC 路径，会触发宿主对 NAS 共享做信任探测
      if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
      this.lastTime = -1;
      var self = this;
      // 时长缓存：事件载荷不含 duration，仅在启动/切歌时按需查询一次 getPosition
      this._refreshDur = function() {
        invoke('playback.getPosition').then(function(p) {
          if (!p) return;
          if (p.duration > 0) self._lastDur = p.duration;
          if (p.position != null) self.renderProgress(p.position);
        }).catch(function() {});
      };
      this._refreshDur();
      onEvent('playback:trackChanged', function() { self._refreshDur(); });
      onEvent('playback:time', function(d) {
        if (d && d.position != null) self.renderProgress(d.position);
      });
      // 定位（拖动进度条/跳转）后立即反映，不等下一次 time 事件
      onEvent('playback:seeked', function(d) {
        if (d && d.position != null) self.renderProgress(d.position, null, true);
      });
      onEvent('playback:stopped', function() {
        self._lastDur = 0;
        self.renderProgress(0, 0, true);
      });
    },
    renderProgress(position, durOverride, instant) {
      try {
        if (position === this.lastTime) return;
        this.lastTime = position;
        if (instant) {
          var de = document.documentElement;
          de.classList.add('progress-instant');
          setTimeout(function() { de.classList.remove('progress-instant'); }, 60);
        }
        var dur = durOverride != null ? durOverride
          : ((this.curTrack && this.curTrack.duration) || this._lastDur || 0);
        var pct = dur > 0 ? `${(position / dur) * 100}%` : '0%';
        if ($('#progressFill')) $('#progressFill').style.width = pct;
        if ($('#progressThumb')) $('#progressThumb').style.left = pct;
        if ($('#timeCurrent')) $('#timeCurrent').textContent = fmtTime(position);
        if ($('#timeTotal')) $('#timeTotal').textContent = fmtTime(dur);
        var cbPct = pct;
        if ($('#cb-progress-fill')) $('#cb-progress-fill').style.width = cbPct;
        if ($('#cb-progress-thumb')) $('#cb-progress-thumb').style.left = cbPct;
        if ($('#cb-time')) $('#cb-time').textContent = fmtTime(position);
        if ($('#cb-duration')) $('#cb-duration').textContent = fmtTime(dur);
        if ($('#cd-time-current')) $('#cd-time-current').textContent = fmtTime(position);
        if ($('#cd-time-total')) $('#cd-time-total').textContent = fmtTime(dur);
        if ($('#cd-progress-fill')) $('#cd-progress-fill').style.width = cbPct;
        if ($('#cd-progress-thumb')) $('#cd-progress-thumb').style.left = cbPct;
        if ($('#minimalTimeCurrent')) $('#minimalTimeCurrent').textContent = fmtTime(position);
        if ($('#minimalTimeTotal')) $('#minimalTimeTotal').textContent = fmtTime(dur);
        if ($('#minimalProgressFill')) $('#minimalProgressFill').style.width = pct;
      } catch (e) {}
    },
    bindVolume() {
      if (this._volMouseMove) { document.removeEventListener('mousemove', this._volMouseMove); }
      if (this._volMouseUp)   { document.removeEventListener('mouseup', this._volMouseUp); }
      if (this._volWheel)     { document.removeEventListener('wheel', this._volWheel); }

      $('#volumeBar')?.addEventListener('mousedown', e => {
        e.preventDefault();
        this._volDragging = true;
        $('#volume-area')?.classList.add('vol-open');
        this.setVol(e);
      });
      this._volMouseMove = e => { if (this._volDragging) this.setVol(e); };
      this._volMouseUp = () => {
        this._volDragging = false; this._cbVolDragging = false; this._cdVolDragging = false;
        $('#volume-area')?.classList.remove('vol-open');
        $('#cd-volume-area')?.classList.remove('vol-open');
      };
      document.addEventListener('mousemove', this._volMouseMove);
      document.addEventListener('mouseup', this._volMouseUp);
      $('#cb-volume-bar')?.addEventListener('mousedown', e => { e.stopPropagation(); e.preventDefault(); this._cbVolDragging = true; this.cbSetVol(e); });
      $('#cb-volume-bar')?.addEventListener('mousemove', e => { if (this._cbVolDragging) this.cbSetVol(e); });
      $('#cb-volume-bar')?.addEventListener('mouseleave', () => { this._cbVolDragging = false; });
      document.addEventListener('mouseup', this._volMouseUp);
      var cbMuteEl = $('#cb-mute-icon'), cbBarEl = $('#cb-volume-bar');
      var openCbVol = () => {
        if (!cbBarEl) return;
        clearTimeout(this._cbVolCloseTimer);
        cbBarEl.classList.add('cb-vol-open');
      };
      var closeCbVolSoon = () => {
        clearTimeout(this._cbVolCloseTimer);
        this._cbVolCloseTimer = setTimeout(() => { if (cbBarEl) cbBarEl.classList.remove('cb-vol-open'); }, 220);
      };
      cbMuteEl?.addEventListener('mouseenter', openCbVol);
      cbMuteEl?.addEventListener('mouseleave', closeCbVolSoon);
      cbBarEl?.addEventListener('mouseenter', openCbVol);
      cbBarEl?.addEventListener('mouseleave', closeCbVolSoon);
      $('#cd-volume-bar')?.addEventListener('mousedown', e => {
        e.preventDefault();
        this._cdVolDragging = true;
        $('#cd-volume-area')?.classList.add('vol-open');
        this.cdSetVol(e);
      });
      $('#cd-volume-bar')?.addEventListener('mousemove', e => { if (this._cdVolDragging) this.cdSetVol(e); });
      $('#cd-volume-bar')?.addEventListener('mouseleave', () => { this._cdVolDragging = false; });
      $('#btnMute')?.addEventListener('click', () => { this.toggleMute(); });
      $('#cd-mute-icon')?.addEventListener('click', () => { this.toggleMute(); });
      this.refreshVol();
      this._volWheel = function(e) {
        var progBarSelectors = ['#progressBar', '#cb-progress-bar', '#cd-progress-bar', '#minimalProgressBar'];
        for (var pi = 0; pi < progBarSelectors.length; pi++) {
          var pbar = document.querySelector(progBarSelectors[pi]);
          if (!pbar) continue;
          var pr = pbar.getBoundingClientRect();
          var pcy = pr.top + pr.height / 2;
          if (e.clientX >= pr.left && e.clientX <= pr.right && Math.abs(e.clientY - pcy) <= 15) {
            e.preventDefault();
            var dur = (this.curTrack && this.curTrack.duration) || 0;
            if (dur <= 0) break;
            var step = Math.max(5, dur * 0.02);
            var delta = e.deltaY < 0 ? step : -step;
            invoke('playback.getPosition').then(function(p) {
              var newPos = Math.max(0, Math.min(dur, (p.position || 0) + delta));
              invoke('playback.setPosition', { position: newPos }).catch(function() {});
            }).catch(function() {});
            return;
          }
        }
        var bars = [document.querySelector('#volumeBar'), document.querySelector('#btnMute'), document.querySelector('#cb-volume-bar'), document.querySelector('#cd-volume-bar'), document.querySelector('#cb-mute-icon'), document.querySelector('#cd-mute-icon')].filter(Boolean);
        for (var b = 0; b < bars.length; b++) {
          if (getComputedStyle(bars[b]).visibility === 'hidden') continue;
          var r = bars[b].getBoundingClientRect();
          var cy = r.top + r.height / 2;
          var hitVol = (r.height > r.width)
            ? (e.clientX >= r.left - 14 && e.clientX <= r.right + 14 && e.clientY >= r.top && e.clientY <= r.bottom)
            : (e.clientX >= r.left && e.clientX <= r.right && Math.abs(e.clientY - cy) <= 15);
          if (hitVol) {
            e.preventDefault();
            var step = e.deltaY < 0 ? 2 : -2;
            this.vol = Math.max(0, Math.min(100, this.vol + step));
            this.updVol();
            invoke('playback.setVolume', { volume: this.volToApi(this.vol) }).catch(function() {});
            break;
          }
        }
      }.bind(this);
      document.addEventListener('wheel', this._volWheel, { passive: false });
    },
    volToApi(slider) { return Math.round(Math.pow(slider / 100, 2) * 100); },
    apiToVol(api)    { return Math.round(Math.sqrt(api / 100) * 100); },
    async refreshVol() {
      try { const v = await invoke('playback.getVolume'); if (!this.muted) { this.vol = this.apiToVol(Math.round(v.volume)); } this.updVol(); } catch (e) {}
    },
    setVol(e) {
      const bar = $('#volumeBar');
      if (!bar) return;
      const r = bar.getBoundingClientRect();
      const vertical = r.height > r.width;
      const raw = vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
      const pct = Math.max(0, Math.min(1, raw));
      this.vol = Math.round(pct * 100);
      this.updVol();
      invoke('playback.setVolume', { volume: this.volToApi(this.vol) }).catch(() => {});
    },
    cbSetVol(e) {
      const bar = $('#cb-volume-bar');
      if (!bar) return;
      const r = bar.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const vert = r.height > r.width;
      const raw = vert ? (r.bottom - e.clientY) / r.height : (e.clientX - r.left) / r.width;
      const pct = Math.max(0, Math.min(1, raw));
      this.vol = Math.round(pct * 100);
      this.updVol();
      invoke('playback.setVolume', { volume: this.volToApi(this.vol) }).catch(() => {});
    },
    cdSetVol(e) {
      const bar = $('#cd-volume-bar');
      if (!bar) return;
      const r = bar.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const vert = r.height > r.width;
      const raw = vert ? (r.bottom - e.clientY) / r.height : (e.clientX - r.left) / r.width;
      const pct = Math.max(0, Math.min(1, raw));
      this.vol = Math.round(pct * 100);
      this.updVol();
      invoke('playback.setVolume', { volume: this.volToApi(this.vol) }).catch(() => {});
    },
    async toggleMute() {
      if (this.muted) {
        var restoreVol = this._preMuteVol > 0 ? this._preMuteVol : 80;
        this.vol = restoreVol;
        this.muted = false;
        await invoke('playback.setVolume', { volume: this.volToApi(this.vol) }).catch(() => {});
      } else {
        this._preMuteVol = this.vol;
        this.muted = true;
        await invoke('playback.setVolume', { volume: 0 }).catch(() => {});
      }
      this.updVol();
    },
    updVol() {
      var volDisplay = Math.round(this.vol);
      if ($('#volume-area')) $('#volume-area').style.setProperty('--vol-pct', `${volDisplay}%`);
      if ($('#volumeText')) $('#volumeText').textContent = `${volDisplay}%`;
      if ($('#cb-volume-bar')) $('#cb-volume-bar').style.setProperty('--cb-vol-pct', `${volDisplay}%`);
      if ($('#cb-volume-text')) $('#cb-volume-text').textContent = `${volDisplay}%`;
      if ($('#cd-volume-bar')) $('#cd-volume-bar').style.setProperty('--cd-vol-pct', `${volDisplay}%`);
      if ($('#cd-volume-text')) $('#cd-volume-text').textContent = `${volDisplay}%`;
      var muteIcon = function(el) {
        if (!el) return;
        var muted = this.muted || this.vol === 0;
        el.innerHTML = muted ? window.icon('mute') : window.icon('vol');
      }.bind(this);
      muteIcon($('#btnMute'));
      muteIcon($('#cb-mute-icon'));
      muteIcon($('#cd-mute-icon'));
      if ($('#btnMute')) $('#btnMute').classList.toggle('muted', this.muted);
    },
    _updateNavHeader() {
      var link = $('#tb-now-link');
      var info = $('#tb-np-info');
      var on = !!this.playing;
      if (link) link.classList.toggle('is-playing', on);
      if (info) {
        var txt = on ? (this._npInfoText || '') : '';
        var tip = on ? (this._npInfoFull || '') : '';
        info.title = tip;
        if (this._npFadeT) { clearTimeout(this._npFadeT); this._npFadeT = null; }
        if (info.textContent === txt) { info.hidden = !txt; info.style.opacity = ''; return; }
        // 内容变了：旧的淡出（0.3 秒），再换字淡入
        var swap = function () {
          info.textContent = txt;
          info.hidden = !txt;
          if (txt) { info.style.opacity = '0'; void info.offsetWidth; info.style.opacity = ''; }
        };
        if (info.textContent && !info.hidden) {
          info.style.opacity = '0';
          this._npFadeT = setTimeout(function () { this._npFadeT = null; swap(); }.bind(this), 300);
        } else swap();
      }
    },
    // 一行信息：标题（超过30字符则取前27字符加“...”）+ 采样率 / 位深 / 编码 / 码率
    _setNpInfo(tr, parts) {
      try {
        var raw = String((tr && tr.title) || '').trim().replace(/^未知$/, '');
        var title = raw || String((tr && (tr.path || tr.absolutePath)) || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
        var full = title;
        var chars = Array.from(title);
        if (chars.length > 30) title = chars.slice(0, 27).join('') + '...';
        // 采样率 / 位深 / 编码 / 码率
        var segs = [];
        var sr = parts ? parseInt(parts.samplerate, 10) : 0;
        if (sr > 0) segs.push((Math.round(sr / 100) / 10) + ' kHz');
        var bps = parts ? parseInt(parts.bitspersample, 10) : 0;
        if (bps > 0) segs.push(bps + ' bit');
        if (parts && parts.codec) segs.push(/monkey/i.test(parts.codec) ? 'APE' : parts.codec);
        if (parts && parseInt(parts.bitrate, 10) > 0) segs.push(parseInt(parts.bitrate, 10) + ' kbps');
        var tail = segs.join(' / ');
        this._npInfoText = [title, tail].filter(Boolean).join(' / ');
        // 悬停提示：完整文件路径（含文件名）；CUE 分轨注明分轨号；取不到路径时退回“标题 / 格式信息”
        var rawPath = String((tr && (tr.absolutePath || tr.path)) || '');
        var fullPath = rawPath.replace(/^file:\/{2,3}(?=[A-Za-z]:|\/)/i, '').replace(/^file:\/\//i, '\\\\');
        var subM = /\|subsong:(\d+)/i.exec(fullPath);
        fullPath = fullPath.replace(/\|subsong:\d+/i, '');
        try { if (/%[0-9A-F]{2}/i.test(fullPath)) fullPath = decodeURIComponent(fullPath); } catch (eU) {}
        if (/^[A-Za-z]:[\\\/]|^\\\\/.test(fullPath)) fullPath = fullPath.replace(/\//g, '\\');
        this._npInfoFull = fullPath ? (fullPath + (subM ? ' (#' + subM[1] + ')' : '')) : [full, tail].filter(Boolean).join(' / ');
      } catch (e) { this._npInfoText = ''; this._npInfoFull = ''; }
      this._updateNavHeader();
    },
    async refreshTrack() {
      try {
        const st = await invoke('playback.getState');
        this.playing = st.state === 'playing';
        this._pbState = st.state;
        this.updatePlayBtn();
        this.updateCdState(st.state);
        this._updateNavHeader();
        const tr = trackFromRes(await invoke('playback.getCurrentTrack'));
        if (tr && (tr.title || tr.path || tr.absolutePath)) {
          this.curTrack = tr;
          this._bgTrackToken = (this._bgTrackToken || 0) + 1;
          this._artistBgPick = null;
          await this.showTrack(tr);
          await this.refreshCover();
          this.refreshCl1Disc();
          this.updateTopbarTrack(tr);
        } else {
          $('#trackTitle').textContent = T('未播放');
          $('#trackArtist').textContent = '-';
          $('#trackAlbum').textContent = '';
          $('#trackMeta').innerHTML = '';
          if ($('#trackRating')) $('#trackRating').innerHTML = '';
          if ($('#minimalTitle')) $('#minimalTitle').textContent = T('未播放');
          if ($('#minimalArtist')) $('#minimalArtist').textContent = '-';
          if ($('#minimalAlbum')) $('#minimalAlbum').textContent = '';
          if ($('#cd-title')) { $('#cd-title').textContent = T('未播放'); $('#cd-title').style.display = ''; }
          if ($('#cd-artist')) { $('#cd-artist').textContent = ''; $('#cd-artist').style.display = 'none'; }
          if ($('#cd-album')) { $('#cd-album').textContent = ''; $('#cd-album').style.display = 'none'; }
          if ($('#cd-meta')) $('#cd-meta').innerHTML = '';
          if ($('#cd-rating')) $('#cd-rating').innerHTML = '';
          if ($('#trackYear')) { $('#trackYear').textContent = ''; $('#trackYear').style.display = 'none'; }
          if ($('#cd-year')) { $('#cd-year').textContent = ''; $('#cd-year').style.display = 'none'; }
          if ($('#cd-codec-badge')) { $('#cd-codec-badge').className = ''; $('#cd-codec-badge').innerHTML = ''; }
          if ($('#track-codec-badge')) { $('#track-codec-badge').className = ''; $('#track-codec-badge').innerHTML = ''; } if ($('#lyr-codec-badge')) { $('#lyr-codec-badge').className = ''; $('#lyr-codec-badge').innerHTML = ''; } if ($('#joy-codec-badge')) { $('#joy-codec-badge').className = ''; $('#joy-codec-badge').innerHTML = ''; }
          this._lastLevelInfo = { level: '', label: '', codec: '' };
          if ($('#albumCover')) { $('#albumCover').classList.remove('show'); $('#albumCover').src = ''; $('#albumCover').onerror = null; }
          if ($('#cb-cover-img')) { $('#cb-cover-img').classList.remove('show'); $('#cb-cover-img').src = ''; $('#cb-cover-img').onerror = null; }
          this._coverUrl = null;
          this.updateTopbarTrack(null);
        }
      } catch (e) {}
    },
    _decodeXmlEntities(s) {
      if (!s) return s;
      return String(s)
        .replace(/&#13;&#10;|&#10;&#13;/g, '\r\n')
        .replace(/&#13;/g, '\r')
        .replace(/&#10;/g, '\n')
        .replace(/&#9;/g, '\t')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
    },
    async _readSacdXml(base) {
      if (!base) return null;
      this._sacdXmlCache = this._sacdXmlCache || new Map();
      var key = String(base).replace(/[\\/]+/g, '/');
      if (this._sacdXmlCache.has(key)) return this._sacdXmlCache.get(key);
      var self = this;
      var p = (async function() {
        try {
          var xmlPath = String(base).replace(/\.[^.]+$/, '') + '.xml';
          var exist = await invoke('file.exists', { path: xmlPath }).catch(function() { return null; });
          if (!exist || !exist.exists) return null;
          var xmlRes = await invoke('file.read', { path: xmlPath }).catch(function() { return null; });
          if (xmlRes && xmlRes.content) {
            var doc = new DOMParser().parseFromString(xmlRes.content, 'text/xml');
            return doc.querySelector('parsererror') ? null : doc;
          }
          return null;
        } catch (e) { return null; }
      })();
      this._sacdXmlCache.set(key, p);
      p.then(function(doc) {
        if (!doc) self._sacdXmlCache.delete(key);
      }).catch(function() { self._sacdXmlCache.delete(key); });
      return p;
    },
    _isoMeta: {
      _loaded: false, _loadPromise: null,
      _disk: new Map(),
      _session: new Map(),
      _mtimes: new Map(),
      _rawQueue: [], _rawActive: 0,
      _saveTimer: null, _cachePath: null,
      _key(base, sub) { return String(base) + '|' + String(sub == null ? 0 : sub); },
      _baseOf(t) { return String(t.absolutePath || t.path || '').replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, ''); },
      _isIso(t) { return /\.iso(\||$)/i.test(String(t.absolutePath || t.path || '').replace(/^file:\/{1,3}/i, '')); },
      _subOf(t) {
        var m = /subsong:(\d+)/i.exec(String(t.absolutePath || t.path || ''));
        var s = m ? parseInt(m[1], 10) : NaN;
        if (isNaN(s) && t.subsong != null) s = parseInt(t.subsong, 10);
        return isNaN(s) ? 0 : s;
      },
      async _ensureLoaded() {
        if (this._loadPromise) return this._loadPromise;
        var self = this;
        this._loadPromise = (async function() {
          try {
            var pr = await invoke('misc.getProfilePath').catch(function() { return null; });
            var prof = (pr && (pr.path || pr.value || pr.profilePath)) || '';
            if (prof) self._cachePath = String(prof).replace(/[\\/]+$/, '') + '\\wsh-data\\iso-meta-cache.json';
          } catch (e) {}
          if (self._cachePath) {
            try {
              var r = await invoke('file.read', { path: self._cachePath }).catch(function() { return null; });
              if (r && r.content) {
                var obj = JSON.parse(r.content);
                Object.keys(obj || {}).forEach(function(k) { self._disk.set(k, obj[k]); });
              }
            } catch (e) {  }
          }
          self._loaded = true;
        })();
        return this._loadPromise;
      },
      _persist() {
        if (this._saveTimer || !this._cachePath) return;
        var self = this;
        this._saveTimer = setTimeout(function() {
          self._saveTimer = null;
          var obj = {};
          self._disk.forEach(function(v, k) { obj[k] = v; });
          invoke('file.write', { path: self._cachePath, content: JSON.stringify(obj), atomic: true })
            .catch(function() {});
        }, 500);
      },
      async _mtime(base) {
        if (this._mtimes.has(base)) return this._mtimes.get(base);
        var r = await invoke('file.getInfo', { path: base }).catch(function() { return null; });
        var mt = (r && r.exists && typeof r.modified === 'number') ? r.modified : -1;
        this._mtimes.set(base, mt);
        return mt;
      },
      rawCall(path) {
        var self = this;
        return new Promise(function(resolve) {
          self._rawQueue.push({ path: path, resolve: resolve });
          self._pump();
        });
      },
      _pump() {
        var self = this;
        while (this._rawActive < 2 && this._rawQueue.length) {
          var job = this._rawQueue.shift();
          this._rawActive++;
          invoke('metadata.readRaw', { path: job.path })
            .catch(function() { return null; })
            .then(function(r) { job.resolve(r); })
            .then(function() { self._rawActive--; self._pump(); });
        }
      },
      _normTn(s) { return String(s || '').trim().replace(/^0+(?=\d)/, ''); },
      _mv(el) { return el ? (el.getAttribute('value') || el.getAttribute('content') || el.textContent || '') : ''; },
      matchXml(doc, t) {
        if (!doc) return null;
        var subSong = this._subOf(t);
        var trackEls = doc.querySelectorAll('track');
        var m = { title: '', artist: '', album: '', date: '', trackNumber: '', _exact: false };
        var _isGen = (!!doc.documentElement && doc.documentElement.getAttribute('generated') === 'fprism-wui')
          || (!!doc.documentElement && String(doc.documentElement.nodeName).toLowerCase() === 'sacd' && !doc.querySelector('store'));
        if (_isGen) {
          var refs = [];
          if (subSong >= 0) refs.push(String(subSong));
          if (t.subsong != null && String(t.subsong).trim() !== '') refs.push(String(t.subsong).trim());
          for (var i = 0; i < trackEls.length; i++) {
            var ge = trackEls[i], gid = (ge.getAttribute && ge.getAttribute('id')) || '';
            for (var j = 0; j < refs.length; j++) {
              if (gid && String(gid).trim() === refs[j]) {
                m.title = this._mv(ge.querySelector('meta[name="TITLE"]'));
                m.artist = this._mv(ge.querySelector('meta[name="ARTIST"]'));
                m.album = this._mv(ge.querySelector('meta[name="ALBUM"]'));
                m.date = this._mv(ge.querySelector('meta[name="DATE"]'));
                m.trackNumber = this._normTn(this._mv(ge.querySelector('meta[name="TRACKNUMBER"]')));
                m._exact = true;
                return m;
              }
            }
          }
          return null;
        }
        var fallback = null;
        for (var i2 = 0; i2 < trackEls.length; i2++) {
          var el = trackEls[i2];
          var tId = (el.getAttribute && el.getAttribute('id')) || '';
          var tTn = this._normTn(this._mv(el.querySelector('meta[name="TRACKNUMBER"]')));
          if (subSong >= 0 && ((tId && String(subSong) === tId) || (tTn && String(subSong) === tTn))) {
            m.title = this._mv(el.querySelector('meta[name="TITLE"]'));
            m.artist = this._mv(el.querySelector('meta[name="ARTIST"]'));
            m.album = this._mv(el.querySelector('meta[name="ALBUM"]'));
            m.date = this._mv(el.querySelector('meta[name="DATE"]'));
            m.trackNumber = tTn;
            m._exact = true;
            return m;
          }
          if (!fallback) {
            var tEl = el.querySelector('meta[name="TITLE"]');
            if (tEl) fallback = el;
          }
        }
        if (fallback) {
          m.title = this._mv(fallback.querySelector('meta[name="TITLE"]'));
          m.artist = this._mv(fallback.querySelector('meta[name="ARTIST"]'));
          m.album = this._mv(fallback.querySelector('meta[name="ALBUM"]'));
          m.date = this._mv(fallback.querySelector('meta[name="DATE"]'));
          m.trackNumber = this._normTn(this._mv(fallback.querySelector('meta[name="TRACKNUMBER"]')));
          return m;
        }
        return null;
      },
      applyMeta(t, m) {
        if (!m) return false;
        var ok = false;
        if (m.title) { t.title = m.title; ok = true; }
        if (m.artist) { t.artist = m.artist; if (!t.albumArtist) t.albumArtist = m.artist; ok = true; }
        if (m.album) { t.album = m.album; ok = true; }
        if (m.date) { t.date = m.date; ok = true; }
        if (m.trackNumber) { t.trackNumber = m.trackNumber; ok = true; }
        return ok;
      },
      peek(t) {
        var k = this._key(this._baseOf(t), this._subOf(t));
        if (this._session.has(k)) return { hit: true, m: this._session.get(k) };
        var d = this._disk.get(k);
        if (d) return { hit: true, m: d.m };
        return { hit: false };
      },
      async fastResolve(t) {
        if (!this._isIso(t)) return { m: null };
        await this._ensureLoaded();
        var base = this._baseOf(t), sub = this._subOf(t), k = this._key(base, sub);
        if (this._session.has(k)) return { m: this._session.get(k) };
        var mt = await this._mtime(base);
        var d = this._disk.get(k);
        if (d && (d.mtime === mt || mt < 0)) return { m: d.m || null };
        var doc = null;
        try { doc = await App._readSacdXml(base); } catch (e) {}
        var m = doc ? this.matchXml(doc, t) : null;
        if (m) {
          this._disk.set(k, { m: { title: m.title, artist: m.artist, album: m.album, date: m.date, trackNumber: m.trackNumber, _exact: !!m._exact }, mtime: mt });
          this._persist();
          this._session.set(k, m);
          return { m: m };
        }
        return { pending: true };
      },
      _badDirs: null, _genQueued: null,
      _dirOf(base) {
        return String(base).replace(/[\\/][^\\/]+$/, '');
      },
      _dirIsBad(base) {
        var dir = this._dirOf(base).toLowerCase();
        if (!dir) return false;
        if (this._badDirs === null) {
          this._badDirs = new Set();
          try {
            var self = this;
            var arr = JSON.parse(localStorage.getItem('fb2k_iso_genxml_baddirs') || '[]');
            (Array.isArray(arr) ? arr : []).forEach(function(v) { self._badDirs.add(String(v).toLowerCase()); });
          } catch (e) {}
        }
        return this._badDirs.has(dir);
      },
      _markDirBad(base, why) {
        var dir = this._dirOf(base).toLowerCase();
        if (!dir) return;
        this._dirIsBad(base);
        this._badDirs.add(dir);
        try {
          var arr = JSON.parse(localStorage.getItem('fb2k_iso_genxml_baddirs') || '[]');
          if (arr.indexOf(dir) < 0) { arr.push(dir); localStorage.setItem('fb2k_iso_genxml_baddirs', JSON.stringify(arr)); }
        } catch (e) {}
      },
      _sacdXmlCacheDelete(base) {
        try {
          var c = App._sacdXmlCache;
          if (c && c.has) c.delete(String(base).replace(/[\\/]+/g, '/'));
        } catch (e) {}
      },
      maybeGenXml(t, m) {
        try {
          if (!App.isoGenXml || !m || !m._exact || !m.title) return;
          var base = this._baseOf(t), sub = this._subOf(t);
          var gk = this._key(base, sub);
          if (!this._genQueued) this._genQueued = new Set();
          if (this._genQueued.has(gk)) return;
          this._genQueued.add(gk);
          var self = this;
          var run = function() { self._genXml(base, sub, m).catch(function() {}); };
          if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 5000 });
          else setTimeout(run, 800);
        } catch (e) {}
      },
      _xmlTrackBlock(m, id, tn) {
        var enc = function(v) {
          return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
            .replace(/\r\n/g, '&#13;&#10;').replace(/\n/g, '&#13;&#10;').replace(/\r/g, '&#13;');
        };
        return '  <track id="' + enc(id) + '">\n'
          + '    <meta name="TITLE" value="' + enc(m.title) + '"/>\n'
          + '    <meta name="ARTIST" value="' + enc(m.artist) + '"/>\n'
          + '    <meta name="ALBUM" value="' + enc(m.album) + '"/>\n'
          + '    <meta name="TRACKNUMBER" value="' + enc(tn) + '"/>\n'
          + '  </track>\n';
      },
      async _genXml(base, sub, m) {
        var xmlPath = base.replace(/\.[^.]+$/, '') + '.xml';
        if (this._dirIsBad(base)) return;
        var tn = String(m.trackNumber || '').trim();
        if (!tn || tn === '?') tn = sub > 0 ? String(sub + 1) : '1';
        var id = sub > 0 ? String(sub) : '1';
        var ex = await invoke('file.exists', { path: xmlPath }).catch(function() { return null; });
        if (!ex) {
          return;
        }
        var ok = false, why = '';
        if (ex.exists) {
          var r2 = await invoke('file.read', { path: xmlPath }).catch(function() { return null; });
          var xml = r2 && r2.content ? String(r2.content) : '';
          if (!/generated="fprism-wui"/.test(xml)) return;
          var idRe = new RegExp('<track\\s+id="' + id + '"');
          if (idRe.test(xml)) return;
          var block = this._xmlTrackBlock(m, id, tn);
          var lastClose = xml.lastIndexOf('</');
          var outXml = lastClose > 0 ? xml.slice(0, lastClose) + block + xml.slice(lastClose) : xml + '\n' + block;
          var w2 = await invoke('file.write', { path: xmlPath, content: outXml, atomic: true }).catch(function(e) {
            return { success: false, error: (e && e.message) || String(e) };
          });
          ok = !!(w2 && (w2.success || w2.ok));
          if (!ok) why = (w2 && w2.error) || '追加写入失败';
        } else {
          var outXml2 = '<?xml version="1.0" encoding="UTF-8"?>\n<SACD generated="fprism-wui">\n'
            + this._xmlTrackBlock(m, id, tn)
            + '</SACD>\n';
          var w = await invoke('file.write', { path: xmlPath, content: outXml2, atomic: true }).catch(function(e) {
            return { success: false, error: (e && e.message) || String(e) };
          });
          ok = !!(w && (w.success || w.ok));
          if (!ok) why = (w && (w.error || w.code)) || '新建写入失败';
        }
        if (ok) {
          this._sacdXmlCacheDelete(base);
        } else {
          this._markDirBad(base, why);
        }
      },
      _mFromRaw(rr) {
        if (!(rr && rr.success && rr.tags)) return null;
        var tg = rr.tags;
        var gv = function(kk) { var v = tg[kk]; return v == null ? '' : (Array.isArray(v) ? String(v[0] || '') : String(v)); };
        var m = { title: gv('TITLE') || gv('title'), artist: gv('ARTIST') || gv('artist'), album: gv('ALBUM') || gv('album'),
                  date: gv('DATE') || gv('date'), trackNumber: gv('TRACKNUMBER') || gv('tracknumber'), _exact: true };
        return (m.title || m.artist || m.album) ? m : null;
      },
      async resolveTrack(t) {
        if (!this._isIso(t)) return null;
        await this._ensureLoaded();
        var base = this._baseOf(t), sub = this._subOf(t), k = this._key(base, sub);
        if (this._session.has(k)) return this._session.get(k);
        var mt = await this._mtime(base);
        var d = this._disk.get(k);
        if (d && (d.mtime === mt || mt < 0)) return d.m || null;
        var m = null;
        var doc = null;
        try { doc = await App._readSacdXml(base); } catch (e) {}
        if (doc) m = this.matchXml(doc, t);
        if (!m) {
          var abs = String(t.absolutePath || t.path || '').replace(/^file:\/{1,3}/i, '');
          var rawP = /\|subsong:/i.test(abs) ? abs : (sub > 0 ? base + '|subsong:' + sub : base);
          if (/\.iso(\||$)/i.test(rawP)) {
            m = this._mFromRaw(await this.rawCall(rawP));
            if (m) this.maybeGenXml(t, m);
          }
        }
        if (m) {
          this._disk.set(k, { m: { title: m.title, artist: m.artist, album: m.album, date: m.date, trackNumber: m.trackNumber, _exact: !!m._exact }, mtime: mt });
          this._persist();
        }
        this._session.set(k, m || null);
        return m;
      },
      async resolveBase(base, tracks) {
        await this._ensureLoaded();
        var mt = await this._mtime(base);
        var doc = null, xmlTried = false, changed = false;
        for (var i = 0; i < tracks.length; i++) {
          var t = tracks[i], sub = this._subOf(t), k = this._key(base, sub);
          if (this._session.has(k)) continue;
          var d = this._disk.get(k);
          if (d && (d.mtime === mt || mt < 0)) { this._session.set(k, d.m || null); continue; }
          if (!xmlTried) { try { doc = await App._readSacdXml(base); } catch (e) {} xmlTried = true; }
          var m = doc ? this.matchXml(doc, t) : null;
          if (!m) {
            var rawP = sub > 0 ? base + '|subsong:' + sub : base;
            m = this._mFromRaw(await this.rawCall(rawP));
            if (m) this.maybeGenXml(t, m);
          }
          if (m) {
            this._disk.set(k, { m: { title: m.title, artist: m.artist, album: m.album, date: m.date, trackNumber: m.trackNumber, _exact: !!m._exact }, mtime: mt });
            changed = true;
          }
          this._session.set(k, m || null);
        }
        if (changed) this._persist();
        return changed;
      },
    },
    async _fetchSacdXmlMetadata(onLate) {
      try {
        const track = trackFromRes(await invoke('playback.getCurrentTrack'));
        if (!track || !track.path) return null;
        if (App._isoMeta._isIso(track)) {
          var _mapM = function(_x) {
            return { title: _x.title, artist: _x.artist, album: _x.album, year: _x.date, _exact: !!_x._exact };
          };
          var _fast = await App._isoMeta.fastResolve(track);
          if (_fast && _fast.m && (_fast.m.title || _fast.m.artist || _fast.m.album)) return _mapM(_fast.m);
          if (_fast && _fast.pending && typeof onLate === 'function') {
            App._isoMeta.resolveTrack(track).then(function(_mm) {
              if (_mm && (_mm.title || _mm.artist || _mm.album)) onLate(_mapM(_mm));
            }).catch(function() {});
          }
          return null;
        }
        var rawPath = String(track.path).replace(/^file:\/{1,3}/i, '');
        if (!/\.iso(\||$)/i.test(rawPath)) return null;

        var basePath = rawPath.replace(/\|.*$/, '');
        var doc = await this._readSacdXml(basePath);
        var xmlOK = false;
        if (doc && !doc.querySelector('parsererror')) {
          xmlOK = true;

              var normText = function(s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase(); };
              var normTrackNum = function(s) { return String(s || '').trim().replace(/^0+(?=\d)/, ''); };
              var metaVal = function(metaEl) {
                if (!metaEl) return '';
                return metaEl.getAttribute('value') || metaEl.getAttribute('content') || metaEl.textContent || '';
              };
              var pick = function(el, exact) {
                var m = {
                  title: this._decodeXmlEntities(metaVal(el.querySelector('meta[name="TITLE"]'))),
                  artist: this._decodeXmlEntities(metaVal(el.querySelector('meta[name="ARTIST"]'))),
                  album: this._decodeXmlEntities(metaVal(el.querySelector('meta[name="ALBUM"]'))),
                  year: this._decodeXmlEntities(metaVal(el.querySelector('meta[name="DATE"]'))) || this._decodeXmlEntities(metaVal(el.querySelector('meta[name="RELEASEYEAR"]')))
                };
                if (exact) m._exact = true;
                return m;
              }.bind(this);

              var subSong = -1;
              var _subSrc = String(track.handle || '') + '|' + String(track.path || '') + '|' + String(track.fullPath || '') + '|' + String(track.id || '') + '|' + String(track.absolutePath || '');
              var subMatch = /subsong:(\d+)/i.exec(_subSrc);
              if (subMatch) subSong = parseInt(subMatch[1], 10);
              if (subSong < 0 && track.subsong != null) subSong = parseInt(track.subsong, 10);
              if (isNaN(subSong)) subSong = -1;
              var numRefs = [];
              if (subSong >= 0) numRefs.push(String(subSong));
              ['tracknumber','trackNumber','track_index','trackIndex','subsong','subsongIndex','track','index'].forEach(function(k) {
                if (track && track[k] != null && String(track[k]).trim() !== '') numRefs.push(String(track[k]).trim());
              });
              try {
                var tn = await invoke('titleformat.eval', { pattern: '%tracknumber%', path: track.path });
                var tv = tn && tn.result != null ? String(tn.result).trim() : '';
                if (tv !== '' && tv !== '?') numRefs.push(tv);
              } catch (e) {}

              var trackEls = doc.querySelectorAll('track');
              var tTitle = normText(track.title);
              var fallback = null;
              for (var i = 0; i < trackEls.length; i++) {
                var el = trackEls[i];
                var tId = (el.getAttribute && el.getAttribute('id')) || '';
                var tTn = normTrackNum(metaVal(el.querySelector('meta[name="TRACKNUMBER"]')));
                var mTitle = normText(this._decodeXmlEntities(metaVal(el.querySelector('meta[name="TITLE"]'))));
                for (var j = 0; j < numRefs.length; j++) {
                  var ref = numRefs[j];
                  if (tId && ref === tId) return pick(el, true);
                  if (tTn && ref === tTn) return pick(el, true);
                }
                if (tTitle && mTitle && mTitle === tTitle) return pick(el, false);
                if (tTitle && mTitle && tTitle.length >= 3 && (mTitle.indexOf(tTitle) >= 0 || tTitle.indexOf(mTitle) >= 0)) return pick(el, false);
                if (!fallback && mTitle) fallback = pick(el);
              }
              if (subSong >= 0) {
                var cur = String(subSong), low = String(subSong - 1), high = String(subSong + 1);
                for (var k = 0; k < trackEls.length; k++) {
                  var ck = trackEls[k];
                  var kid = (ck.getAttribute && ck.getAttribute('id')) || '';
                  var ktn = normTrackNum(metaVal(ck.querySelector('meta[name="TRACKNUMBER"]')));
                  if ((kid && (kid === cur || kid === low || kid === high)) || (ktn && (ktn === cur || ktn === low || ktn === high))) return pick(ck);
                }
              }
              if (fallback) return fallback;
            }
        void xmlOK;

        var _isoFull = String(track.handle || track.fullPath || track.id || track.path || '').replace(/^file:\/{1,3}/i, '');
        var _rdPath = _isoFull;
        if (!/\|subsong:/i.test(_rdPath) && track.subsong != null && track.subsong > 0) {
          _rdPath = _rdPath.replace(/\|.*$/, '') + '|subsong:' + track.subsong;
        }
        if (/\.iso(\||$)/i.test(_rdPath)) {
          try {
            var rawRes = await invoke('metadata.readRaw', { path: _rdPath }).catch(function() { return null; });
            if (rawRes && rawRes.success && rawRes.tags) {
              var t = rawRes.tags;
              var pickTag = function(k) {
                var v = t[k];
                if (v == null) return '';
                if (Array.isArray(v)) return String(v[0] || '');
                return String(v);
              };
              var rdTitle = pickTag('TITLE') || pickTag('title');
              var rdArtist = pickTag('ARTIST') || pickTag('artist');
              var rdAlbum = pickTag('ALBUM') || pickTag('album');
              var rdDate = pickTag('DATE') || pickTag('date') || pickTag('RELEASEYEAR') || pickTag('YEAR');
              if (rdTitle || rdArtist || rdAlbum) {
                return { title: rdTitle, artist: rdArtist, album: rdAlbum, year: rdDate, _exact: true };
              }
            }
          } catch (e) {}
        }

        return null;
      } catch (e) { return null; }
    },
    _renderNpTextLines(tr, year) {
      var tTitleRaw = ((tr.title || '').trim() || '').replace(/^未知$/, '');
      var dispTitle = tTitleRaw || String(tr.path || tr.absolutePath || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || '未知';
      $('#trackTitle').textContent = dispTitle;
      $('#trackArtist').textContent = tr.artist || '未知艺术家';
      $('#trackAlbum').textContent = tr.album ? `《${tr.album}》` : '';
      if ($('#minimalTitle')) $('#minimalTitle').textContent = dispTitle;
      if ($('#minimalArtist')) $('#minimalArtist').textContent = tr.artist || '未知艺术家';
      if ($('#minimalAlbum')) $('#minimalAlbum').textContent = tr.album ? `《${tr.album}》` : '';
      if ($('#cd-title')) {
        $('#cd-title').textContent = dispTitle;
        $('#cd-title').style.display = dispTitle ? '' : 'none';
      }
      if ($('#cd-artist')) {
        $('#cd-artist').textContent = tr.artist || '';
        $('#cd-artist').style.display = tr.artist ? '' : 'none';
      }
      if ($('#cd-album')) {
        $('#cd-album').textContent = tr.album ? `《${tr.album}》` : '';
        $('#cd-album').style.display = tr.album ? '' : 'none';
      }
      var trackYear = $('#trackYear');
      if (trackYear) {
        trackYear.textContent = year;
        trackYear.style.display = year ? '' : 'none';
      }
      if ($('#cd-year')) {
        $('#cd-year').textContent = year;
        $('#cd-year').style.display = year ? '' : 'none';
      }
    },
    _codecIconPath(level, codec) {
      if (!level) return '';
      var f = '';
      if (level === 'dsd') f = 'codec_dsd.png';
      else if (level === 'dts') f = 'codec_dts.png';
      else if (level === 'hires') f = 'codec_hires_new.png';
      else if (level === 'hq') f = 'codec_hires_old.png';
      else if (level === 'cd') f = 'codec_CD.png';
      else if (level === 'lossy') {
        var c = String(codec || '').toLowerCase();
        if (c.indexOf('mp3') >= 0) f = 'codec_MP3.png';
        else if (c.indexOf('aac') >= 0) f = 'codec_AAC.png';
        else if (c.indexOf('opus') >= 0) f = 'codec_opus.png';
        else if (c.indexOf('wma') >= 0) f = 'codec_wma.png';
        else if (c.indexOf('ogg') >= 0 || c.indexOf('vorbis') >= 0) f = 'codec_ogg.png';
      }
      return f ? 'codec_icon/' + f : '';
    },
    _renderCodecBadge(el, level, label, codec, baseClass) {
      if (!el) return;
      var lvlCls = level ? 'level-' + level : '';
      var textCls = baseClass ? (baseClass + (lvlCls ? ' ' + lvlCls : '')) : lvlCls;
      var icon = this.codecIcon ? this._codecIconPath(level, codec) : '';
      if (!icon) {
        el.className = textCls;
        el.textContent = label || '';
        return;
      }
      el.className = textCls ? textCls + ' badge-icon' : 'badge-icon';
      el.innerHTML = '<img class="codec-icon" src="' + icon + '" alt="' +
        String(label || '').replace(/"/g, '&quot;') + '" draggable="false">';
      var img = el.firstElementChild;
      if (img) img.onerror = function () {
        el.className = textCls;
        el.textContent = label || '';
      };
    },
    _refreshCodecBadges() {
      var info = this._lastLevelInfo || { level: '', label: '', codec: '' };
      this._renderCodecBadge($('#cd-codec-badge'), info.level, info.label, info.codec, '');
      this._renderCodecBadge($('#track-codec-badge'), info.level, info.label, info.codec, '');
      this._renderCodecBadge($('#joy-codec-badge'), info.level, info.label, info.codec, '');
      var _lcb = $('#lyr-codec-badge');
      if (!_lcb) { var _cv = $('#cover-art'); if (_cv && _cv.parentNode) { _lcb = document.createElement('span'); _lcb.id = 'lyr-codec-badge'; _cv.parentNode.insertBefore(_lcb, _cv); } }
      this._renderCodecBadge(_lcb, info.level, info.label, info.codec, '');
    },
    _judgeAudioLevel(t) {
      if (!t) return null;
      var _c = t.channels != null ? parseInt(t.channels, 10) : NaN;
      var _sr = t.sampleRate != null ? parseInt(t.sampleRate, 10) : NaN;
      var _bps = t.bitsPerSample != null ? parseInt(t.bitsPerSample, 10) : NaN;
      var _codec = String(t.codec || t.encoding || '').trim().toLowerCase();
      if (isNaN(_c)) {
        var cl = String(t.channels || '').toLowerCase();
        if (cl.includes('立体声') || cl.includes('stereo')) _c = 2;
        else if (cl.includes('单声道') || cl.includes('mono')) _c = 1;
        else if (cl.includes('5.1')) _c = 6;
        else _c = 0;
      }
      if (isNaN(_sr)) _sr = 0;
      if (isNaN(_bps)) _bps = 0;
      if (_bps === 1 || /(?:^|[^a-z])(?:dsd|dst)/i.test(_codec)) return { level: 'dsd', label: 'DSD' };
      if (_c > 2) return { level: 'dts', label: 'DTS' };
      // 位深来自 %bitspersample%（metadb），不用 $info()，避免逐行读盘
      if (_bps >= 24 && _sr >= 48000) return { level: 'hires', label: 'Hi-Res' };
      if (_bps > 16 || _sr > 44100) return { level: 'hq', label: 'HQ' };
      if (_bps === 16 && _sr === 44100) return { level: 'cd', label: 'CD' };
      if (!_bps) {
        // metadb 里没有位深时，退回「无损 + 采样率」判断
        var _lossless = ['flac', 'alac', 'wav', 'aiff', 'ape', 'wv', 'tta', 'tak', 'dsf', 'dff'].indexOf(_codec) >= 0;
        if (_lossless) {
          if (_sr >= 48000) return { level: 'hires', label: 'Hi-Res' };
          if (_sr === 44100) return { level: 'cd', label: 'CD' };
          if (_sr > 0) return { level: 'hq', label: 'HQ' };
        }
      }
      if (['aac', 'mp3', 'ogg', 'vorbis', 'opus', 'wma'].indexOf(_codec) >= 0) return { level: 'lossy', label: _codec.toUpperCase() };
      return null;
    },
    async showTrack(tr) {
      var evalPath = tr.path || tr.absolutePath || '';
      this._curArtKey = String(evalPath || '').split('|')[0];
      var _subEp = tr.subsong != null ? parseInt(tr.subsong, 10) : NaN;
      if (isNaN(_subEp)) {
        var _smEp = /\|subsong:(\d+)/i.exec(String(tr.handle || tr.fullPath || tr.id || ''));
        if (_smEp) _subEp = parseInt(_smEp[1], 10);
      }
      if (/\|subsong:/i.test(evalPath)) {
      } else if (evalPath && !isNaN(_subEp) && _subEp > 0) {
        evalPath = evalPath.replace(/\|.*$/, '') + '|subsong:' + _subEp;
      }
      var parts = { channels: '', samplerate: '', bitspersample: '', codec: '', codecprofile: '', bitrate: '', filesize: '' };
      if (tr.channels != null) parts.channels = String(tr.channels);
      if (tr.sampleRate != null) parts.samplerate = String(Math.round(tr.sampleRate));
      if (tr.bitsPerSample != null && tr.bitsPerSample > 0) parts.bitspersample = String(tr.bitsPerSample);
      if (tr.codec) parts.codec = tr.codec;
      if (tr.codecProfile) parts.codecprofile = tr.codecProfile;
      if (tr.bitrate != null) parts.bitrate = String(Math.round(tr.bitrate));

      var tasks = [];
      if (evalPath) {
        tasks.push(invoke('titleformat.eval', { path: evalPath, pattern: '%filesize_natural%' }).then(r => { parts.filesize = (r && r.result) || ''; }).catch(() => {}));
      }
      tasks.push(invoke('audio.getStreamInfo').then(r => {
        if (r) {
          if (r.channels != null) parts.channels = String(r.channels);
          if (r.sampleRate != null) parts.samplerate = String(Math.round(r.sampleRate));
          if (r.bitsPerSample != null && r.bitsPerSample > 0) parts.bitspersample = String(r.bitsPerSample);
          if (r.codec) parts.codec = r.codec;
          if (r.codecProfile) parts.codecprofile = r.codecProfile;
          if (r.bitrate != null) parts.bitrate = String(Math.round(r.bitrate));
        }
      }).catch(() => {}));
      if (evalPath) {
        tasks.push(invoke('titleformat.eval', { path: evalPath, pattern: '[%channels%]|[%samplerate%]|[$if2(%bitspersample%,$info(bitspersample))]|[%codec%[（%codec_profile%）]]|[%bitrate%]' }).then(r => {
          if (r && r.result) {
            var s = r.result.split('|');
            if (!parts.channels && s[0]) parts.channels = s[0];
            if (!parts.samplerate && s[1]) parts.samplerate = s[1];
            if (!parts.bitspersample && s[2] && s[2] !== '0') parts.bitspersample = s[2];
            if (!parts.codec && s[3]) {
              var m = s[3].match(/^(.+?)[（(](.+?)[）)]\)?$/);
              if (m) { parts.codec = m[1]; parts.codecprofile = m[2]; } else { parts.codec = s[3]; }
            }
            if (!parts.bitrate && s[4]) parts.bitrate = s[4];
          }
        }).catch(() => {}));
      }
      if (!parts.bitspersample && /\.cue$/i.test(String(evalPath).replace(/\|.*$/i, ''))) {
        tasks.push(this._resolveCueTrackBitDepth(evalPath).then(function(v) {
          if (v) parts.bitspersample = String(v);
        }).catch(function() {}));
      }
      var year = '';
      if (evalPath) {
        tasks.push(invoke('titleformat.eval', { path: evalPath, pattern: '%date%' }).then(r => {
          var y = r && r.result ? r.result.trim() : '';
          if (y && y !== '?' && y !== '-' && y !== '0') year = y;
        }).catch(() => {}));
      }
      await Promise.all(tasks);

      var ph = $('.cover-placeholder');
      if (ph) ph.textContent = '♫';

      var _rawP = String(tr.path || tr.absolutePath || '').replace(/^file:\/{1,3}/i, '');
      if (/\.iso(\||$)/i.test(_rawP)) {
        try {
          var _xmlMeta = await this._fetchSacdXmlMetadata((_late) => {
            try {
              var _cur = this.curTrack;
              var _same = _cur && (_cur.absolutePath || _cur.path) === (tr.absolutePath || tr.path)
                && String(_cur.subsong == null ? 0 : _cur.subsong) === String(tr.subsong == null ? 0 : tr.subsong);
              if (!_same) return;
              if (_late._exact) {
                if (_late.title) tr.title = _late.title;
                if (_late.artist) tr.artist = _late.artist;
                if (_late.album) tr.album = _late.album;
                if (_late.year) year = _late.year;
              } else if (!(tr.title || '').trim() && _late.title) tr.title = _late.title;
              this._renderNpTextLines(tr, year);
            } catch (e) {}
          });
          if (_xmlMeta && (_xmlMeta.title || _xmlMeta.artist || _xmlMeta.album)) {
            if (_xmlMeta._exact) {
              if (_xmlMeta.title) tr.title = _xmlMeta.title;
              if (_xmlMeta.artist) tr.artist = _xmlMeta.artist;
              if (_xmlMeta.album) tr.album = _xmlMeta.album;
              if (_xmlMeta.year) year = _xmlMeta.year;
            } else if (!(tr.title || '').trim() && _xmlMeta.title) tr.title = _xmlMeta.title;
          }
        } catch (e) {}
      }

      this._renderNpTextLines(tr, year);

      if (!parts.bitspersample && parts.codec && /DSD|DST/i.test(parts.codec)) {
        parts.bitspersample = '1';
      }
      var segs = [];
      if (parts.channels) segs.push(parts.channels + ' CH');
      if (parts.samplerate) segs.push(parts.samplerate + ' Hz');
      var bitseg = '';
      if (parts.bitspersample) bitseg = parts.bitspersample + ' bit';
      if (bitseg) segs.push(bitseg);
      var codecseg = this._codecShort(parts.codec || '');
      if (parts.codecprofile) codecseg += '（' + parts.codecprofile + '）';
      if (codecseg) segs.push(codecseg);
      if (parts.bitrate) segs.push(parts.bitrate + ' kbps');
      if (parts.filesize && !/\|subsong:/.test(evalPath || '')) segs.push(parts.filesize); // CUE 分轨读到的是错值，不显示
      var metaText = segs.join(' / ');
      if ($('#trackMeta')) $('#trackMeta').textContent = metaText;
      if ($('#cd-meta')) $('#cd-meta').textContent = metaText;
      this._setNpInfo(tr, parts);

      this._updateNpRating(tr.absolutePath || tr.path || '');

      var _c = parseInt(parts.channels, 10);
      var _sr = parseInt(parts.samplerate, 10);
      var _bps = parseInt(parts.bitspersample, 10);
      if (isNaN(_c)) {
        var cl = (parts.channels || '').toLowerCase();
        if (cl.includes('立体声') || cl.includes('stereo')) _c = 2;
        else if (cl.includes('单声道') || cl.includes('mono')) _c = 1;
        else if (cl.includes('5.1')) _c = 6;
        else _c = 0;
      }
      if (isNaN(_sr)) _sr = 0;
      if (isNaN(_bps)) _bps = 0;
      var _codec = (parts.codec || '').toLowerCase();
      var _lvl = null, _lbl = '';
      if (_bps === 1 || /(?:^|[^a-z])(?:dsd|dst)/i.test(_codec)) { _lvl = 'dsd'; _lbl = 'DSD'; }
      else if (_c > 2) { _lvl = 'dts'; _lbl = 'DTS'; }
      else if (_sr >= 48000 && _bps >= 24) { _lvl = 'hires'; _lbl = 'Hi-Res'; }
      else if ((_sr > 44100 || _bps > 16) && _bps !== 0) { _lvl = 'hq'; _lbl = 'HQ'; }
      else if (_c === 2 && _sr === 44100 && _bps === 16) { _lvl = 'cd'; _lbl = 'CD'; }
      else if (_codec === 'aac' || _codec === 'mp3' || _codec === 'ogg' || _codec === 'vorbis' || _codec === 'opus' || _codec === 'wma') {
        _lvl = 'lossy'; _lbl = _codec.toUpperCase();
      }
      this._lastLevelInfo = { level: _lvl || '', label: _lbl || '', codec: _codec || '' };
      this._refreshCodecBadges();

    },
    async _resolveCueTrackBitDepth(cuePathWithSubsong) {
      var cuePath = String(cuePathWithSubsong || '').replace(/\|.*$/i, '').replace(/^file:\/{1,3}/i, '');
      try {
        if (!/\.cue$/i.test(cuePath)) return '';
        var bin = await invoke('file.read', { path: cuePath, encoding: 'binary' });
        var b64 = String((bin && bin.content) || '');
        if (!b64) return '';
        while (b64.length % 4) b64 += '=';
        var raw = Uint8Array.from(atob(b64), function(ch) { return ch.charCodeAt(0); });
        var text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); }
        catch (e) { text = new TextDecoder('gbk').decode(raw); }
        var m = /^\s*FILE\s+"([^"]+)"/im.exec(text) || /^\s*FILE\s+(\S+)/im.exec(text);
        if (!m || !m[1]) return '';
        var audioName = String(m[1]).replace(/^file:\/{1,3}/i, '');
        var audioPath = /^[a-zA-Z]:[\\/]/.test(audioName) || /^\\\\/.test(audioName)
          ? audioName
          : String(cuePath).replace(/\\[^\\]*$/, '\\') + audioName;
        var patterns = ['%bitspersample%', '$info(bitspersample)'];
        var v = '';
        for (var attempt = 0; attempt < 3 && !v; attempt++) {
          if (attempt > 0) {
            await new Promise(function(res) { setTimeout(res, attempt === 1 ? 600 : 1800); });
          }
          for (var pi = 0; pi < patterns.length && !v; pi++) {
            try {
              var r = await invoke('titleformat.eval', { path: audioPath, pattern: patterns[pi] });
              var s = r && r.result ? String(r.result).trim() : '';
              if (s && s !== '?' && s !== '0') v = s;
            } catch (e2) {  }
          }
        }
        return v;
      } catch (e) {
        return '';
      }
    },
    _getCurArtCached(type) {
      var key = this._curArtKey || '';
      if (this._artCurCacheKey !== key) { this._artCurCacheKey = key; this._artCurCache = {}; }
      if (this._artCurCache[type]) return this._artCurCache[type];
      var self = this;
      var p = fb.artwork.getCurrent(type).then(function(r) {
        if (!(r && r.available && r.dataUrl && /^data:image\//i.test(r.dataUrl))) {
          delete self._artCurCache[type];
        }
        return r;
      }).catch(function() {
        delete self._artCurCache[type];
        return null;
      });
      this._artCurCache[type] = p;
      return p;
    },
    async refreshCover() {
      // 换歌（上一首 / 下一首 / 点播其他曲目）：配色直接从当前颜色渐变到新封面的颜色，不经过“回到中间状态”
      if (!this._colorReset) {
        var _tms = this._colorFadeMs();
        this._beginColorFade(_tms);
        clearTimeout(this._colorFadeTimer);
        this._colorFadeTimer = setTimeout(() => { this._endColorFade(false); }, _tms + 400);
      }
      const img = $('#albumCover');
      const smImg = $('#cb-cover-img');
      var _myCov = this._coverReqId = (this._coverReqId || 0) + 1;   // 连续换歌（如跳过不存在的文件）时，只让最新一次写入封面
      this._coverUrl = null;
      if (img) { img.classList.remove('show'); img.src = ''; img.onerror = null; }
      if (smImg) { smImg.classList.remove('show'); smImg.src = ''; smImg.onerror = null; }
      try {
        var r = await this._getCurArtCached('front');
        if (_myCov !== this._coverReqId) return;
        if (r && r.available && r.dataUrl && /^data:image\//i.test(r.dataUrl)) {
          this._coverUrl = r.dataUrl;
          if (img) {
            img.onerror = () => { img.classList.remove('show'); };
            img.src = this._coverUrl;
            img.classList.add('show');
          }
          if (smImg) {
            smImg.onerror = () => { smImg.classList.remove('show'); };
            smImg.src = this._coverUrl;
            smImg.classList.add('show');
          }
          this._extractCoverColors(r.dataUrl);
        } else {
          this._coverUrl = null;
          // 这首读不到封面：可能是刚跳过不存在的文件、foobar 还没切到新曲目，稍后对同一首再读一次（每首只重试一次）
          if (this._coverRetryKey !== this._curArtKey) {
            this._coverRetryKey = this._curArtKey;
            setTimeout(() => {
              if (_myCov !== this._coverReqId || this._coverUrl) return;
              try { delete this._artCurCache['front']; delete this._artCurCache['disc']; } catch (e2) {}
              this.refreshCover().then(() => this.refreshCl1Disc()).catch(function() {});
            }, 800);
          }
          if (this._coverAccentHue !== null) {
            this._coverAccentHue = null;
            this._applyAccent();
          }
        }
      } catch (e) {
        this._coverUrl = null;
        if (this._coverAccentHue !== null) {
          this._coverAccentHue = null;
          this._applyAccent();
        }
      }
      this.updateBackground();
    },
    updateCdState(state) {
      const np = $('#view-nowplaying');
      if (!np) return;
      var cd = 'stopped';
      if (state === 'playing') cd = 'playing';
      else if (state === 'paused') cd = 'paused';
      if ((np.dataset.layout === 'classic' || np.dataset.layout === 'joy') && cd !== np.dataset.cdState) {
        document.querySelectorAll('#cl1-disc, #cover-art').forEach(el => {
          el.style.transition = '';
        });
        requestAnimationFrame(() => { np.dataset.cdState = cd; });
      } else {
        np.dataset.cdState = cd;
      }
    },
    async refreshCl1Disc() {
      const disc = $('#cl1-disc-rotation');
      if (!disc) return;
      disc.style.backgroundImage = '';
      disc.style.backgroundSize = '';
      disc.style.backgroundPosition = '';
      removeDiscArcText(disc);
      try {
        var discUrl = null;
        var hasDedicatedDisc = false;
        var r = await this._getCurArtCached('disc');
        if (r && r.available && r.dataUrl && /^data:image\//i.test(r.dataUrl)) {
          discUrl = r.dataUrl;
          hasDedicatedDisc = true;
        }
        discUrl = discUrl || this._coverUrl;
        if (discUrl) {
          disc.style.backgroundImage = 'url(' + discUrl + ')';
          disc.style.backgroundSize = 'cover';
          disc.style.backgroundPosition = 'center';
          if (!hasDedicatedDisc) {
            requestAnimationFrame(() => applyDiscArcText(disc));
          }
        }
        disc.classList.toggle('no-art', !discUrl);     // 没有封面 / 光盘图：山脉布局里改用代码画的彩色 CD
      } catch (e) {}
    },
    _restartCdAnimation() {
      const np = $('#view-nowplaying');
      if (!np || (np.dataset.layout !== 'classic' && np.dataset.layout !== 'immersive' && np.dataset.layout !== 'joy')) return;
      const disc = $('#cl1-disc');
      const cover = $('#cover-art');
      if (disc) disc.style.transition = 'none';
      if (cover) cover.style.transition = 'none';
      np.dataset.cdState = 'stopped';
      void np.offsetHeight;
      if (disc) disc.style.transition = '';
      if (cover) cover.style.transition = '';
      np.dataset.cdState = 'playing';
    },
    _getArtistBgUrl(artist) {
      if (!this._artistBgDirCache) this._artistBgDirCache = {};
      var key = String(artist || '').trim();
      if (!key) return Promise.resolve(null);
      var self = this;
      var exts = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'];
      var dirPromise = Object.prototype.hasOwnProperty.call(this._artistBgDirCache, key)
        ? Promise.resolve(this._artistBgDirCache[key])
        : this._getArtImgDir(key).then(function (dir) { self._artistBgDirCache[key] = dir; return dir; });
      return dirPromise.then(function (dir) {
        if (!dir) return null;
        return fb.file.list(dir).then(function (list) {
          var files = Array.isArray(list) ? list : (list && list.files ? list.files : []);
          var imageFiles = [];
          for (var i = 0; i < files.length; i++) {
            var fn = typeof files[i] === 'string' ? files[i] : (files[i].name || files[i].path || '');
            var lower = String(fn).toLowerCase();
            for (var e2 = 0; e2 < exts.length; e2++) {
              if (lower.endsWith(exts[e2])) { imageFiles.push(dir + fn); break; }
            }
          }
          if (!imageFiles.length) {
            self._downloadArtistImages(key);
            return null;
          }
          var pick = imageFiles[Math.floor(Math.random() * imageFiles.length)];
          return fb.file.read(pick, { encoding: 'binary' }).then(function (bin) {
            if (!bin || !bin.content) return null;
            var lower2 = pick.toLowerCase();
            var mime = 'image/jpeg';
            if (lower2.endsWith('.png')) mime = 'image/png';
            else if (lower2.endsWith('.webp')) mime = 'image/webp';
            else if (lower2.endsWith('.gif')) mime = 'image/gif';
            else if (lower2.endsWith('.bmp')) mime = 'image/bmp';
            return { dataUrl: 'data:' + mime + ';base64,' + bin.content, path: pick };
          }).catch(function () { return null; });
        }).catch(function () { return null; });
      }).catch(function () { return null; });
    },
    _hashStr(s) {
      s = String(s || '');
      var h = 5381;
      for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
      return 'f' + (h >>> 0).toString(36);
    },
    _bgSkinFocus(ctx, cw, ch) {
      var data = ctx.getImageData(0, 0, cw, ch).data;
      var COLS = 10, ROWS = 8;
      var scores = new Array(COLS * ROWS).fill(0);
      var skin = 0;
      for (var y = 0; y < ch; y++) {
        var gy = Math.min(ROWS - 1, Math.floor(y / ch * ROWS));
        var rowW = 1.5 - gy / ROWS;
        for (var x = 0; x < cw; x++) {
          var p = (y * cw + x) * 4;
          var r = data[p], g = data[p + 1], b = data[p + 2];
          var Y = 0.299 * r + 0.587 * g + 0.114 * b;
          var Cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
          var Cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
          if (Y > 40 && Cb >= 77 && Cb <= 127 && Cr >= 133 && Cr <= 173) {
            var gx = Math.min(COLS - 1, Math.floor(x / cw * COLS));
            scores[gy * COLS + gx] += rowW;
            skin++;
          }
        }
      }
      if (skin < cw * ch * 0.004) return null;
      var best = 0;
      for (var i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
      var fx = ((best % COLS) + 0.5) / COLS;
      var fy = (Math.floor(best / COLS) + 0.5) / ROWS;
      return {
        x: Math.min(0.82, Math.max(0.18, fx)),
        y: Math.min(0.85, Math.max(0.12, fy))
      };
    },
    async _computeBgFocus(dataUrl, filePath) {
      var storeKey = 'fb2k_bg_focus_v1';
      var h = this._hashStr(filePath || (dataUrl ? dataUrl.slice(0, 2048) : ''));
      var store = null;
      try {
        store = JSON.parse(localStorage.getItem(storeKey) || '{}') || {};
        if (Object.prototype.hasOwnProperty.call(store, h)) return store[h];
      } catch (e) { store = null; }
      var self = this;
      var focus = await new Promise(function (resolve) {
        var im = new Image();
        im.onload = function () {
          try {
            var iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
            if (!iw || !ih) { resolve(null); return; }
            var scale = Math.min(1, 160 / Math.max(iw, ih));
            var cw = Math.max(1, Math.round(iw * scale)), ch = Math.max(1, Math.round(ih * scale));
            var canvas = document.createElement('canvas');
            canvas.width = cw; canvas.height = ch;
            var ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) { resolve(null); return; }
            ctx.drawImage(im, 0, 0, cw, ch);
            var clampF = function (f) {
              return {
                x: Math.min(0.82, Math.max(0.18, f.x)),
                y: Math.min(0.85, Math.max(0.12, f.y))
              };
            };
            if (typeof window.FaceDetector === 'function') {
              try {
                var det = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 8 });
                det.detect(canvas).then(function (faces) {
                  if (faces && faces.length) {
                    var bestFace = faces[0];
                    for (var i = 1; i < faces.length; i++) {
                      var a = faces[i].boundingBox, b = bestFace.boundingBox;
                      if (a.width * a.height > b.width * b.height) bestFace = faces[i];
                    }
                    var bx = bestFace.boundingBox;
                    resolve(clampF({ x: (bx.x + bx.width / 2) / cw, y: (bx.y + bx.height / 2) / ch }));
                  } else {
                    resolve(self._bgSkinFocus(ctx, cw, ch));
                  }
                }).catch(function () { resolve(self._bgSkinFocus(ctx, cw, ch)); });
                return;
              } catch (e) {  }
            }
            resolve(self._bgSkinFocus(ctx, cw, ch));
          } catch (e) { resolve(null); }
        };
        im.onerror = function () { resolve(null); };
        im.src = dataUrl;
      });
      try {
        if (store) {
          store[h] = focus;
          var keys = Object.keys(store);
          if (keys.length > 400) keys.slice(0, keys.length - 400).forEach(function (k) { delete store[k]; });
          localStorage.setItem(storeKey, JSON.stringify(store));
        }
      } catch (e) {  }
      return focus;
    },
    // 停止后配色渐变复原：渐变时长与山脉“走完”一致（行数 48 × 行间隔，默认约 3.2 秒）
    _colorFadeMs() {
      var rowMs = parseInt(localStorage.getItem('fb2k_joy_pushms') || '66', 10) || 66;
      return 48 * rowMs;
    },
    // 打开渐变：强调色、背景虚化图、色彩混合层都按 ms 过渡（结束时由 _endColorFade 关掉）
    _beginColorFade(ms) {
      var de = document.documentElement, bg = $('#bg-blur'), blend = $('#bg-blend');
      de.style.setProperty('--accent-fade-ms', ms + 'ms');
      de.classList.add('accent-fade');
      if (bg) bg.style.transition = 'opacity ' + ms + 'ms ease';
      if (blend) blend.style.transition = 'opacity ' + ms + 'ms ease, background ' + ms + 'ms ease';
    },
    _fadeColorsToDefault() {
      var self = this;
      var ms = self._colorFadeMs();
      self._colorReset = true;
      self._coverUrl = null;
      self._coverAccentHue = null;
      var bg = $('#bg-blur'), blend = $('#bg-blend');
      self._beginColorFade(ms);
      if (bg) bg.classList.remove('show');
      if (blend && self.blendEnabled) blend.style.background = self.blendColor || 'rgba(135, 135, 135, 0.3)';
      try { self._applyAccent(); } catch (e) {}
      clearTimeout(self._colorFadeTimer);
      self._colorFadeTimer = setTimeout(function() { self._endColorFade(true); }, ms + 80);
    },
    _endColorFade(settle) {
      clearTimeout(this._colorFadeTimer);
      var de = document.documentElement, bg = $('#bg-blur'), blend = $('#bg-blend');
      de.classList.remove('accent-fade');
      de.style.removeProperty('--accent-fade-ms');
      if (bg) bg.style.transition = '';
      if (blend) blend.style.transition = '';
      if (settle) { try { this.updateBackground(); } catch (e) {} }   // 渐变结束后一次性收尾：清掉背景图，状态与“刚打开”一致
    },
    async updateBackground() {
      const bg = $('#bg-blur');
      const blend = $('#bg-blend');
      if (!bg) return;
      this._bgReqId = (this._bgReqId || 0) + 1;
      var myId = this._bgReqId;

      var bgUrl = null;
      var bgSize = '100% 100%';
      var bgFocusPath = '';
      if (this.blurBgEnabled !== false) {
        if (this.bgSource === 'artist') {
          var artist = (this.curTrack && this.curTrack.artist) || '';
          if (artist) {
            var pickNow = this._artistBgPick;
            var entry = (pickNow && pickNow.token === this._bgTrackToken) ? pickNow.entry : undefined;
            if (entry === undefined) {
              entry = await this._getArtistBgUrl(artist);
              if (this._bgReqId !== myId) return;
              this._artistBgPick = { token: this._bgTrackToken, entry: entry || null };
            }
            if (entry && entry.dataUrl) {
              bgUrl = entry.dataUrl; bgSize = 'cover';
              bgFocusPath = entry.path || '';
            }
          }
        }
        if (!bgUrl && this._coverUrl) { bgUrl = this._coverUrl; bgSize = '100% 100%'; }
      }

      if (bgUrl) {
        var url = bgUrl;
        var _prevCover = bg.dataset.cover;     // 换图前先记下旧图，下面做交叉淡入
        if (bg.dataset.cover !== url) {
          var loaded = await new Promise(function (resolve) {
            var im = new Image();
            im.onload = function () { resolve(true); };
            im.onerror = function () { resolve(false); };
            im.src = url;
          });
          if (this._bgReqId !== myId) return;
          if (loaded) bg.dataset.cover = url;
        }
        if (bg.dataset.cover === url) {
          // 背景图交叉淡入：旧图复制成一层“幽灵”垫在下面，从当前透明度淡出到 0；新图在上面从 0 淡入到目标透明度。
          // 这样开始时是 100% 旧图、结束时是 100% 新图（之前是旧图盖在已换好的新图上，起点约 50/50）
          var _xf = null;
          if (_prevCover && _prevCover !== url && bg.classList.contains('show') && bg.style.backgroundImage) {
            try {
              var _ms = this._colorFadeMs();
              var _gh = bg.cloneNode(false);
              _gh.removeAttribute('id'); _gh.className = '';
              var _op0 = getComputedStyle(bg).opacity;
              _gh.style.opacity = _op0;
              _gh.style.transition = 'opacity ' + _ms + 'ms ease';
              _gh.style.pointerEvents = 'none';
              _gh.style.position = 'absolute'; _gh.style.left = '0'; _gh.style.top = '0'; _gh.style.width = '100%'; _gh.style.height = '100%';
              _gh.style.backgroundRepeat = 'no-repeat'; _gh.style.transform = 'translateZ(0)';
              bg.parentNode.insertBefore(_gh, bg);
              bg.style.transition = 'none';
              bg.style.opacity = '0';
              void bg.offsetWidth;
              _xf = { gh: _gh, ms: _ms };
            } catch (eGh) { _xf = null; }
          }
          bg.style.backgroundImage = 'url("' + url + '")';
          bg.style.backgroundSize = bgSize;
          var focusPos = '50% 50%';
          if (bgSize === 'cover' && bgFocusPath) {
            var focus = await this._computeBgFocus(url, bgFocusPath);
            if (this._bgReqId !== myId) {
              // 被更新的请求取代：撤掉这次垫的旧图层，还原透明度，由新请求接手
              if (_xf) { try { if (_xf.gh.parentNode) _xf.gh.parentNode.removeChild(_xf.gh); bg.style.removeProperty('transition'); bg.style.removeProperty('opacity'); } catch (eC) {} }
              return;
            }
            if (focus) focusPos = (focus.x * 100).toFixed(1) + '% ' + (focus.y * 100).toFixed(1) + '%';
          }
          bg.style.backgroundPosition = focusPos;
          var blurPx = ((this.blurBgAmount != null ? this.blurBgAmount : 100) / 100) * 60;
          bg.style.filter = 'blur(' + blurPx + 'px) saturate(1.3)';
          bg.classList.add('show');
          var _tgtOp = null;
          if (this.bgSource === 'artist') {
            var bgOp = (this.bgOpacity != null ? this.bgOpacity : 20) / 100;
            _tgtOp = String(Math.max(0, Math.min(1, bgOp)));
          }
          if (_xf) {
            // 新图淡入、幽灵淡出同时开始
            try {
              if (_tgtOp == null) { bg.style.removeProperty('opacity'); _tgtOp = getComputedStyle(bg).opacity; bg.style.opacity = '0'; void bg.offsetWidth; }
              bg.style.transition = 'opacity ' + _xf.ms + 'ms ease';
              bg.style.opacity = _tgtOp;
              _xf.gh.style.opacity = '0';
              var _gh2 = _xf.gh, _msx = _xf.ms, _bgRef = bg, _keep = (this.bgSource === 'artist');
              setTimeout(function() {
                if (_gh2.parentNode) _gh2.parentNode.removeChild(_gh2);
                _bgRef.style.removeProperty('transition');
                if (!_keep) _bgRef.style.removeProperty('opacity');
              }, _msx + 150);
            } catch (eXf) { bg.style.removeProperty('transition'); if (_tgtOp != null) bg.style.opacity = _tgtOp; else bg.style.removeProperty('opacity'); }
          } else if (_tgtOp != null) {
            bg.style.opacity = _tgtOp;
          } else {
            bg.style.removeProperty('opacity');
          }
        }
      } else {
        bg.classList.remove('show');
        bg.style.backgroundImage = '';
        bg.style.removeProperty('opacity');
        bg.dataset.cover = '';
      }
      var minimalBg = $('.minimal-bg');
      if (minimalBg) {
        minimalBg.style.backgroundImage = bgUrl ? 'url("' + bgUrl + '")' : '';
        minimalBg.style.backgroundSize = bgSize;
        minimalBg.style.backgroundPosition = (bgSize === 'cover') ? bg.style.backgroundPosition : '50% 50%';
      }
      if (blend) {
        if (this.blendEnabled) {
          var color;
          if (this.blendAuto && this._coverAccentHue !== null) {
            color = 'hsla(' + this._coverAccentHue + ', 60%, 50%, 0.5)';
          } else {
            color = this.blendColor || 'rgba(135, 135, 135, 0.3)';
          }
          blend.style.background = color;
          blend.style.opacity = (this.blendOpacity || 30) / 100;
        } else {
          blend.style.opacity = 0;
        }
      }
      this._applyAccent();
      if (this._applyBrightness) this._applyBrightness();
    },
    async refreshPlList() {
      try {
        const list = plListFrom(await invoke('playlist.getAll'));
        const sel = $('#playlistSelect');
        if (!sel) return;
        var _fp = (Array.isArray(list) ? list : []).map(function (p) {
          return [p.index, String(p.name == null ? '' : p.name), p.isAutoplaylist ? 1 : 0, p.trackCount].join(':');
        }).join('|');
        if (_fp === this._plListFp && sel.options.length) return;
        this._plListFp = _fp;
        sel.innerHTML = '';
        function dispPlName(name) {
          const n = String(name == null ? '' : name).trim();
          if (/webview.*buffer|^buffer$/i.test(n)) return T('流媒体缓冲');
          const m = n.match(/^⚡\s*([^:]{1,16}):\s*(.+)$/);
          if (m) {
            const label = T(m[1].trim());
            if (label !== m[1].trim()) return '⚡ ' + label + ': ' + m[2];
          }
          return n;
        }
        // 下拉框顺序：默认播放列表永远在最前，其余按名字排（value 仍是列表的真实序号，不受排序影响）
        var _cmp = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
        var _sorted = (Array.isArray(list) ? list : []).slice().sort((a, b) => {
          var da = !this._isBufferPlName(a.name) && this._isDefaultPlName(a.name) ? 0 : 1;
          var db = !this._isBufferPlName(b.name) && this._isDefaultPlName(b.name) ? 0 : 1;
          if (da !== db) return da - db;
          return _cmp.compare(dispPlName(a.name), dispPlName(b.name));
        });
        _sorted.forEach(pl => {
          const o = document.createElement('option');
          o.value = pl.index;
          o.setAttribute('data-buffer', this._isBufferPlName(pl.name) ? '1' : '0');
          o.setAttribute('data-raw-name', String(pl.name == null ? '' : pl.name));
          o.setAttribute('data-guid', String(pl.guid || ''));
          o.textContent = dispPlName(pl.name) + (pl.isAutoplaylist ? ' ⚡' : '');
          sel.appendChild(o);
        });
        var nonBufferOpts = [...sel.options].filter(o => o.getAttribute('data-buffer') !== '1');
        if (nonBufferOpts.length > 0) {
          const match = [...sel.options].find(o => parseInt(o.value) === this.curPl && o.getAttribute('data-buffer') !== '1');
          if (match) { sel.value = match.value; this._userPl = parseInt(match.value); }
          else {
            var defOpts = [...sel.options].filter(function(o) {
              return o.getAttribute('data-buffer') !== '1' && this._isDefaultPlName(o.textContent);
            }, this);
            var target = defOpts.length ? defOpts[0] : (nonBufferOpts[0] || null);
            this.curPl = parseInt(target.value);
            sel.value = target.value;
            this._userPl = this.curPl;
            this._savePl();
          }
        }
        sel.onchange = () => {
          var selectedOpt = sel.options[sel.selectedIndex];
          if (selectedOpt && selectedOpt.getAttribute('data-buffer') === '1') {
            toast('流媒体缓冲列表不可切换', 'error');
            if (this._userPl != null && this._userPl >= 0) sel.value = String(this._userPl);
            return;
          }
          this.curPl = parseInt(sel.value);
          this._userPl = this.curPl;
          this._savePl();
          this._plSortCol = '';
          this._plSortDir = 'asc';
          this._plSearchQuery = '';
          this._plSearchMatches = {};
          this._plSearchOrder = [];
          this._plSearchCurrent = -1;
          var plSI = $('#plSearch');
          if (plSI) plSI.value = '';
          var plSW = document.querySelector('.pl-search-wrap');
          if (plSW) plSW.classList.remove('has-value');
          var ph = $('#plHeader');
          if (ph) ph.querySelectorAll('[data-col]').forEach(function(c) { c.classList.remove('sort-asc', 'sort-desc'); });
          invoke('playlist.setActive', { playlist: this.curPl }).catch(() => {});
          this.refreshPl();
          this._updateDeleteBtnState();
          this._plListSwitchAt = Date.now();
          this._plListReturnArm();      // 自动跟随开着：看的不是正在播放的列表时，闲置一会儿后自动回去
        };
        const active = await invoke('playlist.getActive');
        if (active && active.found) {
          var activeName = '';
          (Array.isArray(list) ? list : []).forEach(function(pl) {
            if (pl.index === active.index) activeName = String(pl.name == null ? '' : pl.name).trim();
          });
          var activeIsBuffer = this._isBufferPlName(activeName) || (await this._isBufferPlIndex(active.index));

          const delGuard = !!(this._plDeleteJumpGuard && Date.now() < this._plDeleteJumpGuard);
          if (!activeIsBuffer && !(delGuard && !this._isDefaultPlName(activeName))) {
            this.curPl = active.index;
            sel.value = active.index;
            try { if (sel.dataset && sel.dataset.customSelect) this._refreshCustomSelect(sel); } catch (e) {}
            this._userPl = active.index;
            this._savePl();
          }
        }
        this._updateDeleteBtnState(list);
        this._updateProtBtn(list);
      } catch (e) {  }
    },
    async _updateDeleteBtnState(list) {
      try {
        if (!list) {
          list = plListFrom(await invoke('playlist.getAll'));
        }
        var nonBufferCount = (Array.isArray(list) ? list : []).filter(p => !this._isBufferPlName(p.name)).length;
        var curPlName = '';
        (Array.isArray(list) ? list : []).forEach(function(pl) {
          if (String(pl.index) === String(this.curPl)) curPlName = String(pl.name == null ? '' : pl.name).trim();
        }, this);
        var isDefault = curPlName === '默认列表';
        var delBtn = $('#btnDeletePlaylist');
        if (delBtn) {
          var disabled = nonBufferCount <= 1 || isDefault;

          delBtn.disabled = disabled;
          delBtn.style.opacity = disabled ? '0.35' : '';
          delBtn.style.cursor = disabled ? 'not-allowed' : '';
          delBtn.title = isDefault ? '默认列表不可删除' : (nonBufferCount <= 1 ? '至少保留一个播放列表' : '删除列表');
        }
      } catch (e) {  }
    },
    // 新建按钮左边的锁：既是开关也显示状态；当前列表已保护时为选中样式
    async _updateProtBtn(list) {
      var btn = $('#btnPlProtect');
      if (!btn) return;
      try {
        if (!list) list = plListFrom(await invoke('playlist.getAll'));
        var cur = null;
        (Array.isArray(list) ? list : []).forEach(function(pl) { if (String(pl.index) === String(this.curPl)) cur = pl; }, this);
        var guid = cur && cur.guid ? String(cur.guid) : '';
        var buf = !cur || this._isBufferPlName(cur.name);
        var on = !!guid && !buf && this._protGuids().has(guid);
        btn.disabled = !guid || buf;
        btn.style.opacity = btn.disabled ? '0.35' : '';
        btn.classList.toggle('active', on);
        // 已保护显示锁上的图标，未保护显示打开的锁
        var ic = btn.querySelector('.svg-icon');
        if (ic && ic.getAttribute('data-lockstate') !== (on ? '1' : '0')) { ic.innerHTML = icon(on ? 'lock' : 'unlock'); ic.setAttribute('data-lockstate', on ? '1' : '0'); }
        btn.setAttribute('data-tip', T(on ? '已保护，点击取消保护' : '未保护，点击保护此列表（防删除、防清空）'));
      } catch (e) {}
    },
    async _deletePlaylistByIndex(plIndex, cb) {
      var done = typeof cb === 'function';
      try {
        const list = plListFrom(await invoke('playlist.getAll'));
        const nonBuffer = list.filter(p => !this._isBufferPlName(p.name));
        if (nonBuffer.length <= 1) {
          toast('至少保留一个播放列表', 'error');
          if (done) cb(false);
          return;
        }
        const target = list.find(p => String(p.index) === String(plIndex));
        if (!target) { if (done) cb(false); return; }
        const tName = String(target.name == null ? '' : target.name).trim();
        if (this._isBufferPlName(tName)) {
          toast('流媒体缓冲列表不可删除', 'error');
          if (done) cb(false);
          return;
        }
        if (tName === '默认列表') {
          toast('默认列表不可删除', 'error');
          if (done) cb(false);
          return;
        }
        if (await this._plProtBlock(plIndex, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) { if (done) cb(false); return; }
        if (!(await fpConfirm(Tf('删除列表「{0}」？', tName)))) { if (done) cb(false); return; }
        await invoke('playlist.remove', { playlist: plIndex });
        toast('已删除', 'success');
        if (done) cb(true);
        if (String(this.curPl) === String(plIndex)) {
          let remain = list.find(p => String(p.index) !== String(plIndex) && !this._isBufferPlName(p.name) && this._isDefaultPlName(p.name));
          if (!remain) remain = list.find(p => String(p.index) !== String(plIndex) && !this._isBufferPlName(p.name));
          if (remain) {
            this.curPl = remain.index;
            this._userPl = remain.index;
            this._savePl();
            this._plDeleteJumpGuard = Date.now() + 1200;
            invoke('playlist.setActive', { playlist: this.curPl }).catch(() => {});
          }
        }
        this.refreshPlList();
        this.refreshPl();
      } catch (e) {
        if (done) cb(false);
      }
    },
    async refreshPl() {
      var plView = $('#view-playlist');
      if (!plView || !plView.classList.contains('active')) return;
      if (this._plRefreshing) return;
      this._plRefreshing = true;
      // 播放列表刷新：清掉内存里“已确认存在”的缓存图路径，删掉缓存后刷新列表即可重新检查
      this._thumbKnown = {};
      try {
        const cnt = await invoke('playlist.getTrackCount', { playlist: this.curPl });
        const count = cnt.count || 0;
        this.plTrackCount = count;
        $('#playlistCount').textContent = Tf('{0} 首', count);

        // 大列表分页拉取：每页 2000 行、页间让出主线程（一次 count:99999 会整段僵住）；fields 只取界面用到的键，index 始终返回
        var items = [];
        var _pgSize = 2000;
        var _pgStart = 0;
        var _plSnapIdx = this.curPl;
        // fields 只取库字段（不触发文件读取）；技术信息用 codec/sampleRate/channels/bitrate，不用 formats 传 $info()（会逐行读盘）
        var _pgFields = ['handle', 'path', 'absolutePath', 'subsong', 'title', 'artist',
                         'album', 'albumArtist', 'date', 'trackNumber', 'discNumber',
                         'genre', 'duration', 'bitrate', 'codec', 'sampleRate', 'channels'];
        var _pgCv = '';
        var _pgCvUnstable = false;
        var _pgGuid = '';
        for (;;) {
          var trs = await invoke('playlist.getTracks', {
            playlist: this.curPl, start: _pgStart, count: _pgSize,
            fields: _pgFields
          });
          // 宿主若不接受未知字段名（INVALID_PARAMS），退回纯标签字段，保证列表不空
          if ((!trs || trs.success === false) && _pgFields.length > 14) {
            _pgFields = _pgFields.slice(0, 14);
            trs = await invoke('playlist.getTracks', {
              playlist: this.curPl, start: _pgStart, count: _pgSize,
              fields: _pgFields
            });
          }
          // contentVersion 在行插入/删除/重排/替换时 +1（总数不变也能发现），比“条数+首尾路径”可靠；页间不一致即不复用
          var _cv = (trs && typeof trs.contentVersion === 'string') ? trs.contentVersion : '';
          if (_cv) {
            if (!_pgCv) _pgCv = _cv;
            else if (_pgCv !== _cv) _pgCvUnstable = true;
          } else { _pgCvUnstable = true; }
          if (!_pgGuid && trs && typeof trs.playlistGuid === 'string') _pgGuid = trs.playlistGuid;
          var page = (trs && trs.tracks) || [];
          for (var _pi = 0; _pi < page.length; _pi++) {
            if (page[_pi] && page[_pi].formats && typeof page[_pi].formats === 'object') {
              Object.assign(page[_pi], page[_pi].formats);
            }
          }
          items = items.concat(page);
          _pgStart += page.length;
          if (page.length < _pgSize || items.length >= count) break;
          await new Promise(function(r) { setTimeout(r, 0); });
          if (this.curPl !== _plSnapIdx) return;
        }
        // 供 _albumIdx 签名与后台回填签名复用：页面间版本一致才当作可信
        this._plContentVersion = _pgCvUnstable ? '' : _pgCv;
        this._plGuid = _pgGuid;

        try {
          var _isoSelf = this;
          var _isoPending = new Map();
          for (var _ii = 0; _ii < items.length; _ii++) {
            var _it = items[_ii];
            if (!App._isoMeta._isIso(_it)) continue;
            var _pk = App._isoMeta.peek(_it);
            if (_pk.hit) { if (_pk.m) App._isoMeta.applyMeta(_it, _pk.m); }
            else {
              var _ib = App._isoMeta._baseOf(_it);
              if (!_isoPending.has(_ib)) _isoPending.set(_ib, []);
              _isoPending.get(_ib).push(_it);
            }
          }
          if (_isoPending.size) {
            var _isoGen = this._plIsoRun = (this._plIsoRun || 0) + 1;
            (async function() {
              var changed = false;
              var entries = Array.from(_isoPending.entries());
              for (var i = 0; i < entries.length; i++) {
                if (_isoSelf._plIsoRun !== _isoGen) return;
                try { if (await App._isoMeta.resolveBase(entries[i][0], entries[i][1])) changed = true; } catch (e) {}
              }
              if (changed && _isoSelf._plIsoRun === _isoGen && _isoSelf._plLoaded) {
                _isoSelf.refreshPl();
              }
            })();
          }
        } catch (e) {}
        this._plTrackData = items;
        this._plLoaded = true;
        this._plDirty = false;

        var albums = new Set();
        items.forEach(function(t) {
          var key = (t.album || '').trim();
          if (key) albums.add(key);
        });
        $('#playlistAlbumCount').textContent = Tf('{0} 专辑', albums.size);

        if (this._plSortCol) {
          var sortKey = this._plSortCol;
          var sortDesc = this._plSortDir === 'desc';
          items.forEach(function(t, i) { t._rawIndex = i; });
          // 列 id 与曲目字段名并不一致（年份列 = date 字段前 4 位，编码列 = codec …），
          // 数值列要按数值比较（否则 "1411" < "320"）。数值列缺值的曲目不论升降序都排最后
          var _selfSort = this;
          var _sortVal = function(t) {
            var n;
            switch (sortKey) {
              case 'duration': return t.duration || 0;
              case 'year': n = parseInt(String(t.date || '').substr(0, 4), 10); return isNaN(n) ? null : n;
              case 'index': n = parseInt(t.trackNumber, 10); return isNaN(n) ? null : n;
              case 'bitrate': n = Number(t.bitrate); return (t.bitrate == null || isNaN(n)) ? null : n;
              case 'rating':
                var rp = t.absolutePath || t.path || '';
                n = _selfSort._ratingCache && _selfSort._ratingCache[rp] != null ? Number(_selfSort._ratingCache[rp]) : 0;
                return isNaN(n) ? 0 : n;
              case 'format': return String(_selfSort._codecShort(t.codec || '')).toLowerCase();
              case 'filename': return String(_selfSort._basenameNoExt(t.absolutePath || t.path || '') || '').toLowerCase();
              case 'albumArtist': return String(t.albumArtist || t.artist || '').toLowerCase();
              default: return (t[sortKey] || '').toString().toLowerCase();
            }
          };
          items = items.slice().sort(function(a, b) {
            var va = _sortVal(a), vb = _sortVal(b);
            if (va === null || vb === null) {
              if (va === vb) return 0;
              return va === null ? 1 : -1;       // 缺值恒排最后（不随升降序翻转）
            }
            if (sortKey === 'index') {            // 按轨号排序时先比碟号，再比轨号（多碟专辑才不会各碟的同号轨混在一起）
              var da = parseInt(a.discNumber, 10) || 0, db = parseInt(b.discNumber, 10) || 0;
              if (da !== db) return sortDesc ? db - da : da - db;
            }
            if (va < vb) return sortDesc ? 1 : -1;
            if (va > vb) return sortDesc ? -1 : 1;
            return 0;
          });
        }

        var plFiltered = items.slice();
        if (this._plSearchQuery) {
          var sq = this._plSearchQuery.toLowerCase();
          plFiltered = plFiltered.filter(function(t) {
            var title = (t.title || '').toLowerCase();
            var artist = (t.artist || '').toLowerCase();
            var album = (t.album || '').toLowerCase();
            var p = t.path || t.absolutePath || '';
            var fname = p ? String(p).split(/[\\/]/).pop().replace(/\.[^.]+$/, '').toLowerCase() : '';
            return title.indexOf(sq) >= 0 || artist.indexOf(sq) >= 0 || album.indexOf(sq) >= 0 || fname.indexOf(sq) >= 0;
          });
          $('#playlistCount').textContent = Tf('{0} / {1} 首', plFiltered.length, items.length);
        }

        plFiltered.forEach(function(t) { if (t._rawIndex == null) t._rawIndex = items.indexOf(t); });

        if (this._plCollapsedPl !== this.curPl) {
          this._plCollapsedPl = this.curPl;
          var savedFold = {};
          try { savedFold = JSON.parse(localStorage.getItem('fb2k_pl_collapsed') || '{}') || {}; } catch (e) {}
          this._plCollapsed = new Set(Array.isArray(savedFold[this.curPl]) ? savedFold[this.curPl].map(this._compactAlbumKey, this) : []);
          this._plAutoExpand = !!savedFold['auto_' + this.curPl];
        }

        const container = $('#playlistContainer');
        if (!container) return;
        let scrollContent = container.querySelector('#plScrollContent');
        if (!scrollContent) { scrollContent = document.createElement('div'); scrollContent.id = 'plScrollContent'; container.appendChild(scrollContent); }
        this._plContainer = container;
        this._installPlWheelGlide(container);
        this._installPlHoverFix(container);
        this._plScrollContent = scrollContent;

        const groups = {};
        const gby = this._plGroupBy || 'album';
        plFiltered.forEach((t, i) => {
          const album = t.album || this._folderLabel(t.absolutePath || t.path || '');
          // “艺术家”分组按曲目艺术家（和表头“艺术家”列一致）；其余（专辑、专辑艺术家、文件夹）用 专辑艺术家 优先、没有再用曲目艺术家
          const artist = (gby === 'artist') ? (t.artist || t.albumArtist || '') : (t.albumArtist || t.artist || '');
          const folder = this._extractPlFolder(t.absolutePath || t.path || '');
          // 分组键按“分组方式”取：专辑 = 专辑名 + 文件夹（不含艺术家，同文件夹同专辑不因曲目艺术家不同而拆组）；
          // 艺术家 = 艺术家名；文件夹 = 文件夹。键保持“段||段||段”三段格式（兼容折叠状态的紧凑化解析），
          // 文件夹只存短哈希（完整路径会让键膨胀）。艺术家/文件夹键带前缀，避免与专辑键混淆
          var key, name;
          if (gby === 'artist' || gby === 'albumartist') {
            name = artist || T('未知艺术家');
            key = (gby === 'artist' ? '@artist:' : '@albumartist:') + name + '||||';
          } else if (gby === 'folder') {
            name = this._folderLabel(t.absolutePath || t.path || '');
            key = '@folder:' + name + '||' + '' + '||' + this._shortFolderHash(folder);
          } else {
            name = album;
            key = album + '||' + '' + '||' + this._shortFolderHash(folder);
          }
          var rawIdx = (t._rawIndex != null) ? t._rawIndex : i;
          if (!groups[key]) groups[key] = { album: name, artist: artist, artistRaw: artist, folder: folder, tracks: [], _artists: {}, _first: rawIdx };
          groups[key].tracks.push(i);
          // 分组排序用：组里各字段“最靠前”的值（不是分组字段时，一个组可能有多个值，取最靠前的来排）
          (function(g) {
            var vArt = t.artist || t.albumArtist || '', vAA = t.albumArtist || t.artist || '';
            if (g._vAlbum === undefined || winCmp(album, g._vAlbum) < 0) g._vAlbum = album;
            if (g._vArtist === undefined || winCmp(vArt, g._vArtist) < 0) g._vArtist = vArt;
            if (g._vAA === undefined || winCmp(vAA, g._vAA) < 0) g._vAA = vAA;
            if (g._vFolder === undefined || winCmp(folder, g._vFolder) < 0) g._vFolder = folder;
          })(groups[key]);
          if (rawIdx < groups[key]._first) groups[key]._first = rawIdx;
          if (artist) groups[key]._artists[artist] = true;
        });
        // 组头艺术家：按艺术家分组时不显示；其余全组一致则显示该艺术家，不一致显示“多位艺术家”（与专辑网格视图一致）
        Object.keys(groups).forEach(function(k) {
          var u = Object.keys(groups[k]._artists);
          groups[k].artist = (gby === 'artist' || gby === 'albumartist') ? '' : (u.length === 1 ? u[0] : (u.length > 1 ? '多位艺术家' : ''));
        });
        if (gby === 'folder') this._plAssignFolderSegs(groups);
        if (this._plSortBy === 'date') {
          var _selfPl = this;
          Object.keys(groups).forEach(function(k) { groups[k]._dateVal = _selfPl._plGroupMinDate(groups[k], plFiltered); });
        }
        const albumKeys = Object.keys(groups).sort(this._plGroupComparator(groups));

        this._plLayout = [];
        let y = 0;
        const _curAbs = (this.curTrack && (this.curTrack.absolutePath || this.curTrack.path)) || '';
        var _curSubP = this.curTrack ? this.curTrack.subsong : null;
        if ((_curSubP == null || isNaN(_curSubP)) && this.curTrack) {
          var _smP = /\|subsong:(\d+)/i.exec(String(this.curTrack.handle || this.curTrack.fullPath || this.curTrack.id || '') + '|' + _curAbs);
          if (_smP) _curSubP = parseInt(_smP[1], 10);
        }
        const clsAbsPlaying = _curAbs.replace(/^file:\/{1,3}/i, '');
        const curPlayKey = this._normPlKey(clsAbsPlaying, _curSubP);

        const useGrouping = (this._plGroupBy || 'album') !== 'none' && !this._plSearchQuery;

        // 记下“当前显示顺序”（原始行号序列），点分组/排序时据此真正重排播放列表（见 _plApplyOrderFlow）
        (function(self) {
          var disp = [], hid = [];
          var rawOf = function(t, i) { return (t._rawIndex != null) ? t._rawIndex : i; };
          if (useGrouping) {
            albumKeys.forEach(function(k) {
              groups[k].tracks.forEach(function(i) { disp.push(rawOf(plFiltered[i], i)); });
            });
          } else {
            plFiltered.forEach(function(t, i) { disp.push(rawOf(t, i)); });
          }
          var struct = [];
          if (useGrouping) {
            albumKeys.forEach(function(k) {
              struct.push({ key: k, tracks: groups[k].tracks.map(function(i) { return rawOf(plFiltered[i], i); }) });
            });
          } else {
            struct.push({ key: '', flat: true, tracks: disp.slice() });
          }
          self._plDispInfo = { pl: self.curPl, order: disp, hidden: hid, total: items.length, filtered: !!self._plSearchQuery, struct: struct };
        })(this);

        if (useGrouping) {
          albumKeys.forEach(albumKey => {
            const g = groups[albumKey];
            const firstTrack = plFiltered[g.tracks[0]];
            const year = firstTrack && firstTrack.date ? firstTrack.date.substr(0, 4) : '';
            const durTotal = g.tracks.reduce((s, i) => s + (plFiltered[i].duration || 0), 0);
            const firstPath = plFiltered[g.tracks[0]] ? (plFiltered[g.tracks[0]].absolutePath || plFiltered[g.tracks[0]].path) : '';
            const isCollapsed = !!(this._plCollapsed && this._plCollapsed.has(albumKey));

            this._plLayout.push({
              type: 'group', top: y, height: 65,
              album: albumKey, albumName: g.album, artist: g.artist, artistRaw: g.artistRaw, year,
              folderSegs: g._segs, folderFull: g._segsFull,
              count: g.tracks.length, duration: durTotal,
              coverPath: firstPath, collapsed: isCollapsed,
            });
            y += 65;

            if (!isCollapsed) {
              g.tracks.forEach(trackIdx => {
                const t = plFiltered[trackIdx];
                const isP = curPlayKey && (curPlayKey === this._plTrackPlayKey(t));
                const tName = ((t.title || '').trim() || '').replace(/^未知$/, '');
                const tRaw = t.path || t.absolutePath || '';
                const tFallback = tName || String(tRaw).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || '未知';
                const rawIdx = (t._rawIndex != null) ? t._rawIndex : trackIdx;
                this._plLayout.push({
                  type: 'track', top: y, height: 28,
                  album: albumKey, index: rawIdx, rec: t,
                  isPlaying: isP,
                  playKey: this._plTrackPlayKey(t),
                  title: tFallback,
                  artist: t.artist || '',
                  duration: t.duration || 0,
                  trackNumber: t.trackNumber,
                  path: tRaw,
                });
                y += 28;
              });
            }
          });
        } else {
          plFiltered.forEach((t, i) => {
            const isP = curPlayKey && (curPlayKey === this._plTrackPlayKey(t));
            const tName = ((t.title || '').trim() || '').replace(/^未知$/, '');
            const tRaw = t.path || t.absolutePath || '';
            const tFallback = tName || String(tRaw).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || '未知';
            const rawIdx = (t._rawIndex != null) ? t._rawIndex : i;
            this._plLayout.push({
              type: 'track', top: y, height: 28,
              album: '', index: rawIdx, rec: t,
              isPlaying: isP,
              playKey: this._plTrackPlayKey(t),
              title: tFallback,
              artist: t.artist || '',
              duration: t.duration || 0,
              trackNumber: t.trackNumber,
              path: tRaw,
            });
            y += 28;
          });
        }

        this._plItems = plFiltered;
        this._plGroups = groups;

        if (this._plViewMode === 'albums') {
          var self = this;
          items = plFiltered;
          this._plItems = items;
          this._plGroups = groups;
          var gridGroups = {};
          items.forEach(function(t, i) {
            var alb = t.album || self._folderLabel(t.absolutePath || t.path || '');
            var fld = self._extractPlFolder(t.absolutePath || t.path || '');
            var k = alb + '||' + fld;
            var _ri = (t._rawIndex != null) ? t._rawIndex : i;
            if (!gridGroups[k]) gridGroups[k] = { album: alb, folder: fld, tracks: [], _first: _ri };
            gridGroups[k].tracks.push(i);
            // 分组排序用：组里各字段“最靠前”的值（与列表视图一致）
            (function(g) {
              var vArt = t.artist || t.albumArtist || '', vAA = t.albumArtist || t.artist || '';
              if (g._vAlbum === undefined || winCmp(alb, g._vAlbum) < 0) g._vAlbum = alb;
              if (g._vArtist === undefined || winCmp(vArt, g._vArtist) < 0) g._vArtist = vArt;
              if (g._vAA === undefined || winCmp(vAA, g._vAA) < 0) g._vAA = vAA;
              if (g._vFolder === undefined || winCmp(fld, g._vFolder) < 0) g._vFolder = fld;
            })(gridGroups[k]);
            if (_ri < gridGroups[k]._first) gridGroups[k]._first = _ri;
          });
          Object.keys(gridGroups).forEach(function(key) {
            var g = gridGroups[key];
            var map = {};
            g.tracks.forEach(function(i) {
              var t = items[i];
              var a = t.albumArtist || t.artist || '';
              if (a) map[a] = true;
            });
            var unique = Object.keys(map);
            g.artist = unique.length === 1 ? unique[0] : (unique.length > 1 ? '多位艺术家' : '');
            if (self._plSortBy === 'date') g._dateVal = self._plGroupMinDate(g, items);
          });
          var gridAlbumKeys = Object.keys(gridGroups).sort(self._plGroupComparator(gridGroups));
          if (self._plDispInfo) {
            var _gOrder = [];
            gridAlbumKeys.forEach(function(k) {
              gridGroups[k].tracks.forEach(function(i) { var t = items[i]; _gOrder.push((t._rawIndex != null) ? t._rawIndex : i); });
            });
            self._plDispInfo.order = _gOrder;
          }
          this._plGridGroups = gridGroups;
          // 异步建/读专辑索引（一次批量 IPC），不阻塞首屏渲染
          this._albumIdxEnsure(items);
          if (this._plScrollHandler) {
            container.removeEventListener('scroll', this._plScrollHandler);
            this._plScrollHandler = null;
          }
          $('#plHeader').style.display = 'none';
          scrollContent.style.height = '';
          var cardHtmls = [];
          gridAlbumKeys.forEach(function(albumKey) {
            var g = gridGroups[albumKey];
            var firstTrack = items[g.tracks[0]];
            var year = firstTrack && firstTrack.date ? firstTrack.date.substr(0, 4) : '';
            var durTotal = g.tracks.reduce(function(s, i) { return s + (items[i].duration || 0); }, 0);
            var durStr = fmtTime(durTotal);
            var albumEsc = escapeHtml(albumKey);
            var albumNameEsc = escapeHtml(g.album || '');
            var artistEsc = escapeHtml(g.artist || '');
            var firstPath = items[g.tracks[0]] ? (items[g.tracks[0]].absolutePath || items[g.tracks[0]].path) : '';
            var _isoBadge = '';
            var _qBadge = '';
            var _ql = null;
            if (self.plLevelBadge) {
              for (var _gi = 0; _gi < g.tracks.length && !_isoBadge; _gi++) {
                var _t = items[g.tracks[_gi]];
                var _tp = String(_t.absolutePath || _t.path || '');
                if (!/\.iso(\||$)/i.test(_tp.replace(/^file:\/{1,3}/i, ''))) continue;
                var _codec = String(_t.codec || _t.encoding || '').trim().toUpperCase();
                var _subN = _t.subsong != null ? parseInt(_t.subsong, 10) : NaN;
                if (!_codec) {
                  _isoBadge = (!isNaN(_subN) && _subN > 0) ? 'SACD ISO' : 'DVD ISO';
                } else if (/^(DSD|DST)/.test(_codec)) {
                  _isoBadge = 'SACD ISO';
                } else {
                  _isoBadge = 'DVD ISO';
                }
              }
              if (!_isoBadge) {
                var _qt = items[g.tracks[0]];
                var _qtp = String(_qt.absolutePath || _qt.path || '');
                if (!/\.iso(\||$)/i.test(_qtp.replace(/^file:\/{1,3}/i, ''))) {
                  _ql = self._judgeAudioLevel(_qt);
                  if (_ql && _ql.level && _ql.label) _qBadge = _ql.label;
                }
              }
            }
            cardHtmls.push('<div class="pl-album-card' + (_isoBadge || _qBadge ? ' is-iso' : '') + '" data-album="' + albumEsc + '" data-artist="' + artistEsc + '" data-path="' + escapeHtml(firstPath || '') + '" data-iso="' + (_isoBadge ? '1' : '0') + '" data-iso-type="' + _isoBadge + '" data-collapsed="1">'
              + '<div class="card-cover">♫</div>'
              + (_isoBadge ? '<div class="card-badge badge-' + (_isoBadge === 'DVD ISO' ? 'dvd' : 'sacd') + '">' + _isoBadge + '</div>' : '')
              + (_qBadge ? '<div class="card-badge badge-' + (_ql.level === 'dts' ? 'dts' : _ql.level) + '">' + _qBadge + '</div>' : '')
              + '<div class="card-name">' + albumNameEsc + '</div>'
              + '<div class="card-sub">' + artistEsc + (year ? ' · ' + year : '') + ' · ' + Tf('{0} 首', g.tracks.length) + ' · ' + durStr + '</div>'
              + '</div>');
          });
          // 分帧挂载：分批 insertAdjacentHTML、帧间让出，避免一次 innerHTML 上千张卡占满解析与布局
          var gridEl = document.createElement('div');
          gridEl.className = 'pl-album-grid';
          scrollContent.textContent = '';
          scrollContent.appendChild(gridEl);
          await new Promise(function(resolve) {
            var ci = 0;
            var pump = function() {
              if (ci >= cardHtmls.length) { resolve(); return; }
              var end = Math.min(cardHtmls.length, ci + 150);
              var buf = '';
              for (; ci < end; ci++) buf += cardHtmls[ci];
              gridEl.insertAdjacentHTML('beforeend', buf);
              setTimeout(pump, 0);
            };
            pump();
          });

          var cached = self._coverCache;
          scrollContent.querySelectorAll('.pl-album-card').forEach(function(card) {
            var album = card.dataset.album;
            var artist = card.dataset.artist;
            if (!album) return;
            var key = album + '|' + (artist || '');
            if (cached[key]) {
              self._applyPlCardCover(card.querySelector('.card-cover'), cached[key], card.dataset.path, key);
            }
          });

          if (self._plExpandedAlbum) {
            var expKey = self._plExpandedAlbum;
            requestAnimationFrame(function() {
              if (!self._plExpandedAlbum || self._plExpandedAlbum !== expKey) return;
              var expCard = null;
              scrollContent.querySelectorAll('.pl-album-card').forEach(function(c) {
                if (!expCard && c.dataset.album === expKey) expCard = c;
              });
              if (expCard && !expCard.classList.contains('expanded')) {
                self._togglePlAlbumCard(expCard);
              }
            });
          }

          self._plGridGen = (self._plGridGen || 0) + 1;
          if (self._plObserver) { self._plObserver.disconnect(); self._plObserver = null; }
          var allCards = scrollContent.querySelectorAll('.pl-album-card');
          self._plGridCards = allCards;
          self._plLookAt = 0;
          var gridRect = container.getBoundingClientRect();
          var preloadTop = gridRect.top - gridRect.height;
          var preloadBottom = gridRect.top + gridRect.height * 2;
          var visibleCards = [];
          allCards.forEach(function(card) {
            var cardRect = card.getBoundingClientRect();
            if (cardRect.bottom > preloadTop && cardRect.top < preloadBottom) visibleCards.push(card);
          });
          // fb2k:// 表按预读窗口惰性填充（只补没缓存的卡），不要建格时整列表预取（会把主线程卡几分钟）
          self._plUrlCache = new Map();
          if (visibleCards.length) self._batchLoadPlCovers(visibleCards);
          // 建格即把“下方两屏”也快速填上（只查 URL 表 + 批量补，不读盘）
          self._plGridLookahead(true);
          self._scheduleThumbPreheat();
          if (self._plGridIO) { self._plGridIO.disconnect(); self._plGridIO = null; }
          var pendingIO = new Set();
          // 视口集合只跟踪上下各 0.8 屏（200% 时快速滚动会让 IO 对几十张卡连续回调）
          self._plGridVisible = pendingIO;
          self._plGridIO = new IntersectionObserver(function(entries) {
            for (var i = 0; i < entries.length; i++) {
              if (entries[i].isIntersecting) pendingIO.add(entries[i].target);
              else pendingIO.delete(entries[i].target);
            }
            if (!pendingIO.size) return;
            if (self._plGridScrollTimer) return;
            self._plGridScrollTimer = setTimeout(function() {
              self._plGridScrollTimer = null;
              // 滚动中不再无限延后，只把节拍拉长（边滚边出图）
              self._armThumbWorker(self._recentScroll(300) ? 150 : 60);
            }, 180);
          }, { root: container, rootMargin: '80% 0px 80% 0px' });
          allCards.forEach(function(card) { self._plGridIO.observe(card); });
          self._startThumbWatchdog();
          self._installMemGuard();
          if (self._plGridScrollHandler) {
            container.removeEventListener('scroll', self._plGridScrollHandler);
            if (self._plGridScrollEl) {
              self._plGridScrollEl.removeEventListener('scroll', self._plGridScrollHandler);
              self._plGridScrollEl = null;
            }
          }
          self._plGridScrollHandler = function() {
            self._plScrollMovingAt = Date.now();
            self._armThumbWorker(300);
            // 每滚一拍补齐“下方两屏”的封面，滑进来时就是图
            self._plGridLookahead();
          };
          container.addEventListener('scroll', self._plGridScrollHandler, { passive: true });
          // 网格自身若成滚动容器（height:100% 等），需单独挂 scroll，否则预读不触发
          if (gridEl && gridEl !== container) {
            gridEl.addEventListener('scroll', self._plGridScrollHandler, { passive: true });
            self._plGridScrollEl = gridEl;
          }
          // 面板尺寸变化后等重排稳定再按新尺寸补一拍，否则按旧尺寸算（最大化后要滚动才出图）
          if (self._plGridResizeRO) { self._plGridResizeRO.disconnect(); self._plGridResizeRO = null; }
          if (typeof ResizeObserver === 'function') {
            self._plGridResizeRO = new ResizeObserver(function() {
              if (self._plGridResizeTimer) clearTimeout(self._plGridResizeTimer);
              self._plGridResizeTimer = setTimeout(function() {
                self._plGridResizeTimer = null;
                if (self._plViewMode !== 'albums' || !self._plGridCards) return;
                self._plLookAt = 0;
                self._plGridLookahead(true);
                self._armThumbWorker(150);
              }, 150);
            });
            self._plGridResizeRO.observe(container);
          }
          self._highlightPlayingInPlGrid(self.curTrack, !self._followOn());
          return;
        }

        var plHeader = $('#plHeader');
        if (plHeader) plHeader.style.display = '';
        if (this._plObserver) { this._plObserver.disconnect(); this._plObserver = null; }
        if (this._plGridIO) { this._plGridIO.disconnect(); this._plGridIO = null; }
        this._plGridVisible = null;
        this._plGridCards = null;
        this._plLookAt = 0;
        if (this._plLookRetry) { clearTimeout(this._plLookRetry); this._plLookRetry = null; }
        this._stopThumbWatchdog();
        this._thumbPreheatGen++;
        if (this._plGridResizeRO) { this._plGridResizeRO.disconnect(); this._plGridResizeRO = null; }
        if (this._plGridResizeTimer) { clearTimeout(this._plGridResizeTimer); this._plGridResizeTimer = null; }
        if (this._plGridScrollHandler && this._plContainer) {
          this._plContainer.removeEventListener('scroll', this._plGridScrollHandler);
          if (this._plGridScrollEl) {
            this._plGridScrollEl.removeEventListener('scroll', this._plGridScrollHandler);
            this._plGridScrollEl = null;
          }
          this._plGridScrollHandler = null;
        }
        if (this._plGridScrollTimer) { clearTimeout(this._plGridScrollTimer); this._plGridScrollTimer = null; }
        this._plTotalHeight = y;
        scrollContent.style.height = y + 'px';

        if (this._plScrollHandler) {
          container.removeEventListener('scroll', this._plScrollHandler);
        }
        var self = this;
        this._plScrollTicking = false;
        this._plScrollTimer = null;
        this._plScrollHandler = function() {
          self._plScrollMovingAt = Date.now();
          if (self._plScrollTicking) return;
          self._plScrollTicking = true;
          requestAnimationFrame(function() {
            self._renderPlVisible(self._plRenderItems);
            self._plScrollTicking = false;
          });
          clearTimeout(self._plScrollTimer);
          self._plScrollTimer = setTimeout(function() {
            self._lazyLoadCovers(self._plScrollContent);
          }, 300);
        };
        container.addEventListener('scroll', this._plScrollHandler);

        this._plRenderItems = items;
        this._renderPlVisible(items);
        var self2 = this;
        setTimeout(function() {
          if (!self2._plLayout || !container) return;
          var playIdx = -1;
          for (var i = 0; i < self2._plLayout.length; i++) {
            if (self2._plLayout[i].type === 'track' && self2._plLayout[i].isPlaying) {
              playIdx = i;
              break;
            }
          }
          if (playIdx >= 0 && self2._plAutoScrollPl !== self2.curPl && self2._followOn()) {
            self2._plAutoScrollPl = self2.curPl;
            var item = self2._plLayout[playIdx];
            var scrollTo = item.top - (container.clientHeight / 3);
            container.scrollTop = Math.max(0, scrollTo);
          }
        }, 50);
        setTimeout(function() {
          self._lazyLoadCovers(self._plScrollContent);
        }, 200);
      } catch (e) {  }
      finally { this._plRefreshing = false; }
    },
    // 重建行后按记录的指针坐标补回 :hover（Chromium 不会主动重判），否则悬停背景闪一下
    _installPlHoverFix: function(el) {
      if (!el || el.__fpPlHoverFix) return;
      el.__fpPlHoverFix = true;
      var self = this;
      self._plPtr = null;
      self._plHoverFixEl = null;
      el.addEventListener('mousemove', function(ev) {
        self._plPtr = { x: ev.clientX, y: ev.clientY };
        if (self._plHoverFixEl) {
          self._plHoverFixEl.classList.remove('hover');
          self._plHoverFixEl = null;
        }
      }, { passive: true });
      el.addEventListener('mouseleave', function() {
        self._plPtr = null;
        if (self._plHoverFixEl) {
          self._plHoverFixEl.classList.remove('hover');
          self._plHoverFixEl = null;
        }
      });
    },
    _applyPlHoverFix: function() {
      var p = this._plPtr;
      if (!p || !this._plScrollContent) return;
      var el = document.elementFromPoint(p.x, p.y);
      var tr = el && el.closest ? el.closest('.pl-track') : null;
      if (tr && tr.parentElement !== this._plScrollContent) tr = null;
      var prev = this._plHoverFixEl;
      if (prev && prev !== tr) prev.classList.remove('hover');
      if (tr) {
        tr.classList.add('hover');
        this._plHoverFixEl = tr;
      } else {
        this._plHoverFixEl = null;
      }
    },
    _renderPlVisible(items) {
      var container = this._plContainer;
      var scrollContent = this._plScrollContent;
      if (!this._plLayout || !container || !scrollContent) return;

      var scrollTop = container.scrollTop;
      var viewH = container.clientHeight;
      var dir = this._plLastScrollTop > scrollTop ? 'up' : 'down';
      this._plLastScrollTop = scrollTop;
      var extra = dir === 'down' ? scrollTop + viewH * 2 + 300 : scrollTop - viewH - 300;
      var startY = Math.max(0, dir === 'down' ? scrollTop - 200 : extra);
      var endY = dir === 'down' ? extra : scrollTop + viewH + 200;

      function findFirst(arr, val) { var lo=0,hi=arr.length; while(lo<hi){var m=(lo+hi)>>1;if(arr[m].top+arr[m].height<val)lo=m+1;else hi=m;} return lo; }
      function findLast(arr, val) { var lo=0,hi=arr.length; while(lo<hi){var m=(lo+hi)>>1;if(arr[m].top<val)lo=m+1;else hi=m;} return lo-1; }
      var firstIdx = findFirst(this._plLayout, startY);
      var lastIdx = findLast(this._plLayout, endY);
      if (firstIdx < 0) firstIdx = 0;
      if (lastIdx >= this._plLayout.length) lastIdx = this._plLayout.length - 1;
      if (firstIdx > lastIdx) { scrollContent.innerHTML = ''; return; }

      var html = '';
      for (var i = firstIdx; i <= lastIdx; i++) {
        var item = this._plLayout[i];
        if (item.type === 'group') {
          var chevClass = item.collapsed ? 'grp-chevron collapsed' : 'grp-chevron';
          var durStr = fmtTimeLong(item.duration);
          html += '<div class="pl-group-header" style="top:' + item.top + 'px;height:' + item.height + 'px"'
            + ' data-album="' + item.album.replace(/"/g, '&quot;') + '"'
            + ' data-artist="' + String(item.artistRaw != null ? item.artistRaw : (item.artist || '')).replace(/"/g, '&quot;') + '"'
            + ' data-cover="' + (item.coverPath || '').replace(/"/g, '&quot;') + '"'
            + ' data-collapsed="' + (item.collapsed ? '1' : '0') + '">'
            + '<div class="grp-content">'
            + '<span class="' + chevClass + '">▶</span>'
            + '<img class="grp-cover" src="" alt="" decoding="async" width="30" height="30" style="display:none">'
            + '<span class="grp-icon">♫</span>'
            + (item.folderSegs && item.folderSegs.length
              ? '<span class="grp-name grp-path" title="' + escapeHtml(item.folderFull || '') + '">' + item.folderSegs.map(function(sg, si, arr) {
                  var cls = arr.length === 1 ? 'seg-last' : (si === 0 ? 'seg-first' : (si === arr.length - 1 ? 'seg-last' : 'seg-mid'));
                  return '<span class="grp-seg ' + cls + '">' + escapeHtml(sg) + '</span>';
                }).join('<span class="grp-sep">/</span>') + '</span>'
              : '<span class="grp-name">' + escapeHtml(item.albumName || item.album) + '</span>')
            + '<span class="grp-artist">' + escapeHtml(item.artist) + '</span>'
            + '<span class="grp-year">' + escapeHtml(item.year) + '</span>'
            + '<span class="grp-count">' + Tf('{0} 首', item.count) + ' · ' + durStr + '</span>'
            + '</div></div>';
        } else {
          var isSel = this._plSelected && this._plSelected[item.index];
          var pCls = 'pl-track';
          if (item.isPlaying) pCls += ' playing';
          if (isSel) pCls += ' selected';
          // 行数据取布局项自带的曲目对象；不能用 items[item.index]——index 是播放列表里的原始位置，
          // 而 items 已按表头排序/过滤重排，两者错位会让专辑/年份/流派等列显示成别的曲目
          var raw = item.rec || (items && items[item.index]) || null;
          var cols = this._plColumns || ['index','title','artist','duration'];
          var leftCols = '';
          var self = this;
          var rowSavedAligns = this._loadPlColAligns();
          cols.forEach(function(cid) {
            var val = '', cls = 'col-' + cid, inlineStyle = '';
            var def = self._allColDefs.find(function(d) { return d.id === cid; });
            var align = (rowSavedAligns && rowSavedAligns[cid]) || (def && def.align) || 'left';
            if (align) {
              var pad = align === 'left' ? 'padding-left:2px;' : (align === 'right' ? 'padding-right:2px;' : '');
              inlineStyle = ' style="text-align:' + align + ';' + pad + '"';
            }
            if (cid === 'index') {
              var idxStr = item.trackNumber ? String(item.trackNumber).padStart(2, '0') : '';
              val = item.isPlaying ? '▶' : idxStr;
            } else if (cid === 'title') { val = item.title;
            } else if (cid === 'artist') { val = item.artist;
            } else if (cid === 'duration') { val = fmtTime(item.duration);
            } else if (cid === 'album' && raw) { val = raw.album || '';
            } else if (cid === 'year' && raw) { val = (raw.date || '').substr(0,4);
            } else if (cid === 'genre' && raw) { val = raw.genre || '';
            } else if (cid === 'albumArtist' && raw) { val = raw.albumArtist || raw.artist || '';
            } else if (cid === 'filename') { val = self._basenameNoExt(item.path || (raw && (raw.absolutePath || raw.path)));
            } else if (cid === 'format') { val = self._codecShort((raw && raw.codec) || '');
            } else if (cid === 'bitrate') {
              val = (raw && raw.bitrate != null) ? Math.round(raw.bitrate) + ' kbps' : '';
            } else if (cid === 'rating') {
              var rPath = item.path || (raw && (raw.absolutePath || raw.path)) || '';
              var cachedR = self._ratingCache && self._ratingCache[rPath] != null ? self._ratingCache[rPath] : 0;
              val = self._ratingHtml(cachedR);
            }
            else if (raw && raw[cid]) { val = raw[cid]; }
            var brMark = (cid === 'format' || cid === 'bitrate' || cid === 'rating')
              ? ' data-kind="' + cid + '" data-path="' + (item.path || '').replace(/"/g, '&quot;') + '"' : '';
            var escaped = ('' + val).replace(/"/g, '&quot;');
            leftCols += '<span class="' + cls + '" data-col="' + cid + '"' + brMark + inlineStyle + '>' + escaped + '</span>';
          });
          html += '<div class="' + pCls + '" style="top:' + item.top + 'px;height:' + item.height + 'px"'
            + ' data-idx="' + item.index + '"'
            + ' data-path="' + item.path.replace(/"/g, '&quot;') + '">'
            + '<span class="pl-left">' + leftCols + '</span>'
            + '</div>';
        }
      }
      scrollContent.innerHTML = html;
      this._applyPlHoverFix();
      this._lazyLoadStreamMeta();
      var cache = this._coverCache;
      scrollContent.querySelectorAll('.pl-group-header[data-cover]').forEach(function(el) {
        var path = el.getAttribute('data-cover');
        var url = cache[path];
        if (url) {
          var img = el.querySelector('.grp-cover');
          var icon = el.querySelector('.grp-icon');
          if (img) {
            img.onerror = function() { img.style.display = 'none'; if (icon) icon.style.display = 'inline-flex'; };
            img.src = url; img.style.display = '';
          }
          if (icon) icon.style.display = 'none';
        }
      });
      scrollContent.querySelectorAll('.music-card[data-album]').forEach(function(el) {
        var key = (el.getAttribute('data-album') || '') + '|' + (el.getAttribute('data-artist') || '');
        var url = cache[key];
        if (url) {
          var coverEl = el.querySelector('.card-cover');
          if (coverEl) coverEl.innerHTML = '<img src="' + url + '" alt="" decoding="async" onerror="this.parentElement.textContent=\'♫\'">';
        }
      });
      var self = this;
      scrollContent.querySelectorAll('.pl-group-header[data-cover]').forEach(function(el) {
        var p = el.getAttribute('data-cover');
        if (p && !cache[p]) self._lazyLoadPlCover(el);
      });
    },
    _plSearch(q) {
      this._plSearchQuery = q || '';
      this._plSearchMatches = {};
      this._plSearchOrder = [];
      this._plSearchCurrent = -1;
      this.refreshPl();
      if (this._plContainer) this._plContainer.scrollTop = 0;
    },
    _plSearchNext() {
      if (!this._plLayout || !this._plContainer) return;
      var tracks = this._plLayout.filter(function(it) { return it.type === 'track'; });
      if (!tracks.length) return;
      var scrollTop = this._plContainer.scrollTop;
      var viewH = this._plContainer.clientHeight;
      var next = null;
      for (var i = 0; i < tracks.length; i++) {
        if (tracks[i].top > scrollTop + 10) { next = tracks[i]; break; }
      }
      if (!next) next = tracks[0];
      this._plContainer.scrollTop = Math.max(0, next.top - 60);
    },
    _scrollToPlTrack(rawIndex) {
      if (!this._plLayout || !this._plContainer) return;
      for (var i = 0; i < this._plLayout.length; i++) {
        var it = this._plLayout[i];
        if (it.type === 'track' && it.index === rawIndex) {
          this._plContainer.scrollTop = Math.max(0, it.top - 60);
          break;
        }
      }
    },
    _plCurPlayKey: function() {
      const abs = (this.curTrack && (this.curTrack.absolutePath || this.curTrack.path)) || '';
      var sub = this.curTrack ? this.curTrack.subsong : null;
      if ((sub == null || isNaN(sub)) && this.curTrack) {
        const m = /\|subsong:(\d+)/i.exec(String(this.curTrack.handle || this.curTrack.fullPath || this.curTrack.id || '') + '|' + abs);
        if (m) sub = parseInt(m[1], 10);
      }
      return this._normPlKey(abs, sub);
    },
    _mkPlTrackItem: function(t, trackIdx, albumKey, curPlayKey) {
      const isP = !!(curPlayKey && (curPlayKey === this._plTrackPlayKey(t)));
      const tName = ((t.title || '').trim() || '').replace(/^未知$/, '');
      const tRaw = t.path || t.absolutePath || '';
      const tFallback = tName || String(tRaw).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || '未知';
      const rawIdx = (t._rawIndex != null) ? t._rawIndex : trackIdx;
      return {
        type: 'track', top: 0, height: 28,
        album: albumKey, index: rawIdx, rec: t,
        isPlaying: isP,
        playKey: this._plTrackPlayKey(t),
        title: tFallback,
        artist: t.artist || '',
        duration: t.duration || 0,
        trackNumber: t.trackNumber,
        path: tRaw,
      };
    },
    // 折叠/展开只做本地重排，不走 refreshPl（那会整表重建并自动滚到正在播放，连点位置乱跳）
    _rebuildPlLayoutListMode: function() {
      var items = this._plItems || [];
      var groups = this._plGroups || {};
      var container = this._plContainer;
      var scrollContent = this._plScrollContent;
      if (!container || !scrollContent) return;
      var self = this;
      var curPlayKey = this._plCurPlayKey();
      var y = 0;
      this._plLayout = [];
      var useGrouping = (this._plGroupBy || 'album') !== 'none' && !this._plSearchQuery;
      if (useGrouping) {
        if (this._plSortBy === 'date') {
          Object.keys(groups).forEach(function(k) {
            if (groups[k]._dateVal === undefined) groups[k]._dateVal = self._plGroupMinDate(groups[k], items);
          });
        }
        var albumKeys = Object.keys(groups).sort(this._plGroupComparator(groups));
        albumKeys.forEach(function(albumKey) {
          var g = groups[albumKey];
          var ft = items[g.tracks[0]];
          var isCollapsed = !!(self._plCollapsed && self._plCollapsed.has(albumKey));
          self._plLayout.push({
            type: 'group', top: y, height: 65,
            album: albumKey, albumName: g.album, artist: g.artist, artistRaw: g.artistRaw,
            folderSegs: g._segs, folderFull: g._segsFull,
            year: (ft && ft.date) ? ft.date.substr(0, 4) : '',
            count: g.tracks.length,
            duration: g.tracks.reduce(function(s, i) { return s + ((items[i] && items[i].duration) || 0); }, 0),
            coverPath: ft ? (ft.absolutePath || ft.path) : '',
            collapsed: isCollapsed,
          });
          y += 65;
          if (!isCollapsed) {
            g.tracks.forEach(function(trackIdx) {
              var it = self._mkPlTrackItem(items[trackIdx], trackIdx, albumKey, curPlayKey);
              it.top = y;
              y += 28;
              self._plLayout.push(it);
            });
          }
        });
      } else {
        items.forEach(function(t, i) {
          var it = self._mkPlTrackItem(t, i, '', curPlayKey);
          it.top = y;
          y += 28;
          self._plLayout.push(it);
        });
      }
      this._plTotalHeight = y;
      scrollContent.style.height = y + 'px';
      this._plRenderItems = items;
      this._renderPlVisible(items);
    },
    _togglePlGroup(groupEl) {
      var album = groupEl.dataset.album;
      if (!album) return;
      if (!this._plCollapsed) this._plCollapsed = new Set();
      var isCollapsed = this._plCollapsed.has(album);
      if (isCollapsed) this._plCollapsed.delete(album);
      else this._plCollapsed.add(album);
      this._savePlCollapsed();
      if (this._plViewMode === 'albums' || !this._plLayout || !this._plItems) {
        this.refreshPl();
        return;
      }
      this._rebuildPlLayoutListMode();
    },
    _shortFolderHash: function(p) {
      var s = String(p || '').toLowerCase();
      var h = 2166136261;
      for (var i = 0; i < s.length; i++) {
        h = (h ^ s.charCodeAt(i)) >>> 0;
        h = (h * 16777619) >>> 0;
      }
      return h.toString(36);
    },
    // 兼容旧数据：把 "专辑||艺术家||完整路径" 归一成短哈希键
    _compactAlbumKey: function(k) {
      var s = String(k || '');
      var parts = s.split('||');
      if (parts.length < 3) return s;
      var path = parts.slice(2).join('||');
      if (!/[\\\/:]/.test(path)) return s;
      return parts[0] + '||' + parts[1] + '||' + this._shortFolderHash(path);
    },
    _savePlCollapsed() {
      var savedFold = {};
      try { savedFold = JSON.parse(localStorage.getItem('fb2k_pl_collapsed') || '{}') || {}; } catch (e) {}
      var self = this;
      var plCount = 0;
      try { plCount = fb.playlist.getCount(); } catch (e) { plCount = 0; }
      var out = {};
      Object.keys(savedFold).forEach(function(k) {
        if (k.indexOf('auto_') === 0) { out[k] = savedFold[k]; return; }
        var idx = parseInt(k, 10);
        if (plCount && !isNaN(idx) && idx > plCount) return;   // 丢弃已删除的播放列表
        var v = savedFold[k];
        if (Array.isArray(v)) {
          out[k] = v.map(function(x) { return self._compactAlbumKey(x); });
        } else {
          out[k] = v;
        }
      });
      out[this.curPl] = this._plCollapsed ? Array.from(this._plCollapsed).map(function(x) { return self._compactAlbumKey(x); }) : [];
      out['auto_' + this.curPl] = !!this._plAutoExpand;
      try { localStorage.setItem('fb2k_pl_collapsed', JSON.stringify(out)); } catch (e) {}
    },
    _plCollapseAll() {
      if (!this._plCollapsed) this._plCollapsed = new Set();
      var keys = [];
      (this._plLayout || []).forEach(function(it) {
        if (it.type === 'group' && keys.indexOf(it.album) < 0) keys.push(it.album);
      });
      if (!keys.length && this._plGroups) keys = Object.keys(this._plGroups);
      var self = this;
      keys.forEach(function(k) { self._plCollapsed.add(k); });
      this._plAutoExpand = true;
      this._savePlCollapsed();
      // 与单个分组折叠同一路径：只本地重排，不走 refreshPl（整表重建会滚到正在播放，期间点击落空）
      if (this._plViewMode === 'albums' || !this._plLayout || !this._plItems) {
        this.refreshPl();
        return;
      }
      this._rebuildPlLayoutListMode();
    },
    _plExpandAll() {
      if (this._plCollapsed) this._plCollapsed.clear();
      this._plAutoExpand = false;
      this._savePlCollapsed();
      if (this._plViewMode === 'albums' || !this._plLayout || !this._plItems) {
        this.refreshPl();
        return;
      }
      this._rebuildPlLayoutListMode();
    },
    _lazyLoadPlCard: async function(card) {
      var album = card && card.dataset && card.dataset.album;
      var artist = card && card.dataset && card.dataset.artist;
      var firstPath = card && card.dataset && card.dataset.path;
      if (!album) return;
      if (firstPath && this._coverMissing[firstPath]) return;
      var key = album + '|' + (artist || '');
      if (this._coverCache[key]) {
        this._applyPlCardCover(card.querySelector('.card-cover'), this._coverCache[key], firstPath, key);
        return;
      }
      if (firstPath) {
        try {
          var dataUrl = await this._readThumbCache(album, artist, firstPath);
          if (dataUrl) {
            this._coverCacheSet(key, dataUrl);
            this._applyPlCardCover(card.querySelector('.card-cover'), dataUrl, firstPath, key);
            return;
          }
        } catch (e) {}
      }
      if (!firstPath) return;
      var self = this;
      if (!self._plCoverSlots) self._plCoverSlots = 0;
      while (self._plCoverSlots >= 4) {
        await new Promise(function(r) { setTimeout(r, 200); });
      }
      self._plCoverSlots++;
      try {
        var urls = await getFb2kCoverUrlBatch([firstPath], 'front', 250);
        var u0 = urls && urls[0];
        if (!u0) u0 = await self._fbAlbumArtUrl(firstPath);
        if (u0) {
          self._coverCacheSet(key, u0);
          self._applyPlCardCover(card.querySelector('.card-cover'), u0, firstPath, key);
          self._enqueueThumbWrite(album, artist, card);
        }
      } catch (e) {
      } finally {
        self._plCoverSlots--;
      }
    },
    _plCoverPending: null,
    _plCoverFlushTimer: null,
    _plBatchBusy: false,
    _plFetchAt: 0,
    _recentScroll: function(ms) {
      return Date.now() - (this._plScrollMovingAt || 0) < ms;
    },
    _armPlCoverFlush: function() {
      var self = this;
      if (this._plCoverFlushTimer) return;
      this._plCoverFlushTimer = setTimeout(function() {
        self._plCoverFlushTimer = null;
        // 滚动中不再挂起等待，只等上批结束（用户要求“边滚边加载”）
        if (self._plBatchBusy) { self._armPlCoverFlush(); return; }
        var set = self._plCoverPending;
        self._plCoverPending = null;
        if (!set || !set.size) return;
        var arr = Array.from(set).filter(function(c) { return c.isConnected; });
        if (arr.length) self._batchLoadPlCovers(arr);
      }, 250);
    },
    // 滚动预读窗口保证“上方半屏 + 下方两屏”内封面已有图，每拍只走快路径（URL 表 + 24 条批量补），不读盘
    _plGridCards: null,
    _plLookAt: 0,
    _plGridLookahead: function(force) {
      var ctn = this._plContainer;
      var cards = this._plGridCards;
      if (!ctn || !cards || !cards.length) return;
      if (this._plViewMode !== 'albums') return;
      var now = Date.now();
      if (!force && now - (this._plLookAt || 0) < 120) return;
      if (this._plBatchBusy) {
        // 有批次在读就先标记，这批结束再来一拍（否则连续滚动每次都被“忙”挡回，预读失效）
        if (!this._plLookRetry) {
          var selfR = this;
          this._plLookRetry = setTimeout(function() {
            selfR._plLookRetry = null;
            if (selfR._plViewMode === 'albums') selfR._plGridLookahead();
          }, 140);
        }
        return;
      }
      if (this._plLookRetry) { clearTimeout(this._plLookRetry); this._plLookRetry = null; }
      this._plLookTries = 0;
      this._plLookAt = now;
      var first = cards[0];
      var gridEl = first && first.parentNode;
      if (!gridEl) return;
      var cs = window.getComputedStyle(gridEl);
      var cols = 1;
      if (cs && cs.gridTemplateColumns && cs.gridTemplateColumns !== 'none') {
        var toks = String(cs.gridTemplateColumns).trim().split(/\s+/);
        if (toks.length) cols = toks.length;
      }
      var n = cards.length;
      var cbox = ctn.getBoundingClientRect();
      var H = ctn.clientHeight || 1;
      // 锚点用二分查真实 rect，不靠“离屏卡+估算行距”反推视口行号（大面板误差大，会漏预读）
      var lo = 0, hi = n - 1;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        var mr = cards[mid].getBoundingClientRect();
        if (mr.bottom > cbox.top) hi = mid; else lo = mid + 1;
      }
      var anchor = cards[lo];
      if (!anchor) return;
      var abox = anchor.getBoundingClientRect();
      if (!(abox.height > 0)) return;
      var rowGap = parseFloat(cs.rowGap || cs.gridRowGap) || 0;
      var rowH = abox.height + rowGap;
      if (!(rowH > 0)) return;
      var perScreen = Math.max(1, Math.ceil(H / rowH));
      var anchorRow = Math.floor(lo / cols);
      var rows = Math.ceil(n / cols);
      var r0 = Math.max(0, anchorRow - Math.floor(perScreen * 0.5));
      var r1 = Math.min(rows - 1, anchorRow + perScreen * 2 + 1);
      if (r1 < r0) return;
      var idxs = [];
      for (var rr = r0; rr <= r1; rr++) {
        for (var cc = 0; cc < cols; cc++) {
          var ii = rr * cols + cc;
          if (ii < n && cards[ii] && cards[ii].isConnected) idxs.push(ii);
        }
      }
      if (!idxs.length) return;
      // 越近越先补：两屏窗口可能上百张，一次全派会读好几秒，其余下一拍继续
      idxs.sort(function(x, y) {
        var ax = Math.abs(Math.floor(x / cols) - anchorRow);
        var ay = Math.abs(Math.floor(y / cols) - anchorRow);
        if (ax !== ay) return ax - ay;
        return x - y;
      });
      var cap = Math.max(24, cols * 6);
      var win = [];
      for (var w = 0; w < idxs.length && w < cap; w++) win.push(cards[idxs[w]]);
      if (win.length) this._batchLoadPlCovers(win, false, false, true);
    },
    // fb2k:// 表按预读窗口惰性填充（null 表示宿主解析不出），只给无本地缩略图的卡兜底，绝不整列表预取
    _plUrlCache: null,
    _batchLoadPlCovers: async function(cards, force, upgrade, fastOnly) {
      if (!cards || !cards.length) return;
      // 两阶段：滚动中只读本地缩略图、缺的拼 fb2k://；停稳后换磁盘缩略图 / getForTrack 真实字节并落盘（force 跳过稳定节流）
      if (this._plBatchBusy) {
        this._queuePlCoverPending(cards);
        return;
      }
      var wait = 0;
      if (!force && this._recentScroll(150)) {
        var gap = 80 - (Date.now() - (this._plFetchAt || 0));
        if (gap > 0) wait = gap;
      }
      this._plBatchBusy = true;
      this._plFetchAt = Date.now();
      try {
        if (wait) await new Promise(function(r) { setTimeout(r, wait); });
        await this._runPlCoverBatch(cards, force, upgrade, fastOnly);
      } catch (e) {
      } finally {
        this._plBatchBusy = false;
      }
    },
    _queuePlCoverPending: function(cards) {
      if (!cards || !cards.length) return;
      if (!this._plCoverPending) this._plCoverPending = new Set();
      for (var i = 0; i < cards.length; i++) this._plCoverPending.add(cards[i]);
      this._armPlCoverFlush();
    },
    _runPlCoverBatch: async function(cards, force, upgrade, fastOnly) {
      var self = this;
      var todo = [];
      cards.forEach(function(card) {
        var coverEl = card.querySelector('.card-cover');
        if (!coverEl) return;
        var exImg = coverEl.querySelector('img');
        if (exImg) {
          // 只有升级阶段才处理已上屏的图：且仅限滚动阶段临时挂上的 fb2k://
          if (!upgrade) return;
          if (String(exImg.getAttribute('src') || '').indexOf('fb2k://') !== 0) return;
        }
        var album = card.dataset.album;
        var artist = card.dataset.artist || '';
        var firstPath = card.dataset.path;
        if (!album || !firstPath) return;
        if (self._coverMissing[firstPath]) return;
        var key = album + '|' + artist;
        if (self._coverCache[key]) {
          self._applyPlCardCover(coverEl, self._coverCache[key], firstPath, key);
          return;
        }
        todo.push({ card: card, key: key, artist: artist, path: firstPath });
      });
      if (!todo.length) return;
      // 滚动阶段先回读本地缩略图，未命中再查 URL 表（零 IPC），最后批量补；结果写回表避免重复宿主调用
      if (!force && (fastOnly || this._recentScroll(120))) {
        // 缓存优先：先回读落盘的 250px 缩略图（不碰 NAS 原图），确实没有才退 fb2k://；每批有时间预算，没补完下一拍继续
        var tBudget = Date.now() + (this._recentScroll(120) ? 900 : 1600);
        var rest = [];
        for (var t0 = 0; t0 < todo.length; t0 += 6) {
          if (Date.now() > tBudget) break;
          var tchunk = todo.slice(t0, t0 + 6);
          var hits = await Promise.all(tchunk.map(function(e) {
            var alb = e.card.dataset.album;
            var mc = self._thumbMissAt || (self._thumbMissAt = {});
            // 没缓存的专辑短时间内不再重复读盘（下一拍窗口会再次经过同一批卡）
            if (mc[e.path] && Date.now() - mc[e.path] < 60000) return e;
            return self._readThumbCache(alb, e.artist, e.path).then(function(dataUrl) {
              if (!dataUrl) { mc[e.path] = Date.now(); return e; }
              self._coverCacheSet(e.key, dataUrl);
              self._applyPlCardCover(e.card.querySelector('.card-cover'), dataUrl, e.path, e.key);
              return null;
            }).catch(function() { return e; });
          }));
          for (var hi = 0; hi < hits.length; hi++) if (hits[hi]) rest.push(hits[hi]);
        }
        if (!rest.length) return;
        todo = rest;
        var miss = [];
        todo.forEach(function(e) {
          if (self._plUrlCache && self._plUrlCache.has(e.path)) {
            var cu = self._plUrlCache.get(e.path);
            if (cu) self._setPlCardSrc(e.card, cu);
            return;
          }
          miss.push(e);
        });
        for (var f = 0; f < miss.length; f += 24) {
          if (Date.now() > tBudget) break;
          var fchunk = miss.slice(f, f + 24);
          var furls = await getFb2kCoverUrlBatch(fchunk.map(function(e) { return e.path; }), 'front', 250);
          for (var fi = 0; fi < fchunk.length; fi++) {
            var fu = furls && furls[fi];
            if (self._plUrlCache) self._plUrlCache.set(fchunk[fi].path, fu || null);
            if (fu) self._setPlCardSrc(fchunk[fi].card, fu);
          }
          if (self._recentScroll(120)) await new Promise(function(r) { setTimeout(r, 20); });
        }
        return;
      }
      var remaining = [];
      // 每次只读一小批缩略图并让出主线程，滚动中批大小降到 4 并插入间隔，保证边滚边出图
      for (var r0 = 0; r0 < todo.length; ) {
        var rn = self._recentScroll(120) ? 4 : 10;
        var rslice = todo.slice(r0, r0 + rn);
        r0 += rn;
        var results = await Promise.all(rslice.map(function(entry) {
          var alb = entry.card.dataset.album;
          return self._readThumbCache(alb, entry.artist, entry.path).then(function(dataUrl) {
            if (dataUrl) {
              self._coverCacheSet(entry.key, dataUrl);
              self._applyPlCardCover(entry.card.querySelector('.card-cover'), dataUrl, entry.path, entry.key);
              return null;
            }
            return entry;
          });
        }));
        results.forEach(function(e) { if (e) remaining.push(e); });
        await new Promise(function(r) { setTimeout(r, self._recentScroll(120) ? 40 : 0); });
      }
      if (!remaining.length) return;
      for (var s = 0; s < remaining.length; ) {
        var sn = this._recentScroll(120) ? 4 : 10;
        var chunk = remaining.slice(s, s + sn);
        s += sn;
        var urls = await getFb2kCoverUrlBatch(chunk.map(function(e) { return e.path; }), 'front', 250);
        for (var ci = 0; ci < chunk.length; ci++) {
          var entry = chunk[ci];
          var url = urls[ci];
          if (!url) {
            // 引擎解析不出时改问专辑封面管理器（同“专辑封面”设置模板），再退到本地落盘缩略图
            url = await self._fbAlbumArtUrl(entry.path);
            if (url) {
              var pk = Object.keys(self._pendingPixels);
              while (pk.length >= 8) { delete self._pendingPixels[pk.shift()]; }
              self._pendingPixels[entry.path] = url;
            }
            if (!url) url = await self._readThumbAsDataUrl(entry.path);
            if (!url) { self._noteCoverFail(entry.path, 3); continue; }
          }
          self._clearCoverFail(entry.path);
          self._coverCacheSet(entry.key, url);
          self._applyPlCardCover(entry.card.querySelector('.card-cover'), url, entry.path, entry.key);
          self._enqueueThumbWrite(entry.card.dataset.album, entry.artist, entry.card);
        }
        await new Promise(function(r) { setTimeout(r, self._recentScroll(120) ? 60 : 16); });
      }
    },
    // 走专辑封面管理器（“专辑封面”模板：front.* / cover.* / %filename%.* / %album%.* / folder.* / Artwork\cover.* 等）
    _fbAlbumArtUrl: async function(firstPath) {
      try {
        var r = await _withTimeout(fb.artwork.getForTrack(firstPath, 'front'), 4000, null);
        if (r && r.success !== false && r.available !== false &&
            r.dataUrl && String(r.dataUrl).indexOf('data:image/') === 0) {
          return String(r.dataUrl);
        }
      } catch (e) { }
      return null;
    },
    // 批量接口取不到封面时的兜底：回读我们自己落盘的缩略图（标签键优先，或目录哈希键）
    _readThumbAsDataUrl: async function(firstPath) {
      try {
        var dir = await _getThumbDir();
        if (!dir) return null;
        var cands = [];
        var tk = await this._eoleCacheKey('', '', firstPath);
        if (tk) cands.push(tk);
        var folder = this._extractPlFolder(firstPath);
        if (folder) cands.push('p' + this._shortFolderHash(folder) + '.jpg');
        for (var i = 0; i < cands.length; i++) {
          var cp = dir + cands[i];
          var ex = await _withTimeout(fb.file.exists(cp), 2000, null);
          if (!ex || !ex.exists) continue;
          var fr = await _withTimeout(fb.file.read(cp, { encoding: 'binary' }), 3000, null);
          if (fr && fr.content && fr.content.length > 200) return 'data:image/jpeg;base64,' + fr.content;
        }
      } catch (e) { }
      return null;
    },
    _refreshPlCardImage: async function(card) {
      if (!card) return;
      var album = card.dataset.album;
      var artist = card.dataset.artist || '';
      var firstPath = card.dataset.path || '';
      if (!album) return;
      var key = album + '|' + artist;
      if (firstPath) {
        try {
          var dir = await _getThumbDir();
          var cacheKey = await this._eoleCacheKey(album, artist, firstPath);
          if (dir && cacheKey) {
            var cachePath = dir + cacheKey;
            var ex = await fb.file.exists(cachePath).catch(function() { return null; });
            if (ex && ex.exists) await fb.file.delete(cachePath);
          }
        } catch (e) {  }
      }
      this._coverCacheDelete(key);
      if (firstPath) {
        delete this._coverMissing[firstPath];
        var lruKey = firstPath + '|front|250';
        if (_coverLru.has(lruKey)) _coverLru.delete(lruKey);
      }
      var rawUrl = null;
      try {
        var r = await fb.artwork.getForTrack(firstPath, 'front');
        if (r && r.available !== false && r.dataUrl && String(r.dataUrl).indexOf('data:image/') === 0) rawUrl = r.dataUrl;
      } catch (e) {  }
      var coverEl = card.querySelector('.card-cover');
      if (!rawUrl) {
        if (coverEl) coverEl.innerHTML = '♫';
        toast('刷新失败：未能读取封面', 'error');
        return;
      }
      var smallUrl = await new Promise(function(resolve) {
        var img = new Image();
        var timer = setTimeout(function() { resolve(null); }, 8000);
        img.onload = function() {
          clearTimeout(timer);
          try {
            var c = document.createElement('canvas');
            c.width = 250; c.height = 250;
            c.getContext('2d').drawImage(img, 0, 0, 250, 250);
            resolve(c.toDataURL('image/jpeg', 0.75));
          } catch (e) {  resolve(null); }
        };
        img.onerror = function() { clearTimeout(timer); resolve(null); };
        img.src = rawUrl;
      });
      if (smallUrl) {
        try {
          var dir2 = await _getThumbDir();
          var kk2 = await this._thumbKeyFor(album, artist, firstPath);
          var ck2 = kk2 && kk2.key;
          if (dir2 && ck2) {
            var b64 = smallUrl.replace(/^data:image\/jpeg;base64,/, '');
            await fb.file.write(dir2 + ck2, 'base64:' + b64, { encoding: 'binary' });
          }
        } catch (e) {  }
        this._coverCacheSet(key, smallUrl);
      } else {
        this._coverCacheSet(key, rawUrl);
      }
      if (coverEl) {
        coverEl.innerHTML = '';
        var im = document.createElement('img');
        im.src = this._coverCache[key];
        im.alt = '';
        im.decoding = 'async';
        im.onerror = function() { this.parentElement.textContent = '♫'; };
        coverEl.appendChild(im);
      }
      this._syncCoverToList(album, artist, firstPath, this._coverCache[key]);
    },
    _rowByPath: function(path) {
      var arr = this._plItems;
      if (!path || !arr) return null;
      if (this._rowMapSrc !== arr || this._rowMapLen !== arr.length) {
        var m = new Map();
        for (var i = 0; i < arr.length; i++) {
          var t = arr[i], p = t && (t.absolutePath || t.path);
          if (p && !m.has(p)) m.set(p, t);
        }
        this._rowMap = m; this._rowMapSrc = arr; this._rowMapLen = arr.length;
      }
      return this._rowMap.get(path) || null;
    },
    // 列表视图的专辑头封面按“曲目路径”缓存，网格卡片按“专辑|艺术家”缓存，两处互不相通；
    // 刷新封面后把新图同步到列表缓存（含同专辑的其它分组封面路径），并更新当前可见的专辑头
    _syncCoverToList: function(album, artist, firstPath, url) {
      var paths = {};
      if (firstPath) paths[firstPath] = true;
      (this._plLayout || []).forEach(function(it) {
        if (it && it.type === 'group' && it.coverPath && it.album === album) paths[it.coverPath] = true;
      });
      var self = this;
      Object.keys(paths).forEach(function(p) {
        delete self._coverMissing[p];
        var lk = p + '|front|250';
        if (_coverLru.has(lk)) _coverLru.delete(lk);
        if (url) {
          self._coverCacheSet(p, url);
          var live = self._findLiveCoverEl(p);
          if (live) self._applyPlCover(live, url, p);
        } else {
          self._coverCacheDelete(p);
        }
      });
    },
    // 列表视图专辑头右键“刷新此图”：复用网格卡片的刷新流程（删缓存文件、重读封面、写回缩略图），再同步列表
    _refreshPlGroupCover: function(headerEl) {
      if (!headerEl) return;
      var pseudo = {
        dataset: {
          album: headerEl.getAttribute('data-album') || '',
          artist: headerEl.getAttribute('data-artist') || '',
          path: headerEl.getAttribute('data-cover') || ''
        },
        querySelector: function() { return null; }
      };
      return this._refreshPlCardImage(pseudo);
    },
    // 添加文件 / 添加文件夹：按钮与快捷键（O / Ctrl+O）共用。加到当前选中的播放列表；
    // 若此刻不在播放列表页（快捷键可在任意页触发），添加成功后切到播放列表页以便看到结果
    // 添加文件的后备实现（对话框 + playlist.addPaths）：只在找不到 foobar2000 菜单命令时使用
    _plAddFilesLegacy: async function() {
      try {
        const r = await invoke('dialog.openFile', { multiple: true });
        if (r?.canceled) return;
        const paths = r?.filePaths || [];
        if (paths.length) {
          const rr = await invoke('playlist.addPaths', { paths, playlist: this.curPl })
            .catch(function(e) { return { success: false, code: (e && e.code) || '', error: (e && e.message) || String(e) }; });
          if (rr && rr.success === false) {
            if (rr.code === 'LOCKED' || /lock/i.test(String(rr.error || ''))) toast('智能列表锁定，无法添加', 'error');
            else toast(Tf('添加失败：{0}', rr.error || T('未知错误')), 'error');
            return;
          }
          if (this._currentView !== 'playlist') { this._plDirty = true; this._activateView('playlist'); }
          else this.refreshPl();
          toast(Tf('已添加 {0} 首', paths.length), 'success');
        }
      } catch (e) { toast('添加失败', 'error'); }
    },
    _plAddFolderLegacy: async function() {
      try {
        const r = await invoke('dialog.openFolder', {});
        if (r?.canceled) return;
        const folderPath = r?.folderPath || '';
        if (folderPath) {
          const added = await this._plAddPathsSmart([folderPath], this.curPl);
          if (added < 0) return;
          if (this._currentView !== 'playlist') { this._plDirty = true; this._activateView('playlist'); }
          else this.refreshPl();
          toast(Tf('已添加 {0} 首', added), 'success');
        }
      } catch (e) { toast('添加文件夹失败', 'error'); }
    },
    // 添加文件 / 添加文件夹：直接执行 foobar2000「文件」菜单里的同名命令（与软件菜单一致，
    // 对话框、过滤、递归扫描、CUE/ISO 处理都由 foobar2000 自己完成）。
    // 添加到当前选中的播放列表（先设为活动列表）；添加完成后若不在播放列表页，由 playlist:itemsAdded 事件触发跳转
    // 在 foobar2000 主菜单里找「添加文件… / 添加文件夹…」：先走命令发现，找不到再遍历 menu.getMainMenu 的菜单树
    // （子菜单里的条目按标签匹配，不依赖它在第几项），返回 { guid, subGuid } 或 { path }
    _resolveAddMenuCmd: async function(kind) {
      var re = kind === 'folder' ? /^add\s*(folder|dir)/i : /^add\s*files?\b/i;
      var reZh = kind === 'folder' ? /^添加(文件夹|目录)/ : /^添加文件(?!夹)/;
      var clean = function(t) { return String(t || '').replace(/&/g, '').replace(/\.\.\.|…/g, '').trim(); };
      var hit = null;
      try {
        var resp = await invoke('menu.getMainMenu', {});
        var items = (resp && (resp.items || resp.menu || resp.children)) || [];
        var walk = function(list, trail) {
          list.forEach(function(it) {
            if (hit || !it || it.type === 'separator') return;
            var lb = clean(it.displayLabel || it.label);
            if (it.children && it.children.length) { walk(it.children, trail.concat(lb)); return; }
            if (re.test(lb) || reZh.test(lb)) hit = { it: it, path: trail.concat(lb).join('/'), label: lb };
          });
        };
        walk(items, []);
      } catch (e) {}
      if (!hit) return null;
      var it = hit.it;
      if (it.guid) return { guid: it.guid, subGuid: it.subGuid || '', path: hit.path };
      try {
        var cr = await invoke('discovery.getMainMenuCommands', {});
        var list = (cr && cr.commands) || [];
        var c = null;
        if (it.commandId != null) c = list.filter(function(x) { return x && x.commandId === it.commandId && x.guid; })[0] || null;
        if (!c) c = list.filter(function(x) { return x && x.guid && (clean(x.name) === hit.label || clean(x.path).replace(/^.*\//, '') === hit.label); })[0] || null;
        if (c) return { guid: c.guid, subGuid: c.subGuid || '', path: hit.path };
      } catch (e) {}
      return { path: hit.path };
    },
    _plAddViaMenu: async function(kind) {
      var self = this;
      var cmd = await resolveMenuCommand(
        kind === 'folder'
          ? [[/add\s*folder/i], [/添加(文件夹|目录)/]]
          : [[/add\s*files/i], [/添加文件(?!夹)/]],
        null);
      if (!cmd || !cmd.guid) cmd = await this._resolveAddMenuCmd(kind);
      if (!cmd) return false;
      try {
        if (await this._isPlLocked(this.curPl)) { toast('智能列表锁定，无法添加', 'error'); return true; }
      } catch (e) {}
      var before = null;
      try {
        await invoke('playlist.setActive', { playlist: this.curPl });
        var c0 = await invoke('playlist.getTrackCount', { playlist: this.curPl });
        before = (c0 && c0.count != null) ? c0.count : null;
      } catch (e) {}
      this._plAddJump = { until: Date.now() + 180000, before: before };
      if (kind === 'folder') this._plSortCtxSet(this.curPl, 180000);
      var run = async function() {
        if (cmd.guid) {
          var params = { guid: cmd.guid };
          if (cmd.subGuid) params.subGuid = cmd.subGuid;
          var r = await invoke('discovery.executeMainMenuCommand', params);
          if (!(r && r.success === false)) return true;
        }
        if (cmd.path) {
          var r2 = await invoke('menu.runMainMenuCommand', { command: cmd.path });
          return !(r2 && r2.success === false);
        }
        return false;
      };
      var ok = false;
      try { ok = await run(); } catch (e) { ok = false; }
      if (!ok) { this._plAddJump = null; return false; }     // 菜单命令没能执行 → 回退到旧实现
      return true;
    },
    // playlist:itemsAdded 到达：若刚由 O / Ctrl+O 发起添加，则切到播放列表页并提示数量
    // 活动播放列表变了：主题的当前列表跟过去（缓冲列表、删除后的跳转保护除外）
    _onPlActivated: function(plIndex) {
      (async () => {
          var name = '';
          try {
            var all = await invoke('playlist.getAll');
            plListFrom(all).forEach(function(pl) {
              if (pl.index === plIndex) name = String(pl.name == null ? '' : pl.name).trim();
            });
          } catch (e) {}
          if (this._isBufferPlName(name) || (await this._isBufferPlIndex(plIndex))) {
            return;
          }
          if (this._plDeleteJumpGuard && Date.now() < this._plDeleteJumpGuard) {
            if (!this._isDefaultPlName(name)) {
              return;
            }
            this._plDeleteJumpGuard = 0;
          }
          this.curPl = plIndex;
          this._savePl();
          const sel = $('#playlistSelect');
          if (sel) {
            sel.value = plIndex;
            // 下拉框是自绘的（原生 select 藏在后面），只改 value 看不到变化，要让自绘的标签也刷新
            try { if (sel.dataset && sel.dataset.customSelect) this._refreshCustomSelect(sel); } catch (e) {}
          }
          this._schedulePlRefresh();
        })();
    },
    _onPlItemsAddedJump: function() {
      var j = this._plAddJump;
      if (!j || Date.now() > j.until) { this._plAddJump = null; return; }
      this._plAddJump = null;
      var self = this;
      if (this._currentView !== 'playlist') { this._plDirty = true; this._activateView('playlist'); }
      setTimeout(async function() {
        try {
          var c1 = await invoke('playlist.getTrackCount', { playlist: self.curPl });
          var n = (c1 && c1.count != null && j.before != null) ? c1.count - j.before : 0;
          if (n > 0) toast(Tf('已添加 {0} 首', n), 'success');
        } catch (e) {}
      }, 700);
    },
    // 加入文件夹后，把新加入的曲目按“碟号 → 轨号”整理：同一目录内排序，目录之间保持加入时的先后；没有轨号的排在有轨号的后面
    _plSortCtxSet: function(pl, ms) { this._plSortCtx = { pl: Number(pl), until: Date.now() + (ms || 30000) }; },
    _plSortAdded: function(pl, start, count, onlyDefault) {
      var self = this, s = Number(start) || 0, c = Number(count) || 0;
      if (c <= 0) return;
      var q = this._plSortQ || (this._plSortQ = {}), key = String(pl), e = q[key];
      if (e) { e.s = Math.min(e.s, s); e.e = Math.max(e.e, s + c); e.od = e.od && !!onlyDefault; clearTimeout(e.t); }
      else e = q[key] = { s: s, e: s + c, od: !!onlyDefault };
      e.t = setTimeout(function() { delete q[key]; self._plSortRun(Number(pl), e.s, e.e - e.s, e.od); }, 1000);
    },
    _plSortRun: async function(pl, start, count, onlyDefault) {
      try {
        if (count < 2) return;
        if ((await this._isPlLocked(pl)) || (await this._isPlProtected(pl))) return;
        if (onlyDefault) {
          var all = await invoke('playlist.getAll'), nm = '';
          plListFrom(all).forEach(function(x) { if (x.index === pl) nm = String(x.name == null ? '' : x.name).trim(); });
          if (!this._isDefaultPlName(nm)) return;
        }
        var rows = [];
        for (var o = 0; o < count; o += 500) {
          var r = await invoke('playlist.getTracks', { playlist: pl, start: start + o, count: Math.min(500, count - o) });
          var arr = (r && (r.tracks || r.items)) || [];
          for (var i = 0; i < arr.length; i++) {
            var t = arr[i], idx = start + o + i;
            if (t.index != null && Number(t.index) !== idx) return;      // 对不上就不动
            rows.push({ idx: idx, path: String(t.path || t.absolutePath || ''), disc: parseInt(t.discNumber, 10) || 0, tn: parseInt(t.trackNumber, 10) || 0 });
          }
        }
        if (rows.length !== count) return;
        var groups = [], map = {};
        rows.forEach(function(x) {
          var d = x.path.replace(/[\\\/][^\\\/]*$/, '').toLowerCase();
          if (!map[d]) { map[d] = []; groups.push(map[d]); }
          map[d].push(x);
        });
        var order = [];
        groups.forEach(function(g) {
          g.slice().sort(function(a, b) {
            if (a.disc !== b.disc) return a.disc - b.disc;
            if (a.tn > 0 && b.tn > 0 && a.tn !== b.tn) return a.tn - b.tn;
            if ((a.tn > 0) !== (b.tn > 0)) return a.tn > 0 ? -1 : 1;
            return a.idx - b.idx;
          }).forEach(function(x) { order.push(x.idx); });
        });
        var same = true;
        for (var k = 0; k < order.length; k++) if (order[k] !== start + k) { same = false; break; }
        if (same) return;
        var tc = await invoke('playlist.getTrackCount', { playlist: pl });
        var total = tc && tc.count != null ? Number(tc.count) : NaN;
        if (!(total >= start + count)) return;
        var newOrder = [];
        for (var n = 0; n < total; n++) newOrder.push(n);
        for (var j = 0; j < order.length; j++) newOrder[start + j] = order[j];
        var rr = await invoke('playlist.reorder', { playlist: pl, newOrder: newOrder });
        if (rr && rr.success === false) return;
        this._schedulePlRefresh();
      } catch (e) {}
    },
    _plAddFilesDialog: async function() {
      if (await this._plProtBlock(this.curPl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) return;
      if (await this._plAddViaMenu('files')) return;
      return this._plAddFilesLegacy();
    },
    // 添加文件夹：开关（cueFilterOn）开时，主题自己选目录、扫描并剔除整轨与 CUE 分轨的重复，不依赖 foo_cuefixer；
    // 关时执行 foobar2000 菜单里的“添加文件夹”，不做过滤（找不到命令时退回主题的方式）。
    _plAddFolderDialog: async function() {
      if (await this._plProtBlock(this.curPl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) return;
      if (!cueFilterOn() && await this._plAddViaMenu('folder')) return;
      return this._plAddFolderLegacy();
    },
    // Del：把播放列表中选中的曲目移出列表（不删文件）
    _plRemoveSelected: async function() {
      var idxs = Object.keys(this._plSelected || {}).map(Number).filter(function(n) { return !isNaN(n) && n >= 0; }).sort(function(a, b) { return a - b; });
      if (!idxs.length) return;
      this._plSelected = {};
      this._plLastIdx = null;
      await this._plRemoveTracks(this.curPl, idxs);
    },
    _plRemoveTracks: async function(playlistIdx, indices) {
      if (await this._plProtBlock(playlistIdx, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) return;
      var before = null;
      try {
        before = await invoke('playlist.getTrackCount', { playlist: playlistIdx }).catch(function() { return null; });
        var rr = await invoke('playlist.removeTracks', { playlist: playlistIdx, items: indices })
          .catch(function(e) {
            return { success: false, code: (e && e.code) || '', error: (e && e.message) || String(e) };
          });
        if (rr && rr.success === false) {
          if (rr.code === 'LOCKED' || /lock/i.test(String(rr.error || ''))) {
            toast('智能列表自动锁定，无法移出', 'error');
          } else {
            toast(Tf('移出列表失败：{0}', rr.error || T('未知错误')), 'error');
          }
          return;
        }
        var after = await invoke('playlist.getTrackCount', { playlist: playlistIdx }).catch(function() { return null; });
        var n = (before && before.count != null ? before.count : -1);
        var m = (after && after.count != null ? after.count : -1);
        if (m >= 0 && n >= 0 && m !== n - indices.length) {
          toast('智能列表自动锁定，无法移出', 'error');
          return;
        }
      } catch (e) {
        if (e && e.message && /lock/i.test(String(e.message))) {
          toast('智能列表自动锁定，无法移出', 'error');
        } else {
          toast('移出列表失败', 'error');
        }
        return;
      }
      if (this.curPl === playlistIdx) {
        this._plRefreshing = false;
        try { await this.refreshPl(); } catch (e) {  }
      }
      toast(Tf('已移出 {0} 首', indices.length), 'success');
    },
    _normalizePlPath: function(p) {
      if (!p) return '';
      p = p.replace(/^file:\/\/\/?/i, '').replace(/\//g, '\\');
      return p;
    },
    _schedulePlRefresh() {
      this._plDirty = true;
      if (this._plRefreshTimer) clearTimeout(this._plRefreshTimer);
      var self = this;
      this._plRefreshTimer = setTimeout(function() {
        self._plRefreshTimer = null;
        self.refreshPl();
      }, 350);
    },
    // 行选择只改数据（_plSelected/_plLastIdx），再按数据刷新 .selected，不依赖被点的 DOM 节点
    _plApplyPlSelection: function(idx, ctrl, shift) {
      if (idx == null || isNaN(idx)) return;
      if (ctrl) {
        if (this._plSelected[idx]) delete this._plSelected[idx];
        else this._plSelected[idx] = true;
      } else if (shift && this._plLastIdx != null) {
        var from = Math.min(idx, this._plLastIdx);
        var to = Math.max(idx, this._plLastIdx);
        this._plSelected = {};
        for (var i = from; i <= to; i++) this._plSelected[i] = true;
      } else {
        this._plSelected = {};
        this._plSelected[idx] = true;
      }
      this._plLastIdx = idx;
      this._syncPlSelectionClasses();
      this._syncHostSelection();
    },
    // 把主题里的选中同步给 foobar2000：它自己的 Alt+Enter（属性）等命令只认 foobar 那边的选中，
    // 不同步的话 Ctrl+A 全选之后按 Alt+Enter，出来的只是正在播放的那一首
    _syncHostSelection: function() {
      var self = this;
      if (this._hostSelTimer) clearTimeout(this._hostSelTimer);
      this._hostSelTimer = setTimeout(function() {
        self._hostSelTimer = null;
        var idxs = Object.keys(self._plSelected || {}).map(Number).filter(function(n) { return !isNaN(n); });
        if (!idxs.length) return;
        invoke('playlist.setSelection', { playlist: self.curPl, indices: idxs, clearOthers: true }).catch(function() {});
      }, 150);
    },
    _syncPlSelectionClasses: function() {
      var sc = this._plScrollContent;
      if (!sc) return;
      var self = this;
      sc.querySelectorAll('.pl-track').forEach(function(r) {
        var ri = parseInt(r.dataset.idx, 10);
        r.classList.toggle('selected', isNaN(ri) ? false : !!self._plSelected[ri]);
      });
    },
    // 跟随正在播放：只展开当前曲目所在专辑，其余保持各自折叠状态，视图滚到该行
    _plFollowPlayingTrack: function() {
      var plView = $('#view-playlist');
      if (!plView || !plView.classList.contains('active')) { this._plDirty = true; return; }
      if (!this._plLayout || !this._plItems || !this._plContainer || !this._plScrollContent) {
        this.refreshPl();
        return;
      }
      this._rebuildPlLayoutListMode();
      var target = null;
      for (var i = 0; i < this._plLayout.length; i++) {
        var it = this._plLayout[i];
        if (it.type === 'track' && it.isPlaying) { target = it; break; }
      }
      if (!target) return;
      var container = this._plContainer;
      var viewH = container.clientHeight || 0;
      var goTop = Math.max(0, target.top - Math.round(viewH / 3));
      if (this._forceFollow === true) {        // 定位按钮 / Ctrl+J：滑过去
        this._plReturnGlide(goTop);
        return;
      }
      container.scrollTop = goTop;
      // 按新滚动位置直接渲染一次，避免等 scroll 事件时出现一帧空白
      this._renderPlVisible(this._plRenderItems);
    },
    _plRefreshHighlights(skipScroll) {
      if (this._plViewMode === 'albums') { this._highlightPlayingInPlGrid(this.curTrack, skipScroll); return; }
      if (!this._plLayout || !this._plContainer || !this._plRenderItems) return;
      var _curAbs = (this.curTrack && (this.curTrack.absolutePath || this.curTrack.path)) || '';
      var _sub = this.curTrack ? this.curTrack.subsong : null;
      if ((_sub == null || isNaN(_sub)) && this.curTrack) {
        var m = /\|subsong:(\d+)/i.exec(String(this.curTrack.handle || this.curTrack.fullPath || this.curTrack.id || '') + '|' + _curAbs);
        if (m) _sub = parseInt(m[1], 10);
      }
      var curKey = this._normPlKey(_curAbs, _sub);
      var i, it;
      for (i = 0; i < this._plLayout.length; i++) {
        it = this._plLayout[i];
        if (it.type === 'track') it.isPlaying = !!(curKey && it.playKey === curKey);
      }
      this._renderPlVisible(this._plRenderItems);
      if (skipScroll) return;
      var container = this._plContainer;
      if (container) {
        for (i = 0; i < this._plLayout.length; i++) {
          if (this._plLayout[i].type === 'track' && this._plLayout[i].isPlaying) { it = this._plLayout[i]; break; }
        }
        if (it && it.type === 'track') {
          container.scrollTop = Math.max(0, it.top - (container.clientHeight / 3));
        }
      }
    },
    // 曲目身份键统一规范化：去 file:// 前缀、反斜杠改正斜杠、转小写、子曲目 0 视为没有 —— 避免“同一个文件、写法不同”导致对不上
    _normPlKey: function(p, sub) {
      var k = String(p || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+$/i, '').replace(/\\/g, '/').toLowerCase();
      return k + ((sub > 0) ? '|subsong:' + sub : '');
    },
    _plTrackPlayKey: function(t) {
      if (!t) return '';
      var p = String(t.absolutePath || t.path || '').replace(/^file:\/{1,3}/i, '');
      var sub = t.subsong;
      if (sub == null || isNaN(sub)) {
        var m = /\|subsong:(\d+)/i.exec(String(t.handle || t.fullPath || t.id || ''));
        if (m) sub = parseInt(m[1], 10);
      }
      return this._normPlKey(p, sub);
    },
    _extractPlFolder: function(p) {
      var np = this._normalizePlPath(p);
      if (!np) return '';
      var idx = np.lastIndexOf('\\');
      return idx > 0 ? np.substring(0, idx) : '';
    },
    // 无标签曲目的显示名：用所在目录名（专辑身份 = 目录），而不是统一的“(未知专辑)”
    _folderLabel: function(p) {
      var f = this._extractPlFolder(p);
      if (!f) return '(未知专辑)';
      var seg = f.split('\\');
      for (var i = seg.length - 1; i >= 0; i--) {
        if (seg[i]) return seg[i];
      }
      return '(未知专辑)';
    },
    _plParseDateTag: function(v) {
      var s = String(v == null ? '' : v).trim();
      if (!s) return null;
      var m = /(\d{4})\D*(\d{1,2})?\D*(\d{1,2})?/.exec(s);
      if (!m) return null;
      var y = parseInt(m[1], 10);
      if (!(y >= 1000 && y <= 9999)) return null;
      var mo = m[2] ? parseInt(m[2], 10) : 0;
      var d = m[3] ? parseInt(m[3], 10) : 0;
      if (!(mo >= 1 && mo <= 12)) mo = 0;
      if (!(d >= 1 && d <= 31)) d = 0;
      return y * 10000 + mo * 100 + d;
    },
    // ===== 拖放调整顺序：拖单曲 / 拖整个分组 =====
    // 在列表视图里按住曲目行或分组头拖动，松手后把“拖动后的显示顺序”写进播放列表（playlist.reorder）。
    // 分组模式下：单曲只能在所属分组内移动（跨组没有意义，分组由标签决定）；分组头可以在各组之间移动。
    // 不分组（平铺）时单曲可以放到任何位置。专辑网格视图、搜索过滤中不支持拖放。
    _plInitDragReorder: function(container) {
      var self = this;
      if (!container || container.__plDragInit) return;
      container.__plDragInit = true;
      var st = null, ghost = null, line = null, raf = 0, lastX = 0, lastY = 0, target = null;

      function canDrag() {
        var d = self._plDispInfo;
        return self._plViewMode !== 'albums' && !self._plSearchQuery && d && d.pl === self.curPl && d.struct && !d.filtered;
      }
      function cleanup() {
        document.removeEventListener('pointermove', onMove, true);
        document.removeEventListener('pointerup', onUp, true);
        document.removeEventListener('keydown', onKey, true);
        if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
        if (line && line.parentNode) line.parentNode.removeChild(line);
        ghost = null; line = null; target = null;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        document.body.classList.remove('pl-dragging');
        st = null;
      }
      function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cleanup(); } }

      // 按住位置 → 拖动内容（返回 null = 不能拖）
      function buildPayload(el) {
        var info = self._plDispInfo;
        if (!info || !info.struct) return null;
        var hdr = el.closest('.pl-group-header');
        if (hdr) {
          var key = hdr.dataset.album;
          var gi = -1;
          info.struct.forEach(function(g, i) { if (g.key === key) gi = i; });
          if (gi < 0 || info.struct[0].flat) return null;
          var g = info.struct[gi];
          return { kind: 'group', key: key, gi: gi, label: (hdr.querySelector('.grp-name') || {}).textContent || '', count: g.tracks.length };
        }
        var tr = el.closest('.pl-track');
        if (!tr) return null;
        var raw = parseInt(tr.dataset.idx, 10);
        if (isNaN(raw)) return null;
        var sel = self._plSelected || {};
        var set = {};
        if (sel[raw]) Object.keys(sel).forEach(function(k) { set[k] = true; });
        else set[raw] = true;
        // 找到它们所在的分组（必须同一组；平铺模式只有一个“组”）
        var gIdx = -1, ok = true;
        info.struct.forEach(function(g, i) {
          var hit = g.tracks.some(function(r) { return set[r]; });
          if (!hit) return;
          if (gIdx >= 0 && gIdx !== i) ok = false;
          gIdx = i;
        });
        if (!ok || gIdx < 0) return null;
        var grp = info.struct[gIdx];
        var ordered = grp.tracks.filter(function(r) { return set[r]; });
        var label = ordered.length === 1 ? ((tr.querySelector('[data-col="title"]') || {}).textContent || '') : Tf('{0} 首', ordered.length);
        return { kind: 'track', gi: gIdx, key: grp.key, flat: !!grp.flat, dragged: ordered, label: label };
      }

      // 光标位置 → 最近的落点
      function pickTarget(clientY) {
        var sc = self._plScrollContent, L = self._plLayout;
        if (!sc || !L || !st || !st.payload) return null;
        var y = clientY - sc.getBoundingClientRect().top;
        var p = st.payload, i;
        if (p.kind === 'group') {
          var gs = [];
          L.forEach(function(it) { if (it.type === 'group') gs.push(it); });
          if (!gs.length) return null;
          var si = -1;
          gs.forEach(function(it, k) { if (it.album === p.key) si = k; });
          var endY = L[L.length - 1].top + L[L.length - 1].height;
          var best = null, bd = 1e9;
          for (i = 0; i <= gs.length; i++) {
            if (i === si || i === si + 1) continue;     // 紧邻自己前后 = 没有移动
            var by = i < gs.length ? gs[i].top : endY;
            var dd = Math.abs(by - y);
            if (dd < bd) { bd = dd; best = { y: by, pos: i }; }
          }
          return best;
        }
        var T = [];
        L.forEach(function(it) { if (it.type === 'track' && (p.flat || it.album === p.key)) T.push(it); });
        if (!T.length) return null;
        var h = T[0].height || 28, top0 = T[0].top;
        var endT = T[T.length - 1].top + T[T.length - 1].height;
        if (!p.flat && (y < top0 - 40 || y > endT + 40)) return null;
        var pos = Math.round((y - top0) / h);
        pos = Math.max(0, Math.min(T.length, pos));
        // 紧邻被拖动曲目自己的位置 = 没有移动，不画线
        var d = self._plDispInfo.struct[p.gi].tracks;
        var set = {}; p.dragged.forEach(function(r) { set[r] = true; });
        var noop = true, firstPos = -1;
        for (i = 0; i < d.length; i++) if (set[d[i]]) { firstPos = i; break; }
        for (i = 0; i < p.dragged.length; i++) if (d[firstPos + i] !== p.dragged[i]) { noop = false; break; }
        if (noop && pos >= firstPos && pos <= firstPos + p.dragged.length) return null;
        var by2 = pos < T.length ? T[pos].top : endT;
        return { y: by2, pos: pos };
      }

      function update() {
        raf = 0;
        if (!st || !st.active) return;
        if (ghost) { ghost.style.left = (lastX + 14) + 'px'; ghost.style.top = (lastY + 10) + 'px'; }
        // 靠近上下边缘时自动滚动
        var cr = container.getBoundingClientRect(), edge = 36, v = 0;
        if (lastY < cr.top + edge) v = -Math.ceil((cr.top + edge - lastY) / 3);
        else if (lastY > cr.bottom - edge) v = Math.ceil((lastY - (cr.bottom - edge)) / 3);
        if (v) container.scrollTop += v;
        target = pickTarget(lastY);
        if (line) {
          var sc = self._plScrollContent;
          if (target && sc) {
            var ty = sc.getBoundingClientRect().top + target.y;
            if (ty >= cr.top - 1 && ty <= cr.bottom + 1) {
              line.style.display = 'block';
              line.style.left = cr.left + 'px';
              line.style.width = (container.clientWidth) + 'px';
              line.style.top = (ty - 1) + 'px';
            } else line.style.display = 'none';
          } else line.style.display = 'none';
        }
        if (v) raf = requestAnimationFrame(update);
      }

      function onMove(e) {
        if (!st) return;
        lastX = e.clientX; lastY = e.clientY;
        if (!st.active) {
          if (Math.abs(e.clientX - st.x) < 6 && Math.abs(e.clientY - st.y) < 6) return;
          if (!canDrag()) { st.dead = true; return; }
          var payload = buildPayload(st.el);
          if (!payload) { st.dead = true; return; }
          st.payload = payload;
          st.active = true;
          document.body.classList.add('pl-dragging');
          ghost = document.createElement('div');
          ghost.className = 'pl-drag-ghost';
          ghost.textContent = payload.kind === 'group'
            ? ((payload.label || '') + ' · ' + Tf('{0} 首', payload.count))
            : (payload.label || '');
          document.body.appendChild(ghost);
          line = document.createElement('div');
          line.className = 'pl-drop-line';
          line.style.display = 'none';
          document.body.appendChild(line);
        }
        if (st.dead) return;
        if (!raf) raf = requestAnimationFrame(update);
      }

      async function onUp(e) {
        var s = st;
        if (!s) { cleanup(); return; }
        if (!s.active) {
          // 没有拖动：分组头按“单击”折叠/展开（原来在按下时处理，现在为了能拖动改到松开时）
          var hdrEl = s.el && s.el.closest && s.el.closest('.pl-group-header');
          cleanup();
          if (hdrEl && !s.dead) self._togglePlGroup(hdrEl);
          return;
        }
        var t = pickTarget(e.clientY);
        var payload = s.payload;
        cleanup();
        self._plPtrKey = null;
        if (!t || !payload) return;
        await self._plDropMove(payload, t.pos);
      }

      container.addEventListener('pointerdown', function(e) {
        if (e.button !== 0) return;
        if (e.target.closest('span[data-col="rating"]') || e.target.closest('.ph-resize')) return;
        var el = e.target.closest('.pl-track') || e.target.closest('.pl-group-header');
        if (!el) return;
        cleanup();
        st = { x: e.clientX, y: e.clientY, el: el, active: false, dead: false, payload: null };
        document.addEventListener('pointermove', onMove, true);
        document.addEventListener('pointerup', onUp, true);
        document.addEventListener('keydown', onKey, true);
      });
    },
    // 落点处理：在“当前显示顺序”的结构上做移动，再整体写进播放列表
    _plDropMove: async function(payload, pos) {
      var info = this._plDispInfo;
      if (!info || !info.struct || info.pl !== this.curPl) return;
      var struct = info.struct.map(function(g) { return { key: g.key, flat: g.flat, tracks: g.tracks.slice() }; });
      if (payload.kind === 'group') {
        var moved = struct.splice(payload.gi, 1)[0];
        var at = pos > payload.gi ? pos - 1 : pos;
        struct.splice(at, 0, moved);
      } else {
        var g = struct[payload.gi];
        var set = {}; payload.dragged.forEach(function(r) { set[r] = true; });
        var before = 0;
        for (var i = 0; i < pos && i < g.tracks.length; i++) if (set[g.tracks[i]]) before++;
        var rest = g.tracks.filter(function(r) { return !set[r]; });
        var dragged = g.tracks.filter(function(r) { return set[r]; });
        var ins = pos - before;
        g.tracks = rest.slice(0, ins).concat(dragged, rest.slice(ins));
      }
      var order = [];
      struct.forEach(function(g) { g.tracks.forEach(function(r) { order.push(r); }); });
      var res = await this._plReorderTo(order, info.hidden, info.total);
      if (res !== true) { this._plReorderFailToast(res); return; }
      await this.refreshPl();
    },
    // 把一个完整的新顺序（原始行号序列）写进播放列表（playlist.reorder）。
    // 返回 true = 成功（或本来就是这个顺序）；否则返回原因：'invalid' | 'locked' | 'fail'
    _plReorderTo: async function(order, hidden, total) {
      var all = order.concat(hidden || []);
      var n = total;
      if (!n || all.length !== n) return 'invalid';
      var seen = new Uint8Array(n), same = true, i;
      for (i = 0; i < n; i++) {
        var v = all[i];
        if (!(v >= 0 && v < n) || seen[v]) return 'invalid';
        seen[v] = 1;
        if (v !== i) same = false;
      }
      if (same) return true;
      try { if (await this._isPlLocked(this.curPl)) return 'locked'; } catch (e) {}
      var args = { playlist: this.curPl, newOrder: all };
      if (this._plContentVersion) args.expectedVersion = this._plContentVersion;
      var r = null;
      try { r = await invoke('playlist.reorder', args); } catch (e) { return 'fail'; }
      if (!r || r.success === false || r.error) return 'fail';
      // 选中状态跟着曲目走：旧行号 → 新行号
      var pos = {};
      for (i = 0; i < n; i++) pos[all[i]] = i;
      var sel = {};
      Object.keys(this._plSelected || {}).forEach(function(k) { if (pos[k] != null) sel[pos[k]] = true; });
      this._plSelected = sel;
      this._plLastIdx = -1;
      return true;
    },
    // 把“当前显示顺序”真正写回播放列表，不弹提示
    _plApplyDisplayOrder: async function() {
      var d = this._plDispInfo;
      if (!d || d.pl !== this.curPl) return 'invalid';
      if (d.filtered) return 'filtered';
      return this._plReorderTo(d.order, d.hidden, d.total);
    },
    // 表头排序 / 组整理共用：先按临时的排序状态画出来 → 写进播放列表 → 清掉表头临时排序 → 重画。返回 true 或失败原因
    _plApplyOrderFlow: async function() {
      var sleep = function(ms) { return new Promise(function(res) { setTimeout(res, ms); }); };
      for (var w = 0; w < 60 && this._plRefreshing; w++) await sleep(50);
      await this.refreshPl();
      for (var w2 = 0; w2 < 60 && this._plRefreshing; w2++) await sleep(50);
      var res = 'fail';
      try { res = await this._plApplyDisplayOrder(); } catch (e) {}
      if (res !== true) return res;
      if (this._plSortCol) {
        this._plLastSortCol = this._plSortCol;
        this._plLastSortDir = this._plSortDir;
        this._plSortCol = '';
      }
      await this.refreshPl();
      return true;
    },
    _plReorderFailToast: function(res) {
      if (res === true) return;
      toast(res === 'filtered' ? '搜索过滤中无法重排' : '此列表无法重排（已锁定或为智能列表）', 'error');
    },
    // 一次性整理组顺序：临时用所选方式给组排序 → 写进列表 → 恢复“按列表顺序”
    _plSortGroupsOnce: async function(id) {
      var last = this._plGroupSortLast;
      // 同一项连续点：升序 ↔ 降序
      var dir = (last && last.pl === this.curPl && last.id === id && last.dir === 'asc') ? 'desc' : 'asc';
      this._plSortBy = id;
      this._plGroupSortDesc = (dir === 'desc');
      var res = 'fail';
      try { res = await this._plApplyOrderFlow(); }
      finally { this._plSortBy = 'order'; this._plGroupSortDesc = false; }
      if (res === true) this._plGroupSortLast = { pl: this.curPl, id: id, dir: dir };
      else this._plReorderFailToast(res);
      await this.refreshPl();
    },
    _plGroupMinDate: function(g, tracksArr) {
      var min = null;
      var tracks = (g && g.tracks) || [];
      for (var i = 0; i < tracks.length; i++) {
        var t = tracksArr[tracks[i]];
        var v = this._plParseDateTag(t && t.date);
        if (v != null && (min == null || v < min)) min = v;
      }
      return min;
    },
    // “文件夹”分组的组头名称：显示相对于列表公共根目录的路径（序号通常在公共根的下一级），方便按序号快速找。
    // 公共根下只剩 1 段 → 那一段；超过 3 段 → 第一段 … 最后一段；各组毫无公共前缀（来源混杂）→ 只取最后两级
    _plAssignFolderSegs: function(groups) {
      var keys = Object.keys(groups), all = [];
      keys.forEach(function(k) {
        var g = groups[k];
        g._segs0 = String(g.folder || '').split(/[\\\/]+/).filter(Boolean);
        all.push(g._segs0);
      });
      var common = 0;
      if (all.length > 1) {
        var minLen = Math.min.apply(null, all.map(function(a) { return a.length; }));
        for (; common < minLen; common++) {
          var seg = all[0][common].toLowerCase();
          if (!all.every(function(a) { return a[common].toLowerCase() === seg; })) break;
        }
      }
      keys.forEach(function(k) {
        var g = groups[k], segs = g._segs0, rel = segs.slice(common);
        if (!rel.length) rel = segs.length ? [segs[segs.length - 1]] : [g.album];
        else if (common === 0 && rel.length > 2) rel = rel.slice(-2);
        else if (rel.length > 3) rel = [rel[0], '…', rel[rel.length - 1]];
        g._segs = rel;
        g._segsFull = g.folder || '';
      });
    },
    _plGroupComparator: function(groupsObj) {
      var sortBy = this._plSortBy;
      var sg = this._plGroupSortDesc ? -1 : 1;      // 分组排序的方向（升序 / 降序）
      // 按哪个字段排：用组里该字段最靠前的值；专辑网格的组没有这些预算值时退回组自己的名字 / 艺术家 / 文件夹
      var val = function(g) {
        switch (sortBy) {
          case 'album': return g._vAlbum !== undefined ? g._vAlbum : (g.album || '');
          case 'artist': return g._vArtist !== undefined ? g._vArtist : (g.artistRaw != null ? g.artistRaw : (g.artist || ''));
          case 'albumartist': return g._vAA !== undefined ? g._vAA : (g.artistRaw != null ? g.artistRaw : (g.artist || ''));
          case 'folder': return g._vFolder !== undefined ? g._vFolder : (g.folder || '');
        }
        return '';
      };
      return function(a, b) {
        var ga = groupsObj[a], gb = groupsObj[b];
        if (sortBy === 'order') {
          var oa = ga._first == null ? 0 : ga._first, ob = gb._first == null ? 0 : gb._first;
          if (oa !== ob) return oa - ob;
          return winCmp(a, b);
        }
        if (sortBy === 'date') {
          var da = ga._dateVal, db = gb._dateVal;
          if (da == null && db == null) return sg * (winCmp(ga.album, gb.album) || winCmp(a, b));
          if (da == null) return 1;                  // 没有日期的组不论升降序都排最后
          if (db == null) return -1;
          if (da !== db) return sg * (da - db);
          return sg * (winCmp(ga.album, gb.album) || winCmp(a, b));
        }
        var c = winCmp(val(ga), val(gb));
        if (c !== 0) return sg * c;
        return sg * (winCmp(ga.album, gb.album) || winCmp(a, b));
      };
    },
    _installSmoothWheel: function(el) {
      if (!el || el.__fpSmoothWheel) return;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      el.__fpSmoothWheel = true;
      var target = 0, rafId = null, lastTs = 0, expected = 0;
      var LAMBDA = 10;
      var step = function(ts) {
        var diff = target - el.scrollTop;
        if (Math.abs(diff) < 0.5) { el.scrollTop = target; expected = target; rafId = null; return; }
        var dt = Math.min(0.05, (ts - lastTs) / 1000) || 0.016;
        lastTs = ts;
        el.scrollTop += diff * (1 - Math.exp(-LAMBDA * dt));
        expected = el.scrollTop;
        rafId = requestAnimationFrame(step);
      };
      var start = function() {
        if (rafId != null) return;
        lastTs = performance.now();
        rafId = requestAnimationFrame(step);
      };
      var wheel = function(e) {
        if (e.ctrlKey || e.deltaMode !== 0) return;
        if (!e.deltaY) return;
        if (el.scrollHeight <= el.clientHeight + 1) return;
        for (var n = e.target; n && n !== el; n = n.parentElement) {
          if (n.scrollHeight > n.clientHeight + 1) {
            var oy = getComputedStyle(n).overflowY;
            if (oy === 'auto' || oy === 'scroll') return;
          }
        }
        e.preventDefault();
        if (rafId == null) target = el.scrollTop;
        target += e.deltaY;
        var max = el.scrollHeight - el.clientHeight;
        if (target < 0) target = 0; else if (target > max) target = max;
        start();
      };
      var sync = function() {
        if (rafId == null) { target = el.scrollTop; return; }
        if (Math.abs(el.scrollTop - expected) > 2) {
          cancelAnimationFrame(rafId); rafId = null; target = el.scrollTop;
        }
      };
      el.addEventListener('wheel', wheel, { passive: false });
      el.addEventListener('scroll', sync, { passive: true });
    },
    // 播放列表“漂浮滚轮”：维护 target 用指数逼近连续滚动，手势结束后追加余量滑行；滚动取图走 fb2k:// 查表（零 IPC）
    _installPlWheelGlide: function(el) {
      if (!el || el.__fpPlGlide) return;
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      el.__fpPlGlide = true;
      var target = 0, rafId = null, lastTs = 0, expected = 0;
      var LAMBDA = 12;
      var lastDelta = 0, tailTimer = null;
      var clamp = function(v) {
        var max = el.scrollHeight - el.clientHeight;
        if (max < 0) max = 0;
        return v < 0 ? 0 : (v > max ? max : v);
      };
      var step = function(ts) {
        var diff = target - el.scrollTop;
        if (Math.abs(diff) < 0.5) { el.scrollTop = target; expected = target; rafId = null; return; }
        var dt = Math.min(0.05, (ts - lastTs) / 1000) || 0.016;
        lastTs = ts;
        el.scrollTop += diff * (1 - Math.exp(-LAMBDA * dt));
        expected = el.scrollTop;
        rafId = requestAnimationFrame(step);
      };
      var start = function() {
        if (rafId != null) return;
        lastTs = performance.now();
        rafId = requestAnimationFrame(step);
      };
      var wheel = function(e) {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        var dy = e.deltaY;
        if (!dy) return;
        if (Math.abs(e.deltaX) > Math.abs(dy)) return;
        if (e.deltaMode === 1) dy *= 16;
        else if (e.deltaMode === 2) dy *= el.clientHeight;
        if (el.scrollHeight <= el.clientHeight + 1) return;
        // 卡片内部还有自己的滚动区（例如展开的曲目列表）时让给它
        for (var n = e.target; n && n !== el; n = n.parentElement) {
          if (n.scrollHeight > n.clientHeight + 1) {
            var oy = getComputedStyle(n).overflowY;
            if (oy === 'auto' || oy === 'scroll') return;
          }
        }
        e.preventDefault();
        if (rafId == null) target = el.scrollTop;
        target = clamp(target + dy);
        lastDelta = dy;
        start();
        // 手势结束后追加余量：鼠标滚轮一格约 100px，再多滑 ~90px（限 220px）
        if (tailTimer) clearTimeout(tailTimer);
        tailTimer = setTimeout(function() {
          tailTimer = null;
          if (Math.abs(lastDelta) < 40) return;
          var extra = lastDelta * 0.9;
          if (extra > 220) extra = 220; else if (extra < -220) extra = -220;
          target = clamp(el.scrollTop + extra);
          start();
        }, 110);
      };
      var sync = function() {
        if (rafId == null) { target = el.scrollTop; return; }
        // 外部改动 scrollTop（滚动条拖动、定位对齐）时立刻交还控制权
        if (Math.abs(el.scrollTop - expected) > 2) {
          cancelAnimationFrame(rafId); rafId = null; target = el.scrollTop;
          if (tailTimer) { clearTimeout(tailTimer); tailTimer = null; }
        }
      };
      el.addEventListener('wheel', wheel, { passive: false });
      el.addEventListener('scroll', sync, { passive: true });
    },
    // 内存回收只清旁路数据与离屏图片：位图是大头（250px 约 250KB/张，滚几千张到 GB 级），摘掉 <img> 后滚回从 URL 表秒回
    _memTrim: function() {
      try {
        if (this._plUrlCache && this._plUrlCache.size > 6000) {
          var over = this._plUrlCache.size - 6000;
          var itk = this._plUrlCache.keys();
          while (over-- > 0) this._plUrlCache.delete(itk.next().value);
        }
        if (Object.keys(this._coverFail).length > 2000) this._coverFail = {};
        if (Object.keys(this._coverMissing).length > 5000) this._coverMissing = {};
        if (Object.keys(this._coverBadUrl).length > 5000) this._coverBadUrl = {};
        var order = this._coverCacheOrder;
        while (order.length > this._coverCacheMax) this._coverCacheDelete(order[0]);
        if (this._plViewMode !== 'albums' || !this._plContainer) return;
        var imgs = this._plContainer.querySelectorAll('.pl-album-card .card-cover img');
        if (imgs.length <= 150) return;
        var vis = this._plGridVisible || null;
        var kept = 0;
        for (var i = 0; i < imgs.length; i++) {
          var im = imgs[i];
          var card = im.closest ? im.closest('.pl-album-card') : null;
          if (vis && card && vis.has(card)) { kept++; continue; }
          if (kept < 120) { kept++; continue; }
          var cel = im.parentNode;
          if (!cel) continue;
          im.removeAttribute('src');
          cel.removeChild(im);
          cel.textContent = '♫';
        }
      } catch (e) {}
    },
    _installMemGuard: function() {
      if (this._memGuardOn) return;
      this._memGuardOn = true;
      var self = this;
      setInterval(function() {
        if (document.hidden) return;
        if (self._recentScroll(1500)) return;
        self._memTrim();
      }, 8000);
    },
    _installAllSmoothWheels: function() {
      var self = this;
      // 播放列表容器已用漂浮滚轮，这里不再装第二份 wheel，避免抢同一个 scrollTop
      ['#libraryContainer', '#libTree', '#queueContainer', '#searchResults',
       '#settingsContent', '#view-about', '#bio-text', '#videoFileList'
      ].forEach(function(sel) {
        self._installSmoothWheel(document.querySelector(sel));
      });
    },
    _thumbPreheatGen: 0,
    _thumbWorkerTimer: null,
    _thumbPumpGen: 0,
    _thumbWatchTimer: null,
    _scheduleThumbPreheat: function() { this._armThumbWorker(0); },
    _armThumbWorker: function(delay) {
      var self = this;
      if (this._thumbWorkerTimer) clearTimeout(this._thumbWorkerTimer);
      this._thumbWorkerTimer = setTimeout(function() {
        self._thumbWorkerTimer = null;
        self._startThumbWorker();
      }, delay || 0);
    },
    // 看门狗只看滚动位置是否真的停住，不看 scroll 事件时间戳（平滑滚动靠 rAF 连续写 scrollTop）
    _startThumbWatchdog: function() {
      var self = this;
      if (this._thumbWatchTimer) return;
      this._thumbLastSt = null;
      this._thumbLastStAt = 0;
      this._thumbWatchTimer = setInterval(function() {
        if (self._plViewMode !== 'albums') { self._stopThumbWatchdog(); return; }
        if (document.hidden) return;
        var ctnW = self._plContainer;
        if (!ctnW) return;
        // 写盘自愈：_writeThumbCache 超过 20s 未返回即视为 IPC 挂死，复位单飞标志并继续出队
        if (self._thumbWriteBusy && self._thumbWriteStartedAt &&
            Date.now() - self._thumbWriteStartedAt > 20000) {
          self._thumbWriteBusy = false;
          self._thumbWriteActive = 0;
          self._thumbWriteStartedAt = 0;
          self._drainThumbWriteQueue();
        }
        if (self._thumbIdleSkip > 0) { self._thumbIdleSkip--; return; }
        var nowW = Date.now();
        var stW = ctnW.scrollTop;
        if (self._thumbLastSt == null || Math.abs(stW - self._thumbLastSt) >= 2) {
          self._thumbLastSt = stW;
          self._thumbLastStAt = nowW;
          self._thumbIdleSkip = 0;
          return;
        }
        if (nowW - (self._thumbLastStAt || 0) < 400) return;
        if (self._thumbPumpGen && self._thumbPumpGen === self._thumbPreheatGen) return;
        if (self._plBatchBusy) return;
        var need = self._collectUnloadedGridCards(18);
        var up = false;
        // 没有“空白卡”了，就做升级：把滚动阶段临时挂的 fb2k:// 换成磁盘缩略图并落盘
        if (!need.length) { need = self._collectFb2kSrcCards(18); up = true; }
        if (need.length) { self._thumbIdleSkip = 0; self._batchLoadPlCovers(need, true, up); }
        else { self._thumbIdleSkip = 6; }   // 全部就位：退避 6 拍（约 2.7s）再查，不再 450ms 空转
      }, 450);
    },
    _stopThumbWatchdog: function() {
      if (this._thumbWatchTimer) {
        clearInterval(this._thumbWatchTimer);
        this._thumbWatchTimer = null;
      }
    },
    // 本会话内已确认存在的缩略图路径：第二轮起不再发 file.exists IPC
    _thumbKnown: {},
    // 收集视口附近缺封面的卡（最多 max 张），优先 IO 视口集合，为空时退回矩形扫描
    _collectUnloadedGridCards: function(max) {
      var out = [];
      var self = this;
      max = max || 18;
      var test = function(card) {
        if (out.length >= max || !card || !card.isConnected) return;
        var p = card.dataset.path;
        if (!p || self._coverMissing[p]) return;
        var cv = card.querySelector('.card-cover');
        if (cv && !cv.querySelector('img')) out.push(card);
      };
      var set = this._plGridVisible;
      if (set && set.size) {
        set.forEach(test);
        return out;
      }
      var sc = this._plScrollContent;
      var ctn = this._plContainer;
      if (!sc || !ctn) return out;
      var ctnRect = ctn.getBoundingClientRect();
      var viewH = ctn.clientHeight || 600;
      var top = ctnRect.top - viewH;
      var bottom = ctnRect.bottom + viewH;
      Array.prototype.forEach.call(sc.querySelectorAll('.pl-album-card'), function(card) {
        if (out.length >= max) return;
        var r = card.getBoundingClientRect();
        if (r.bottom >= top && r.top <= bottom) test(card);
      });
      return out;
    },
    // 升级阶段把滚动时临时挂的 fb2k:// 换成磁盘缩略图 / getForTrack 真实字节，否则这些卡永不落盘
    _collectFb2kSrcCards: function(max) {
      var out = [];
      var self = this;
      max = max || 18;
      var set = this._plGridVisible;
      if (!set || !set.size) return out;
      set.forEach(function(card) {
        if (out.length >= max || !card || !card.isConnected) return;
        var p = card.dataset.path;
        if (!p || self._coverMissing[p]) return;
        var key = (card.dataset.album || '') + '|' + (card.dataset.artist || '');
        if (self._coverCache[key]) return;
        var cv = card.querySelector('.card-cover');
        var im = cv && cv.querySelector('img');
        if (im && String(im.getAttribute('src') || '').indexOf('fb2k://') === 0) out.push(card);
      });
      return out;
    },
    _startThumbWorker: function() {
      var self = this;
      if (this._plViewMode !== 'albums') return;
      var sc = this._plScrollContent;
      var ctn = this._plContainer;
      if (!sc || !ctn) return;
      var gen = ++this._thumbPreheatGen;
      // 优先用 IntersectionObserver 维护的“视口上下各两屏”集合；IO 还没报告时再退回矩形扫描
      var cards = [];
      var visSet = this._plGridVisible;
      if (visSet && visSet.size) {
        visSet.forEach(function(card) { if (card.isConnected) cards.push(card); });
      }
      if (!cards.length) {
        var ctnRect = ctn.getBoundingClientRect();
        var viewH = ctn.clientHeight || 600;
        var top = ctnRect.top - viewH * 2;
        var bottom = ctnRect.bottom + viewH * 2;
        Array.prototype.forEach.call(sc.querySelectorAll('.pl-album-card'), function(card) {
          var r = card.getBoundingClientRect();
          if (r.bottom >= top && r.top <= bottom) cards.push(card);
        });
      }
      var idx = 0;
      var stop = function() {
        if (self._thumbPumpGen === gen) self._thumbPumpGen = 0;
      };
      this._thumbPumpGen = gen;
      var pump = function() {
        if (gen !== self._thumbPreheatGen) { stop(); return; }
        // 滚动阶段只拼 URL（零读盘），可以按正常批量走；停稳后由看门狗做升级
        var batch = [];
        while (idx < cards.length && batch.length < 6) {
          var card = cards[idx++];
          if (!card.isConnected) continue;
          if (self._coverMissing[card.dataset.path]) continue;
          var cv = card.querySelector('.card-cover');
          if (cv && cv.querySelector('img')) continue;
          batch.push(card);
        }
        if (!batch.length) {
          if (idx < cards.length) setTimeout(pump, 0);
          else stop();
          return;
        }
        Promise.resolve(self._batchLoadPlCovers(batch)).catch(function() {}).then(function() {
          if (gen !== self._thumbPreheatGen) { stop(); return; }
          setTimeout(pump, self._recentScroll(120) ? 80 : 60);
        });
      };
      setTimeout(pump, 50);
    },
    _alignPlGridCard: function(cardEl, gap) {
      var ctn = this._plContainer;
      if (!ctn || !cardEl) return;
      var ctnRect = ctn.getBoundingClientRect();
      var cardRect = cardEl.getBoundingClientRect();
      var goTop = Math.max(0, ctn.scrollTop + cardRect.top - ctnRect.top - (gap == null ? 10 : gap));
      if (this._forceFollow === true) this._plReturnGlide(goTop);    // 定位按钮 / Ctrl+J：滑过去
      else ctn.scrollTop = goTop;
    },
    _bindPlFollowTracking: function() {
      var ctn = this._plContainer;
      if (!ctn || this._plFollowTracking) return;
      this._plFollowTracking = true;
      var self = this;
      var touch = function() { self._plMouseInside = true; self._plMouseTime = Date.now(); };
      ctn.addEventListener('mouseenter', touch);
      ctn.addEventListener('mousemove', touch);
      ctn.addEventListener('wheel', touch, { passive: true });
      ctn.addEventListener('mouseleave', function() { self._plMouseInside = false; self._plMouseTime = 0; self._plMouseLeftAt = Date.now(); });
    },
    _followAlignWhenIdle: function(card) {
      if (!this._followOn()) return;
      var self = this;
      clearInterval(this._plFollowTimer);
      var tryAlign = function() {
        if (card && !card.isConnected) return true;
        var now = Date.now();
        if (self._plMouseInside && (now - (self._plMouseTime || 0) < 2000)) return false;
        if (card) self._alignPlGridCard(card);
        else self._plScrollToPlayingRow();
        return true;
      };
      if (tryAlign()) return;
      this._plFollowTimer = setInterval(function() {
        if (tryAlign()) { clearInterval(self._plFollowTimer); self._plFollowTimer = null; }
      }, 500);
    },
    // ===== 自动跟随开关 / 手动定位 =====
    _followOn: function() {
      return this._forceFollow === true || localStorage.getItem('fb2k_follow_playing') === 'true';
    },
    // 媒体库的自动跟随：不看“列表自动定位”设置（那项只管播放列表）；只有点过定位按钮 / Ctrl+J 后才跟随，切到别的页面前一直有效
    _libFollowOn: function() { return this._forceFollow === true || this._libMarkOn === true; },
    setFollow: function(on) { localStorage.setItem('fb2k_follow_playing', String(!!on)); },
    // 手形图标 / 顶栏曲目信息 / Ctrl+J：当前在媒体库 → 定位库中的正在播放曲目；其他任何页面 → 切到播放列表并定位
    // 先探路再动：播放列表里能定位 → 'playlist'；定位不到但队列非空 → 'queue'；都不是 → 'none'（什么都不做，也不切页面）
    _probePlayingLocation: async function() {
      try {
        var r = await invoke('playback.getCurrentTrackIndex');
        if (r && r.found === true && r.playlist != null && Number(r.playlist) >= 0) return 'playlist';
      } catch (e) {}
      if ((await this._findPlayingInFallbackLists()) >= 0) return 'playlist';
      try {
        var qi = await invoke('queue.get');
        var qItems = (qi && qi.items) || (Array.isArray(qi) ? qi : []);
        if (qItems.length > 0) return 'queue';
      } catch (e) {}
      return 'none';
    },
    // 定位兜底：foobar2000 答不出“正在播放的曲目在哪个列表”时（常见于打开的文件被放进新建 / 默认列表后又换了活动列表），
    // 在名称以 Default Playlist、默认列表、New、新 开头的列表里按路径找这首歌，返回列表序号，找不到返回 -1
    _findPlayingInFallbackLists: async function() {
      var key = this._plCurPlayKey();
      if (!key) return -1;
      var c = this._fbPlCache;
      if (c && c.key === key && Date.now() - c.t < 3000) return c.idx;
      var found = -1, self = this;
      var pathOnly = function(k) { return String(k || '').replace(/\|subsong:\d+$/i, ''); };
      try {
        var list = plListFrom(await invoke('playlist.getAll'));
        var byName = [], rest = [], seen = {};
        var add = function(arr, p) { if (p && p.index != null && !seen[p.index]) { seen[p.index] = 1; arr.push(p); } };
        // 查找顺序：当前活动列表（含智能列表）→ 名称以 Default Playlist / 默认列表 / New / 新 开头的列表 → 其余普通列表（太大的跳过）
        var cur = list.filter(function(p) { return p && Number(p.index) === Number(self.curPl); })[0];
        var ordered = [];
        add(ordered, cur);
        list.forEach(function(p) { if (p && !p.isAutoplaylist && /^(default playlist|默认|new|新)/i.test(String(p.name == null ? '' : p.name).trim())) add(ordered, p); });
        list.forEach(function(p) { if (p && !p.isAutoplaylist && !(p.trackCount > 20000)) add(ordered, p); });
        var loaded = [], pk = pathOnly(key), loose = -1;
        for (var i = 0; i < ordered.length && found < 0; i++) {
          var rr = await invoke('playlist.getTracks', { playlist: ordered[i].index, start: 0, count: 99999 }).catch(function() { return null; });
          var tracks = (rr && rr.tracks) || [];
          for (var j = 0; j < tracks.length; j++) {
            var tk = this._plTrackPlayKey(tracks[j]);
            if (tk === key) { found = Number(ordered[i].index); break; }
            if (loose < 0 && pathOnly(tk) === pk) loose = Number(ordered[i].index);
          }
        }
        // 精确（路径 + 子曲目）没找到，退而只比路径（整轨 / 分轨身份对不上时）
        if (found < 0 && loose >= 0) found = loose;
        if (found < 0) { try { console.debug('[locate] not found', { key: key, curPl: this.curPl, lists: ordered.map(function(p) { return p.index + ':' + p.name; }) }); } catch (e) {} }
      } catch (e) {}
      this._fbPlCache = { key: key, idx: found, t: Date.now() };
      return found;
    },
    _onLocateClick: async function() {
      if (this._currentView === 'library') { this._locateInLibrary(); return; }
      var where = await this._probePlayingLocation();
      if (where === 'queue') { this._activateView('queue'); return; }
      if (where === 'none') return;
      if (this._currentView !== 'playlist') {
        this._activateView('playlist');
        var sleep = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
        await sleep(60);                                          // 等 _activateView 触发的刷新开始
        for (var i = 0; i < 60 && (this._plRefreshing || !this._plLayout); i++) await sleep(50);
      }
      await this._locateInPlaylistEnsure();
    },
    // 播放列表页定位：当前打开的列表里没有正在播放的曲目时，先找到包含它的列表并切过去
    _locateInPlaylistEnsure: async function() {
      var self = this;
      this._forceFollow = true;
      try {
        // 由 foobar2000 直接告诉我们正在播放的曲目在哪个播放列表、第几行。
        // 它答不出来时（典型：播放队列里的曲目一首接一首在播，这首已不在队列里、也不在任何列表行上）：
        // 队列为空 = 只有一首或已是最后一首，什么都不做；队列非空 = 跳到播放队列视图
        var r = await invoke('playback.getCurrentTrackIndex').catch(function() { return null; });
        if (!r || r.found !== true || r.playlist == null || !(Number(r.playlist) >= 0)) {
          var fbPl = await this._findPlayingInFallbackLists();      // 先在 Default Playlist / 默认列表 / New… / 新… 里找
          if (fbPl >= 0) {
            r = { found: true, playlist: fbPl };
          } else {
            try {
              var qi = await invoke('queue.get');
              var qItems = (qi && qi.items) || (Array.isArray(qi) ? qi : []);
              if (qItems.length > 0) this._activateView('queue');
            } catch (e) {}
            return;
          }
        }
        var target = Number(r.playlist);
        if (target !== Number(this.curPl)) {
          var sel = $('#playlistSelect');
          // 列表不在下拉框里（例如流媒体缓冲列表）时不切换
          if (sel && !Array.prototype.some.call(sel.options, function(o) { return o.value === String(target); })) return;
          this.curPl = target;
          this._userPl = target;
          this._savePl();
          this._plSortCol = '';
          this._plSortDir = 'asc';
          this._plSearchQuery = '';
          this._plSearchMatches = {};
          this._plSearchOrder = [];
          this._plSearchCurrent = -1;
          var plSI = $('#plSearch');
          if (plSI) plSI.value = '';
          var plSW = document.querySelector('.pl-search-wrap');
          if (plSW) plSW.classList.remove('has-value');
          var ph = $('#plHeader');
          if (ph) ph.querySelectorAll('[data-col]').forEach(function(c) { c.classList.remove('sort-asc', 'sort-desc'); });
          if (sel) {
            sel.value = String(target);
            try { if (sel.dataset && sel.dataset.customSelect) this._refreshCustomSelect(sel); } catch (e) {}
          }
          invoke('playlist.setActive', { playlist: target }).catch(function() {});
          for (var w = 0; w < 40 && this._plRefreshing; w++) await new Promise(function(res) { setTimeout(res, 50); });
          await this.refreshPl();
          try { this._updateDeleteBtnState(); } catch (e) {}
        }

        // 播放列表搜索框里有关键词、而正在播放的曲目不在搜索结果里：先清除关键词、恢复完整列表，再定位
        if (this._plSearchQuery && this.curTrack) {
          var sq0 = String(this._plSearchQuery).toLowerCase(), ct0 = this.curTrack;
          var p0 = ct0.path || ct0.absolutePath || '';
          var fn0 = p0 ? String(p0).split(/[\\/]/).pop().replace(/\.[^.]+$/, '').toLowerCase() : '';
          var hit0 = [ct0.title, ct0.artist, ct0.album].some(function(x) { return String(x || '').toLowerCase().indexOf(sq0) >= 0; }) || fn0.indexOf(sq0) >= 0;
          if (!hit0) {
            this._plSearchQuery = '';
            this._plSearchMatches = {};
            this._plSearchOrder = [];
            this._plSearchCurrent = -1;
            var plSI0 = $('#plSearch'); if (plSI0) plSI0.value = '';
            var plSW0 = document.querySelector('.pl-search-wrap'); if (plSW0) plSW0.classList.remove('has-value');
            for (var w0 = 0; w0 < 40 && this._plRefreshing; w0++) await new Promise(function(res) { setTimeout(res, 50); });
            await this.refreshPl();
            toast('当前曲目不在搜索结果中，已清除搜索条件并定位', 'info');
          }
        }
        if (this._plViewMode === 'albums') {
          this._highlightPlayingInPlGrid(this.curTrack, false, false);
        } else {
          // 该曲目所在的专辑分组被折叠时先展开，否则列表里没有这一行
          var key = this._plCurPlayKey();
          var groups = this._plGroups || {}, items = this._plItems || [], changed = false;
          Object.keys(groups).forEach(function(k) {
            var g = groups[k];
            if (self._plCollapsed && self._plCollapsed.has(k) &&
                g.tracks.some(function(ix) { return items[ix] && self._plTrackPlayKey(items[ix]) === key; })) {
              self._plCollapsed.delete(k);
              changed = true;
            }
          });
          if (changed) this._savePlCollapsed();
          this._plFollowPlayingTrack();      // 重建布局、滚动到正在播放那一行
        }
      } catch (e) {
      } finally {
        setTimeout(function() { self._forceFollow = false; }, 3000);
      }
    },
    // 统一入口：媒体库页 → 定位库；其他页 → 切到播放列表并定位
    locatePlaying: function() { return this._onLocateClick(); },
    // 搜索条件 / “全部”里设的过滤条件正在筛选媒体库、而正在播放的曲目不在结果里 → 定位不到，需要先清除条件
    _curTrackFilteredBy: function(tabName) {
      var tr = this.curTrack, ct = $('#libraryContainer'), res = { search: false, filter: false };
      if (!tr || !ct) return res;
      var base = String(tr.absolutePath || tr.path || '').replace(/\|.*$/, '').replace(/^file:\/\/{1,3}/i, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      if (this._libFilter && this._libFilter.query && this._filterPathSet && base) {
        if (this._filterPathSetLcSrc !== this._filterPathSet) {              // 过滤结果的路径转小写缓存一份，路径大小写不一致时也能对上
          var lc = new Set(); this._filterPathSet.forEach(function(x) { lc.add(String(x).toLowerCase()); });
          this._filterPathSetLc = lc; this._filterPathSetLcSrc = this._filterPathSet;
        }
        res.filter = !this._filterPathSetLc.has(base);
      }
      if (this._libSearchQuery) {
        if (tabName === 'folder') {
          if (this._searchPathSet && base) res.search = !this._searchPathSet.has(base);
        } else {
          this._highlightPlayingInLib(tabName);
          var el = ct.querySelector('.lib-list-item.playing');
          res.search = !!el && el.style.display === 'none';
        }
      }
      return res;
    },
    _locateInLibrary: async function() {
      var self = this;
      this._libMarkOn = true;        // 点过“定位”：库里开始标出正在播放项（跟着换歌），切到别的页面再清掉
      var tab0 = document.querySelector('.tab-btn.active'), tabName = tab0 ? tab0.dataset.tab : 'folder';
      var out = this._curTrackFilteredBy(tabName);
      if (out.search || out.filter) {
        // 正在播放的曲目不在结果里：搜索词记进“最近三次”，清除搜索 / 过滤条件、恢复完整列表，再定位
        if (out.search) {
          var raw = String(this._libSearchRaw || '').trim();
          if (raw) {
            try {
              var rq = JSON.parse(localStorage.getItem('fb2k_recent_lib_queries') || '[]'); rq = Array.isArray(rq) ? rq : [];
              rq = rq.filter(function(x) { return x !== raw; }); rq.unshift(raw);
              localStorage.setItem('fb2k_recent_lib_queries', JSON.stringify(rq.slice(0, 3)));
            } catch (e) {}
          }
          var sb = $('#libSearch'); if (sb) sb.value = '';
          this._libSearchQuery = ''; this._libSearchRaw = '';
          this._toggleSearchClear();
          this._applyLibSearch();
        }
        if (out.filter) this._applyLibFilter(this._libFilterPresets[0]);       // 第一项就是“全部”
        var sleep = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
        await sleep(350);                                                 // 等完整列表重建
        for (var wi = 0; wi < 40 && !($('#libraryContainer') && $('#libraryContainer').querySelector('.lib-tree-item, .lib-list-item')); wi++) await sleep(100);
        toast(out.search ? '当前曲目不在搜索结果中，已清除搜索条件并定位' : '当前曲目不在过滤结果中，已清除过滤条件并定位', 'info');
      }
      this._forceFollow = true;               // 临时放行所有跟随逻辑
      var found = true;
      try {
        var tab = document.querySelector('.tab-btn.active');
        this._libCollapseOnFollow = false;
        found = this._highlightPlayingInLib(tab ? tab.dataset.tab : 'folder');
      } finally {
        setTimeout(function() { self._forceFollow = false; }, 6000);
      }
      // 库里没有有效结果（正在播放的曲目不在媒体库中）→ 再查播放列表，有就跳过去定位
      if (found === false && this.curTrack) this._locateFallbackToPlaylist();
    },
    _locateFallbackToPlaylist: async function() {
      try {
        // 库里没有 → 先看播放列表（可能是打开的文件/文件夹进了某个列表）；列表也没有才看队列
        var where = await this._probePlayingLocation();
        if (where === 'queue') { this._activateView('queue'); return; }
        if (where === 'none') return;
        var sleep = function(ms) { return new Promise(function(res) { setTimeout(res, ms); }); };
        this._activateView('playlist');
        await sleep(60);
        for (var i = 0; i < 60 && (this._plRefreshing || !this._plLayout); i++) await sleep(50);
        await this._locateInPlaylistEnsure();
      } catch (e) {}
    },
    _plScrollToPlayingRow: function() {
      if (!this._plLayout || !this._plContainer) return;
      for (var i = 0; i < this._plLayout.length; i++) {
        var it = this._plLayout[i];
        if (it.type === 'track' && it.isPlaying) {
          this._plContainer.scrollTop = Math.max(0, it.top - (this._plContainer.clientHeight / 3));
          return;
        }
      }
    },
    _plScrollReturnWatch: function() {
      var self = this;
      var ctn = this._plContainer;
      if (!ctn || this._plReturnWatchBound) return;
      this._plReturnWatchBound = true;
      ctn.addEventListener('scroll', function() {
        if (self._plProgramScroll) return;
        self._plScrollActiveAt = Date.now();
        if (!self._plReturnTimer) self._plReturnTimer = setInterval(function() { self._plReturnTick(); }, 500);
      }, { passive: true });
    },
    _plReturnGlide: function(top) {
      var self = this, ctn = this._plContainer;
      if (!ctn) return;
      top = Math.min(top, Math.max(0, ctn.scrollHeight - ctn.clientHeight));   // 够不着的位置会让动画一直转
      var LAMBDA = 8, last = performance.now(), expected = ctn.scrollTop;
      this._plProgramScroll = true;
      var step = function(ts) {
        var diff = top - ctn.scrollTop;
        if (Math.abs(diff) < 1) { ctn.scrollTop = top; self._plProgramScroll = false; return; }
        if (Math.abs(ctn.scrollTop - expected) > 4) { self._plProgramScroll = false; return; }
        var dt = Math.min(0.05, (ts - last) / 1000) || 0.016;
        last = ts;
        ctn.scrollTop += diff * (1 - Math.exp(-LAMBDA * dt));
        expected = ctn.scrollTop;
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    _libScrollWatch: function() {
      var self = this;
      var ct = $('#libraryContainer');
      if (!ct || this._libWatchBound) return;
      this._libWatchBound = true;
      ct.addEventListener('scroll', function() {
        if (self._libProgramScroll) return;
        self._libScrollActiveAt = Date.now();
        self._libWatchArm();
      }, { passive: true });
    },
    _libWatchArm: function() {
      if (!this._libFollowOn()) return;
      if (this._libWatchTimer) return;
      var self = this;
      this._libWatchTimer = setInterval(function() { self._libWatchTick(); }, 500);
    },
    _libWatchTick: function() {
      if (!this._libFollowOn()) { clearInterval(this._libWatchTimer); this._libWatchTimer = null; return; }
      var ct = $('#libraryContainer');
      if (!ct || !ct.isConnected) { clearInterval(this._libWatchTimer); this._libWatchTimer = null; return; }
      if (this._currentView !== 'library') return;
      var el = ct.querySelector('.lib-tree-item.playing, .lib-list-item.playing');
      if (!el) return;
      var r = el.getBoundingClientRect(), cr = ct.getBoundingClientRect();
      if (r.top >= cr.top && r.bottom <= cr.bottom) {
        clearInterval(this._libWatchTimer); this._libWatchTimer = null; return;
      }
      var now = Date.now();
      var idle = now - (this._libScrollActiveAt || 0) > 10000;
      var away = this._libMouseInside === false && now - (this._libMouseLeftAt || 0) > 10000;   // 鼠标离开后也要等 10 秒
      if (this._pbState === 'stopped' && !this._forceFollow) return;   // 停止播放时，自动跟随暂停
      if (!idle && !away && !this._forceFollow) return;   // 点了定位按钮（_forceFollow）时不用等
      var top = ct.scrollTop + (r.top - cr.top) - Math.max(40, cr.height / 4);
      this._libGlide(Math.max(0, top));
      clearInterval(this._libWatchTimer); this._libWatchTimer = null;
    },
    _libGlide: function(top) {
      var self = this, ct = $('#libraryContainer');
      if (!ct) return;
      top = Math.min(top, Math.max(0, ct.scrollHeight - ct.clientHeight));
      var LAMBDA = 8, last = performance.now(), expected = ct.scrollTop;
      this._libProgramScroll = true;
      var step = function(ts) {
        var diff = top - ct.scrollTop;
        if (Math.abs(diff) < 1) { ct.scrollTop = top; self._libProgramScroll = false; return; }
        if (Math.abs(ct.scrollTop - expected) > 4) { self._libProgramScroll = false; return; }
        var dt = Math.min(0.05, (ts - last) / 1000) || 0.016;
        last = ts;
        ct.scrollTop += diff * (1 - Math.exp(-LAMBDA * dt));
        expected = ct.scrollTop;
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    // 自动跟随：切到了别的播放列表浏览，闲置满 10 秒（没滚动、没动鼠标，或鼠标离开满 10 秒）就回到正在播放的列表并滑到那一首。
    // 列表里有搜索词时不动（不替用户清搜索）
    _plListReturnArm: function() {
      if (!this._followOn() || this._plListReturnTimer) return;
      var self = this;
      this._plListReturnTimer = setInterval(function() { self._plListReturnTick(); }, 1000);
    },
    _plListReturnTick: async function() {
      var stop = function(me) { clearInterval(me._plListReturnTimer); me._plListReturnTimer = null; };
      if (!this._followOn()) { stop(this); return; }
      if (this._currentView !== 'playlist' || this._plListReturnBusy || this._plSearchQuery) return;
      if (this._pbState === 'stopped') return;                      // 停止播放时，自动跟随暂停
      var now = Date.now(), IDLE_MS = 10000;
      var last = Math.max(this._plListSwitchAt || 0, this._plScrollActiveAt || 0, this._plMouseInside ? (this._plMouseTime || 0) : 0);
      var awayLong = this._plMouseInside === false && now - Math.max(this._plMouseLeftAt || 0, this._plListSwitchAt || 0) > IDLE_MS;
      if (now - last <= IDLE_MS && !awayLong) return;
      this._plListReturnBusy = true;
      try {
        var pp = await invoke('playback.getPlayingPlaylist').catch(function() { return null; });
        if (!pp || pp.found !== true || pp.playlist == null) { stop(this); return; }
        if (Number(pp.playlist) === Number(this.curPl)) { stop(this); return; }   // 本来就在正在播放的列表里
        stop(this);
        await this._locateInPlaylistEnsure();
      } finally { this._plListReturnBusy = false; }
    },
    _plReturnTick: function() {
      if (!this._followOn()) { clearInterval(this._plReturnTimer); this._plReturnTimer = null; return; }
      var ctn = this._plContainer;
      if (!ctn || !ctn.isConnected) { clearInterval(this._plReturnTimer); this._plReturnTimer = null; return; }
      if (this._currentView !== 'playlist') return;
      var now = Date.now(), IDLE_MS = 10000;
      var scrollIdle = now - (this._plScrollActiveAt || 0) > IDLE_MS;
      var mouseAway = this._plMouseInside === false && now - (this._plMouseLeftAt || 0) > IDLE_MS;   // 鼠标离开后也要等 10 秒
      if (this._pbState === 'stopped' && !this._forceFollow) return;   // 停止播放时，自动跟随暂停
      if (!scrollIdle && !mouseAway) return;
      if (this._plViewMode === 'albums') {
        var card = ctn.querySelector('.pl-album-card.playing');
        if (!card) return;
        var r = card.getBoundingClientRect(), cr = ctn.getBoundingClientRect();
        if (r.bottom > cr.top && r.top < cr.bottom) {
          clearInterval(this._plReturnTimer); this._plReturnTimer = null; return;
        }
        var top = ctn.scrollTop + (r.top - cr.top) - 10;
        this._plReturnGlide(Math.max(0, top));
      } else {
        if (!this._plLayout) return;
        var st = ctn.scrollTop, vh = ctn.clientHeight, hit = null;
        for (var i = 0; i < this._plLayout.length; i++) {
          var it = this._plLayout[i];
          if (it.type === 'track' && it.isPlaying) { hit = it; break; }
        }
        if (!hit) return;
        if (hit.top < st + vh && hit.top + (hit.height || 40) > st) {
          clearInterval(this._plReturnTimer); this._plReturnTimer = null; return;
        }
        this._plReturnGlide(Math.max(0, hit.top - vh / 3));
      }
      clearInterval(this._plReturnTimer); this._plReturnTimer = null;
    },
    _highlightPlayingInPlGrid: function(tr, deferAlign, collapseOthers) {
      if (this._plViewMode !== 'albums') return null;
      document.querySelectorAll('.pl-album-card.playing').forEach(function(c) { c.classList.remove('playing'); });
      document.querySelectorAll('.ex-track.playing').forEach(function(t) { t.classList.remove('playing'); });
      if (!tr) return null;
      var curPlayKey = this._plTrackPlayKey(tr);
      var _row = null;
      var _src = this._plTrackData || this._plRenderItems;
      if (_src && curPlayKey) {
        for (var _i = 0; _i < _src.length; _i++) {
          if (this._plTrackPlayKey(_src[_i]) === curPlayKey) { _row = _src[_i]; break; }
        }
      }
      var _albumSrc = _row || tr;
      var trFolder = this._extractPlFolder(_albumSrc.absolutePath || _albumSrc.path || tr.absolutePath || tr.path || '');
      var albumName = _albumSrc.album || this._folderLabel(_albumSrc.absolutePath || _albumSrc.path || tr.absolutePath || tr.path || '');   // 没有专辑标签 → 与建卡片时一样用文件夹名
      if (!albumName) return null;
      var album = albumName + '||' + trFolder;
      var curPath = this._normalizePlPath(tr.absolutePath || tr.path || '');
      var _curSub = tr.subsong;
      if (_curSub == null) {
        var _subMatch = /\|subsong:(\d+)/i.exec(String(tr.handle || tr.fullPath || tr.id || '') + '|' + curPath);
        if (_subMatch) _curSub = parseInt(_subMatch[1], 10);
      }
      if (_curSub > 0) curPath = curPath + '|subsong:' + _curSub;

      var highlightExTrack = function() {
        document.querySelectorAll('.pl-album-expanded .ex-track').forEach(function(exTr) {
          if (exTr.dataset.path === curPath) exTr.classList.add('playing');
        });
      };
      highlightExTrack();

      var cards = document.querySelectorAll('.pl-album-card');
      var targetCard = null;
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].dataset.album === album) {
          targetCard = cards[i];
          break;
        }
      }
      if (!targetCard) return null;
      targetCard.classList.add('playing');

      if (collapseOthers) {
        var _expanded = document.querySelectorAll('.pl-album-card.expanded');
        for (var _ei = 0; _ei < _expanded.length; _ei++) {
          if (_expanded[_ei] !== targetCard) this._togglePlAlbumCard(_expanded[_ei], true);
        }
      } else {
        var _prev = this._plPlayingExpanded;
        if (_prev && _prev !== targetCard && _prev.isConnected && _prev.classList.contains('expanded')) {
          this._togglePlAlbumCard(_prev, true);
        }
      }
      this._plPlayingExpanded = targetCard;
      if (!targetCard.classList.contains('expanded')) {
        this._togglePlAlbumCard(targetCard, deferAlign);
        highlightExTrack();
      }

      if (deferAlign) this._followAlignWhenIdle(targetCard);
      else this._alignPlGridCard(targetCard);
      return targetCard;
    },
    _togglePlAlbumCard(cardEl, skipAlign) {
      var album = cardEl.dataset.album;
      var artist = cardEl.dataset.artist;
      if (!album) return;
      var existing = null;
      document.querySelectorAll('.pl-album-expanded').forEach(function(e) {
        if (!existing && e.dataset.album === album) existing = e;
      });
      if (existing) {
        existing.remove();
        cardEl.classList.remove('expanded');
        if (this._plExpandedAlbum === album) this._plExpandedAlbum = '';
        return;
      }
      document.querySelectorAll('.pl-album-card.expanded').forEach(function(c) { c.classList.remove('expanded'); });
      document.querySelectorAll('.pl-album-expanded').forEach(function(e) { e.remove(); });
      this._plExpandedAlbum = album;
      this._plGridBuiltKey = window.innerWidth + 'x' + window.innerHeight;
      cardEl.classList.add('expanded');
      var items = this._plItems || [];
      var groups = this._plViewMode === 'albums' ? (this._plGridGroups || {}) : (this._plGroups || {});
      var g = groups[album];
      if (!g) return;
      var tracks = g.tracks.map(function(idx) { return items[idx]; }).filter(Boolean);
      if (!tracks.length) return;
      var year = tracks[0].date ? tracks[0].date.substr(0, 4) : '';
      var durTotal = tracks.reduce(function(s, t) { return s + (t.duration || 0); }, 0);
      var durStr = fmtTime(durTotal);
      var albumEsc = album.replace(/"/g, '&quot;');
      var self = this;
      var tracksHtml = tracks.map(function(t, i) {
        var idx = (t._rawIndex != null) ? t._rawIndex : g.tracks[i];
        var tTitleRaw = ((t.title || '').trim() || '').replace(/^未知$/, '');
        var tTitleName = tTitleRaw || String(t.absolutePath || t.path || '').split(/[\\/]/).pop().replace(/\.[^.]+$/, '') || '未知';
        var tName = tTitleName.replace(/</g, '&lt;');
        var tArtist = (t.artist || '').replace(/</g, '&lt;');
        var tDur = fmtTime(t.duration || 0);
        var tp = self._normalizePlPath(t.absolutePath || t.path || '');
        if (t.subsong != null && t.subsong > 0) tp = tp + '|subsong:' + t.subsong;
        return '<div class="ex-track" data-idx="' + idx + '" data-path="' + tp.replace(/"/g, '&quot;') + '">'
          + '<span class="ex-play-icon">▶</span>'
          + '<span class="ex-num">' + (i + 1) + '</span>'
          + '<span class="ex-tname">' + tName + '</span>'
          + '<span class="ex-artist">' + tArtist + '</span>'
          + '<span class="ex-dur">' + tDur + '</span>'
          + '</div>';
      }).join('');
      var grid = cardEl.closest('.pl-album-grid');
      var gridRect = grid.getBoundingClientRect();
      var cardRect = cardEl.getBoundingClientRect();
      var arrowCenter = cardRect.left - gridRect.left + cardRect.width / 2 - 20;
      var html = '<div class="pl-album-expanded" data-album="' + albumEsc + '">'
        + '<span class="ex-arrow" style="left:' + arrowCenter + 'px"></span>'
        + '<button class="ex-close" title="' + T('收起') + '">×</button>'
        + '<div class="ex-header">'
        + '<div class="ex-title">' + (g.album || '').replace(/"/g, '&quot;') + '</div>'
        + '<div class="ex-meta">' + (artist || '').replace(/</g, '&lt;') + (year ? ' · ' + year : '') + ' · ' + Tf('{0} 首', tracks.length) + ' · ' + durStr + '</div>'
        + '</div>'
        + '<div class="ex-tracks">' + tracksHtml + '</div>'
        + '</div>';
      var allCards = grid.querySelectorAll('.pl-album-card');
      var rowBottom = cardRect.bottom;
      var insertAfter = cardEl;
      for (var ci = 0; ci < allCards.length; ci++) {
        var cr = allCards[ci].getBoundingClientRect();
        if (cr.top < rowBottom) { insertAfter = allCards[ci]; }
      }
      insertAfter.insertAdjacentHTML('afterend', html);
      var expandedEl = insertAfter.nextElementSibling;
      if (this.curTrack && this.curTrack.absolutePath) {
        var curPath = this._normalizePlPath(this.curTrack.absolutePath || this.curTrack.path || '');
        var _cs = this.curTrack.subsong;
        if (_cs == null) {
          var _sm = /\|subsong:(\d+)/i.exec(String(this.curTrack.handle || this.curTrack.fullPath || this.curTrack.id || ''));
          if (_sm) _cs = parseInt(_sm[1], 10);
        }
        if (_cs > 0) curPath = curPath + '|subsong:' + _cs;
        (expandedEl ? expandedEl.querySelectorAll('.ex-track') : []).forEach(function(tr) {
          if (tr.dataset.path === curPath) tr.classList.add('playing');
        });
      }
      if (expandedEl) {
        var closeBtn = expandedEl.querySelector('.ex-close');
        if (closeBtn) closeBtn.onclick = function(e) {
          e.stopPropagation();
          expandedEl.remove();
          cardEl.classList.remove('expanded');
          if (self._plExpandedAlbum === album) self._plExpandedAlbum = '';
        };
        if (!skipAlign) self._alignPlGridCard(cardEl);
      }
    },
    _playPlExpandedTrack: function(trackEl) {
      var idx = parseInt(trackEl.dataset.idx);
      if (isNaN(idx)) return;
      this._playLocalTrack(this._localPl(), idx);
    },
    _plColDef(id, label, dw, align) {
      return { id: id, label: label, dw: dw, align: align || 'left' };
    },
    _allColDefs: [
      { id:'index',    label:'#',    dw:40,  align:'center' },
      { id:'title',    label:'标题',  dw:'1.5fr', align:'left' },
      { id:'artist',   label:'艺术家', dw:'1fr',   align:'left' },
      { id:'album',    label:'专辑',  dw:'1fr',   align:'left' },
      { id:'year',     label:'年份',  dw:50,  align:'center' },
      { id:'genre',    label:'流派',  dw:80,  align:'left' },
      { id:'albumArtist', label:'专辑艺术家', dw:'1fr', align:'left' },
      { id:'rating',   label:'评分',  dw:60,  align:'center' },
      { id:'filename', label:'文件名', dw:'1fr', align:'left' },
      { id:'format',   label:'编码',  dw:60,  align:'center' },
      { id:'bitrate',  label:'码率',  dw:60,  align:'right' },
      { id:'duration', label:'时长',  dw:60,  align:'right' },
    ],
    _rebuildPlHeader() {
      var header = $('#plHeader');
      if (!header) return;
      var cols = this._plColumns || [];
      var savedAligns = this._loadPlColAligns();
      var leftHtml = '';
      cols.forEach(function(cid) {
        var def = this._allColDefs.find(function(d) { return d.id === cid; });
        if (!def) return;
        var align = savedAligns[cid] || def.align || 'left';
        var pad = align === 'left' ? 'padding-left:2px;' : (align === 'right' ? 'padding-right:2px;' : '');
        var sty = 'text-align:' + align + ';' + pad;
        leftHtml += '<div class="ph-col" data-col="' + cid + '" style="' + sty + '">' + T(def.label) + '<span class="ph-resize"></span></div>';
      }, this);
      header.innerHTML = '<div class="ph-left">' + leftHtml + '</div>';
      // 窗口窄到要隐藏“文件名”时：标题和文件名都显示的话，留下靠左的那一个（文件名在标题左边就改为隐藏标题）
      var _pv = $('#view-playlist');
      if (_pv) { var _fi = cols.indexOf('filename'), _ti = cols.indexOf('title'); _pv.classList.toggle('pl-fn-first', _fi >= 0 && (_ti < 0 || _fi < _ti)); }
      var savedG = this._loadPlColWidths();
      header.querySelectorAll('.ph-col[data-col]').forEach(function(c) {
        var n = c.dataset.col;
        if (savedG[n] != null) {
          document.documentElement.style.setProperty('--col-' + n + '-g', savedG[n]);
        }
      });
      if (this._plSortCol) {
        var sc = header.querySelector('[data-col="' + this._plSortCol + '"]');
        if (sc) sc.classList.add('sort-' + this._plSortDir);
      }
      this._plSyncHeaderSbw();
    },
    _initPlColumnResize() {
      var header = $('#plHeader');
      if (!header) return;
      this._rebuildPlHeader();
      var self = this;
      function doResize(e, leftCol) {
        e.preventDefault();
        var header = $('#plHeader');
        var leftName = leftCol.dataset.col;
        if (!leftName) return;

        var phLeft = header.querySelector('.ph-left');
        var base = phLeft ? (phLeft.clientWidth || 1) : 1;

        var allCols = Array.prototype.slice.call(header.querySelectorAll('.ph-left .ph-col[data-col]'));
        var idx = allCols.indexOf(leftCol);
        var rightCol = allCols[idx + 1] || null;
        var rightName = rightCol ? rightCol.dataset.col : null;

        var defs = self._defaultPlG();
        var sumG = 0;
        allCols.forEach(function(c) {
          var n = c.dataset.col;
          var g = parseFloat(getComputedStyle(c).flexGrow);
          if (!isFinite(g) || g <= 0) g = defs[n] != null ? defs[n] : 1;
          sumG += g;
        });
        var leftG = parseFloat(getComputedStyle(leftCol).flexGrow) || defs[leftName] || 1;
        var rightG = rightCol ? (parseFloat(getComputedStyle(rightCol).flexGrow) || defs[rightName] || 1) : 0;
        var minG = 30 / base * sumG;

        function setG(col, g) {
          document.documentElement.style.setProperty('--col-' + col.dataset.col + '-g', g);
        }
        function onMove(e2) {
          var dx = e2.clientX - startX;
          var dw = dx / base * sumG;
          var nl = leftG + dw;
          var nr = rightG - dw;
          if (nl < minG) { nl = minG; nr = leftG + rightG - minG; }
          if (rightCol && nr < minG) { nr = minG; nl = leftG + rightG - minG; }
          setG(leftCol, nl);
          if (rightCol) setG(rightCol, nr);
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          self._savePlColWidth(leftName, parseFloat(getComputedStyle(leftCol).flexGrow));
          if (rightCol && rightName) self._savePlColWidth(rightName, parseFloat(getComputedStyle(rightCol).flexGrow));
        }
        var startX = e.clientX;
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      }

      function onHeaderDown(e) {
        var handle = e.target.closest('.ph-resize');
        if (handle) { doResize(e, handle.parentElement); return; }
        var col = e.target.closest('.ph-left .ph-col[data-col]');
        if (!col) return;
        var dragCol = col.dataset.col;
        var startX = e.clientX;
        var startY = e.clientY;
        var dragging = false;
        var lastX = e.clientX, lastY = e.clientY;

        function onMove(e2) {
          lastX = e2.clientX; lastY = e2.clientY;
          if (!dragging && (Math.abs(e2.clientX - startX) > 5 || Math.abs(e2.clientY - startY) > 5)) {
            dragging = true;
            header.querySelectorAll('.ph-col').forEach(function(c) {
              if (c.dataset.col === dragCol) c.classList.add('ph-dragging');
            });
          }
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          if (!dragging) return;
          self._suppressPlClick = true;
          var over = document.elementFromPoint(lastX, lastY);
          var targetCol = over ? over.closest('.ph-left .ph-col[data-col]') : null;
          header.querySelectorAll('.ph-col').forEach(function(c) { c.classList.remove('ph-dragging'); });
          if (targetCol) self._movePlColumn(dragCol, targetCol.dataset.col);
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      }
      header.addEventListener('mousedown', onHeaderDown);
      this._plSortCol = '';
      this._plSortDir = 'asc';
      header.addEventListener('click', function(e) {
        if (self._suppressPlClick) { self._suppressPlClick = false; e.stopPropagation(); e.preventDefault(); return; }
        var col = e.target.closest('[data-col]');
        if (!col) return;
        if (e.target.closest('.ph-resize')) return;
        var colName = col.dataset.col;
        if (!colName) return;
        var dir = 'asc';
        // 排序应用到播放列表后 _plSortCol 会清空，所以重复点同一列时用“上次排的列/方向”来翻转
        var prevCol = self._plSortCol || self._plLastSortCol || '';
        var prevDir = self._plSortCol ? self._plSortDir : (self._plLastSortDir || 'asc');
        if (prevCol === colName) dir = prevDir === 'asc' ? 'desc' : 'asc';
        self._plSortCol = colName;
        self._plSortDir = dir;
        header.querySelectorAll('[data-col]').forEach(function(c) { c.classList.remove('sort-asc', 'sort-desc'); });
        col.classList.add('sort-' + dir);
        self._plApplyOrderFlow();
      });
      header.addEventListener('dblclick', function(e) {
        var col = e.target.closest('[data-col]');
        if (!col) return;
        var colName = col.dataset.col;
        document.documentElement.style.removeProperty('--col-' + colName + '-g');
        try {
          var widths = self._loadPlColWidths();
          delete widths[colName];
          localStorage.setItem('fb2k_pl_col_widths_g', JSON.stringify(widths));
        } catch (err) {}
      });
      header.addEventListener('contextmenu', function(e) {
        var col = e.target.closest('[data-col]');
        if (!col) return;
        e.preventDefault();
        var colName = col.dataset.col;
        self._showColMenu(e.clientX, e.clientY, colName);
      });
    },
    _showColMenu(x, y, colName) {
      var old = document.querySelector('.pl-col-menu');
      if (old) old.remove();
      var self = this;
      var menu = document.createElement('div');
      menu.className = 'pl-col-menu';
      menu.style.cssText = 'position:fixed;left:' + x + 'px;top:' + y + 'px;z-index:9999;';
      var curDef = self._allColDefs.find(function(d) { return d.id === colName; });
      var savedAligns = self._loadPlColAligns();
      var curAlign = (savedAligns && savedAligns[colName]) || (curDef ? curDef.align : 'left');
      var items = [
        { label: '升序排列 ▲', action: function() { self._plSortCol = colName; self._plSortDir = 'asc'; self._plApplyOrderFlow(); } },
        { label: '降序排列 ▼', action: function() { self._plSortCol = colName; self._plSortDir = 'desc'; self._plApplyOrderFlow(); } },
        { sep: true },
      ];
      // 时长列固定右对齐，不提供对齐选项
      if (colName !== 'duration') items.push(
        { label: (curAlign === 'left' ? '✓ ' : '   ') + '居左对齐 ←', action: function() { self._setColAlign(colName, 'left'); } },
        { label: (curAlign === 'center' ? '✓ ' : '   ') + '居中对齐 ↔', action: function() { self._setColAlign(colName, 'center'); } },
        { label: (curAlign === 'right' ? '✓ ' : '   ') + '居右对齐 →', action: function() { self._setColAlign(colName, 'right'); } },
        { sep: true }
      );
      self._allColDefs.forEach(function(def) {
        var vis = self._plColumns.indexOf(def.id) >= 0;
          items.push({
          label: (vis ? '✓ ' : '   ') + (def.id === 'index' ? T('轨号') + ' #' : T(def.label)),
          action: function() {
            if (def.id === 'duration') return;
            var idx = self._plColumns.indexOf(def.id);
            if (idx >= 0) {
              self._plColumns.splice(idx, 1);
            } else {
              var di = self._plColumns.indexOf('duration');
              if (di >= 0) self._plColumns.splice(di, 0, def.id);
              else self._plColumns.push(def.id);
            }
            self._savePlColumns();
            self._rebuildPlHeader();
            self.refreshPl();
          }
        });
      });
      items.forEach(function(item) {
        if (item.sep) { menu.appendChild(document.createElement('hr')); return; }
        var btn = document.createElement('div');
        btn.className = 'pl-col-menu-item';
        btn.textContent = item.label;
        btn.addEventListener('click', function() { item.action(); menu.remove(); });
        menu.appendChild(btn);
      });
      document.body.appendChild(menu);
      i18nApply(menu);
      menu.setAttribute('data-dommenu', '1');
      var colMenuUI = null;
      function removeColMenu() {
        if (colMenuUI) colMenuUI.destroy();
        menu.remove();
      }
      colMenuUI = bindMenuAutoHide({ root: menu, onClose: removeColMenu, delay: 500 });
    },
    _setColAlign(colName, align) {
      var def = this._allColDefs.find(function(d) { return d.id === colName; });
      if (!def) return;
      def.align = align;
      this._savePlColAlign(colName, align);
      this._rebuildPlHeader();
      this.refreshPl();
    },
    _scheduleLibPreload() {
      var self = this;
      var doIt = function() {
        try {
          if (self._libLoaded) return;
          var tab = localStorage.getItem('fb2k_lib_tab') || 'folder';
          self.refreshLib(tab);
        } catch (e) {  }
      };
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(doIt, { timeout: 4000 });
      } else {
        setTimeout(doIt, 2000);
      }
    },
    _renderLibEmptyState(el, lines) {
      if (!el) return;
      el.innerHTML = '<div class="empty-state">' +
        (lines || []).map(function (s) { return T(s); }).join('<br>') +
        '<button class="lib-setup-btn" type="button">' + T('设置媒体库') + '</button></div>';
      var btn = el.querySelector('.lib-setup-btn');
      if (btn) btn.addEventListener('click', () => this.runMediaLibraryConfig());
    },
    async runMediaLibraryConfig() {
      try {
        // 插件自带的“打开媒体库首选项页”接口：不依赖菜单名字，与界面语言无关
        var rl = await invoke('config.showLibraryPreferences');
        if (!rl || rl.success === false) toast('打开媒体库配置失败，请从 foobar2000 首选项 → 媒体库 打开', 'warning');
      } catch (e) {
        toast('打开媒体库配置失败', 'error');
      }
    },
    _teardownLibIndex: function() {
      var body = document.querySelector('#view-library .lib-body');
      if (body) body.classList.remove('lib-index-on');
      if (this._libIndexScrollEl && this._libIndexScrollHandler) {
        this._libIndexScrollEl.removeEventListener('scroll', this._libIndexScrollHandler);
      }
      if (this._libIndexDocClick) {
        document.removeEventListener('pointerdown', this._libIndexDocClick, true);
        this._libIndexDocClick = null;
      }
      if (this._libIndexBtnEl && this._libIndexBtnHandler) {
        this._libIndexBtnEl.removeEventListener('click', this._libIndexBtnHandler);
      }
      this._libIndexBtnEl = null;
      this._libIndexBtnHandler = null;
      this._libIndexScrollEl = null;
      this._libIndexScrollHandler = null;
      this._libIndexMap = null;
      var btn = $('#libIndexBtn');
      var panel = $('#libIndexPanel');
      if (btn) { btn.classList.remove('open'); btn.textContent = '#'; }
      if (panel) { panel.classList.remove('open'); if (panel.innerHTML) panel.innerHTML = ''; }
    },
    // 艺术家“首字索引”面板：右缘按钮点开全部首字网格，点击精确跳到该首字第一项，按钮显示当前首字
    _setupLibIndex: function(items) {
      this._teardownLibIndex();
      var body = document.querySelector('#view-library .lib-body');
      var ct = $('#libraryContainer');
      var btn = $('#libIndexBtn');
      var panel = $('#libIndexPanel');
      if (!body || !ct || !btn || !panel || !items || !items.length) return;
      var map = {};
      var keys = [];
      items.forEach(function(it, idx) {
        var k = _firstKey(it && it.name);
        if (!Object.prototype.hasOwnProperty.call(map, k)) {
          map[k] = idx;
          keys.push(k);
        }
      });
      if (keys.length < 2) return;
      var rows = ct.querySelectorAll('.lib-list-item');
      if (!rows.length) return;
      for (var r = 0; r < items.length && r < rows.length; r++) {
        rows[r].dataset.idxKey = _firstKey(items[r] && items[r].name);
      }
      panel.innerHTML = keys.map(function(k) {
        return '<div class="lib-index-cell" data-key="' + escapeHtml(k) + '">' + escapeHtml(k) + '</div>';
      }).join('');
      body.classList.add('lib-index-on');
      this._libIndexMap = map;
      function currentKey() {
        if (!ct.isConnected || !rows.length) return null;
        var box = ct.getBoundingClientRect();
        var lo = 0, hi = rows.length - 1;
        while (lo < hi) {
          var mid = (lo + hi) >> 1;
          if (rows[mid].getBoundingClientRect().bottom > box.top + 8) hi = mid;
          else lo = mid + 1;
        }
        return rows[lo].dataset.idxKey;
      }
      function syncActive() {
        var k = currentKey();
        if (!k) return;
        if (btn.textContent !== k) btn.textContent = k;
        var cells = panel.querySelectorAll('.lib-index-cell');
        for (var i = 0; i < cells.length; i++) {
          var on = cells[i].dataset.key === k;
          if (cells[i].classList.contains('active') !== on) cells[i].classList.toggle('active', on);
        }
      }
      function jumpTo(k) {
        var idx = map[k];
        if (idx === undefined) return;
        var el = rows[idx];
        if (!el || !el.isConnected) return;
        var dy = el.getBoundingClientRect().top - ct.getBoundingClientRect().top;
        ct.scrollTop += dy;
        syncActive();
      }
      function openPanel(open) {
        panel.classList.toggle('open', open);
        btn.classList.toggle('open', open);
        if (open) syncActive();
      }
      this._libIndexBtnHandler = function(ev) {
        ev.stopPropagation();
        openPanel(!panel.classList.contains('open'));
      };
      btn.addEventListener('click', this._libIndexBtnHandler);
      this._libIndexBtnEl = btn;
      panel.querySelectorAll('.lib-index-cell').forEach(function(cell) {
        cell.addEventListener('click', function() {
          jumpTo(cell.dataset.key);
          openPanel(false);
        });
      });
      var rafId = 0;
      this._libIndexScrollHandler = function() {
        if (rafId) return;
        rafId = requestAnimationFrame(function() { rafId = 0; syncActive(); });
      };
      ct.addEventListener('scroll', this._libIndexScrollHandler, { passive: true });
      this._libIndexScrollEl = ct;
      this._libIndexDocClick = function(ev) {
        if (!panel.classList.contains('open')) return;
        if (ev.target === btn || btn.contains(ev.target)) return;
        if (panel.contains(ev.target)) return;
        openPanel(false);
      };
      document.addEventListener('pointerdown', this._libIndexDocClick, true);
      syncActive();
    },
    _albumItemQuery: function(el) {
      var al = String(el.dataset.album || '').replace(/"/g, '\\"');
      var ar = String(el.dataset.albumArtist || '').replace(/"/g, '\\"');
      var q = '%album% IS "' + al + '"';
      // 列表里显示的“艺术家”在没有专辑艺术家标签时会退回曲目艺术家，查询里也要同样退回
      if (ar) q += ' AND (%album artist% IS "' + ar + '" OR (%album artist% MISSING AND %artist% IS "' + ar + '"))';
      return q;
    },
    async refreshLib(tab) {
      const ct = $('#libraryContainer');
      if (!ct) return;
      var _po = $('#libPathOpt'); if (_po) _po.style.display = tab === 'folder' ? '' : 'none';   // “路径”选项只在文件夹视图有意义
      var self = this;
      const now = Date.now();
      if (this._libLastTab === tab && this._libLastLoad && (now - this._libLastLoad < 1200)) {
        this._highlightPlayingInLib(tab);
        return;
      }
      this._libLastLoad = now;
      this._libLastTab = tab;
      this._teardownLibIndex();
      try {
        const enabled = await invoke('library.isEnabled');
        if (!enabled || !enabled.enabled) {
          this._renderLibEmptyState(ct, ['媒体库未启用', '请在 foobar2000 中配置媒体库']);
          return;
        }
        this._refreshLibStats().catch(function() {});
        if (tab === 'albums') {
          var items;
          if (this._libFilter && this._libFilter.query) {
            items = await this._aggregateFieldFromQuery(this._libFilter.query, 'album');
          } else {
            const al = await invoke('library.getAlbums', { limit: 99999 });
            var _raw = (al && (al.items || al.albums)) || (Array.isArray(al) ? al : []);
            items = _raw.map(function(x) {
              return {
                name: x.name || x.album || x.title || '',
                artist: x.albumArtist || x.artist || '',
                trackCount: x.trackCount != null ? x.trackCount : (x.tracks != null ? x.tracks : 0)
              };
            });
          }
          items = (items || []).slice().sort(function(a, b) {
            var ka = _firstKey(a && a.name), kb = _firstKey(b && b.name);
            if (ka !== kb) {
              var d = winCmp(ka, kb);
              if (d) return d;
            }
            return winCmp(a && a.name, b && b.name) || 0;
          });
          ct.innerHTML = `<div class="lib-list">${items.map(a =>
            `<div class="lib-list-item" data-album="${escapeHtml(a.name || '')}" data-album-artist="${escapeHtml(a.artist || '')}">
              <span class="item-name">${escapeHtml(a.name || '')}${a.artist ? ' <span class="item-sub">- ' + escapeHtml(a.artist) + '</span>' : ''}</span>
              <span class="item-count">${a.trackCount || 0} 首</span>
            </div>`
          ).join('')}</div>`;
          ct.querySelectorAll('.lib-list-item').forEach(item => {
            var clkTimer = null;
            item.addEventListener('click', function() {
              if (clkTimer) { clearTimeout(clkTimer); clkTimer = null; }
              clkTimer = setTimeout(function() {
                clkTimer = null;
                ct.querySelectorAll('.lib-list-item.selected').forEach(s => s.classList.remove('selected'));
                item.classList.add('selected');
              }, 280);
            });
            item.addEventListener('dblclick', async () => {
              if (clkTimer) { clearTimeout(clkTimer); clkTimer = null; }
              var query = self._albumItemQuery(item);
              var activeQ = self._getActiveLibQuery();
              if (activeQ) query = '(' + query + ') AND ' + activeQ;
              await self._searchAndPlay('专辑', item.dataset.album, query);
            });
          });
          this._setupLibIndex(items);
        } else if (tab === 'artists') {
          var items;
          if (this._libFilter && this._libFilter.query) {
            items = await this._aggregateFieldFromQuery(this._libFilter.query, 'artist');
          } else {
            const ar = await invoke('library.getArtists', { sort: 'name', limit: 99999 });
            items = ar.items || [];
          }
          // 按首字分组并按 Windows 规则排序（数字按数值、字母忽略大小写、中文按拼音），使每个首字对应连续一段
          items = (items || []).slice().sort(function(a, b) {
            var ka = _firstKey(a && a.name), kb = _firstKey(b && b.name);
            if (ka !== kb) {
              var d = winCmp(ka, kb);
              if (d) return d;
            }
            return winCmp(a && a.name, b && b.name) || 0;
          });
          ct.innerHTML = `<div class="lib-list">${items.map(a =>
            `<div class="lib-list-item" data-artist="${escapeHtml(a.name || '')}">
              <span class="item-name">${escapeHtml(a.name)}</span>
              <span class="item-count">${a.trackCount || 0} 首</span>
            </div>`
          ).join('')}</div>`;
          ct.querySelectorAll('.lib-list-item').forEach(item => {
            var clkTimer = null;
            item.addEventListener('click', function() {
              if (clkTimer) { clearTimeout(clkTimer); clkTimer = null; }
              clkTimer = setTimeout(function() {
                clkTimer = null;
                ct.querySelectorAll('.lib-list-item.selected').forEach(s => s.classList.remove('selected'));
                item.classList.add('selected');
              }, 280);
            });
            item.addEventListener('dblclick', async () => {
              if (clkTimer) { clearTimeout(clkTimer); clkTimer = null; }
              const artist = item.dataset.artist;
              var query = `%artist% IS "${artist}"`;
              var activeQ = self._getActiveLibQuery();
              if (activeQ) query = '(' + query + ') AND ' + activeQ;
              await self._searchAndPlay('艺术家', artist, query);
            });
          });
          this._setupLibIndex(items);
        } else if (tab === 'genres') {
          var items;
          if (this._libFilter && this._libFilter.query) {
            items = await this._aggregateFieldFromQuery(this._libFilter.query, 'genre');
          } else {
            const g = await invoke('library.getGenres');
            items = g.genres || [];
          }
          ct.innerHTML = `<div class="lib-list">${items.map(ge =>
            `<div class="lib-list-item" data-genre="${escapeHtml(ge.name || '')}">
              <span class="item-name">${escapeHtml(ge.name)}</span>
              <span class="item-count">${ge.trackCount || 0} 首</span>
            </div>`
          ).join('')}</div>`;
          ct.querySelectorAll('.lib-list-item').forEach(item => {
            var clkTimer = null;
            item.addEventListener('click', function() {
              if (clkTimer) { clearTimeout(clkTimer); clkTimer = null; }
              clkTimer = setTimeout(function() {
                clkTimer = null;
                ct.querySelectorAll('.lib-list-item.selected').forEach(s => s.classList.remove('selected'));
                item.classList.add('selected');
              }, 280);
            });
            item.addEventListener('dblclick', async () => {
              if (clkTimer) { clearTimeout(clkTimer); clkTimer = null; }
              const genre = item.dataset.genre;
              var query = `%genre% IS "${genre}"`;
              var activeQ = self._getActiveLibQuery();
              if (activeQ) query = '(' + query + ') AND ' + activeQ;
              await self._searchAndPlay('流派', genre, query);
            });
          });
        } else if (tab === 'folder') {
          await this.refreshLibFolder(ct);
        }
        if (tab === 'albums' || tab === 'artists' || tab === 'genres') this._installListExpand(ct);
        this._highlightPlayingInLib(tab);
        if (this._libSearchQuery) {
          if (tab === 'folder' && this._searchPathSet) this._applySearchFilterToTree();
          else this._applyLibSearch();
        }
        this._libLoaded = true;
      } catch (e) {
        ct.innerHTML = '<div class="empty-state">' + T('媒体库加载失败') + '</div>';
      }
    },
    // 库内容有变化（比如删了磁盘文件）后刷新当前库视图，并恢复文件夹的展开状态、滚动位置
    async _libRefreshKeepState() {
      if (this._libKeepBusy) return;
      var ct = $('#libraryContainer');
      if (!ct) return;
      this._libKeepBusy = true;
      try {
        var tab = this._libLastTab || localStorage.getItem('fb2k_lib_tab') || 'folder';
        var scrollEls = [ct, $('#libTree')].filter(Boolean);
        var tops = scrollEls.map(function(e) { return e.scrollTop; });
        var expanded = [];
        (this._treeItems || []).forEach(function(n) { if (n && n.isDir && n.expanded && !n.isRoot) expanded.push({ rootId: n.rootId, pathId: n.pathId, depth: n.depth }); });
        expanded.sort(function(a, b) { return a.depth - b.depth; });
        this._libLastLoad = 0;
        await this.refreshLib(tab);
        if (tab === 'folder' && expanded.length) {
          await new Promise(function(r) { setTimeout(r, 400); });
          for (var i = 0; i < expanded.length; i++) {
            var e = expanded[i];
            var it = (this._treeItems || []).find(function(n) { return n && n.isDir && n.rootId === e.rootId && n.pathId === e.pathId && n.el && n.el.parentNode; });
            if (it && !it.expanded) { try { await this._expandNode(it); } catch (er) {} }
          }
        }
        var els = [ct, $('#libTree')].filter(Boolean);
        els.forEach(function(el, k) { if (tops[k] != null) el.scrollTop = tops[k]; });
        if (this._srAutoRefresh) this._srAutoRefresh();
      } catch (e) {} finally { this._libKeepBusy = false; }
    },
    async refreshLibFolder(ct) {
      ct.innerHTML = '';
      let tree = $('#libTree');
      if (!tree) {
        tree = document.createElement('div');
        tree.id = 'libTree';
        ct.appendChild(tree);
        this._installSmoothWheel(tree);
      }
      tree.innerHTML = '<div class="lib-tree-loading">' + T('加载文件夹...') + '</div>';
      this._treeItems = [];
      this._treeIdCounter = 0;

      try {
        var _rlfTok = this._rlfTok = (this._rlfTok || 0) + 1;
        const roots = await invoke('library.getRoots');
        if (_rlfTok !== this._rlfTok) return;      // 已有更新的一次重建，这次作废，免得根节点被重复加入
        var rootList = roots?.roots || roots || [];
        if (this._filterDirSet) {
          rootList = rootList.filter(r => this._dirInFilter(r.absolutePath || r.path || ''));
        }
        if (!rootList || !rootList.length) {
          if (this._filterDirSet || this._libSearchQuery) {
            tree.innerHTML = '<div class="empty-state">' + T('当前过滤条件下无匹配文件夹') + '</div>';
          } else {
            this._renderLibEmptyState(tree, ['媒体库为空', '请在 foobar2000 中配置媒体库']);
          }
          return;
        }
        tree.innerHTML = '';
        var _rcol = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' });   // 根目录正序：英文/数字在前、中文在后（按拼音），不分大小写，数字按大小
        var _rgrp = function(r) { return /^[\u3400-\u9fff]/.test(String(r.displayName || '').trim()) ? 1 : 0; };
        rootList = rootList.slice().sort(function(x, y) { return (_rgrp(x) - _rgrp(y)) || _rcol.compare(String(x.displayName || ''), String(y.displayName || '')); });
        for (const root of rootList) {
          var rootAbs = root.absolutePath || root.path || '';
          var matchedCnt = this._getMatchedTrackCount(rootAbs);
          tree.appendChild(this._buildTreeRow({
            nodeId: 'r_' + (this._treeIdCounter++),
            parentId: null,
            label: root.displayName,
            rootId: root.id,
            pathId: '',
            depth: 0,
            isRoot: true,
            isDir: true,
            trackCnt: matchedCnt != null ? matchedCnt : root.trackCount,
            absPath: rootAbs
          }));
        }
        if (this._libSearchQuery) {   // 搜索时仍自动展开根目录，直接看到匹配项；平时全部收起
          var _pendExp = this._treeItems.filter(t => t.depth === 0 && t.el.parentNode).map(t => this._expandNode(t));
          Promise.allSettled(_pendExp).then(() => this._syncTreeDirIcons()).catch(() => {});
        }
      } catch (e) {
        tree.innerHTML = '<div class="empty-state">' + T('加载文件夹失败') + '</div>';
      }
    },
    _buildTreeRow(data) {
      const el = document.createElement('div');
      el.className = 'lib-tree-item' + (data.isDir ? ' is-dir' : ' is-file');
      el.dataset.nodeId = data.nodeId;
      el.dataset.parentId = data.parentId || '';
      el.dataset.rootId = data.rootId;
      el.dataset.pathId = data.pathId || '';
      el.dataset.depth = data.depth;
      el.dataset.isDir = data.isDir ? '1' : '0';
      el.style.paddingLeft = (data.depth * 22) + 'px';

      const item = {
        nodeId: data.nodeId,
        parentId: data.parentId,
        rootId: data.rootId,
        pathId: data.pathId,
        depth: data.depth,
        isDir: data.isDir,
        isRoot: !!data.isRoot,
        expanded: false,
        loaded: false,
        el: el,
        absPath: data.absPath,
        subsong: parseInt(data.subsong, 10) || 0,
        origTrackCnt: data.trackCnt || 0
      };
      this._treeItems.push(item);

      const chev = document.createElement('span');
      chev.className = 'tree-chevron';
      chev.textContent = data.isDir ? '▶' : '';
      chev.style.visibility = data.isDir ? 'visible' : 'hidden';
      el.appendChild(chev);

      const icon = document.createElement('span');
      icon.className = 'tree-icon';
      if (data.isDir) {
        icon.innerHTML = (window.icon ? window.icon('dir-collapsed') : '⊞');
      } else {
        icon.textContent = '♫';
      }
      el.appendChild(icon);

      const lbl = document.createElement('span');
      lbl.className = 'tree-label';
      lbl.textContent = data.label;
      el.appendChild(lbl);

      if (data.trackCnt > 0) {
        const cnt = document.createElement('span');
        cnt.className = 'tree-count';
        cnt.textContent = Tf('{0} 首', data.trackCnt);
        el.appendChild(cnt);
      }

      const self = this;
      if (data.isDir) {
        const dirLabel = data.label;
        const dDepth = data.depth;
        const expandFn = this._expandNode.bind(this);
        const collapseFn = this._collapseNode.bind(this);
        var clickTimer = null;
        el.addEventListener('click', function(e) {
          e.stopPropagation();
          if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
          clickTimer = setTimeout(function() {
            clickTimer = null;
            try {
              let nx = el.nextElementSibling;
              while (nx && nx.style.display === 'none') nx = nx.nextElementSibling;
              const isExp = nx && nx.dataset.depth && parseInt(nx.dataset.depth) > dDepth;
              if (isExp) collapseFn(item);
              else expandFn(item);
            } catch(ex) {}
          }, 280);
        });
        el.addEventListener('dblclick', async function(e) {
          e.stopPropagation();
          if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
          try {
            var activeQ = self._getActiveLibQuery();
            if (item.absPath) {
              const base = item.absPath.replace(/[\\\/]+$/, '');
              var q = '%path% PRESENT AND %path% HAS "' + base + '"';
              if (activeQ) q = '(' + q + ') AND ' + activeQ;
              await self._searchAndPlay('文件夹', dirLabel, q);
            } else if (dDepth === 0) {
              expandFn(item).then(async () => {
                if (item.absPath) {
                  const base = item.absPath.replace(/[\\\/]+$/, '');
                  var q2 = '%path% PRESENT AND %path% HAS "' + base + '"';
                  if (activeQ) q2 = '(' + q2 + ') AND ' + activeQ;
                  await self._searchAndPlay('文件夹', dirLabel, q2);
                } else {
                  toast('无法获取文件夹路径', 'error');
                }
              });
            }
          } catch(ex) {}
        });
      } else {
        const fPath = data.absPath;
        el.addEventListener('dblclick', function(e) {
          e.stopPropagation();
          if (!fPath) return;
          // 与双击目录一致：清空当前列表、放入这首并播放
          var _h = libRowToHandle({ absolutePath: fPath, subsong: data.subsong });
          if (_h && _h.path) self._replaceAndPlay('曲目', data.label || '', [_h]);
          else fb.invoke('playback.playPath', { path: fPath }).catch(() => {});
        });
      }

      return el;
    },
    // 同一节点同时只允许一个展开在进行：否则搜索自动展开与手动点击叠在一起时，子项会被重复插入
    _expandNode(item) {
      if (item._expandP) return item._expandP;
      var self = this;
      var p = this._expandNodeInner(item);
      item._expandP = p;
      var done = function() { if (item._expandP === p) item._expandP = null; };
      p.then(done, done);
      return p;
    },
    async _expandNodeInner(item) {
      const el = item.el;
      const chev = el.querySelector('.tree-chevron');
      if (!item.loaded) {
        const loading = document.createElement('div');
        loading.className = 'lib-tree-loading';
        loading.style.cssText = 'padding:6px 0 6px ' + ((item.depth + 1) * 22) + 'px;font-size:11px;color:var(--text-muted);';
        loading.textContent = T('加载中...');
        el.parentNode.insertBefore(loading, el.nextSibling);
        try {
          const params = { rootId: item.rootId, includeFiles: true };
          if (item.pathId) params.pathId = item.pathId;
          const result = await invoke('library.browseTree', params);
          const dirs = result?.directories || [];
          const fils = result?.files || [];
          item.dirs = dirs;
          item.files = fils;
          item.loaded = true;
          item._sqFor = (this._libSearchQuery && this._searchQueryStr) ? this._searchQueryStr : '';   // 这一层是按哪条搜索过滤建出来的
          loading.remove();

          var _filtDirs = dirs;
          var _filtFils = fils;
          if (this._filterDirSet) {
            _filtDirs = dirs.filter(d => this._dirInFilter(d.absolutePath || ''));
          }
          if (this._filterPathSet) {
            _filtFils = fils.filter(f => this._fileInFilter(f.absolutePath || f.path || ''));
          }
          // 库搜索中：该目录下的曲目与“点目录标题加入列表”用同一条查询来过滤，展开的结果与加入列表的结果才一致
          if (this._libSearchQuery && this._searchQueryStr && item.absPath && _filtFils.length) {
            try {
              var _sqBase = String(item.absPath).replace(/[\\\/]+$/, '');
              var _sqAct = this._getActiveLibQuery();
              var _sqQ = '(%path% PRESENT AND %path% HAS "' + _sqBase + '")' + (_sqAct ? ' AND ' + _sqAct : '');
              var _sqR = await invoke('library.query', { query: _sqQ, limit: 500000 });
              var _sqTr = (_sqR && (_sqR.tracks || _sqR.items)) || [];
              var _sqKey = function(p) { return String(p || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase(); };
              var _sqSet = new Set();
              _sqTr.forEach(function(tr) { var k = _sqKey(tr && (tr.absolutePath || tr.path)); if (k) _sqSet.add(k); });
              _filtFils = _filtFils.filter(function(f) { return _sqSet.has(_sqKey(f.absolutePath || f.path)); });
            } catch (eSq) {}
          }

          if (_filtDirs.length === 0 && _filtFils.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'lib-tree-loading';
            empty.style.cssText = 'padding:6px 0 6px ' + ((item.depth + 1) * 22) + 'px;font-size:11px;color:var(--text-muted);';
            empty.textContent = this._filterDirSet ? '无匹配项' : '空文件夹';
            empty.dataset.depth = String(item.depth + 1);
            el.parentNode.insertBefore(empty, el.nextSibling);
            item.expanded = true;
            const _emptyChev = el.querySelector('.tree-chevron');
            if (_emptyChev) _emptyChev.classList.add('expanded');
            this._setTreeDirIcon(item, true);
            return;
          }

          this._natSortNames(_filtDirs);
          const anchor = el.nextSibling;
          for (const d of _filtDirs) {
            var dAbs = d.absolutePath || '';
            var dMatched = this._getMatchedTrackCount(dAbs);
            const child = this._buildTreeRow({
              nodeId: (item.nodeId + '_' + this._treeIdCounter++),
              parentId: item.nodeId,
              label: d.displayName || d.name || '未知',
              rootId: item.rootId,
              pathId: d.pathId || d.id || '',
              depth: item.depth + 1,
              isRoot: false,
              isDir: true,
              trackCnt: dMatched != null ? dMatched : (d.trackCount || 0),
              absPath: dAbs
            });
            el.parentNode.insertBefore(child, anchor);
          }
          var _trkCmp = (a, b) => {
            const da = a.discNumber || 1, db = b.discNumber || 1;
            if (da !== db) return da - db;
            var na = rowTrackNo(a) || 9999, nb = rowTrackNo(b) || 9999;
            if (na !== nb) return na - nb;
            return String(a.absolutePath || a.path || '').localeCompare(String(b.absolutePath || b.path || ''), undefined, { numeric: true });
          };
          fils.sort(_trkCmp);

          // 每首一个文件、另配一个 CUE 的专辑：CUE 里的分轨与同目录下的单曲文件是同一首歌，只留单曲文件（与“发送到列表”一致）
          if (cueFilterOn()) {
            _filtFils = dropEmbeddedCueDupes(dropRedundantCueRows(_filtFils));
          }
          var _hideCueWholeTrackFil = cueFilterOn();
          var _cueFilBase = new Set();
          var _normTreeBase = function(p) {
            return String(p || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\.[^.\\/]+$/, '').toLowerCase();
          };
          if (_hideCueWholeTrackFil) {
            for (var _tf = 0; _tf < fils.length; _tf++) {
              var _tF = fils[_tf];
              var _tSub = _tF.subsong != null ? parseInt(_tF.subsong, 10) : 0;
              if ((!isNaN(_tSub) && _tSub > 0) || /subsong:\d+/i.test(String(_tF.absolutePath || _tF.path || ''))) {
                var _tB = _normTreeBase(_tF.absolutePath || _tF.path || '');
                if (_tB) _cueFilBase.add(_tB);
              }
            }
            _filtFils = _filtFils.filter(function(_f) {
              var _fb = _normTreeBase(_f.absolutePath || _f.path || '');
              var _fs = _f.subsong != null ? parseInt(_f.subsong, 10) : 0;
              return !(_fb && (isNaN(_fs) || _fs <= 0) && _cueFilBase.has(_fb));
            });
          }

          // 过滤 / 搜索会产生新数组（它在上面排序之前就复制出来了），这里按同一规则再排一次，保证显示顺序始终是 碟号 → 曲号
          _filtFils = _filtFils.slice().sort(_trkCmp);

          for (const f of _filtFils) {
            let labelTitle = f.title || f.absolutePath?.split('\\').pop() || f.path?.split('/').pop() || '未知';
            const _fp = String(f.absolutePath || f.path || '');
            const _fpClean = _fp.replace(/^file:\/{1,3}/i, '');
            if (/\.iso(\||$)/i.test(_fpClean)) {
              var _fr = await App._isoMeta.fastResolve(f);
              if (_fr && _fr.m && _fr.m.title) labelTitle = _fr.m.title;
              else if (_fr && _fr.pending) App._isoMeta.resolveTrack(f).catch(function() {});
            }
            const tn = f.trackNumber ? (String(f.trackNumber).padStart(2, '0') + '. ') : '';
            const label = tn + labelTitle;
            const child = this._buildTreeRow({
              nodeId: (item.nodeId + '_f_' + this._treeIdCounter++),
              parentId: item.nodeId,
              label: label,
              rootId: item.rootId,
              pathId: '',
              depth: item.depth + 1,
              isRoot: false,
              isDir: false,
              trackCnt: 0,
              absPath: f.absolutePath || f.path || '',
              subsong: f.subsong
            });
            el.parentNode.insertBefore(child, anchor);
          }
        } catch (e) {
          loading.remove();
          const err = document.createElement('div');
          err.className = 'lib-tree-loading';
          err.style.cssText = 'padding:6px 0 6px ' + ((item.depth + 1) * 22) + 'px;font-size:11px;color:var(--accent-primary);';
          err.textContent = T('加载失败');
          el.parentNode.insertBefore(err, el.nextSibling);
          return;
        }
      }
      this._showChildren(item, true);
      item.expanded = true;
      if (chev) chev.classList.add('expanded');
      this._setTreeDirIcon(item, true);
      this._highlightPlayingInLib('folder');
      if (this._libSearchQuery && this._searchPathSet) this._applySearchFilterToTree();
    },
    _collapseNode(item) {
      let nx = item.el.nextElementSibling;
      while (nx && nx.dataset.depth && parseInt(nx.dataset.depth) > item.depth) {
        nx.style.display = 'none';
        const childItem = this._treeItems.find(t => t.el === nx);
        if (childItem) {
          childItem.expanded = false;
          const cchev = childItem.el.querySelector('.tree-chevron');
          if (cchev) cchev.classList.remove('expanded');
          this._setTreeDirIcon(childItem, false);
        }
        nx = nx.nextElementSibling;
      }
      item.expanded = false;
      const chev = item.el.querySelector('.tree-chevron');
      if (chev) chev.classList.remove('expanded');
      this._setTreeDirIcon(item, false);
    },
    _setTreeDirIcon(item, expanded) {
      if (!item || !item.isDir) return;
      const icon = item.el && item.el.querySelector('.tree-icon');
      if (!icon) return;
      icon.innerHTML = (window.icon
        ? window.icon(expanded ? 'dir-expanded' : 'dir-collapsed')
        : (expanded ? '⊟' : '⊞'));
    },
    _syncTreeDirIcons() {
      (this._treeItems || []).forEach(function(t) {
        if (t && t.isDir && t.el && t.el.parentNode) this._setTreeDirIcon(t, !!t.expanded);
      }, this);
    },
    _showChildren(item, show) {
      const visByDepth = {};
      visByDepth[item.depth] = { expanded: !!show };
      let nx = item.el.nextElementSibling;
      while (nx && nx.dataset.depth && parseInt(nx.dataset.depth) > item.depth) {
        const d = parseInt(nx.dataset.depth);
        const childItem = this._treeItems.find(t => t.el === nx);
        const parentNode = visByDepth[d - 1];
        const visible = !!show && !!(parentNode && parentNode.expanded);
        nx.style.display = visible ? '' : 'none';
        if (childItem) {
          if (!visible) {
            childItem.expanded = false;
            const cchev = childItem.el.querySelector('.tree-chevron');
            if (cchev) cchev.classList.remove('expanded');
            this._setTreeDirIcon(childItem, false);
          }
          visByDepth[d] = childItem;
        } else {
          visByDepth[d] = { expanded: false };
        }
        nx = nx.nextElementSibling;
      }
      if (show) { item.expanded = true; }
    },
    async _refreshLibStats() {
      if ((this._libFilter && this._libFilter.query) || this._libSearchQuery) return;
      var albumEl = $('#libAlbumCount');
      try {
        var totalAlbums = 0;
        var alb = await invoke('library.getAlbums', { limit: 99999 });
        if (alb) {
          var items = alb.items || alb.albums || (Array.isArray(alb) ? alb : []);
          if (items && typeof items.length === 'number') {
            totalAlbums = items.length;
          }
        }
        if (albumEl) albumEl.textContent = Tf('{0} 专辑', totalAlbums);
      } catch (e) {
      }
    },
    _coverCache: {},
    _coverCacheOrder: [],
    _coverCacheMax: 200,
    _coverCacheBytes: 0,
    // 封面 LRU 按字节上限回收：getForTrack 回原尺寸图，单张可数百 KB，只限张数会让堆涨到上百 MB
    _coverCacheByteMax: 24 * 1024 * 1024,
    _coverCacheSet: function(key, url) {
      if (!key || !url) return;
      var prev = this._coverCache[key];
      if (prev !== undefined) this._coverCacheBytes -= (prev.length + 48);
      else this._coverCacheOrder.push(key);
      this._coverCache[key] = url;
      this._coverCacheBytes += (url.length + 48);
      var order = this._coverCacheOrder;
      while (order.length > 1 &&
             (order.length > this._coverCacheMax || this._coverCacheBytes > this._coverCacheByteMax)) {
        var k = order.shift();
        if (k === key) { order.push(k); continue; }
        var v = this._coverCache[k];
        if (v !== undefined) {
          this._coverCacheBytes -= (v.length + 48);
          delete this._coverCache[k];
        }
      }
    },
    _coverCacheDelete: function(key) {
      var v = this._coverCache[key];
      if (v !== undefined) this._coverCacheBytes -= (v.length + 48);
      delete this._coverCache[key];
      var i = this._coverCacheOrder.indexOf(key);
      if (i >= 0) this._coverCacheOrder.splice(i, 1);
    },
    _coverMissing: {},
    _coverFail: {},
    // 封面失败计数：连续失败达上限才判定“无图”，避免瞬时失败（宿主忙/解码中断）把封面永久判死
    _noteCoverFail: function(path, maxFails) {
      if (!path) return;
      var n = (this._coverFail[path] || 0) + 1;
      this._coverFail[path] = n;
      if (n >= (maxFails || 3)) this._coverMissing[path] = true;
    },
    _clearCoverFail: function(path) {
      if (!path) return;
      delete this._coverFail[path];
    },
    // 失败过的封面 URL 不再重插，否则看门狗每轮重试会让 <img> 与 ♫ 反复切换（闪跳）
    _coverBadUrl: {},
    _applyPlCardCover: function(coverEl, url, path, key) {
      if (!coverEl || !url) return;
      var self = this;
      // data URL 很长，只用“长度+前缀”做签名，避免把几十 KB 的字符串当 key 存着
      var urlSig = url.length > 200 ? (url.length + ':' + url.substr(0, 48)) : url;
      var badKey = String(path || '') + '|' + urlSig;
      if (this._coverBadUrl[badKey]) {
        coverEl.textContent = '♫';
        this._noteCoverFail(path, 2);
        return;
      }
      // 已有 <img> 就原地换 src，不重建节点（清空重插会让整屏卡片依次闪一下）
      var im = coverEl.querySelector('img');
      if (!im) {
        coverEl.innerHTML = '';
        im = document.createElement('img');
        im.alt = '';
        im.loading = 'lazy';
        im.decoding = 'async';
        coverEl.appendChild(im);
      }
      im.onerror = function() {
        self._coverBadUrl[badKey] = true;
        if (key) self._coverCacheDelete(key);
        // fb2k:// 由宿主资源处理器解析，解析不出时改问专辑封面管理器（artwork.getForTrack，含外置封面）
        if (path && !self._artRetry[path]) {
          self._artRetry[path] = true;
          self._fbAlbumArtUrl(path).then(function(du) {
            if (!du) {
              coverEl.textContent = '♫';
              self._noteCoverFail(path, 3);
              return;
            }
            // data URL 体积大，只留最近的 8 条给落盘复用，其余丢弃
            var pk = Object.keys(self._pendingPixels);
            while (pk.length >= 8) { delete self._pendingPixels[pk.shift()]; }
            self._pendingPixels[path] = du;
            if (key) self._coverCacheSet(key, du);
            self._applyPlCardCover(coverEl, du, path, key);
          });
          return;
        }
        coverEl.textContent = '♫';
        self._noteCoverFail(path, 3);
      };
      if (im.getAttribute('src') !== url) im.src = url;
    },
    // 滚动阶段直接把 fb2k:// 挂到 <img>：零读盘零编码，也不写 _coverCache（否则升级阶段会跳过）
    _setPlCardSrc: function(card, url) {
      if (!card || !url) return;
      var coverEl = card.querySelector('.card-cover');
      if (!coverEl) return;
      var im = coverEl.querySelector('img');
      if (!im) {
        coverEl.innerHTML = '';
        im = document.createElement('img');
        im.alt = '';
        im.loading = 'lazy';
        im.decoding = 'async';
        coverEl.appendChild(im);
      }
      if (im.getAttribute('src') !== url) im.src = url;
    },
    // 管理器取到的像素暂存，供落盘直接使用，避免再向宿主请求一次
    _artRetry: {},
    _pendingPixels: {},
    _readThumbCache: async function(album, artist, trackPath) {
      if (!album || !trackPath) return null;
      var dir = await _getThumbDir();
      if (!dir) return null;
      var cands = [];
      var key = await this._eoleCacheKey(album, artist, trackPath);
      if (key) cands.push(key);
      // 目录哈希的缩略图只给“标签不足、没法按专辑算键”的曲目用（与 _thumbKeyFor 写盘规则一致）；
      // 有专辑键的曲目不能再退到它，否则同一文件夹里不同专辑/歌手的曲目会共用同一张图（如“单曲”文件夹）
      if (!key) {
        var folder = this._extractPlFolder(trackPath);
        if (folder) cands.push('p' + this._shortFolderHash(folder) + '.jpg');
      }
      for (var i = 0; i < cands.length; i++) {
        try {
          // 读缓存目录要加超时（可能在链路盘/NAS，挂住会占着 _plBatchBusy，挡住滚动预读）
          var r = await _withTimeout(fb.file.read(dir + cands[i], { encoding: 'binary' }), 2500, null);
          if (r && r.content && r.content.length > 200) {
            return 'data:image/jpeg;base64,' + r.content;
          }
        } catch (e) { }
      }
      return null;
    },
    _thumbWriteQueue: [],
    _thumbWriteBusy: false,
    _thumbWriteActive: 0,
    _thumbWriteMax: 2,
    _thumbWriteStartedAt: 0,
    _enqueueThumbWrite: function(album, artist, cardEl) {
      if (!album || !cardEl) return;
      var q = this._thumbWriteQueue;
      if (q.length >= 300) return;
      if (!q.length) this._thumbQueueSince = Date.now();
      q.push({ album: album, artist: artist, card: cardEl });
      this._drainThumbWriteQueue();
    },
    _drainThumbWriteQueue: function() {
      var self = this;
      if (!this._thumbWriteQueue.length) return;
      // 编码已移到 worker，允许 2 个 IPC 并行（超过仍串行，避免 NAS 并发过高）
      if ((this._thumbWriteActive || 0) >= (this._thumbWriteMax || 2)) return;
      // 滚动/拖动期间暂停写盘编码，停稳 400ms 后继续；队列首项等待超 1s 就不再让路（否则永远等不到窗口）
      var aged = Date.now() - (this._thumbQueueSince || 0) > 1000;
      if (!aged && Date.now() - (this._plScrollMovingAt || 0) < 400) {
        if (!this._thumbWriteTimer) {
          this._thumbWriteTimer = setTimeout(function() {
            self._thumbWriteTimer = null;
            self._drainThumbWriteQueue();
          }, 400);
        }
        return;
      }
      this._thumbWriteActive = (this._thumbWriteActive || 0) + 1;
      this._thumbWriteBusy = true;
      this._thumbWriteStartedAt = Date.now();
      var item = this._thumbWriteQueue.shift();
      var next = function() {
        self._thumbWriteActive = Math.max(0, (self._thumbWriteActive || 1) - 1);
        self._thumbWriteBusy = self._thumbWriteActive > 0;
        if (self._thumbWriteActive === 0) self._thumbWriteStartedAt = 0;
        if (!self._thumbWriteQueue.length && self._thumbWriteActive === 0) {
          self._thumbQueueSince = 0;
          return;
        }
        setTimeout(function() { self._drainThumbWriteQueue(); }, 20);
      };
      // 只处理上屏的卡片：卡片已离屏就跳过，不再为它取图
      var work;
      if (!item.card || !item.card.isConnected) { next(); return; }
      else work = this._writeThumbCache(item.album, item.artist, item.card);
      Promise.resolve(work).catch(function() {}).then(next);
    },
    // 缩略图编码交给 worker（解码/缩放/JPEG 全在 worker），失败或环境不支持返回 null，由主线程 canvas 兜底
    _thumbWorker: null,
    _thumbWorkerSeq: 0,
    _thumbWorkerWait: null,
    _encodeViaWorker: async function(url) {
      if (typeof Worker === 'undefined' || !url) return null;
      var self = this;
      try {
        if (!this._thumbWorker) {
          this._thumbWorkerWait = {};
          var w = new Worker('js/thumb-worker.js');
          w.onmessage = function(e) {
            var d = e.data || {};
            var cb = self._thumbWorkerWait[d.id];
            if (!cb) return;
            delete self._thumbWorkerWait[d.id];
            cb(d.dataUrl || null);
          };
          w.onerror = function() { self._thumbWorkerBroken = true; };
          this._thumbWorker = w;
        }
        if (this._thumbWorkerBroken) return null;
        var id = ++this._thumbWorkerSeq;
        var p = new Promise(function(resolve) { self._thumbWorkerWait[id] = resolve; });
        this._thumbWorker.postMessage({ id: id, url: url, size: 250 });
        var out = await _withTimeout(p, 6000, null);
        if (!out) { delete this._thumbWorkerWait[id]; }
        return out;
      } catch (e) {
        this._thumbWorkerBroken = true;
        return null;
      }
    },
    _encodeThumbSquare: async function(source) {
      var size = 250;
      if (typeof OffscreenCanvas !== 'undefined' && OffscreenCanvas.prototype.convertToBlob) {
        try {
          var oc = new OffscreenCanvas(size, size);
          oc.getContext('2d').drawImage(source, 0, 0, size, size);
          var blob = await _withTimeout(oc.convertToBlob({ type: 'image/jpeg', quality: 0.75 }), 4000, null);
          if (blob) return await new Promise(function(resolve) {
            var fr = new FileReader();
            fr.onload = function() { resolve(String(fr.result)); };
            fr.onerror = function() { resolve(null); };
            fr.readAsDataURL(blob);
          });
        } catch (e) { }
      }
      var c = document.createElement('canvas');
      c.width = size; c.height = size;
      c.getContext('2d').drawImage(source, 0, 0, size, size);
      return c.toDataURL('image/jpeg', 0.75);
    },
    // 无封面写 <key>.none 标记到缓存目录（内容=首曲 mtime）：曲目未变即判定无封面、零 NAS，替换后自动失效
    _thumbMtime: async function(firstPath) {
      var ix = this._albumIdx && this._albumIdx[firstPath];
      if (ix && ix.m) return ix.m;
      try {
        var r = await _withTimeout(fb.titleformat.eval('[%last_modified%]', firstPath), 3000, null);
        if (r && r.result) return String(r.result).trim();
      } catch (e) { }
      return '';
    },
    _thumbNoneValid: async function(nonePath, firstPath) {
      try {
        var e = await _withTimeout(fb.file.exists(nonePath), 2000, null);
        if (!e || !e.exists) return false;
        var old = await this._fileReadText(nonePath);
        if (!old || !old.trim()) return false;
        var mt = await this._thumbMtime(firstPath);
        return !!mt && old.trim() === mt;
      } catch (e) { return false; }
    },
    _thumbWriteNone: async function(nonePath, firstPath) {
      try {
        var mt = await this._thumbMtime(firstPath);
        if (!mt) return;
        await _withTimeout(fb.file.write(nonePath, mt, { encoding: 'utf8' }), 2000, null);
      } catch (e) { }
    },
    // 无封面专辑的跳过名单（跨会话持久）。存的是路径哈希，避免又撑大 localStorage/面板配置。
    _thumbSkip: null,
    _thumbSkipSet: function() {
      if (this._thumbSkip) return this._thumbSkip;
      var set = {};
      try {
        var arr = JSON.parse(localStorage.getItem('fprism_thumb_skip_v2') || '[]');
        if (Array.isArray(arr)) { for (var i = 0; i < arr.length; i++) set[arr[i]] = 1; }
      } catch (e) { }
      this._thumbSkip = set;
      return set;
    },
    _isThumbSkip: function(path) {
      return !!path && !!this._thumbSkipSet()[this._shortFolderHash(path)];
    },
    _markThumbSkip: function(path) {
      if (!path) return;
      var set = this._thumbSkipSet();
      var h = this._shortFolderHash(path);
      if (set[h]) return;
      set[h] = 1;
      try { localStorage.setItem('fprism_thumb_skip_v2', JSON.stringify(Object.keys(set))); } catch (e) { }
    },
    _writeThumbCache: async function(album, artist, cardEl) {
      if (!album || !cardEl || !cardEl.isConnected) return;
      var domImg = cardEl.querySelector('.card-cover img') || cardEl.querySelector('.grp-cover');
      if (domImg && domImg.src &&
          !domImg.src.startsWith('fb2k://') && !domImg.src.startsWith('data:image/') && !domImg.src.startsWith('blob:')) {
        domImg = null;
      }
      var firstPath = cardEl.dataset.path || cardEl.getAttribute('data-cover');
      if (!firstPath) return;
      await this._writeThumbCore(album, artist, firstPath, domImg);
    },
    // domImg 可为 null（回填任务没有上屏的 <img>），此时直接走 artwork 取字节
    _writeThumbCore: async function(album, artist, firstPath, domImg, keyOverride) {
      try {
        var dir = await _getThumbDir();
        if (!dir) return;
        var kk = keyOverride ? { key: keyOverride } : await this._thumbKeyFor(album, artist, firstPath);
        if (!kk) return;
        var key = kk.key;
        var nonePath = dir + key + '.none';
        var cachePath = dir + key;
        if (this._thumbKnown[cachePath]) return;
        var exist = await _withTimeout(fb.file.exists(cachePath), 3000, null);
        if (exist && exist.exists) { this._thumbKnown[cachePath] = 1; return; }
        // 有“无封面”标记且曲目未变：直接跳过，零 NAS 访问
        if (await this._thumbNoneValid(nonePath, firstPath)) {
          this._markThumbSkip(firstPath);
          return;
        }

        var dataUrl = null;
        // 界面上已经是 data: 图像（来自磁盘缓存）时直接编码，零 IPC
        try {
          if (domImg && domImg.src.indexOf('data:image/') === 0 && domImg.complete && domImg.naturalWidth > 0) {
            dataUrl = await this._encodeViaWorker(domImg.src);
            if (!dataUrl) dataUrl = await this._encodeThumbSquare(domImg);
          }
        } catch (e) { dataUrl = null; }
        // 管理器刚取到的真实字节（显示兜底时顺手留下），直接复用，省一次宿主请求
        if (!dataUrl && this._pendingPixels[firstPath]) {
          var pu = this._pendingPixels[firstPath];
          delete this._pendingPixels[firstPath];
          dataUrl = await this._encodeViaWorker(pu);
          if (!dataUrl) dataUrl = await this._encodeFromUrl(pu);
        }
        // fb2k:// 只是显示句柄（不可持久化），画进 canvas 必抛错；落盘只能另取 artwork.getForTrack 的真实字节
        if (!dataUrl) dataUrl = await this._encodeFromArtworkApi(firstPath);
        // 真没有可用的封面：写“无封面”标记并跳过，避免每轮回填重复枚举 NAS 目录
        if (!dataUrl) {
          this._markThumbSkip(firstPath);
          await this._thumbWriteNone(nonePath, firstPath);
          return;
        }
        var comma = String(dataUrl).indexOf(',');
        if (comma < 0) return;
        var b64 = String(dataUrl).slice(comma + 1);
        var wr = await _withTimeout(fb.file.write(cachePath, 'base64:' + b64, { encoding: 'binary' }), 6000, null);
        if (wr && wr.success !== false) this._thumbKnown[cachePath] = 1;
      } catch (e) { }
    },
    _encodeFromUrl: async function(url) {
      var self = this;
      return await new Promise(function(resolve) {
        var img = new Image();
        var tm = setTimeout(function() { resolve(null); }, 5000);
        img.onload = function() {
          clearTimeout(tm);
          self._encodeThumbSquare(img).then(function(u) { resolve(u); }).catch(function() { resolve(null); });
        };
        img.onerror = function() { clearTimeout(tm); resolve(null); };
        img.src = url;
      });
    },
    _encodeFromArtworkApi: async function(firstPath) {
      var dataUrl = null;
      // 首选 artwork.getForTrack：走专辑封面管理器（也会找到文件夹封面），返回真实 data URL
      try {
        var ft = await _withTimeout(fb.artwork.getForTrack(firstPath, 'front'), 4000, null);
        if (ft && ft.success !== false && ft.available !== false &&
            ft.dataUrl && String(ft.dataUrl).indexOf('data:image/') === 0) {
          dataUrl = await this._encodeViaWorker(String(ft.dataUrl));
          if (!dataUrl) dataUrl = await this._encodeFromUrl(String(ft.dataUrl));
        }
      } catch (e) { }
      // 管理器找不到即 foobar2000 规则下无封面，不再自建文件名兜底，由调用方写 <key>.none（含首曲 mtime）
      return dataUrl;
    },
    // 专辑索引：整库一次 titleformat.evalFieldsBatch 求值（c=eole crc32 链，m=mtime），落盘 pl-index.json，签名一致即复用
    _ALBUM_IDX_TF: '$if(%album artist%,$if(%album%,$crc32(%album artist%##%album%),undefined),$if(%artist%,$if(%album%,$crc32(%artist%##%album%),undefined),$if(%album%,$crc32(%album%),undefined)))',
    _albumIdx: null,
    _albumIdxSigVal: '',
    _albumIdxPath: null,
    _albumIdxFile: async function() {
      if (this._albumIdxPath) return this._albumIdxPath;
      try {
        var pr = await _withTimeout(fb.misc.getProfilePath(), 2000, null);
        var prof = (pr && (pr.path || pr.value)) || '';
        if (!prof) return null;
        this._albumIdxPath = prof + '\\wsh-data\\pl-index.json';
      } catch (e) { return null; }
      return this._albumIdxPath;
    },
    _albumIdxSig: function(items, cv) {
      if (!items || !items.length) return '';
      // 签名优先 contentVersion（插入/删除/重排/替换都会 +1，带 playlistGuid 防撞车）；不可用时退回旧的“条数+首尾路径”（需兼容）
      if (cv) return 'cv|' + (this._plGuid || '') + '|' + cv;
      var n = items.length;
      var p0 = String(items[0].absolutePath || items[0].path || '');
      var pz = String(items[n - 1].absolutePath || items[n - 1].path || '');
      return n + '|' + p0 + '|' + pz;
    },
    _fileReadText: async function(path) {
      // 文档：file.read 默认 utf-8 按文本返回 content；只有 encoding 恰为 'binary' 才是 Base64
      var rd = await _withTimeout(fb.file.read(path), 3000, null);
      if (!rd) return '';
      return typeof rd.content === 'string' ? rd.content : '';
    },
    _albumIdxLoad: async function(sig, items) {
      try {
        var f = await this._albumIdxFile();
        if (!f) return null;
        var e = await _withTimeout(fb.file.exists(f), 2000, null);
        if (!e || !e.exists) return null;
        var txt = await this._fileReadText(f);
        if (!txt) return null;
        var obj = JSON.parse(txt);
        if (!obj || !obj.a) return null;
        // !sig = “不管签名，能复用就复用”（缓存键与列表无关）
        if (!sig) return obj.a;
        if (obj.sig === sig) return obj.a;
        // 旧签名（“条数|首尾路径”）条数一致即复用，避免升级格式后整库重建（4000 专辑要在 NAS 逐个读文件）
        var lg = String(obj.sig || '');
        if (items && lg.indexOf('cv|') !== 0 && parseInt(lg, 10) === items.length) {
          return obj.a;
        }
        return null;
      } catch (e) { return null; }
    },
    _albumIdxEnsure: async function(items) {
      try {
        if (!items || !items.length) return;
        var sig = this._albumIdxSig(items, this._plContentVersion);
        var map = this._albumIdx;
        // 缓存键只与专辑名/艺术家有关，与列表顺序/版本无关：已有就复用，不因 contentVersion 变化整库重建
        if (!map || !Object.keys(map).length) {
          var loaded = await this._albumIdxLoad(null, items);
          map = loaded || {};
        }
        var added = 0;
        for (var i = 0; i < items.length; i++) {
          var t = items[i];
          var p = t && (t.absolutePath || t.path);
          if (!p) continue;
          var ent = map[p];
          if (ent && ent.c) continue;
          var c = this._albumKeyFromRow(t);
          if (c) { map[p] = { c: c }; added++; }
          else if (!ent) map[p] = {};
        }
        this._albumIdx = map;
        if (sig) this._albumIdxSigVal = sig;
        if (!added) return;
        var f = await this._albumIdxFile();
        if (f) {
          await _withTimeout(fb.file.write(f, JSON.stringify({ sig: sig || '', t: Date.now(), a: map }), { encoding: 'utf8' }), 6000, null);
        }
      } catch (e) { }
    },
    // 由行内标签直接算缓存键（同 eole 的 $crc32(%album artist%##%album%)），不走 titleformat、不读文件
    _albumKeyFromRow: function(t) {
      if (!t) return null;
      var alb = String(t.album || '').trim();
      // 无专辑标签时不按曲名散列，交给 _thumbKeyFor 用目录路径哈希，让同目录曲目共用一张缩略图
      if (!alb) return null;
      var aa = String(t.albumArtist || '').trim() || String(t.artist || '').trim();
      var s = aa ? (aa + '##' + alb) : alb;
      var n = _crc32u(s);
      return n ? String(n) + '.jpg' : null;
    },
    // 专辑缓存键优先 eole 的 crc32 规则；标签不足（无 album/artist/title，如 SACD-ISO 子目录）时退回目录路径哈希
    _thumbKeyFor: async function(album, artist, firstPath) {
      var k = await this._eoleCacheKey(album, artist, firstPath);
      if (k) return { key: k, tagged: true };
      var folder = this._extractPlFolder(firstPath);
      if (!folder) return null;
      return { key: 'p' + this._shortFolderHash(folder) + '.jpg', tagged: false };
    },
    _eoleCacheKey: async function(album, artist, trackPath) {
      if (!trackPath) return null;
      // 索引命中：直接返回，省掉每张专辑一次 IPC
      var ix = this._albumIdx && this._albumIdx[trackPath];
      if (ix) return ix.c || null;
      // 列表里已有这行的标签：直接按标签算，不向宿主发 titleformat（省 IPC，也避免并发时拿到别的曲目的结果）
      var rowK = this._rowByPath(trackPath);
      if (rowK) return this._albumKeyFromRow(rowK);
      // 找不到行时才问宿主；但 CUE / 子曲目路径经 titleformat.eval 按路径求值会得到别的曲目的结果（实测多张不同专辑返回同一个键），这类路径不查，退回文件夹哈希
      if (/\.cue$|\|/i.test(String(trackPath))) return null;
      try {
        var pattern = '$if(%album artist%,$if(%album%,$crc32(%album artist%##%album%),undefined),$if(%artist%,$if(%album%,$crc32(%artist%##%album%),undefined),$if(%album%,$crc32(%album%),undefined)))';
        var r = await _withTimeout(fb.titleformat.eval(pattern, trackPath), 3000, null);
        if (r && r.result) {
          var str = String(r.result).toLowerCase();
          // titleformat 的 undefined 是字面字符串，不能当哈希（否则缺元数据曲目共用 undefined.jpg，先写的赢）
          // 注意：不再有“只有标题就按标题散列”这一档——CUE 整轨等曲目的首曲标题常常相同（如 Track 01），会让不同专辑共用一个缓存文件
          if (str === 'undefined') return null;
          var out = '';
          for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i);
            if ((c > 96 && c < 123) || (c > 47 && c < 58)) out += str.charAt(i);
          }
          return out ? out + '.jpg' : null;
        }
      } catch (e) {}
      return null;
    },
    _lazyLoadCovers(container) {
      const headers = container.querySelectorAll('.pl-group-header[data-cover]');
      if (!headers.length) return;
      var cache = this._coverCache;
      var self = this;
      headers.forEach(function(tr) {
        var path = tr.getAttribute('data-cover');
        if (!path) {
          var icon = tr.querySelector('.grp-icon');
          if (icon) icon.style.display = 'inline-flex';
          return;
        }
        if (cache[path]) {
          self._applyPlCover(tr, cache[path], path);
        } else {
          self._lazyLoadPlCover(tr);
        }
      });
    },
    // 不要用路径拼 CSS 属性选择器：\A、\b、\f 会被当转义序列，匹配不到新节点（如全部折叠后要滚一下才出图）；按属性值逐项比较
    _findLiveCoverEl: function(p) {
      var sc = this._plScrollContent;
      if (!sc || !p) return null;
      var els = sc.querySelectorAll('.pl-group-header[data-cover]');
      for (var i = 0; i < els.length; i++) {
        if (els[i].getAttribute('data-cover') === p) return els[i];
      }
      return null;
    },
    _lazyLoadPlCover: async function(el) {
      if (!el) return;
      var p = el.getAttribute('data-cover');
      if (!p) return;
      if (this._coverMissing[p]) return;
      if (!this._plCoverLoading) this._plCoverLoading = {};
      if (this._coverCache[p]) { this._applyPlCover(el, this._coverCache[p], p); return; }
      if (this._plCoverLoading[p]) return;
      this._plCoverLoading[p] = true;
      var self = this;
      try {
        var album = el.getAttribute('data-album') || '';
        var artist = el.getAttribute('data-artist') || '';
        var dataUrl = null;
        try { dataUrl = await self._readThumbCache(album, artist, p); } catch (e) {}
        if (dataUrl) {
          self._coverCacheSet(p, dataUrl);
          var live = self._findLiveCoverEl(p);
          self._applyPlCover(live || el, dataUrl, p);
          return;
        }
        if (!self._plCoverSlots) self._plCoverSlots = 0;
        while (self._plCoverSlots >= 2) {
          await new Promise(function(r) { setTimeout(r, 200); });
        }
        self._plCoverSlots++;
        try {
          var r = await fb.artwork.getFb2kUrlByPath(p, 'front', { maxSize: 400 });
          if (r && r.available && r.dataUrl) {
            self._coverCacheSet(p, r.dataUrl);
            var live2 = self._findLiveCoverEl(p);
            self._applyPlCover(live2 || el, r.dataUrl, p);
            self._enqueueThumbWrite(album, artist, live2 || el);
          }
        } finally {
          self._plCoverSlots--;
        }
      } finally {
        self._plCoverLoading[p] = false;
      }
    },
    _applyPlCover: function(el, url, missingKey) {
      if (!el || !url) return;
      var self = this;
      var img = el.querySelector('.grp-cover');
      var icon = el.querySelector('.grp-icon');
      if (img) {
        img.onerror = function() {
          img.style.display = 'none';
          if (icon) icon.style.display = 'inline-flex';
          if (missingKey) self._coverMissing[missingKey] = true;
        };
        img.src = url; img.style.display = '';
      }
      if (icon) icon.style.display = 'none';
    },
    _natSortNames(arr, getName) {
      const getType = (ch) => {
        if (!ch) return 5;
        const c = ch.charCodeAt(0);
        if (c >= 0x30 && c <= 0x39) return 2;
        if ((c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A)) return 3;
        if (c >= 0x4E00 && c <= 0x9FFF) return 4;
        return 1;
      };
      const cmpChar = (a, b) => {
        const ta = getType(a), tb = getType(b);
        if (ta !== tb) return ta - tb;
        if (ta === 2) return Number(a) - Number(b);
        if (ta === 4) return a.localeCompare(b, 'zh-CN');
        if (ta === 3) return a.toLowerCase().localeCompare(b.toLowerCase());
        return a.charCodeAt(0) - b.charCodeAt(0);
      };
      arr.sort((a, b) => {
        const na = (getName ? getName(a) : (a.displayName || a.name)) || '';
        const nb = (getName ? getName(b) : (b.displayName || b.name)) || '';
        const maxLen = Math.max(na.length, nb.length);
        for (let i = 0; i < maxLen; i++) {
          const ca = i < na.length ? na[i] : '', cb = i < nb.length ? nb[i] : '';
          if (ca !== cb) { const r = cmpChar(ca, cb); if (r !== 0) return r; }
        }
        return na.length - nb.length;
      });
    },
    async _loadPlaySettings() {
      try {
        const cursor = await invoke('config.getCursorFollowPlayback');
        if ($('#chkFollowCursor')) $('#chkFollowCursor').checked = cursor?.enabled || false;
      } catch (e) {}
      try {
        const follow = await invoke('config.getPlaybackFollowCursor');
        if ($('#chkCursorFollowPlayback')) $('#chkCursorFollowPlayback').checked = follow?.enabled || false;
      } catch (e) {}
      try {
        const rg = await invoke('config.getReplaygainMode');
        if ($('#selReplaygain')) $('#selReplaygain').value = rg?.mode ?? 0;
      } catch (e) {}
    },
    _savePl() {
      localStorage.setItem('fb2k_last_playlist', this.curPl);
      try {
        if (this._userPl !== undefined && this._userPl >= 0) {
          localStorage.setItem('fb2k_user_pl', String(this._userPl));
        }
      } catch (e) {}
    },
    _loadPlColumns() {
      var def = ['index', 'title', 'album', 'artist', 'genre', 'year', 'format', 'bitrate', 'duration'];
      try {
        var raw = localStorage.getItem('fb2k_pl_columns');
        if (!raw) return def.slice();
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr) || !arr.length) return def.slice();
        var valid = this._allColDefs.map(function(d) { return d.id; });
        var cols = [];
        arr.forEach(function(cid) {
          if (valid.indexOf(cid) >= 0 && cols.indexOf(cid) < 0 && cid !== 'duration') cols.push(cid);
        });
        cols.push('duration');
        return cols.length ? cols : def.slice();
      } catch (e) { return def.slice(); }
    },
    _savePlColumns() {
      try { localStorage.setItem('fb2k_pl_columns', JSON.stringify(this._plColumns)); } catch (e) {}
    },
    _defaultPlG() {
      return { index: 0.8, title: 4, artist: 3, album: 3, year: 1, genre: 2, albumArtist: 3, filename: 3, format: 1, bitrate: 1.2, duration: 1.2 };
    },
    _loadPlColWidths() {
      try {
        const raw = localStorage.getItem('fb2k_pl_col_widths_g');
        if (!raw) return {};
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object') return {};
        const out = {};
        Object.keys(obj).forEach(function(k) {
          const v = +obj[k];
          if (isFinite(v) && v > 0) out[k] = v;
        });
        return out;
      } catch (e) { return {}; }
    },
    _savePlColWidth(name, g) {
      if (!name) return;
      try {
        const widths = this._loadPlColWidths();
        widths[name] = Math.max(0.1, +(+g).toFixed(3));
        localStorage.setItem('fb2k_pl_col_widths_g', JSON.stringify(widths));
      } catch (e) {}
    },
    _loadPlColAligns() {
      try {
        const raw = localStorage.getItem('fb2k_pl_col_aligns');
        if (!raw) return {};
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object') return {};
        const out = {};
        Object.keys(obj).forEach(function(k) {
          if (obj[k] === 'left' || obj[k] === 'center' || obj[k] === 'right') out[k] = obj[k];
        });
        delete out.duration;   // 时长列固定右对齐（数字列），旧设置里存过的值也不再生效
        return out;
      } catch (e) { return {}; }
    },
    _savePlColAlign(name, align) {
      if (!name) return;
      try {
        const aligns = this._loadPlColAligns();
        aligns[name] = align;
        localStorage.setItem('fb2k_pl_col_aligns', JSON.stringify(aligns));
      } catch (e) {}
    },
    _movePlColumn(fromId, toId) {
      if (!fromId || !toId || fromId === 'duration' || toId === 'duration' || fromId === toId) return;
      var cols = this._plColumns.slice();
      var from = cols.indexOf(fromId);
      var to = cols.indexOf(toId);
      if (from < 0 || to < 0 || from === to) return;
      cols.splice(from, 1);
      var newTo = cols.indexOf(toId);
      cols.splice(from < to ? newTo + 1 : newTo, 0, fromId);
      var di = cols.indexOf('duration');
      if (di >= 0) { cols.splice(di, 1); cols.push('duration'); }
      this._plColumns = cols;
      this._savePlColumns();
      this._rebuildPlHeader();
      this.refreshPl();
    },
    // 编码名简写：Monkey's Audio → APE（编码列显示与排序共用）
    _codecShort(c) { c = String(c == null ? '' : c); return /monkey/i.test(c) ? 'APE' : c; },
    _basenameNoExt(p) {
      var n = String(p || '').replace(/\\/g, '/').split('/').pop();
      return n.replace(/\.[^.\/]+$/, '');
    },
    _ratingHtml(rating) {
      rating = parseInt(rating, 10) || 0;
      var html = '';
      for (var i = 1; i <= 5; i++) {
        var active = i <= rating;
        html += '<span class="star' + (active ? ' active' : '') + '" data-n="' + i + '">' + (active ? '★' : '☆') + '</span>';
      }
      return html;
    },
    async _updateNpRating(path) {
      if (!path) {
        if ($('#trackRating')) $('#trackRating').innerHTML = '';
        if ($('#cd-rating')) $('#cd-rating').innerHTML = '';
        return;
      }
      this._ratingCache = this._ratingCache || {};
      var self = this;
      var renderRating = function(rating) {
        var html = self._ratingHtml(rating);
        var tr = $('#trackRating');
        if (tr) { tr.innerHTML = html; tr.dataset.path = path; }
        var cr = $('#cd-rating');
        if (cr) { cr.innerHTML = html; cr.dataset.path = path; }
      };
      if (this._ratingCache[path] != null) {
        renderRating(this._ratingCache[path]);
      } else {
        renderRating(0);
      }
      try {
        var r = await invoke('rating.get', { path: path });
        var val = (r && r.rating != null) ? r.rating : 0;
        this._ratingCache[path] = val;
        renderRating(val);
      } catch (e) {}
    },
    _restoreNpRating(ratingEl) {
      if (!ratingEl || !ratingEl.dataset.path) return;
      var path = ratingEl.dataset.path;
      var r = this._ratingCache && this._ratingCache[path] != null ? this._ratingCache[path] : 0;
      ratingEl.innerHTML = this._ratingHtml(r);
    },
    _restoreRatingDisplay(span) {
      if (!span) return;
      var path = span.closest('.pl-track')?.dataset.path || '';
      var r = this._ratingCache && this._ratingCache[path] != null ? this._ratingCache[path] : 0;
      span.innerHTML = this._ratingHtml(r);
      span.removeAttribute('data-preview');
    },
    async _setTrackRating(path, rating, spanEl) {
      if (!path) return;
      try {
        await invoke('rating.set', { path: path, rating: rating });
        this._ratingCache = this._ratingCache || {};
        this._ratingCache[path] = rating;
        if (spanEl) {
          spanEl.innerHTML = this._ratingHtml(rating);
          spanEl.setAttribute('data-loaded', '1');
          spanEl.removeAttribute('data-preview');
        }
        var content = document.getElementById('plScrollContent');
        if (content) {
          content.querySelectorAll('span[data-col="rating"][data-path="' + path.replace(/"/g, '&quot;') + '"]').forEach(function(s) {
            if (s !== spanEl) s.innerHTML = this._ratingHtml(rating);
          }, this);
        }
        var tr = $('#trackRating');
        if (tr && tr.dataset.path === path) tr.innerHTML = this._ratingHtml(rating);
        var cr = $('#cd-rating');
        if (cr && cr.dataset.path === path) cr.innerHTML = this._ratingHtml(rating);
      } catch (e) { toast('评分设置失败', 'error'); }
    },
    _lazyLoadStreamMeta() {
      var needCodec = this._plColumns.indexOf('format') >= 0;
      var needBit = this._plColumns.indexOf('bitrate') >= 0;
      var needRating = this._plColumns.indexOf('rating') >= 0;
      if (!needCodec && !needBit && !needRating) return;
      var content = document.getElementById('plScrollContent');
      if (!content) return;
      var groups = [];
      var ratingSpans = [];
      content.querySelectorAll('span[data-col][data-kind][data-path]').forEach(function(span) {
        var p = span.getAttribute('data-path');
        if (!p || span.getAttribute('data-loaded')) return;
        var kind = span.getAttribute('data-kind');
        if (kind === 'rating') {
          ratingSpans.push({ path: p, span: span });
          return;
        }
        if (span.textContent) { span.setAttribute('data-loaded', '1'); return; }
        var found = groups.find(function(g) { return g.path === p; });
        if (found) {
          found.spans.push(span);
          if (kind === 'format') found.kinds.codec = true;
          else found.kinds.bitrate = true;
        } else {
          groups.push({ path: p, spans: [span], kinds: { codec: kind === 'format', bitrate: kind === 'bitrate' } });
        }
      }, this);
      if (ratingSpans.length) {
        this._ratingCache = this._ratingCache || {};
        var rBatch = 8, rIdx = 0;
        var self = this;
        var rStep = function() {
          var chunk = ratingSpans.slice(rIdx, rIdx + rBatch); rIdx += rBatch;
          if (!chunk.length) return;
          var jobs = chunk.map(function(rec) {
            if (self._ratingCache[rec.path] != null) {
              rec.span.innerHTML = self._ratingHtml(self._ratingCache[rec.path]);
              rec.span.setAttribute('data-loaded', '1');
              return Promise.resolve();
            }
            return invoke('rating.get', { path: rec.path })
              .then(function(r) {
                var val = (r && r.rating != null) ? r.rating : 0;
                self._ratingCache[rec.path] = val;
                rec.span.innerHTML = self._ratingHtml(val);
                rec.span.setAttribute('data-loaded', '1');
              }).catch(function() { rec.span.setAttribute('data-loaded', '1'); });
          });
          Promise.all(jobs).then(rStep);
        };
        rStep();
      }
      if (!groups.length) return;
      var batch = 5, idx = 0;
      var step = () => {
        var chunk = groups.slice(idx, idx + batch); idx += batch;
        if (!chunk.length) return;
        var jobs = chunk.map(function(rec) {
          var pattern = (rec.kinds.codec ? '[%codec%]' : '') + '|' + (rec.kinds.bitrate ? '[%bitrate%]' : '');
          return invoke('titleformat.eval', { path: rec.path, pattern: pattern })
            .then(function(r) {
              var result = (r && r.result) ? String(r.result) : '';
              var parts = result.split('|');
              var codec = this._codecShort(parts[0] || '');
              var bit = parts[1] ? parts[1] + ' kbps' : '';
              this._streamMetaCache = this._streamMetaCache || {};
              this._streamMetaCache[rec.path] = { codec: codec, bitrate: bit };
              rec.spans.forEach(function(span) {
                var k = span.getAttribute('data-kind');
                span.textContent = (k === 'format') ? codec : bit;
                span.setAttribute('data-loaded', '1');
              });
            }.bind(this)).catch(function() {
              rec.spans.forEach(function(span) { span.setAttribute('data-loaded', '1'); });
            });
        }, this);
        Promise.all(jobs).then(function() { step(); });
      };
      step();
    },
    // 库里双击目录 / 专辑 / 艺术家 / 流派：与 foobar2000 原生 Album List 一致，“发送到当前播放列表”（替换）并开始播放。
    // 曲目由主题自己剔除“同一文件另有 CUE 分轨”的整轨，不依赖 foo_cuefixer。当前列表是智能列表（锁定）时，改为新建一个普通列表。
    async _searchAndPlay(label, value, query) {
      let handles = [];
      try { handles = await this._queryAllHandles(query, '%album%|$num($if2(%discnumber%,0),3)|$num($if2(%tracknumber%,0),4)'); } catch (e) {}
      return this._replaceAndPlay(label, value, handles);
    },
    // 清空当前播放列表（锁定则新建一个），放入 handles 并从第一首开始播放
    // 加入后核对数量：库里信息还没读出来的 CUE 分轨，foobar2000 可能加不进去，少了就提示
    async _warnIfShort(plIdx, handlesArr) {
      try {
        var expected = handlesArr.length;
        var r = await invoke('playlist.getTrackCount', { playlist: plIdx });
        var got = (r && r.count) || 0;
        if (!(expected > 0 && got < expected)) return;
        var tr = await invoke('playlist.getTracks', { playlist: plIdx, start: 0, count: 99999 });
        var norm = function(p, s) { return String(p || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\//g, '\\').toLowerCase() + '|' + (parseInt(s, 10) || 0); };
        var have = new Set(((tr && tr.tracks) || []).map(function(x) { var h = libRowToHandle(x) || {}; return norm(h.path, h.subsong); }));
        var miss = handlesArr.filter(function(h) { return !have.has(norm(h.path, h.subsong)); });
        // .cue 那份加不进去的，用音频文件内嵌 CUE 的那份补上（排在列表末尾）
        var alts = miss.filter(function(h) { return h.alt; }).map(function(h) { return h.alt; });
        if (alts.length) {
          await invoke('playlist.addHandles', { playlist: plIdx, handles: plainH(alts) }).catch(function() {});
          var r3 = await invoke('playlist.getTrackCount', { playlist: plIdx });
          got = (r3 && r3.count) || got;
          try { await this.refreshPl(); } catch (eR) {}
        }
        if (got >= expected) return;
        // 没加进去的曲目：把路径放进剪贴板，用户按 Ctrl+V 即可粘贴出来查看
        var tr2 = await invoke('playlist.getTracks', { playlist: plIdx, start: 0, count: 99999 });
        var have2 = new Set(((tr2 && tr2.tracks) || []).map(function(x) { var h = libRowToHandle(x) || {}; return norm(h.path, h.subsong); }));
        var failed = handlesArr.filter(function(h) { return !have2.has(norm(h.path, h.subsong)); })
          .map(function(h) { return h.subsong > 0 ? h.path + '|subsong:' + h.subsong : h.path; });
        var copied = failed.length ? await this._copyToClipboard(failed.join('\r\n')) : false;
        toast(Tf(copied ? '只加入了 {0} / {1} 首。没加入的 {2} 首，路径已复制到剪贴板，按 Ctrl+V 可粘贴查看。可能的原因：CUE 文件有问题（如引用的音频文件找不到）；或曲目信息还没读取。' : '只加入了 {0} / {1} 首。可能的原因：CUE 文件有问题（如引用的音频文件找不到）；或曲目信息还没读取（可在库里右键选“属性”读取）。', got, expected, failed.length), 'warning', 10000);
      } catch (e) {}
    },
    _copyToClipboard(text) {
      return new Promise(function(resolve) {
        var fallback = function() {
          try {
            var ta = document.createElement('textarea');
            ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
            document.body.appendChild(ta); ta.select();
            var ok = document.execCommand('copy');
            ta.remove(); resolve(!!ok);
          } catch (e) { resolve(false); }
        };
        try { navigator.clipboard.writeText(text).then(function() { resolve(true); }, fallback); } catch (e) { fallback(); }
      });
    },
    // 发送之后的提示：播放列表里有标签信息还没读取的曲目（时长为 0）时，告诉用户怎么读取
    async _hintIfUnread(plIdx) {
      try {
        var r = await invoke('playlist.getTracks', { playlist: plIdx, start: 0, count: 99999 });
        var n = ((r && r.tracks) || []).filter(isUnreadRow).length;
        if (n > 0) toast(Tf('有 {0} 首曲目的标签信息还没读取（时长为 0）。在播放列表里按 Ctrl+A 全选，再按 Alt+Enter 即可读取', n), 'warning', 10000);
      } catch (e) {}
    },
    async _replaceAndPlay(label, value, handles) {
      try {
        if (!handles.length) {
          toast('没有可播放的曲目', 'error');
          return;
        }
        const chk = r => { if (r && r.success === false) throw new Error(String(r.error || 'failed')); return r; };
        // 库里双击：不管当前列表是否锁定，一律送到“默认播放列表”（清空后放入并播放）
        await this._redirectToDefault(true);
        const act = await invoke('playlist.getActive');
        const idx = act && (act.playlist != null ? act.playlist : act.index);
        if (idx == null || !this._isDefaultPlName(act.name) || (await this._isPlLocked(idx))) throw new Error('default');
        this.curPl = idx;
        this._savePl();
        chk(await invoke('playlist.clear', { playlist: idx }));
        chk(await invoke('playlist.addHandles', { playlist: idx, handles: plainH(handles) }));
        await this.refreshPlList();
        await this.refreshPl();
        const navBtn = document.querySelector('.nav-item[data-view="playlist"]');
        if (navBtn) navBtn.click();
        await new Promise(res => setTimeout(res, 300));
        await invoke('playlist.playTrack', { playlist: idx, index: 0 }).catch(() => {});
        this._warnIfShort(idx, handles);
        this._hintIfUnread(idx);
        toast(Tf('{0}: {1} 已加载并开始播放', label, value), 'success');
      } catch (e) {
        toast('操作失败', 'error');
      }
    },
    // 返回 true = 在库里找到了当前曲目对应的条目；false = 没有有效结果（供“定位”回退到播放列表）
    _highlightPlayingInLib(tab) {
      const ct = $('#libraryContainer');
      if (!ct || !this.curTrack) return false;
      // 没点过“定位”时，库里不主动标出正在播放的那一项
      if (!this._libMarkOn) {
        ct.querySelectorAll('.lib-list-item.playing, .lib-tree-item.playing').forEach(el => el.classList.remove('playing'));
        return false;
      }
      const tr = this.curTrack;
      ct.querySelectorAll('.lib-list-item.playing, .lib-tree-item.playing').forEach(el => el.classList.remove('playing'));
      clearInterval(this._libFollowTimer);
      this._libFollowTimer = null;
      var _found = false;
      if (tab === 'albums') {
        var _alb = tr.album || '';
        if (_alb) {
          var _cands = [];
          ct.querySelectorAll('.lib-list-item[data-album]').forEach(el => {
            if (el.dataset.album === _alb) _cands.push(el);
          });
          // 同名专辑多项时优先匹配专辑艺术家/艺术家，找不到再取第一项
          var _pick = _cands.find(function(el) {
            var aa = el.dataset.albumArtist || '';
            return aa && (aa === tr.albumArtist || aa === tr.artist);
          }) || _cands[0];
          if (_pick) { _pick.classList.add('playing'); _found = true; }
        }
        this._libWatchArm();
        return _found;
      } else if (tab === 'artists') {
        ct.querySelectorAll('.lib-list-item[data-artist]').forEach(el => {
          if (el.dataset.artist === tr.artist) { el.classList.add('playing'); _found = true; }
        });
        this._libWatchArm();
        return _found;
      } else if (tab === 'genres') {
        var genre = tr.genre || '';
        if (genre) {
          ct.querySelectorAll('.lib-list-item[data-genre]').forEach(el => {
            var g = ('' + tr.genre).split(/[;\/,]/)[0].trim();
            if (el.dataset.genre === g) { el.classList.add('playing'); _found = true; }
          });
          this._libWatchArm();
        }
        return _found;
      } else if (tab === 'folder') {
        if (!tr.absolutePath && !tr.path) return false;
        var raw = String(tr.absolutePath || tr.path || '');
        var curSub = tr.subsong;
        if (curSub == null || isNaN(curSub)) {
          var _sm2 = /\|subsong:(\d+)/i.exec(raw + '|' + String(tr.handle || tr.fullPath || tr.id || ''));
          if (_sm2) curSub = parseInt(_sm2[1], 10);
        }
        if (curSub == null || isNaN(curSub)) curSub = 0;
        var curBase = this._normalizePlPath(raw.replace(/\|.*$/, ''));
        var bestDir = null, bestLen = 0, bestFile = null;
        for (var i = 0; i < this._treeItems.length; i++) {
          var item = this._treeItems[i];
          var itemRaw = String(item.absPath || '');
          var itemSub = 0;
          var _im = /\|subsong:(\d+)/i.exec(itemRaw);
          if (_im) itemSub = parseInt(_im[1], 10);
          else if (item.subsong != null) itemSub = parseInt(item.subsong, 10) || 0;
          var itemBase = this._normalizePlPath(itemRaw.replace(/\|.*$/, ''));
          if (!itemBase) continue;
          if (item.isDir && curBase.indexOf(itemBase) === 0 && itemBase.length > bestLen) {
            bestDir = item;
            bestLen = itemBase.length;
          }
          if (!item.isDir && itemBase === curBase && itemSub === curSub) {
            bestFile = item;
          }
        }
        var target = bestFile || bestDir;
        if (target) {
          if (target.el) target.el.classList.add('playing');
          var self = this;
          if (!this._libFollowOn()) return true;
          this._bindLibMouseTracking();
          var targetNodeId = target.nodeId;
          this._libFollowPending = targetNodeId;
          clearInterval(this._libFollowTimer);
          var deadline = Date.now() + 30000;
          var tick = function() {
            var now = Date.now();
            if (self._libMouseInside && (now - (self._libMouseTime || 0) < 5000)) {
              if (now < deadline) return;
            }
            var t = self._treeItems.find(function(x) { return x.nodeId === targetNodeId; });
            if (!t) {
              if (now < deadline) return;
              clearInterval(self._libFollowTimer);
              self._libFollowTimer = null;
              self._libFollowPending = null;
              return;
            }
            clearInterval(self._libFollowTimer);
            self._libFollowTimer = null;
            self._libFollowPending = null;
            if (self._libCollapseOnFollow) {
              self._libCollapseOnFollow = false;
              var keep = {}, walkNode = t;
              while (walkNode) {
                keep[walkNode.nodeId] = true;
                walkNode = walkNode.parentId ? self._treeItems.find(function(x) { return x.nodeId === walkNode.parentId; }) : null;
              }
              self._treeItems.forEach(function(x) {
                if (x.isDir && x.expanded && !keep[x.nodeId]) self._collapseNode(x);
              });
            }
            var pid = t.parentId;
            var _pendFollow = [];
            while (pid) {
              var parent = self._treeItems.find(function(x) { return x.nodeId === pid; });
              if (!parent) break;
              if (!parent.expanded) _pendFollow.push(self._expandNode(parent));
              pid = parent.parentId;
            }
            if (t.isDir && !t.expanded) _pendFollow.push(self._expandNode(t));
            Promise.allSettled(_pendFollow).then(function() { self._syncTreeDirIcons(); }).catch(function() {});
            var cur = self._treeItems.find(function(x) { return x.nodeId === targetNodeId; });
            if (cur && cur.el) cur.el.classList.add('playing');
            self._libWatchArm();
          };
          this._libFollowTimer = setInterval(tick, 500);
          return true;
        }
        return false;
      }
      return false;
    },
    _bindLibMouseTracking() {
      if (this._libMouseBound) return;
      this._libMouseBound = true;
      var ct = $('#libraryContainer');
      if (!ct) return;
      var self = this;
      ct.addEventListener('mouseenter', function() { self._libMouseInside = true; });
      ct.addEventListener('mousemove', function() { self._libMouseInside = true; self._libMouseTime = Date.now(); });
      ct.addEventListener('wheel', function() { self._libMouseInside = true; self._libMouseTime = Date.now(); }, { passive: true });
      ct.addEventListener('mouseleave', function() { self._libMouseInside = false; self._libMouseTime = 0; self._libMouseLeftAt = Date.now(); });
    },
    async _smartPlay(label, value, query) {
      try {
        const plName = `⚡ ${label}: ${value}`;
        const list = plListFrom(await invoke('playlist.getAll'));
        let target = list.find(p => p.name === plName);
        if (target) {
          await invoke('playlist.remove', { playlist: target.index }).catch(() => {});
        }
        const result = await invoke('playlist.createAutoplaylist', {
          name: plName,
          query: query,
          sort: '%album%|$num($if2(%discnumber%,0),3)|$num($if2(%tracknumber%,0),4)'
        });
        if (result && result.success) {
          this.curPl = result.index;
          this._savePl();
          await invoke('playlist.setActive', { playlist: result.index });
        }
        await this.refreshPlList();
        await this.refreshPl();
        const navBtn = document.querySelector('.nav-item[data-view="playlist"]');
        if (navBtn) navBtn.click();
        toast(Tf('已创建「{0}」', plName), 'success');
      } catch (e) {
        toast('创建失败', 'error');
      }
    },
    async refreshQueue() {
      const ct = $('#queueList');
      const empty = $('#queueEmpty');
      if (!ct) return;
      try {
        const q = await invoke('queue.get');
        const items = q.items || [];
        if (items.length === 0) { if (empty) empty.style.display = 'block'; ct.innerHTML = ''; var qh0 = $('#queueColHeader'); if (qh0) qh0.style.display = 'none'; return; }
        if (empty) empty.style.display = 'none';
        if (!this._queueMetaCache) this._queueMetaCache = {};
        const qCache = this._queueMetaCache;
        const keyOf = (it) => {
          const p = it.path || it.absolutePath || '';
          return (it.subsong && it.subsong > 0) ? p + '|subsong:' + it.subsong : p;
        };
        const need = items.map((it, i) => ({ it, i })).filter(o => {
          const k = keyOf(o.it);
          if (!k) return false;
          if (qCache[k]) { o.it.title = o.it.title || qCache[k].title; o.it.artist = o.it.artist || qCache[k].artist; o.it.album = o.it.album || qCache[k].album; }
          return !o.it.title;
        });
        if (need.length) {
          try {
            const uncached = need.filter(o => {
              const k = keyOf(o.it);
              return qCache[k] === undefined || qCache[k].title === undefined;
            });
            const batch = uncached.filter(o => {
              const k = keyOf(o.it);
              if (!qCache[k]) qCache[k] = {};
              return qCache[k].title === undefined;
            });
            if (batch.length) {
              const paths = batch.map(o => keyOf(o.it));
              const res = await invoke('titleformat.evalBatch', {
                paths, pattern: '%title%|%artist%|%album%'
              });
              const results = (res && res.results) ? res.results : [];
              batch.forEach((o, k) => {
                const kk = keyOf(o.it);
                const r = results[k];
                if (r && r.success !== false && r.result) {
                  const parts = String(r.result).split('|');
                  qCache[kk].title = parts[0] || '';
                  qCache[kk].artist = parts[1] || '';
                  qCache[kk].album = parts[2] || '';
                } else {
                  qCache[kk].title = qCache[kk].title || '';
                }
              });
            }
            need.forEach(o => {
              const k = keyOf(o.it);
              const c = qCache[k] || {};
              o.it.title = o.it.title || c.title || '';
              o.it.artist = o.it.artist || c.artist || '';
              o.it.album = o.it.album || c.album || '';
              if (!o.it.title) {
                const raw = o.it.path || o.it.absolutePath || '';
                const name = String(raw).split(/[\\/]/).pop() || '';
                o.it.title = name.replace(/\.[^.]+$/, '');
                c.title = o.it.title;
              }
            });
          } catch (e) {  }
        }
        // ---- 表头与列：沿用播放列表的列设置（不可点击排序）；播放列表没有的字段用 titleformat 批量补读并缓存 ----
        const me = this;
        const xKey = (it) => keyOf(it);
        try {
          const xNeed = items.filter(it => { const k = xKey(it); return k && !(qCache[k] && qCache[k].x); });
          if (xNeed.length) {
            const SEP = '\u2502';
            const xr = await invoke('titleformat.evalBatch', {
              paths: xNeed.map(xKey),
              pattern: ['%genre%', '%date%', '%codec%', '%bitrate%', '%length_seconds%', '%albumartist%'].join(SEP)
            });
            const xres = (xr && xr.results) ? xr.results : [];
            xNeed.forEach((it, n) => {
              const k = xKey(it);
              const r = xres[n];
              if (!qCache[k]) qCache[k] = {};
              if (r && r.success !== false && r.result != null) {
                const p = String(r.result).split(SEP);
                qCache[k].x = { genre: p[0] || '', date: p[1] || '', codec: p[2] || '', bitrate: p[3] || '', len: p[4] || '', albumArtist: p[5] || '' };
              }
            });
          }
        } catch (e) {  }
        const colDefs = me._allColDefs;
        const aligns = me._loadPlColAligns();
        const qCell = (cid, it, i) => {
          const x = (qCache[xKey(it)] && qCache[xKey(it)].x) || {};
          switch (cid) {
            case 'index': return String(i + 1);
            case 'title': return it.title || '未知';
            case 'artist': return it.artist || '';
            case 'album': return it.album || '';
            case 'genre': return it.genre || x.genre || '';
            case 'year': return String(it.date || it.year || x.date || '').substr(0, 4);
            case 'albumArtist': return it.albumArtist || x.albumArtist || it.artist || '';
            case 'filename': return me._basenameNoExt(it.path || it.absolutePath || '') || '';
            case 'format': return me._codecShort(it.codec || x.codec || '');
            case 'bitrate': { const b = Number(it.bitrate != null ? it.bitrate : x.bitrate); return (isFinite(b) && b > 0) ? Math.round(b) + ' kbps' : ''; }
            case 'duration': { const d = Number(it.duration != null ? it.duration : x.len); return (isFinite(d) && d > 0) ? fmtTime(d) : ''; }
            default: return '';
          }
        };
        const qCols = (me._plColumns || ['index', 'title', 'artist', 'duration']).filter(cid => {
          if (!colDefs.some(d => d.id === cid)) return false;
          if (cid === 'title' || cid === 'index') return true;
          return items.some((it, i) => qCell(cid, it, i) !== '');       // 没有数据的列整列不显示
        });
        const qHead = $('#queueColHeader');
        if (qHead) {
          qHead.style.display = '';
          qHead.innerHTML = '<div class="sr-ch-cols">' + qCols.map(cid => {
            const def = colDefs.find(d => d.id === cid);
            const al = aligns[cid] || def.align || 'left';
            return '<div class="sr-ch-col" data-col="' + cid + '" style="text-align:' + al + ';' + (al === 'right' ? 'padding-right:2px;' : (al === 'left' ? 'padding-left:2px;' : '')) + '">' + escapeHtml(T(def.label)) + '</div>';
          }).join('') + '</div>';
          if (!me._qRO && typeof ResizeObserver === 'function') { me._qRO = new ResizeObserver(function() { me._srFitCols('view-queue', 'queueColHeader'); }); me._qRO.observe(qHead); }
        }
        ct.innerHTML = items.map((item, i) =>
          `<div class="queue-item" data-qi="${i}" data-path="${escapeHtml(item.path || item.absolutePath || '')}">
            <div class="qi-cells">${qCols.map(cid => {
              const def = colDefs.find(d => d.id === cid);
              const al = aligns[cid] || def.align || 'left';
              return '<span class="sr-cell" data-col="' + cid + '" style="text-align:' + al + ';' + (al === 'right' ? 'padding-right:2px;' : (al === 'left' ? 'padding-left:2px;' : '')) + '">' + escapeHtml(qCell(cid, item, i)) + '</span>';
            }).join('')}</div>
            <button class="qi-remove">✕</button>
          </div>`
        ).join('');
        me._srFitCols('view-queue', 'queueColHeader');
        var self = this;
        var ct2 = self.curTrack || {};
        var cands = [ct2.handle, ct2.path, ct2.absolutePath, ct2.location, ct2.fullPath, ct2.id].filter(function(p) {
          return p && typeof p === 'string';
        }).map(function(p) {
          return String(p).replace(/\|subsong:\d+/i, '');
        });
        if (cands.length) {
          function normPath(p) { return (p || '').replace(/^file:\/\/\//i, '').replace(/\//g, '\\').replace(/\\+$/g, '').toLowerCase(); }
          var norms = cands.map(normPath).filter(Boolean);
          ct.querySelectorAll('.queue-item').forEach(function(el) {
            var ep = normPath(el.dataset.path || '');
            el.classList.toggle('playing', !!ep && norms.indexOf(ep) >= 0);
          });
        }

        ct.querySelectorAll('.queue-item').forEach(item => {
          item.addEventListener('dblclick', async function() {
            var qiIdx = parseInt(this.dataset.qi);
            var path = this.dataset.path;
            if (!path) {  return; }

            if (/^https?:\/\//i.test(path)) {
              await invoke('jitQueue.playNow', { trackId: jitTrackId(path), url: path, title: '' }).catch(function() {});
              setTimeout(function() { self.refreshQueue().catch(function() {}); }, 120);
              return;
            }
            var before = [];
            try {
              var g = await invoke('queue.get');
              before = (g.items || []).map(function(it) { return it.path || it.absolutePath || ''; }).filter(Boolean);
            } catch (e) {}
            await invoke('queue.moveToTop', { index: qiIdx }).catch(function() {});
            invoke('playback.next').catch(function() {});
            invoke('playback.play').catch(function() {});
            var targetPath = before[qiIdx] || path;
            var rest = before.filter(function(p) { return p !== targetPath; });
            var rebuilt = [targetPath].concat(rest);
            setTimeout(async function() {
              try {
                await invoke('queue.clear');
                if (rebuilt.length) await invoke('queue.addPaths', { paths: rebuilt });
              } catch (e) {  }
              self.refreshQueue().catch(function() {});
            }, 350);
          });
        });
        ct.querySelectorAll('.qi-remove').forEach(btn => {
          btn.addEventListener('click', async (e) => { e.stopPropagation(); const idx = parseInt(btn.closest('.queue-item').dataset.qi); await invoke('queue.remove', { index: idx }); this.refreshQueue(); });
        });
      } catch (e) { ct.innerHTML = ''; if (empty) empty.style.display = 'block'; var qh1 = $('#queueColHeader'); if (qh1) qh1.style.display = 'none'; }
    },
    async _onQueueContextMenu(e) {
      var qi = e.target.closest('.queue-item');
      var idx = qi ? parseInt(qi.dataset.qi) : -1;
      var path = qi ? qi.dataset.path : '';

      document.querySelectorAll('.bio-ctx-menu').forEach(function(m) { m.remove(); });

      var menu = document.createElement('div');
      menu.className = 'bio-ctx-menu';
      var self = this;

      function addItem(label, fn, disabled) {
        var el = document.createElement('div');
        el.className = 'bio-ctx-item' + (disabled ? ' disabled' : '');
        el.textContent = T(label);
        if (!disabled && fn) {
          el.addEventListener('click', function() {
            fn();
            document.querySelectorAll('.bio-ctx-menu').forEach(function(m) { m.remove(); });
          });
        }
        menu.appendChild(el);
      }

      addItem('▶ 播放此曲', async function() {
        if (/^https?:\/\//i.test(path)) {
          await invoke('jitQueue.playNow', { trackId: jitTrackId(path), url: path, title: '' }).catch(function() {});
          setTimeout(function() { self.refreshQueue(); }, 120);
          return;
        }
        var before = [];
        try {
          var g = await invoke('queue.get');
          before = (g.items || []).map(function(it) { return it.path || it.absolutePath || ''; }).filter(Boolean);
        } catch (e) {}
        await invoke('queue.moveToTop', { index: idx });
        invoke('playback.next').catch(function() {});
        invoke('playback.play').catch(function() {});
        var targetPath = before[idx] || path;
        var rebuilt = [targetPath].concat(before.filter(function(p) { return p !== targetPath; }));
        setTimeout(async function() {
          try {
            await invoke('queue.clear');
            if (rebuilt.length) await invoke('queue.addPaths', { paths: rebuilt });
          } catch (e) {}
          self.refreshQueue();
        }, 350);
      }, idx < 0);

      addItem('⬆ 移到队首', async function() {
        await invoke('queue.moveToTop', { index: idx });
        self.refreshQueue();
      }, idx < 0);

      addItem('✕ 移除', async function() {
        await invoke('queue.remove', { index: idx });
        self.refreshQueue();
      }, idx < 0);

      var sep = document.createElement('div');
      sep.className = 'bio-ctx-sep';
      menu.appendChild(sep);

      addItem('清空队列', async function() {
        await invoke('queue.clear');
        self.refreshQueue();
      }, false);

      document.body.appendChild(menu);

      var mw = menu.offsetWidth, mh = menu.offsetHeight;
      var left = e.clientX, top = e.clientY;
      if (left + mw > window.innerWidth) left = window.innerWidth - mw - 8;
      if (top + mh > window.innerHeight) top = window.innerHeight - mh - 8;
      menu.style.left = left + 'px';
      menu.style.top = top + 'px';

      menu.setAttribute('data-dommenu', '1');
      var queueMenuUI = null;
      function removeQueueMenu() {
        if (queueMenuUI) queueMenuUI.destroy();
        menu.remove();
      }
      queueMenuUI = bindMenuAutoHide({ root: menu, onClose: removeQueueMenu, delay: 500 });
    },
    _buildSearchQuery(raw) {
      const q = (raw || '').trim();
      if (!q) return '';
      if (/\b(HAS|IS|PRESENT|NOT|GREATER|LESS|BEFORE|AFTER|BEGINS WITH|ENDS WITH)\b/i.test(q) ||
          /\b(AND|OR)\b/i.test(q) ||
          /[:<>=]/.test(q) ||
          /[()]/.test(q) ||
          /^(title|artist|album|genre|year|date|comment|composer|rating|track|disc|path|filename|length|bitrate|samplerate|album\s+artist|tracknumber|discnumber)\s+/i.test(q)) {
        return q;
      }
      const words = q.split(/\s+/).filter(Boolean);
      const fields = ['title', 'artist', 'album'];
      const parts = words.map(w => '(' + fields.map(f => f + ' HAS ' + w).join(' OR ') + ')');
      return parts.join(' AND ');
    },
    bindSearch() {
      const input = $('#searchInput');
      if (!input) return;
      let timer;
      const self = this;

      const FIELDS = [
        { k: 'title', l: '标题' }, { k: 'artist', l: '艺术家' },
        { k: 'album', l: '专辑' }, { k: 'album artist', l: '专辑艺术家' },
        { k: 'genre', l: '流派' }, { k: 'year', l: '年份' },
        { k: 'date', l: '发行日期' }, { k: 'comment', l: '注释' },
        { k: 'composer', l: '作曲者' }, { k: 'performer', l: '表演者' },
        { k: 'rating', l: '评分' }, { k: 'track', l: '音轨号' },
        { k: 'disc', l: '碟号' }, { k: 'path', l: '路径' },
        { k: 'filename', l: '文件名' }, { k: 'length', l: '时长' },
        { k: 'bitrate', l: '码率' }, { k: 'samplerate', l: '采样率' }
      ];
      const OPERATORS = ['HAS', 'IS', 'BEGINS WITH', 'ENDS WITH', 'PRESENT', 'NOT', 'GREATER', 'LESS', 'BEFORE', 'AFTER'];
      const suggestBox = $('#searchSuggest');
      const previewBox = $('#searchQueryPreview');
      let suggestIdx = -1;

      const curText = () => input.value.slice(0, input.selectionStart || input.value.length);

      const curToken = () => {
        const t = curText();
        const m = t.match(/(\S*)$/);
        return m ? m[1] : '';
      };

      const prevField = () => {
        const t = curText().trim();
        const m = t.match(/([A-Za-z][A-Za-z\s]*?)\s+(\S*)$/);
        if (!m) return null;
        const field = m[1].trim().toLowerCase();
        return FIELDS.some(f => f.k === field) ? field : null;
      };

      const closeSuggest = () => { if (suggestBox) { suggestBox.style.display = 'none'; suggestBox.innerHTML = ''; } suggestIdx = -1; };

      const renderSuggest = (items, insert) => {
        if (!suggestBox || !items.length) { closeSuggest(); return; }
        suggestIdx = -1;
        suggestBox.innerHTML = items.map((it, i) =>
          `<div class="ss-item${i === suggestIdx ? ' selected' : ''}" data-i="${i}">
             <span class="ss-key">${it.k}</span><span class="ss-label">${it.l || ''}</span>
           </div>`).join('');
        suggestBox.style.display = 'block';
        suggestBox.querySelectorAll('.ss-item').forEach(el => {
          el.addEventListener('mousedown', (e) => { e.preventDefault(); insert(parseInt(el.dataset.i, 10)); });
        });
      };

      const updateSuggest = () => {
        const tok = curToken();
        const pf = prevField();
        let items = [], insertFn = null;

        if (pf) {
          const prefix = tok.toLowerCase();
          items = OPERATORS.filter(o => o.toLowerCase().startsWith(prefix)).map(o => ({ k: o, l: '运算符' }));
          insertFn = (i) => {
            const it = items[i]; if (!it) return;
            const t = curText().replace(/(\S*)$/, it.k);
            input.value = t; input.setSelectionRange(input.value.length, input.value.length);
          };
        } else if (tok) {
          const prefix = tok.toLowerCase();
          items = FIELDS.filter(f => f.k.startsWith(prefix) || f.l.includes(prefix)).map(f => ({ k: f.k, l: f.l }));
          insertFn = (i) => {
            const it = items[i]; if (!it) return;
            const t = curText().replace(/(\S*)$/, it.k + ' HAS ');
            input.value = t; input.setSelectionRange(input.value.length, input.value.length);
          };
        }

        if (items.length) renderSuggest(items, insertFn);
        else closeSuggest();
      };

      const updatePreview = () => {
        if (!previewBox) return;
        const raw = input.value.trim();
        if (!raw) { previewBox.style.display = 'none'; return; }
        const q = self._buildSearchQuery(raw);
        previewBox.innerHTML = q === raw
          ? T('将执行：') + '<code>' + escapeHtml(raw) + '</code>'
          : T('将自动转为：') + '<code>' + escapeHtml(q) + '</code>';
        previewBox.style.display = 'block';
      };

      // 语法提示 / 使用提示：点击显示，两者互斥
      const _hints = ['#searchHint', '#searchUsageHint'].map(s => $(s)).filter(Boolean);
      _hints.forEach(hint => {
        const toggle = hint.querySelector('.sh-toggle');
        const body = hint.querySelector('.sh-body');
        toggle && toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          const show = body.style.display !== 'block';
          _hints.forEach(o => {
            const b = o.querySelector('.sh-body'), t = o.querySelector('.sh-toggle');
            if (b) b.style.display = 'none';
            if (t) t.classList.remove('open');
          });
          body.style.display = show ? 'block' : 'none';
          toggle.classList.toggle('open', show);
        });
      });

      input.addEventListener('compositionstart', () => { input.dataset.ime = '1'; });
      input.addEventListener('compositionend', () => {
        delete input.dataset.ime;
        updateSuggest(); updatePreview();
      });
      input.addEventListener('input', (e) => {
        // 输入法组合期间不刷新建议/预览，否则 IME 会被重渲染打断
        if (input.dataset.ime || e.isComposing) return;
        updateSuggest(); updatePreview();
      });
      input.addEventListener('keydown', (e) => {
        const visible = suggestBox && suggestBox.style.display === 'block';
        if (e.key === 'Escape') { closeSuggest(); return; }
        if (e.key === 'ArrowDown' && visible) {
          e.preventDefault();
          const items = suggestBox.querySelectorAll('.ss-item');
          suggestIdx = (suggestIdx + 1) % items.length;
          items.forEach(el => el.classList.toggle('selected', parseInt(el.dataset.i, 10) === suggestIdx));
          return;
        }
        if (e.key === 'ArrowUp' && visible) {
          e.preventDefault();
          const items = suggestBox.querySelectorAll('.ss-item');
          suggestIdx = (suggestIdx - 1 + items.length) % items.length;
          items.forEach(el => el.classList.toggle('selected', parseInt(el.dataset.i, 10) === suggestIdx));
          return;
        }
        if ((e.key === 'Tab' || e.key === 'Enter') && visible) {
          e.preventDefault();
          let sel = suggestBox.querySelector('.ss-item.selected');
          if (!sel) {
            sel = suggestBox.querySelector('.ss-item');
            if (sel) sel.classList.add('selected');
          }
          if (sel) sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
          closeSuggest();
          updatePreview();
          return;
        }
      });
      input.addEventListener('blur', () => { setTimeout(closeSuggest, 120); });

      const doSearch = () => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const raw = input.value.trim();
          if (!raw) { $('#searchResults').innerHTML = ''; var h = $('#searchResultHeader'); if (h) h.style.display = 'none'; return; }
          const q = self._buildSearchQuery(raw);
          self._searchQuery = q;
          try {
            const r = await invoke('library.search', { query: q, limit: 99999 });
            const items = r.tracks || r.items || [];
            const ct = $('#searchResults');
            var keepSr = self._srKeep; self._srKeep = null;     // 自动刷新：保留排序和滚动位置
            if (!keepSr) self._srSort = null;
            if (!items.length) ct.innerHTML = '<div class="empty-state">' + T('未找到结果') + '</div>';
            var srHead = $('#srColHeader');
            if (srHead && !self._srRO && typeof ResizeObserver === 'function') { self._srRO = new ResizeObserver(function() { self._srFitCols(); }); self._srRO.observe(srHead); }
            if (srHead && !items.length) { srHead.style.display = 'none'; srHead.innerHTML = ''; }

            var hdr = $('#searchResultHeader');
            var btnAll = $('#btnSelectAll');
            var countEl = $('#srResultCount');
            if (hdr) hdr.style.display = items.length ? 'flex' : 'none';

            var allSelected = false;
            var updateSelectUI = function() {
              var cbs = ct.querySelectorAll('.sr-checkbox');
              var checked = ct.querySelectorAll('.sr-checkbox:checked');
              var count = checked.length;
              if (countEl) countEl.innerHTML = count > 0 ? escapeHtml(Tf('{0} 首已选', '\u0001')).replace('\u0001', '<span class="sr-n">' + count + '</span>') : '';
              var pbtn = $('#btnPlaySelected');
              if (pbtn) pbtn.style.display = count > 0 ? '' : 'none';
              if (btnAll) {
                if (count > 0 && count === cbs.length && cbs.length > 0) {
                  btnAll.textContent = T('☑ 取消全选');
                  btnAll.classList.add('all-selected');
                  allSelected = true;
                } else {
                  btnAll.textContent = T('☐ 全选');
                  btnAll.classList.remove('all-selected');
                  allSelected = false;
                }
              }
            };
            if (btnAll) {
              var newBtn = btnAll.cloneNode(true);
              btnAll.parentNode.replaceChild(newBtn, btnAll);
              btnAll = newBtn;
              newBtn.addEventListener('click', function() {
                var cbs = ct.querySelectorAll('.sr-checkbox');
                var newState = !allSelected;
                cbs.forEach(function(cb) { cb.checked = newState;
                  var item = cb.closest('.search-result-item');
                  if (item) item.classList.toggle('selected', newState);
                });
                updateSelectUI();
              });
            }

            // 播放：每行的 ▶ / 双击只播这一行；顶部“播放选中”播放全部勾选的曲目（按列表顺序）。带上分轨编号，CUE 分轨不会变成整个 cue。
            const entryOf = function(el) {
              var h = libRowToHandle({ path: el.dataset.path || '', subsong: parseInt(el.dataset.subsong, 10) });
              return h ? (h.subsong > 0 ? h.path + '|subsong:' + h.subsong : h.path) : '';
            };
            const playEls = async els => {
              var entries = els.map(entryOf).filter(Boolean);
              if (!entries.length) return;
              try {
                var ir = await invoke('queue.insertNext', { paths: entries, position: 0 });
                if (ir && ir.success === false) throw new Error('insert');
                await invoke('queue.playNow', { index: 0 });
              } catch (e) {
                toast('播放失败', 'error');
              }
              self.refreshQueue().catch(function() {});
            };

            // ---- 平铺表格：列、顺序、对齐、列宽都沿用播放列表的设置（列宽读同一组 --col-xxx-g 变量），表头点击排序 ----
            const colDefs = self._allColDefs;
            const aligns = self._loadPlColAligns();
            const cellVal = function(cid, t) {
              switch (cid) {
                case 'index': { var tn = parseInt(t.trackNumber, 10); return isNaN(tn) ? '' : String(tn).padStart(2, '0'); }
                case 'title': return t.title || '未知';
                case 'duration': return (t.duration != null && t.duration !== '') ? fmtTime(t.duration) : '';
                case 'year': return String(t.date || t.year || '').substr(0, 4);
                case 'albumArtist': return t.albumArtist || t.artist || '';
                case 'filename': return self._basenameNoExt(t.absolutePath || t.path || '') || '';
                case 'format': return self._codecShort(t.codec || '') || srCodecLabel(t);
                case 'bitrate': return (t.bitrate != null && t.bitrate !== '' && !isNaN(Number(t.bitrate))) ? Math.round(Number(t.bitrate)) + ' kbps' : '';
                case 'rating': return (t.rating != null && Number(t.rating) > 0) ? '\u2605'.repeat(Math.min(5, Math.round(Number(t.rating)))) : '';
                default: return t[cid] == null ? '' : String(t[cid]);
              }
            };
            const sortVal = function(cid, t) {
              var n;
              switch (cid) {
                case 'duration': n = Number(t.duration); return isNaN(n) ? null : n;
                case 'year': n = parseInt(String(t.date || t.year || '').substr(0, 4), 10); return isNaN(n) ? null : n;
                case 'index': n = parseInt(t.trackNumber, 10); return isNaN(n) ? null : n;
                case 'bitrate': n = Number(t.bitrate); return (t.bitrate == null || isNaN(n)) ? null : n;
                case 'rating': n = Number(t.rating); return isNaN(n) ? null : n;
                default: { var v = String(cellVal(cid, t) || '').toLowerCase(); return v === '' ? null : v; }
              }
            };
            const keyOf = function(el) { return (el.dataset.path || '') + '|' + (el.dataset.subsong || '0'); };
            const build = () => {
              var selKeys = new Set();
              ct.querySelectorAll('.search-result-item.selected').forEach(function(el) { selKeys.add(keyOf(el)); });
              var list = items.slice();
              var st = self._srSort;
              if (st) {
                list.sort(function(a, b) {
                  var va = sortVal(st.col, a), vb = sortVal(st.col, b);
                  if (va === null || vb === null) { if (va === vb) return 0; return va === null ? 1 : -1; }   // 缺值恒排最后
                  if (st.col === 'index') {          // 按轨号排序时先比碟号（搜索结果里没有碟号字段时全是 0，不起作用）
                    var dsa = parseInt(a.discNumber, 10) || 0, dsb = parseInt(b.discNumber, 10) || 0;
                    if (dsa !== dsb) return st.dir === 'desc' ? dsb - dsa : dsa - dsb;
                  }
                  if (va < vb) return st.dir === 'desc' ? 1 : -1;
                  if (va > vb) return st.dir === 'desc' ? -1 : 1;
                  return 0;
                });
              }
              var cols = (self._plColumns || ['index', 'title', 'artist', 'duration']).filter(function(cid) {
                if (!colDefs.some(function(d) { return d.id === cid; })) return false;
                if (cid === 'title' || cid === 'index') return true;
                return items.some(function(t) { return cellVal(cid, t) !== ''; });      // 接口没返回的字段，整列不显示
              });
              if (srHead) {
                srHead.style.display = '';
                srHead.innerHTML = '<span class="sr-ch-sp sr-ch-sp-l"></span><div class="sr-ch-cols">' + cols.map(function(cid) {
                  var def = colDefs.find(function(d) { return d.id === cid; });
                  var al = aligns[cid] || def.align || 'left';
                  var cls = (st && st.col === cid) ? ' sort-' + st.dir : '';
                  return '<div class="sr-ch-col' + cls + '" data-col="' + cid + '" style="text-align:' + al + ';">' + escapeHtml(T(def.label)) + '</div>';
                }).join('') + '</div><span class="sr-ch-sp sr-ch-sp-r"></span>';
                srHead.querySelectorAll('.sr-ch-col').forEach(function(h) {
                  h.addEventListener('click', function() {
                    var c = h.dataset.col;
                    self._srSort = (st && st.col === c) ? { col: c, dir: st.dir === 'asc' ? 'desc' : 'asc' } : { col: c, dir: 'asc' };
                    build();
                  });
                });
              }
              ct.innerHTML = list.map(function(t, i) {
                var cells = cols.map(function(cid) {
                  var def = colDefs.find(function(d) { return d.id === cid; });
                  var al = aligns[cid] || def.align || 'left';
                  return '<span class="sr-cell" data-col="' + cid + '" style="text-align:' + al + ';">' + escapeHtml(cellVal(cid, t)) + '</span>';
                }).join('');
                return '<div class="search-result-item" data-path="' + escapeHtml(t.absolutePath || t.path || '') + '" data-subsong="' + (t.subsong != null ? t.subsong : 0) + '" data-idx="' + i + '">'
                  + '<input type="checkbox" class="sr-checkbox" data-idx="' + i + '">'
                  + '<div class="sr-info">' + cells + '</div>'
                  + '<span class="sr-action">\u25B6</span></div>';
              }).join('');
              ct.querySelectorAll('.search-result-item').forEach(function(el) {
                if (selKeys.has(keyOf(el))) {
                  el.classList.add('selected');
                  var c0 = el.querySelector('.sr-checkbox'); if (c0) c0.checked = true;
                }
              });
              ct.querySelectorAll('.search-result-item').forEach(item => {
                const p = item.dataset.path;
                if (!p) return;

                var cb = item.querySelector('.sr-checkbox');
                if (cb) {
                  cb.addEventListener('change', function() {
                    item.classList.toggle('selected', this.checked);
                    updateSelectUI();
                  });
                }

                item.addEventListener('dblclick', async () => { await playEls([item]); });

                item.addEventListener('click', e => {
                  if (e.target.tagName === 'INPUT' || e.target.classList.contains('sr-action')) return;
                  if (cb) { cb.checked = !cb.checked; item.classList.toggle('selected', cb.checked); updateSelectUI(); }
                });

                const btn = item.querySelector('.sr-action');
                if (btn) btn.addEventListener('click', async e => { e.stopPropagation(); await playEls([item]); });
              });
              updateSelectUI();
              self._srFitCols();
            };
            build();

            var pbtn0 = $('#btnPlaySelected');
            if (pbtn0) {
              var pb = pbtn0.cloneNode(true);
              pbtn0.parentNode.replaceChild(pb, pbtn0);
              pb.style.display = 'none';
              pb.addEventListener('click', function() {
                playEls(Array.prototype.slice.call(ct.querySelectorAll('.search-result-item.selected')));
              });
            }
            if (keepSr) ct.scrollTop = keepSr.top;
          } catch (e) { $('#searchResults').innerHTML = '<div class="empty-state">' + T('搜索失败') + '</div>'; var h2 = $('#searchResultHeader'); if (h2) h2.style.display = 'none'; }
        }, 400);
      };
      // 库里删了文件 / 库内容有变化后，自动重新搜索一次（保留排序和滚动位置）
      self._srAutoRefresh = function() {
        var ct = $('#searchResults');
        if (!ct || !input.value.trim() || !ct.querySelector('.search-result-item')) return;
        self._srKeep = { top: ct.scrollTop };
        doSearch();
      };
      self._imeSafe(input, doSearch);
      $('#btnSearch')?.addEventListener('click', doSearch);
      input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) doSearch(); });
    },
    bindEvents() {
      var _npView = document.getElementById('view-nowplaying');
      if (_npView) {
        _npView.addEventListener('dblclick', (e) => {
          if (e.target.closest('#lyrics-area') && !this._npFullscreen) return;
          this._toggleNowPlayingFullscreen();
        });
      }
      onEvent('playlist:itemsAdded', () => { this._schedulePlRefresh(); this._onPlItemsAddedJump(); });
      onEvent('playlist:itemsRemoved', () => this._schedulePlRefresh());
      onEvent('playlist:itemsReordered', () => this._schedulePlRefresh());
      onEvent('playlist:itemsReplaced', () => this._schedulePlRefresh());
      onEvent('metadb:changed', () => this._schedulePlRefresh());
      // 这个事件的内容是 { newIndex, oldIndex, newGuid }（没有 playlist 字段），以前按 d.playlist 取值，所以一直没生效
      onEvent('playlist:activated', d => {
        var idx = d && (d.newIndex != null ? d.newIndex : d.playlist);
        if (idx != null && Number(idx) >= 0 && Number(idx) !== Number(this.curPl)) this._onPlActivated(Number(idx));
      });
      // 从资源管理器双击打开文件时，foobar2000 会把文件加进默认列表并把它设为活动列表，但不一定发“列表已激活”事件；
      // 所以有曲目被加进别的列表时，再问一次现在的活动列表是哪个，不一样就跟过去
      onEvent('playlist:itemsAdded', d => {
        if (!d || d.playlist === undefined || Number(d.playlist) === Number(this.curPl) || this._plAddJump) return;
        // 激活可能比“曲目已加入”晚一点才发生，分几次问，一旦发现活动列表变了就切过去
        var tries = [150, 500, 1200, 2500], done = false;
        tries.forEach(ms => setTimeout(() => {
          if (done) return;
          invoke('playlist.getActive').then(a => {
            var idx = a && (a.index != null ? a.index : a.playlist);
            if (done || idx == null || Number(idx) === Number(this.curPl)) return;
            done = true;
            this._onPlActivated(Number(idx));
          }).catch(function() {});
        }, ms));
      });
      // 加入文件夹（添加文件夹按钮 / 拖放 / 从资源管理器双击打开）后按碟号、轨号整理新加入的曲目
      onEvent('playlist:itemsAdded', d => {
        if (!d || d.playlist === undefined || !(Number(d.count) > 1)) return;
        var pl = Number(d.playlist), ctx = this._plSortCtx;
        var byCtx = ctx && Date.now() < ctx.until && ctx.pl === pl;
        if (byCtx) {
          ctx.until = Math.min(ctx.until, Date.now() + 3000);          // 同一批的后续事件还接得上，之后不再算
          this._plSortAdded(pl, d.start, d.count, false);
        } else if (Date.now() - _lastMutAt > 4000) {
          this._plSortAdded(pl, d.start, d.count, true);               // 外部添加：只整理默认播放列表
        }
      });
      let libRefreshTimer = null;
      let libRemovedPending = false;
      const refreshLibDebounced = (removed) => {
        if (removed === true) libRemovedPending = true;
        clearTimeout(libRefreshTimer);
        libRefreshTimer = setTimeout(() => {
          var wasRemoved = libRemovedPending; libRemovedPending = false;
          var libView = $('#view-library');
          var active = libView && libView.classList.contains('active');
          if (active) {
            this._libLoaded = false;
            if (wasRemoved) this._libRefreshKeepState();      // 库里有条目被移除（如删了文件）且正在看库：马上刷新，并恢复展开的文件夹和滚动位置
          } else {
            try { this.refreshLib(this._libLastTab || 'folder'); }
            catch (e) { this._libLoaded = false;  }
          }
        }, 800);
      };
      let srRefreshTimer = null;
      const srRefreshDebounced = () => { clearTimeout(srRefreshTimer); srRefreshTimer = setTimeout(() => { if (typeof this._srAutoRefresh === 'function') this._srAutoRefresh(); }, 1200); };
      onEvent('library:itemsAdded', refreshLibDebounced);
      onEvent('library:itemsRemoved', () => { refreshLibDebounced(true); srRefreshDebounced(); });
      onEvent('library:itemsModified', refreshLibDebounced);
      let _artChangedTimer = null;
      onEvent('metadb:changed', () => {
        if (this._artCurCache) { delete this._artCurCache['front']; delete this._artCurCache['disc']; }
        clearTimeout(_artChangedTimer);
        _artChangedTimer = setTimeout(() => {
          if (this._coverUrl) return;
          (async () => {
            try {
              await this.refreshCover();
              this.refreshCl1Disc();
            } catch (e) {}
          })();
        }, 300);
      });
      onEvent('playback:trackChanged', async (tr) => {
        this.curTrack = tr;
        this._bgTrackToken = (this._bgTrackToken || 0) + 1;
        this._artistBgPick = null;
        var _tp = tr.path || tr.absolutePath || '';
        if (!_tp || !/^https?:\/\//i.test(_tp)) {
          this._applyLocalOrderNow();
        }
        await this.showTrack(tr);
        await this.refreshCover();
        this.refreshCl1Disc();
        this._restartCdAnimation();
        this.updateTopbarTrack(tr);
        this.refreshQueue().catch(function() {});
        if (tr && tr.artist) {
          this.loadBio(tr.artist);
        }
        if (this._plViewMode === 'albums') {
          var _followCard = this._highlightPlayingInPlGrid(tr, true, true);
          this._followAlignWhenIdle(_followCard);
        } else if (this._plAutoExpand && this._followOn()) {
          // 跟随模式只展开“当前专辑”并滚到正在播放行；不能走 refreshPl（全量 IPC + 整表重建，且只滚一次不跟随）
          this._plFollowPlayingTrack();
        } else {
          this._plRefreshHighlights(true);
          this._followAlignWhenIdle(null);
        }
        const activeTab = document.querySelector('.tab-btn.active');
        if (activeTab) { this._libCollapseOnFollow = true; this._highlightPlayingInLib(activeTab.dataset.tab); }
      });
      onEvent('playback:stateChanged', (d) => {
        this.playing = d.state === 'playing';
        this._pbState = d.state;
        // 停止后重新播放：恢复被“停止复位”清掉的封面配色
        if (d.state === 'playing' && this._colorReset) {
          this._colorReset = false;
          // 重新播放：封面配色渐入（与停止时的渐出同样的时长）
          var _fi = this._colorFadeMs();
          this._beginColorFade(_fi);
          clearTimeout(this._colorFadeTimer);
          this._colorFadeTimer = setTimeout(() => { this._endColorFade(false); }, _fi + 400);
          try { this.refreshCover(); } catch (e) {}
        }
        this.updatePlayBtn();
        this.updateCdState(d.state);
        this._updateNavHeader();
      });
      onEvent('playback:stopped', () => {
        this._bioArtist = '';
        this._showBioState('empty');
        // 停止（含播完）：频谱柱落回零，不停在半空
        try {
          var _z = this._specScale === 'weighted' ? 0 : -100;
          this.spectrumData = new Array(this.spectrumBands).fill(_z);
        } catch (e) {}
        // 停止（不是暂停、也不是切下一首）：配色复原成刚打开主题时的样子。
        // 切下一首时宿主也会先发“停止”再马上开始播放，所以稍等一下，确认状态仍是停止再复位。
        var _self = this;
        setTimeout(function() {
          if (_self._pbState !== 'stopped' || _self.playing) return;
          _self._fadeColorsToDefault();
        }, 500);
      });
      onEvent('playback:volumeChanged', (d) => {
        if (this._volDragging || this._cbVolDragging) return;
        this.vol = this.apiToVol(Math.round(d.volume));
        this.muted = d.muted;
        this.updVol();
      });
      onEvent('playback:orderChanged', (d) => {
        this.order = d.order;
        this.updateOrderBtn(d.order);
      });
    },
    bindVideoView() {
      var self = this;
      var player = $('#videoPlayer');
      var openBtn = $('#btnOpenVideo');
      var plBtn = $('#btnVideoPlaylist');
      var fileList = $('#videoFileList');
      var sidebar = $('#videoSidebar');
      var videoArea = $('#videoArea');
      var vcontent = $('#videoContent');
      var clearBtn = $('#btnVideoClear');
      var countEl = $('#videoFileCount');
      var playBtn = $('#vcPlay');
      var vcCur = $('#vcCurrent');
      var vcDur = $('#vcDuration');
      var vcProg = $('#vcProgress');
      var vcFill = $('#vcProgressFill');
      var vcMute = $('#vcMute');
      var vcVol = $('#vcVolBar');
      var vcVolFill = $('#vcVolFill');
      var vcFs = $('#vcFullscreen');
      var controlsEl = $('#videoControls');
      var _files = [];
      var _curIdx = -1;
      var _isSeeking = false;
      var _fsTimer = null;
      var _curShowRemain = false;
      if (self._vAutoSkip === undefined) self._vAutoSkip = false;
      if (self._vSkipIntro === undefined) self._vSkipIntro = 0;
      if (self._vSkipOutro === undefined) self._vSkipOutro = 0;

      function fmtT(s) { if (isNaN(s) || !isFinite(s)) return '00:00'; var m = Math.floor(s/60); return String(m).padStart(2,'0')+':'+String(Math.floor(s%60)).padStart(2,'0'); }

      function updateControls() {
        if (!player.src || player.readyState === 0) { playBtn.innerHTML = window.icon ? window.icon('play') : '▶'; return; }
        playBtn.innerHTML = player.paused ? (window.icon ? window.icon('play') : '▶') : (window.icon ? window.icon('pause') : '⏸');
        vcCur.textContent = _curShowRemain && isFinite(player.duration)
          ? '- ' + fmtT(Math.max(0, player.duration - player.currentTime))
          : fmtT(player.currentTime);
        vcDur.textContent = fmtT(player.duration);
        if (!_isSeeking) vcFill.style.width = (player.duration ? (player.currentTime / player.duration * 100) : 0) + '%';
        vcMute.innerHTML = player.muted ? (window.icon ? window.icon('mute') : '🔇') : (window.icon ? window.icon('vol') : '🔊');
      }

      async function loadFile(idx) {
        if (idx < 0 || idx >= _files.length) return;
        _curIdx = idx;
        var f = _files[idx];
        if (f instanceof File) {
          player.src = URL.createObjectURL(f);
        } else if (f._blobUrl) {
          player.src = f._blobUrl;
        } else if (f.path) {
          try {
            var proxy = await self._getProxyBase();
            player.src = proxy.base + '/api/file?path=' + encodeURIComponent(f.path);
          } catch (e) {
            toast('无法获取文件流服务', 'error');
            return;
          }
        } else {
          player.src = URL.createObjectURL(f);
        }
        player.play().catch(function(){});
        fileList.querySelectorAll('.video-file-item').forEach(function(el, i) { el.classList.toggle('active', i === idx); });
        if (_isPip && typeof updatePipTitle === 'function') updatePipTitle();
      }

      function fitSidebarWidth() {
        if (sidebar.classList.contains('vc-fs')) return;
        var maxW = 180;
        var names = fileList.querySelectorAll('.vfi-name');
        names.forEach(function(el) {
          var text = el.getAttribute('title') || el.textContent || '';
          var probe = document.createElement('span');
          probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:13px;';
          probe.textContent = text;
          document.body.appendChild(probe);
          var w = probe.offsetWidth;
          document.body.removeChild(probe);
          if (w > maxW) maxW = w;
        });
        maxW += 28;
        if (maxW > 600) maxW = 600;
        sidebar.style.width = maxW + 'px';
      }

      function rebuildList() {
        fileList.innerHTML = '';
        _files.forEach(function(f, idx) {
          var item = document.createElement('div');
          item.className = 'video-file-item';
          if (idx === _curIdx) item.classList.add('active');
          item.innerHTML = '<span class="vfi-name" title="' + f.name.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;') + '">' + f.name.replace(/</g,'&lt;') + '</span><span class="vfi-del">✕</span>';
          item.addEventListener('click', function() { loadFile(idx); });
          item.querySelector('.vfi-del').addEventListener('click', function(e) {
            e.stopPropagation();
            _files.splice(idx,1);
            if (_curIdx === idx) { _curIdx = -1; player.pause(); player.removeAttribute('src'); player.load(); }
            else if (_curIdx > idx) _curIdx--;
            if (_files.length===0) { _curIdx=-1; player.removeAttribute('src'); player.load(); sidebar.style.display='none'; }
            else { if (_curIdx<0) loadFile(0); else loadFile(_curIdx); }
            rebuildList(); updateCount(); fitSidebarWidth();
          });
          fileList.appendChild(item);
        });
        fitSidebarWidth();
      }

      function addFiles(files) {
        Array.from(files).forEach(function(f) {
          if (f.type.indexOf('video/')===0 || /\.(mp4|mkv|webm|avi|mov|flv|wmv|m4v|3gp|ogv)$/i.test(f.name)) _files.push(f);
        });
        if (!_files.length) return;
        _files.sort(function(a, b) {
          var na = a.name.toLowerCase(), nb = b.name.toLowerCase();
          return na < nb ? -1 : (na > nb ? 1 : 0);
        });
        rebuildList(); updateCount();
        if (_curIdx<0) { loadFile(0); sidebar.style.display='flex'; }
      }

      function updateCount() { countEl.textContent = Tf('{0} 个文件', _files.length); }

      clearBtn.addEventListener('click', function() {
        if (!_files.length) return;
        _files=[]; _curIdx=-1; player.pause(); player.removeAttribute('src'); player.load();
        rebuildList(); updateCount(); sidebar.style.display='none';
      });

      function openVideoFile() {
        var inp = document.createElement('input');
        inp.type='file'; inp.accept='video/*,.mkv,.webm,.avi,.mov,.flv,.wmv,.m4v,.ogv'; inp.multiple=true;
        inp.addEventListener('change',function(){if(inp.files.length)addFiles(inp.files);});
        inp.click();
      }
      openBtn.addEventListener('click', openVideoFile);
      plBtn.addEventListener('click',function(){sidebar.style.display=sidebar.style.display==='none'?'flex':'none';});

      var vEmpty = $('#videoEmpty');
      if (vEmpty) vEmpty.addEventListener('click', openVideoFile);
      function syncEmpty() {
        if (vEmpty) vEmpty.style.display = (player.src && player.readyState) ? 'none' : 'flex';
      }
      player.addEventListener('loadstart', syncEmpty);
      player.addEventListener('emptied', syncEmpty);
      player.addEventListener('loadedmetadata', syncEmpty);
      syncEmpty();

      var _videoDragCounter = 0;
      videoArea.addEventListener('dragenter', function(e) { e.preventDefault(); _videoDragCounter++; videoArea.classList.add('drag-over'); });
      videoArea.addEventListener('dragleave', function(e) { e.preventDefault(); _videoDragCounter--; if (_videoDragCounter <= 0) { _videoDragCounter = 0; videoArea.classList.remove('drag-over'); } });
      videoArea.addEventListener('dragover', function(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
      videoArea.addEventListener('drop', async function(e) {
        e.preventDefault();
        _videoDragCounter = 0;
        videoArea.classList.remove('drag-over');
        try {
          if (typeof fb.dnd?.getPathsAsync !== 'function') {
            toast('插件版本过低，不支持拖放', 'error');
            return;
          }
          var result = await fb.dnd.getPathsAsync();

          var paths = result?.paths;
          if (!paths || !paths.length) { toast('未获取到文件路径', 'warning'); return; }
          var videoExt = /\.(mp4|mkv|webm|avi|mov|flv|wmv|m4v|3gp|ogv)$/i;
          var videoPaths = paths.filter(function(p) { return videoExt.test(p); });
          if (!videoPaths.length) { toast('未找到视频文件', 'warning'); return; }
          videoPaths.forEach(function(p) {
            var name = p.split(/[\\/]/).pop();
            _files.push({ name: name, path: p });
          });
          _files.sort(function(a, b) {
            var na = a.name.toLowerCase(), nb = b.name.toLowerCase();
            return na < nb ? -1 : (na > nb ? 1 : 0);
          });
          rebuildList(); updateCount();
          if (_curIdx < 0) { loadFile(0); sidebar.style.display = 'flex'; }
          toast(Tf('已添加 {0} 个视频文件', videoPaths.length), 'success');
        } catch (err) {
          var dt = e.dataTransfer;
          if (dt && dt.files && dt.files.length) {
            addFiles(dt.files);
            toast(Tf('已添加 {0} 个视频文件（回退）', dt.files.length), 'success');
          } else {
            toast(Tf('拖放失败: {0}', err.message || err), 'error');
          }
        }
      });

      player.addEventListener('play', updateControls);
      player.addEventListener('pause', updateControls);
      player.addEventListener('timeupdate', function() {
        if (self._vAutoSkip && self._vSkipOutro > 0 && isFinite(player.duration) && player.duration > 0 &&
            player.currentTime >= player.duration - self._vSkipOutro) {
          if (_curIdx >= 0 && _curIdx < _files.length - 1) {
            loadFile(_curIdx + 1);
            return;
          }
        }
        updateControls();
      });
      player.addEventListener('loadedmetadata', function() {
        if (self._vAutoSkip && self._vSkipIntro > 0 && isFinite(player.duration)) {
          var t = Math.min(self._vSkipIntro, player.duration);
          if (t > 0) { player.currentTime = t; }
        }
        updateControls();
      });
      player.addEventListener('ended', function() {
        playBtn.innerHTML = window.icon ? window.icon('play') : '▶';
        if (_curIdx >= 0 && _curIdx < _files.length - 1) loadFile(_curIdx + 1);
      });

      playBtn.addEventListener('click', function() {
        if (!player.src || player.readyState === 0) return;
        if (player.paused) player.play().catch(function(){});
        else player.pause();
      });
      player.addEventListener('click', function() {
        if (!player.src || player.readyState === 0) return;
        if (player.paused) player.play().catch(function(){});
        else player.pause();
      });

      vcCur.addEventListener('click', function() {
        _curShowRemain = !_curShowRemain;
        self._vCurShowRemain = _curShowRemain;
        vcCur.dataset.tip = T(_curShowRemain ? '剩余时长' : '已播时长');
        updateControls();
      });
      vcCur.dataset.tip = T('已播时长');
      self._vCurShowRemain = false;

      $('#vcPrev').addEventListener('click', function() {
        if (!player.src) return;
        var t = Math.max(0, (player.currentTime || 0) - 5);
        if (!isNaN(player.duration) && player.duration > 0) player.currentTime = t;
        updateControls();
      });
      $('#vcPrev').addEventListener('mousedown', function(e) {
        if (e.button !== 2) return;
        e.preventDefault(); e.stopPropagation();
        if (_curIdx > 0) loadFile(_curIdx - 1);
      });
      $('#vcPrev').addEventListener('contextmenu', function(e) {
        e.preventDefault(); e.stopPropagation();
      });
      $('#vcStop').addEventListener('click', function() {
        if (!player.src) return;
        player.pause(); player.currentTime = 0;
        updateControls();
      });
      $('#vcNext').addEventListener('click', function() {
        if (!player.src) return;
        var t = Math.min(player.duration || 0, (player.currentTime || 0) + 5);
        if (!isNaN(player.duration) && player.duration > 0) player.currentTime = t;
        updateControls();
      });
      $('#vcNext').addEventListener('mousedown', function(e) {
        if (e.button !== 2) return;
        e.preventDefault(); e.stopPropagation();
        if (_curIdx >= 0 && _curIdx < _files.length - 1) loadFile(_curIdx + 1);
      });
      $('#vcNext').addEventListener('contextmenu', function(e) {
        e.preventDefault(); e.stopPropagation();
      });

      vcProg.addEventListener('mousedown', function(e) {
        if (!player.duration) return;
        _isSeeking = true;
        var rect = vcProg.getBoundingClientRect();
        function seek(ce) {
          var pct = Math.max(0, Math.min(1, (ce.clientX - rect.left) / rect.width));
          player.currentTime = pct * player.duration;
          vcFill.style.width = (pct * 100) + '%';
        }
        seek(e);
        function onMove(ce) { seek(ce); }
        function onUp() {
          _isSeeking = false;
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });

      vcMute.addEventListener('click', function() { player.muted = !player.muted; updateControls(); });

      vcVol.addEventListener('mousedown', function(e) {
        var rect = vcVol.getBoundingClientRect();
        function setVol(ce) {
          var pct = Math.max(0, Math.min(1, (ce.clientX - rect.left) / rect.width));
          player.volume = pct * pct; player.muted = false;
          vcVolFill.style.width = (pct * 100) + '%';
          volPct.textContent = Math.round(pct * 100) + '%';
          saveVol();
          updateControls();
        }
        setVol(e);
        function onMove(ce) { setVol(ce); }
        function onUp() { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });

      $('#videoControls').addEventListener('wheel', function(e) {
        var delta = e.deltaY > 0 ? -0.02 : 0.02;
        var curPct = Math.sqrt(player.volume);
        var pct = Math.max(0, Math.min(1, curPct + delta));
        var v = pct * pct;
        player.volume = v; player.muted = false;
        vcVolFill.style.width = (pct * 100) + '%';
        volPct.textContent = Math.round(pct * 100) + '%';
        saveVol();
        updateControls();
        e.preventDefault();
      }, { passive: false });

      var _isFs = false;
      var _isPip = false;
      var _savedSidebarDisplay = '';
      var _pipToFs = false;
      var _pipTitleEl = null;
      var _pipTitleOrig = '';
      var _pipMvHandler = null;
      var _pipAspectTimer = null;
      var _pipResizeHandler = null;
      var _pipStateUnsub = null;
      var _pipTrackW = 0;
      var _pipTrackH = 0;
      var _pipLockUntil = 0;
      var _pipMouseUpHandler = null;
      var _pipSavedMin = null;
      var _pipTopTimers = [];
      var _fsMvHandler = null;
      function readMainBounds() {
        try { var b = JSON.parse(localStorage.getItem('fb2k_main_bounds')); if (b && isFinite(b.x) && isFinite(b.y) && isFinite(b.width) && b.width > 0 && isFinite(b.height) && b.height > 0) return b; } catch (e) {}
        return null;
      }
      function writeMainBounds(b) {
        if (!b || !isFinite(b.width) || b.width <= 0 || !isFinite(b.height) || b.height <= 0) return;
        try { localStorage.setItem('fb2k_main_bounds', JSON.stringify({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) })); } catch (e) {}
      }
      function readPipBounds() {
        try { var b = JSON.parse(localStorage.getItem('fb2k_video_pip_bounds')); if (b && isFinite(b.width) && b.width > 0 && isFinite(b.height) && b.height > 0) return b; } catch (e) {}
        return null;
      }
      function writePipBounds(b) {
        if (!b || !isFinite(b.width) || b.width <= 0 || !isFinite(b.height) || b.height <= 0) return;
        var o = { width: Math.round(b.width), height: Math.round(b.height) };
        if (isFinite(b.x)) o.x = Math.round(b.x);
        if (isFinite(b.y)) o.y = Math.round(b.y);
        try { localStorage.setItem('fb2k_video_pip_bounds', JSON.stringify(o)); } catch (e) {}
      }
      function keepPipAspect() {
        if (!_isPip) return;
        if (_pipAspectTimer) clearTimeout(_pipAspectTimer);
        _pipAspectTimer = setTimeout(function() {
          _pipAspectTimer = null;
          if (Date.now() < _pipLockUntil) return;
          var vw = player.videoWidth || _vidW || 0;
          var vh = player.videoHeight || _vidH || 0;
          if (vw <= 0 || vh <= 0) return;
          invoke('window.getBounds').then(function(b) {
            if (!b || !isFinite(b.width) || !isFinite(b.height)) return;
            var aspect = vw / vh;
            var curRatio = b.width / b.height;
            if (Math.abs(curRatio / aspect - 1) < 0.005) {
              writePipBounds(b);
              _pipTrackW = b.width; _pipTrackH = b.height;
              return;
            }
            var w, h;
            if (_pipTrackW > 0 && _pipTrackH > 0) {
              var dw = Math.abs(b.width - _pipTrackW);
              var dh = Math.abs(b.height - _pipTrackH);
              if (dh > dw) {
                h = Math.round(b.height);
                w = Math.round(h * aspect);
              } else {
                w = Math.round(b.width);
                h = Math.round(w / aspect);
              }
            } else {
              if (curRatio > aspect) {
                h = Math.round(b.height);
                w = Math.round(h * aspect);
              } else {
                w = Math.round(b.width);
                h = Math.round(w / aspect);
              }
            }
            _pipTrackW = w; _pipTrackH = h;
            _pipLockUntil = Date.now() + 1200;
            invoke('window.setBounds', { x: b.x, y: b.y, width: w, height: h }).then(function() {
              writePipBounds({ x: b.x, y: b.y, width: w, height: h });
            }).catch(function() {
              writePipBounds({ x: b.x, y: b.y, width: w, height: h });
            });
          }).catch(function(){});
        }, 1000);
      }
      var _vidW = 0, _vidH = 0;
      player.addEventListener('loadedmetadata', function() {
        _vidW = player.videoWidth || 0;
        _vidH = player.videoHeight || 0;
      });
      function fsShowControls(show) {
        if (!_isFs && !_isPip) return;
        clearTimeout(_fsTimer);
        var topbar = document.getElementById('topbar');
        if (show) {
          vcontent.classList.remove('vc-controls-hidden');
          if (topbar && _isPip) topbar.classList.remove('pip-hidden');
          vcontent.style.cursor = '';
          _fsTimer = setTimeout(function() {
            if (controlsEl && controlsEl.matches(':hover')) { fsShowControls(true); return; }
            if (topbar && _isPip && topbar.matches(':hover')) { fsShowControls(true); return; }
            vcontent.classList.add('vc-controls-hidden');
            if (topbar && _isPip) topbar.classList.add('pip-hidden');
            vcontent.style.cursor = 'none';
          }, 2500);
        } else {
          vcontent.classList.add('vc-controls-hidden');
          if (topbar && _isPip) topbar.classList.add('pip-hidden');
          vcontent.style.cursor = 'none';
        }
      }
      function toggleFs() {
        _isFs = !_isFs;
        if (_isFs) {
          if (!_isPip) {
            invoke('window.getBounds').then(function(b) {
              if (b && isFinite(b.width) && isFinite(b.height)) writeMainBounds(b);
            }).catch(function(){});
          }
          if (_isPip) {
            _isPip = false;
            _pipToFs = true;
            document.body.classList.remove('pip-video');
            document.body.style.overflow = '';
            sidebar.classList.remove('vc-fs');
            var _tb = document.getElementById('topbar');
            if (_tb) _tb.classList.remove('pip-hidden');
            vcontent.style.cursor = '';
            if (_pipMvHandler) document.removeEventListener('mousemove', _pipMvHandler);
            _pipMvHandler = null;
            if (_pipStateUnsub) { _pipStateUnsub(); _pipStateUnsub = null; }
            if (_pipResizeHandler) { window.removeEventListener('resize', _pipResizeHandler); _pipResizeHandler = null; }
            if (_pipMouseUpHandler) { document.removeEventListener('mouseup', _pipMouseUpHandler); _pipMouseUpHandler = null; }
            if (_pipAspectTimer) { clearTimeout(_pipAspectTimer); _pipAspectTimer = null; }
            _pipTopTimers.forEach(clearTimeout);
            _pipTopTimers = [];
            invoke('window.setAlwaysOnTop', { enabled: !!window.__fpPin }).catch(function(){});
          }
          vcontent.classList.add('vc-fs');
          if (sidebar.style.display) { _savedSidebarDisplay = sidebar.style.display; sidebar.style.display = ''; }
          sidebar.classList.add('vc-fs');
          sidebar.style.width = '';
          document.body.style.overflow = 'hidden';
          document.body.classList.add('video-fs');
          vcFs.innerHTML = window.icon ? window.icon('exitfull') : '⛶';
          vcFs.dataset.tip = T('退出全屏');
          fb.invoke('window.enterFullscreen').catch(function(){});
          _fsMvHandler = function() {  fsShowControls(true); };
          document.addEventListener('mousemove', _fsMvHandler);
          fsShowControls(true);
        } else {
          vcontent.classList.remove('vc-fs');
          vcontent.classList.remove('vc-controls-hidden');
          vcontent.style.cursor = '';
          sidebar.classList.remove('vc-fs');
          fitSidebarWidth();
          if (_savedSidebarDisplay) { sidebar.style.display = _savedSidebarDisplay; _savedSidebarDisplay = ''; }
          if (_fsMvHandler) document.removeEventListener('mousemove', _fsMvHandler);
          _fsMvHandler = null;
          clearTimeout(_fsTimer);
          document.body.style.overflow = '';
          document.body.classList.remove('video-fs');
          vcFs.innerHTML = window.icon ? window.icon('full') : '⬜';
          vcFs.dataset.tip = T('全屏');
          fb.invoke('window.exitFullscreen').catch(function(){});
          if (_pipToFs) {
            _pipToFs = false;
            var mb = readMainBounds();
            if (mb) invoke('window.setBounds', { x: mb.x, y: mb.y, width: mb.width, height: mb.height }).catch(function(){});
            function forceTopOff() {
              invoke('window.setAlwaysOnTop', { enabled: !!window.__fpPin }).catch(function(){});
            }
            forceTopOff();
            [250, 700, 1500].forEach(function(d) {
              _pipTopTimers.push(setTimeout(function() {
                if (_isPip || _isFs) return;
                forceTopOff();
              }, d));
            });
            if (_pipSavedMin) {
              invoke('window.setMinSize', { width: _pipSavedMin.width, height: _pipSavedMin.height }).catch(function(){});
              _pipSavedMin = null;
            }
          }
        }
      }
      vcFs.addEventListener('click', toggleFs);
      player.addEventListener('dblclick', toggleFs);
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && _isFs) { toggleFs(); }
        else if (e.key === 'Escape' && _isPip) { exitPip(); }
      });

      var vcPipBtn = $('#vcPip');
      function updatePipTitle() {
        if (!_pipTitleEl) return;
        var fname = '';
        var curFile = _files[_curIdx];
        if (curFile && curFile.name) fname = curFile.name;
        else {
          var src = player.currentSrc || '';
          fname = src.split('/').pop().split('\\').pop();
        }
        _pipTitleEl.textContent = fname || _pipTitleOrig;
      }
      function enterPip() {
        if (!player.src || player.readyState === 0) return;
        var wasFs = _isFs;
        if (_isFs) toggleFs();
        var w, h, x, y;
        var mem = readPipBounds();
        if (mem) { w = mem.width; h = mem.height; x = mem.x; y = mem.y; }
        else {
          w = 420;
          h = (_vidW > 0 && _vidH > 0) ? Math.round(w * _vidH / _vidW) : 236;
        }
        if (_vidW > 0 && _vidH > 0) h = Math.round(w * _vidH / _vidW);
        var pipBounds = { width: w, height: h };
        if (isFinite(x)) pipBounds.x = x;
        if (isFinite(y)) pipBounds.y = y;
        function doShrink() {
          invoke('window.getBounds').then(function(b) {
            if (!wasFs && b && isFinite(b.width) && isFinite(b.height)) writeMainBounds(b);
            return invoke('window.setBounds', pipBounds);
          }).catch(function() {
            return invoke('window.setBounds', pipBounds);
          });
        }
        if (!_pipSavedMin) {
          invoke('window.getMinSize').then(function(m) {
            if (m && isFinite(m.width) && isFinite(m.height)) _pipSavedMin = { width: m.width, height: m.height };
            return invoke('window.setMinSize', { width: 60, height: 60 }).catch(function(){});
          }).catch(function() { return invoke('window.setMinSize', { width: 60, height: 60 }).catch(function(){}); })
            .then(function() { doShrink(); });
        } else {
          doShrink();
        }
        _isPip = true;
        _pipTrackW = w; _pipTrackH = h;
        vcontent.classList.add('vc-fs');
        document.body.classList.add('pip-video');
        document.body.style.overflow = 'hidden';
        function schedulePipTop() {
          _pipTopTimers.forEach(clearTimeout);
          _pipTopTimers = [200, 700].map(function(d) {
            return setTimeout(function() {
              if (!_isPip) return;
              invoke('window.setAlwaysOnTop', { enabled: true }).catch(function(){});
            }, d);
          });
        }
        schedulePipTop();
        sidebar.style.display = 'none';
        sidebar.classList.add('vc-fs');
        vcPipBtn.dataset.tip = T('退出画中画');
        _pipTitleEl = document.getElementById('tb-theme-name');
        if (_pipTitleEl && _pipTitleOrig === '') _pipTitleOrig = _pipTitleEl.textContent || '';
        updatePipTitle();
        _pipMvHandler = function() { fsShowControls(true); };
        document.addEventListener('mousemove', _pipMvHandler);
        _pipResizeHandler = function() { keepPipAspect(); };
        window.addEventListener('resize', _pipResizeHandler);
        _pipMouseUpHandler = function() { keepPipAspect(); };
        document.addEventListener('mouseup', _pipMouseUpHandler);
        _pipStateUnsub = onEvent('window:stateChanged', function() {
          keepPipAspect();
        });
        fsShowControls(true);
      }
      function exitPip() {
        _isPip = false;
        vcontent.classList.remove('vc-fs');
        document.body.classList.remove('pip-video');
        vcontent.classList.remove('vc-controls-hidden');
        sidebar.classList.remove('vc-fs');
        fitSidebarWidth();
        if (_pipTitleEl) { _pipTitleEl.textContent = _pipTitleOrig; _pipTitleEl = null; }
        var tb = document.getElementById('topbar');
        if (tb) tb.classList.remove('pip-hidden');
        vcontent.style.cursor = '';
        if (_pipMvHandler) document.removeEventListener('mousemove', _pipMvHandler);
        _pipMvHandler = null;
        if (_pipStateUnsub) { _pipStateUnsub(); _pipStateUnsub = null; }
        if (_pipResizeHandler) { window.removeEventListener('resize', _pipResizeHandler); _pipResizeHandler = null; }
        if (_pipMouseUpHandler) { document.removeEventListener('mouseup', _pipMouseUpHandler); _pipMouseUpHandler = null; }
        if (_pipAspectTimer) { clearTimeout(_pipAspectTimer); _pipAspectTimer = null; }
        clearTimeout(_fsTimer);
        document.body.style.overflow = '';
        vcPipBtn.dataset.tip = T('画中画');
        _pipTopTimers.forEach(clearTimeout);
        _pipTopTimers = [];
        function forceTopOff() {
          invoke('window.setAlwaysOnTop', { enabled: !!window.__fpPin }).catch(function(){});
        }
        forceTopOff();
        [250, 700, 1500].forEach(function(d) {
          _pipTopTimers.push(setTimeout(function() {
            if (_isPip) return;
            forceTopOff();
          }, d));
        });
        if (_pipSavedMin) {
          invoke('window.setMinSize', { width: _pipSavedMin.width, height: _pipSavedMin.height }).catch(function(){});
          _pipSavedMin = null;
        }
        invoke('window.getBounds').then(function(cur) {
          if (cur && isFinite(cur.width) && isFinite(cur.height)) writePipBounds(cur);
        }).catch(function(){}).then(function() {
          var mb = readMainBounds();
          if (mb) return invoke('window.setBounds', { x: mb.x, y: mb.y, width: mb.width, height: mb.height });
          return Promise.resolve();
        }).catch(function(){});
      }
      if (vcPipBtn) {
        vcPipBtn.addEventListener('click', function() {
          if (_isPip) exitPip();
          else enterPip();
        });
      }

      var volPct = $('#vcVolPct');
      var savedVol = parseFloat(localStorage.getItem('fb2k_video_vol'));
      if (isNaN(savedVol) || savedVol < 0 || savedVol > 1) savedVol = 1;
      player.volume = savedVol;
      var savedPct = Math.sqrt(savedVol);
      vcVolFill.style.width = (savedPct * 100) + '%';
      volPct.textContent = Math.round(savedPct * 100) + '%';
      function saveVol() {
        localStorage.setItem('fb2k_video_vol', String(player.volume));
      }

      this._video = {
        togglePlay: function() {
          if (!player.src || player.readyState === 0) return;
          if (player.paused) player.play().catch(function(){});
          else player.pause();
        },
        prev: function() { if (_curIdx > 0) loadFile(_curIdx - 1); },
        next: function() { if (_curIdx >= 0 && _curIdx < _files.length - 1) loadFile(_curIdx + 1); },
        seekBy: function(delta) {
          if (!player.src || isNaN(player.duration) || player.duration <= 0) return;
          var t = Math.max(0, Math.min(player.duration, (player.currentTime || 0) + delta));
          player.currentTime = t;
          updateControls();
        },
        adjustVol: function(delta) {
          if (!player.src) return;
          var curPct = Math.sqrt(player.volume);
          var pct = Math.max(0, Math.min(1, curPct + delta));
          var v = pct * pct;
          player.volume = v; player.muted = false;
          vcVolFill.style.width = (pct * 100) + '%';
          volPct.textContent = Math.round(pct * 100) + '%';
          saveVol();
          updateControls();
        }
      };
    },
    blockGlobalContextMenu() {
      document.addEventListener('contextmenu', e => {
        if (e.target.closest('#topbar')) return;
        if (e.target.closest('#plHeader')) return;
        if (window.FPIsLyricZone && window.FPIsLyricZone(e.target)) return;   // 歌词区：由 lyric-edit.js 弹歌词菜单，不再弹文件操作菜单
        if (e.target.closest('#playlistContainer')) {
          e.preventDefault();
          return;
        }
        if (e.target.closest('#queueList')) {
          e.preventDefault(); e.stopPropagation();
          this._onQueueContextMenu(e);
          return;
        }
        if (e.target.closest('#searchResults')) {
          e.preventDefault(); e.stopPropagation();
          this._onSearchContextMenu(e);
          return;
        }
        if (e.target.closest('#view-library')) {
          e.preventDefault(); e.stopPropagation();
          this._onLibContextMenu(e);
          return;
        }
        if (e.target.closest('#bio-split-text')) {
          e.preventDefault(); e.stopPropagation();
          this._onBioContextMenu(e, 'text');
          return;
        }
        if (e.target.closest('#bio-split-image')) {
          e.preventDefault(); e.stopPropagation();
          this._onBioContextMenu(e, 'image');
          return;
        }
        if (e.target.closest('#videoArea')) {
          e.preventDefault(); e.stopPropagation();
          this._onVideoContextMenu(e);
          return;
        }
        e.preventDefault(); e.stopPropagation();
        if (this.curTrack && e.target.closest('#view-nowplaying')) {
          showCtxMenu(e, { mode: 'nowPlaying' });
        }
      }, true);
    },
    _showReadReport(text) {
      var mask = document.createElement('div'); mask.className = 'fp-dialog-mask';
      var box = document.createElement('div'); box.className = 'fp-dialog'; box.style.maxWidth = '860px'; box.style.width = '80vw';
      var msg = document.createElement('div'); msg.className = 'fp-dialog-msg'; msg.textContent = T('媒体库检查报告：以下条目需要留意');
      var ta = document.createElement('textarea'); ta.readOnly = true; ta.value = text; ta.wrap = 'off';
      ta.style.cssText = 'width:100%;height:50vh;box-sizing:border-box;margin:10px 0;font-size:12px;line-height:1.5;background:rgba(0,0,0,0.25);color:inherit;border:1px solid rgba(255,255,255,0.15);border-radius:6px;padding:8px;resize:none;white-space:pre';
      var actions = document.createElement('div'); actions.className = 'fp-dialog-actions';
      var cp = document.createElement('button'); cp.className = 'fp-dialog-btn'; cp.textContent = T('复制');
      var ok = document.createElement('button'); ok.className = 'fp-dialog-btn primary'; ok.textContent = T('关闭');
      actions.appendChild(cp); actions.appendChild(ok);
      box.appendChild(msg); box.appendChild(ta); box.appendChild(actions); mask.appendChild(box); document.body.appendChild(mask);
      var close = function() { if (mask.parentNode) mask.parentNode.removeChild(mask); };
      cp.addEventListener('click', function() {
        var done = function() { toast('已复制', 'success'); };
        try { navigator.clipboard.writeText(text).then(done, function() { ta.select(); document.execCommand('copy'); done(); }); }
        catch (e) { ta.select(); try { document.execCommand('copy'); done(); } catch (e2) {} }
      });
      ok.addEventListener('click', close);
      mask.addEventListener('mousedown', function(e) { if (e.target === mask) close(); });
      mask.addEventListener('keydown', function(e) { e.stopPropagation(); if (e.key === 'Escape') close(); });
      ok.focus();
    },
    // 库检查：列出媒体库（当前过滤范围内）里标签信息还没读取的 CUE 和音频文件，不做读取
    async _libReadAllTags() {
      if (this._libReadingTags) return;
      this._libReadingTags = true;
      try {
        var q = '%path% PRESENT';
        var aq = this._getActiveLibQuery();
        if (aq) q = '(' + q + ') AND ' + aq;
        // 查出还没读取标签的：CUE 分轨看标题，普通文件看时长
        var rows = await invoke('library.query', { query: q, limit: 500000 }).then(function(r) { return (r && (r.tracks || r.items)) || []; });
        var cueMap = {}, cueCnt = 0, bad = [];
        cueDedupeRows(rows).forEach(function(r) {
          var pth = String(r.absolutePath || r.path || '');
          if (/\.cue(\||$)/i.test(pth)) {
            if (String(r.title || '').trim()) return;
            var cp = pth.replace(/\|subsong:\d+$/i, '');
            if (!cueMap[cp]) { cueMap[cp] = 0; cueCnt++; }
            cueMap[cp]++;
          } else if (!(parseFloat(r.duration) > 0)) bad.push(pth.replace(/\|subsong:\d+$/i, ''));
        });
        if (!cueCnt && !bad.length) { toast('媒体库检查完毕，未发现问题', 'success'); this._libReadingTags = false; return; }
        var lines = [];
        if (cueCnt) {
          lines.push(Tf('【{0} 个 CUE 需要留意】有曲目的标签信息还没读取，或 CUE 本身有问题（引用的音频找不到、没写标题）', cueCnt));
          Object.keys(cueMap).sort().forEach(function(k) { lines.push(k + '  (' + cueMap[k] + ')'); });
        }
        if (bad.length) {
          if (lines.length) lines.push('');
          lines.push(Tf('【{0} 个音频文件需要留意】标签信息还没读取（也可能文件已损坏）', bad.length));
          bad.sort().forEach(function(k) { lines.push(k); });
        }
        lines.push('');
        lines.push(T('提示：先在库里对要检查的范围（整个库、选定的节点或过滤范围）右键选“属性”读取标签信息，读完再点一次“库检查”。仍然列出的，多半是文件本身有问题'));
        this._showReadReport(lines.join('\n'));
      } catch (ex) { toast('操作失败', 'error'); }
      this._libReadingTags = false;
    },
    async _onLibContextMenu(e) {
      e.preventDefault(); e.stopPropagation();

      const subRow = e.target.closest('.lib-sub-track');
      if (subRow) {                              // 展开的曲目：与搜索结果相同的通用菜单
        const h = trackToMenuHandle({ path: subRow.dataset.path || '', subsong: parseInt(subRow.dataset.subsong, 10) });
        if (h && h.path) showCtxMenu(e, { mode: 'handles', handles: [h], selfItems: this._buildSelfPlaylistItemsForHandles([h], '媒体库') });
        return;
      }
      let selfQuery = '';
      let selfName = '';
      const listItem = e.target.closest('.lib-list-item');
      const treeItem = e.target.closest('.lib-tree-item');

      if (listItem) {
        if (listItem.dataset.album != null && listItem.dataset.artist == null && listItem.dataset.genre == null) {
          if (listItem.dataset.album) {
            selfQuery = this._albumItemQuery(listItem);
            selfName = '专辑: ' + listItem.dataset.album;
          }
        } else {
          const name = listItem.dataset.artist || listItem.dataset.genre;
          if (name) {
            selfQuery = listItem.dataset.artist ? `%artist% IS "${name}"` : `%genre% IS "${name}"`;
            selfName = (listItem.dataset.artist ? '艺术家: ' : '流派: ') + name;
          }
        }
      } else if (treeItem) {
        const nodeId = treeItem.dataset && treeItem.dataset.nodeId;
        const dirNode = nodeId ? this._treeItems.find(t => t.nodeId === nodeId) : null;
        if (dirNode && !dirNode.isDir) {         // 文件夹视图里的单个曲目（含 CUE 分轨）：只对这一首操作
          const fh = libRowToHandle({ absolutePath: dirNode.absPath, subsong: dirNode.subsong });
          if (fh && fh.path) showCtxMenu(e, { mode: 'handles', handles: [fh], selfItems: this._buildSelfPlaylistItemsForHandles([fh], '媒体库') });
          return;
        }
        const p = (dirNode && dirNode.absPath) || '';

        if (p) {
          selfQuery = '%path% PRESENT AND %path% HAS "' + p.replace(/[\\\/]+$/, '') + '"';
          selfName = '文件夹: ' + (p.split(/[\\\/]/).pop() || '');
        }
      }

      if (selfQuery) {
        var activeQ = this._getActiveLibQuery();
        if (activeQ) selfQuery = '(' + selfQuery + ') AND ' + activeQ;
      }

      if (this.libNativeMenu) {
        if (selfQuery) return this._showNativeMenuForQuery(selfQuery);

        return;
      }

      if (!selfQuery) {  return; }
      let st;
      try {
        st = await this._materializeForMenu(selfQuery);
        if (st.tmpIdx < 0) return;
        showCtxMenu(e, {
          mode: 'selection',
          selfItems: this._buildSelfPlaylistItems(selfQuery, selfName),
          onClose: () => this._cleanupMenu(st.tmpIdx, st.prevIdx),
        });
      } catch (err) {
        await this._cleanupMenu(st ? st.tmpIdx : -1, st ? st.prevIdx : -1);
      }
    },
    async _materializeForMenu(query) {
      this._ctxCreatedList = false;
      let tmpIdx = -1, prevIdx = -1;
      const list = plListFrom(await invoke('playlist.getAll'));
      for (const p of list) {
        if (p && p.name === '_fb2k_lib_menu' && p.index != null) {
          await invoke('playlist.remove', { playlist: p.index }).catch(() => {});
        }
      }
      const act = await invoke('playlist.getActive');
      prevIdx = (act && act.index !== undefined) ? act.index : -1;
      this._ctxPrevPl = prevIdx;   // 菜单期间活动列表会换成临时列表；“添加到当前播放列表”要认的是用户原来的那个
      const res = await invoke('playlist.createAutoplaylist', { name: '_fb2k_lib_menu', query: String(query) });
      tmpIdx = (res && res.index !== undefined) ? res.index : -1;
      if (tmpIdx < 0) return { tmpIdx: -1, prevIdx };
      const getTr = async () => {
        const rr = await invoke('playlist.getTracks', { playlist: tmpIdx, start: 0, count: 99999 });
        return (rr && rr.tracks) || [];
      };
      let tracks = await getTr();
      for (let retry = 0; retry < 5 && (!tracks || tracks.length === 0); retry++) {
        await new Promise(r => setTimeout(r, 300));
        tracks = await getTr();
      }
      if (!tracks.length) { await invoke('playlist.remove', { playlist: tmpIdx }).catch(() => {}); return { tmpIdx: -1, prevIdx }; }
      await invoke('playlist.setActive', { playlist: tmpIdx });
      await invoke('playlist.selectAll', { playlist: tmpIdx });
      return { tmpIdx, prevIdx };
    },
    async _cleanupMenu(tmpIdx, prevIdx) {
      // 按名字找临时列表，不按序号：别的操作可能已经增删了列表，序号会错位
      await this._cleanupStaleMenuList();
      if (prevIdx >= 0 && !this._ctxCreatedList) { try { await invoke('playlist.setActive', { playlist: prevIdx }); } catch (e) {} }
    },
    async _cleanupStaleMenuList() {
      try {
        const list = plListFrom(await invoke('playlist.getAll'));
        for (const p of list) {
          if (p && p.name === '_fb2k_lib_menu' && p.index != null) {
            await invoke('playlist.remove', { playlist: p.index }).catch(() => {});
          }
        }
      } catch (e) {}
    },
    async _showNativeMenuForQuery(query) {
      let st;
      try {
        st = await this._materializeForMenu(query);
        if (st.tmpIdx < 0) return;
        await invoke('menu.showNativePopup', { mode: 'selection' });
      } catch (err) {
      } finally {
        await this._cleanupMenu(st ? st.tmpIdx : -1, st ? st.prevIdx : -1);
      }
    },
    _buildSelfPlaylistItems(query, name) {
      var self = this;
      var tgt = this._ctxPrevPl;   // 菜单生成时的用户列表（建临时列表之前的活动列表）
      return [
        {
          label: T('发送到当前播放列表'),
          _onClick: function() { self._sendToCurrentPlaylist(query, true, tgt); },
        },
        {
          label: T('添加到当前播放列表'),
          _onClick: function() { self._sendToCurrentPlaylist(query, false, tgt); },
        },
        {
          label: T('发送到新建播放列表'),
          _onClick: function() { self._sendToNewPlaylist(query, name); },
        },
        {
          label: T('创建智能列表'),
          _onClick: function() { self._createSmartList(query, name); },
        },
      ];
    },
    _queryAllHandles(query, sort) {
      if (!query) return Promise.resolve([]);
      var run = function(withSort) {
        var qp = { query: query, limit: 500000 };
        if (withSort && sort) qp.sort = sort;
        return invoke('library.query', qp).then(function(r) { return (r && (r.tracks || r.items)) || []; }).catch(function() { return []; });
      };
      // 带排序查不到时，去掉排序再查一次；过滤整轨 / CUE 重复把结果全部过滤光时，退回未过滤的结果（总比什么都不播好）
      if (!sort) sort = '%path_sort%';   // 没指定排序时按路径排，与库里文件夹的排列顺序一致
      return run(true).then(function(rows) { return rows.length || !sort ? rows : run(false); }).then(function(rows) {
        return rows;
      }).then(function(rows) {
        var cleaned = cleanAddHandles(rows);
        if (!cleaned.length && rows.length) cleaned = rows.map(libRowToHandle).filter(function(h) { return h && h.path; });
        return cleaned;
      });
    },
    // 列表保护：主题自己的“防删除”标记（按列表 GUID 存在本地设置里，与 foobar2000 的锁无关）。
    // 被保护的列表在主题里不能删除、清空、移出曲目、剪切，也不会被“发送到当前列表 / 双击播放”替换。
    _protGuids() {
      try { return new Set(JSON.parse(localStorage.getItem('fp_pl_protect') || '[]')); } catch (e) { return new Set(); }
    },
    _protToggle(guid) {
      if (!guid) return false;
      var set = this._protGuids(), on;
      if (set.has(guid)) { set.delete(guid); on = false; } else { set.add(guid); on = true; }
      try { localStorage.setItem('fp_pl_protect', JSON.stringify(Array.from(set))); } catch (e) {}
      return on;
    },
    async _isPlProtected(plIdx) {
      try {
        var set = this._protGuids();
        if (!set.size) return false;
        var arr = plListFrom(await invoke('playlist.getAll'));
        for (var i = 0; i < arr.length; i++) {
          if (String(arr[i].index) === String(plIdx)) return !!arr[i].guid && set.has(String(arr[i].guid)) && !this._isDefaultPlName(arr[i].name);
        }
      } catch (e) {}
      return false;
    },
    // 被保护则提示并返回 true（调用方直接中止）；msg 为完整提示文字，便于翻译
    async _plProtBlock(plIdx, msg) {
      if (!(await this._isPlProtected(plIdx))) return false;
      toast(msg, 'error', 5000);
      return true;
    },
    _isDefaultPlName(name) {
      return /^(默认播放列表|默认|默認播放清單|預設播放清單|預設|Default( playlist)?|既定のプレイリスト|デフォルト|기본 재생목록|기본)$/i.test(String(name || '').replace(/[⚡🔒\s\uFFFD]+$/g, '').trim());
    },
    // “打开 / 添加文件”类命令统一送到“默认播放列表”（不存在则新建）并设为活动列表；默认列表不可上锁，
    // 所以内容永远不会写进受保护的列表。已经在默认列表里则什么都不做。返回 true = 发生了切换
    async _redirectToDefault(quiet) {
      try {
        var arr = plListFrom(await invoke('playlist.getAll'));
        var act = await invoke('playlist.getActive');
        var cur = act && (act.playlist != null ? act.playlist : act.index);
        var def = null;
        for (var i = 0; i < arr.length; i++) { if (this._isDefaultPlName(arr[i].name)) { def = arr[i]; break; } }
        var idx;
        if (def) idx = def.index;
        else {
          var cr = await invoke('playlist.create', { name: T('默认播放列表') });
          idx = cr && cr.index;
          if (idx == null) return false;
        }
        if (String(idx) === String(cur)) return false;
        await invoke('playlist.setActive', { playlist: idx });
        this.curPl = idx;
        try { this.refreshPlList(); } catch (e) {}
        if (!quiet) toast(T('已送到“默认播放列表”'), 'info', 3500);
        return true;
      } catch (e) { return false; }
    },
    // 主菜单命令的保护检查。返回 true = 已拦截（不要执行）
    async _guardProtectedMenuCmd(raw) {
      var s = String(raw || '').replace(/\.\.\.|…/g, '').replace(/&/g, '').trim();
      var isOpen = /^(Open|Open audio CD|Open SA-CD|打开.*)$/i.test(s);
      var isAdd = /^(Add files?|Add folder|Add location|添加(文件|文件夹|位置))$/i.test(s);
      var isEdit = /^(Clear|Undo|Redo|Remove|Crop|Sort|Sort by.*|Randomize|Reverse|Remove duplicates|Remove dead items|Remove now playing track.*|Remove playlist|清空|撤销|重做|移除.*|裁剪.*|排序.*|按.*排序|随机排序|反转|删除播放列表|从播放列表移除.*)$/i.test(s);
      if (!isOpen && !isAdd && !isEdit) return false;
      var act, idx;
      try { act = await invoke('playlist.getActive'); idx = act && (act.playlist != null ? act.playlist : act.index); } catch (e) { return false; }
      if (isOpen) { await this._redirectToDefault(); return false; }
      if (idx == null || !(await this._isPlProtected(idx))) return false;
      if (isAdd) { toast(T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'), 'error', 5000); return true; }
      toast(T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'), 'error', 5000);
      return true;
    },
    _isPlLocked(plIdx) {
      return invoke('playlist.getAll').then(function(r) {
        var arr = plListFrom(r);
        for (var i = 0; i < arr.length; i++) {
          if (arr[i].index === plIdx) return !!(arr[i].isLocked || arr[i].isAutoplaylist);
        }
        return false;
      }).catch(function() { return false; });
    },
    _plAddPathsSmart(paths, playlist) {
      var self = this;
      var pl = playlist != null ? playlist : this.curPl;
      if (!Array.isArray(paths) || !paths.length) return Promise.resolve(0);
      return this._plProtBlock(pl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。')).then(function(blocked) {
        if (blocked) return -1;
        return self._isPlLocked(pl);
      }).then(function(locked) {
        if (locked === -1) return -1;
        if (locked) { toast('智能列表锁定，无法添加', 'error'); return -1; }
        self._plSortCtxSet(pl, 30000);
        // 插件返回的“已添加数”只是请求数，读不了的文件也会被算进去，所以以列表实际增加的曲目数为准
        var count = function() { return invoke('playlist.getTrackCount', { playlist: pl }).then(function(r) { return r && r.count != null ? Number(r.count) : (r && r.trackCount != null ? Number(r.trackCount) : null); }).catch(function() { return null; }); };
        return count().then(function(before) {
          return self._plAddPathsSmartInner(paths, pl).then(function(reported) {
            if (before == null) return reported;
            var settle = function(tries) {
              return count().then(function(after) {
                if (after == null) return reported;
                if (after - before > 0 || tries <= 0) return Math.max(0, after - before);
                return new Promise(function(res) { setTimeout(res, 300); }).then(function() { return settle(tries - 1); });
              });
            };
            return settle(2).then(function(n) {
              if (n > 0 || self._plAddErr === 'PERMISSION_DENIED') return n;
              // 一首都没进去：逐个文件、换几种写法重试一次（foobar 自己能打开的文件，换个写法有时就能加进去）
              var files = paths.map(function(x) { return String(x || '').replace(/^file:\/{1,3}/i, '').trim(); })
                .filter(function(x) { return /\.(mp3|flac|wav|ape|m4a|m4b|m4p|aac|ogg|oga|opus|wma|wv|aif|aiff|tta|tak|mpc|dsf|dff|mp4|iso)$/i.test(x); });
              var got = 0, seq = Promise.resolve();
              files.forEach(function(f) {
                seq = seq.then(function() {
                  var forms = [f, 'file://' + f, f.replace(/\\/g, '/')];
                  var k = Promise.resolve(false);
                  forms.forEach(function(form) {
                    k = k.then(function(done) {
                      if (done) return true;
                      return count().then(function(b) {
                        return invoke('playlist.addPaths', { paths: [form], playlist: pl }).catch(function() {})
                          .then(function() { return count(); })
                          .then(function(a) { if (a != null && b != null && a > b) { got += a - b; return true; } return false; });
                      });
                    });
                  });
                  return k;
                });
              });
              return seq.then(function() { return got; });
            });
          });
        });
      });
    },
    _plAddPathsSmartInner(paths, pl) {
      var self = this;
      var audioRe = /\.(mp3|flac|wav|ape|m4a|m4b|m4p|aac|ogg|oga|opus|wma|wv|aif|aiff|tta|tak|mpc|dsf|dff|mp4|cue|iso)$/i;
      var filePaths = [];
      var dirPaths = [];
      var subHandles = [];
      paths.forEach(function(p) {
        p = String(p || '').replace(/^file:\/{1,3}/i, '').trim();
        if (!p) return;
        if (/\|subsong:\d*$/i.test(p)) { var sh = libRowToHandle({ absolutePath: p }); if (sh && sh.path) subHandles.push(sh); return; }   // 带分轨号的路径按曲目处理，不当成文件夹
        if (audioRe.test(p)) filePaths.push(p);
        else dirPaths.push(p);
      });
      var total = 0;
      self._plAddErr = '';
      self._plAddErrMsg = '';
      var chain = Promise.resolve();
      if (subHandles.length) {
        chain = chain.then(function() {
          return invoke('playlist.addHandles', { handles: plainH(subHandles), playlist: pl }).then(function(r) {
            total += (r && r.added != null ? r.added : subHandles.length);
          }).catch(function() {});
        });
      }
      if (filePaths.length) {
        chain = chain.then(function() {
          return invoke('playlist.addPaths', { paths: filePaths, playlist: pl }).then(function(r) {
            // 插件对被拒绝的请求是“正常返回 success:false”，不是抛错，必须看这个字段，否则会把失败当成成功
            if (r && r.success === false) { self._plAddErr = r.code || r.error || 'ERROR'; self._plAddErrMsg = r.error || ''; return; }
            total += (r && r.added != null ? r.added : filePaths.length);
          }).catch(function(e) { self._plAddErr = (e && (e.code || e.message)) || String(e); self._plAddErrMsg = (e && e.message) || ''; });
        });
      }
      dirPaths.forEach(function(dir) {
        chain = chain.then(function() {
          var base = dir.replace(/[\\\/]+$/, '');
          var q = '%path% PRESENT AND %path% HAS "' + base + '"';
          return invoke('library.query', { query: q, limit: 500000 }).then(function(r) {
            var tracks = (r && (r.tracks || r.items)) || [];
            if (!tracks || !tracks.length) {
              return self._resolveDirByCue(dir).then(function(paths) {
                if (paths && paths.length) {
                  return invoke('playlist.addPaths', { paths: paths, playlist: pl }).then(function(r3) {
                    total += (r3 && r3.added != null ? r3.added : paths.length);
                  }).catch(function() {});
                }
                return invoke('playlist.addPaths', { paths: [dir], playlist: pl }).then(function(r2) {
                  total += (r2 && r2.added != null ? r2.added : 1);
                }).catch(function() {});
              });
            }
            var _normBase = function(p) {
              return String(p || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\.[^.\\/]+$/, '').toLowerCase();
            };
            var rows = tracks.map(libRowToHandle).filter(function(h) { return h && h.path; });
            var subBase = new Set();
            rows.forEach(function(h) { if (h.subsong > 0) { var b = _normBase(h.path); if (b) subBase.add(b); } });
            var handles = cueFilterOn() ? rows.filter(function(h) { return !(h.subsong <= 0 && subBase.has(_normBase(h.path))); }) : rows;
            if (!handles.length) {
              return invoke('playlist.addPaths', { paths: [dir], playlist: pl }).then(function(r2) {
                total += (r2 && r2.added != null ? r2.added : 1);
              }).catch(function() {});
            }
            return invoke('playlist.addHandles', { handles: handles, playlist: pl }).then(function(r3) {
              total += (r3 && r3.added != null ? r3.added : handles.length);
            }).catch(function() {
              return invoke('playlist.addPaths', { paths: [dir], playlist: pl }).catch(function() {});
            });
          }).catch(function() {
            return invoke('playlist.addPaths', { paths: [dir], playlist: pl }).catch(function() {});
          });
        });
      });
      return chain.then(function() { return total; });
    },
    _resolveDirByCue(dir) {
      var audioRe = /\.(mp3|flac|wav|ape|m4a|m4b|m4p|aac|ogg|oga|opus|wma|wv|aif|aiff|tta|tak|mpc|dsf|dff|mp4|cue|iso)$/i;
      var dirname = function(p) { return String(p || '').replace(/[\\/][^\\/]*$/, ''); };
      return fb.file.list(dir, { recursive: true }).then(function(r) {
        var raw = r || {};
        var files = Array.isArray(raw) ? raw : (raw.files || raw.items || []);
        var paths = files.filter(function(f) { return typeof f === 'string' && f; });
        if (!paths.length) return null;
        var cues = paths.filter(function(p) { return /\.cue$/i.test(p); });
        var cueDirs = new Set();
        cues.forEach(function(p) { cueDirs.add(dirname(p)); });
        var out = cues.slice();
        paths.forEach(function(p) {
          if (/\.cue$/i.test(p)) return;
          if (!audioRe.test(p)) return;
          if (cueDirs.has(dirname(p))) return;
          out.push(p);
        });
        return out.length ? out : null;
      }).catch(function() { return null; });
    },
    _sendToCurrentPlaylist(query, replace, tgt) {
      if (!query) return;
      var self = this;
      self._queryAllHandles(query).then(function(handles) { self._sendHandlesToCurrentPlaylist(handles, replace, tgt); });
    },
    _sendToNewPlaylist(query, name) {
      if (!query) return;
      var self = this;
      self._queryAllHandles(query).then(function(handles) { self._sendHandlesToNewPlaylist(handles, name); });
    },
    // 右键“创建智能列表”：与旧版双击一致（同名先删、带排序、等填充后再刷新），只是不开始播放。
    async _createSmartList(query, name) {
      var smartName = '⚡ ' + (name || 'Smart Playlist');
      try {
        this._ctxCreatedList = true;           // 通知菜单关闭时的清理：不要再把活动列表切回去
        await this._cleanupStaleMenuList();    // 先清掉菜单用的临时列表，免得它被删时新列表的序号错位
        const list = plListFrom(await invoke('playlist.getAll'));
        const target = list.find(p => p.name === smartName);
        if (target) await invoke('playlist.remove', { playlist: target.index }).catch(() => {});
        const r = await invoke('playlist.createAutoplaylist', {
          name: smartName,
          query: query || '',
          sort: '%album%|$num($if2(%discnumber%,0),3)|$num($if2(%tracknumber%,0),4)'
        });
        if (!(r && r.success && r.index != null)) throw new Error('create');
        this.curPl = r.index;
        this._savePl();
        await invoke('playlist.setActive', { playlist: r.index });
        await this.refreshPlList();
        await this.refreshPl();
        const navBtn = document.querySelector('.nav-item[data-view="playlist"]');
        if (navBtn) navBtn.click();
        await new Promise(res => setTimeout(res, 300));
        await this.refreshPl();
        toast(Tf('已创建智能列表「{0}」', smartName), 'success');
      } catch (e) {
        toast('操作失败', 'error');
      }
    },
    _buildSelfPlaylistItemsForHandles(handles, name) {
      var self = this;
      return [
        {
          label: T('发送到当前播放列表'),
          _onClick: function() { self._sendHandlesToCurrentPlaylist(handles, true); },
        },
        {
          label: T('添加到当前播放列表'),
          _onClick: function() { self._sendHandlesToCurrentPlaylist(handles, false); },
        },
        {
          label: T('发送到新建播放列表'),
          _onClick: function() { self._sendHandlesToNewPlaylist(handles, name); },
        },
        {
          label: T('创建智能列表'),
          _onClick: function() { self._createSmartListFromHandles(handles, name); },
        },
      ];
    },
    // 播放列表之间复制 / 移动曲目：内部剪贴板只存 { path, subsong }
    _plClipKey(h) {
      return String((h && h.path) || '').replace(/^file:\/{1,3}/i, '').replace(/\|subsong:\d+/i, '').replace(/\//g, '\\').toLowerCase() + '|' + (parseInt(h && h.subsong, 10) > 0 ? parseInt(h.subsong, 10) : 0);
    },
    async _plCopyTracks(isCut) {
      var idxs = Object.keys(this._plSelected || {}).map(Number).filter(function(n) { return !isNaN(n); }).sort(function(a, b) { return a - b; });
      if (!idxs.length) return;
      var data = this._plTrackData || [];
      var handles = [];
      for (var i = 0; i < idxs.length; i++) {
        var h = libRowToHandle(data[idxs[i]]);
        if (h && h.path) handles.push(h);
      }
      if (!handles.length) return;
      if (isCut) {
        var lockedSrc = false;
        try { lockedSrc = await this._isPlLocked(this.curPl); } catch (e) {}
        if (lockedSrc) { toast('播放列表已锁定，无法剪切，可以用 Ctrl+C 复制', 'error'); return; }
        if (await this._plProtBlock(this.curPl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) return;
      }
      this._plClip = { handles: handles, cut: !!isCut, pl: this.curPl };
      toast(Tf(isCut ? '已剪切 {0} 首，到目标列表按 Ctrl+V 粘贴' : '已复制 {0} 首，到目标列表按 Ctrl+V 粘贴', handles.length), 'success');
    },
    async _plPasteTracks() {
      if (await this._plProtBlock(this.curPl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。'))) return;
      var clip = this._plClip;
      if (!clip || !clip.handles || !clip.handles.length) { toast('剪贴板里没有曲目，先选中曲目按 Ctrl+C', 'info'); return; }
      var self = this, target = this.curPl;
      try {
        if (await this._isPlLocked(target)) { toast('智能列表锁定，无法添加', 'error'); return; }
        var fields = ['path', 'absolutePath', 'subsong'];
        var have = new Set();
        var ex = await invoke('playlist.getTracks', { playlist: target, start: 0, count: 99999, fields: fields });
        ((ex && ex.tracks) || []).forEach(function(r) { var h = libRowToHandle(r); if (h) have.add(self._plClipKey(h)); });
        var seen = new Set(), add = [], dup = 0;
        clip.handles.forEach(function(h) {
          var key = self._plClipKey(h);
          if (have.has(key) || seen.has(key)) { dup++; return; }
          seen.add(key); add.push(h);
        });
        if (!add.length) { toast(Tf('这 {0} 首都已在当前列表里，没有粘贴', dup), 'warning'); return; }
        var r = await invoke('playlist.addHandles', { playlist: target, handles: plainH(add) });
        if (r && r.success === false) throw new Error(String(r.error || 'failed'));
        if (clip.cut && clip.pl !== target) {
          var keys = new Set(clip.handles.map(function(h) { return self._plClipKey(h); }));
          var src = await invoke('playlist.getTracks', { playlist: clip.pl, start: 0, count: 99999, fields: fields });
          var rm = [];
          ((src && src.tracks) || []).forEach(function(row, i) { var h = libRowToHandle(row); if (h && keys.has(self._plClipKey(h))) rm.push(i); });
          if (rm.length) await this._plRemoveTracks(clip.pl, rm);
          this._plClip = null;
        }
        toast(dup ? Tf('已粘贴 {0} 首，跳过重复 {1} 首', add.length, dup) : Tf('已粘贴 {0} 首', add.length), dup ? 'warning' : 'success');
      } catch (err) {
        toast('粘贴失败', 'error');
      }
    },
    _sendHandlesToCurrentPlaylist(handles, replace, tgt) {
      handles = cleanAddHandles(handles);
      if (!handles.length) return;
      var self = this;
      var pl = (tgt != null && tgt >= 0) ? tgt : self.curPl;   // 目标 = 用户原来的列表（不是菜单用的临时列表）
      var chk = function(r) { if (r && r.success === false) throw new Error(String(r.error || 'failed')); return r; };
      self._isPlLocked(pl).then(function(locked) {
        if (locked) { toast('智能列表锁定，无法添加', 'error'); return; }
        return self._plProtBlock(pl, T('当前列表被锁定，请先解锁，或切换到其它列表进行操作。')).then(function(blocked) {
        if (blocked) return;
        var p = replace ? invoke('playlist.clear', { playlist: pl }).then(chk) : Promise.resolve();
        return p.then(function() { return invoke('playlist.addHandles', { playlist: pl, handles: plainH(handles) }); }).then(chk).then(function() {
          self._goToPlaylist(!replace);   // 添加：留在媒体库，方便继续选；发送（替换）：转到播放列表
          toast(replace ? '已发送到当前播放列表' : '已添加到当前播放列表', 'success');
          if (replace) { self._warnIfShort(pl, handles); self._hintIfUnread(pl); }
        });
        });
      }).catch(function() { toast('添加到播放列表失败', 'error'); });
    },
    // 新建列表的名字：沿用库里双击新建时的“类型: 名称”写法（专辑: … / 艺术家: … / 流派: … / 文件夹: … / 曲目: …）；重名时加序号
    async _newPlName(handles, name) {
      var n = String(name || '').trim();
      var base = function(h) { return String((h && h.path) || '').replace(/\|subsong:\d+$/i, '').split(/[\\\/]/).pop().replace(/\.[^.]+$/, ''); };
      if (!n || n === '媒体库') n = '曲目: ' + base(handles[0]) + (handles.length > 1 ? ' 等 ' + handles.length + ' 首' : '');
      else if (n === '搜索结果') { var q = ($('#searchInput') && $('#searchInput').value || '').trim(); n = q ? '搜索结果: ' + q : '搜索结果'; }
      n = n.replace(/\s+/g, ' ').slice(0, 80) || 'New playlist';
      try {
        var have = new Set(plListFrom(await invoke('playlist.getAll')).map(function(x) { return String(x.name == null ? '' : x.name); }));
        if (have.has(n)) { var k = 2; while (have.has(n + ' (' + k + ')')) k++; n = n + ' (' + k + ')'; }
      } catch (e) {}
      return n;
    },
    _sendHandlesToNewPlaylist(handles, name) {
      handles = cleanAddHandles(handles);
      if (!handles.length) return;
      var self = this;
      this._newPlName(handles, name).then(function(nm) { return invoke('playlist.create', { name: nm }); }).then(function(r) {
        var idx = r && (r.index != null ? r.index : r.playlist);
        if (idx == null) throw new Error('create');
        return invoke('playlist.addHandles', { playlist: idx, handles: plainH(handles) }).then(function(ar) {
          if (ar && ar.success === false) { invoke('playlist.remove', { playlist: idx }).catch(function() {}); throw new Error('add'); }
          self.curPl = idx; self._savePl();
          return invoke('playlist.setActive', { playlist: idx });
        }).then(function() {
          self._goToPlaylist();
          toast('已创建新播放列表', 'success');
          self._warnIfShort(self.curPl, handles); self._hintIfUnread(self.curPl);
        });
      }).catch(function() { toast('添加到播放列表失败', 'error'); });
    },
    _createSmartListFromHandles(handles, name) {
      if (!handles || !handles.length) return;
      var self = this;
      var q = handles.map(function(h) {
        var p = (h && h.path) ? String(h.path).replace(/\|subsong:\d+/i, '').replace(/"/g, '""') : '';
        return p ? ('%path% IS "' + p + '"') : '';
      }).filter(Boolean).join(' OR ');
      if (!q) return;
      var smartName = name || 'Smart Playlist';
      invoke('playlist.createAutoplaylist', { name: smartName, query: q }).then(function(r) {
        if (r && r.success && r.index != null) {
          self.curPl = r.index; self._savePl();
          return invoke('playlist.setActive', { playlist: r.index });
        }
      }).then(function() {
        self._goToPlaylist();
        toast(Tf('已创建智能列表「{0}」', smartName), 'success');
      }).catch(function() {});
    },
    _goToPlaylist(stay) {
      var self = this;
      this.refreshPlList().then(function() {
        self.refreshPl();
      }).catch(function() {});
      if (stay) return;
      const navBtn = document.querySelector('.nav-item[data-view="playlist"]');
      if (navBtn) navBtn.click();
    },
    _onSearchContextMenu(e) {
      var handles = [];
      var self = this;
      var checked = document.querySelectorAll('.search-result-item.selected');
      if (checked.length) {
        checked.forEach(function(el) {
          var h = trackToMenuHandle({ path: el.dataset.path || '', subsong: parseInt(el.dataset.subsong, 10) });
          if (h && h.path) handles.push(h);
        });
        if (handles.length) {
          // 有勾选时，“发送到/添加到/新建”只处理勾选的曲目（原先误用整个搜索查询，会把全部结果加进去）
          showCtxMenu(e, { mode: 'handles', handles, selfItems: this._buildSelfPlaylistItemsForHandles(handles, '搜索结果') });
        }
        return;
      }
      var q = this._searchQuery || '';
      if (!q) {
        document.querySelectorAll('.search-result-item').forEach(function(el) {
          var h = trackToMenuHandle({ path: el.dataset.path || '', subsong: parseInt(el.dataset.subsong, 10) });
          if (h && h.path) handles.push(h);
        });
        if (handles.length) showCtxMenu(e, { mode: 'handles', handles, selfItems: this._buildSelfPlaylistItemsForHandles(handles, '搜索结果') });
        return;
      }
      var st;
      this._materializeForMenu(q).then(function(s) {
        st = s;
        if (!st || st.tmpIdx < 0) return;
        showCtxMenu(e, {
          mode: 'selection',
          selfItems: self._buildSelfPlaylistItems(q, '搜索结果'),
          onClose: function() { self._cleanupMenu(st.tmpIdx, st.prevIdx); },
        });
      }).catch(function() {
        if (st) self._cleanupMenu(st.tmpIdx, st.prevIdx);
      });
    },
    _initCustomSelects() {
      document.querySelectorAll('select').forEach(function(sel) {
        if (sel.dataset.customSelect) return;
        sel.dataset.customSelect = '1';

        sel.style.cssText = 'opacity:0;pointer-events:none;width:0;height:0;padding:0;margin:0;border:none;overflow:hidden;';

        var wrap = document.createElement('span');
        wrap.className = 'custom-select-wrap';
        if (sel.nextSibling) sel.parentNode.insertBefore(wrap, sel.nextSibling);
        else sel.parentNode.appendChild(wrap);

        var trigger = document.createElement('div');
        trigger.className = 'custom-select-trigger';
        wrap.appendChild(trigger);

        var panel = document.createElement('div');
        panel.className = 'custom-select-panel';
        document.body.appendChild(panel);
        panel.style.left = '-9999px';

        function cleanLabel(txt) {
          return txt.replace(/[ ⚡🔒]+$/g, '');
        }
        function syncTrigger() {
          trigger.textContent = sel.options[sel.selectedIndex]
            ? cleanLabel(sel.options[sel.selectedIndex].textContent) : '';
        }

        var isPlaylistSel = sel.id === 'playlistSelect';
        var csFilterInput = null;
        function rebuildItems() {
          panel.innerHTML = '';
          csFilterInput = null;
          // 播放列表多（≥15 个）时，面板第一行加一个按列表名过滤的输入框（固定在顶部）
          if (isPlaylistSel && sel.options.length >= 15) {
            var fw = document.createElement('div');
            fw.className = 'cs-filter';
            fw.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS.search || '') + '</svg>';
            var fi = document.createElement('input');
            fi.type = 'text'; fi.autocomplete = 'off'; fi.spellcheck = false;
            fi.placeholder = T('查找列表...');
            fw.appendChild(fi);
            panel.appendChild(fw);
            csFilterInput = fi;
            var applyFilter = function() {
              var q = fi.value.trim().toLowerCase();
              panel.querySelectorAll('.custom-select-item').forEach(function(it) {
                var nm = it.querySelector('.cs-item-name');
                var hit = !q || (nm && nm.textContent.toLowerCase().indexOf(q) >= 0);
                it.style.display = hit ? '' : 'none';
              });
              if (panel._openUp) {            // 向上弹出时，高度变了要把顶边重新算
                var trr = trigger.getBoundingClientRect();
                panel.style.top = Math.max(0, trr.top - panel.getBoundingClientRect().height - 4) + 'px';
              }
            };
            fi.addEventListener('input', applyFilter);
            fi.addEventListener('keydown', function(e) {
              e.stopPropagation();
              if (e.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                var first = Array.from(panel.querySelectorAll('.custom-select-item')).find(function(it) { return it.style.display !== 'none' && !it.classList.contains('disabled'); });
                if (first) first.click();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                if (fi.value) { fi.value = ''; applyFilter(); } else closePanel();
              }
            });
            fi.addEventListener('keyup', function(e) { e.stopPropagation(); });
          }
          Array.from(sel.options).forEach(function(opt) {
            var item = document.createElement('div');
            item.className = 'custom-select-item';
            if (isPlaylistSel) item.classList.add('custom-select-pl');
            if (opt.selected) item.classList.add('selected');
            var isBuffer = opt.getAttribute('data-buffer') === '1';
            if (isBuffer) item.classList.add('disabled');
            if (isPlaylistSel) {
              var itemWrap = document.createElement('span');
              itemWrap.className = 'cs-item-name';
              itemWrap.textContent = cleanLabel(opt.textContent).replace(/^⚡\s*/, '');   // ⚡ 与锁都改成悬挂在名字左侧的标记，名字本身在所有行里对齐
              item.appendChild(itemWrap);
              var itemGuid = opt.getAttribute('data-guid') || '';
              var itemProt = !!itemGuid && !isBuffer && App._protGuids().has(itemGuid);
              // 标记（智能列表 ⚡、已保护 🔒）悬挂在名字左侧的留白里，不挤占名字的位置
              var marksHtml = '';
              if ((opt.textContent || '').indexOf('⚡') >= 0) marksHtml += '<span class="pl-mark">⚡</span>';
              if (itemProt) marksHtml += '<span class="pl-mark"><svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS.lock || '') + '</svg></span>';
              if (marksHtml) item.insertAdjacentHTML('afterbegin', '<span class="pl-marks' + ((marksHtml.match(/pl-mark"/g) || []).length > 1 ? ' two' : '') + '">' + marksHtml + '</span>');
              if (!isBuffer && !itemProt) {
                var itemDel = document.createElement('button');
                itemDel.className = 'pl-item-del';
                itemDel.type = 'button';
                itemDel.innerHTML = '×';
                itemDel.title = T('删除该列表');
                itemDel.addEventListener('click', function(e) {
                  e.stopPropagation();
                  App._deletePlaylistByIndex(parseInt(opt.value, 10), function(removed) {
                    if (removed) { closePanel(); }
                  });
                });
                item.appendChild(itemDel);
              }
            } else {
              item.textContent = cleanLabel(opt.textContent);
            }
            if (!isBuffer) {
              item.addEventListener('click', function(e) {
                e.stopPropagation();
                sel.selectedIndex = opt.index;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
                closePanel();
                syncTrigger();
              });
            } else {
              item.title = T('流媒体缓冲列表（jitQueue 内部管理，不可切换）');
            }
            panel.appendChild(item);
          });
        }

        function closePanel() {
          panel.classList.remove('open');
          panel.style.display = 'none';
        }

        function openPanel() {
          rebuildItems();
          if (sel.disabled) return;
          var tr = trigger.getBoundingClientRect();
          panel.style.display = 'block';
          panel.style.left = tr.left + 'px';
          panel.style.top = (tr.bottom + 4) + 'px';
          panel.style.right = 'auto';
          panel.style.bottom = 'auto';
          panel.style.minWidth = Math.max(tr.width, 100) + 'px';
          panel.style.maxWidth = '';
          panel.style.maxHeight = '';
          panel.style.overflowY = '';
          panel._openUp = false;
          requestAnimationFrame(function() {
            if (csFilterInput) csFilterInput.focus();
            var pr = panel.getBoundingClientRect();
            if (pr.right > window.innerWidth) {
              panel.style.left = (window.innerWidth - pr.width - 8) + 'px';
              pr = panel.getBoundingClientRect();
            }
            var belowTop = tr.bottom + 4;
            var belowBottom = belowTop + pr.height;
            if (belowBottom > window.innerHeight) {
              var upTop = tr.top - pr.height - 4;
              if (upTop >= 0) {
                panel._openUp = true;
                panel.style.top = upTop + 'px';
                panel.style.maxHeight = '';
                panel.style.overflowY = '';
              } else {
                panel.style.top = belowTop + 'px';
                panel.style.maxHeight = (window.innerHeight - belowTop - 8) + 'px';
                panel.style.overflowY = 'auto';
              }
            } else {
              panel.style.maxHeight = '';
              panel.style.overflowY = '';
            }
          });
          panel.classList.add('open');
          var closeHandler;
          closeHandler = function(ce) {
            if (!panel.contains(ce.target) && !wrap.contains(ce.target) && ce.target !== sel) {
              closePanel();
              document.removeEventListener('mousedown', closeHandler, true);
            }
          };
          setTimeout(function() { document.addEventListener('mousedown', closeHandler, true); }, 0);
        }

        trigger.addEventListener('click', function(e) {
          e.stopPropagation();
          document.querySelectorAll('.custom-select-panel.open').forEach(function(p) {
            if (p !== panel) { p.classList.remove('open'); p.style.display = 'none'; }
          });
          if (panel.classList.contains('open')) closePanel();
          else openPanel();
        });

        sel.addEventListener('change', syncTrigger);
        syncTrigger();

        var mo = new MutationObserver(syncTrigger);
        mo.observe(sel, { childList: true, subtree: true });
      });
    },
    _initTray() {
      var useTray = localStorage.getItem('fb2k_use_tray') === 'true';
      var chk = $('#chkUseTray');
      if (chk) chk.checked = useTray;
      this._applyTray(useTray);
    },
    _applyTray(enabled) {
      localStorage.setItem('fb2k_use_tray', enabled ? 'true' : 'false');
      var chk = $('#chkUseTray');
      if (chk) chk.checked = !!enabled;

      if (this._trayUnsub) { this._trayUnsub(); this._trayUnsub = null; }
      if (this._trayClickUnsub) { this._trayClickUnsub(); this._trayClickUnsub = null; }

      if (!enabled) {
        invoke('tray.setCloseToTray', { enabled: false }).catch(function() {});
        invoke('tray.setMinimizeToTray', { enabled: false }).catch(function() {});
        invoke('tray.destroy').catch(function() {});
        return;
      }

      var self = this;
      invoke('tray.create', { tooltip: 'foobar2000' }).catch(function() {});
      invoke('tray.setCloseToTray', { enabled: false }).catch(function() {});
      invoke('tray.setMinimizeToTray', { enabled: false }).catch(function() {});

      this._updateTrayMenu();

      this._trayUnsub = onEvent('tray:menuItemClicked', function(d) {
        var id = d && d.id;
        if (id === 'tray_show') {
          invoke('window.restore').catch(function() {}).then(function() { invoke('window.focus').catch(function() {}); });
        } else if (id === 'tray_exit') {
          invoke('discovery.executeMainMenuCommand', { guid: '{6D38C73A-15D8-472C-8E68-6F946B82ECB4}' }).catch(function() {});
        }
      });

      this._trayClickUnsub = onEvent('tray:click', function(d) {
        // 左键（不同版本的插件可能给 0、'left' 或不带 button 字段）
        var b = d && d.button;
        if (b !== undefined && b !== null && b !== 0 && b !== 'left') return;
        // 已最小化就还原，否则最小化
        var focusOnly = function() { invoke('window.focus').catch(function() {}); };
        var isMin = function(r) { return !!(r && (r.minimized === true || r.isMinimized === true)); };
        invoke('window.isMinimized').then(function(r) {
          if (isMin(r)) {
            invoke('window.restore').then(focusOnly).catch(function() { console.warn('[tray] window.restore failed'); focusOnly(); });
          } else {
            invoke('window.minimize').catch(function() { console.warn('[tray] window.minimize failed'); });
          }
        }).catch(function(err) { console.warn('[tray] window.isMinimized failed', err); focusOnly(); });
      });

      // 悬停提示：未播放 → foobar2000；播放 / 暂停 → 曲目标题，没有标题就用文件名
      var tipSoon = function() {
        clearTimeout(self._trayTipT);
        self._trayTipT = setTimeout(function() { self._updateTrayTip(); }, 200);
      };
      onEvent('playback:trackChanged', tipSoon);
      onEvent('playback:stateChanged', tipSoon);
      onEvent('playback:stopped', tipSoon);
      tipSoon();
    },
    // 托盘右键菜单的配色取自当前主题，主题 / 亮度变了要重画；等样式变量落定后再读（防抖），否则读到的是上一套
    _scheduleTrayMenu() {
      if (localStorage.getItem('fb2k_use_tray') !== 'true') return;
      var self = this;
      clearTimeout(this._trayMenuT);
      this._trayMenuT = setTimeout(function() { self._updateTrayMenu(); }, 250);
    },
    async _updateTrayTip() {
      if (localStorage.getItem('fb2k_use_tray') !== 'true') return;
      var tip = 'foobar2000';
      try {
        var st = this._pbState;
        if (!st) { var s = await invoke('playback.getState'); st = s && s.state; }
        if (st === 'playing' || st === 'paused') {
          var tr = this.curTrack;
          if (!tr || !(tr.title || tr.path || tr.absolutePath)) tr = trackFromRes(await invoke('playback.getCurrentTrack'));
          if (tr) {
            var title = String(tr.title || '').trim();
            if (!title) {
              var p = String(tr.path || tr.absolutePath || '').replace(/\|subsong:\d+$/i, '').split(/[\\/]/).pop();
              try { p = decodeURIComponent(p); } catch (e) {}
              title = p.replace(/\.[^.]{1,5}$/, '');
            }
            if (title) tip = title;
          }
        }
      } catch (e) {}
      invoke('tray.setTooltip', { tooltip: tip }).catch(function() {});
    },
    _updateTrayMenu() {
      var cs = getComputedStyle(document.documentElement);
      var themeName = document.documentElement.getAttribute('data-theme') || 'dark';
      var isLight = this._isLightTheme(themeName);
      var bgCardC = (cs.getPropertyValue('--bg-card-c').trim() || '30 42 74').split(' ');
      var hovC = (cs.getPropertyValue('--bg-hover-c').trim() || '37 58 94').split(' ');
      var menuA = parseFloat(cs.getPropertyValue('--menu-bg-alpha'));
      if (!(menuA > 0 && menuA <= 1)) menuA = 0.92;   // 与主题自己的右键菜单 / 主菜单同一个透明度
      var bg = 'rgba(' + bgCardC[0] + ',' + bgCardC[1] + ',' + bgCardC[2] + ',' + menuA + ')';
      var hover = 'rgba(' + hovC[0] + ',' + hovC[1] + ',' + hovC[2] + ',' + (isLight ? 0.15 : 0.22) + ')';
      var sep = 'rgba(' + hovC[0] + ',' + hovC[1] + ',' + hovC[2] + ',' + (isLight ? 0.28 : 0.35) + ')';
      var txt = cs.getPropertyValue('--text-primary').trim() || (isLight ? '#1c1c1e' : '#e8eaf2');
      var txt2 = txt;
      var border = cs.getPropertyValue('--border-color').trim() || 'rgba(255,255,255,0.08)';

      invoke('tray.setContextMenu', {
        items: [
          { id: 'tray_stop', label: T('停播'),       playbackAction: 'stop' },
          { id: 'tray_prev', label: T('上一首'),     playbackAction: 'previous' },
          { id: 'tray_next', label: T('下一首'),     playbackAction: 'next' },
          { id: 'tray_play', label: T('播放 / 暂停'), playbackAction: 'play-pause' },
          { type: 'separator' },
          { id: 'tray_show', label: T('返回主界面') },
          { id: 'tray_exit', label: T('退出') },
        ],
        config: {
          showPlaybackControls: false,
          showSystemItems: false,
          render: 'webview',
          backdropDarkMode: !isLight,
          cssReplace: true,
          css: [
            '.fb-menu{font-family:inherit;color:' + txt2 + ';background:' + bg + ';border:1px solid ' + border + ';border-radius:10px;box-shadow:0 8px 32px rgba(0,0,0,0.4);padding:6px;min-width:220px;font-size:13px;}',
            '.fb-item{display:flex;align-items:center;gap:8px;height:30px;line-height:30px;padding:0 12px;box-sizing:border-box;white-space:nowrap;color:' + txt + ';border-radius:6px;cursor:pointer;}',
            '.fb-item:hover,.fb-item.active{background:' + hover + ';color:' + txt + ';}',
            '.fb-menu,.fb-menu *{outline:none !important;}',
            '.fb-item:focus,.fb-item:focus-visible{outline:none;box-shadow:none;}',
            '.fb-sep{height:1px;margin:4px 8px;background:' + sep + ';}',
          ].join(' '),
        }
      }).catch(function() {});
    },
  };

  document.addEventListener('DOMContentLoaded', () => {
    Promise.resolve(App.init()).then(function() {
      try { App._applyStartView(); } catch (e) {}
    });
  });

  window.invoke = invoke;
  window.onEvent = onEvent;
  window.applyDiscArcText = applyDiscArcText;
  window.removeDiscArcText = removeDiscArcText;
  window.fpActivateView = function(id) { App._activateView(id); };
  window.fpInitCustomSelects = function() { App._initCustomSelects(); };
  // 与控制栏频谱同一套色相的起点和跨度（歌词栏取色用），只读
  window.FPSpectrumHue = function() {
    var info = App._spectrumColorInfo();
    var custom = App.spectrumColorSource === 'custom';
    return {
      // 跟随主题色时只取频谱 135° 色带中间靠近主题色的 90°（舍去两端）
      start: custom ? (App.spectrumBaseHue || 0) : (((info.hue - 45) % 360) + 360) % 360,
      span: custom ? 360 : 90,
      neutral: !!info.neutral
    };
  };
  window.FPCurArtGet = function(type, trackPath) {
    try {
      var p = String(trackPath || '');
      if (p) App._curArtKey = p.split('|')[0];
      return App._getCurArtCached(type);
    } catch (e) {
      try { return fb.artwork.getCurrent(type); } catch (e2) { return Promise.resolve(null); }
    }
  };

  window.fpReadSidecarLrc = async function(invokeFn) {
    try {
      var fn = typeof invokeFn === 'function' ? invokeFn : invoke;
      var cur = trackFromRes(await fn('playback.getCurrentTrack', {}));
      if (!cur || !cur.path) return null;
      var rawPath = String(cur.path || '').replace(/^file:\/{1,3}/i, '');
      var basePath = rawPath.replace(/\|.*$/, '');
      var isCue = /\.cue$/i.test(basePath) || /subsong:/i.test(rawPath) || (cur.subsong != null && cur.subsong > 0);
      var absBase = String(cur.absolutePath || basePath).replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, '');
      var dir = absBase.replace(/[\\/][^\\/]+$/, '');
      var lrcPath = null;
      if (isCue) {
        var tn = '';
        if (cur.subsong != null) tn = String(cur.subsong);
        if (!tn) {
          var sm = /subsong:(\d+)/i.exec(rawPath);
          if (sm) tn = sm[1];
        }
        var title = String(cur.title || '').trim();
        if (tn && title) lrcPath = dir + '\\' + tn.padStart(2, '0') + '. ' + title + '.lrc';
      } else {
        lrcPath = absBase.replace(/\.[^.]+$/, '.lrc');
      }
      if (!lrcPath) return null;
      var ex = await fn('file.exists', { path: lrcPath });
      if (!ex || !ex.exists) return null;
      var res = await fn('file.read', { path: lrcPath });
      if (!res || !res.content || !res.content.length) return null;
      return { content: res.content, path: lrcPath };
    } catch (e) { return null; }
  };

  window.FP_LYRIC_RETRY_DELAYS = [3000, 6000, 10000, 15000, 20000, 30000, 45000, 60000];

  document.addEventListener('dragover', function(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  document.addEventListener('drop', function(e) { e.preventDefault(); });

  var _plDragCounter = 0;
  var _plView = document.getElementById('view-playlist');
  var _plContainer = document.getElementById('playlistContainer');
  if (_plView) {
    _plView.addEventListener('dragenter', function(e) { e.preventDefault(); _plDragCounter++; _plView.classList.add('drag-over'); });
    _plView.addEventListener('dragleave', function(e) {
      e.preventDefault(); _plDragCounter--;
      if (_plDragCounter <= 0) { _plDragCounter = 0; _plView.classList.remove('drag-over'); }
    });
    _plView.addEventListener('dragover', function(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    _plView.addEventListener('drop', async function(e) {
      e.preventDefault();
      _plDragCounter = 0;
      _plView.classList.remove('drag-over');
      try {
        if (typeof fb.dnd?.getPathsAsync !== 'function') {
          toast('插件版本过低，不支持拖放', 'error');
          return;
        }
        var result = await fb.dnd.getPathsAsync();
        var paths = result?.paths;
        if (!paths || !paths.length) { toast('未获取到文件路径', 'warning'); return; }
        var added = await App._plAddPathsSmart(paths, App.curPl);
        App._activateView('playlist');
        if (added < 0) return;
        App.refreshPl();
        if (added === 0) {
          if (App._plAddErr === 'PERMISSION_DENIED') toast('插件的路径安全策略拒绝了这个位置（系统盘上不在白名单内）。把文件放到媒体库文件夹或其他盘符下再拖入', 'warning');
          else toast(App._plAddErr ? Tf('添加失败: {0}', App._plAddErrMsg || App._plAddErr) : Tf('没有添加成功：拖入的 {0} 个文件无法读取或格式不受支持', paths.length), 'warning');
        }
        else toast(Tf('已添加 {0} 首', added), 'success');
      } catch (err) {
        var dt = e.dataTransfer;
        if (dt && dt.files && dt.files.length) {
          var filePaths = [];
          for (var i = 0; i < dt.files.length; i++) {
            var f = dt.files[i];
            if (f.path) filePaths.push(f.path);
          }
          if (filePaths.length) {
            try {
              var rr2 = await invoke('playlist.addPaths', { paths: filePaths, playlist: App.curPl })
                .catch(function(e) { return { success: false, code: (e && e.code) || '', error: (e && e.message) || String(e) }; });
              if (rr2 && rr2.success === false) {
                if (rr2.code === 'LOCKED' || /lock/i.test(String(rr2.error || ''))) toast('智能列表锁定，无法添加', 'error');
                else toast(Tf('添加失败: {0}', rr2.error || T('未知错误')), 'error');
                return;
              }
              App.refreshPl();
              toast(Tf('已添加 {0} 首 (回退路径)', filePaths.length), 'success');
            } catch (e2) { toast(Tf('添加失败: {0}', e2.message || e2), 'error'); }
          } else {
            toast('无法获取文件路径，请升级插件到 v1.12.0', 'error');
          }
        } else {
          toast(Tf('拖放失败: {0}', err.message || err), 'error');
        }
      }
    });
  }
})();
