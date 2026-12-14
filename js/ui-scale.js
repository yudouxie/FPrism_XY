/**
 * ui-scale.js — 界面缩放：DPI 自适应（自动） × 用户偏好（fb2k_ui_scale）
 */

(function () {
  'use strict';

  var KEY = 'fb2k_ui_scale';
  var DEF_PCT = 100;
  var MIN_PCT = 75;
  var MAX_PCT = 150;

  var st = {
    hostDpi: null,
    rawDpr: 1,
    hostZoom: 1,
    dpr: 1,
    dpiFactor: 1,
    userPct: DEF_PCT,
    zoom: 1,
    unit: 1,
    appliedBy: '-',
    _decidedHost: undefined,
    _decidedFactor: 1,
    version: 2
  };

  var _getPercent = null;
  var _onApplied = null;

  function num(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
  }

  function invoke(m, p) {
    var fb = window.fb || window.fb2k;
    if (fb && typeof fb.invoke === 'function') {
      try { return fb.invoke(m, p || {}); } catch (e) { return Promise.reject(e); }
    }
    return Promise.reject(new Error('API 不可用'));
  }

  function mirrorGet() {
    try { return window.localStorage.getItem(KEY); } catch (e) { return null; }
  }

  function normPct(v) {
    var p = parseInt(v, 10);
    if (isNaN(p) || p < MIN_PCT || p > MAX_PCT) return DEF_PCT;
    return p;
  }

  function readHostDpi() {
    return invoke('window.getDpiScale').then(function (r) {
      var v = null;
      if (typeof r === 'number') v = r;
      else if (r && typeof r === 'object') {
        v = num(r.scale != null ? r.scale : (r.dpiScale != null ? r.dpiScale : r.dpi));
      }
      if (v == null || v <= 0) return null;
      return v > 10 ? v / 96 : v;
    }).catch(function () { return null; });
  }

  function probeUnit() {
    return invoke('window.getZoom').then(function (r) {
      var z = (typeof r === 'number') ? r : (r && num(r.zoom != null ? r.zoom : r.value));
      z = num(z);
      if (z == null) return null;
      return z > 10 ? 100 : 1;
    }).catch(function () { return null; });
  }

  function readCurrentZoom() {
    return invoke('window.getZoom').then(function (r) {
      var z = (typeof r === 'number') ? r : (r && num(r.zoom != null ? r.zoom : r.value));
      z = num(z);
      if (z == null || z <= 0) return null;
      return z / st.unit;
    }).catch(function () { return null; });
  }

  function applyZoom(z) {
    if (!isFinite(z) || z <= 0) return Promise.resolve(false);
    st.zoom = z;
    var want = z * st.unit;

    return invoke('window.setZoom', { zoom: want }).then(function () {
      return invoke('window.getZoom').then(function (r) {
        var got = (typeof r === 'number') ? r : (r && num(r.zoom != null ? r.zoom : r.value));
        got = num(got);
        if (got == null) return true;
        var tol = Math.max(0.02, Math.abs(want) * 0.02);
        return Math.abs(got - want) <= tol;
      }).catch(function () { return true; });
    }).catch(function () {
      return false;
    }).then(function (ok) {
      if (ok) {
        try { document.documentElement.style.zoom = ''; } catch (e) {}
        st.appliedBy = 'host';
        return true;
      }
      try {
        document.documentElement.style.zoom = (Math.abs(z - 1) < 0.001) ? '' : String(z);
        st.appliedBy = 'css';
        return true;
      } catch (e) {
        st.appliedBy = 'none';
        return false;
      }
    }).then(function (ok) {
      try {
        var zNow = st.zoom > 0 ? st.zoom : 1;
        var net = (st.userPct / 100) / zNow;
        document.documentElement.style.setProperty('--ui-net-scale', net.toFixed(4));
      } catch (e) {}
      if (typeof _onApplied === 'function') { try { _onApplied(ok, st); } catch (e) {} }
      return ok;
    });
  }

  function apply(pct, opts) {
    opts = opts || {};
    if (pct != null) {
      st.userPct = normPct(pct);
    } else if (typeof _getPercent === 'function') {
      var v = null;
      try { v = _getPercent(); } catch (e) {}
      st.userPct = normPct(v == null ? DEF_PCT : v);
    }

    var pre = Promise.resolve(st.hostDpi);
    if (opts.hostDpi != null) { pre = Promise.resolve(num(opts.hostDpi)); }
    else if (!st.ready || st.hostDpi == null) { pre = readHostDpi(); }

    return pre.then(function (hostDpi) {
      st.hostDpi = (hostDpi == null ? st.hostDpi : hostDpi);
      return readCurrentZoom();
    }).then(function (curZoom) {
      var rawDpr = num(window.devicePixelRatio) || 1;
      var zNow = (curZoom != null && curZoom > 0) ? curZoom : (st.zoom || 1);
      var deviceScale = rawDpr / zNow;
      st.rawDpr = rawDpr;
      st.hostZoom = zNow;
      st.dpr = deviceScale;

      if (st.hostDpi != null && st._decidedHost === st.hostDpi) {
        st.dpiFactor = st._decidedFactor;
      } else {
        var f = (st.hostDpi != null && st.hostDpi > deviceScale * 1.05) ? (st.hostDpi / deviceScale) : 1;
        f = Math.max(0.5, Math.min(2, f));
        st.dpiFactor = f;
        st._decidedHost = st.hostDpi;
        st._decidedFactor = f;
      }

      var z = st.dpiFactor * (st.userPct / 100);
      return applyZoom(z);
    }).then(function (ok) {
      st.ready = true;
      return ok;
    }).catch(function () {
      st.ready = true;
      return false;
    });
  }

  function init(opts) {
    opts = opts || {};
    if (typeof opts.getPercent === 'function') _getPercent = opts.getPercent;
    if (typeof opts.onApplied === 'function') _onApplied = opts.onApplied;
    return probeUnit().then(function (u) {
      if (u != null) st.unit = u;
      return apply(null);
    });
  }

  var _lastRecheck = 0;
  function recheck() {
    var now = Date.now();
    if (now - _lastRecheck < 1000) return;
    _lastRecheck = now;
    st.ready = false;
    apply(null);
  }
  (function bindRecheck() {
    try {
      var fb = window.fb || window.fb2k;
      if (fb && typeof fb.on === 'function') {
        fb.on('window:stateChanged', function () { recheck(); });
      }
    } catch (e) {}
  })();

  window.UiScale = {
    init: init,
    apply: apply,
    recheck: recheck,
    state: st,
    KEY: KEY,
    MIN: MIN_PCT,
    MAX: MAX_PCT,
    DEFAULT: DEF_PCT
  };

  try {
    st.userPct = normPct(mirrorGet());
    init({ getPercent: mirrorGet });
  } catch (e) {}
})();
