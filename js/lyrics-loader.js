/**
 * lyrics-loader.js — 统一歌词加载模块
 */

(function () {
  'use strict';

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }

  var RETRY_DELAYS = [3000, 6000, 10000, 15000, 20000, 30000, 45000, 60000];

  var _autoFetchedKeys = new Set();

  var SKIP_KEYWORDS = ['纯音乐', '古典', '相声', '小品', '评书', 'instrumental', 'karaoke', 'backing track'];

  function hasLrcTimestamps(text) {
    if (!text) return false;
    return /\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text);
  }

  var CREDIT_LINE_RE = /^(作词|作詞|作曲|作词者|作詞者|作曲者|製作人|制作人|词曲|詞曲|词|詞|曲|编曲|編曲|编|編|制作|製作|监制|監製|出品人|出品|发行|發行|统筹|統籌|企划|企劃|企画|混音|录音师|錄音師|录音|錄音|母带|母帶|和声|和聲|合声|吉他|贝斯|贝司|钢琴|鋼琴|鼓|弦乐|弦樂|口琴|小提琴|大提琴|经纪人|經紀|艺人统筹|協力|协力|鸣谢|鳴謝|封面设计|插画|插畫|OP|SP)\s*[:：]/i;
  function isCreditOnlyLyric(lrc) {
    if (typeof window.autoLyricsIsCreditOnly === 'function') {
      try { return window.autoLyricsIsCreditOnly(lrc); } catch (e) {  }
    }
    if (!lrc) return true;
    var lines = String(lrc).split(/\r?\n/);
    var real = 0;
    for (var i = 0; i < lines.length; i++) {
      var text = lines[i].replace(/\[[^\]]*\]/g, '').trim();
      if (!text) continue;
      if (CREDIT_LINE_RE.test(text)) continue;
      real++;
    }
    return real === 0;
  }

  function isCueTrack(trackInfo) {
    if (!trackInfo || !trackInfo.path) return false;
    var raw = String(trackInfo.path || '').replace(/^file:\/{1,3}/i, '');
    var base = raw.replace(/\|.*$/, '');
    return /\.cue$/i.test(base) || /subsong:/i.test(raw) || (trackInfo.subsong != null && trackInfo.subsong > 0);
  }

  function _safeLrcName(name) {
    var s = String(name == null ? '' : name);
    s = s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    s = s.replace(/\s+$/, '').replace(/\.+$/, '').trim();
    return s || 'lyrics';
  }

  // 配置文件夹（lyrics）里集中存放下载歌词的文件名：专辑 - 艺术家 - 轨号 - 标题（不含扩展名）。
  // 读（这里）和写（auto-lyrics.js）都用这一个函数，规则只此一处：字段缺失用固定占位字，每个字段截到固定长度
  function centralLyricName(t) {
    t = t || {};
    var cut = function(v, n) { v = String(v == null ? '' : v).trim(); return v.length > n ? v.slice(0, n).trim() : v; };
    var n = parseInt(t.trackNumber, 10);
    if (isNaN(n) || n <= 0) n = parseInt(t.subsong, 10);
    if (isNaN(n) || n < 0) n = 0;
    return _safeLrcName([
      cut(t.album, 40) || '未知专辑',
      cut(t.artist, 40) || '未知艺术家',
      String(n).padStart(2, '0'),
      cut(t.title, 60) || '未知标题'
    ].join(' - '));
  }

  function unwrapTrack(r) {
    if (!r) return null;
    if (r.track !== undefined) return r.track || null;
    return (r.path || r.handle || r.absolutePath || r.title) ? r : null;
  }

  function isIsoTrack(trackInfo) {
    if (!trackInfo) return false;
    var raw = String(trackInfo.handle || trackInfo.absolutePath || trackInfo.path || trackInfo.fullPath || '').replace(/^file:\/{1,3}/i, '');
    return /\.iso(\||$)/i.test(raw);
  }

  function decodeXmlEntities(str) {
    return String(str || '')
      .replace(/&#10;/g, '\n')
      .replace(/&#13;/g, '\r')
      .replace(/&#9;/g, '\t')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");
  }

  function makeResult(lrcText, source, trackLength) {
    return applyWordLyric({
      lrcText: lrcText,
      source: source,
      synced: hasLrcTimestamps(lrcText),
      trackLength: trackLength || 0
    });
  }

  function applyWordLyric(res) {
    try {
      var K = window.FPKaraoke;
      if (!res || !res.lrcText || !K || !K.toPlainLrc) return res;
      var plain = K.toPlainLrc(res.lrcText);
      if (!plain) return res;
      res.wordText = res.lrcText;
      res.lrcText = plain;
      res.synced = true;
      res.wordLyric = true;
    } catch (e) {  }
    return res;
  }

  async function getViaLyricsApi(invoke) {
    var attempts = [
      { format: 'lrc', source: 'embedded', type: 'synced', label: '内嵌标签(同步)' },
      { format: 'lrc', source: 'embedded', label: '内嵌标签' }
    ];   // 外置文件由 getSidecarLrc / getCueSidecarLrc 自己找（扩展名更全、认 CUE 单轨），这里只取宿主才读得到的内嵌歌词
    for (var i = 0; i < attempts.length; i++) {
      var a = attempts[i];
      try {
        var params = { format: a.format, source: a.source };
        if (a.type) params.type = a.type;
        var r = await invoke('lyrics.get', params);

        if (r && (r.lyrics || r.text)) {
          var txt = r.lyrics || r.text;
          if (typeof txt === 'string' && txt.trim()) {
            if (isCreditOnlyLyric(txt)) {
              continue;
            }
            var synced = (r.synced === true || r.synced === 'true') || hasLrcTimestamps(txt);

            return applyWordLyric({
              lrcText: txt,
              source: a.label,
              synced: synced,
              trackLength: (r && r.length) || 0
            });
          }
        }
      } catch (e) {  }
    }
    return null;
  }

  async function getSacdXml(invoke) {
    try {
      var track = unwrapTrack(await invoke('playback.getCurrentTrack'));
      if (!track || !track.path) return null;

      var absPath = String(track.absolutePath || track.path);
      if (/^file-relative:\/\//i.test(absPath)) {
        try {
          var c2 = unwrapTrack(await invoke('playback.getCurrentTrack'));
          if (c2 && c2.absolutePath) absPath = c2.absolutePath;
        } catch (e) { }
      }
      var basePath = absPath.replace(/^file:\/{1,3}/i, '').replace(/^file-relative:\/\//i, '').replace(/\|.*$/, '');
      var xmlPath = basePath.replace(/\.[^.]+$/, '') + '.xml';

      var exist = await invoke('file.exists', { path: xmlPath }).catch(function () { return null; });
      if (!exist || !exist.exists) return null;

      var xmlRes = await invoke('file.read', { path: xmlPath }).catch(function () { return null; });
      if (!xmlRes || !xmlRes.content) return null;

      var doc = new DOMParser().parseFromString(xmlRes.content, 'text/xml');
      var parseErr = doc.querySelector('parsererror');
      if (parseErr) return null;

      var _rootEl = doc.documentElement;
      var isGenerated = !!(_rootEl && _rootEl.getAttribute && _rootEl.getAttribute('generated') === 'fprism-wui')
        || !!(_rootEl && String(_rootEl.nodeName).toLowerCase() === 'sacd' && !doc.querySelector('store'));

      var trackNum = '';
      try {
        var tn = await invoke('titleformat.eval', { pattern: '%tracknumber%', path: track.path });
        if (tn && tn.result) trackNum = String(tn.result).trim();
      } catch (e) { }

      var normText = function (s) { return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase(); };
      var normTrackNum = function (s) { return String(s || '').trim().replace(/^0+(?=\d)/, ''); };
      var metaVal = function (metaEl) {
        if (!metaEl) return '';
        return metaEl.getAttribute('value') || metaEl.getAttribute('content') || metaEl.textContent || '';
      };

      var subSong = -1;
      var subMatch = /subsong:(\d+)/i.exec(String(track.path) || '');
      if (subMatch) subSong = parseInt(subMatch[1], 10);

      var numRefs = [];
      if (subSong >= 0) numRefs.push(String(subSong));
      ['tracknumber', 'trackNumber', 'track_index', 'trackIndex', 'subsong', 'subsongIndex', 'track', 'index'].forEach(function (k) {
        if (track && track[k] != null && String(track[k]).trim() !== '') {
          numRefs.push(String(track[k]).trim());
        }
      });
      if (trackNum) {
        var tr = String(trackNum).trim();
        if (tr !== '' && tr !== '?') numRefs.push(tr);
      }

      var tTitle = normText(track.title);
      var tArtist = normText(track.artist);
      var trackEls = doc.querySelectorAll('track');
      var candidates = [];
      for (var i = 0; i < trackEls.length; i++) {
        var el = trackEls[i];
        var lyricsMeta = el.querySelector('meta[name="LYRICS"]');
        if (!lyricsMeta) continue;
        var lyric = decodeXmlEntities(metaVal(lyricsMeta)).trim();
        if (!lyric || isCreditOnlyLyric(lyric)) continue;
        candidates.push({
          id: (el.getAttribute && el.getAttribute('id')) || '',
          tn: normTrackNum(metaVal(el.querySelector('meta[name="TRACKNUMBER"]'))),
          title: normText(decodeXmlEntities(metaVal(el.querySelector('meta[name="TITLE"]')))),
          artist: normText(decodeXmlEntities(metaVal(el.querySelector('meta[name="ARTIST"]')))),
          lyric: lyric
        });
      }

      if (isGenerated) {
        var subRefs = [];
        if (subSong >= 0) subRefs.push(String(subSong));
        if (track && track.subsong != null && String(track.subsong).trim() !== '') subRefs.push(String(track.subsong).trim());
        for (var gi = 0; gi < candidates.length; gi++) {
          var cg = candidates[gi];
          for (var gj = 0; gj < subRefs.length; gj++) {
            if (cg.id && String(cg.id).trim() === subRefs[gj]) return makeResult(cg.lyric, 'SACD XML', 0);
          }
        }
        return null;
      }

      for (var j = 0; j < candidates.length; j++) {
        var c = candidates[j];
        for (var m = 0; m < numRefs.length; m++) {
          var ref = numRefs[m];
          if (c.id && ref === String(c.id).trim()) return makeResult(c.lyric, 'SACD XML', 0);
          if (c.tn && ref === c.tn) return makeResult(c.lyric, 'SACD XML', 0);
        }
        if (tTitle && c.title && tArtist && c.artist && c.title === tTitle && c.artist === tArtist) return makeResult(c.lyric, 'SACD XML', 0);
        if (tTitle && c.title && c.title === tTitle) return makeResult(c.lyric, 'SACD XML', 0);
        if (tTitle && c.title && tTitle.length >= 3 && (c.title.indexOf(tTitle) >= 0 || tTitle.indexOf(c.title) >= 0)) return makeResult(c.lyric, 'SACD XML', 0);
      }
      if (subSong >= 0) {
        var cur = String(subSong);
        var low = String(subSong - 1);
        var high = String(subSong + 1);
        for (var k = 0; k < candidates.length; k++) {
          var ck = candidates[k];
          if ((ck.id && (ck.id === cur || ck.id === low || ck.id === high)) || (ck.tn && (ck.tn === cur || ck.tn === low || ck.tn === high))) return makeResult(ck.lyric, 'SACD XML', 0);
        }
      }
      return null;
    } catch (e) { return null; }
  }

  var _profileLyricsDir = null;
  function getProfileLyricsDir(invoke) {
    if (_profileLyricsDir !== null) return Promise.resolve(_profileLyricsDir);
    return invoke('misc.getProfilePath', {}).then(function (r) {
      var p = (r && (r.path || r.value || r.profilePath)) || '';
      _profileLyricsDir = String(p).replace(/[\\\/]+$/, '') + '\\lyrics';
      return _profileLyricsDir;
    }).catch(function () { _profileLyricsDir = ''; return ''; });
  }

  async function readLrcFile(invoke, lrcPath) {
    try {
      var res = await invoke('file.read', { path: lrcPath, encoding: 'binary' }).catch(function () { return null; });
      if (!res || !res.content || !res.content.length) return null;
      var bytes = null;
      try {
        var binary = atob(res.content);
        bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      } catch (e) { return null; }
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (e) {
        try { return new TextDecoder('gbk').decode(bytes); } catch (e2) { return null; }
      }
    } catch (e) { return null; }
  }

  async function readSidecarText(invoke, primaryPath) {
    var ex = await invoke('file.exists', { path: primaryPath }).catch(function () { return null; });
    if (ex && ex.exists) {
      var text = await readLrcFile(invoke, primaryPath);
      if (text && text.trim()) return text;
    }
    return null;
  }

  // 配置文件夹里按“专辑 - 艺术家 - 轨号 - 标题”找下载来的歌词
  async function readCentralLrc(invoke, trackInfo) {
    try {
      var pDir = await getProfileLyricsDir(invoke);
      if (!pDir || !trackInfo) return null;
      var p = pDir + '\\' + centralLyricName(trackInfo) + '.lrc';
      var t = await readSidecarText(invoke, p);
      return (t && t.trim() && !isCreditOnlyLyric(t)) ? makeResult(t, '外置文件', 0) : null;
    } catch (e) { return null; }
  }

  var SIDECAR_EXTS = ['.lrc', '.yrc', '.qrc', '.krc', '.txt'];

  async function readSidecarAnyExt(invoke, basePath) {
    for (var i = 0; i < SIDECAR_EXTS.length; i++) {
      var p = basePath + SIDECAR_EXTS[i];
      var t = await readSidecarText(invoke, p);
      if (t && t.trim()) return { path: p, text: t };
    }
    return null;
  }

  var _resultCache = new Map();
  var RESULT_TTL = 10 * 60 * 1000;
  function cacheResult(key, result) {
    _resultCache.set(key, { result: result, expireAt: Date.now() + RESULT_TTL });
  }

  async function getSidecarLrc(invoke) {
    try {
      var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (!cur) return null;

      var absPath = String(cur.absolutePath || cur.path || '');
      absPath = absPath.replace(/^file:\/{1,3}/i, '').replace(/^file-relative:\/\//i, '').replace(/\|.*$/, '');
      absPath = absPath.replace(/^file:/i, '');

      var base = absPath.replace(/\.[^.\\/]+$/, '');
      var found = await readSidecarAnyExt(invoke, base);
      if (found && !isCreditOnlyLyric(found.text)) return makeResult(found.text, '外置文件', 0);
      return await readCentralLrc(invoke, cur);       // 音轨目录里没有，再找配置文件夹里下载来的
    } catch (e) {
      return null;
    }
  }

  async function getCueSidecarLrc(invoke, trackInfo) {
    try {
      if (!trackInfo || !trackInfo.path) return null;
      var rawPath = String(trackInfo.path || '').replace(/^file:\/{1,3}/i, '');
      var basePath = rawPath.replace(/\|.*$/, '');
      var absBase = String(trackInfo.absolutePath || basePath).replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, '');
      var dir = absBase.replace(/[\\/][^\\/]+$/, '');

      var tn = '';
      if (trackInfo.subsong != null) tn = String(trackInfo.subsong);
      if (!tn) {
        var sm = /subsong:(\d+)/i.exec(rawPath);
        if (sm) tn = sm[1];
      }
      var title = String(trackInfo.title || '').trim();
      var sharedBase = absBase.replace(/\.[^.]+$/, '');

      var cueBases = [];
      // 整轨 + CUE：每个音轨取标题当歌词文件名（标题.lrc）；旧的“轨号. 标题.lrc”仍作为备选
      if (title) cueBases.push(dir + '\\' + _safeLrcName(title));
      if (tn && title) cueBases.push(dir + '\\' + _safeLrcName(tn.padStart(2, '0') + '. ' + title));
      else if (sharedBase) cueBases.push(sharedBase);

      for (var bi = 0; bi < cueBases.length; bi++) {
        if (!cueBases[bi]) continue;
        var found = await readSidecarAnyExt(invoke, cueBases[bi]);
        if (found && !isCreditOnlyLyric(found.text)) return makeResult(found.text, '外置文件', 0);
      }
      return await readCentralLrc(invoke, trackInfo);   // 音轨目录里没有，再找配置文件夹里下载来的
    } catch (e) { return null; }
  }

  function buildTrackKey(trackInfo) {
    var key = String(trackInfo.handle || trackInfo.fullPath || trackInfo.absolutePath || trackInfo.path || '').trim();
    if (!/subsong:/i.test(key)) {
      var sub = trackInfo.subsong;
      if (sub == null) {
        var km = /subsong:(\d+)/i.exec(String(trackInfo.handle || trackInfo.fullPath || trackInfo.id || ''));
        if (km) sub = km[1];
      }
      if (sub != null && sub !== '') key += '|sub:' + sub;
    }
    return key;
  }

  var _failCache = new Map();
  var FAIL_TTL = 5 * 60 * 1000;
  var _inFlightFetch = new Map();

  async function tryAutoFetch(invoke) {
    try {
      if (typeof window.autoFetchLyrics !== 'function') return null;

      var track = null;
      try {
        track = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      } catch (e) { }
      if (!track || !track.path) return null;
      if (await isBlocked(invoke, track)) return null;      // 用户选了“不再自动下载这首”

      var key = buildTrackKey(track);

      if (_autoFetchedKeys.has(key)) return null;
      var failExp = _failCache.get(key);
      if (failExp && failExp > Date.now()) return null;

      if (_inFlightFetch.has(key)) {
        return await _inFlightFetch.get(key);
      }
      var p = _doAutoFetch(invoke, track, key);
      _inFlightFetch.set(key, p);
      try {
        return await p;
      } finally {
        _inFlightFetch.delete(key);
      }
    } catch (e) {
      return null;
    }
  }

  async function _doAutoFetch(invoke, track, key) {
    try {
      if (!track.title || !String(track.title).trim()) {
        return null;
      }

      var localOk = await getCueSidecarLrc(invoke, track);
      if (localOk) {
        _autoFetchedKeys.add(key);
        cacheResult(key, localOk);
        return localOk;
      }

      var path = track.path || '';
      var title = track.title || '';
      var fileName = path.split(/[\\/]/).pop() || '';
      var genre = '';
      try {
        var gr = await invoke('titleformat.eval', { path: path, pattern: '%genre%' });
        if (gr && gr.result) genre = String(gr.result);
      } catch (e) { }
      var checkText = (fileName + ' ' + title + ' ' + path + ' ' + genre).toLowerCase();
      var shouldSkip = SKIP_KEYWORDS.some(function (kw) { return checkText.indexOf(kw.toLowerCase()) >= 0; });
      if (shouldSkip) {
        _autoFetchedKeys.add(key);
        return null;
      }

      var trackArg = {
        path: track.path,
        handle: track.handle,
        fullPath: track.fullPath || track.handle,
        absolutePath: track.absolutePath,
        id: track.id,
        subsong: track.subsong,
        title: track.title || '',
        artist: track.artist || '',
        album: track.album || '',
        trackNumber: track.trackNumber,
        duration: (typeof track.length === 'number' && track.length > 0) ? track.length
          : (typeof track.duration === 'number' ? track.duration : 0)
      };

      var result = await window.autoFetchLyrics(trackArg, invoke);
      if (result && result.success && result.lyrics) {
        _autoFetchedKeys.add(key);
        var made = makeResult(result.lyrics, result.sourceLabel || T('在线搜索'), 0);
        cacheResult(key, made);

        return made;
      }
      _failCache.set(key, Date.now() + FAIL_TTL);
      return null;
    } catch (e) {
      return null;
    }
  }

  function clearAutoFetchCache() {
    _failCache.clear();
  }

  // “不再自动下载”名单：配置文件夹 lyrics 里的 _nolyric.txt，每行一首（命名同 centralLyricName）。启动后第一次用到时读入内存
  var _blocked = null;
  async function blockFile(invoke) {
    var d = await getProfileLyricsDir(invoke);
    return d ? d + '\\_nolyric.txt' : '';
  }
  async function loadBlocked(invoke) {
    if (_blocked) return _blocked;
    var set = new Set();
    try {
      var f = await blockFile(invoke);
      var t = f ? await readSidecarText(invoke, f) : null;
      if (t) t.split(/\r?\n/).forEach(function (l) { l = l.trim(); if (l) set.add(l); });
    } catch (e) { }
    _blocked = set;
    return set;
  }
  async function isBlocked(invoke, cur) {
    try { return !!cur && (await loadBlocked(invoke)).has(centralLyricName(cur)); } catch (e) { return false; }
  }
  async function setBlocked(invoke, cur, on) {
    try {
      var set = await loadBlocked(invoke), name = centralLyricName(cur);
      if (set.has(name) === !!on) return true;
      if (on) set.add(name); else set.delete(name);
      var f = await blockFile(invoke), d = await getProfileLyricsDir(invoke);
      if (!f) return false;
      await invoke('file.mkdir', { path: d }).catch(function () { return null; });
      var w = await invoke('file.write', { path: f, content: Array.from(set).join('\r\n') }).catch(function () { return null; });
      return !!(w && (w.success || w.ok));
    } catch (e) { return false; }
  }

  function forgetTrack(cur) {
    var key = buildTrackKey(cur);
    _resultCache.delete(key);
    _failCache.delete(key);
    _autoFetchedKeys.delete(key);
    _tempLyrics.delete(key);
    try { if (window.autoLyricsClearCache) window.autoLyricsClearCache(); } catch (e) { }
  }

  // 删掉配置文件夹里这首的歌词文件（能删就删，删不了就清空内容；读取时空文件视为没有）
  async function removeCentralFile(invoke, cur) {
    var d = await getProfileLyricsDir(invoke);
    if (!d) return false;
    var p = d + '\\' + centralLyricName(cur) + '.lrc';
    var ex = await invoke('file.exists', { path: p }).catch(function () { return null; });
    if (!(ex && ex.exists)) return false;
    await invoke('file.delete', { path: p }).catch(function () { return null; });
    var ex2 = await invoke('file.exists', { path: p }).catch(function () { return null; });
    if (ex2 && ex2.exists === false) return true;
    var w = await invoke('file.write', { path: p, content: '' }).catch(function () { return null; });
    return !!(w && (w.success || w.ok));
  }

  // 给右键菜单用：这首歌现在的状态
  async function getLyricState(invoke) {
    var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}).catch(function () { return null; }));
    if (!cur) return null;
    var d = await getProfileLyricsDir(invoke);
    var ex = d ? await invoke('file.exists', { path: d + '\\' + centralLyricName(cur) + '.lrc' }).catch(function () { return null; }) : null;
    return { blocked: await isBlocked(invoke, cur), hasCentral: !!(ex && ex.exists) };
  }

  // 删除这首的歌词，并记入“不再自动下载”
  async function deleteLyrics(invoke) {
    try {
      var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (!cur) return { success: false, error: 'no-track' };
      await removeCentralFile(invoke, cur);
      forgetTrack(cur);
      var ok = await setBlocked(invoke, cur, true);
      return { success: ok, error: ok ? '' : 'block-write-failed' };
    } catch (e) { return { success: false, error: (e && e.message) || String(e) }; }
  }

  // 恢复这首的自动下载
  async function unblockLyrics(invoke) {
    var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}).catch(function () { return null; }));
    if (!cur) return false;
    forgetTrack(cur);
    return await setBlocked(invoke, cur, false);
  }

  // 重新搜索：删掉配置文件夹里这首的旧歌词、清掉各处缓存、解除“不再下载”，再联网搜一次
  async function researchLyrics(invoke) {
    try {
      var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (!cur) return { success: false, error: 'no-track' };
      await removeCentralFile(invoke, cur);
      forgetTrack(cur);
      await setBlocked(invoke, cur, false);
      var r = isCueTrack(cur) ? await loadCue(invoke, cur) : await loadFull(invoke);
      return { success: !!r, result: r || null };
    } catch (e) { return { success: false, error: (e && e.message) || String(e) }; }
  }

  // 手动输入的歌词：写进配置文件夹的 lyrics（命名与下载的歌词相同），并顶替这首的缓存
  // 返回 { success, path, shadowed }：shadowed = 保存后实际读到的仍不是刚存的（音轨旁有同名歌词文件，优先级更高）
  async function saveManualLyrics(invoke, text) {
    try {
      text = String(text || '');
      if (!text.trim()) return { success: false, error: 'empty' };
      var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (!cur) return { success: false, error: 'no-track' };
      var path = '', w = null;
      var mode = ''; try { mode = localStorage.getItem('fb2k_lyric_save') || ''; } catch (e) {}
      if (mode === 'embedded' && !isCueTrack(cur) && !/\.iso(\||$)/i.test(String(cur.path || ''))) {   // 选了“内嵌到音频标签”：和自动下载的歌词一样写进标签，失败再退回配置文件夹
        var cfg = (window.autoLyricsConfig && window.autoLyricsConfig.get && window.autoLyricsConfig.get()) || {};
        w = await invoke('lyrics.save', { path: cur.path, lyrics: text, format: 'lrc', target: cfg.saveTarget || ['embedded'], tagName: cfg.saveTag }).catch(function () { return null; });
        if (w && w.success) { path = String(cur.path || ''); } else { w = null; }
      } else if (mode === 'trackdir' && !isCueTrack(cur)) {      // 设置里选了“曲目所在目录”：写到音轨旁边，失败再退回配置文件夹
        var ap = String(cur.absolutePath || cur.path || '').replace(/^file:\/{1,3}/i, '').replace(/\|.*$/, '');
        if (/^[A-Za-z]:[\\\/]|^\\\\/.test(ap)) {
          path = ap.replace(/\.[^.\\\/]+$/, '') + '.lrc';
          w = await invoke('file.write', { path: path, content: text }).catch(function () { return null; });
          if (!(w && (w.success || w.ok))) { path = ''; w = null; }
        }
      }
      if (!w) {
        var pDir = await getProfileLyricsDir(invoke);
        if (!pDir) return { success: false, error: 'no-profile' };
        path = pDir + '\\' + centralLyricName(cur) + '.lrc';
        await invoke('file.mkdir', { path: pDir }).catch(function () { return null; });
        w = await invoke('file.write', { path: path, content: text }).catch(function (e) { return { success: false, error: (e && e.message) || String(e) }; });
        if (!(w && (w.success || w.ok))) return { success: false, error: (w && (w.error || w.message)) || 'write-failed' };
      }
      await setBlocked(invoke, cur, false);
      var key = buildTrackKey(cur);
      _failCache.delete(key);
      var res = makeResult(text, '外置文件', 0);
      cacheResult(key, res);
      var got = isCueTrack(cur) ? await getCueSidecarLrc(invoke, cur) : await getLocalOrEmbedded(invoke);
      var shadowed = !!(got && String(got.lrcText || '').trim() !== text.trim());
      return { success: true, path: path, shadowed: shadowed };
    } catch (e) {
      return { success: false, error: (e && e.message) || String(e) };
    }
  }

  // 本地文件与内嵌/宿主歌词的取舍：有时间轴（同步）的歌词优先；同样是同步或同样不是同步时，音轨所在目录里的同名歌词文件优先
  // （分轨 CUE 的每个音轨本身就是单独的文件，同名即分轨文件名）
  async function getLocalOrEmbedded(invoke) {
    var local = await getSidecarLrc(invoke);
    if (local && local.synced) return local;
    var api = await getViaLyricsApi(invoke);
    if (api && api.synced) return api;
    return local || api || null;
  }

  // 临时载入：只放在内存里，不写任何文件；这首歌在本次运行期间优先用它，重启主题后失效
  var _tempLyrics = new Map();
  async function setTempLyrics(invoke, text) {
    try {
      text = String(text || '');
      if (!text.trim()) return { success: false, error: 'empty' };
      var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (!cur) return { success: false, error: 'no-track' };
      var key = buildTrackKey(cur);
      _failCache.delete(key);
      _tempLyrics.set(key, makeResult(text, '外置文件', 0));
      return { success: true };
    } catch (e) { return { success: false, error: (e && e.message) || String(e) }; }
  }
  async function getTempLyrics(invoke, ti) {
    if (!_tempLyrics.size) return null;
    try {
      var cur = ti || unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      return cur ? (_tempLyrics.get(buildTrackKey(cur)) || null) : null;
    } catch (e) { return null; }
  }

  async function loadFull(invoke) {
    var tmp = await getTempLyrics(invoke);
    if (tmp) return tmp;
    var r = await getLocalOrEmbedded(invoke);
    if (r) return r;

    r = await getSacdXml(invoke);
    if (r) return r;

    r = await tryAutoFetch(invoke);
    if (r) return r;

    try {
      var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (cur && cur.path) {
        var ck = buildTrackKey(cur);
        var cached = _resultCache.get(ck);
        if (cached && cached.expireAt > Date.now() && cached.result) {
          return cached.result;
        }
      }
    } catch (e) {  }

    return null;
  }

  async function loadCue(invoke, trackInfo) {
    var ti = trackInfo;
    if (!ti) { try { ti = unwrapTrack(await invoke('playback.getCurrentTrack', {})); } catch (e) { ti = null; } }
    var tmp = await getTempLyrics(invoke, ti);
    if (tmp) return tmp;
    if (isIsoTrack(ti)) {
      var r0 = await getViaLyricsApi(invoke);
      if (r0) return r0;
      var rx = await getSacdXml(invoke);
      if (rx) return rx;
    }

    var r = await getCueSidecarLrc(invoke, trackInfo);
    if (r) return r;

    r = await tryAutoFetch(invoke);
    if (r) return r;

    return null;
  }

  async function reloadLocal(invoke) {
    var tmp = await getTempLyrics(invoke);
    if (tmp) return tmp;
    try {
      var cur = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (cur && cur.path) {
        var ck = buildTrackKey(cur);
        var cached = _resultCache.get(ck);
        if (cached && cached.expireAt > Date.now() && cached.result) {
          return cached.result;
        }
      }
    } catch (e) {  }

    var r = null, isCueNow = false;
    try {
      var curC = unwrapTrack(await invoke('playback.getCurrentTrack', {}));
      if (curC && isCueTrack(curC)) { isCueNow = true; r = await getCueSidecarLrc(invoke, curC); }   // 整轨 CUE：按标题找
    } catch (e) {  }
    if (r) return r;

    if (!isCueNow) {      // 整轨 CUE 不能拿整张专辑镜像的同名 lrc 去充数
      r = await getLocalOrEmbedded(invoke);
      if (r) return r;
    } else {
      r = await getViaLyricsApi(invoke);
      if (r) return r;
    }

    return null;
  }

  function createRetryManager(options) {
    var opts = options || {};
    var onRetry = opts.onRetry;
    var delays = opts.delays || RETRY_DELAYS;
    var timer = null;
    var count = 0;

    function schedule() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (count >= delays.length) { count = 0; return; }
      var delay = delays[count];
      count++;
      timer = setTimeout(function () {
        timer = null;
        if (typeof onRetry === 'function') {
          Promise.resolve(onRetry()).then(function (found) {
            if (!found) schedule();
          }).catch(function () { schedule(); });
        }
      }, delay);
    }

    function clear() {
      if (timer) { clearTimeout(timer); timer = null; }
      count = 0;
    }

    function getCount() { return count; }

    return { schedule: schedule, clear: clear, getCount: getCount };
  }

  window.FPLyricsLoader = {
    hasLrcTimestamps: hasLrcTimestamps,
    isCueTrack: isCueTrack,
    decodeXmlEntities: decodeXmlEntities,
    getViaLyricsApi: getViaLyricsApi,
    getSacdXml: getSacdXml,
    getSidecarLrc: getSidecarLrc,
    getCueSidecarLrc: getCueSidecarLrc,
    centralLyricName: centralLyricName,
    tryAutoFetch: tryAutoFetch,
    clearAutoFetchCache: clearAutoFetchCache,
    saveManualLyrics: saveManualLyrics,
    setTempLyrics: setTempLyrics,
    getLyricState: getLyricState,
    deleteLyrics: deleteLyrics,
    unblockLyrics: unblockLyrics,
    researchLyrics: researchLyrics,
    readLyricFile: readLrcFile,
    buildTrackKey: buildTrackKey,
    loadFull: loadFull,
    loadCue: loadCue,
    reloadLocal: reloadLocal,
    createRetryManager: createRetryManager,
    RETRY_DELAYS: RETRY_DELAYS.slice()
  };
})();
