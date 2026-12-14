/**
 * ncm-loader.js - FooBar 云库模块加载器（可插拔）
 */

(function() {
  'use strict';

  function T(zh) { return (window.FPrismI18n && window.FPrismI18n.t) ? window.FPrismI18n.t(zh) : zh; }

  var REL = 'CloudMusicApi';
  var FALLBACK_TEMPLATE = 'FPrism_WUI';

  function getBridge() {
    var sdk = null;
    if (window.fb) sdk = window.fb;
    else if (window.fb2k) sdk = window.fb2k;
    function invoke(m, p) {
      if (sdk && typeof sdk.invoke === 'function') return sdk.invoke(m, p || {});
      if (typeof window.invoke === 'function') return window.invoke(m, p || {});
      return Promise.reject(new Error('no invoke'));
    }
    var file = (sdk && sdk.file) ? sdk.file : null;
    return {
      invoke: invoke,
      fileExists: function(path) {
        if (file && typeof file.exists === 'function') {
          return Promise.resolve().then(function() { return file.exists(path); });
        }
        return invoke('file.exists', { path: path });
      },
      fileRead: function(path) {
        if (file && typeof file.read === 'function') {
          return Promise.resolve().then(function() { return file.read(path); });
        }
        return invoke('file.read', { path: path });
      },
    };
  }

  function resolveServerDir(br) {
    function norm(p) { return String(p == null ? '' : p).replace(/[\/\\]+$/, ''); }
    function pickPath(r) {
      if (r == null) return '';
      if (typeof r === 'string') return r;
      if (typeof r === 'object') {
        return r.path != null ? r.path
          : r.value != null ? r.value
          : r.profilePath != null ? r.profilePath
          : r.result != null && typeof r.result === 'object' ? pickPath(r.result)
          : '';
      }
      return '';
    }
    function getProfile() {
      return br.invoke('misc.getProfilePath').then(function(r) { return norm(pickPath(r)); })
        .catch(function() {
          return br.invoke('config.getVersionInfo').then(function(r) { return norm(r && r.profilePath); })
            .catch(function() { return ''; });
        });
    }
    function getTemplate() {
      return br.invoke('panel.getConfig').then(function(r) {
        var c = r && (r.config || r);
        return (c && c.templateName) || '';
      }).catch(function() { return ''; });
    }
    return Promise.all([getProfile(), getTemplate()]).then(function(res) {
      var profile = res[0];
      var tmpl = res[1];
      if (profile) return profile + '\\webview-ui\\' + (tmpl || FALLBACK_TEMPLATE) + '\\' + REL;
      return 'profile\\webview-ui\\' + (tmpl || FALLBACK_TEMPLATE) + '\\' + REL;
    });
  }

  function fileRead(br, path) {
    return br.fileRead(path).then(function(r) {
      if (r == null) return null;
      if (typeof r === 'string') return r;
      if (typeof r.content === 'string') return r.content;
      if (typeof r.data === 'string') return r.data;
      if (r.result != null) {
        var x = r.result;
        if (typeof x === 'string') return x;
        if (x.content != null) return x.content;
        if (x.data != null) return x.data;
      }
      return null;
    });
  }
  function fileExists(br, path) {
    return br.fileExists(path).then(function(r) {
      if (r == null) return false;
      if (typeof r === 'boolean') return r;
      return !!(r.exists !== false || r.success === true);
    }).catch(function() { return false; });
  }

  function injectCss(cssText) {
    var st = document.createElement('style');
    st.id = 'ncm-module-style';
    st.textContent = cssText;
    document.head.appendChild(st);
  }

  function injectView(html) {
    var main = document.getElementById('main-content') || document.querySelector('#app main');
    if (main) {
      main.insertAdjacentHTML('beforeend', html);
      return true;
    }
    var app = document.getElementById('app');
    if (app) {
      app.insertAdjacentHTML('beforeend', html);
      return true;
    }
    document.body.insertAdjacentHTML('beforeend', html);
    return true;
  }

  function injectNav() {
    var btn = document.querySelector('.nav-item[data-view="ncm"]');
    if (btn) return btn;
    var html = '<button class="nav-item" data-view="ncm">' +
      '<span class="icon"><span class="svg-icon" data-icon="cloud"></span></span>' +
      '<span class="label">' + T('FooBar 云库') + '<span class="nav-src-dot"></span></span></button>';
    var header = document.querySelector('.nav-item.nav-header');
    if (header) {
      header.insertAdjacentHTML('afterend', html);
    } else {
      var menuTop = document.querySelector('.sidebar-menu-top');
      if (menuTop) menuTop.insertAdjacentHTML('beforeend', html);
      else document.querySelector('.nav-item[data-view="video"]')?.insertAdjacentHTML('afterend', html);
    }
    btn = document.querySelector('.nav-item[data-view="ncm"]');
    if (btn) {
      btn.addEventListener('click', function() {
        var go = function() {
          if (typeof window.fpActivateView === 'function') window.fpActivateView('ncm');
        };
        if (typeof window.initNcm === 'function') { go(); return; }
        var tries = 0;
        var t = setInterval(function() {
          if (typeof window.initNcm === 'function') { clearInterval(t); go(); }
          else if (++tries > 25) { clearInterval(t); go(); }
        }, 200);
      });
      if (typeof window.applyNcmIcons === 'function') window.applyNcmIcons(btn);
      btn.style.marginLeft = '-2px';
      var ic = btn.querySelector('.svg-icon, svg');
      if (ic) ic.style.transform = 'translateY(-3px)';
    }
    return btn;
  }

  function evalGlobal(code, filename) {
    try {
      var fn = new Function(code + (filename ? '\n//# sourceURL=' + filename : ''));
      fn();
    } catch (e) {
    }
  }

  var _started = false;
  function init() {
    if (_started) return;
    _started = true;
    var br = getBridge();
    if (!br || !br.invoke) {  return; }

    resolveServerDir(br).then(function(serverDir) {
      if (!serverDir) {  return; }
      var webui = serverDir.replace(/[\\\/]+$/, '') + '\\webui';
      return fileExists(br, serverDir).then(function(ok) {
        if (!ok) {
          return;
        }
        return fileRead(br, webui + '\\ncm-service.js').then(function(serviceCode) {
          if (serviceCode) {
            evalGlobal(serviceCode, 'ncm-service.js');
            try {
              if (window.ServiceManager && typeof window.ServiceManager.ensureStarted === 'function') {
                window.ServiceManager.ensureStarted().catch(function() {});
              }
            } catch (e) {  }
          }
          return webui;
        });
      });
    }).then(function(webui) {
      if (!webui) return;
      return Promise.all([
        fileRead(br, webui + '\\ncm.css').catch(function() { return ''; }),
        fileRead(br, webui + '\\ncm-view.html').catch(function() { return ''; }),
        fileRead(br, webui + '\\ncm-icons.js').catch(function() { return ''; }),
        fileRead(br, webui + '\\ncm.js').catch(function() { return ''; }),
      ]).then(function(files) {
        var css = files[0], viewHtml = files[1], icons = files[2], ncm = files[3];
        if (css) injectCss(css);
        if (viewHtml) injectView(viewHtml);
        if (icons) evalGlobal(icons, 'ncm-icons.js');
        if (ncm) evalGlobal(ncm, 'ncm.js');
        if (typeof window.applyNcmIcons === 'function') window.applyNcmIcons('#view-ncm');
        if (css || viewHtml || icons || ncm) injectNav();
        if (css || viewHtml || icons || ncm) {
          (function markCloudName() {
            var t = document.getElementById('tb-theme-name');
            if (!t) return;
            var name = (t.textContent || '').trim();
            if (name && !/\bcloud\b/i.test(name)) {
              t.textContent = name + ' Cloud';
            }
          })();
        }
        document.dispatchEvent(new CustomEvent('ncm-module-loaded'));
      });
    }).catch(function(e) {
    });
  }

  function autoInit() {
    var tries = 0;
    var timer = setInterval(function() {
      var br = getBridge();
      if (br && br.invoke) {
        clearInterval(timer);
        init();
      } else if (++tries > 40) {
        clearInterval(timer);
      }
    }, 200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoInit);
  } else {
    autoInit();
  }

  window.NcmLoader = { init: init, autoInit: autoInit };
})();
