/**
 * lyric-edit.js - 歌词右键菜单：重新搜索 / 编辑 / 选择歌词文件（临时或保存）/ 删除并不再自动下载
 *   入口：右击歌词视图（正在播放页）；开着“单行歌词栏”时，右击歌词栏或播放/暂停键也行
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
    box.className = 'fp-dialog fp-dialog-wide';

    var title = document.createElement('div');
    title.className = 'fp-dialog-msg';
    title.textContent = T('编辑歌词');
    title.style.fontWeight = '600';
    box.appendChild(title);

    var hint = document.createElement('div');
    hint.className = 'fp-dialog-msg fp-dialog-hint';
    hint.textContent = T('粘贴或输入歌词（LRC 或纯文本）。保存到主题设置所指定的歌词保存位置。');
    box.appendChild(hint);

    var ta = document.createElement('textarea');
    ta.className = 'fp-dialog-input fp-dialog-text';
    ta.spellcheck = false;
    ta.value = (window.FPLyricBar && window.FPLyricBar.rawText && window.FPLyricBar.rawText()) || '';
    box.appendChild(ta);

    var actions = document.createElement('div');
    actions.className = 'fp-dialog-actions';
    var cancelBtn = document.createElement('button');
    cancelBtn.className = 'fp-dialog-btn';
    cancelBtn.textContent = T('取消');
    var okBtn = document.createElement('button');
    okBtn.className = 'fp-dialog-btn primary';
    okBtn.textContent = T('保存');
    actions.appendChild(cancelBtn);
    actions.appendChild(okBtn);
    box.appendChild(actions);
    mask.appendChild(box);
    document.body.appendChild(mask);

    function close() {
      mask.removeEventListener('keydown', onKey);
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      open = false;
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); save(); }
      else e.stopPropagation();        // 输入框里的按键不要触发全局快捷键
    }
    async function save() {
      if (!ta.value.trim()) { toast('歌词内容为空', 'error'); return; }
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
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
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
  }

  async function showMenu(x, y) {
    closeMenu();
    var invoke = getInvoke(), Loader = window.FPLyricsLoader;
    if (!invoke || !Loader || !Loader.getLyricState) return;
    var st = await Loader.getLyricState(invoke);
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

  // 右击：歌词视图（正在播放页里显示歌词的几种布局）任何时候都可用；歌词栏和播放/暂停键只在开着“单行歌词栏”时响应。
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
