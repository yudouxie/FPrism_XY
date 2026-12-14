// 缩略图编码 worker：解码、裁方、缩放、JPEG 编码全在 worker 线程；入参 {id,url,size}，出参 {id,dataUrl|error}
"use strict";

function toBase64(bytes) {
  var bin = "";
  var CHUNK = 0x8000;
  for (var i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

self.onmessage = async function (e) {
  var d = e.data || {};
  var id = d.id;
  try {
    var size = d.size || 250;
    var resp = await fetch(d.url);
    var blob = await resp.blob();
    var bmp = await createImageBitmap(blob);
    var w = bmp.width, h = bmp.height;
    var s = Math.min(w, h);
    var cv = new OffscreenCanvas(size, size);
    var ctx = cv.getContext("2d");
    ctx.drawImage(bmp, (w - s) / 2, (h - s) / 2, s, s, 0, 0, size, size);
    if (bmp.close) bmp.close();
    var out = await cv.convertToBlob({ type: "image/jpeg", quality: 0.75 });
    var bytes = new Uint8Array(await out.arrayBuffer());
    self.postMessage({ id: id, dataUrl: "data:image/jpeg;base64," + toBase64(bytes) });
  } catch (err) {
    self.postMessage({ id: id, error: String(err && err.message || err) });
  }
};
