/**
 * 歌词行 HTML 生成 Worker（M5）。
 * 只做纯字符串工作：karaoke 解析产物（lines）→ 逐行 buildInner → 拼行 div 字符串。
 * DOM 相关（innerHTML、applyProgress 逐帧进度）保留在主线程。
 */

self.window = self;
importScripts('../karaoke.js');

function escapeDefault(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escapeQuot(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

self.onmessage = function(e) {
  var m = e.data || {};
  if (m.op !== 'build') return;
  try {
    var K = self.FPKaraoke;
    if (!K || typeof K.buildInner !== 'function') {
      self.postMessage({ id: m.id, ok: false, error: 'karaoke.js not loaded' });
      return;
    }
    var esc = m.escape === 'quot' ? escapeQuot : escapeDefault;
    var lines = m.lines || [];
    var out = '';
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      var pairCls = l.paired ? ' ' + l.paired : '';
      var inner = K.buildInner(l.text, l.words, m.karaoke, esc);
      out += '<div class="lyric-line' + pairCls + '" data-index="' + i + '" data-time="' + l.time + '">' + inner + '</div>';
    }
    self.postMessage({ id: m.id, ok: true, html: out });
  } catch (err) {
    self.postMessage({ id: m.id, ok: false, error: String(err && err.message || err) });
  }
};
