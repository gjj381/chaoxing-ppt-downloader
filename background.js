'use strict';

/*
 * 学习通 PPT 下载助手 —— 后台服务
 * 负责：按标签页汇总各 iframe 识别到的课件、维护会话状态、角标、状态接口兜底请求。
 */

const TAB_KEY_PREFIX = 'cxppt:tab:';
const MAX_ITEMS = 150;
const MAX_LINKS_PER_ITEM = 6;
const ID_RE = /^[0-9a-zA-Z_-]{16,64}$/;

const tabLocks = new Map();

function tabKey(tabId) {
  return TAB_KEY_PREFIX + tabId;
}

function emptyState() {
  return { items: [], contextKey: '', updatedAt: 0 };
}

function withTabLock(tabId, task) {
  const previous = tabLocks.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  tabLocks.set(tabId, next.catch(() => {}));
  return next;
}

async function readState(tabId) {
  const key = tabKey(tabId);
  try {
    const stored = await chrome.storage.session.get(key);
    const state = stored && stored[key];
    if (!state || !Array.isArray(state.items)) return emptyState();
    return state;
  } catch (error) {
    return emptyState();
  }
}

async function writeState(tabId, state) {
  state.updatedAt = Date.now();
  try {
    await chrome.storage.session.set({ [tabKey(tabId)]: state });
  } catch (error) {
    // 会话存储不可用时静默降级，面板仍可通过消息拿到内存中的状态
  }
}

function contextFromUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const courseId = parsed.searchParams.get('courseId') || parsed.searchParams.get('courseid');
    const clazzId = parsed.searchParams.get('clazzid') || parsed.searchParams.get('clazzId');
    if (courseId) return `course:${courseId}:${clazzId || ''}`;
    return `path:${parsed.origin}${parsed.pathname}`;
  } catch (error) {
    return '';
  }
}

function cleanTitle(value) {
  if (typeof value !== 'string') return '';
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title || /^(学习通|超星学习通|超星|登录)$/.test(title)) return '';
  return title.slice(0, 120);
}

function isValidId(value) {
  return typeof value === 'string' && ID_RE.test(value) && /\d/.test(value);
}

function safeExt(value) {
  const ext = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return ext.length >= 2 && ext.length <= 8 ? ext : '';
}

function addUnique(list, value) {
  if (!value || !Array.isArray(list)) return;
  if (list.indexOf(value) === -1) list.push(value);
}

function findItem(state, key) {
  for (let i = 0; i < state.items.length; i += 1) {
    if (state.items[i] && state.items[i].key === key) return state.items[i];
  }
  return null;
}

function ensureItem(state, key, base, now) {
  let item = findItem(state, key);
  if (item) return item;
  item = Object.assign(
    {
      key,
      objectid: '',
      url: '',
      name: '',
      ext: '',
      links: [],
      directDownloads: [],
      foundAt: now
    },
    base || {}
  );
  state.items.push(item);
  return item;
}

function mergeCandidates(state, message) {
  const now = Date.now();
  const frameMeta = {
    frameTitle: cleanTitle(message.frameTitle),
    frameUrl: typeof message.frameUrl === 'string' ? message.frameUrl.slice(0, 2000) : ''
  };

  const ids = Array.isArray(message.objectids) ? message.objectids.filter(isValidId).slice(0, 40) : [];
  const links = Array.isArray(message.links) ? message.links.slice(0, 16) : [];
  const downloads = Array.isArray(message.downloads) ? message.downloads.slice(0, 6) : [];

  ids.forEach((rawId) => {
    const id = String(rawId);
    const item = ensureItem(state, 'id:' + id.toLowerCase(), {
      objectid: id,
      foundAt: now,
      frameTitle: frameMeta.frameTitle,
      frameUrl: frameMeta.frameUrl
    }, now);
    if (!item.frameTitle && frameMeta.frameTitle) item.frameTitle = frameMeta.frameTitle;
    if (!item.frameUrl && frameMeta.frameUrl) item.frameUrl = frameMeta.frameUrl;
  });

  if (ids.length === 1 && downloads.length) {
    const target = findItem(state, 'id:' + String(ids[0]).toLowerCase());
    if (target) {
      downloads.forEach((url) => addUnique(target.directDownloads, url));
    }
  }

  links.forEach((link) => {
    if (!link || typeof link.url !== 'string' || !/^https?:\/\//i.test(link.url)) return;
    const url = link.url;
    const ext = safeExt(link.ext);
    const name = typeof link.name === 'string' ? link.name.slice(0, 200) : '';
    let target = null;

    const sameSingleDocument =
      ids.length === 1 &&
      (!link.objectid || String(link.objectid).toLowerCase() === String(ids[0]).toLowerCase());

    if (sameSingleDocument) {
      target = findItem(state, 'id:' + String(ids[0]).toLowerCase());
    } else if (isValidId(link.objectid)) {
      target = ensureItem(state, 'id:' + String(link.objectid).toLowerCase(), {
        objectid: String(link.objectid),
        foundAt: now,
        frameTitle: frameMeta.frameTitle,
        frameUrl: frameMeta.frameUrl
      }, now);
    } else {
      target = ensureItem(state, 'url:' + url, {
        url,
        name,
        ext: ext || 'file',
        foundAt: now,
        frameTitle: frameMeta.frameTitle,
        frameUrl: frameMeta.frameUrl
      }, now);
      if (!target.name && name) target.name = name;
      if (!target.ext && ext) target.ext = ext;
    }

    if (target) {
      const exists = target.links.some((entry) => entry && entry.url === url);
      if (!exists && target.links.length < MAX_LINKS_PER_ITEM) {
        target.links.push({ url, ext: ext || '', name: name || '' });
      }
    }
  });

  if (state.items.length > MAX_ITEMS) {
    state.items = state.items.slice(-MAX_ITEMS);
  }
}

function badgeTextFor(state) {
  const items = state && Array.isArray(state.items) ? state.items : [];
  const count = items.filter((item) => item && item.status !== 'hidden').length;
  if (!count) return '';
  return count > 99 ? '99+' : String(count);
}

function setBadge(tabId, text) {
  try {
    chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
    chrome.action.setBadgeText({ tabId, text });
  } catch (error) {
    // 忽略无 action 权限等异常
  }
}

function notifyPanel(tabId, state) {
  try {
    chrome.tabs.sendMessage(
      tabId,
      { type: 'CX_STATE', state: { items: state.items, contextKey: state.contextKey } },
      { frameId: 0 },
      () => { void chrome.runtime.lastError; }
    );
  } catch (error) {
    // 面板尚未注入时忽略
  }
  setBadge(tabId, badgeTextFor(state));
}

async function handleCandidates(tabId, message, sender) {
  return withTabLock(tabId, async () => {
    const state = await readState(tabId);
    const tabUrl = sender && sender.tab ? sender.tab.url : '';
    const context = contextFromUrl(tabUrl);

    if (context && state.contextKey && context !== state.contextKey) {
      const wasCourse = state.contextKey.indexOf('course:') === 0;
      const isCourse = context.indexOf('course:') === 0;
      if (wasCourse && isCourse) {
        state.items = [];
      }
    }
    if (context) state.contextKey = context;

    mergeCandidates(state, message);
    await writeState(tabId, state);
    return state;
  });
}

async function handlePatch(tabId, message) {
  if (!message || typeof message.key !== 'string' || !message.patch) return null;
  return withTabLock(tabId, async () => {
    const state = await readState(tabId);
    const item = findItem(state, message.key);
    if (!item) return state;

    const allowed = [
      'filename', 'ext', 'size', 'pages', 'downloadUrl', 'pdfUrl',
      'resolvedAt', 'status', 'error', 'original', 'title'
    ];
    allowed.forEach((field) => {
      if (Object.prototype.hasOwnProperty.call(message.patch, field)) {
        item[field] = message.patch[field];
      }
    });

    const resolvedUrls = new Set([item.downloadUrl, item.pdfUrl].filter(Boolean));
    if (resolvedUrls.size) {
      state.items = state.items.filter((other) => {
        if (!other || typeof other.key !== 'string' || other.key.indexOf('url:') !== 0) return true;
        return !resolvedUrls.has(other.url);
      });
    }

    await writeState(tabId, state);
    return state;
  });
}

function parseJsonResponse(text) {
  if (!text) return null;
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!/^\{/.test(trimmed)) return null;
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    return null;
  }
}

async function fetchStatusRemote(objectid) {
  const id = encodeURIComponent(objectid);
  const stamp = Date.now();
  const urls = [
    `https://mooc1.chaoxing.com/ananas/status/${id}?flag=normal&_dc=${stamp}`,
    `https://mooc1.chaoxing.com/ananas/status?objectid=${id}&flag=normal&_dc=${stamp}`
  ];

  for (const url of urls) {
    try {
      const response = await fetch(url, {
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest'
        }
      });
      if (!response.ok) continue;
      const text = await response.text();
      const data = parseJsonResponse(text);
      if (data && (data.download || data.pdf || data.filename || data.name)) return data;
    } catch (error) {
      // 尝试下一个地址
    }
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || message.type.indexOf('CX_') !== 0) {
    return undefined;
  }

  const tabId = sender && sender.tab ? sender.tab.id : null;

  if (message.type === 'CX_CANDIDATES') {
    if (tabId == null) {
      sendResponse({ ok: false });
      return undefined;
    }
    handleCandidates(tabId, message, sender)
      .then((state) => {
        notifyPanel(tabId, state);
        sendResponse({ ok: true, count: state.items.length });
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'CX_GET_STATE') {
    if (tabId == null) {
      sendResponse({ ok: false, state: emptyState() });
      return undefined;
    }
    readState(tabId)
      .then((state) => sendResponse({ ok: true, state: { items: state.items, contextKey: state.contextKey } }))
      .catch(() => sendResponse({ ok: false, state: emptyState() }));
    return true;
  }

  if (message.type === 'CX_PATCH') {
    if (tabId == null) {
      sendResponse({ ok: false });
      return undefined;
    }
    handlePatch(tabId, message)
      .then((state) => {
        if (state) {
          setBadge(tabId, badgeTextFor(state));
          notifyPanel(tabId, state);
        }
        sendResponse({ ok: !!state });
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'CX_CLEAR') {
    if (tabId == null) {
      sendResponse({ ok: false });
      return undefined;
    }
    withTabLock(tabId, async () => {
      const state = await readState(tabId);
      state.items = [];
      await writeState(tabId, state);
      return state;
    })
      .then((state) => {
        setBadge(tabId, '');
        notifyPanel(tabId, state);
        sendResponse({ ok: true });
      })
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'CX_RESCAN') {
    if (tabId == null) {
      sendResponse({ ok: false });
      return undefined;
    }
    try {
      chrome.tabs.sendMessage(tabId, { type: 'CX_RESCAN' }, () => { void chrome.runtime.lastError; });
      sendResponse({ ok: true });
    } catch (error) {
      sendResponse({ ok: false });
    }
    return undefined;
  }

  if (message.type === 'CX_STATUS') {
    if (!isValidId(message.objectid)) {
      sendResponse({ ok: false });
      return undefined;
    }
    fetchStatusRemote(message.objectid)
      .then((data) => sendResponse({ ok: !!data, data: data || null }))
      .catch(() => sendResponse({ ok: false, data: null }));
    return true;
  }

  return undefined;
});

chrome.action.onClicked.addListener((tab) => {
  if (!tab || tab.id == null) return;
  try {
    chrome.tabs.sendMessage(tab.id, { type: 'CX_TOGGLE' }, { frameId: 0 }, () => {
      void chrome.runtime.lastError;
    });
  } catch (error) {
    // 当前页面不是学习通时忽略
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabLocks.delete(tabId);
  chrome.storage.session.remove(tabKey(tabId)).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo || !changeInfo.url) return;
  const context = contextFromUrl(changeInfo.url);
  if (context.indexOf('course:') !== 0) return;

  withTabLock(tabId, async () => {
    const state = await readState(tabId);
    if (state.contextKey && state.contextKey !== context && state.contextKey.indexOf('course:') === 0) {
      state.items = [];
      state.contextKey = context;
      await writeState(tabId, state);
    } else if (!state.contextKey) {
      state.contextKey = context;
      await writeState(tabId, state);
    }
  })
    .then(() => readState(tabId))
    .then((state) => {
      if (!state.items.length) {
        setBadge(tabId, '');
        notifyPanel(tabId, state);
      }
    })
    .catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  try {
    chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
  } catch (error) {
    // ignore
  }
});
