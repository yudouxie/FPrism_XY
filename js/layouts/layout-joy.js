/*
 * 山脉布局（layout "joy"）
 * 背景山脉频谱（逐行历史折线）+ 频段功率图；进度为频谱上方细线，音量为频谱下方细线。
 * 设计灵感来自 foo_ui_webview2 官方 default theme（作者 NereaFantasia 组内同伴，已获授权参考）；
 * 本文件为针对本主题数据接口（audio.subscribeSpectrum / audio.getWaveform）的独立实现。
 */
(function () {
  'use strict';

  var BANDS = 200;          // 频段功率图柱数（20Hz–20kHz 对数分布）
  var ROWS = 48;            // 山脉历史行数
  var PTS = 120;            // 山脉每行折线点数
  var PUSH_OPTS = [33, 66, 132];   // 每行间隔（ms）：33 = 频谱每更新一次推一行，66 = 两次，132 = 四次
  var PEAK_MIX = 0.9;       // 山脊最高处向文字色偏的比例（0 = 不偏，1 = 完全是文字色）
  var PEAK_ALPHA = 2.6;     // 山脊最高处的不透明度是山脚的多少倍（上限 1）
  var DB_OPTS = [-60, -66, -72, -78, -84];  // 图表下限 dB
  var DB_FLOOR = -60;       // 图表最低 dB
  var LOG_TICKS = [[20, '20'], [200, '200'], [1000, '1K'], [2000, '2K'], [5000, '5K'], [10000, '10K'], [20000, '20K']];
  var LIN_TICKS = [[20, '20'], [5000, '5K'], [10000, '10K'], [15000, '15K'], [20000, '20K'], [22500, '22.5K']];
  var FMIN = 20;
  var DB_TICKS = [0, -10, -20, -30, -40, -50, -60];
  var EVT = 'audio:spectrum_joy';

  var REF_F = [16000, 20000], REF_TXT = ['16k', '20k'];   // 辅助线频率；位置与 Hz 刻度用同一个映射（对数 / 线性）
  var S = {
    active: false, built: false, raf: 0, lastFrame: 0, lastPush: 0,
    subId: null, unsub: null, subToken: 0, scale: 'db', fmax: 22500, xmode: 'log', dbFloor: -60, pushMs: 66,
    raw: null, lvl: null, peak: null, peakT: null,
    hist: [], histHead: 0, histCount: 0,
    tc: null, bc: null, wc: null, dpr: 1,
    tw: 0, th: 0, bw: 0, bh: 0,
    accent: '#e94560', accentAt: 0,
    playing: false, pos: 0, posAt: 0, dur: 0, drag: false, dragPos: 0,
    vol: 100, muted: false, volDrag: false,
    ro: null, offs: []
  };
  function allocBands(n) {
    BANDS = n; S.raw = new Float32Array(n); S.lvl = new Float32Array(n); S.peak = new Float32Array(n); S.peakT = new Float32Array(n);
  }
  // 频率 ↔ 横向位置（0..1）：对数（默认）或线性；主机给的分段是 20 Hz 到 fmax 的对数分布
  function freqPos(f) { return S.xmode === 'lin' ? (f - FMIN) / (S.fmax - FMIN) : Math.log(f / FMIN) / Math.log(S.fmax / FMIN); }
  function posFreq(u) { return S.xmode === 'lin' ? FMIN + u * (S.fmax - FMIN) : FMIN * Math.pow(S.fmax / FMIN, u); }
  function readFps() { var v = parseInt(getSet('fb2k_joy_fps', '15'), 10); return [60, 30, 20, 15].indexOf(v) >= 0 ? v : 15; }
  function readBands() { var v = parseInt(getSet('fb2k_joy_bands', '256'), 10); return [64, 128, 200, 256].indexOf(v) >= 0 ? v : 256; }
  allocBands(200);
  for (var i = 0; i < ROWS; i++) S.hist.push(new Float32Array(PTS));

  function $(s, p) { return (p || document).querySelector(s); }
  function inv(m, p) { return window.invoke ? window.invoke(m, p) : Promise.reject(new Error('no bridge')); }

  /* ---------- DOM ---------- */
  // 平方数刻度：角度 0,1,4,9,16,25,36,49,64,81（n²），左右镜像；离轴线越远间隔越大，越靠近轴线越长
  function fibTicks(base) {
    var out = '';
    for (var k = 0; k <= 9; k++) {
      var c = k * k, len = 7 - k * 0.55;
      [c, -c].forEach(function (sg, n) {
        if (c === 0 && n === 1) return;
        out += '<line x1="79.5" y1="0" x2="' + (79.5 + len).toFixed(2) + '" y2="0" transform="rotate(' + (base + sg) + ')"/>';
      });
    }
    return out;
  }
  // 圆点环：N 个点绕满 360°，低频在底部、顺时针升高；整环按左右声道的强弱快速转动
  function cdnTicks() {                       // 最后 30 秒的倒计时：30 根短刻度，从顶部起每 12° 一根
    var o = '';
    for (var k = 0; k < 30; k++) o += '<line x1="0" y1="-89.4" x2="0" y2="-91.6" transform="rotate(' + (k * 12) + ')"/>';
    return o;
  }
  var RING_N = 90;
  var RING_HUE_SPAN = 135;  // 圈由内到外的色相跨度（度）：围绕主题色 ±67.5°，与频谱的“封面取色”一致；0 = 全部同一种颜色
  var RING_KICK = 11;       // 圆点随电平向外蹦出的最大距离（圈半径 100 的坐标系里）
  function ringDots() {
    var o = '';
    for (var i = 0; i < RING_N; i++) {
      var a = Math.PI + (i + 0.5) / RING_N * 2 * Math.PI;
      o += '<circle cx="' + (68.5 * Math.sin(a)).toFixed(2) + '" cy="' + (-68.5 * Math.cos(a)).toFixed(2) + '" r="1" fill="currentColor" stroke="none" opacity=".3"/>';
    }
    return o;
  }
  function build() {
    if (S.built) return;
    var view = $('#view-nowplaying');
    if (!view) return;
    var layer = document.createElement('div');
    layer.id = 'joy-layer';
    layer.innerHTML =
      '<div id="joy-tools">' +
        '<button id="joy-orient-btn" type="button" data-tip="切换上下 / 左右布局" data-i18n-tip="切换上下 / 左右布局">⇄</button>' +
        '<button id="joy-x-btn" type="button" data-tip="横坐标：点击在对数 / 线性之间切换" data-i18n-tip="横坐标：点击在对数 / 线性之间切换">LOG</button>' +
        '<button id="joy-db-btn" type="button" data-tip="下限 dB：低于它的信号不显示。调低可看到更微弱的高频成分（点击在 −60 / −66 / −72 / −78 / −84 之间切换）" data-i18n-tip="下限 dB：低于它的信号不显示。调低可看到更微弱的高频成分（点击在 −60 / −66 / −72 / −78 / −84 之间切换）">-66 dB</button>' +
        '<button id="joy-ms-btn" type="button" data-tip="行间隔：每条水平线对应的时间（点击在 33 / 66 / 132 ms 之间切换）" data-i18n-tip="行间隔：每条水平线对应的时间（点击在 33 / 66 / 132 ms 之间切换）">66 ms</button>' +
        '<button id="joy-ref-btn" type="button" data-tip="辅助线：在山脉底面标出 16 kHz / 20 kHz，可用来判断是否假无损（有损压缩常在这些频率截止，高于它的地方没有起伏）" data-i18n-tip="辅助线：在山脉底面标出 16 kHz / 20 kHz，可用来判断是否假无损（有损压缩常在这些频率截止，高于它的地方没有起伏）">16K/20K</button>' +
        '<button id="joy-bands-btn" type="button" data-tip="频谱分段数：越多越细，越耗资源（点击在 64 / 128 / 200 / 256 之间切换）" data-i18n-tip="频谱分段数：越多越细，越耗资源（点击在 64 / 128 / 200 / 256 之间切换）">256</button>' +
        '<button id="joy-fps-btn" type="button" data-tip="动画帧率上限：越低越省 GPU（点击在 15 / 20 / 30 / 60 之间切换）" data-i18n-tip="动画帧率上限：越低越省 GPU（点击在 15 / 20 / 30 / 60 之间切换）">15 fps</button>' +
      '</div>' +
      '<div id="joy-panel">' +
        '<canvas id="joy-terrain"></canvas>' +
        '<div class="joy-prog" id="joy-prog-slot"></div>' +
        '<div class="joy-spec">' +
          '<div class="joy-hz"></div>' +
          '<div class="joy-info" id="joy-info">' +
          '<div class="joy-blk joy-gblk" data-tip="声场（相位示波 / 利萨茹图）：点越集中在竖线上越接近单声道，越向两侧散开立体声越宽" data-i18n-tip="声场（相位示波 / 利萨茹图）：点越集中在竖线上越接近单声道，越向两侧散开立体声越宽"><div class="joy-h"><span>Stereo</span></div>' +
            '<div class="joy-gwrap"><canvas id="joy-gonio" width="120" height="120"></canvas><i class="gl">L</i><i class="gr">R</i></div></div>' +
          '<div class="joy-blk" data-tip="相关度：+1 接近单声道，0 左右无关，-1 反相；W 为声场宽度，B 为左右平衡" data-i18n-tip="相关度：+1 接近单声道，0 左右无关，-1 反相；W 为声场宽度，B 为左右平衡"><div class="joy-h"><span>Corr</span></div>' +
            '<div class="joy-num"><span id="jv-corr">—</span></div>' +
            '<div class="joy-bar joy-cbar"><i id="jv-corr-c"></i></div><div class="joy-ticks"><span>-1</span><span>0</span><span>+1</span></div>' +
            '<div class="joy-sub"><span>W <b id="jv-width">—</b></span><span>B <b id="jv-bal">—</b></span></div></div>' +
          '<div class="joy-blk" id="joy-blk-dyn" data-tip="动态为峰值因数（峰值 − RMS），近似值" data-i18n-tip="动态为峰值因数（峰值 − RMS），近似值"><div class="joy-h"><span>DR</span><b class="joy-fv" id="jv-fdr"></b></div>' +
            '<div class="joy-num"><span id="jv-dyn">—</span><small>dB</small></div>' +
            '<div class="joy-bar"><i id="joy-dfill" class="fill"></i></div><div class="joy-ticks"><span>0</span><span>10</span><span>20</span></div>' +
            '<div class="joy-sub"><span>PEAK <b id="jv-pk">—</b></span></div></div>' +
          '<div class="joy-blk" id="joy-blk-loud" data-tip="响度为近似值：按播放窗口实时估算（K 加权，非严格 BS.1770）" data-i18n-tip="响度为近似值：按播放窗口实时估算（K 加权，非严格 BS.1770）"><div class="joy-h"><span>Loud</span><b class="joy-fv" id="jv-fl"></b></div>' +
            '<div class="joy-num"><span id="jv-s">—</span><small>LUFS≈</small></div>' +
            '<div class="joy-bar"><i id="joy-mfill" class="fill"></i><u id="joy-itick"></u></div><div class="joy-ticks"><span>-40</span><span>-20</span><span>0</span></div>' +
            '<div class="joy-sub"><span>I <b id="jv-i">—</b></span></div></div>' +
          '<div class="joy-blk joy-gblk joy-tblk" data-tip="音色（B 低频 / M 中频 / T 高频 三个频段的占比）：点在三角形里的位置随音乐移动。偏左下 = 低频为主，偏右下 = 高频为主，靠上 = 中频为主；位置居中表示三者均衡" data-i18n-tip="音色（B 低频 / M 中频 / T 高频 三个频段的占比）：点在三角形里的位置随音乐移动。偏左下 = 低频为主，偏右下 = 高频为主，靠上 = 中频为主；位置居中表示三者均衡"><div class="joy-h"><span>Tone</span></div>' +
            '<div class="joy-gwrap"><canvas id="joy-tone" width="120" height="120"></canvas><i class="gl">B</i><i class="gr">T</i><i class="gt">M</i></div></div>' +
        '</div>' +
          '<div class="joy-plot"><canvas id="joy-bands"></canvas></div>' +
        '</div>' +
        '<div class="joy-vol" id="joy-vol-slot"></div>' +
      '</div>';
    view.insertBefore(layer, view.firstChild);
    var cover = $('#cover-art');
    if (cover && !$('.joy-rings', cover)) {
      var rg = document.createElement('div'); rg.className = 'joy-rings'; rg.setAttribute('aria-hidden', 'true');
      rg.innerHTML = '<svg viewBox="-100 -100 200 200" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor">' +
        '<circle class="r0" r="56" stroke-width=".5" opacity=".5"/>' +
        '<g class="rot a"><circle r="59.5" stroke-width=".7" stroke-dasharray="1.2 5" opacity=".75"/></g>' +
        '<g class="rot b"><circle r="75" stroke-width=".8" stroke-dasharray="26 9 4 9" opacity=".55"/></g>' +
        '<g class="rot c"><circle class="cc" r="88" stroke-width=".6" stroke-dasharray="56 13.1" opacity=".4"/></g>' +
        '<g class="rot d"><circle class="cd" r="93" stroke-width=".9" stroke-dasharray="3 3 14 22" opacity=".35"/></g>' +
        '<g class="dyn dots">' + ringDots() + '</g>' +
        '<g class="dyn fanL" stroke-width=".8" opacity=".35">' + fibTicks(180) + '</g>' +
        '<g class="dyn fanR" stroke-width=".8" opacity=".35">' + fibTicks(0) + '</g>' +
        '<g class="dyn cdn" opacity="0" stroke-width=".9">' + cdnTicks() + '</g>' +
        '<g class="dyn lg"><circle cx="0" cy="63.5" r="1.2" fill="currentColor" stroke="none" opacity=".4"/></g></svg>';
      cover.insertBefore(rg, cover.firstChild);
    }
    if (cover && !$('#joy-codec-badge', cover)) { var jb = document.createElement('span'); jb.id = 'joy-codec-badge'; cover.appendChild(jb); try { window.dispatchEvent(new Event('joy:badge')); } catch (e) {} }
    S.tc = $('#joy-terrain'); S.bc = $('#joy-bands');

    var plot = $('.joy-plot', layer);
    S.xmode = getSet('fb2k_joy_xaxis', 'lin') === 'log' ? 'log' : 'lin';
    var dbv = parseInt(getSet('fb2k_joy_dbfloor', '-66'), 10); S.dbFloor = DB_OPTS.indexOf(dbv) >= 0 ? dbv : -66;
    var pmv = parseInt(getSet('fb2k_joy_pushms', '66'), 10); S.pushMs = PUSH_OPTS.indexOf(pmv) >= 0 ? pmv : 66;
    buildHzTicks();
    bindSettings();
    S.built = true;
  }

  function buildHzTicks() {
    var hz = $('.joy-hz'); if (!hz) return;
    hz.innerHTML = '';
    (S.xmode === 'lin' ? LIN_TICKS : LOG_TICKS).forEach(function (t) {
      if (t[0] > S.fmax) return;
      var sp = document.createElement('span');
      sp.className = 'joy-hzt';
      sp.dataset.f = t[0];
      sp.textContent = t[1];
      hz.appendChild(sp);
    });
    layoutHz();
  }
  function layoutHz() {
    var hz = $('.joy-hz'); if (!hz || !S.bw) return;
    Array.prototype.forEach.call(hz.querySelectorAll('.joy-hzt'), function (sp) {
      var f = +sp.dataset.f;
      sp.style.left = (freqPos(f) * S.bw) + 'px';
    });
  }
  var _sz = 0;
  function schedSize() { if (_sz) return; _sz = requestAnimationFrame(function () { _sz = 0; size(); }); }   // 同一帧内合并多次尺寸变化
  // 窄窗口时先把指标数字 / 标题行字号调小，免得显示不全。按“框内可用宽度 ÷ 最宽内容的 em 数”估算，只会缩小，不会放大。
  function fitNums() {
    var v = $('#view-nowplaying'), inf = $('#joy-info'); if (!v || !inf) return;
    var iw = inf.clientWidth; if (iw < 60) return;
    var cs = getComputedStyle(inf), cols = (cs.gridTemplateColumns || '').split(' ').length || 5, gap = parseFloat(cs.columnGap) || 10;
    var box = (iw - gap * (cols - 1)) / cols, inner = box - 24;                 // 框左右各 12px 内边距
    var unit = window.innerWidth > 1300 ? 36 : 0;                                // 宽窗口时数字后面带小单位（LUFS≈ / dB）
    var big = Math.max(11, Math.min(32, (inner - unit) / 2.8));                  // 最宽数字约 4.6 个字符 ≈ 2.8em
    var vh = parseFloat(getComputedStyle(v).getPropertyValue('--jvh')) || 9;
    big = Math.min(big, Math.max(22, Math.min(32, vh * 3.4)));
    var hd = Math.max(8.5, Math.min(11, (inner - 8) / 5.8));                    // 标题行：“Loud -25.2”约 5.8em
    v.style.setProperty('--jnum', big.toFixed(1) + 'px'); v.style.setProperty('--jh', hd.toFixed(1) + 'px');
  }
  var _ntT = 0;
  function size() {
    var _v = $('#view-nowplaying');                     // 调整过程中关掉位移缓动：对齐要按真实布局量，缓动途中量到的是中间值
    if (_v) { _v.classList.add('joy-nt'); clearTimeout(_ntT); _ntT = setTimeout(function () { _v.classList.remove('joy-nt'); }, 200); }
    S.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    var set = function (c, kw, kh) {
      if (!c) return;
      var r = c.getBoundingClientRect();
      var w = Math.max(0, Math.round(r.width)), h = Math.max(0, Math.round(r.height));
      c.width = Math.max(1, Math.round(w * S.dpr)); c.height = Math.max(1, Math.round(h * S.dpr));
      S[kw] = w; S[kh] = h;
    };
    applyMode();
    var _v = $('#view-nowplaying'); if (_v) _v.style.setProperty('--jvh', (_v.getBoundingClientRect().height / 100) + 'px');   // 1% 的屏幕高度
    var pnl = $('#joy-panel'), slot = $('#joy-prog-slot'), vw = $('#view-nowplaying'), vslot = $('#joy-vol-slot'), plotEl = $('.joy-plot');
    if (vslot && plotEl) {                                   // 频谱底线下沉到音量条中线：频谱从音量条那里“长出来”
      vslot.style.marginTop = '';
      var vb0 = $('#volumeBar'), vr0 = (vb0 || vslot).getBoundingClientRect(), pr0 = plotEl.getBoundingClientRect();
      var dy0 = (vr0.top + vr0.height / 2) - pr0.bottom;
      if (isFinite(dy0) && dy0 > 0) vslot.style.marginTop = (-Math.round(dy0)) + 'px';
    }
    if (S.tc && pnl && slot && vw) {
      var pr = pnl.getBoundingClientRect(), sr = slot.getBoundingClientRect();
      var vb = $('#volumeBar'), vc = vb ? (vb.getBoundingClientRect().top + vb.getBoundingClientRect().height / 2) : pr.bottom;
      var d = vc - sr.top, F0 = 0.94;                        // F0：地形最近一排所在的画布高度比例
      if (d > 40) {
        var vert = vw.dataset.joyOrient === 'vertical';
        var vwr = vw.getBoundingClientRect();
        var hm = vert ? (vc - vwr.top - vwr.height / 3) / (F0 - 0.09) : d / F0;   // 0.09：最远一排线条低于画布顶部的比例   // 上下：山脉顶端升到屏幕高度的 2/3 处（可压到文字、CD 下方）                  // 左右：山脉顶端不超过进度条；
        S.tc.style.bottom = 'auto'; S.tc.style.height = Math.round(hm) + 'px';
        S.tc.style.top = Math.round(vc - F0 * hm - pr.top) + 'px';
        if (plotEl) { var pl = plotEl.getBoundingClientRect(); S.tc.style.right = 'auto'; S.tc.style.left = Math.round(pl.left - pr.left) + 'px'; S.tc.style.width = Math.round(pl.width) + 'px'; }   // 山脉左右范围收在频谱 / 喇叭起点内
      }
    }
    set(S.tc, 'tw', 'th'); set(S.bc, 'bw', 'bh');
    fitNums(); layoutHz(); alignJoy(); S.dirty = true;
  }
  function alignJoy() {
    var vw = $('#view-nowplaying'), nm = $('.np-main', vw), inf = $('#joy-info'), plot = $('.joy-plot'), tr = $('.np-transport', vw), vs = $('#joy-vol-slot');
    if (inf) {
      inf.style.transform = 'none';
      if (S.infoOn && plot && vw && vw.dataset.joyOrient !== 'vertical') {   // 纵向：指标框紧贴在频谱上方，不下移
        var ir = inf.getBoundingClientRect(), pr = plot.getBoundingClientRect();
        var dy = pr.top + pr.height * (-10 / DB_FLOOR) - ir.bottom;   // 下沿对齐 -10 dB 线
        if (isFinite(dy) && dy > 0) inf.style.transform = 'translateY(' + Math.round(dy) + 'px)';
      }
    }
    if (vw && vw.dataset.joyOrient === 'vertical') {         // 纵向：最外圈碰到窗口左右 / 上边沿就开始缩小 CD，不让圆弧跑到屏外
      var cvv = $('#cover-art', vw), vr0 = vw.getBoundingClientRect();
      vw.style.removeProperty('--jcd');
      if (cvv && vw.dataset.joyFrame === '1') {
        var M0 = 6, RK = 0.93, hh = cvv.getBoundingClientRect().height, lim = (vr0.width - 2 * M0) / (2 * RK);
        if (hh > lim) { hh = lim; vw.style.setProperty('--jcd', Math.round(hh) + 'px'); }
        var topOver = function (h) {
          vw.style.setProperty('--jcd', Math.round(h) + 'px');
          var cr = cvv.getBoundingClientRect();
          return (vr0.top + M0) - (cr.top + cr.height / 2 - RK * cr.height);   // 最外圈上沿超出窗口的量（>0 = 超出）
        };
        if (topOver(hh) > 1) {                              // 二分找“刚好不超出”的最大 CD 尺寸
          var lo = 90, hi = hh;
          for (var q = 0; q < 7; q++) { var mid = (lo + hi) / 2; if (topOver(mid) > 1) hi = mid; else lo = mid; }
          topOver(lo);
        }
      }
    }
    if (vw) {                                                // 纵向：曲目信息 / CD 的下移量不能压到进度条，空间不够时按比例收回
      var vert2 = vw.dataset.joyOrient === 'vertical' && S.infoOn, ia = $('.np-info-area', vw), ps2 = $('#joy-prog-slot');
      vw.style.setProperty('--jk', '1');
      if (vert2 && ia && ps2) {
        var jvh = parseFloat(getComputedStyle(vw).getPropertyValue('--jvh')) || 0, s10 = 10 * jvh;
        if (s10 > 1) {
          var b0 = ia.getBoundingClientRect().bottom - s10, avail = ps2.getBoundingClientRect().top - 14 - b0;
          vw.style.setProperty('--jk', String(Math.max(0, Math.min(1, avail / s10)).toFixed(3)));
        }
      }
    }
    if (nm) {
      var horiz = vw && vw.dataset.joyOrient !== 'vertical';
      nm.style.transform = 'none';
      var ps = $('#joy-prog-slot'), cv = $('#cover-art', vw), rg = $('.joy-rings', cv || vw);
      if (horiz && ps && cv && tr && vs) {
        var W = vw.getBoundingClientRect().width, Hh = vw.getBoundingClientRect().height;
        var ringOn = vw.dataset.joyFrame === '1' && rg;
        var K = ringOn ? 0.43 : 0;                         // 最外圈上沿高出封面顶部 0.43 倍封面高
        vw.style.removeProperty('--jgap');
        var g0 = parseFloat(getComputedStyle(cv).marginBottom) || 0;
        var span = vs.getBoundingClientRect().bottom - ps.getBoundingClientRect().top;
        for (var it = 0; it < 2; it++) {
          var c0 = cv.getBoundingClientRect(), t0 = tr.getBoundingClientRect(), h0 = c0.height;
          var F = (t0.bottom - c0.top) - h0;
          var h = (span - F) / (1 + K);
          h = Math.max(110, Math.min(h, W * 0.25, (150 + 0.14 * Hh) * 1.12));   // 放大窗口时 CD 增长放缓，富余给间距
          vw.style.setProperty('--jcd', Math.round(h) + 'px');
        }
        var c1 = cv.getBoundingClientRect(), t1 = tr.getBoundingClientRect();
        var top1 = c1.top - K * c1.height;                  // 最外圈上沿
        var slack = span - (t1.bottom - top1);
        if (slack > 2) {                                    // 有富余：加大 CD 与曲目信息的间距，下沿仍对齐音量
          vw.style.setProperty('--jgap', Math.round(Math.min(g0 + slack, g0 + 260)) + 'px');
          c1 = cv.getBoundingClientRect(); t1 = tr.getBoundingClientRect(); top1 = c1.top - K * c1.height;
        }
        var d2 = ps.getBoundingClientRect().top - top1;
        if (isFinite(d2) && Math.abs(d2) > 1) nm.style.transform = 'translateY(' + Math.round(d2) + 'px)';
      } else if (vw) { vw.style.removeProperty('--jgap'); }   // 纵向的 --jcd 在上面单独处理
    }
  }
  function applyMode() {
    var v = $('#view-nowplaying'); if (!v) return;
    var r = v.getBoundingClientRect(), W = r.width, H = r.height;
    var o = getSet('fb2k_joy_orient', 'vertical');
    var ori = o === 'vertical' || o === 'horizontal' || o === 'reverse' ? o : (W > H * 1.35 ? 'horizontal' : 'vertical');
    var im = getSet('fb2k_joy_info', 'auto');
    var pw = ori === 'vertical' ? W : W * 0.5;
    var hy = v.dataset.joyInfo === '1' ? 30 : 0;                 // 回差：显示后要缩小 30px 才收起，避免在临界处闪动
    var big = (ori !== 'vertical' ? (H >= 520 - hy && pw >= 560 - hy) : (H >= 720 - hy && pw >= 760 - hy));
    var info = (im === 'on' && pw >= 480) || (im === 'auto' && big);
    var fr = getSet('fb2k_joy_frame', 'true') !== 'false';
    v.dataset.joyOrient = ori; v.dataset.joyInfo = info ? '1' : '0'; v.dataset.joyFrame = fr ? '1' : '0';
    S.infoOn = info;
    if (S.active) { if (info) startMeter(); else stopMeter(); }
  }

  /* ---------- 频谱数据 ---------- */
  function norm(v) {
    if (S.scale === 'weighted') return Math.min(1, Math.max(0, v));
    return Math.min(1, Math.max(0, (v - S.dbFloor) / -S.dbFloor));
  }
  function startSpectrum() {
    if (S.subId || S.subPending) return;
    S.subPending = true;
    var token = ++S.subToken;
    inv('audio.subscribeSpectrum', { bands: BANDS, fps: 30, scale: 'db', fftSize: 4096, minFrequency: FMIN, maxFrequency: S.fmaxReq || 22500, event: EVT }).then(function (r) {
      S.subPending = false;
      if (token === S.subToken && S.active && (!r || !r.success) && (S.fmaxReq || 22500) > 20000) {   // 主机不接受 22.5 kHz 时退回 20 kHz
        S.fmaxReq = 20000; S.fmax = 20000; buildHzTicks(); S.histCount = 0; startSpectrum(); return;
      }
      if (token !== S.subToken || !S.active) {
        if (r && r.success) inv('audio.unsubscribeSpectrum', { subscriptionId: r.subscriptionId }).catch(function () {});
        return;
      }
      if (!r || !r.success) return;
      S.subId = r.subscriptionId || true; S.scale = r.scale || 'db';
      var fm2 = +r.maxFrequency > FMIN ? +r.maxFrequency : (S.fmaxReq || 22500);
      if (fm2 !== S.fmax) { S.fmax = fm2; buildHzTicks(); S.histCount = 0; }
      S.unsub = window.onEvent(EVT, function (p) {
        var a = p && p.spectrum; if (!a || typeof a.length !== 'number') return;
        var n = a.length;
        for (var i = 0; i < BANDS; i++) {
          var src = n === BANDS ? a[i] : a[Math.min(n - 1, Math.floor(i * n / BANDS))];
          S.raw[i] = norm(+src);
        }
      });
    }).catch(function () { S.subPending = false; });
  }
  function stopSpectrum() {
    S.subToken++;
    if (S.unsub) { try { S.unsub(); } catch (e) {} S.unsub = null; }
    if (S.subId && S.subId !== true) inv('audio.unsubscribeSpectrum', { subscriptionId: S.subId }).catch(function () {});
    S.subId = null; S.subPending = false;
    S.raw.fill(0);
  }

  /* ---------- 绘制 ---------- */
  // 把任意 CSS 颜色解析成 [r,g,b]，再按比例混合；用来让山脊越高越向文字色偏亮（只在强调色和文字色之间过渡，不引入新色相）
  var _cc = null, _colCache = {};
  function rgbOf(str) {
    if (_colCache[str]) return _colCache[str];
    var rgb = null;
    try {
      if (!_cc) _cc = document.createElement('canvas').getContext('2d');
      _cc.fillStyle = '#000'; _cc.fillStyle = str;
      var s = _cc.fillStyle, m;
      if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s))) rgb = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
      else if ((m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(s))) rgb = [+m[1], +m[2], +m[3]];
    } catch (e) {}
    return (_colCache[str] = rgb);
  }
  function mixCol(a, b, t) {
    var A = rgbOf(a), B = rgbOf(b); if (!A || !B) return a;
    return 'rgb(' + Math.round(A[0] + (B[0] - A[0]) * t) + ',' + Math.round(A[1] + (B[1] - A[1]) * t) + ',' + Math.round(A[2] + (B[2] - A[2]) * t) + ')';
  }
  function readAccent(now) {
    if (now - S.accentAt < 500) return;
    S.accentAt = now;
    var v = getComputedStyle(document.documentElement).getPropertyValue('--accent-primary').trim();
    if (v) S.accent = v;
    var hv = getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim();
    S.hi = hv || '#ffffff';
    S.peakCol = mixCol(S.accent, S.hi, PEAK_MIX);
    var A = rgbOf(S.accent), B = rgbOf(S.hi);
    S.accRGB = A; S.pkRGB = (A && B) ? [A[0] + (B[0] - A[0]) * PEAK_MIX, A[1] + (B[1] - A[1]) * PEAK_MIX, A[2] + (B[2] - A[2]) * PEAK_MIX].map(Math.round) : null;
    var op = NaN;
    try { op = parseFloat(window.FPrismStorage && window.FPrismStorage.getItem('fb2k_spec_opacity')); } catch (e) {}
    S.opacity = isFinite(op) ? 0.5 + 0.5 * Math.min(1, Math.max(0, op)) : 1;   // 频谱透明度设置（柔化后）
  }
  function pushRow() {
    S.histHead = (S.histHead + ROWS - 1) % ROWS;
    var row = S.hist[S.histHead]; S.histCount = Math.min(ROWS, S.histCount + 1);
    for (var x = 0; x < PTS; x++) {
      var f = Math.min(BANDS - 1, Math.max(0, Math.log(posFreq(x / (PTS - 1)) / FMIN) / Math.log(S.fmax / FMIN) * (BANDS - 1))), i0 = Math.floor(f), i1 = Math.min(BANDS - 1, i0 + 1), t = f - i0;
      row[x] = S.lvl[i0] * (1 - t) + S.lvl[i1] * t;
    }
  }
  function drawTerrain() {
    var c = S.tc, W = S.tw, H = S.th; if (!c || W < 10 || H < 10) return;
    var ctx = c.getContext('2d');
    ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var rowsN = S.histCount || (S.ref ? ROWS : 0);               // 还没有数据时，开着辅助线也画出平坦的底面和两条线
    if (!rowsN) return;
    var horizon = H * 0.16, r = Math.max(1, ROWS - 1);
    ctx.lineJoin = 'round'; ctx.strokeStyle = S.accent; ctx.lineWidth = 1.1;
    var xs = new Float32Array(PTS), ys = new Float32Array(PTS);
    var rpx = [null, null], rpy = [0, 0];                       // 辅助线：上一行（更远一行）的落点
    for (var e = Math.min(rowsN, ROWS) - 1; e >= 0; e--) {
      var near = Math.max(0, 1 - e / r);
      var base = horizon + (H * 0.94 - horizon) * near * near;
      var width = W * (0.62 + 0.38 * near);
      var amp = 0.42 * H * (0.45 + 0.55 * near);
      var alpha = 0.10 + 0.34 * near;
      var row = S.hist[(S.histHead + e) % ROWS], left = (W - width) / 2;
      for (var x = 0; x < PTS; x++) {
        var u = x / (PTS - 1), taper = Math.pow(Math.sin(Math.PI * u), 0.45);
        xs[x] = left + u * width; ys[x] = base - amp * row[x] * taper;
      }
      // 辅助线（16 kHz / 20 kHz）：画在山脉无起伏时的底面上，再被近处的山遮挡；某频率以上没有起伏的地方线条完整可见
      if (S.ref) {
        ctx.globalCompositeOperation = 'source-over'; ctx.strokeStyle = S.accent; ctx.fillStyle = S.accent; ctx.lineWidth = 1.2;
        for (var rk = 0; rk < 2; rk++) {
          var mx = left + Math.min(1, freqPos(REF_F[rk])) * width;
          ctx.globalAlpha = (0.35 + 0.4 * near) * (S.opacity || 1);
          if (rpx[rk] != null) { ctx.beginPath(); ctx.moveTo(rpx[rk], rpy[rk]); ctx.lineTo(mx, base); ctx.stroke(); }
          else { ctx.font = '10px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(REF_TXT[rk], Math.min(W - 14, mx), base - 4); }
          rpx[rk] = mx; rpy[rk] = base;
        }
        ctx.lineWidth = 1.1;
      }
      // 遮挡：擦除本行折线以下已画的远处线条（窗口半透明时也成立）
      var pth = new Path2D(); pth.moveTo(xs[0], ys[0]);          // 折线只构造一次，擦除和描线共用
      for (var q = 1; q < PTS; q++) pth.lineTo(xs[q], ys[q]);
      var ep = new Path2D(pth); ep.lineTo(xs[PTS - 1], H + 2); ep.lineTo(xs[0], H + 2); ep.closePath();
      ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 1;
      ctx.fill(ep);
      ctx.globalCompositeOperation = 'source-over';
      var opc = S.opacity || 1;
      if (S.accRGB && S.pkRGB) {                                   // 越高越亮、越不透明：沿竖直方向从（远淡近浓的）强调色渐变到偏亮的颜色，透明度写在渐变里
        var sg = ctx.createLinearGradient(0, base, 0, base - amp * 0.5), A0 = S.accRGB, P0 = S.pkRGB;
        sg.addColorStop(0, 'rgba(' + A0[0] + ',' + A0[1] + ',' + A0[2] + ',' + (alpha * opc).toFixed(3) + ')');
        sg.addColorStop(1, 'rgba(' + P0[0] + ',' + P0[1] + ',' + P0[2] + ',' + Math.min(1, alpha * PEAK_ALPHA * opc).toFixed(3) + ')');
        ctx.globalAlpha = 1; ctx.strokeStyle = sg;
      } else { ctx.globalAlpha = alpha * opc; ctx.strokeStyle = S.accent; }
      ctx.stroke(pth);
    }
    ctx.globalAlpha = 1;
  }
  function drawBands(dt) {
    var c = S.bc, W = S.bw, H = S.bh; if (!c || W < 10 || H < 4) return;
    var ctx = c.getContext('2d');
    ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var pitch = W / BANDS, bw = Math.max(1, pitch - (pitch > 6 ? 2 : 1));
    var g = ctx.createLinearGradient(0, H, 0, 0);
    g.addColorStop(0, 'rgba(255,255,255,0.18)'); g.addColorStop(1, S.accent);
    // 柱的划分跟着横坐标走：对数时直接用主机给的对数分段；线性时重新分成等宽的柱（每根柱取它覆盖的频率范围里的最大值，窄于一个分段时在相邻分段间插值）
    var lv = S.lvl, pk = S.peak;
    if (S.xmode === 'lin') {
      if (!S.lvlLin || S.lvlLin.length !== BANDS) { S.lvlLin = new Float32Array(BANDS); S.peakLin = new Float32Array(BANDS); }
      var span = Math.log(S.fmax / FMIN), nb1 = BANDS - 1;
      for (var j0 = 0; j0 < BANDS; j0++) {
        var b0 = Math.min(nb1, Math.max(0, Math.log(posFreq(j0 / BANDS) / FMIN) / span * nb1)), b1 = Math.min(nb1, Math.max(0, Math.log(posFreq((j0 + 1) / BANDS) / FMIN) / span * nb1));
        if (b1 - b0 <= 1) {
          var bm = (b0 + b1) / 2, k0 = Math.floor(bm), k1 = Math.min(nb1, k0 + 1), tt = bm - k0;
          S.lvlLin[j0] = S.lvl[k0] * (1 - tt) + S.lvl[k1] * tt; S.peakLin[j0] = S.peak[k0] * (1 - tt) + S.peak[k1] * tt;
        } else {
          var mv = 0, mp = 0;
          for (var k = Math.ceil(b0); k <= Math.floor(b1); k++) { if (S.lvl[k] > mv) mv = S.lvl[k]; if (S.peak[k] > mp) mp = S.peak[k]; }
          S.lvlLin[j0] = mv; S.peakLin[j0] = mp;
        }
      }
      lv = S.lvlLin; pk = S.peakLin;
    }
    ctx.beginPath();
    for (var i = 0; i < BANDS; i++) { var h = Math.round(lv[i] * H); if (h > 0) ctx.rect(i * pitch, H - h, bw, h); }
    // 底色：主题强调色半透明，浅色 / 中性配色下柱子也看得见；上面再叠原来的渐变
    ctx.globalAlpha = 0.42; ctx.fillStyle = S.accent; ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.fill();
    ctx.fillStyle = S.accent;
    for (var j = 0; j < BANDS; j++) {
      var ph = Math.round(pk[j] * H);
      if (ph > 1) ctx.fillRect(j * pitch, Math.max(0, H - ph - 3), bw, 2);
    }
  }
  /* ---------- 音色图（与 Stereo 左右对应）：低 / 中 / 高三频段占比 → 三角形里的一个点，带渐隐拖尾 ---------- */
  var TN = { tc: null, x: 0.5, y: 0.6, px: null, py: null, w: 0, h: 0, col: '#888', colT: 0 };
  function toneReset() { if (TN.tc) TN.tc.getContext('2d').clearRect(0, 0, TN.tc.width, TN.tc.height); TN.px = TN.py = null; TN.mx = TN.my = null; }
  function toneTick(now) {
    var vw = $('#view-nowplaying'); if (!vw || vw.getAttribute('data-joy-info') !== '1') return;
    var c = $('#joy-tone'); if (!c) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
    if (W < 20 || H < 20) return;
    if (!TN.tc) TN.tc = document.createElement('canvas');
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; TN.tc.width = W; TN.tc.height = H; TN.px = TN.py = null; }
    if (now - TN.colT > 1500) { TN.colT = now; TN.col = (getComputedStyle(c).getPropertyValue('--text-secondary') || '').trim() || '#888'; }
    // 三频段能量：20–200 / 200–2k / 2k–20k Hz（对数分布的频段平均分成三份）；按约 −4.5 dB/oct 的音乐平均谱做补偿，让常见音乐落在中间附近
    var nb = BANDS, i1 = Math.round(nb / 3), i2 = Math.round(2 * nb / 3), e = [0, 0, 0], tot = 0;
    for (var i = 0; i < nb; i++) { var v = S.lvl[i]; tot += v; e[i < i1 ? 0 : (i < i2 ? 1 : 2)] += Math.pow(10, (v - 1) * 4.8) / (i < i1 ? i1 : (i < i2 ? i2 - i1 : nb - i2)); }
    var live = tot / nb > 0.02, ctx = c.getContext('2d'), tctx = TN.tc.getContext('2d');
    // 三角形：左下 = 低，右下 = 高，上 = 中
    var ax = W * 0.5, ay = H * 0.25, bx = W * 0.12, by = H * 0.86, cx = W * 0.88, cy = by;
    if (live) {
      var a0 = e[0], a1 = e[1] * 3, a2 = e[2] * 10, sm = a0 + a1 + a2 || 1;
      var px = (a0 * bx + a1 * ax + a2 * cx) / sm, py = (a0 * by + a1 * ay + a2 * cy) / sm;
      // 自适应居中：减去 60% 的“这首歌近期平均位置相对中心的偏移”，免得整首歌都挤在某个角上；剩下的 40% 保留，不同歌的整体偏向仍看得出来
      var gx0 = (ax + bx + cx) / 3, gy0 = (ay + by + cy) / 3;
      if (TN.mx == null) { TN.mx = px; TN.my = py; }
      TN.mx += (px - TN.mx) * 0.004; TN.my += (py - TN.my) * 0.004;
      px -= 0.6 * (TN.mx - gx0); py -= 0.6 * (TN.my - gy0);
      px = Math.max(Math.min(bx, ax) , Math.min(cx, px)); py = Math.max(ay, Math.min(by, py));
      TN.tilt = Math.max(-1, Math.min(1, (px - gx0) / (W * 0.38)));      // 偏向高频为正、偏向低频为负，供圈的明暗 / 色温使用
      if (TN.px == null) { TN.px = px; TN.py = py; }
      var nx = TN.px + (px - TN.px) * 0.3, ny = TN.py + (py - TN.py) * 0.3;
      tctx.globalCompositeOperation = 'source-over'; tctx.globalAlpha = 0.75; tctx.strokeStyle = S.accent; tctx.lineWidth = 1.5 * dpr; tctx.lineCap = 'round';
      tctx.beginPath(); tctx.moveTo(TN.px, TN.py); tctx.lineTo(nx, ny); tctx.stroke(); tctx.globalAlpha = 1;
      TN.px = nx; TN.py = ny;
    }
    tctx.globalCompositeOperation = 'destination-out'; tctx.fillStyle = 'rgba(0,0,0,0.07)'; tctx.fillRect(0, 0, W, H); tctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = 0.32; ctx.strokeStyle = TN.col; ctx.lineWidth = 1 * dpr;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(cx, cy); ctx.closePath(); ctx.stroke();
    var gx = (ax + bx + cx) / 3, gy = (ay + by + cy) / 3; ctx.globalAlpha = 0.14;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(gx, gy); ctx.moveTo(bx, by); ctx.lineTo(gx, gy); ctx.moveTo(cx, cy); ctx.lineTo(gx, gy); ctx.stroke();
    ctx.globalAlpha = 1; ctx.drawImage(TN.tc, 0, 0);
    if (TN.px != null) { ctx.fillStyle = S.accent; ctx.beginPath(); ctx.arc(TN.px, TN.py, 2.6 * dpr, 0, 6.2832); ctx.fill(); }
  }
  /* ---------- 圈圈随音乐：左右声道 → 两簇刻度；频谱 → 圆点环；进度 / 响度 → 两个亮点 ---------- */
  var RG = { cc: null, cd: null, cdn: null, cdnT: [], cdnV: [], w2: 0.25, neg: 0, pa: 0, pe: 0, dphi: 0, tilt: 0, vol: 1, colT: 0, volT: 0, colS: '', el: null, dots: null, fl: null, fr: null, pg: null, lg: null, L: 0, R: 0, lg_v: 0, dl: null };
  function sa(el, k, v) { var c = el.__c || (el.__c = {}); if (c[k] === v) return; c[k] = v; el.setAttribute(k, v); }   // 值没变就不写 DOM，省样式重算 / 重绘
  function ringTick(now) {
    var vw = $('#view-nowplaying'); if (!vw || vw.getAttribute('data-joy-frame') !== '1') return;
    if (!RG.el || !RG.el.isConnected) {
      RG.el = $('.joy-rings'); if (!RG.el) return;
      RG.dots = [].slice.call(RG.el.querySelectorAll('.dots circle'));
      RG.fl = RG.el.querySelector('.fanL'); RG.fr = RG.el.querySelector('.fanR');
      RG.lg = RG.el.querySelector('.lg');
      RG.lgc = RG.lg && RG.lg.firstChild; RG.dl = [];
      RG.cc = RG.el.querySelector('.cc'); RG.cd = RG.el.querySelector('.cd'); RG.cdn = RG.el.querySelector('.cdn');
      RG.cdnT = RG.cdn ? [].slice.call(RG.cdn.querySelectorAll('line')) : []; RG.cdnV = []; RG.dg = RG.el.querySelector('.dots');
    }
    var live = S.playing, k = function (v, t, up, dn) { return v + (t - v) * (t > v ? up : dn); };
    var tl = 0, tr = 0, tm = 0;
    if (live && M.on) {
      var db = function (x) { return Math.max(0, Math.min(1, (20 * Math.log10((x || 0) + 1e-6) + 50) / 42)); };
      tl = db(M.iL); tr = db(M.iR);
      var b = M.blocks && M.blocks[M.blocks.length - 1];
      if (b) tm = Math.max(0, Math.min(1, (lufs(b.ms) + 40) / 32));
    }
    RG.L = k(RG.L, tl, 0.5, 0.12); RG.R = k(RG.R, tr, 0.5, 0.12); RG.lg_v = k(RG.lg_v, tm, 0.3, 0.08);
    if (RG.fl) { sa(RG.fl, 'opacity', (0.3 + 0.7 * RG.L).toFixed(3)); sa(RG.fl, 'stroke-width', (0.6 + 2.0 * RG.L).toFixed(2)); }
    if (RG.fr) { sa(RG.fr, 'opacity', (0.3 + 0.7 * RG.R).toFixed(3)); sa(RG.fr, 'stroke-width', (0.6 + 2.0 * RG.R).toFixed(2)); }
    // 圆点：每个点各取自己那一段频段的最大值（200 段 → 90 点，基本不丢数据）
    var nb = BANDS;
    for (var i = 0; i < RING_N; i++) {
      var lo = Math.floor(i / RING_N * nb), hi = Math.max(lo + 1, Math.ceil((i + 1) / RING_N * nb)), m = 0;
      for (var q = lo; q < hi && q < nb; q++) if (S.lvl[q] > m) m = S.lvl[q];
      m = Math.min(1, m * 1.15);
      m = k(RG.dl[i] || 0, m, 0.75, 0.3); RG.dl[i] = m;
      var c1 = RG.dots[i];
      if (c1) {
        var a1 = Math.PI + (i + 0.5) / RING_N * 2 * Math.PI, rr1 = 68.5 + RING_KICK * m;     // 圆点随电平向外“蹦”出去，而不只是变大
        sa(c1, 'cx', (rr1 * Math.sin(a1)).toFixed(2)); sa(c1, 'cy', (-rr1 * Math.cos(a1)).toFixed(2));
        sa(c1, 'r', (0.6 + 3.6 * m).toFixed(2)); sa(c1, 'opacity', (0.25 + 0.75 * m).toFixed(2));
      }
    }
    // 转动：哪个声道强就往哪边转（右强顺时针、左强逆时针），差得越多转得越快
    var dtp = RG.t ? Math.min(100, now - RG.t) : 0; RG.t = now;
    var wt = live ? Math.max(-720, Math.min(720, (RG.R - RG.L) * 1800)) : 0;
    RG.w = k(RG.w || 0, wt, 0.2, 0.12);
    RG.phi = ((RG.phi || 0) + RG.w * dtp / 1000) % 360;
    if (RG.dg) sa(RG.dg, 'transform', 'rotate(' + RG.phi.toFixed(2) + ')');
    // 响度亮点：从底部起顺时针走完一圈，既指示播放进度（起点在底、终点回到底），又随瞬时响度变大变亮
    var dur = S.dur || 0, pos = S.pos + (live ? (now - S.posAt) / 1000 : 0);
    var ang = dur > 0 ? Math.max(0, Math.min(1, pos / dur)) * 360 : 0;
    if (RG.lg) { sa(RG.lg, 'transform', 'rotate(' + ang.toFixed(2) + ')'); }
    if (RG.lgc) { sa(RG.lgc, 'r', (1.2 + 4.2 * Math.pow(RG.lg_v, 1.6)).toFixed(2)); sa(RG.lgc, 'opacity', (0.35 + 0.65 * RG.lg_v).toFixed(2)); }
    ringExtras(now, live);
  }
  /* ---------- 圈圈的其它联动：声场宽度 / 相关度、峰值、剩余时间、音色明度 / 色温、音量 ---------- */
  var _accProbe = null, _accCache = { k: '', r: 0, g: 0, b: 0 };
  function accentRGB() {
    if (_accCache.k === S.accent) return _accCache;
    if (!_accProbe) { _accProbe = document.createElement('i'); _accProbe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden'; document.body.appendChild(_accProbe); }
    _accProbe.style.color = S.accent || '#e8405a';
    var m = /(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)/.exec(getComputedStyle(_accProbe).color) || [0, 232, 64, 90];
    _accCache = { k: S.accent, r: +m[1], g: +m[2], b: +m[3] }; return _accCache;
  }
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255; var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, h = 0, s = 0, d = mx - mn;
    if (d > 1e-6) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? ((g - b) / d + (g < b ? 6 : 0)) : (mx === g ? (b - r) / d + 2 : (r - g) / d + 4); h *= 60;
    }
    return [h, s, l];
  }
  // 反相警示色：取主题色的"邻补色"（色相转 160°），所以主题色是红色时是青绿、是蓝色时是橙黄，永远和主题色拉得开又不突兀；中性灰主题用琥珀色
  var _wk = '', _wv = '#ffb040';
  function warnColor() {
    var a = accentRGB(); if (_wk === a.k) return _wv; _wk = a.k;
    var h = rgb2hsl(a.r, a.g, a.b);
    _wv = h[1] < 0.12 ? 'hsl(38,90%,58%)' : 'hsl(' + ((h[0] + 160) % 360).toFixed(0) + ',' + Math.round(Math.max(65, h[1] * 100)) + '%,' + Math.round(Math.min(68, Math.max(52, h[2] * 100 + 6))) + '%)';
    return _wv;
  }
  function ringExtras(now, live) {
    var kk = function (v, t, up, dn) { return v + (t - v) * (t > v ? up : dn); }, cl = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
    // 1. 声场宽度 → 外圈（r≈84.5–91.5）整圈随宽度扩张；相关度为负（反相）→ 该圈转红
    var s2 = M.ll + M.rr, wT = 0.25, cT = 1;
    if (live && M.on && s2 > 1e-9) { wT = (s2 - 2 * M.lr) / (2 * s2); cT = M.lr / Math.sqrt(M.ll * M.rr + 1e-12); }
    RG.w2 = kk(RG.w2, wT, 0.12, 0.06); if (RG.wm == null) RG.wm = RG.w2; RG.wm += (RG.w2 - RG.wm) * 0.004;
    // 反相往往一闪而过：用"当前这一帧"的瞬时相关度（不经 300ms 衰减平滑），一出现立刻点亮，再退回（约 0.5 秒），像峰值保持
    var cI = live && M.on && M.cInst != null ? Math.min(cT, M.cInst) : cT, nT = cl((-cI - 0.05) / 0.4, 0, 1);
    var edt = RG.t2 ? Math.min(200, now - RG.t2) : 67; RG.t2 = now;
    RG.neg = nT > RG.neg ? RG.neg + (nT - RG.neg) * 0.95 : RG.neg * Math.exp(-edt / 170);   // 与帧率无关：约 0.5 秒褪到 5%
    if (RG.cc) {
      // 一半看绝对宽度，一半看相对这首歌平均宽度的起伏，这样不同的歌都能看出动静
      var wa = cl((RG.w2 - 0.05) / 0.35, 0, 1), wr = cl(0.5 + (RG.w2 - RG.wm) / 0.16, 0, 1), ws = 0.5 * wa + 0.5 * wr;
      var rr0 = 78 + 15 * ws, per = 2 * Math.PI * rr0 / 8, dash = per * 0.8;
      sa(RG.cc, 'r', rr0.toFixed(2));
      sa(RG.cc, 'stroke-dasharray', dash.toFixed(1) + ' ' + (per - dash).toFixed(1));
      sa(RG.cc, 'stroke-width', (0.6 + 0.7 * ws).toFixed(2));
      var wc = warnColor();
      sa(RG.cc, 'stroke', RG.neg > 0.04 ? 'color-mix(in srgb, ' + wc + ' ' + Math.round(100 * RG.neg) + '%, currentColor)' : 'currentColor');
      sa(RG.cc, 'opacity', (0.4 + 0.5 * RG.neg + 0.15 * ws).toFixed(2));
    }
    // 2. 峰值 → 最外圈（r=93）：瞬时峰值高出近期平均就亮一下并往前“踢”一小格，压得很死的歌几乎不动
    var pkv = live && M.on && M.iPk > 1e-5 ? cl((20 * Math.log10(M.iPk) + 36) / 36, 0, 1) : 0;
    RG.pa += (pkv - RG.pa) * 0.04;
    var tr = live ? Math.max(0, pkv - RG.pa - 0.03) : 0;
    RG.pe = kk(RG.pe, cl(tr * 5, 0, 1), 0.8, 0.12); RG.dphi = (RG.dphi + tr * 40) % 360;
    if (RG.cd) { sa(RG.cd, 'opacity', (0.3 + 0.7 * RG.pe).toFixed(2)); sa(RG.cd, 'transform', 'rotate(' + RG.dphi.toFixed(1) + ')'); }
    // 3. 剩余时间 → 最后 30 秒：30 根刻度，每秒熄灭一根（从最后一根往回）
    if (RG.cdn) {
      var dur = S.dur || 0, pos = S.pos + (live ? (now - S.posAt) / 1000 : 0), rem = dur > 0 ? Math.max(0, dur - pos) : 99, on = rem <= 30;
      sa(RG.cdn, 'opacity', on ? '1' : '0');
      if (on) {
        var fl = Math.floor(rem);
        for (var q = 0; q < 30; q++) {
          var o = q < fl ? 0.9 : (q === fl ? 0.2 + 0.7 * (rem - fl) : 0.1), t = RG.cdnT[q];
          if (t && RG.cdnV[q] !== o.toFixed(2)) { RG.cdnV[q] = o.toFixed(2); sa(t, 'opacity', RG.cdnV[q]); }
        }
      }
    }
    // 4. 音色 → 明度 / 色温：低频多 → 偏暗、偏暖；高频多 → 偏亮、偏冷；中性灰主题只变明度
    RG.tilt = kk(RG.tilt, live ? (TN.tilt || 0) : 0, 0.05, 0.03);
    if (now - RG.colT > 120 && RG.el) {
      RG.colT = now;
      var a = accentRGB(), hsl = rgb2hsl(a.r, a.g, a.b), H = hsl[0], Sx = hsl[1], Lx = hsl[2], tl = RG.tilt, col;
      var bh = null, bs = 0, bl = 0;
      if (Sx < 0.12) col = 'hsl(0,0%,' + (cl(Lx + tl * 0.14, 0.12, 0.92) * 100).toFixed(1) + '%)';
      else {
        var tgt = tl < 0 ? 30 : 215, d = ((tgt - H + 540) % 360) - 180;
        bh = (H + d * Math.abs(tl) * 0.14 + 360) % 360; bs = Sx * 100; bl = cl(Lx + tl * 0.05, 0.1, 0.9) * 100;
        col = 'hsl(' + bh.toFixed(1) + ',' + bs.toFixed(1) + '%,' + bl.toFixed(1) + '%)';
      }
      if (col !== RG.colS) {
        RG.colS = col; RG.el.style.color = col;
        // 由内到外各圈取不同色相（围绕当前圈色 ±RING_HUE_SPAN/2）；中性灰主题不加色相，各圈沿用同一个灰
        if (!RG.shade) {
          var q1 = function (s) { return RG.el.querySelector(s); };
          RG.shade = [[q1('.r0'), 56], [q1('.rot.a'), 59.5], [q1('.lg'), 63.5], [q1('.dots'), 68.5], [q1('.rot.b'), 75], [q1('.fanL'), 83], [q1('.fanR'), 83], [q1('.rot.c'), 88], [q1('.cdn'), 90.5], [q1('.rot.d'), 93]];
        }
        RG.shade.forEach(function (sh) {
          if (!sh[0]) return;
          sh[0].style.color = bh == null || !RING_HUE_SPAN ? '' : 'hsl(' + ((bh + ((sh[1] - 56) / 37 - 0.5) * RING_HUE_SPAN + 360) % 360).toFixed(1) + ',' + bs.toFixed(1) + '%,' + bl.toFixed(1) + '%)';
        });
      }
    }
    // 5. 音量 → 整体亮度（音量越小圈越淡，下限约 35%）
    if (now - RG.volT > 250 && RG.el) {
      RG.volT = now; var vt = document.getElementById('volumeText'), vv = vt ? parseInt(vt.textContent, 10) : NaN;
      RG.volTarget = isFinite(vv) ? cl(vv / 100, 0, 1) : 1;
    }
    RG.vol = kk(RG.vol, RG.volTarget == null ? 1 : RG.volTarget, 0.1, 0.1);
    if (RG.el) RG.el.style.opacity = (0.35 + 0.65 * Math.pow(RG.vol, 0.6)).toFixed(3);
  }
  var FPS_GAP = 1000 / readFps() - 3;
  function frame(now) {
    S.raf = 0;
    if (!S.active) return;
    S.raf = requestAnimationFrame(frame);
    if (document.hidden) return;
    var dt = now - S.lastFrame;
    if (dt < FPS_GAP) return;                // 帧率上限（设置里可选 60 / 30 / 20 / 15）
    S.lastFrame = now;
    readAccent(now);
    var live = S.playing;
    var aUp = 0.6, aDn = Math.min(0.5, 0.012 * dt);
    var anyMove = false;
    for (var i = 0; i < BANDS; i++) {
      var tgt = live ? S.raw[i] : 0, cur = S.lvl[i];
      var nv = tgt > cur ? cur + (tgt - cur) * aUp : cur + (tgt - cur) * aDn;
      if (nv < 0.002) nv = 0;
      if (Math.abs(nv - cur) > 0.0005) anyMove = true;
      S.lvl[i] = nv;
      if (nv >= S.peak[i]) { S.peak[i] = nv; S.peakT[i] = now; }
      else if (now - S.peakT[i] > 450) { S.peak[i] = Math.max(nv, S.peak[i] - 0.0016 * dt); anyMove = true; }
    }
    // 停止后让山脉“走完”：电平落到零之后继续推空行，直到整座山都滚出去（暂停仍保持原样，停在原处）
    var drain = !live && S.stopped && S.histCount && (S.flatPush || 0) < ROWS;
    if ((live || S.histCount) && now - S.lastPush >= S.pushMs && (live || anyMove || drain)) {
      S.lastPush = now; pushRow(); S.dirty = true;
      if (live || anyMove || !S.stopped) S.flatPush = 0; else S.flatPush = (S.flatPush || 0) + 1;
    }
    if (anyMove || S.dirty || live) {
      drawTerrain(); drawBands(dt);
    }
    ringTick(now);
    toneTick(now);
    S.dirty = false;
  }

  /* ---------- 进度条交互 ---------- */
  /* ---------- 播放状态 ---------- */
  // 曲目切换：只触发全曲分析（动态范围 / 响度）。节拍检测已移除（误差太大）。
  function onTrack(tr) {
    var path = tr && (tr.path || tr.absolutePath);
    setFullTip('');
    if (!path) return;
    var sub0 = tr && tr.subsong != null ? parseInt(tr.subsong, 10) : NaN;
    if (/\.cue$|\|/i.test(path) || sub0 > 0) { cueAnalyse(tr, path); return; }   // CUE 分轨（含内嵌 CUE：路径是音频文件、分轨号单独给出）也按分轨解码，不再把整个文件当成这一轨   // CUE / 子曲目：按 subsong 路径整轨解码（校验时长）
    S.anaKey = path; loadFull(tr, path, path);
  }

  /* ---------- 全曲分析（后台解码一次）：动态范围 / 峰值 / 积分响度，只放进悬停提示；算不出来时仍显示实时值 ---------- */
  var TIP_BASE = {};
  function setFullRows(r) {
    var a = document.getElementById('jv-fdr'), b = document.getElementById('jv-fl');
    if (a) a.textContent = r ? fm(r.dr) : '';
    if (b) b.textContent = r ? fm(r.lufs) : '';
  }
  function setFullTip(txt) {
    if (!txt) setFullRows(null);
    ['joy-blk-dyn', 'joy-blk-loud'].forEach(function (id) {
      var e = document.getElementById(id); if (!e) return;
      if (TIP_BASE[id] == null) TIP_BASE[id] = e.getAttribute('data-tip') || '';
      if (txt) { e.removeAttribute('data-i18n-tip'); e.setAttribute('data-tip', TIP_BASE[id] + '　｜　' + txt); }
      else { e.setAttribute('data-tip', TIP_BASE[id]); }
    });
  }
  function analyseFull(pcm) {
    // 保留左右两个声道：响度按标准把两个声道的能量相加；DR 按标准 DR 表的做法：每声道 3 s 块、最响 20% 块的 RMS（含 +3 dB 参考）、次高峰值，再对声道取平均
    var sr = pcm.sampleRate, nch = Math.max(1, Math.min(pcm.channels || 1, 2)), xs = [], c, i;
    for (c = 0; c < nch; c++) xs.push(pcm.getChannelView(c));
    var n = xs[0].length;
    if (n < sr * 4) return null;
    var cs = new Float64Array(n + 1), pkAll = 0;
    for (c = 0; c < nch; c++) {
      var x = xs[c], f = kInit(sr), c1 = f.s1.b, c1a = f.s1.a, c2a = f.s2.a, st0 = f.st[0][0], st1 = f.st[0][1];
      for (i = 0; i < n; i++) {
        var v = x[i], a = v < 0 ? -v : v; if (a > pkAll) pkAll = a;
        var y = c1[0] * v + c1[1] * st0.x1 + c1[2] * st0.x2 - c1a[0] * st0.y1 - c1a[1] * st0.y2;
        st0.x2 = st0.x1; st0.x1 = v; st0.y2 = st0.y1; st0.y1 = y;
        var w = y - 2 * st1.x1 + st1.x2 - c2a[0] * st1.y1 - c2a[1] * st1.y2;
        st1.x2 = st1.x1; st1.x1 = y; st1.y2 = st1.y1; st1.y1 = w;
        cs[i + 1] += w * w;
      }
    }
    for (i = 1; i <= n; i++) cs[i] += cs[i - 1];
    // 积分响度：400 ms 块、100 ms 步进，绝对门限 -70、相对门限 -10
    var bl = Math.round(sr * 0.4), st = Math.round(sr * 0.1);
    var ms = []; for (var o = 0; o + bl <= n; o += st) ms.push((cs[o + bl] - cs[o]) / bl);
    var g1 = ms.filter(function (m) { return lufs(m) > -70; });
    if (!g1.length) return null;
    var avg = g1.reduce(function (a, b) { return a + b; }, 0) / g1.length, thr = lufs(avg) - 10;
    var g2 = g1.filter(function (m) { return lufs(m) > thr; });
    var il = g2.length ? lufs(g2.reduce(function (a, b) { return a + b; }, 0) / g2.length) : lufs(avg);
    // 动态范围（标准 DR 算法）
    var b3 = Math.round(sr * 3), nb = Math.floor(n / b3), drSum = 0;
    if (nb < 1) return null;
    for (c = 0; c < nch; c++) {
      var xx = xs[c], rms = [], pks = [];
      for (var k = 0; k < nb; k++) {
        var s0 = 0, pk = 0;
        for (var q = k * b3, e = q + b3; q < e; q++) { var z = xx[q]; s0 += z * z; var az = z < 0 ? -z : z; if (az > pk) pk = az; }
        rms.push(Math.sqrt(2 * s0 / b3)); pks.push(pk);
      }
      rms.sort(function (a, b) { return b - a; }); pks.sort(function (a, b) { return b - a; });
      var top = Math.max(1, Math.round(nb * 0.2)), t2 = 0; for (var j = 0; j < top; j++) t2 += rms[j] * rms[j];
      var rmsTop = Math.sqrt(t2 / top), pk2 = pks.length > 1 ? pks[1] : pks[0];
      drSum += 20 * Math.log10(Math.max(pk2, 1e-6) / Math.max(rmsTop, 1e-6));
    }
    return { peak: db(pkAll), dr: drSum / nch, lufs: il, sr: sr, nch: nch };
  }

  /* CUE 分轨：用 “文件|subsong:N” 解码整轨；解码长度与曲目时长对不上就放弃（说明主机没按分轨截取） */
  function cueAnalyse(tr, path) {
    var key = 'cue:' + path + '#' + (tr && (tr.subsong != null ? tr.subsong : '')); S.anaKey = key; S.fullKey = key;
    var dur = (tr && tr.duration) || S.dur || 0;
    var fbk = window.fb || window.fb2k;
    var sub = tr && tr.subsong != null ? parseInt(tr.subsong, 10) : NaN;
    if (isNaN(sub)) { var m0 = /subsong:(\d+)/i.exec(String((tr && (tr.handle || tr.fullPath || tr.id)) || path)); if (m0) sub = parseInt(m0[1], 10); }
    var p2 = /\|subsong:/i.test(path) ? path : (sub > 0 ? path.replace(/\|.*$/, '') + '|subsong:' + sub : '');
    if (!p2 || !(dur > 5 && dur <= 1500) || !(fbk && fbk.audio && fbk.audio.decodePcm)) return;
    fbk.audio.decodePcm(p2, { start: 0, end: dur, sampleRate: dur > 600 ? 11025 : 22050, mono: false }).then(function (pcm) {
      var r = null, ok = false;
      try {
        var x = pcm.getChannelView(0), sr = pcm.sampleRate, len = x.length / sr;
        if (S.anaKey !== key) return;
        if (Math.abs(len - dur) > 3) return;                  // 解码长度和曲目时长对不上：说明没取到这个子曲目，放弃
        ok = true;
        r = analyseFull(pcm);
      } finally { try { pcm.release(); } catch (e) {} }
      if (ok && r && S.fullKey === key) { setFullRows(r); setFullTip('全曲：DR≈ ' + fm(r.dr) + ' dB · 峰值 ' + fm(r.peak) + ' dBFS · 积分响度 ' + fm(r.lufs) + ' LUFS≈ · ' + r.sr + ' Hz ' + (r.nch === 1 ? '单声道' : '双声道')); }
    }).catch(function () {});
  }
  function loadFull(tr, path, key) {
    setFullTip('');
    var dur = (tr && tr.duration) || S.dur || 0;
    var fbk = window.fb || window.fb2k;
    if (!path || /\.cue$|\|/i.test(path) || !(fbk && fbk.audio && fbk.audio.decodePcm)) return;
    if (dur > 1500) return;                                  // 过长的曲目不做全曲解码
    S.fullKey = key;
    fbk.audio.decodePcm(path, { start: 0, end: dur || undefined, sampleRate: dur > 600 ? 11025 : 22050, mono: false }).then(function (pcm) {
      var r = null;
      try { r = analyseFull(pcm); } finally { try { pcm.release(); } catch (e) {} }
      if (S.fullKey !== key || !r) return;
      setFullRows(r);
      setFullTip('全曲：DR≈ ' + fm(r.dr) + ' dB · 峰值 ' + fm(r.peak) + ' dBFS · 积分响度 ' + fm(r.lufs) + ' LUFS≈ · ' + r.sr + ' Hz ' + (r.nch === 1 ? '单声道' : '双声道'));
    }).catch(function () {});
  }
  function syncTrack() {
    inv('playback.getCurrentTrack').then(function (r) {
      var tr = window.FPTrackFromRes ? window.FPTrackFromRes(r) : r;
      S.dur = (tr && tr.duration) || S.dur || 0;
      var k = tr ? String(tr.path || tr.absolutePath || tr.handle || tr.title || '') : '';
      if (tr && tr.subsong != null && tr.subsong !== '') k += '#' + tr.subsong;   // 同一个整轨文件里的不同分轨，路径相同，要靠分轨号区分，否则换轨后不会重新分析
      if (k !== S.trackKey) { S.trackKey = k; onTrack(tr); }
    }).catch(function () {});
    inv('playback.getState').then(function (st) { S.playing = !!st && st.state === 'playing'; }).catch(function () {});
  }
  function bindEvents() {
    var add = function (name, fn) { var u = window.onEvent(name, fn); if (u) S.offs.push(u); };
    add('playback:time', function (d) { if (d && d.position != null) { S.pos = d.position; S.posAt = performance.now(); } });
    add('playback:seeked', function (d) { if (d && d.position != null) { S.pos = d.position; S.posAt = performance.now(); } });
    add('playback:trackChanged', function () { if (M.on) meterReset(); S.pos = 0; S.posAt = performance.now(); syncTrack(); });
    add('playback:stopped', function () {
      S.playing = false; S.stopped = true; S.flatPush = 0; S.pos = 0; S.dur = S.dur;
      // 停止：指标（响度、峰值、动态、相关度、宽度、平衡）稍等片刻后清零；切下一首时宿主也会先发“停止”，所以先确认仍是停止状态
      setTimeout(function () { if (S.stopped && !S.playing && M.on) meterReset(); }, 700);
    });
    add('playback:paused', function () { S.playing = false; });
    add('playback:resumed', function () { S.playing = true; S.stopped = false; S.posAt = performance.now(); });
    add('playback:started', function () { S.playing = true; S.stopped = false; S.posAt = performance.now(); });
    add('playback:stateChanged', function (d) { if (d && d.state) { S.playing = d.state === 'playing'; if (S.playing) S.stopped = false; else if (d.state === 'stopped') { S.stopped = true; S.flatPush = 0; } S.posAt = performance.now(); } });
  }


  /* ---------- 把原有的进度条 / 音量控件搬进山脉面板（卸载时搬回） ---------- */
  function moveControls(toJoy) {
    var prog = $('#progress-area'), vol = $('#volume-area');
    if (toJoy) {
      var ps = $('#joy-prog-slot'), vs = $('#joy-vol-slot');
      if (prog && ps && prog.parentNode !== ps) ps.appendChild(prog);
      if (vol && vs && vol.parentNode !== vs) vs.appendChild(vol);
    } else {
      var tr = $('.np-transport'); if (!tr) return;
      var ctl = $('#playback-controls', tr);
      if (prog && prog.parentNode !== tr) tr.insertBefore(prog, tr.firstChild);
      if (vol && vol.parentNode !== tr) tr.appendChild(vol);
    }
  }

  /* ---------- 设置 ---------- */
  function getSet(k, d) {
    try { var v = window.FPrismStorage && window.FPrismStorage.getItem(k); return v == null || v === '' ? d : v; } catch (e) { return d; }
  }
  function putSet(k, v) { try { window.FPrismStorage && window.FPrismStorage.setItem(k, v); } catch (e) {} }
  function bindSettings() {
    allocBands(readBands());
    var o = $('#selJoyOrient'), i = $('#selJoyInfo'), f = $('#chkJoyFrame');
    var FPS_LIST = [15, 20, 30, 60], BANDS_LIST = [64, 128, 200, 256];
    var fpsSel = $('#selJoyFps'), fpsBtn = $('#joy-fps-btn');
    var syncFps = function () { FPS_GAP = 1000 / readFps() - 3; if (fpsSel) fpsSel.value = String(readFps()); if (fpsBtn) fpsBtn.textContent = readFps() + ' fps'; };
    syncFps();
    if (fpsSel) fpsSel.addEventListener('change', function () { putSet('fb2k_joy_fps', fpsSel.value); syncFps(); });
    if (fpsBtn) fpsBtn.addEventListener('click', function () { putSet('fb2k_joy_fps', String(FPS_LIST[(FPS_LIST.indexOf(readFps()) + 1) % FPS_LIST.length])); syncFps(); });
    var bandsSel = $('#selJoyBands'), bandsBtn = $('#joy-bands-btn');
    var syncBands = function () { if (bandsSel) bandsSel.value = String(readBands()); if (bandsBtn) bandsBtn.textContent = String(readBands()); };
    var applyBands = function () {
      allocBands(readBands()); syncBands();
      if (S.active) { stopSpectrum(); startSpectrum(); }
      S.dirty = true;
    };
    syncBands();
    if (bandsSel) bandsSel.addEventListener('change', function () { putSet('fb2k_joy_bands', bandsSel.value); applyBands(); });
    if (bandsBtn) bandsBtn.addEventListener('click', function () { putSet('fb2k_joy_bands', String(BANDS_LIST[(BANDS_LIST.indexOf(readBands()) + 1) % BANDS_LIST.length])); applyBands(); });
    var xb = $('#joy-x-btn');
    if (xb) {
      var syncX = function () { xb.textContent = S.xmode === 'lin' ? 'LIN' : 'LOG'; };
      syncX();
      xb.addEventListener('click', function () {
        S.xmode = S.xmode === 'lin' ? 'log' : 'lin'; putSet('fb2k_joy_xaxis', S.xmode); syncX();
        buildHzTicks(); S.histCount = 0; S.dirty = true;          // 旧的几行按原来的映射画的，换坐标后重新积累
      });
    }
    var dbb = $('#joy-db-btn');
    if (dbb) {
      var syncDb = function () { dbb.textContent = S.dbFloor + ' dB'; };
      syncDb();
      dbb.addEventListener('click', function () {
        S.dbFloor = DB_OPTS[(DB_OPTS.indexOf(S.dbFloor) + 1) % DB_OPTS.length]; putSet('fb2k_joy_dbfloor', String(S.dbFloor)); syncDb();
        S.histCount = 0; S.dirty = true;
      });
    }
    var msb = $('#joy-ms-btn');
    if (msb) {
      var syncMs = function () { msb.textContent = S.pushMs + ' ms'; };
      syncMs();
      msb.addEventListener('click', function () {
        S.pushMs = PUSH_OPTS[(PUSH_OPTS.indexOf(S.pushMs) + 1) % PUSH_OPTS.length]; putSet('fb2k_joy_pushms', String(S.pushMs)); syncMs();
        S.histCount = 0; S.dirty = true;
      });
    }
    var rb = $('#joy-ref-btn');
    if (rb) {
      S.ref = getSet('fb2k_joy_ref', 'false') === 'true';
      var syncRef = function () { rb.classList.toggle('on', !!S.ref); };
      syncRef();
      rb.addEventListener('click', function () { S.ref = !S.ref; putSet('fb2k_joy_ref', S.ref ? 'true' : 'false'); syncRef(); S.dirty = true; });
    }
    if (o) { o.value = getSet('fb2k_joy_orient', 'vertical'); o.addEventListener('change', function () { putSet('fb2k_joy_orient', o.value); size(); }); }
    if (i) { i.value = getSet('fb2k_joy_info', 'auto'); i.addEventListener('change', function () { putSet('fb2k_joy_info', i.value); size(); }); }
    if (f) { f.checked = getSet('fb2k_joy_frame', 'true') !== 'false'; f.addEventListener('change', function () { putSet('fb2k_joy_frame', f.checked ? 'true' : 'false'); applyMode(); }); }
    var b = $('#joy-orient-btn');
    if (b) b.addEventListener('click', function () {
      var cur = ($('#view-nowplaying') || {}).dataset ? $('#view-nowplaying').dataset.joyOrient : 'vertical';
      var nx = cur === 'horizontal' ? 'vertical' : (cur === 'vertical' ? 'reverse' : 'horizontal');
      putSet('fb2k_joy_orient', nx); if (o) o.value = nx; size();
    });
  }

  /* ---------- 立体声 / 响度（由 audio.getWaveform 的 30ms 窗口近似估算） ---------- */
  var M = { on: false, timer: 0, busy: false, ll: 0, rr: 0, lr: 0, last: 0, gain: 0.5,
            blocks: [], bSum: 0, bSumU: 0, bN: 0, bPk: 0, bT: 0, intgSum: 0, intgN: 0, gated: [],
            pkHold: 0, pkT: 0, uiT: 0, f: null };
  function kInit(fs) {
    var f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    var k = Math.tan(Math.PI * f0 / fs), Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + k / Q + k * k;
    var s1 = { b: [(Vh + Vb * k / Q + k * k) / a0, 2 * (k * k - Vh) / a0, (Vh - Vb * k / Q + k * k) / a0], a: [2 * (k * k - 1) / a0, (1 - k / Q + k * k) / a0] };
    var f1 = 38.13547087602444, Q1 = 0.5003270373238773, k1 = Math.tan(Math.PI * f1 / fs), a1 = 1 + k1 / Q1 + k1 * k1;
    var s2 = { b: [1, -2, 1], a: [2 * (k1 * k1 - 1) / a1, (1 - k1 / Q1 + k1 * k1) / a1] };
    function st() { return { x1: 0, x2: 0, y1: 0, y2: 0 }; }
    return { s1: s1, s2: s2, st: [[st(), st()], [st(), st()]] };   // [通道][级]
  }
  function bq(c, S2, x) {
    var y = c.b[0] * x + c.b[1] * S2.x1 + c.b[2] * S2.x2 - c.a[0] * S2.y1 - c.a[1] * S2.y2;
    S2.x2 = S2.x1; S2.x1 = x; S2.y2 = S2.y1; S2.y1 = y; return y;
  }
  function meterReset() {
    M.ll = M.rr = M.lr = 0; M.blocks = []; M.bSum = M.bSumU = M.bN = M.bPk = 0; M.gated = []; M.intgSum = M.intgN = 0; M.pkHold = 0; M.f = null; M.last = 0;
    var g = $('#joy-gonio'); if (g) g.getContext('2d').clearRect(0, 0, g.width, g.height);
    toneReset();
    ['jv-s', 'jv-i', 'jv-pk', 'jv-dyn', 'jv-corr', 'jv-width', 'jv-bal'].forEach(function (id) { var e = $('#' + id); if (e) e.textContent = '—'; });
    var mf = $('#joy-mfill'); if (mf) mf.style.width = '0%';
    var df0 = $('#joy-dfill'); if (df0) df0.style.width = '0%';
  }
  function lufs(ms) { return ms > 1e-10 ? -0.691 + 10 * Math.log10(ms) : -Infinity; }
  function db(x) { return x > 1e-6 ? 20 * Math.log10(x) : -Infinity; }
  function fm(v, d) { return isFinite(v) ? v.toFixed(d == null ? 1 : d) : '—'; }
  function meterFeed(L, R, now) {
    var n = Math.min(L.length, R.length); if (n < 8) return;
    if (!M.f) M.f = kInit(n / 0.03);
    var f = M.f, sw = 0, su = 0, pk = 0, ll = 0, rr = 0, lr = 0;
    for (var i = 0; i < n; i++) {
      var l = +L[i] || 0, r = +R[i] || 0;
      var wl = bq(f.s2, f.st[0][1], bq(f.s1, f.st[0][0], l)), wr = bq(f.s2, f.st[1][1], bq(f.s1, f.st[1][0], r));
      sw += wl * wl + wr * wr; su += l * l + r * r;
      var a = Math.max(Math.abs(l), Math.abs(r)); if (a > pk) pk = a;
      ll += l * l; rr += r * r; lr += l * r;
    }
    M.iL = Math.sqrt(ll / n); M.iR = Math.sqrt(rr / n); M.iPk = pk; M.cInst = (ll > 1e-9 && rr > 1e-9) ? lr / Math.sqrt(ll * rr) : 1;
    // 立体声：带衰减的累计
    var dt = M.last ? now - M.last : 33; M.last = now;
    var dec = dt > 0 ? Math.exp(-dt / 300) : 1;
    M.ll = M.ll * dec + ll; M.rr = M.rr * dec + rr; M.lr = M.lr * dec + lr;
    // 响度：100ms 一块
    M.bSum += sw; M.bSumU += su; M.bN += n; if (pk > M.bPk) M.bPk = pk;
    if (!M.bT) M.bT = now;
    if (now - M.bT >= 100 && M.bN > 0) {
      var blk = { ms: M.bSum / M.bN, msu: M.bSumU / (2 * M.bN), pk: M.bPk };
      M.blocks.push(blk); if (M.blocks.length > 30) M.blocks.shift();
      if (lufs(blk.ms) > -70) { M.gated.push(blk.ms); if (M.gated.length > 36000) M.gated.shift(); }
      M.bSum = M.bSumU = M.bN = M.bPk = 0; M.bT = now;
    }
    drawGonio(L, R, n);
  }
  function drawGonio(L, R, n) {
    var c = $('#joy-gonio'); if (!c) return;
    // 画布按实际显示尺寸 × 设备像素比来定（上限 300），不再固定 120×120 再被拉伸 —— 窗口大时才不会发糊；点数不变，所以计算量几乎没增加
    if (!M.gsT || performance.now() - M.gsT > 400) {
      M.gsT = performance.now();
      var gd = Math.min(2, window.devicePixelRatio || 1), gw = Math.max(60, Math.min(300, Math.round(c.clientWidth * gd)));
      if (c.clientWidth > 0 && Math.abs(c.width - gw) > 2) { c.width = gw; c.height = gw; }
    }
    var ctx = c.getContext('2d'), W = c.width, H = c.height, pk = 0.05, ds = Math.max(1.4, W / 120 * 1.4);
    for (var i = 0; i < n; i += 3) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
    M.gain += ((1 / Math.max(0.3, pk)) - M.gain) * 0.1;
    ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = S.accent; ctx.globalAlpha = 0.85;
    var sc = W * 0.46 * Math.min(1.6, M.gain), q = Math.SQRT1_2;
    for (var j = 0; j < n; j += 3) {
      var l = +L[j] || 0, r = +R[j] || 0;
      ctx.fillRect(W / 2 + (l - r) * q * sc - ds / 2, H / 2 - (l + r) * q * sc - ds / 2, ds, ds);
    }
    ctx.globalAlpha = 1;
  }
  function meterUI(now) {
    if (now - M.uiT < 110) return; M.uiT = now;
    var B = M.blocks, set = function (id, t) { var e = $('#' + id); if (e && e.textContent !== t) e.textContent = t; };
    function avg(k) { var a = B.slice(-k), x = 0; a.forEach(function (b) { x += b.ms; }); return a.length ? x / a.length : 0; }
    var m = lufs(avg(4)), sh = lufs(avg(30));
    var ig = -Infinity;
    if (M.gated.length) {
      var all = 0; M.gated.forEach(function (v) { all += v; }); all /= M.gated.length;
      var thr = all * 0.1, sum = 0, cnt = 0; M.gated.forEach(function (v) { if (v >= thr) { sum += v; cnt++; } });
      if (cnt) ig = lufs(sum / cnt);
    }
    var pkv = 0, msu = 0; B.forEach(function (b) { if (b.pk > pkv) pkv = b.pk; msu += b.msu; }); msu = B.length ? msu / B.length : 0;
    if (pkv >= M.pkHold || now - M.pkT > 2500) { M.pkHold = pkv; M.pkT = now; }
    var pkdb = db(M.pkHold), dyn = isFinite(pkdb) && msu > 1e-10 ? pkdb - 10 * Math.log10(msu) : -Infinity;
    set('jv-s', fm(sh)); set('jv-i', fm(ig)); set('jv-pk', isFinite(pkdb) ? fm(pkdb) + ' dB' : '—'); set('jv-dyn', isFinite(dyn) ? fm(dyn) : '—');
    var mf = $('#joy-mfill'); if (mf) mf.style.width = (isFinite(m) ? Math.max(0, Math.min(1, (m + 40) / 40)) * 100 : 0) + '%';
    var it = $('#joy-itick'); if (it) it.style.left = (isFinite(ig) ? Math.max(0, Math.min(1, (ig + 40) / 40)) * 100 : -10) + '%';
    var df = $('#joy-dfill'); if (df) df.style.width = (isFinite(dyn) ? Math.max(0, Math.min(1, dyn / 20)) * 100 : 0) + '%';
    var d = Math.sqrt(M.ll * M.rr), corr = d > 1e-9 ? Math.max(-1, Math.min(1, M.lr / d)) : null;
    var tot = M.ll + M.rr + 2 * M.lr, wid = tot > 1e-9 ? Math.max(0, M.ll + M.rr - 2 * M.lr) / tot : null;
    var bal = M.ll > 1e-9 && M.rr > 1e-9 ? 10 * Math.log10(M.rr / M.ll) : null;
    set('jv-corr', corr == null ? '—' : (corr > 0 ? '+' : '') + corr.toFixed(2));
    set('jv-width', wid == null ? '—' : wid.toFixed(2));
    set('jv-bal', bal == null ? '—' : (Math.abs(bal) < 0.05 ? '0.0' : (bal < 0 ? 'L ' : 'R ') + Math.abs(bal).toFixed(1)));
    var cc = $('#jv-corr-c'); if (cc) cc.style.left = (corr == null ? 50 : (corr + 1) * 50) + '%';
  }
  function meterTick() {
    M.timer = 0;
    if (!M.on) return;
    M.timer = setTimeout(meterTick, 33);
    if (M.busy || document.hidden) return;
    if (!S.playing) {
      if (S.stopped) {                       // 停止后：立体声相位图逐帧褪去
        var gc = $('#joy-gonio');
        if (gc && gc.width) { var gx = gc.getContext('2d'); gx.globalCompositeOperation = 'destination-out'; gx.fillStyle = 'rgba(0,0,0,0.2)'; gx.fillRect(0, 0, gc.width, gc.height); gx.globalCompositeOperation = 'source-over'; }
      }
      meterUI(performance.now()); return;
    }
    M.busy = true;
    inv('audio.getWaveform', { duration: 0.03, signed: true, channels: 'stereo', points: 1440 }).then(function (r) {
      M.busy = false;
      if (!M.on || !r || r.success === false) return;
      var L = r.left, R = r.right; if (!L || !R) return;
      var now = performance.now(); meterFeed(L, R, now); meterUI(now);
    }).catch(function () { M.busy = false; });
  }
  function startMeter() { if (M.on) return; M.on = true; meterReset(); M.timer = setTimeout(meterTick, 33); }
  function stopMeter() { M.on = false; if (M.timer) clearTimeout(M.timer); M.timer = 0; M.busy = false; }

  /* ---------- 对外 ---------- */
  window.loadJoyLayout = function () {
    if (S.active) return;
    build(); if (!S.built) return;
    S.active = true; S.trackKey = null;
    bindEvents();
    S.ro = new ResizeObserver(function () { schedSize(); });
    S.ro.observe($('#joy-layer'));
    S.ro.observe($('#joy-panel'));
    var _ia = $('#view-nowplaying .np-info-area'); if (_ia) S.ro.observe(_ia);
    requestAnimationFrame(function () { size(); });
    window.addEventListener('resize', schedSize);
    syncTrack(); moveControls(true);
    startSpectrum();
    S.raf = requestAnimationFrame(frame);
    document.addEventListener('visibilitychange', onVis);
  };
  window.unloadJoyLayout = function () {
    if (!S.active) return;
    S.active = false; stopMeter(); moveControls(false);
    if (S.raf) cancelAnimationFrame(S.raf); S.raf = 0;
    stopSpectrum();
    S.offs.forEach(function (u) { try { u(); } catch (e) {} }); S.offs = [];
    if (S.ro) { S.ro.disconnect(); S.ro = null; }
    var _nm = $('#view-nowplaying .np-main'); if (_nm) _nm.style.transform = '';
    document.removeEventListener('visibilitychange', onVis); window.removeEventListener('resize', schedSize);
    S.histCount = 0; S.lvl.fill(0); S.peak.fill(0);
  };
  function onVis() { if (S.active && !document.hidden) { S.dirty = true; } }
})();
