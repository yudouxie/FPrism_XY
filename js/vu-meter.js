/* FPrism_WUI 自绘 VU 表：audio.subscribeSpectrum 保活 + getWaveform 每 50ms；仅容器与页面可见时运行 */
(function () {
  'use strict';

  var A0 = -57, A1 = 57;          // 指针张角（度，0 = 正上方）
  var DB_MIN = -30, DB_MAX = 3;   // 表盘 dBFS 区间
  var LED_SEGS = 32;
  var PAD = 8, GAP = 14, H = 118;

  var WATT_LABELS = [
    [0.04, '0.001'], [0.18, '0.01'], [0.32, '0.1'], [0.46, '1'],
    [0.58, '10'], [0.70, '100'], [0.80, '200'], [0.88, '400'], [0.96, '600']
  ];
  var DB_LABELS = [
    [0.09, '-25'], [0.22, '-20'], [0.40, '-10'],
    [0.58, '-3'], [0.70, '0'], [0.84, '+3']
  ];

  function bridge() {
    try {
      if (window.fb2k && typeof window.fb2k.invoke === 'function') return window.fb2k;
      if (window.fb && typeof window.fb.invoke === 'function') return window.fb;
    } catch (e) { }
    return null;
  }

  var _probe = null;
  function toHex(c) {
    c = String(c || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
    var m = c.match(/^#([0-9a-f]{3})$/i);
    if (m) {
      var s = m[1];
      return ('#' + s[0] + s[0] + s[1] + s[1] + s[2] + s[2]).toLowerCase();
    }
    // 颜色交给 canvas 归一化，不能按数字拆分（hsl(210,80%,55%) 会被误当 RGB 导致色相错误）
    try {
      if (!_probe) _probe = document.createElement('canvas').getContext('2d');
      _probe.fillStyle = '#010203';
      _probe.fillStyle = c;
      var out = String(_probe.fillStyle);
      if (/^#[0-9a-f]{6}$/i.test(out) && out.toLowerCase() !== '#010203') return out.toLowerCase();
    } catch (e) { }
    return '#e94560';
  }

  function rgba(hex, a) {
    var h = toHex(hex).slice(1);
    return 'rgba(' + parseInt(h.substr(0, 2), 16) + ',' +
      parseInt(h.substr(2, 2), 16) + ',' +
      parseInt(h.substr(4, 2), 16) + ',' + a + ')';
  }

  function rmsDb(arr) {
    if (!arr || !arr.length) return -100;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i] * arr[i];
    var rms = Math.sqrt(s / arr.length);
    if (rms < 1e-6) return -100;
    return 20 * Math.log10(rms);
  }

  function posOfDb(db) {
    var p = (db - DB_MIN) / (DB_MAX - DB_MIN);
    return Math.max(0, Math.min(1, p));
  }

  function mount(sel) {
    var host = (typeof sel === 'string') ? document.querySelector(sel) : sel;
    if (!host) return null;

    var canvas = document.createElement('canvas');
    host.appendChild(canvas);
    var ctx = canvas.getContext('2d');

    var accent = '#e94560';
    function refreshAccent() {
      var v = '';
      try {
        v = getComputedStyle(document.documentElement).getPropertyValue('--accent-primary').trim();
      } catch (e) { }
      accent = v ? toHex(v) : '#e94560';
    }
    refreshAccent();
    try {
      new MutationObserver(refreshAccent).observe(document.documentElement, {
        attributes: true, attributeFilter: ['data-theme', 'class', 'style']
      });
    } catch (e) { }

    var W = 0, HH = H, DPR = 1;

    function layout() {
      var cssW = Math.max(240, host.clientWidth || 320);
      var cssH = host.clientHeight;
      if (!cssH || cssH < 60) cssH = H;          // 容器未定高时用默认高度
      HH = Math.round(cssH);
      DPR = Math.min(2, window.devicePixelRatio || 1);
      W = cssW;
      canvas.width = Math.round(W * DPR);
      canvas.height = Math.round(HH * DPR);
      canvas.style.width = W + 'px';
      canvas.style.height = HH + 'px';
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      draw(true);
    }

    // 每个声道在画布内的几何：横向均分
    function geomFor(i) {
      var w = (W - PAD * 2 - GAP) / 2;
      var x0 = PAD + i * (w + GAP);
      var cx = x0 + w / 2;
      var py = HH - Math.round(HH * 0.11);
      var r = Math.min(w * 0.46, HH * 0.70);
      return {
        w: w, x0: x0, cx: cx, py: py, r: r,
        labelWattR: r + 7,
        labelDbR: r - 14,
        ledY: HH - 7
      };
    }

    function ang(pos) { return (A0 + pos * (A1 - A0)) * Math.PI / 180; }

    function pt(g, radius, pos) {
      var a = ang(pos);
      return [g.cx + Math.sin(a) * radius, g.py - Math.cos(a) * radius];
    }

    function drawChannel(g, name, pos, segLit) {
      var x = ctx;

      x.lineWidth = 1;
      x.strokeStyle = rgba(accent, 0.30);
      x.beginPath();
      x.arc(g.cx, g.py, g.r, ang(0) - Math.PI / 2, ang(1) - Math.PI / 2);
      x.stroke();

      for (var i = 0; i <= 32; i++) {
        var p = i / 32;
        var major = (i % 4 === 0);
        var p1 = pt(g, g.r, p);
        var p2 = pt(g, g.r - (major ? 7 : 3.5), p);
        x.beginPath();
        x.strokeStyle = rgba(accent, major ? 0.85 : 0.36);
        x.lineWidth = major ? 1.2 : 0.8;
        x.moveTo(p1[0], p1[1]);
        x.lineTo(p2[0], p2[1]);
        x.stroke();
      }

      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.font = '600 7.5px "Segoe UI", system-ui';
      x.fillStyle = rgba(accent, 0.88);
      WATT_LABELS.forEach(function (it) {
        var q = pt(g, g.labelWattR, it[0]);
        x.fillText(it[1], q[0], q[1]);
      });
      x.font = '600 7px "Segoe UI", system-ui';
      x.fillStyle = rgba(accent, 0.52);
      DB_LABELS.forEach(function (it) {
        var q = pt(g, g.labelDbR, it[0]);
        x.fillText(it[1], q[0], q[1]);
      });

      // 声道名（左上角）
      x.textAlign = 'left';
      x.font = '700 8px "Segoe UI", system-ui';
      x.fillStyle = rgba(accent, 0.85);
      x.fillText(name, g.x0 + 2, 9);
      x.textAlign = 'center';

      // LED 灯带
      var lx0 = g.x0 + 4, lx1 = g.x0 + g.w - 4;
      var sw = (lx1 - lx0) / LED_SEGS;
      for (var s = 0; s < LED_SEGS; s++) {
        var on = s < segLit;
        var hot = s >= LED_SEGS - 5;
        x.fillStyle = on ? rgba(hot ? '#ff5252' : accent, 0.95) : rgba(accent, 0.12);
        x.fillRect(lx0 + s * sw + 0.4, g.ledY, sw - 1.1, 3.6);
      }

      // 指针
      var a = ang(pos);
      var tipX = g.cx + Math.sin(a) * (g.r - 5);
      var tipY = g.py - Math.cos(a) * (g.r - 5);
      var lx = Math.cos(a), ly = Math.sin(a);
      x.beginPath();
      x.moveTo(tipX, tipY);
      x.lineTo(g.cx + lx * 2, g.py + ly * 2);
      x.lineTo(g.cx - lx * 2, g.py - ly * 2);
      x.closePath();
      x.fillStyle = rgba(accent, 0.96);
      x.shadowColor = rgba(accent, 0.65);
      x.shadowBlur = 6;
      x.fill();
      x.shadowBlur = 0;

      x.beginPath();
      x.arc(g.cx, g.py, 3, 0, Math.PI * 2);
      x.fillStyle = rgba(accent, 0.9);
      x.fill();
    }

    var state = {
      left: { pos: 0, target: 0, db: -100 },
      right: { pos: 0, target: 0, db: -100 }
    };

    function draw() {
      ctx.clearRect(0, 0, W, HH);
      var gL = geomFor(0), gR = geomFor(1);
      drawChannel(gL, 'LEFT', state.left.pos, Math.round(state.left.pos * LED_SEGS));
      drawChannel(gR, 'RIGHT', state.right.pos, Math.round(state.right.pos * LED_SEGS));
    }

    // ---------- 数据订阅 ----------
    // 订阅在可见时建立、不可见时退订；最小化/切视图后的恢复靠 activate 重订和下面的看门狗
    var active = false, subId = null, subscribing = false, pulling = false, fb = bridge();
    var lastDataTs = 0, fails = 0;

    function subscribe() {
      if (subId || subscribing || !fb) return;
      subscribing = true;
      fb.invoke('audio.isVisualizationAvailable', {}).then(function (r) {
        if (!(r && r.available)) { subscribing = false; return; }
        return fb.invoke('audio.subscribeSpectrum', { fps: 1, bands: 8 }).then(function (s) {
          subscribing = false;
          if (!s || s.success === false) {
            try { console.warn('[VU] subscribeSpectrum 返回异常', s); } catch (e) { }
            return;
          }
          subId = s.subscriptionId || (s.data && s.data.subscriptionId) || null;
          if (!active) { unsubscribeNow(); return; }   // 订阅返回时已经不可见了，马上退掉
          pull();
        });
      }).catch(function (e) {
        subscribing = false;
        try { console.warn('[VU] 订阅流程失败', e); } catch (e2) { }
      });
    }

    function activate() {
      if (!fb) return;
      active = true;
      if (subId) pull(); else subscribe();
    }

    // 不显示时退订：否则这路订阅一直挂着，别的程序在前台时插件会不停往控制台写“降低频谱推送”的提示
    function unsubscribeNow() {
      if (subId && fb) {
        try { fb.invoke('audio.unsubscribeSpectrum', { subscriptionId: subId }).catch(function () { }); } catch (e) { }
      }
      subId = null;
    }

    function deactivate() {
      if (!active) return;
      active = false;
      pulling = false;
      state.left.target = 0;
      state.right.target = 0;
      unsubscribeNow();
    }

    function pull() {
      if (!active || !fb || !subId || pulling) return;
      pulling = true;
      fb.invoke('audio.getWaveform', {
        duration: 0.05, signed: true, channels: 'stereo', points: 128
      }).then(function (r) {
        pulling = false;
        if (!active) return;
        if (r && r.success !== false && r.left && r.right) {
          fails = 0;
          lastDataTs = Date.now();
          state.left.target = posOfDb(rmsDb(r.left));
          state.right.target = posOfDb(rmsDb(r.right));
        } else {
          fails++;
          if (fails >= 6) {            // 订阅可能已失效：丢掉 subId 重新订阅
            try { console.warn('[VU] getWaveform 连续失败，重新订阅', r); } catch (e) { }
            subId = null;
            fails = 0;
            subscribe();
            return;
          }
        }
        setTimeout(pull, 50);
      }).catch(function () {
        pulling = false;
        if (!active) return;
        fails++;
        if (fails >= 6) { subId = null; fails = 0; subscribe(); return; }
        setTimeout(pull, 200);
      });
    }

    // 看门狗：1.2s 没拿到数据（最小化恢复、切视图、订阅失效）就自愈
    setInterval(function () {
      if (!active || !fb) return;
      if (!subId) { subscribe(); return; }
      if (pulling) return;
      if (!lastDataTs || Date.now() - lastDataTs > 1200) pull();
    }, 1200);

    // ---------- 可见性 ----------
    try {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) {
          if (e.isIntersecting) activate(); else deactivate();
        });
      }, { threshold: 0.01 });
      io.observe(host);
    } catch (e) {
      activate();
    }

    document.addEventListener('visibilitychange', function () {
      // 不因 document.hidden 停掉：个别 WebView2 恢复后 hidden 仍为 true，会让数据链永久停摆
      if (host.offsetParent !== null) activate();
    });
    // 窗口最小化恢复 / 从其他视图切回时，确保数据链复活
    window.addEventListener('focus', function () {
      if (host.offsetParent !== null) activate();
    });
    window.addEventListener('pageshow', function () {
      if (host.offsetParent !== null) activate();
    });

    if (window.ResizeObserver) {
      new ResizeObserver(function () { layout(); }).observe(host);
    } else {
      window.addEventListener('resize', layout);
    }

    // ---------- 动画（20fps）----------
    var last = 0, lastRaf = 0;
    function tick(ts) {
      if (ts - last < 50) return;
      last = ts;
      ['left', 'right'].forEach(function (k) {
        var s = state[k];
        var kk = (s.target > s.pos) ? 0.55 : 0.12;   // attack 快、release 慢
        s.pos += (s.target - s.pos) * kk;
      });
      draw();
    }
    function loop(ts) {
      lastRaf = ts;
      requestAnimationFrame(loop);
      tick(ts);
    }

    // rAF 被宿主暂停（最小化/遮挡/hidden 卡死）时用定时器兜底，约 5fps
    setInterval(function () {
      if (performance.now() - lastRaf > 400) tick(performance.now());
    }, 200);

    layout();
    requestAnimationFrame(loop);

    return {
      destroy: function () {
        deactivate();
        unsubscribeNow();
        host.innerHTML = '';
      }
    };
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (document.querySelector('#vu-area')) mount('#vu-area');
  });

  window.FPrismVU = { mount: mount };
})();
