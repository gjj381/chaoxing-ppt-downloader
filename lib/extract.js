/*
 * 学习通课件特征提取
 * 不依赖 DOM API，浏览器内容脚本与 Node 测试共用。
 */
(function (global) {
  'use strict';

  var DOC_EXTS = ['ppt', 'pptx', 'pps', 'ppsx', 'pot', 'potx', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'zip', 'rar', '7z'];
  var DOC_EXT_SET = Object.create(null);
  DOC_EXTS.forEach(function (ext) { DOC_EXT_SET[ext] = true; });

  var ID_CHARS = /^[0-9a-zA-Z_-]{16,64}$/;
  var HEX_ID = /^[0-9a-f]{20,40}$/i;
  var URL_RE = /(?:https?:)?\/\/[^\s"'<>\\`]+/gi;
  var REL_DOC_RE = /["'=(]\s*(\/(?:star3\/origin|ananas\/(?:job\/)?(?:download|status))\/[^\s"'<>\\`)]+)/gi;

  function isPlausibleId(value) {
    if (!value || typeof value !== 'string') return false;
    var id = value.trim();
    if (!ID_CHARS.test(id)) return false;
    if (!/\d/.test(id)) return false;
    return true;
  }

  function isHexId(value) {
    return !!value && HEX_ID.test(value);
  }

  function isChaoxingHost(hostname) {
    return /(^|\.)chaoxing\.com$/i.test(hostname || '') || /(^|\.)chaoxing\.cn$/i.test(hostname || '');
  }

  function safeDecode(value) {
    if (!value) return '';
    try { return decodeURIComponent(value); } catch (e) { return value; }
  }

  function guessExt(pathname, search) {
    var path = pathname || '';
    var m = path.match(/\.([a-z0-9]{2,8})$/i);
    if (m) return m[1].toLowerCase();
    if (search) {
      try {
        var params = new URLSearchParams(search);
        var hinted = params.get('filetype') || params.get('fileType') || params.get('ext');
        if (hinted && /^[a-z0-9]{2,8}$/i.test(hinted)) return hinted.toLowerCase();
      } catch (e) { /* ignore */ }
    }
    return '';
  }

  function isDocExt(ext) {
    return !!DOC_EXT_SET[String(ext || '').toLowerCase()];
  }

  function nameFromUrl(url) {
    try {
      var u = url instanceof URL ? url : new URL(url);
      var parts = u.pathname.split('/').filter(Boolean);
      var last = parts.length ? safeDecode(parts[parts.length - 1]) : '';
      if (!last || /^[0-9a-f]{20,40}$/i.test(last)) {
        var hinted = u.searchParams.get('filename') || u.searchParams.get('name');
        if (hinted) return safeDecode(hinted);
      }
      return last;
    } catch (e) {
      return '';
    }
  }

  function normalizeUrl(raw, base) {
    if (!raw || typeof raw !== 'string') return '';
    var value = raw
      .replace(/\\\//g, '/')
      .replace(/&amp;/gi, '&')
      .replace(/\\u0026/gi, '&')
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .replace(/[),;]+$/, '');
    if (!value || value === 'null' || value === 'undefined') return '';
    if (/^(javascript|data|blob|mailto):/i.test(value)) return '';
    try {
      var u = new URL(value, base || undefined);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch (e) {
      return '';
    }
  }

  function looksLikeFileLink(u, ext) {
    if (!u || !isChaoxingHost(u.hostname)) return false;
    if (isDocExt(ext)) return true;
    if (/\/ananas\/(?:job\/)?download/i.test(u.pathname)) return true;
    if (/\/star3\/origin\/[^/]+$/i.test(u.pathname) && isDocExt(ext)) return true;
    return false;
  }

  function extractFromUrl(raw, base, nameHint) {
    var out = { ids: [], links: [] };
    var href = normalizeUrl(raw, base);
    if (!href) return out;
    var u;
    try { u = new URL(href); } catch (e) { return out; }

    var idKeys = ['objectid', 'objectId', 'objectID', 'resid', 'docid'];
    for (var i = 0; i < idKeys.length; i += 1) {
      var value = u.searchParams.get(idKeys[i]);
      if (isPlausibleId(value)) out.ids.push(value.trim());
    }

    var statusMatch = u.pathname.match(/\/ananas\/status\/([^/?#]+)/i);
    if (statusMatch && isPlausibleId(statusMatch[1])) out.ids.push(statusMatch[1]);

    var originMatch = u.pathname.match(/\/star3\/origin\/([^/?#]+?)(?:\.([a-z0-9]{1,8}))?$/i);
    if (originMatch) {
      var originExt = (originMatch[2] || '').toLowerCase();
      if (isPlausibleId(originMatch[1]) && isDocExt(originExt)) out.ids.push(originMatch[1]);
    }

    var ext = guessExt(u.pathname, u.search);
    if (looksLikeFileLink(u, ext)) {
      out.links.push({
        url: u.href,
        ext: ext,
        name: nameHint || nameFromUrl(u),
        objectid: out.ids.length ? out.ids[0] : ''
      });
    }
    return out;
  }

  function mergeInto(target, source) {
    (source.ids || []).forEach(function (id) {
      var key = String(id).toLowerCase();
      if (!target._idSet[key]) {
        target._idSet[key] = true;
        target.ids.push(String(id));
      }
    });
    (source.links || []).forEach(function (link) {
      if (!link || !link.url) return;
      if (!target._linkSet[link.url]) {
        target._linkSet[link.url] = true;
        target.links.push(link);
      }
    });
    (source.downloads || []).forEach(function (url) {
      if (!url || target._downloadSet[url]) return;
      target._downloadSet[url] = true;
      target.downloads.push(url);
    });
  }

  function addId(bucket, value) {
    var id = String(value || '').trim();
    if (!isPlausibleId(id)) return;
    var key = id.toLowerCase();
    if (!bucket._idSet[key]) {
      bucket._idSet[key] = true;
      bucket.ids.push(id);
    }
  }

  function addDownload(bucket, url) {
    if (!url || bucket._downloadSet[url]) return;
    bucket._downloadSet[url] = true;
    bucket.downloads.push(url);
  }

  function makeBucket() {
    return {
      ids: [],
      links: [],
      downloads: [],
      _idSet: Object.create(null),
      _linkSet: Object.create(null),
      _downloadSet: Object.create(null)
    };
  }

  function finish(bucket) {
    return { ids: bucket.ids, links: bucket.links, downloads: bucket.downloads };
  }

  function scanHtml(html, baseUrl) {
    var bucket = makeBucket();
    if (!html || typeof html !== 'string') return finish(bucket);

    var text = html
      .replace(/\\\//g, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/&amp;/gi, '&');

    var labeled = /objectid\s*["']?\s*[:=]\s*["']?([0-9a-zA-Z_-]{16,64})/gi;
    var match;
    while ((match = labeled.exec(text))) {
      // 学习通页面里 objectid 很多（视频、题目、附件……）。
      // 只有附近同时出现文件名/下载/页数等文档字段时，才当作课件候选，避免整页噪音。
      var around = text.slice(Math.max(0, match.index - 240), match.index + 480);
      if (/(filename|fileName|download|downloadUrl|filetype|pdfUrl|\bpdf\b|\bsize\b|\bpage\b)/i.test(around)) {
        addId(bucket, match[1]);
      }
    }

    var statusPaths = /\/ananas\/status\/([0-9a-zA-Z_-]{16,64})/gi;
    while ((match = statusPaths.exec(text))) {
      addId(bucket, match[1]);
    }

    var urls = text.match(URL_RE) || [];
    var relative = [];
    var relMatch;
    REL_DOC_RE.lastIndex = 0;
    while ((relMatch = REL_DOC_RE.exec(text))) {
      if (relMatch[1]) relative.push(relMatch[1]);
    }
    urls = urls.concat(relative);

    urls.forEach(function (raw) {
      var parsed = extractFromUrl(raw, baseUrl);
      mergeInto(bucket, parsed);
    });

    var downloadJson = /["'](?:download|downloadUrl|downurl|downUrl|pdf|pdfUrl)["']\s*:\s*["']([^"']+)["']/gi;
    while ((match = downloadJson.exec(text))) {
      var url = normalizeUrl(match[1], baseUrl);
      if (url) {
        addDownload(bucket, url);
        mergeInto(bucket, extractFromUrl(url, baseUrl));
      }
    }

    return finish(bucket);
  }

  function scanDocument(doc) {
    var bucket = makeBucket();
    if (!doc) return finish(bucket);
    var base = doc.baseURI || (doc.location && doc.location.href) || undefined;

    var nodes = doc.querySelectorAll('a[href], iframe[src], frame[src], embed[src], object[data], source[src], link[href]');
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i];
      var raw = el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('data');
      if (!raw) continue;
      var nameHint = el.getAttribute('download') || el.getAttribute('title') || '';
      mergeInto(bucket, extractFromUrl(raw, base, nameHint || undefined));
    }

    var idNodes = doc.querySelectorAll('[data-objectid], [data-object-id], [objectid]');
    for (var j = 0; j < idNodes.length; j += 1) {
      var node = idNodes[j];
      var idValue = node.getAttribute('data-objectid') || node.getAttribute('data-object-id') || node.getAttribute('objectid');
      addId(bucket, idValue);
    }

    var scripts = doc.scripts || [];
    for (var k = 0; k < scripts.length; k += 1) {
      var scriptText = scripts[k].textContent;
      if (scriptText && scriptText.length > 20) mergeInto(bucket, scanHtml(scriptText, base));
    }

    try {
      var html = doc.documentElement ? doc.documentElement.outerHTML : '';
      if (html && html.length <= 3500000) mergeInto(bucket, scanHtml(html, base));
    } catch (e) { /* ignore */ }

    return finish(bucket);
  }

  var api = {
    DOC_EXTS: DOC_EXTS,
    isPlausibleId: isPlausibleId,
    isHexId: isHexId,
    isDocExt: isDocExt,
    guessExt: guessExt,
    nameFromUrl: nameFromUrl,
    normalizeUrl: normalizeUrl,
    extractFromUrl: extractFromUrl,
    scanHtml: scanHtml,
    scanDocument: scanDocument
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CXPPTExtract = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
