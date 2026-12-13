'use strict';

/*
 * 学习通 PPT 下载助手 —— 页面悬浮面板
 * 负责：汇总后台推送的课件、解析状态接口、下载文件、进度与交互。
 */
(function () {
  if (window.__CXPPT_PANEL__) return;
  window.__CXPPT_PANEL__ = true;

  const ICON = {
    download:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4 19.5h16"/></svg>',
    slide:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4"/><path d="M8.5 20h7"/><path d="m10 8 4 2-4 2Z" fill="currentColor" stroke="none"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
    help:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2 1-1.2 1.9"/><path d="M12 17h.01"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.4"/><path d="M20 5v6h-6"/></svg>',
    radar:
      '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="24" cy="24" r="4"/><path d="M24 20V8"/><path d="M27.5 22.5 38 15"/><path d="M27 26.5 36 34"/><path d="M21 26.5 12 34"/><path d="M20.5 22.5 10 15"/></svg>',
    check:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>'
  };

  const STATE = {
    items: new Map(),
    open: false,
    booted: false,
    visibleCount: 0,
    busyAll: false,
    batchDone: 0,
    batchTotal: 0,
    bubbleTimer: null,
    toastTimer: null
  };

  const MEDIA_EXTS = new Set([
    'mp4', 'm4v', 'avi', 'mov', 'wmv', 'flv', 'mkv', 'webm',
    'mp3', 'm4a', 'aac', 'wav', 'ogg', 'flac',
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'
  ]);

  const resolveQueue = [];
  const resolvingKeys = new Set();
  const controllers = new Map();
  let resolveActive = 0;
  let shadow = null;
  let refs = {};
  let itemEls = new Map();

  /* ---------------- 小工具 ---------------- */

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, '&#96;');
  }

  function extOf(value) {
    const match = String(value || '').match(/\.([a-z0-9]{2,8})(?:$|[?#])/i);
    return match ? match[1].toLowerCase() : '';
  }

  function safeExt(value) {
    const ext = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return ext.length >= 2 && ext.length <= 8 ? ext : '';
  }

  function ensureExtension(name, ext) {
    const clean = sanitizeFilename(name);
    if (!clean) return ext && ext !== 'file' ? `课件.${ext}` : '课件';
    if (extOf(clean) || ext === 'file') return clean;
    return ext ? `${clean}.${ext}` : clean;
  }

  function sanitizeFilename(value) {
    let name = String(value == null ? '' : value)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .replace(/[. ]+$/, '');
    if (!name) name = '课件';
    if (name.length > 160) {
      const ext = extOf(name);
      const base = ext ? name.slice(0, -(ext.length + 1)) : name;
      name = base.slice(0, 160 - (ext ? ext.length + 1 : 0)) + (ext ? `.${ext}` : '');
    }
    return name;
  }

  function decodeName(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text) return '';
    if (/%(?:[0-9a-f]{2})/i.test(text)) {
      try { return decodeURIComponent(text); } catch (error) { /* ignore */ }
    }
    return text;
  }

  function fmtSize(bytes) {
    const size = Number(bytes);
    if (!Number.isFinite(size) || size <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = size;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    const digits = index === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits).replace(/\.0+$/, '')} ${units[index]}`;
  }

  function toNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
  }

  function pick(object, keys) {
    if (!object || typeof object !== 'object') return '';
    for (const key of keys) {
      const value = object[key];
      if (value === undefined || value === null) continue;
      const text = String(value).trim();
      if (text && text !== 'null' && text !== 'undefined') return value;
    }
    return '';
  }

  function kindOf(ext) {
    const value = String(ext || '').toLowerCase();
    if (['ppt', 'pptx', 'pps', 'ppsx', 'pot', 'potx'].includes(value)) return { label: 'PPT', cls: 'ppt' };
    if (value === 'pdf') return { label: 'PDF', cls: 'pdf' };
    if (['doc', 'docx'].includes(value)) return { label: 'DOC', cls: 'doc' };
    if (['xls', 'xlsx'].includes(value)) return { label: 'XLS', cls: 'xls' };
    if (['zip', 'rar', '7z'].includes(value)) return { label: 'ZIP', cls: 'zip' };
    return { label: 'FILE', cls: 'file' };
  }

  function isMediaItem(item) {
    if (!item) return false;
    return MEDIA_EXTS.has(String(item.ext || '').toLowerCase()) ||
      MEDIA_EXTS.has(extOf(item.filename));
  }

  function absoluteUrl(value) {
    if (!value) return '';
    let text = String(value).replace(/&amp;/gi, '&').trim();
    if (text.startsWith('//')) text = `${location.protocol}${text}`;
    if (location.protocol === 'https:' && /^http:\/\//i.test(text)) text = text.replace(/^http:/i, 'https:');
    try {
      const parsed = new URL(text, location.href);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.href;
    } catch (error) {
      return '';
    }
  }

  function nameFromUrl(url) {
    try {
      const parsed = new URL(url);
      const parts = parsed.pathname.split('/').filter(Boolean);
      const last = parts.length ? decodeName(parts[parts.length - 1]) : '';
      if (last && !/^[0-9a-f]{20,40}$/i.test(last)) return last;
      const hinted = parsed.searchParams.get('filename') || parsed.searchParams.get('name');
      return hinted ? decodeName(hinted) : '';
    } catch (error) {
      return '';
    }
  }

  function shortName(value) {
    const text = String(value || '');
    return text.length > 26 ? `${text.slice(0, 24)}…` : text;
  }

  /* ---------------- 与后台通信 ---------------- */

  function sendBg(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(response || null);
        });
      } catch (error) {
        resolve(null);
      }
    });
  }

  function patchItem(item) {
    if (!item || !item.key) return;
    const patch = {
      filename: item.filename,
      ext: item.ext,
      size: item.size,
      pages: item.pages,
      downloadUrl: item.downloadUrl,
      pdfUrl: item.pdfUrl,
      resolvedAt: item.resolvedAt,
      status: item.status,
      error: item.error,
      original: item.original
    };
    Object.keys(patch).forEach((key) => {
      if (patch[key] === undefined) delete patch[key];
    });
    sendBg({ type: 'CX_PATCH', key: item.key, patch });
  }

  /* ---------------- 状态解析 ---------------- */

  function parseJson(text) {
    if (!text) return null;
    const trimmed = String(text).replace(/^\uFEFF/, '').trim();
    if (!/^\{/.test(trimmed)) return null;
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      return null;
    }
  }

  function fetchWithTimeout(url, options, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout || 12000);
    return fetch(url, Object.assign({}, options, { signal: controller.signal }))
      .finally(() => clearTimeout(timer));
  }

  async function fetchStatusLocal(objectid) {
    const id = encodeURIComponent(objectid);
    const stamp = Date.now();
    const paths = [
      `/ananas/status/${id}?flag=normal&_dc=${stamp}`,
      `/ananas/status?objectid=${id}&flag=normal&_dc=${stamp}`
    ];

    for (const path of paths) {
      try {
        const response = await fetchWithTimeout(path, {
          credentials: 'include',
          cache: 'no-store',
          headers: {
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest'
          }
        }, 12000);
        if (!response.ok) continue;
        const type = response.headers.get('content-type') || '';
        if (/text\/html/i.test(type)) continue;
        const data = parseJson(await response.text());
        if (data && (data.download || data.pdf || data.filename || data.name)) return data;
      } catch (error) {
        // 尝试下一个地址
      }
    }
    return null;
  }

  function statusMedia(raw) {
    const data = raw && raw.data && typeof raw.data === 'object' ? raw.data : raw;
    if (!data || typeof data !== 'object') return false;
    const kind = String(pick(data, ['filetype', 'type', 'ext'])).toLowerCase();
    if (/(video|audio|m3u8)/.test(kind)) return true;
    const ext = extOf(pick(data, ['filename', 'name', 'fileName'])) ||
      extOf(pick(data, ['download', 'downloadUrl'])) ||
      safeExt(pick(data, ['filetype', 'type', 'ext']));
    return MEDIA_EXTS.has(ext);
  }

  async function getMeta(objectid) {
    if (!objectid) return null;
    const local = await fetchStatusLocal(objectid);
    if (local) {
      if (statusMedia(local)) return { media: true };
      return normalizeStatus(local, objectid);
    }
    const remote = await Promise.race([
      sendBg({ type: 'CX_STATUS', objectid }),
      sleep(12000).then(() => null)
    ]);
    if (remote && remote.ok && remote.data) {
      if (statusMedia(remote.data)) return { media: true };
      return normalizeStatus(remote.data, objectid);
    }
    return null;
  }

  function normalizeStatus(raw, objectid) {
    const data = raw && raw.data && typeof raw.data === 'object' ? raw.data : raw;
    if (!data || typeof data !== 'object') return null;

    const kindHint = String(pick(data, ['filetype', 'type', 'ext'])).toLowerCase();
    if (/(video|audio|m3u8)/.test(kindHint)) return null;

    const downloadUrl = absoluteUrl(pick(data, ['download', 'downloadUrl', 'downurl', 'downUrl']));
    const pdfUrl = absoluteUrl(pick(data, ['pdf', 'pdfUrl']));
    if (!downloadUrl && !pdfUrl) return null;

    let filename = decodeName(pick(data, ['filename', 'name', 'fileName', 'title']));
    let ext = extOf(filename) || extOf(downloadUrl) || extOf(pdfUrl) || safeExt(pick(data, ['filetype', 'type', 'ext']));
    if (!ext) ext = 'ppt';
    if (MEDIA_EXTS.has(ext)) return null;

    if (!filename) filename = `课件_${String(objectid).slice(0, 8)}`;
    filename = ensureExtension(filename, ext);
    ext = extOf(filename) || ext;

    return {
      filename,
      ext,
      size: toNumber(pick(data, ['size', 'filesize', 'fileSize'])),
      pages: toNumber(pick(data, ['page', 'pages', 'pageCount'])),
      downloadUrl,
      pdfUrl,
      original: !!downloadUrl,
      status: 'ready',
      error: ''
    };
  }

  function metaFromLink(link) {
    if (!link || !link.url) return null;
    const url = absoluteUrl(link.url);
    if (!url) return null;
    const ext = safeExt(link.ext) || extOf(url) || 'file';
    if (MEDIA_EXTS.has(ext)) return null;
    const name = decodeName(link.name) || nameFromUrl(url) || `课件_${String(Date.now()).slice(-6)}`;
    return {
      filename: ensureExtension(name, ext),
      ext,
      size: 0,
      pages: 0,
      downloadUrl: url,
      pdfUrl: ext === 'pdf' ? url : '',
      original: ext !== 'pdf',
      status: 'ready',
      error: ''
    };
  }

  function enqueueResolve(key) {
    if (!key || resolvingKeys.has(key) || resolveQueue.indexOf(key) !== -1) return;
    resolveQueue.push(key);
    pumpResolve();
  }

  function pumpResolve() {
    while (resolveActive < 3 && resolveQueue.length) {
      const key = resolveQueue.shift();
      const item = STATE.items.get(key);
      if (!item || item.resolvedAt || item.resolving) continue;
      resolveActive += 1;
      resolvingKeys.add(key);
      resolveItem(key).finally(() => {
        resolveActive -= 1;
        resolvingKeys.delete(key);
        pumpResolve();
      });
    }
  }

  async function resolveItem(key) {
    const item = STATE.items.get(key);
    if (!item || item.resolving) return;

    item.resolving = true;
    item.error = '';
    render();

    let meta = null;
    try {
      if (item.objectid) meta = await getMeta(item.objectid);
    } catch (error) {
      meta = null;
    }
    if (!meta && item.directDownloads && item.directDownloads.length) {
      meta = metaFromLink({ url: item.directDownloads[0], ext: item.ext, name: item.filename });
    }
    if (!meta && item.links && item.links.length) meta = metaFromLink(item.links[0]);

    const latest = STATE.items.get(key);
    if (!latest) return;

    if (meta && meta.media) {
      latest.media = true;
      latest.resolving = false;
      latest.resolvedAt = Date.now();
      latest.status = 'hidden';
      patchItem(latest);
      render();
      return;
    }

    if (meta) {
      Object.assign(latest, meta);
      latest.resolvedAt = Date.now();
      latest.status = 'ready';
      latest.error = '';
      patchItem(latest);
    } else {
      latest.status = 'error';
      latest.error = '没有获取到下载地址，可重试或点“打开”手动保存';
      latest.resolvedAt = Date.now();
    }
    latest.resolving = false;
    render();
  }

  function ensureResolvedAll() {
    STATE.items.forEach((item) => {
      if (item.resolvedAt || item.resolving) return;
      if (!item.objectid && !(item.links && item.links.length)) return;
      enqueueResolve(item.key);
    });
  }

  /* ---------------- 下载 ---------------- */

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename || '课件';
    anchor.style.display = 'none';
    (document.body || document.documentElement).appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }

  function triggerDirectDownload(url, filename) {
    const anchor = document.createElement('a');
    anchor.href = url;
    if (filename) anchor.download = filename;
    anchor.target = '_blank';
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    (document.body || document.documentElement).appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function blobDownload(url, item, controller) {
    let referrer = '';
    try {
      if (item.frameUrl && new URL(item.frameUrl).origin === location.origin) referrer = item.frameUrl;
    } catch (error) {
      referrer = '';
    }

    const init = {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
      referrerPolicy: 'no-referrer-when-downgrade'
    };
    if (referrer) init.referrer = referrer;

    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, aborted: true, reason: '已取消' };
      return { ok: false, reason: '网络请求失败（可能受跨域限制）' };
    }

    if (!response.ok) return { ok: false, reason: `服务器返回 ${response.status}` };

    const type = (response.headers.get('content-type') || '').toLowerCase();
    if (type.includes('text/html') || type.includes('application/json')) {
      return { ok: false, reason: '服务器返回的不是文件' };
    }

    const total = Number(response.headers.get('content-length')) || Number(item.size) || 0;
    let received = 0;
    let lastPaint = 0;
    const chunks = [];

    const paint = (force) => {
      const now = Date.now();
      if (!force && now - lastPaint < 120) return;
      lastPaint = now;
      item.progress = total > 0 ? Math.min(received / total, 0.99) : null;
      item.progressText = total > 0 ? `${fmtSize(received)} / ${fmtSize(total)}` : `已下载 ${fmtSize(received)}`;
      updateProgressDom(item);
    };

    try {
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength) {
            chunks.push(value);
            received += value.byteLength;
            paint(false);
          }
        }
      } else {
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength) {
          chunks.push(new Uint8Array(buffer));
          received = buffer.byteLength;
          paint(true);
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, aborted: true, reason: '已取消' };
      return { ok: false, reason: '下载中断，请重试' };
    }

    if (!received) return { ok: false, reason: '文件内容为空' };

    paint(true);
    const blob = new Blob(chunks, { type: type || 'application/octet-stream' });
    triggerBlobDownload(blob, item.filename);
    return { ok: true, size: received };
  }

  async function startDownload(key, options) {
    const opts = options || {};
    const item = STATE.items.get(key);
    if (!item) return false;
    if (item.busy) return false;

    if ((!item.downloadUrl && !item.pdfUrl) && item.objectid) {
      await resolveItem(key);
    }

    const current = STATE.items.get(key);
    if (!current || current.busy) return false;

    if (current.objectid && Date.now() - (current.resolvedAt || 0) > 90000) {
      const fresh = await getMeta(current.objectid);
      if (fresh) {
        Object.assign(current, fresh);
        current.resolvedAt = Date.now();
        patchItem(current);
      }
    }

    const candidates = [];
    if (current.downloadUrl) candidates.push({ url: current.downloadUrl, label: '原始文件' });
    if (current.pdfUrl && current.pdfUrl !== current.downloadUrl) candidates.push({ url: current.pdfUrl, label: 'PDF' });
    if (!candidates.length && current.links && current.links.length && current.links[0].url) {
      const fallback = absoluteUrl(current.links[0].url);
      if (fallback) candidates.push({ url: fallback, label: '文件' });
    }

    if (!candidates.length) {
      if (!opts.silent) toast('没有可下载的地址，请点“重试”', 'error');
      return false;
    }

    const controller = new AbortController();
    controllers.set(key, controller);
    current.busy = true;
    current.downloaded = false;
    current.error = '';
    current.progress = 0;
    current.progressText = '准备下载…';
    current.viaBrowser = false;
    render();

    let lastReason = '';
    try {
      for (const candidate of candidates) {
        if (controller.signal.aborted) break;
        const result = await blobDownload(candidate.url, current, controller);
        if (result.ok) {
          current.downloaded = true;
          current.busy = false;
          current.progress = 1;
          current.progressText = '';
          current.status = 'ready';
          if (!opts.silent) toast(`已开始下载：${shortName(current.filename)}`, 'success');
          return true;
        }
        if (result.aborted) {
          current.busy = false;
          current.progress = null;
          current.progressText = '';
          if (!opts.silent) toast('已取消下载');
          return false;
        }
        lastReason = result.reason || lastReason;
      }

      if (controller.signal.aborted) {
        current.busy = false;
        current.progress = null;
        current.progressText = '';
        return false;
      }

      // 跨域或权限限制导致无法读取文件时，退回浏览器原生下载：
      // 从页面里点击链接，会带上 Cookie 与 Referer，成功率最高。
      let directCandidate = candidates[0];
      if (candidates.length > 1 && /401|403/.test(lastReason)) directCandidate = candidates[1];
      triggerDirectDownload(directCandidate.url, current.filename);
      current.downloaded = true;
      current.viaBrowser = true;
      current.status = 'ready';
      current.progress = 1;
      current.progressText = '';
      if (!opts.silent) {
        toast('已交给浏览器下载；若没有开始，请点“打开”手动保存', 'warn', 5200);
      }
      return true;
    } finally {
      controllers.delete(key);
      const latest = STATE.items.get(key);
      if (latest) {
        latest.busy = false;
        latest.progressText = latest.downloaded ? '' : latest.progressText;
      }
      render();
    }
  }

  function cancelDownload(key) {
    const controller = controllers.get(key);
    if (controller) controller.abort();
  }

  async function downloadAll() {
    if (STATE.busyAll) return;
    const targets = visibleItems().filter((item) => !item.downloaded);
    if (!targets.length) {
      toast('没有待下载的课件');
      return;
    }

    STATE.busyAll = true;
    STATE.batchDone = 0;
    STATE.batchTotal = targets.length;
    render();
    if (targets.length > 1) {
      toast('开始批量下载；若浏览器询问，请允许下载多个文件', 'warn', 5200);
    }

    for (const item of targets) {
      if (!STATE.items.has(item.key)) continue;
      try {
        await startDownload(item.key, { silent: true });
      } catch (error) {
        // 单个失败不影响后续
      }
      STATE.batchDone += 1;
      render();
      await sleep(650);
    }

    STATE.busyAll = false;
    render();
    toast(`已处理 ${STATE.batchDone} 个课件`, 'success');
  }

  async function copyLink(key) {
    const item = STATE.items.get(key);
    if (!item) return;
    if (!item.downloadUrl && item.objectid) await resolveItem(key);
    const latest = STATE.items.get(key);
    const url = latest && (latest.downloadUrl || latest.pdfUrl || (latest.links && latest.links[0] && latest.links[0].url));
    if (!url) {
      toast('暂时没有可复制的链接', 'error');
      return;
    }
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch (error) {
      copied = false;
    }
    if (!copied) {
      const textarea = document.createElement('textarea');
      textarea.value = url;
      textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      (document.body || document.documentElement).appendChild(textarea);
      textarea.select();
      try { copied = document.execCommand('copy'); } catch (error) { copied = false; }
      textarea.remove();
    }
    toast(copied ? '下载链接已复制' : '复制失败，请手动选择链接', copied ? 'success' : 'error');
  }

  function openLink(key) {
    const item = STATE.items.get(key);
    if (!item) return;
    const url = absoluteUrl(item.downloadUrl || item.pdfUrl || (item.links && item.links[0] && item.links[0].url));
    if (!url) {
      toast('暂时没有可打开的链接', 'error');
      return;
    }
    triggerDirectDownload(url, item.filename);
  }

  function retryItem(key) {
    const item = STATE.items.get(key);
    if (!item) return;
    item.resolvedAt = 0;
    item.status = 'pending';
    item.error = '';
    render();
    enqueueResolve(key);
  }

  /* ---------------- 渲染 ---------------- */

  function itemHtml(item) {
    const name = item.filename || item.name || item.frameTitle || `课件 ${String(item.key).replace(/^\w+:/, '').slice(0, 6)}`;
    const kind = kindOf(item.ext);
    const metaParts = [];
    if (item.size) metaParts.push(fmtSize(item.size));
    if (item.pages) metaParts.push(`${item.pages} 页`);
    if (item.downloadUrl) metaParts.push(item.original === false ? 'PDF 版' : '原始文件');
    if (item.viaBrowser) metaParts.push('浏览器下载');

    let metaHtml = '';
    if (item.busy) {
      metaHtml = '';
    } else if (item.resolving) {
      metaHtml = '<span class="muted">正在解析课件信息…</span>';
    } else if (item.status === 'error') {
      metaHtml = `<span class="err">${escapeHtml(item.error || '解析失败')}</span>`;
    } else {
      metaHtml = metaParts.length ? `<span>${escapeHtml(metaParts.join(' · '))}</span>` : '<span class="muted">等待解析</span>';
    }

    const canLink = !!(item.downloadUrl || item.pdfUrl || (item.links && item.links.length));
    const extraLinks = canLink && !item.error
      ? `<button class="text-btn" data-action="copy">复制链接</button><button class="text-btn" data-action="open">打开</button>`
      : '';

    let actionHtml = '';
    if (item.busy) {
      actionHtml = '<button class="btn ghost" data-action="cancel">取消</button>';
    } else if (item.resolving) {
      actionHtml = '<span class="spinner" aria-label="解析中"></span>';
    } else if (item.status === 'error') {
      actionHtml = '<button class="btn" data-action="retry">重试</button>';
    } else {
      actionHtml = `<button class="btn" data-action="download">${item.downloaded ? '再次下载' : '下载'}</button>`;
    }

    return `<article class="item${item.downloaded ? ' is-done' : ''}" data-key="${escapeAttr(item.key)}" role="listitem">
      <div class="ficon ${kind.cls}">${kind.label}</div>
      <div class="main">
        <div class="name" title="${escapeAttr(name)}">${escapeHtml(name)}</div>
        <div class="meta">${metaHtml}${extraLinks}</div>
        ${item.busy ? progressHtml(item) : ''}
      </div>
      <div class="act">${actionHtml}</div>
    </article>`;
  }

  function progressHtml(item) {
    const percent = item.progress == null ? 0 : Math.max(0, Math.min(100, Math.round(item.progress * 100)));
    return `<div class="progress${item.progress == null ? ' is-indeterminate' : ''}">
      <i style="width:${item.progress == null ? 32 : percent}%"></i>
      <span>${escapeHtml(item.progressText || '下载中…')}</span>
    </div>`;
  }

  function updateProgressDom(item) {
    const element = itemEls.get(item.key);
    if (!element) return;
    const bar = element.querySelector('.progress > i');
    const label = element.querySelector('.progress > span');
    if (bar) {
      if (item.progress == null) {
        element.querySelector('.progress').classList.add('is-indeterminate');
      } else {
        element.querySelector('.progress').classList.remove('is-indeterminate');
        bar.style.width = `${Math.max(0, Math.min(100, Math.round(item.progress * 100)))}%`;
      }
    }
    if (label) label.textContent = item.progressText || '下载中…';
  }

  function emptyHtml() {
    return `<div class="empty">
      <div class="radar">${ICON.radar}<span></span><span></span></div>
      <h3>正在监听本章节</h3>
      <p>打开包含 PPT / PDF 的章节后，课件会自动出现在这里。</p>
      <button class="ghost-btn small" data-action="rescan">${ICON.refresh}<span>重新扫描</span></button>
    </div>`;
  }

  function visibleItems() {
    const allItems = Array.from(STATE.items.values())
      .filter((item) => item.status !== 'hidden' && !item.media && !isMediaItem(item))
      .sort((a, b) => {
        const nameA = a.filename || a.name || a.frameTitle || '';
        const nameB = b.filename || b.name || b.frameTitle || '';
        const compared = nameA.localeCompare(nameB, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
        if (compared !== 0) return compared;
        return (a.foundAt || 0) - (b.foundAt || 0);
      });

    const knownUrls = new Set();
    allItems.forEach((item) => {
      if (String(item.key).indexOf('url:') === 0) return;
      [item.downloadUrl, item.pdfUrl].forEach((url) => { if (url) knownUrls.add(url); });
      (item.links || []).forEach((link) => { if (link && link.url) knownUrls.add(link.url); });
    });

    return allItems.filter((item) => {
      if (String(item.key).indexOf('url:') !== 0) return true;
      return !knownUrls.has(item.url);
    });
  }

  function render() {
    if (!shadow) return;
    const items = visibleItems();
    const count = items.length;
    STATE.visibleCount = count;
    const scrollTop = refs.list ? refs.list.scrollTop : 0;

    if (refs.badge) {
      refs.badge.textContent = count > 99 ? '99+' : String(count);
      refs.badge.hidden = count === 0;
    }
    if (refs.count) refs.count.innerHTML = `已发现 <b>${count}</b> 个`;
    if (refs.subtitle) {
      refs.subtitle.textContent = count ? '点击下载，自动保存原始文件' : '自动识别本章节 PPT';
    }

    if (refs.list) {
      refs.list.innerHTML = count ? items.map(itemHtml).join('') : emptyHtml();
      refs.list.scrollTop = scrollTop;
      itemEls = new Map();
      refs.list.querySelectorAll('.item').forEach((element) => {
        if (element.dataset && element.dataset.key) itemEls.set(element.dataset.key, element);
      });
    }

    if (refs.foot) refs.foot.hidden = count === 0;
    if (refs.downloadAll) {
      refs.downloadAll.disabled = STATE.busyAll;
      const label = refs.downloadAll.querySelector('span');
      if (label) {
        label.textContent = STATE.busyAll
          ? `下载中 ${STATE.batchDone + 1}/${STATE.batchTotal}`
          : '全部下载';
      }
    }
  }

  function toast(message, type, duration) {
    if (!refs.toast) return;
    refs.toast.textContent = message;
    refs.toast.className = `toast is-${type || 'info'}`;
    refs.toast.hidden = false;
    if (refs.panel) refs.panel.classList.add('has-toast');
    if (STATE.toastTimer) clearTimeout(STATE.toastTimer);
    const ms = duration || (String(message).length > 28 ? 5200 : 3200);
    STATE.toastTimer = setTimeout(() => {
      refs.toast.hidden = true;
      if (refs.panel) refs.panel.classList.remove('has-toast');
    }, ms);
  }

  function showBubble(count) {
    if (!refs.bubble || STATE.open) return;
    refs.bubble.textContent = `发现 ${count} 个课件，点击查看`;
    refs.bubble.hidden = false;
    if (STATE.bubbleTimer) clearTimeout(STATE.bubbleTimer);
    STATE.bubbleTimer = setTimeout(() => {
      refs.bubble.hidden = true;
    }, 5200);
  }

  function setOpen(open) {
    stateOpen(Boolean(open));
  }

  function stateOpen(open) {
    STATE.open = open;
    if (refs.panel) {
      refs.panel.hidden = !open;
      if (open) {
        refs.panel.classList.remove('animate');
        void refs.panel.offsetWidth;
        refs.panel.classList.add('animate');
      }
    }
    if (refs.launcher) refs.launcher.hidden = open;
    if (refs.bubble) refs.bubble.hidden = true;
    if (open) render();
  }

  function mergeState(rawItems, options) {
    const opts = options || {};
    const previousCount = STATE.visibleCount || 0;
    const next = new Map();

    (Array.isArray(rawItems) ? rawItems : []).forEach((raw) => {
      if (!raw || typeof raw.key !== 'string') return;
      const previous = STATE.items.get(raw.key);
      const item = Object.assign({}, previous || {}, raw);
      if (previous) {
        item.busy = previous.busy;
        item.progress = previous.progress;
        item.progressText = previous.progressText;
        item.downloaded = previous.downloaded;
        item.viaBrowser = previous.viaBrowser;
        item.resolving = previous.resolving;
      }
      if (!Array.isArray(item.links)) item.links = [];
      if (!Array.isArray(item.directDownloads)) item.directDownloads = [];
      next.set(item.key, item);
    });

    STATE.items = next;
    render();
    ensureResolvedAll();

    if (!opts.initial && STATE.visibleCount > previousCount && STATE.booted) {
      showBubble(STATE.visibleCount);
    }
  }

  /* ---------------- 事件 ---------------- */

  function handleClick(event) {
    const target = event.target instanceof Element ? event.target.closest('[data-action]') : null;
    if (!target) return;
    const action = target.dataset.action;
    const itemElement = target.closest('[data-key]');
    const key = itemElement ? itemElement.dataset.key : '';

    switch (action) {
      case 'toggle':
        setOpen(!STATE.open);
        break;
      case 'close':
        setOpen(false);
        break;
      case 'help':
        if (refs.help) refs.help.hidden = false;
        break;
      case 'help-close':
        if (refs.help) refs.help.hidden = true;
        break;
      case 'rescan':
        sendBg({ type: 'CX_RESCAN' });
        toast('正在重新扫描本章节…');
        break;
      case 'clear':
        STATE.items.clear();
        controllers.forEach((controller) => controller.abort());
        controllers.clear();
        render();
        sendBg({ type: 'CX_CLEAR' });
        toast('已清空列表，可点“重新扫描”再次识别');
        break;
      case 'download':
        startDownload(key);
        break;
      case 'cancel':
        cancelDownload(key);
        break;
      case 'retry':
        retryItem(key);
        break;
      case 'copy':
        copyLink(key);
        break;
      case 'open':
        openLink(key);
        break;
      case 'download-all':
        downloadAll();
        break;
      default:
        break;
    }
  }

  function buildUi() {
    const template = `
      <button class="launcher" type="button" data-action="toggle" aria-label="打开学习通课件下载面板">
        <span class="launcher-icon">${ICON.download}</span>
        <span class="launcher-text">课件下载</span>
        <span class="badge" id="cx-badge" hidden>0</span>
      </button>
      <div class="bubble" id="cx-bubble" hidden></div>
      <section class="panel" id="cx-panel" hidden aria-label="学习通课件下载">
        <header class="head">
          <div class="logo">${ICON.slide}</div>
          <div class="head-text">
            <h1>课件下载</h1>
            <p id="cx-subtitle">自动识别本章节 PPT</p>
          </div>
          <button class="icon-btn" type="button" data-action="help" title="使用说明" aria-label="使用说明">${ICON.help}</button>
          <button class="icon-btn" type="button" data-action="close" title="收起" aria-label="收起">${ICON.close}</button>
        </header>
        <div class="toolbar">
          <span class="count" id="cx-count">已发现 <b>0</b> 个</span>
          <button class="link-btn" type="button" data-action="rescan">${ICON.refresh}<span>重新扫描</span></button>
        </div>
        <div class="list" id="cx-list" role="list"></div>
        <footer class="foot" id="cx-foot" hidden>
          <button class="primary-btn" type="button" data-action="download-all">${ICON.download}<span>全部下载</span></button>
          <button class="ghost-btn" type="button" data-action="clear">清空</button>
        </footer>
        <div class="toast" id="cx-toast" hidden></div>
        <div class="help" id="cx-help" hidden>
          <div class="help-head">
            <h2>使用说明</h2>
            <button class="icon-btn" type="button" data-action="help-close" aria-label="关闭说明">${ICON.close}</button>
          </div>
          <ol>
            <li>进入课程章节后，页面里的 PPT / PDF 课件会被自动识别。</li>
            <li>点“下载”会优先保存原始文件，并显示实时进度。</li>
            <li>若浏览器提示“下载多个文件”，请选择允许。</li>
            <li>若下载没有开始，点课件右侧的“打开”，在新标签页里按 Ctrl + S 保存。</li>
            <li>课件链接有时效，面板会在下载前自动刷新；识别失败时点“重试”。</li>
          </ol>
          <p class="tip">扩展只在当前浏览器内读取页面中的课件信息，不会上传任何数据。</p>
        </div>
      </section>
    `;

    const wrapper = document.createElement('div');
    wrapper.className = 'cxppt';
    wrapper.innerHTML = template;
    shadow.appendChild(wrapper);

    refs = {
      launcher: wrapper.querySelector('.launcher'),
      badge: wrapper.querySelector('#cx-badge'),
      bubble: wrapper.querySelector('#cx-bubble'),
      panel: wrapper.querySelector('#cx-panel'),
      subtitle: wrapper.querySelector('#cx-subtitle'),
      count: wrapper.querySelector('#cx-count'),
      list: wrapper.querySelector('#cx-list'),
      foot: wrapper.querySelector('#cx-foot'),
      downloadAll: wrapper.querySelector('.primary-btn'),
      toast: wrapper.querySelector('#cx-toast'),
      help: wrapper.querySelector('#cx-help')
    };

    shadow.addEventListener('click', handleClick);
    if (refs.bubble) {
      refs.bubble.addEventListener('click', () => setOpen(true));
    }
  }

  function listenBackground() {
    try {
      chrome.runtime.onMessage.addListener((message) => {
        if (!message || typeof message.type !== 'string') return;
        if (message.type === 'CX_STATE' && message.state) {
          mergeState(message.state.items);
        } else if (message.type === 'CX_TOGGLE') {
          setOpen(!STATE.open);
        }
      });
    } catch (error) {
      // ignore
    }
  }

  async function boot() {
    if (document.getElementById('cxppt-root')) return;
    if (/^passport\d*\./i.test(location.hostname) || location.hostname === 'passport.chaoxing.com') return;

    const host = document.createElement('div');
    host.id = 'cxppt-root';
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    shadow = host.attachShadow({ mode: 'open' });

    let css = '';
    try {
      const response = await fetch(chrome.runtime.getURL('content/panel.css'));
      css = await response.text();
    } catch (error) {
      css = '';
    }
    const style = document.createElement('style');
    style.textContent = css;
    shadow.appendChild(style);

    buildUi();
    try {
      (document.body || document.documentElement).appendChild(host);
    } catch (error) {
      return;
    }

    listenBackground();
    const response = await sendBg({ type: 'CX_GET_STATE' });
    if (response && response.ok && response.state) {
      mergeState(response.state.items, { initial: true });
    } else {
      render();
    }
    STATE.booted = true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
