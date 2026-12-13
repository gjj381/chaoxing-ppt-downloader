'use strict';

/*
 * 学习通页面识别桥接脚本（注入所有 iframe）
 * 扫描当前文档中的 objectid / 课件直链，并把结果汇总到后台。
 */
(function () {
  if (window.__CXPPT_BRIDGE__) return;
  window.__CXPPT_BRIDGE__ = true;

  const EX = window.CXPPTExtract;
  if (!EX) return;

  const MIN_SCAN_GAP = 2600;
  let lastScanAt = 0;
  let lastSignature = '';
  let timer = null;
  let lastHref = location.href;

  function genericTitle(title) {
    return !title || /^(学习通|超星学习通|超星|登录|安全验证)$/.test(title) || /学习通$/.test(title);
  }

  function pageTitle() {
    let title = (document.title || '').replace(/\s+/g, ' ').trim();
    if (!genericTitle(title)) return title.slice(0, 120);

    const selectors = ['.chapter_title', '.chapterTitle', '.prev_title', '.article-title', 'h1', 'h2'];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      const text = node && node.textContent ? node.textContent.replace(/\s+/g, ' ').trim() : '';
      if (text && text.length > 1 && text.length < 120 && !genericTitle(text)) return text;
    }
    return title.slice(0, 120);
  }

  function sendCandidates(payload) {
    try {
      const result = chrome.runtime.sendMessage(payload);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (error) {
      // 扩展重新加载时上下文会失效，忽略即可
    }
  }

  function scan() {
    lastScanAt = Date.now();
    let data;
    try {
      data = EX.scanDocument(document);
    } catch (error) {
      return;
    }

    const ids = (data.ids || []).slice(0, 20);
    const links = (data.links || []).slice(0, 12);
    const downloads = (data.downloads || []).slice(0, 6);
    if (!ids.length && !links.length && !downloads.length) return;

    const title = pageTitle();
    const signature = JSON.stringify([
      ids.map((id) => String(id).toLowerCase()),
      links.map((link) => link.url),
      downloads,
      title
    ]);
    if (signature === lastSignature) return;
    lastSignature = signature;

    sendCandidates({
      type: 'CX_CANDIDATES',
      objectids: ids,
      links: links,
      downloads: downloads,
      frameTitle: title,
      frameUrl: location.href
    });
  }

  function schedule(delay) {
    if (timer) clearTimeout(timer);
    const wait = Math.max(Number(delay) || 0, MIN_SCAN_GAP - (Date.now() - lastScanAt));
    timer = setTimeout(() => {
      timer = null;
      scan();
    }, wait);
  }

  function start() {
    schedule(250);

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => schedule(600), { once: true });
    }
    window.addEventListener('load', () => schedule(900), { once: true });
    setTimeout(() => schedule(0), 3000);
    setTimeout(() => schedule(0), 9000);

    const root = document.documentElement || document;
    if (root && typeof MutationObserver === 'function') {
      const observer = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i += 1) {
          const target = mutations[i].target;
          if (target && target.id === 'cxppt-root') continue;
          schedule(800);
          break;
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }

    setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        lastSignature = '';
        schedule(250);
      }
    }, 2000);
  }

  try {
    chrome.runtime.onMessage.addListener((message) => {
      if (message && message.type === 'CX_RESCAN') {
        lastSignature = '';
        schedule(0);
      }
    });
  } catch (error) {
    // ignore
  }

  start();
})();
