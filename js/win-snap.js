/* 窗口靠边吸附：把窗口拖到离屏幕工作区边沿很近时，自动贴到边上。
   主窗口和迷你播放器共用；开关在 设置 → 常规（localStorage: fb2k_win_snap，默认开）。

   拖动由系统接管，页面收不到“拖完了”的事件，所以用低频轮询窗口位置判断：
   位置变了、大小没变 = 在被拖动；位置停住后，再等到一次“没按着鼠标”的 mousemove
   （或停了 1 秒仍没动静）才算拖完，这时才贴边，避免拖到一半被拉回去。
   只处理纯移动：改大小、最大化、全屏、画中画都不吸附。 */
(function () {
  'use strict';
  var fb = window.fb2k || window._nativeFb2k;
  if (!fb || typeof fb.invoke !== 'function') return;

  var POLL_MS = 150, STILL_MS = 300, FALLBACK_MS = 1000, THRESHOLD_CSS = 14;
  var last = null, changedAt = 0, moving = false, freeMouse = false, busy = false, scale = 0;

  function invoke(m, p) { return fb.invoke(m, p || {}); }
  function enabled() { try { return localStorage.getItem('fb2k_win_snap') !== 'false'; } catch (e) { return true; } }
  function sameXY(a, b) { return a && b && a.x === b.x && a.y === b.y; }
  function sameWH(a, b) { return a && b && a.width === b.width && a.height === b.height; }

  document.addEventListener('mousemove', function (e) { if (e.buttons === 0) freeMouse = true; }, true);

  function getScale() {
    if (scale > 0) return Promise.resolve(scale);
    return invoke('window.getDpiScale').then(function (r) { return (r && r.scale > 0) ? r.scale : 0; }).catch(function () { return 0; })
      .then(function (s) { scale = (s > 0.5 && s < 6) ? s : (window.devicePixelRatio || 1); return scale; });
  }

  function snap(b) {
    return getScale().then(function (k) {
      var s = window.screen || {};
      var L = Math.round((s.availLeft || 0) * k), T = Math.round((s.availTop || 0) * k);
      var R = L + Math.round(s.availWidth * k), B = T + Math.round(s.availHeight * k);
      if (!(R > L && B > T)) return null;
      if (b.width >= R - L - 2 && b.height >= B - T - 2) return null;                 // 已最大化 / 铺满，不动
      if (b.x + b.width < L || b.x > R || b.y + b.height < T || b.y > B) return null;  // 不在这块工作区里（多屏换算对不上），不动
      var th = Math.round(THRESHOLD_CSS * k), x = b.x, y = b.y;
      if (Math.abs(b.x - L) <= th) x = L; else if (Math.abs(b.x + b.width - R) <= th) x = R - b.width;
      if (Math.abs(b.y - T) <= th) y = T; else if (Math.abs(b.y + b.height - B) <= th) y = B - b.height;
      if (x === b.x && y === b.y) return null;
      return { x: x, y: y, width: b.width, height: b.height };
    });
  }

  function blocked() {
    var c = document.body && document.body.classList;
    return !!(c && (c.contains('pip-video') || c.contains('fullscreen'))) || !!document.fullscreenElement;
  }

  function tick() {
    if (busy || document.visibilityState !== 'visible' || !document.hasFocus() || !enabled() || blocked()) return;
    busy = true;
    invoke('window.getBounds').then(function (r) {
      if (!r || !isFinite(r.x) || !isFinite(r.y)) return;
      var b = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      var now = Date.now();
      if (!last) { last = b; return; }
      if (!sameWH(last, b)) { last = b; moving = false; return; }            // 大小变了：是改大小，不管
      if (!sameXY(last, b)) { last = b; moving = true; changedAt = now; freeMouse = false; return; }
      if (!moving) return;
      var still = now - changedAt;
      if (still < STILL_MS || !(freeMouse || still >= FALLBACK_MS)) return;
      moving = false;
      return snap(b).then(function (nb) {
        if (!nb) return;
        last = nb;
        return invoke('window.setBounds', nb);
      });
    }).catch(function () {}).then(function () { busy = false; });
  }

  setInterval(tick, POLL_MS);
})();
