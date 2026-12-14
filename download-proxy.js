/**
 * download-proxy.js - 独立图片下载代理（不依赖云库 CloudMusicApi）
 */

'use strict';
const http = require('http');
const https = require('https');
const path = require('path');
const fs = require('fs');

const PORT = Number(process.env.PROXY_PORT || 3001);

let lastHeartbeat = Date.now();
const HEARTBEAT_TIMEOUT = 120000;
const HEARTBEAT_CHECK_MS = 15000;

process.on('unhandledRejection', function(reason) {
});
process.on('uncaughtException', function(err) {
});

function httpFetch(url, opts) {
  opts = opts || {};
  const mod = /^https:/i.test(url) ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.get(url, {
      timeout: 10000,
      rejectUnauthorized: false,
      headers: Object.assign({ 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Referer': 'https://music.163.com/' }, opts.headers || {})
    }, (resp) => {
      if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
        return httpFetch(resp.headers.location, opts).then(resolve).catch(reject);
      }
      if (resp.statusCode >= 400) { resp.resume(); return reject(new Error('HTTP ' + resp.statusCode)); }
      const chunks = [];
      const ct = resp.headers['content-type'] || '';
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => {
        const buf = Buffer.concat(chunks);
        let body;
        if (/json/i.test(ct)) { try { body = JSON.parse(buf.toString('utf-8')); } catch (e) { body = buf.toString('utf-8'); } }
        else { body = buf.toString('utf-8'); }
        resolve({ status: resp.statusCode, headers: resp.headers, body, buffer: buf, contentType: ct });
      });
      resp.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', function() { req.destroy(); reject(new Error('timeout')); });
  });
}

let platformSearch = null;
const CANDIDATE_DIRS = [path.join(__dirname, 'CloudMusicApi'), path.join(__dirname, '..', 'CloudMusicApi')];
for (const dir of CANDIDATE_DIRS) {
  try {
    if (fs.existsSync(path.join(dir, 'platform-search.js'))) {
      platformSearch = require(path.join(dir, 'platform-search.js'));

      break;
    }
  } catch (e) {  }
}

async function getArtistImageFallback(source, name) {
  try {
    let item = null;
    if (platformSearch) {
      const r = await platformSearch.search(source, name, 1, 3);
      item = r.list && r.list[0];
      if (!item) return null;
    } else {
      item = await simpleSearch(source, name);
      if (!item) return null;
    }
    switch (source) {
      case 'kw': {
        const url = `http://artistpicserver.kuwo.cn/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(item.songmid)}`;
        const r = await httpFetch(url);
        const text = String(r.body).trim();
        return /^https?:\/\//.test(text) ? text : null;
      }
      case 'mg': {
        const url = `https://music.migu.cn/v3/api/music/audioPlayer/getSongPic?songId=${encodeURIComponent(item.songmid)}`;
        const r = await httpFetch(url, { headers: { Referer: 'https://music.migu.cn/' } });
        const b = r.body;
        if (b && typeof b === 'object' && (b.largePic || b.mediumPic || b.smallPic)) {
          let pic = b.largePic || b.mediumPic || b.smallPic;
          if (!/^https?:/i.test(pic)) pic = 'https:' + pic;
          return pic;
        }
        return (item.img && /^https?:/i.test(item.img)) ? item.img : null;
      }
      case 'tx': {
        const mid = item._singerMid || '';
        return mid ? `https://y.gtimg.cn/music/photo_new/T001R500x500M000${mid}.jpg` : null;
      }
    }
  } catch (e) {  }
  return null;
}

async function simpleSearch(source, name) {
  const q = encodeURIComponent(name);
  let list = [];
  try {
    if (source === 'kw') {
      const url = `http://search.kuwo.cn/r.s?all=${q}&pn=0&rn=1&encoding=utf8&vipver=MUSIC_9.1.0&ft=music`;
      const r = await httpFetch(url);
      const txt = String(r.body);
      const m = txt.match(/id:\s*(\d+)|MUSIC_[A-Za-z0-9]+/);
      if (m) list.push({ songmid: String(m[1] || m[0]).replace(/^MUSIC_/, '') });
    } else if (source === 'mg') {
      const url = `http://jadeite.migu.cn/music_search/v3/search/searchAll?text=${q}&pageNo=1&pageSize=3`;
      const r = await httpFetch(url);
      const arr = r.body && r.body.songResultData && r.body.songResultData.resultList;
      if (arr && arr.length) list.push({ songmid: (arr[0][0] && (arr[0][0].songId || arr[0][0].copyrightId)) || '' });
    } else if (source === 'tx') {
      const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${q}&format=json&n=1&p=1`;
      const r = await httpFetch(url, { headers: { Referer: 'https://y.qq.com/' } });
      const song = r.body && r.body.data && r.body.data.song && r.body.data.song.list;
      if (song && song.length && song[0].singer && song[0].singer[0]) {
        list.push({ _singerMid: song[0].singer[0].mid });
      }
    }
  } catch (e) {  }
  return list[0] || null;
}

function downloadImage(imgUrl) {
  const mod = /^https:/i.test(imgUrl) ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.get(imgUrl, {
      timeout: 10000,
      rejectUnauthorized: false,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Referer': 'https://music.163.com/' }
    }, (resp) => {
      if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
        return downloadImage(resp.headers.location).then(resolve).catch(reject);
      }
      if (resp.statusCode >= 400) { resp.resume(); return reject(new Error('HTTP ' + resp.statusCode)); }
      const chunks = [];
      const ct = resp.headers['content-type'] || 'image/jpeg';
      resp.on('data', c => chunks.push(c));
      resp.on('end', () => resolve({ ct, data: Buffer.concat(chunks) }));
      resp.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', function() { req.destroy(); reject(new Error('timeout')); });
  });
}

const MIME_MAP = {
  '.mp4':'video/mp4','.mkv':'video/x-matroska','.webm':'video/webm','.avi':'video/x-msvideo',
  '.mov':'video/quicktime','.flv':'video/x-flv','.wmv':'video/x-ms-wmv','.m4v':'video/mp4',
  '.3gp':'video/3gpp','.ogv':'video/ogg','.mp3':'audio/mpeg','.flac':'audio/flac',
  '.wav':'audio/wav','.ogg':'audio/ogg','.m4a':'audio/mp4','.aac':'audio/aac',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif',
  '.webp':'image/webp','.bmp':'image/bmp',
};

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const u = new URL(req.url, 'http://localhost');
  try {
    if (u.pathname === '/ping') {
      lastHeartbeat = Date.now();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"code":200}');
    }
    if (u.pathname === '/shutdown') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"code":200}');
      return setTimeout(function() { process.exit(0); }, 50);
    }
    if (u.pathname === '/bioImage' && u.searchParams.get('url')) {
      const buf = await downloadImage(u.searchParams.get('url'));
      res.writeHead(200, { 'Content-Type': buf.ct });
      return res.end(buf.data);
    }
    if (u.pathname === '/artistImage' && u.searchParams.get('source') && u.searchParams.get('name')) {
      const src = u.searchParams.get('source');
      const nm = u.searchParams.get('name');
      let imgUrl = null;
      if (platformSearch) { try { imgUrl = await platformSearch.getArtistImage(src, nm); } catch (e) {} }
      if (!imgUrl) imgUrl = await getArtistImageFallback(src, nm);
      if (!imgUrl) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"code":404,"msg":"no artist image"}'); }
      const buf = await downloadImage(imgUrl);
      res.writeHead(200, { 'Content-Type': buf.ct });
      return res.end(buf.data);
    }
    if (u.pathname === '/api/file' && u.searchParams.get('path')) {
      const filePath = u.searchParams.get('path');
      if (filePath.indexOf('..') >= 0) { res.writeHead(400); return res.end('path traversal denied'); }
      try {
        if (!fs.existsSync(filePath)) { res.writeHead(404); return res.end('file not found'); }
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) { res.writeHead(400); return res.end('not a file'); }
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_MAP[ext] || 'application/octet-stream';
        const fileSize = stat.size;
        const range = req.headers.range;
        function startStream(opts) {
          const stream = fs.createReadStream(filePath, Object.assign({ highWaterMark: 16777216 }, opts));
          stream.pipe(res);
          stream.on('error', function() {});
          res.on('close', function() { stream.destroy(); });
        }
        if (range) {
          const parts = range.replace(/bytes=/, '').split('-');
          let start = parseInt(parts[0], 10);
          let end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
          if (isNaN(start)) start = 0;
          if (isNaN(end) || end >= fileSize) end = fileSize - 1;
          res.writeHead(206, {
            'Content-Range': 'bytes ' + start + '-' + end + '/' + fileSize,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': contentType,
            'Cache-Control': 'no-store',
          });
          startStream({ start: start, end: end });
        } else {
          res.writeHead(200, {
            'Content-Length': fileSize,
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store',
          });
          startStream({});
        }
      } catch (e) {
        if (!res.headersSent) { res.writeHead(500); res.end('file read error'); }
      }
      return;
    }
    res.writeHead(404); res.end();
  } catch (e) {
    if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end('{"code":502,"msg":"' + e.message + '"}'); }
  }
});

server.listen(PORT);

setInterval(function() {
  var elapsed = Date.now() - lastHeartbeat;
  if (elapsed > HEARTBEAT_TIMEOUT) {
    process.exit(0);
  }
}, HEARTBEAT_CHECK_MS);
