/**
 * lyric-edit.js - 歌词右键菜单：重新搜索 / 编辑 / 选择歌词文件（临时或保存）/ 删除并不再自动下载
 *   入口：右击歌词视图（正在播放页）；开着“歌词栏”时，右击歌词栏或播放/暂停键也行
 * 保存位置按设置里的“歌词保存位置”，保存后通知各处刷新。
 */
(function () {
  'use strict';

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }
  function Tf(zh, a) { return (window.FPrismI18n && window.FPrismI18n.tf) ? window.FPrismI18n.tf(zh, a) : zh; }
  function toast(msg, type) { if (typeof window.toast === 'function') window.toast(msg, type); }
  function getInvoke() {
    if (window.fb2k && typeof window.fb2k.invoke === 'function') return function (m, p) { return window.fb2k.invoke(m, p || {}); };
    return null;
  }

  var open = false;

  function openDialog() {
    if (open) return;
    var invoke = getInvoke();
    var Loader = window.FPLyricsLoader;
    if (!invoke || !Loader || !Loader.saveManualLyrics) return;
    open = true;

    var mask = document.createElement('div');
    mask.className = 'fp-dialog-mask';
    var box = document.createElement('div');
    box.className = 'fp-dialog fp-dialog-wide fp-le-box';

    var title = document.createElement('div');
    title.className = 'fp-dialog-msg';
    title.textContent = T('编辑歌词');
    title.style.fontWeight = '600';
    box.appendChild(title);

    var hint = document.createElement('div');
    hint.className = 'fp-dialog-msg fp-dialog-hint';
    hint.textContent = T('粘贴或输入歌词（LRC 或纯文本）。保存到主题设置所指定的歌词保存位置。');
    box.appendChild(hint);

    var tools = document.createElement('div');
    tools.className = 'fp-le-tools';
    box.appendChild(tools);

    var ta = document.createElement('textarea');
    ta.className = 'fp-dialog-input fp-dialog-text';
    ta.spellcheck = false;
    ta.value = (window.FPLyricBar && window.FPLyricBar.rawText && window.FPLyricBar.rawText()) || '';
    var wrap = document.createElement('div');      // 文本框外包一层：底下垫一条高亮，标出光标所在行
    wrap.className = 'fp-le-wrap';
    var hl = document.createElement('div');
    hl.className = 'fp-le-hl';
    wrap.appendChild(hl);
    wrap.appendChild(ta);
    box.appendChild(wrap);

    var actions = document.createElement('div');
    actions.className = 'fp-dialog-actions';
    var cancelBtn = document.createElement('button');
    cancelBtn.className = 'fp-dialog-btn';
    cancelBtn.textContent = T('取消');
    var okBtn = document.createElement('button');
    okBtn.className = 'fp-dialog-btn primary';
    okBtn.textContent = T('保存');
    if (window.FPLyricTools) {
      var tip = document.createElement('span');
      tip.className = 'fp-le-tip';
      tip.textContent = T('注：支持右键打轴，支持Ctrl+Z。');
      actions.appendChild(tip);
    }
    actions.appendChild(cancelBtn);
    actions.appendChild(okBtn);
    box.appendChild(actions);
    mask.appendChild(box);
    document.body.appendChild(mask);
    // 非模态：点框外不会关闭，点击直接落到后面的播放界面（边听边打轴要用）；只有取消、保存、Esc 会关
    mask.style.pointerEvents = 'none';
    mask.style.background = 'transparent';
    box.style.pointerEvents = 'auto';
    function pathOf(t) { t = t && (t.track || t); return (t && (t.path || t.absolutePath)) || ''; }
    var openPath = '';
    invoke('playback.getCurrentTrack', {}).then(function (t) { openPath = pathOf(t); }).catch(function () { });

    // ---------- 编辑工具条：平移选中行 / 打轴 / 清除时间戳 / 整理格式（文本处理在 lyric-tools.js） ----------
    var Tools = window.FPLyricTools;
    function addTool(label, tip, fn, group) {
      var b = document.createElement('button');
      b.className = 'fp-dialog-btn fp-le-sm';
      b.textContent = label;
      if (tip) b.title = T(tip);
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });      // 不抢文本框的焦点和选区
      b.addEventListener('click', fn);
      (group || tools).appendChild(b);
      return b;
    }
    function addLabel(text, group) {
      var l = document.createElement('span');
      l.className = 'fp-le-label';
      l.textContent = T(text);
      (group || tools).appendChild(l);
    }
    function shiftSel(delta) {
      var r = Tools.lineRange(ta);
      r = Tools.pairRange(ta.value, r[0], r[1]);          // 双语：选到原文或译文，另一行一起移
      var seg = ta.value.slice(r[0], r[1]);
      var res = Tools.shiftText(seg, delta);
      if (!res.lines) { toast('选中的行里没有时间戳', 'warn'); return; }
      Tools.replaceRange(ta, r[0], r[1], res.text);        // 写完仍选着这些行，可以连续点
    }
    // 打轴：这行没有时间戳就加上，有就换成当前播放位置。
    //   F2 / 按钮：光标所在行（不是歌词就顺延到下一行），打完光标跳到下一行
    //   右击某一行：就打那一行（空行、标签行不处理），光标位置和选区都不动
    async function stamp(atLine) {
      var p = await invoke('playback.getPosition').catch(function () { return null; });
      if (!p || p.position == null) { toast('没有正在播放的曲目', 'error'); return; }
      var v = ta.value, byRight = atLine != null, s, e;
      if (byRight) { s = 0; for (var i = 0; i < atLine; i++) { s = v.indexOf('\n', s); if (s < 0) return; s++; } }
      else s = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
      for (;;) {
        e = v.indexOf('\n', s); if (e < 0) e = v.length;
        if (Tools.isLyricLine(v.slice(s, e))) break;
        if (byRight) return;
        if (e >= v.length) { toast('后面没有可打轴的行', 'warn'); return; }
        s = e + 1;
      }
      var a0 = ta.selectionStart, b0 = ta.selectionEnd;
      var g = Tools.pairRange(v, s, e);                 // 双语：这行和邻行时间戳相同的话，一起打
      var block = v.slice(g[0], g[1]).split('\n').map(function (l) { return Tools.stampLine(l, p.position); }).join('\n');
      var old = g[1] - g[0], line = block;
      Tools.replaceRange(ta, g[0], g[1], block);
      e = g[1]; s = g[0];
      if (byRight) {                                    // 选区跟着文字长度的变化挪一下
        var d = line.length - old;
        ta.setSelectionRange(a0 >= e ? a0 + d : a0, b0 >= e ? b0 + d : b0);
      } else {
        var next = Math.min(s + line.length + 1, ta.value.length);
        ta.setSelectionRange(next, next);
        Tools.showCaret(ta, next);
      }
    }
    // 右击文本框：按鼠标的位置算出点的是第几行
    function onRightClick(e) {
      if (e.target !== ta || !Tools) return;
      e.preventDefault(); e.stopPropagation();
      var cs = getComputedStyle(ta), lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 13) * 1.5;
      var y = e.clientY - ta.getBoundingClientRect().top - ta.clientTop - (parseFloat(cs.paddingTop) || 0) + ta.scrollTop;
      var idx = Math.floor(y / lh);
      if (idx < 0 || idx >= ta.value.split('\n').length) return;
      stamp(idx);
    }
    document.addEventListener('contextmenu', onRightClick, true);       // 主题有全局的右键拦截，得挂在同一层才收得到

    // 从选区第一行的时间点开始播（提前 1 秒，方便听到这句的开头）；歌词里有 [offset:] 的话一并扣掉
    async function playFromLine() {
      var v = ta.value, r = Tools.lineRange(ta), nl = v.indexOf('\n', r[0]);
      var t = Tools.timeOf(v.slice(r[0], nl < 0 ? v.length : nl));
      if (t === null) { toast('这一行没有时间戳', 'warn'); return; }
      var cur = await invoke('playback.getCurrentTrack', {}).then(pathOf).catch(function () { return ''; });
      if (!cur) { toast('没有正在播放的曲目', 'error'); return; }
      if (openPath && cur !== openPath) { toast('正在播放的曲目已经换了，请切回原来那首再保存', 'error'); return; }
      var om = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(v);
      var sec = Math.max(0, (t - (om ? parseInt(om[1], 10) : 0)) / 1000 - 1);
      await invoke('playback.setPosition', { position: sec }).catch(function () { });
      var st = await invoke('playback.getState').catch(function () { return null; });
      if (!st || st.state !== 'playing') invoke('playback.play').catch(function () { });
    }

    // 光标所在行（选区涉及的行，双语的话连伙伴行）垫一条高亮
    var hlKey = '';
    function updateHl() {
      if (!Tools) return;
      var v = ta.value, lr = Tools.lineRange(ta), r = Tools.pairRange(v, lr[0], lr[1]);
      var key = r[0] + ',' + r[1] + ',' + ta.scrollTop + ',' + ta.clientHeight;
      if (key === hlKey) return;
      hlKey = key;
      var cs = getComputedStyle(ta), lh = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 13) * 1.5;
      var i0 = v.slice(0, r[0]).split('\n').length - 1, n = v.slice(r[0], r[1]).split('\n').length;
      hl.style.top = ((parseFloat(cs.paddingTop) || 0) + i0 * lh - ta.scrollTop) + 'px';
      hl.style.height = (n * lh) + 'px';
      hl.style.display = 'block';
    }
    var hlTimer = setInterval(updateHl, 80);
    function rewrite(fn, doneMsg) {
      var old = ta.value, nv = fn(old);
      if (nv === old) { toast('没有需要处理的内容', 'info'); return; }
      Tools.replaceRange(ta, 0, old.length, nv);
      ta.setSelectionRange(0, 0); ta.scrollTop = 0;
      toast(doneMsg, 'success');
    }
    if (Tools) {
      var g3 = document.createElement('span'); g3.className = 'fp-le-group'; tools.appendChild(g3);
      addTool(T('清除时间戳'), '去掉所有时间戳，只留歌词文字', function () { rewrite(Tools.stripStamps, '已清除时间戳'); }, g3);
      addTool(T('整理格式'), '去掉空行和每行首尾空白，统一时间戳写法', function () { rewrite(Tools.tidy, '已整理格式'); }, g3);
      var g1 = document.createElement('span'); g1.className = 'fp-le-group'; tools.appendChild(g1);
      addTool('−0.5s', '选中行的时间提前（歌词更早出现）', function () { shiftSel(-500); }, g1);
      addTool('−0.1s', '选中行的时间提前（歌词更早出现）', function () { shiftSel(-100); }, g1);
      addTool('+0.1s', '选中行的时间推后（歌词更晚出现）', function () { shiftSel(100); }, g1);
      addTool('+0.5s', '选中行的时间推后（歌词更晚出现）', function () { shiftSel(500); }, g1);
      addLabel('平移选中行', g1);
      var g2 = document.createElement('span'); g2.className = 'fp-le-group'; tools.appendChild(g2);
      addTool(T('打轴') + ' (F2)', '边播放边按：把当前播放位置标到光标所在行（已有时间戳则替换），并跳到下一行。也可以在歌词行上右击，直接打这一行', function () { stamp(null); }, g2);
      addTool(T('续播') + ' (F3)', '从选中的第一行的时间点开始播放（提前 1 秒）', playFromLine, g2);
    } else tools.style.display = 'none';

    function onDocKey(e) {                // 焦点跑到框外（点了播放界面）时，F2 照样能打轴
      if (!Tools || mask.contains(e.target)) return;
      if (e.key === 'F2') { e.preventDefault(); stamp(null); }
      else if (e.key === 'F3') { e.preventDefault(); playFromLine(); }
    }
    document.addEventListener('keydown', onDocKey, true);
    function close() {
      clearInterval(hlTimer);
      document.removeEventListener('keydown', onDocKey, true);
      document.removeEventListener('contextmenu', onRightClick, true);
      mask.removeEventListener('keydown', onKey);
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      open = false;
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); save(); }
      else if (e.key === 'F2' && Tools) { e.preventDefault(); e.stopPropagation(); stamp(null); }
      else if (e.key === 'F3' && Tools) { e.preventDefault(); e.stopPropagation(); playFromLine(); }
      else e.stopPropagation();        // 输入框里的按键不要触发全局快捷键
    }
    async function save() {
      if (!ta.value.trim()) { toast('歌词内容为空', 'error'); return; }
      var cur = await invoke('playback.getCurrentTrack', {}).then(pathOf).catch(function () { return ''; });
      if (openPath && cur && cur !== openPath) { toast('正在播放的曲目已经换了，请切回原来那首再保存', 'error'); return; }
      okBtn.disabled = true;
      var r = await Loader.saveManualLyrics(invoke, ta.value);
      okBtn.disabled = false;
      if (!r || !r.success) {
        toast(r && r.error === 'no-track' ? T('没有正在播放的曲目') : T('保存失败'), 'error');
        return;
      }
      close();
      window.dispatchEvent(new CustomEvent('fp-lyrics-changed'));
      toast(r.shadowed ? T('已保存，但音轨所在文件夹里有同名歌词文件，会优先读取它。') : T('歌词已保存'), r.shadowed ? 'info' : 'success');
    }
    mask.addEventListener('keydown', onKey);
    cancelBtn.addEventListener('click', close);
    okBtn.addEventListener('click', save);
    ta.focus();
  }

  // 选一个歌词文件当作这首歌的歌词：save=false 只临时载入（不写文件），save=true 按设置里的保存位置存下来
  async function pickFile(save) {
    var invoke = getInvoke();
    var Loader = window.FPLyricsLoader;
    if (!invoke || !Loader || !Loader.saveManualLyrics || !Loader.setTempLyrics || !Loader.readLyricFile) return;
    var r = await invoke('dialog.openFile', {
      multiple: false,
      title: T('选择歌词文件'),
      filters: [{ name: T('歌词文件'), extensions: ['lrc', 'txt'] }]
    }).catch(function () { return null; });
    var path = r && !r.canceled && r.filePaths && r.filePaths[0];
    if (!path) return;
    var text = await Loader.readLyricFile(invoke, path);
    if (!text || !text.trim()) { toast('读不到这个文件里的歌词', 'error'); return; }
    var res = save ? await Loader.saveManualLyrics(invoke, text) : await Loader.setTempLyrics(invoke, text);
    if (!res || !res.success) {
      toast(res && res.error === 'no-track' ? '没有正在播放的曲目' : '保存失败', 'error');
      return;
    }
    window.dispatchEvent(new CustomEvent('fp-lyrics-changed'));
    var name = String(path).split(/[\\/]/).pop();
    toast(res.shadowed ? '已保存，但音轨所在文件夹里有同名歌词文件，会优先读取它。' : Tf(save ? '已载入歌词：{0}' : '已临时载入歌词：{0}', [name]), res.shadowed ? 'info' : 'success');
  }

  function changed() { window.dispatchEvent(new CustomEvent('fp-lyrics-changed')); }

  async function doResearch() {
    var invoke = getInvoke(), Loader = window.FPLyricsLoader;
    if (!invoke || !Loader) return;
    toast('正在重新搜索歌词…', 'info');
    var r = await Loader.researchLyrics(invoke);
    changed();
    if (r && r.error === 'no-track') toast('没有正在播放的曲目', 'error');
    else toast(r && r.success ? '已重新搜索到歌词' : '没有搜到歌词', r && r.success ? 'success' : 'warn');
  }

  async function doDelete() {
    var invoke = getInvoke(), Loader = window.FPLyricsLoader;
    if (!invoke || !Loader) return;
    var r = await Loader.deleteLyrics(invoke);
    changed();
    if (r && r.success) toast('已删除歌词，这首不再自动下载', 'success');
    else toast(r && r.error === 'no-track' ? '没有正在播放的曲目' : '删除失败', 'error');
  }

  async function doUnblock() {
    var invoke = getInvoke(), Loader = window.FPLyricsLoader;
    if (!invoke || !Loader) return;
    var ok = await Loader.unblockLyrics(invoke);
    changed();
    toast(ok ? '已恢复自动下载' : '操作失败', ok ? 'success' : 'error');
  }

  // ===== 右键菜单 =====
  var menuEl = null, menuClose = null;
  function closeMenu() {
    if (menuClose) { menuClose(); menuClose = null; }
    if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
    menuEl = null;
    // 兜底：把残留的同类菜单一并清掉（读歌词状态是异步的，连续触发两次时，先到的那份会失去引用）
    var stray = document.querySelectorAll('.fp-lyric-menu');
    for (var i = 0; i < stray.length; i++) if (stray[i].parentNode) stray[i].parentNode.removeChild(stray[i]);
  }

  var menuTok = 0;
  async function showMenu(x, y) {
    closeMenu();
    var tok = ++menuTok;
    var invoke = getInvoke(), Loader = window.FPLyricsLoader;
    if (!invoke || !Loader || !Loader.getLyricState) return;
    var st = await Loader.getLyricState(invoke);
    if (tok !== menuTok) return;   // 等待期间又触发了新的菜单：这一份作废
    if (!st) { toast('没有正在播放的曲目', 'warn'); return; }
    var shown = !!(window.FPLyricBar && window.FPLyricBar.rawText && String(window.FPLyricBar.rawText() || '').trim());
    var items = [
      { label: '重新搜索歌词', run: doResearch },
      { label: '编辑歌词', run: openDialog },
      { label: '选择歌词文件（临时载入）', run: function () { return pickFile(false); } },
      { label: '选择歌词文件并保存', run: function () { return pickFile(true); } }
    ];
    if (st.blocked) items.push({ label: '恢复自动下载', run: doUnblock });
    else {
      // 只能删配置文件夹里的那份；歌词来自曲目目录或音频标签（且配置文件夹里没有）时灰掉
      var canDel = st.hasCentral || !shown;
      items.push({ label: '删除歌词（并不再自动下载这首）', run: doDelete, disabled: !canDel,
        tip: canDel ? '' : '这首的歌词来自音轨所在目录或音频标签，请自行处理' });
    }
    var m = document.createElement('div');
    m.className = 'bio-ctx-menu fp-lyric-menu';
    items.forEach(function (it) {
      var d = document.createElement('div');
      d.className = 'bio-ctx-item' + (it.disabled ? ' disabled' : '');
      d.textContent = T(it.label);
      if (it.tip) d.title = T(it.tip);
      if (!it.disabled) d.addEventListener('click', function (e) { e.stopPropagation(); closeMenu(); it.run(); });
      m.appendChild(d);
    });
    m.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    document.body.appendChild(m);
    var w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 4)) + 'px';
    menuEl = m;
    var onDown = function (e) { if (!m.contains(e.target)) closeMenu(); };
    var onKey = function (e) { if (e.key === 'Escape') closeMenu(); };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);
    menuClose = function () {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }

  // 歌词区：歌词布局的歌词、旋转 CD 的歌词（上面的文件信息不算）、极简大字里除了标题信息、进度条和按钮以外的整个区域（歌词满屏飞）
  function inLyricZone(t) {
    if (!t || !t.closest) return false;
    if (t.closest('#lyrics-area, #cd-lyrics-content')) return true;
    return !!t.closest('#minimal-layer') && !t.closest('.minimal-content, .minimal-progress, .minimal-controls');
  }
  window.FPIsLyricZone = inLyricZone;     // app.js 的全局右键处理据此放行

  // 右击：歌词视图（正在播放页里显示歌词的几种布局）任何时候都可用；歌词栏和播放/暂停键只在开着“歌词栏”时响应。
  // 用捕获阶段：标题栏会拦掉右击事件
  document.addEventListener('contextmenu', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var inView = inLyricZone(t);
    if (!inView) {
      if (!t.closest('.cb-btn.cb-play, #btnPlay, #lyric-bar')) return;
      if (window.FPLyricBar && window.FPLyricBar.isEnabled && !window.FPLyricBar.isEnabled()) return;
    }
    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX, e.clientY);
  }, true);
})();
