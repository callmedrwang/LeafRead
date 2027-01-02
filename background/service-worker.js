// 页读 · Leaf Read v1.2 - Service Worker (MV3)
// 支持长连接 Port SSE 流式输出、AI 自动方向路由、URL 缓存命中提示、已读历史与追问。
import {
  DEFAULT_SETTINGS,
  callAnalyzeApi,
  callFollowUpApi,
  testApiConnection,
  getModeConfig,
  sampleLongText,
  buildLeafSuiteExport,
  parseLeafSuiteImport
} from "./api.js";
import {
  buildCacheKey,
  getCachedAnalysis,
  setCachedAnalysis,
  updateCachedFollowUps,
  findLatestByUrl,
  listCachedAnalyses,
  deleteCachedAnalysis,
  getCacheStats,
  clearAllCache
} from "./cache.js";

const SETTINGS_KEY = "leaf_read_settings";
const PENDING_SELECTION_KEY = "leaf_read_pending_selection";
const MENU_ID = "leaf-read-analyze-selection";

if (chrome.storage?.local?.setAccessLevel) {
  chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
}
if (chrome.storage?.session?.setAccessLevel) {
  chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
}

async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...(partial || {}) };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

function setupSidePanelBehavior() {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

function setupContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "用页读分析选中文本",
      contexts: ["selection"]
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupSidePanelBehavior();
  setupContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  setupSidePanelBehavior();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.selectionText) return;
  const payload = {
    text: info.selectionText.trim(),
    title: tab?.title || "选中文本",
    url: tab?.url || info.pageUrl || "",
    sourceLabel: "选中文本",
    ts: Date.now()
  };
  await chrome.storage.session.set({ [PENDING_SELECTION_KEY]: payload });
  if (tab?.id && chrome.sidePanel?.open) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id });
    } catch {
      // 部分环境不支持程序化打开时忽略
    }
  }
  chrome.runtime.sendMessage({ type: "PENDING_SELECTION_READY" }).catch(() => {});
});

async function handleAnalyze(message, onDelta, signal) {
  const settings = await getSettings();
  const rawText = String(message.text || "").trim();
  if (rawText.length < 20) {
    throw new Error("文本太短（不足 20 字），请确认页面有正文，或改用「分析选中 / 粘贴文本」");
  }

  const modeCfg = getModeConfig(message.mode || "auto");
  const maxChars = Math.max(2000, Math.min(80000, Number(settings.maxChars) || DEFAULT_SETTINGS.maxChars));
  const sampled = sampleLongText(rawText, maxChars);

  const { key } = await buildCacheKey({
    url: message.url || "",
    text: sampled.text,
    model: settings.model,
    sourceType: message.sourceType || "page",
    mode: modeCfg.id
  });

  if (message.forceRefresh) {
    await deleteCachedAnalysis(key);
  } else {
    const cached = await getCachedAnalysis(key);
    if (cached && cached.result) {
      return {
        ok: true,
        cached: true,
        cacheKey: key,
        title: cached.title || message.title || "",
        url: cached.url || message.url || "",
        sourceLabel: cached.sourceLabel || message.sourceLabel || "网页正文",
        sourceType: cached.sourceType || message.sourceType || "page",
        requestedMode: cached.requestedMode || modeCfg.id,
        mode: cached.mode || "general",
        autoSelected: Boolean(cached.autoSelected),
        articleText: cached.articleText || sampled.text,
        truncated: Boolean(cached.truncated),
        omittedChars: cached.omittedChars || 0,
        originalChars: cached.originalChars || rawText.length,
        usedChars: cached.usedChars || sampled.text.length,
        model: cached.model || settings.model,
        usage: cached.usage || null,
        createdAt: cached.createdAt,
        followUps: Array.isArray(cached.followUps) ? cached.followUps : [],
        result: cached.result
      };
    }
  }

  const { result, usage, model, requestedMode, mode, autoSelected } = await callAnalyzeApi({
    title: message.title || "",
    url: message.url || "",
    text: sampled.text,
    sourceLabel: message.sourceLabel || "网页正文",
    truncated: sampled.truncated,
    omittedChars: sampled.omittedChars,
    mode: modeCfg.id,
    settings,
    onDelta,
    signal
  });

  const record = {
    key,
    title: message.title || "",
    url: message.url || "",
    sourceLabel: message.sourceLabel || "网页正文",
    sourceType: message.sourceType || "page",
    requestedMode,
    mode,
    autoSelected,
    articleText: sampled.text,
    truncated: sampled.truncated,
    omittedChars: sampled.omittedChars,
    originalChars: rawText.length,
    usedChars: sampled.text.length,
    model,
    usage,
    followUps: [],
    result,
    createdAt: Date.now()
  };

  if (!result.insufficient) {
    await setCachedAnalysis(record, settings.cacheMaxEntries);
  }

  return {
    ok: true,
    cached: false,
    cacheKey: key,
    ...record
  };
}

async function handleFollowUp(message, onDelta, signal) {
  const question = String(message.question || "").trim();
  if (!question) {
    throw new Error("请先输入想追问的问题");
  }
  const settings = await getSettings();
  const maxChars = Math.max(2000, Math.min(80000, Number(settings.maxChars) || DEFAULT_SETTINGS.maxChars));
  const articleText = String(message.articleText || "").slice(0, maxChars);

  const res = await callFollowUpApi({
    title: message.title || "",
    articleText,
    analysisSummary: message.analysisSummary || "",
    history: message.history || [],
    question,
    settings,
    onDelta,
    signal
  });

  return { ok: true, ...res };
}

// 长连接 Port 用于流式传输进度、逐字回答与主动取消请求
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "leaf_read_stream") return;
  let disconnected = false;
  const controllers = new Map();

  port.onDisconnect.addListener(() => {
    disconnected = true;
    for (const ctl of controllers.values()) {
      ctl.abort();
    }
    controllers.clear();
  });

  const safePost = (payload) => {
    if (!disconnected) {
      try {
        port.postMessage(payload);
      } catch {
        disconnected = true;
      }
    }
  };

  port.onMessage.addListener(async (msg) => {
    const reqId = msg?.reqId;
    if (msg?.type === "CANCEL_STREAM") {
      const ctl = controllers.get(reqId);
      if (ctl) {
        ctl.abort();
        controllers.delete(reqId);
      }
      return;
    }

    const ctl = new AbortController();
    if (reqId) controllers.set(reqId, ctl);

    try {
      if (msg?.type === "ANALYZE_STREAM") {
        const res = await handleAnalyze(
          msg,
          (_delta, totalChars, meta) => {
            safePost({
              type: "STREAM_PROGRESS",
              reqId,
              totalChars,
              reasoningChars: meta?.reasoningChars || 0
            });
          },
          ctl.signal
        );
        safePost({ type: "STREAM_DONE", reqId, payload: res });
      } else if (msg?.type === "FOLLOW_UP_STREAM") {
        const res = await handleFollowUp(
          msg,
          (delta, totalChars, meta) => {
            if (!delta && meta?.reasoningChars) {
              safePost({
                type: "STREAM_REASONING",
                reqId,
                reasoningChars: meta.reasoningChars
              });
              return;
            }
            safePost({ type: "STREAM_DELTA", reqId, delta, totalChars });
          },
          ctl.signal
        );
        safePost({ type: "STREAM_DONE", reqId, payload: res });
      }
    } catch (err) {
      safePost({
        type: "STREAM_ERROR",
        reqId,
        error: err?.message || "操作失败，请稍后重试"
      });
    } finally {
      if (reqId) controllers.delete(reqId);
    }
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) {
    return false;
  }

  (async () => {
    try {
      switch (message?.type) {
        case "GET_SETTINGS": {
          const settings = await getSettings();
          sendResponse({ ok: true, settings });
          break;
        }
        case "SAVE_SETTINGS": {
          const settings = await saveSettings(message.settings);
          sendResponse({ ok: true, settings });
          break;
        }
        case "EXPORT_SUITE_CONFIG": {
          const settings = await getSettings();
          const payload = buildLeafSuiteExport(settings, { includeApiKey: Boolean(message.includeApiKey) });
          sendResponse({ ok: true, payload });
          break;
        }
        case "IMPORT_SUITE_CONFIG": {
          const current = await getSettings();
          const patch = parseLeafSuiteImport(message.raw);
          const prevOrigin = (() => {
            try { return new URL(current.apiBase).origin; } catch { return ""; }
          })();
          const nextOrigin = (() => {
            try { return new URL(patch.apiBase || current.apiBase).origin; } catch { return ""; }
          })();
          if (!patch.apiKey && prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
            patch.apiKey = "";
          }
          const settings = await saveSettings(patch);
          sendResponse({ ok: true, settings });
          break;
        }
        case "TEST_API": {
          const res = await testApiConnection(message.settings || (await getSettings()));
          sendResponse({ ok: true, ...res });
          break;
        }
        case "ANALYZE_TEXT": {
          const res = await handleAnalyze(message, null);
          sendResponse(res);
          break;
        }
        case "CHECK_URL_CACHE": {
          const hit = await findLatestByUrl(message.url || "");
          sendResponse({ ok: true, hit });
          break;
        }
        case "LIST_CACHE": {
          const items = await listCachedAnalyses(message.limit || 120);
          sendResponse({ ok: true, items });
          break;
        }
        case "GET_CACHE_ITEM": {
          const record = await getCachedAnalysis(message.key);
          if (!record) {
            throw new Error("这条历史记录已不存在，可能已被清理或自动淘汰");
          }
          sendResponse({
            ok: true,
            cached: true,
            cacheKey: record.key,
            title: record.title || "",
            url: record.url || "",
            sourceLabel: record.sourceLabel || "网页正文",
            sourceType: record.sourceType || "page",
            requestedMode: record.requestedMode || record.mode || "general",
            mode: record.mode || "general",
            autoSelected: Boolean(record.autoSelected),
            articleText: record.articleText || "",
            truncated: Boolean(record.truncated),
            omittedChars: record.omittedChars || 0,
            originalChars: record.originalChars || 0,
            usedChars: record.usedChars || 0,
            model: record.model || "",
            usage: record.usage || null,
            createdAt: record.createdAt,
            followUps: Array.isArray(record.followUps) ? record.followUps : [],
            result: record.result
          });
          break;
        }
        case "SAVE_FOLLOW_UPS": {
          const saved = await updateCachedFollowUps(message.key, message.followUps);
          sendResponse({ ok: saved });
          break;
        }
        case "DELETE_CACHE_ITEM": {
          const deleted = await deleteCachedAnalysis(message.key);
          sendResponse({ ok: deleted });
          break;
        }
        case "GET_CACHE_STATS": {
          const stats = await getCacheStats();
          sendResponse({ ok: true, ...stats });
          break;
        }
        case "CLEAR_CACHE": {
          const cleared = await clearAllCache();
          sendResponse({ ok: cleared });
          break;
        }
        case "CONSUME_PENDING_SELECTION": {
          const data = await chrome.storage.session.get(PENDING_SELECTION_KEY);
          const payload = data[PENDING_SELECTION_KEY] || null;
          if (payload) {
            await chrome.storage.session.remove(PENDING_SELECTION_KEY);
          }
          sendResponse({ ok: true, payload });
          break;
        }
        default:
          sendResponse({ ok: false, error: "收到未知的后台指令，请尝试刷新扩展" });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || "操作失败，请稍后重试" });
    }
  })();

  return true;
});
