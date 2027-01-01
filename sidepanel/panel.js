// 页读 · Leaf Read v1.2 - Side Panel 交互逻辑
// 涵盖：开始页 + 选项面板、AI 自动方向识别、重选后「重新开始」、SSE 流式进度与追问、切标签页缓存提示、已读历史与全中文报错。

const $ = (id) => document.getElementById(id);

const PREFS_KEY = "leaf_read_start_prefs_v2";

const MODE_UI = {
  auto: {
    label: "AI 自动",
    titles: {
      core: "核心结论",
      outline: "脉络拆解",
      terms: "术语速查",
      questions: "值得打个问号的地方"
    }
  },
  general: {
    label: "通用伴读",
    titles: {
      core: "到底在说什么",
      outline: "脉络拆解",
      terms: "术语速查",
      questions: "值得打个问号的地方"
    }
  },
  exam: {
    label: "考试精读",
    titles: {
      core: "中心论点",
      outline: "论证脉络",
      terms: "考点表达与词汇",
      questions: "容易设错 / 易混点"
    }
  },
  paper: {
    label: "论文技术",
    titles: {
      core: "核心方法与结论",
      outline: "设计与实验脉络",
      terms: "关键概念与指标",
      questions: "限制与复现坑"
    }
  }
};

const METHOD_LABELS = {
  page: "分析本页",
  selection: "分析选中",
  paste: "粘贴文本"
};

let selectedMode = "auto";
let selectedMethod = "page";
let activeView = "start"; // "start" | "main" | "history"
let lastContext = null;
let lastResponse = null;
let appliedMode = null;
let appliedMethod = null;
let followUpHistory = [];
let allHistoryItems = [];
let currentTabCacheHit = null;
let dismissedCacheKey = null;
let streamPort = null;
let streamSeq = 0;
let activeCancelFn = null;
let toastTimer = null;

function normalizeUrlForMatch(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    const dropPrefixes = ["utm_", "spm", "fbclid", "gclid", "vd_source", "from", "share_", "ref"];
    const toDelete = [];
    for (const [k] of u.searchParams.entries()) {
      const lower = k.toLowerCase();
      if (dropPrefixes.some((p) => lower === p || lower.startsWith(p))) {
        toDelete.push(k);
      }
    }
    toDelete.forEach((k) => u.searchParams.delete(k));
    return u.toString();
  } catch {
    return String(rawUrl).trim();
  }
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2200);
}

function localizeRuntimeError(err) {
  const raw = String(err?.message || err || "").trim();
  if (!raw) return "操作失败，请稍后重试";
  if (/Cannot access contents of|must request permission/i.test(raw)) {
    return "浏览器拒绝读取这个页面的内容。请到 chrome://extensions/ 确认「页读」已刷新到 1.2.0，或先用「粘贴文本」分析";
  }
  if (/chrome:\/\/|edge:\/\/|about:|chrome-extension:|devtools:/i.test(raw)) {
    return "这是浏览器内部页面，无法直接读取正文。请切到普通网页或改用「粘贴文本」";
  }
  if (/No tab with id|Tabs cannot be edited/i.test(raw)) {
    return "当前标签页状态已变化（可能已关闭或正在跳转），请刷新页面后再试";
  }
  if (/Receiving end does not exist|Could not establish connection/i.test(raw)) {
    return "后台连接暂时中断，请回扩展管理页点一下「刷新」图标后再试";
  }
  if (/Cannot access a chrome-extension/i.test(raw)) {
    return "不能分析浏览器扩展自己的页面，请切到文章网页再试";
  }
  if (/frame with id 0 is showing error page/i.test(raw)) {
    return "当前网页没加载出来（错误页），请先确认网页能正常打开";
  }
  return raw;
}

function switchView(view) {
  activeView = view;
  $("startView").hidden = view !== "start";
  $("mainView").hidden = view !== "main";
  $("historyView").hidden = view !== "history";
  $("toggleHistoryBtn").classList.toggle("active", view === "history");
}

function updateControlsUI() {
  document.querySelectorAll('[data-role="mode-group"] .chip-btn').forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === selectedMode);
  });
  document.querySelectorAll('[data-role="method-group"] .chip-btn').forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.method === selectedMethod);
  });

  const modeShort = (MODE_UI[selectedMode] || MODE_UI.auto).label;
  const methodLabel = METHOD_LABELS[selectedMethod] || "分析本页";
  $("startConfigSummary").textContent = `当前：${modeShort} · ${methodLabel}`;

  // 选中模式提示
  $("startSelectionHint").hidden = selectedMethod !== "selection";
  $("mainSelectionHint").hidden = selectedMethod !== "selection";

  // 粘贴抽屉按方式联动（仅在用户未手动关闭时自动展开；此处点击粘贴时显式打开）
  if (selectedMethod !== "paste") {
    $("startPasteDrawer").hidden = true;
    $("mainPasteDrawer").hidden = true;
  }

  // 分析界面中，只要重选了方向或方式（或切换到需要点按钮的方式），就在下面显示「重新开始」
  const dirty =
    appliedMode !== null &&
    (selectedMode !== appliedMode || selectedMethod !== appliedMethod);
  $("restartBtn").hidden = !dirty;
}

async function loadPrefs() {
  try {
    const data = await chrome.storage.local.get(PREFS_KEY);
    const p = data[PREFS_KEY];
    if (p?.mode && MODE_UI[p.mode]) selectedMode = p.mode;
    if (p?.method && METHOD_LABELS[p.method]) selectedMethod = p.method;
  } catch {
    // 忽略
  }
  updateControlsUI();
}

async function savePrefs() {
  try {
    await chrome.storage.local.set({
      [PREFS_KEY]: { mode: selectedMode, method: selectedMethod }
    });
  } catch {
    // 忽略
  }
}

function setMode(modeId) {
  if (!MODE_UI[modeId]) return;
  selectedMode = modeId;
  savePrefs();
  updateControlsUI();
}

function setMethod(methodId) {
  if (!METHOD_LABELS[methodId]) return;
  selectedMethod = methodId;
  savePrefs();
  updateControlsUI();
  if (methodId === "paste") {
    if (activeView === "start") {
      $("startPasteDrawer").hidden = false;
      $("startPasteInput").focus();
    } else if (activeView === "main") {
      $("mainPasteDrawer").hidden = false;
      $("mainPasteInput").focus();
    }
  }
}

function closePasteDrawer(fromView) {
  if (fromView === "start") {
    $("startPasteDrawer").hidden = true;
  } else {
    $("mainPasteDrawer").hidden = true;
  }
  // 收起粘贴框后切回「分析本页」，避免状态与输入框不一致
  if (selectedMethod === "paste") {
    selectedMethod = "page";
    savePrefs();
    updateControlsUI();
  }
}

function setBusy(busy, message = "") {
  ["startGoBtn", "restartBtn", "refreshBtn", "followUpSendBtn"].forEach((id) => {
    const el = $(id);
    if (el) el.disabled = busy;
  });
  const statusBox = $("statusBox");
  const spinner = $("statusSpinner");
  const cancelBtn = $("cancelStreamBtn");
  if (message) {
    $("statusText").textContent = message;
    spinner.hidden = !busy;
    if (cancelBtn) cancelBtn.hidden = !busy;
    statusBox.hidden = false;
  } else {
    spinner.hidden = true;
    if (cancelBtn) cancelBtn.hidden = true;
    statusBox.hidden = true;
  }
}

function showStartError(msg, showSettingsBtn = false) {
  $("startErrorText").textContent = localizeRuntimeError(msg);
  $("startErrorOptionsBtn").hidden = !showSettingsBtn;
  $("startErrorBox").hidden = false;
}

function hideStartError() {
  $("startErrorBox").hidden = true;
}

function showMainError(msg, showSettingsBtn = false) {
  $("errorText").textContent = localizeRuntimeError(msg);
  $("errorOptionsBtn").hidden = !showSettingsBtn;
  $("errorBox").hidden = false;
}

function hideMainError() {
  $("errorBox").hidden = true;
}

async function sendBg(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res || !res.ok) {
    throw new Error(res?.error || "后台通信失败，请刷新扩展后重试");
  }
  return res;
}

function getStreamPort() {
  if (streamPort) return streamPort;
  streamPort = chrome.runtime.connect({ name: "leaf_read_stream" });
  streamPort.onDisconnect.addListener(() => {
    streamPort = null;
  });
  return streamPort;
}

function runStreamRequest(message, { onProgress, onDelta, onReasoning } = {}) {
  return new Promise((resolve, reject) => {
    let port;
    try {
      port = getStreamPort();
    } catch (err) {
      reject(err);
      return;
    }
    const reqId = `req_${++streamSeq}_${Date.now()}`;

    const cleanup = () => {
      activeCancelFn = null;
      port.onMessage.removeListener(onMsg);
      port.onDisconnect.removeListener(onDisc);
    };

    const onMsg = (msg) => {
      if (msg?.reqId !== reqId) return;
      if (msg.type === "STREAM_PROGRESS") {
        onProgress?.(msg.totalChars || 0, msg.reasoningChars || 0);
      } else if (msg.type === "STREAM_REASONING") {
        onReasoning?.(msg.reasoningChars || 0);
      } else if (msg.type === "STREAM_DELTA") {
        onDelta?.(msg.delta || "", msg.totalChars || 0);
      } else if (msg.type === "STREAM_DONE") {
        cleanup();
        resolve(msg.payload);
      } else if (msg.type === "STREAM_ERROR") {
        cleanup();
        reject(new Error(msg.error || "操作失败，请稍后重试"));
      }
    };

    const onDisc = () => {
      cleanup();
      reject(new Error("后台流式连接已断开，请重试"));
    };

    activeCancelFn = () => {
      try {
        port.postMessage({ type: "CANCEL_STREAM", reqId });
      } catch {
        // ignore
      }
      cleanup();
      reject(new Error("已停止生成"));
    };

    port.onMessage.addListener(onMsg);
    port.onDisconnect.addListener(onDisc);
    port.postMessage({ ...message, reqId });
  });
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function checkActiveTabCache() {
  try {
    const tab = await getActiveTab();
    const url = tab?.url || "";
    if (!url || /^(chrome|edge|about|chrome-extension|devtools):/i.test(url)) {
      $("tabCacheBanner").hidden = true;
      currentTabCacheHit = null;
      return;
    }
    const res = await sendBg({ type: "CHECK_URL_CACHE", url });
    const hit = res.hit;
    if (!hit || hit.key === dismissedCacheKey || lastResponse?.cacheKey === hit.key) {
      $("tabCacheBanner").hidden = true;
      currentTabCacheHit = null;
      return;
    }
    currentTabCacheHit = hit;
    const modeLabel = (MODE_UI[hit.mode] || MODE_UI.general).label;
    $("tabCacheText").textContent = `本页已读过（${modeLabel}${hit.worth_reading ? " · " + hit.worth_reading : ""}）`;
    $("tabCacheBanner").hidden = false;
  } catch {
    $("tabCacheBanner").hidden = true;
  }
}

async function injectExtractor(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/extract.js"]
  });
}

async function extractFromTab(tab, preferSelection = false) {
  if (!tab?.id) {
    throw new Error("未找到当前标签页，请点一下网页再试");
  }
  const url = tab.url || "";
  if (/^(chrome|edge|about|chrome-extension|devtools):/i.test(url)) {
    throw new Error("这是浏览器内部页面，无法直接读取正文。请切到普通网页或改用「粘贴文本」");
  }
  await injectExtractor(tab.id);
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (useSel) => window.__leafReadExtract(useSel),
    args: [preferSelection]
  });
  return result;
}

async function jumpToAnchor(anchor) {
  if (!anchor || !lastContext?.tabId || lastContext.sourceType === "paste") return;
  try {
    await injectExtractor(lastContext.tabId);
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: lastContext.tabId },
      func: (q) => window.__leafReadScrollToAnchor(q),
      args: [anchor]
    });
    if (result?.ok) {
      showToast("已定位到原文");
    } else {
      showToast(result?.reason || "未在当前页找到对应原话");
    }
  } catch {
    showToast("当前页面不支持跳转定位");
  }
}

function formatTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function buildMarkdown(resp) {
  const modeInfo = MODE_UI[resp.mode] || MODE_UI.general;
  const t = modeInfo.titles;
  const r = resp.result;
  const lines = [
    `# ${resp.title || "页读笔记"}`,
    resp.url && !resp.url.startsWith("manual://") ? `> 来源：${resp.url}` : "",
    `> 方向：${resp.autoSelected ? `AI 自动 → ${modeInfo.label}` : modeInfo.label}`,
    "",
    `## ${t.core}`,
    r.worth_reading ? `**建议：** ${r.worth_reading}` : "",
    r.core || "",
    "",
    `## ${t.outline}`
  ];
  (r.outline || []).forEach((item, i) => {
    lines.push(`${i + 1}. ${item.point}`);
  });
  lines.push("", `## ${t.terms}`);
  if (r.terms && r.terms.length) {
    r.terms.forEach((item) => lines.push(`- **${item.term}**：${item.explain}`));
  } else {
    lines.push("- 无明显理解门槛");
  }
  lines.push("", `## ${t.questions}`);
  (r.questions || []).forEach((q) => lines.push(`- ${q}`));

  if (followUpHistory.length) {
    lines.push("", "## 追问记录");
    followUpHistory.forEach((h) => {
      lines.push(h.role === "user" ? `**问：** ${h.content}` : `**答：** ${h.content}`);
    });
  }
  return lines.filter((l, idx, arr) => !(l === "" && arr[idx - 1] === "")).join("\n");
}

function buildSummaryForFollowUp(resp) {
  if (!resp?.result) return "";
  const modeInfo = MODE_UI[resp.mode] || MODE_UI.general;
  const r = resp.result;
  const outline = (r.outline || []).map((x, i) => `${i + 1}. ${x.point}`).join("\n");
  const qs = (r.questions || []).map((q) => `- ${q}`).join("\n");
  return `${modeInfo.titles.core}：${r.core}\n${modeInfo.titles.outline}：\n${outline}\n${modeInfo.titles.questions}：\n${qs}`;
}

function resetFollowUpUI() {
  followUpHistory = [];
  $("followUpList").innerHTML = "";
  $("followUpList").hidden = true;
  $("clearFollowUpBtn").hidden = true;
  $("followUpError").hidden = true;
  $("followUpInput").value = "";
}

function restoreFollowUpUI(savedList) {
  resetFollowUpUI();
  if (!Array.isArray(savedList) || !savedList.length) return;
  savedList.forEach((item) => {
    if ((item?.role === "user" || item?.role === "assistant") && item?.content) {
      followUpHistory.push({ role: item.role, content: item.content });
      appendFollowUpBubble(item.role, item.content);
    }
  });
}

function persistFollowUps() {
  if (!lastResponse?.cacheKey) return;
  lastResponse.followUps = [...followUpHistory];
  sendBg({
    type: "SAVE_FOLLOW_UPS",
    key: lastResponse.cacheKey,
    followUps: followUpHistory
  }).catch(() => {});
}

function appendFollowUpBubble(role, text) {
  const list = $("followUpList");
  list.hidden = false;
  $("clearFollowUpBtn").hidden = false;
  const div = document.createElement("div");
  div.className = `followup-msg ${role}`;
  div.textContent = text;
  list.appendChild(div);
  list.scrollTop = list.scrollHeight;
  return div;
}

function renderResult(resp, resetChat = true) {
  lastResponse = resp;
  const resolvedMode = resp.mode && MODE_UI[resp.mode] ? resp.mode : "general";
  const modeInfo = MODE_UI[resolvedMode];
  const r = resp.result;

  if (resetChat) {
    restoreFollowUpUI(resp.followUps);
  }

  $("resultArea").hidden = false;
  $("tabCacheBanner").hidden = true;

  const worthBadge = $("worthBadge");
  if (r.worth_reading) {
    worthBadge.textContent = r.worth_reading;
    worthBadge.hidden = false;
  } else {
    worthBadge.hidden = true;
  }

  $("modeBadge").textContent = resp.autoSelected ? `AI识别 · ${modeInfo.label}` : modeInfo.label;
  $("sourceBadge").textContent = resp.sourceLabel || "网页正文";
  $("cacheBadge").hidden = !resp.cached;

  const truncBadge = $("truncBadge");
  if (resp.truncated) {
    truncBadge.textContent = "头尾抽样";
    truncBadge.title = `原文较长，已保留前 75% 与尾 25%（中间省略约 ${resp.omittedChars || 0} 字）`;
    truncBadge.hidden = false;
  } else {
    truncBadge.hidden = true;
  }

  const reasonLine = $("modeReasonLine");
  if (resp.autoSelected && r.mode_reason) {
    reasonLine.textContent = `方向判断：${r.mode_reason}`;
    reasonLine.hidden = false;
  } else {
    reasonLine.hidden = true;
  }

  $("articleTitle").textContent = resp.title || "（无标题）";
  const metaParts = [];
  if (resp.originalChars) {
    metaParts.push(
      resp.truncated
        ? `原文约 ${resp.originalChars.toLocaleString()} 字（已头尾抽样）`
        : `原文约 ${resp.originalChars.toLocaleString()} 字`
    );
  }
  if (resp.model) metaParts.push(resp.model);
  if (resp.usage?.total_tokens) metaParts.push(`消耗 ${resp.usage.total_tokens} 词元`);
  $("articleMeta").textContent = metaParts.join(" · ");

  $("titleCore").textContent = modeInfo.titles.core;
  $("titleOutline").textContent = modeInfo.titles.outline;
  $("titleTerms").textContent = modeInfo.titles.terms;
  $("titleQuestions").textContent = modeInfo.titles.questions;

  const canJump = Boolean(lastContext?.tabId && lastContext.sourceType !== "paste");
  $("outlineHint").hidden = !canJump;

  const insuff = $("insufficientCard");
  const wrapper = $("sectionsWrapper");
  if (r.insufficient) {
    insuff.hidden = false;
    wrapper.hidden = true;
    $("insufficientText").textContent =
      r.insufficient_reason || "抓取到的文字太少或全是导航/噪声，建议改用「分析选中」或「粘贴文本」。";
    return;
  }

  insuff.hidden = true;
  wrapper.hidden = false;

  $("coreText").textContent = r.core || "（未生成核心内容）";

  const outlineList = $("outlineList");
  outlineList.innerHTML = "";
  (r.outline || []).forEach((item) => {
    const li = document.createElement("li");
    li.className = "outline-item";
    const span = document.createElement("span");
    span.textContent = item.point;
    li.appendChild(span);

    if (item.anchor && canJump) {
      li.classList.add("clickable");
      li.title = "点击跳到原文对应段落";
      const quote = document.createElement("span");
      quote.className = "anchor-quote";
      quote.textContent = `“${item.anchor}”`;
      li.appendChild(quote);
      li.addEventListener("click", () => jumpToAnchor(item.anchor));
    }
    outlineList.appendChild(li);
  });

  const termsList = $("termsList");
  termsList.innerHTML = "";
  if (r.terms && r.terms.length) {
    r.terms.forEach((t) => {
      const box = document.createElement("div");
      box.className = "term-chip";
      const name = document.createElement("div");
      name.className = "term-name";
      name.textContent = t.term;
      const explain = document.createElement("div");
      explain.className = "term-explain";
      explain.textContent = t.explain;
      box.appendChild(name);
      box.appendChild(explain);
      termsList.appendChild(box);
    });
  } else {
    const p = document.createElement("div");
    p.className = "term-explain";
    p.textContent = "无明显理解门槛";
    termsList.appendChild(p);
  }

  const questionsList = $("questionsList");
  questionsList.innerHTML = "";
  (r.questions || []).forEach((q) => {
    const li = document.createElement("li");
    li.textContent = q;
    questionsList.appendChild(li);
  });
}

async function executeAnalysis(ctx, forceRefresh = false) {
  const modeToUse = ctx.mode || selectedMode;
  const methodToUse = ctx.method || selectedMethod;
  lastContext = { ...ctx, mode: modeToUse, method: methodToUse };
  appliedMode = modeToUse;
  appliedMethod = methodToUse;
  updateControlsUI();

  switchView("main");
  hideMainError();
  hideStartError();
  $("mainPasteDrawer").hidden = true;

  const modeLabel = (MODE_UI[modeToUse] || MODE_UI.auto).label;
  setBusy(true, forceRefresh ? "正在重新分析…" : `正在用「${modeLabel}」阅读提炼…`);

  try {
    const resp = await runStreamRequest(
      {
        type: "ANALYZE_STREAM",
        title: ctx.title,
        url: ctx.url,
        text: ctx.text,
        sourceLabel: ctx.sourceLabel,
        sourceType: ctx.sourceType,
        mode: modeToUse,
        forceRefresh
      },
      {
        onProgress: (chars, reasoningChars) => {
          if (!chars && reasoningChars > 0) {
            $("statusText").textContent = `模型深度思考中…（已思考 ${reasoningChars} 字）`;
          } else {
            $("statusText").textContent = `正在生成结构化伴读…（已接收 ${chars} 字）`;
          }
        }
      }
    );
    setBusy(false);
    renderResult(resp, true);
    if (resp.cached) {
      showToast("已命中本地缓存");
    }
  } catch (err) {
    setBusy(false);
    const msg = localizeRuntimeError(err);
    if (msg === "已停止生成") {
      showToast("已停止生成");
      if (!lastResponse) switchView("start");
      return;
    }
    const needKey = /API Key|密钥|401|402|403/i.test(msg);
    showMainError(msg, needKey);
  }
}

// 统一入口：根据当前选择的「分析方式」启动（来自开始页或重新开始）
async function triggerFromSelection(originView) {
  hideStartError();
  hideMainError();

  if (selectedMethod === "paste") {
    const inputEl = originView === "start" ? $("startPasteInput") : $("mainPasteInput");
    const drawerEl = originView === "start" ? $("startPasteDrawer") : $("mainPasteDrawer");
    const text = inputEl.value.trim();
    if (text.length < 20) {
      drawerEl.hidden = false;
      inputEl.focus();
      const errMsg = "请先在文本框里粘贴至少 20 个字的正文，再点开始";
      originView === "start" ? showStartError(errMsg) : showMainError(errMsg);
      return;
    }
    if (originView === "start") {
      $("mainPasteInput").value = text;
    }
    const tab = await getActiveTab();
    const title = text.split(/\r?\n/)[0].slice(0, 42) || tab?.title || "手动粘贴文本";
    await executeAnalysis(
      {
        tabId: tab?.id || null,
        title,
        url: "manual://paste",
        text,
        sourceLabel: "手动粘贴",
        sourceType: "paste",
        mode: selectedMode,
        method: "paste"
      },
      false
    );
    return;
  }

  const preferSelection = selectedMethod === "selection";
  switchView("main");
  appliedMode = selectedMode;
  appliedMethod = selectedMethod;
  updateControlsUI();
  setBusy(true, preferSelection ? "正在读取选中文本…" : "正在提取正文…");

  try {
    const tab = await getActiveTab();
    const extracted = await extractFromTab(tab, preferSelection);

    if (preferSelection && (!extracted?.text || extracted.sourceType !== "selection")) {
      setBusy(false);
      showMainError("没有检测到足够的选中文本（至少 15 字），请先在网页上划选一段文字，再点击「重新开始」。");
      return;
    }

    if (extracted?.isPdfLike && (!extracted.text || extracted.text.length < 20)) {
      setBusy(false);
      selectedMethod = "paste";
      savePrefs();
      updateControlsUI();
      $("mainPasteDrawer").hidden = false;
      showMainError("这是 PDF 预览页，浏览器限制直接读取文字。已为你打开粘贴框，把需要分析的段落复制进来即可。");
      return;
    }

    if (!extracted?.text || extracted.text.length < 20) {
      setBusy(false);
      selectedMethod = "paste";
      savePrefs();
      updateControlsUI();
      $("mainPasteDrawer").hidden = false;
      showMainError("未检测到足够的正文文字（可能是图片真题、防复制页面或页面未加载完成）。已为你打开粘贴框，可直接粘贴文本。");
      return;
    }

    await executeAnalysis(
      {
        tabId: tab.id,
        title: extracted.title,
        url: extracted.url,
        text: extracted.text,
        sourceLabel: extracted.sourceLabel,
        sourceType: extracted.sourceType,
        mode: selectedMode,
        method: selectedMethod
      },
      false
    );
  } catch (err) {
    setBusy(false);
    showMainError(err);
  }
}

async function onSendFollowUp() {
  if (!lastResponse) return;
  const input = $("followUpInput");
  const btn = $("followUpSendBtn");
  const errEl = $("followUpError");
  const question = input.value.trim();

  errEl.hidden = true;
  if (!question) {
    errEl.textContent = "请先输入你想追问的问题";
    errEl.hidden = false;
    return;
  }

  btn.disabled = true;
  btn.textContent = "思考中…";
  input.disabled = true;
  appendFollowUpBubble("user", question);
  input.value = "";
  const aiBubble = appendFollowUpBubble("assistant", "…");
  let streamed = "";

  try {
    const res = await runStreamRequest(
      {
        type: "FOLLOW_UP_STREAM",
        title: lastResponse.title || "",
        articleText: lastResponse.articleText || lastContext?.text || "",
        analysisSummary: buildSummaryForFollowUp(lastResponse),
        history: followUpHistory,
        question
      },
      {
        onReasoning: (rChars) => {
          if (!streamed) {
            aiBubble.textContent = `深度思考中…（${rChars} 字）`;
          }
        },
        onDelta: (delta) => {
          streamed += delta;
          aiBubble.textContent = streamed;
          $("followUpList").scrollTop = $("followUpList").scrollHeight;
        }
      }
    );
    const finalAnswer = res.answer || streamed;
    aiBubble.textContent = finalAnswer;
    followUpHistory.push({ role: "user", content: question });
    followUpHistory.push({ role: "assistant", content: finalAnswer });
    persistFollowUps();
  } catch (err) {
    if (!streamed) aiBubble.remove();
    const msg = localizeRuntimeError(err);
    if (msg === "已停止生成") {
      showToast("已停止追问");
    } else {
      errEl.textContent = msg;
      errEl.hidden = false;
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "发送";
    input.disabled = false;
    input.focus();
  }
}

function renderHistoryList(filterText = "") {
  const listEl = $("historyList");
  const emptyEl = $("historyEmpty");
  const q = filterText.trim().toLowerCase();

  const items = q
    ? allHistoryItems.filter(
        (it) =>
          (it.title || "").toLowerCase().includes(q) ||
          (it.corePreview || "").toLowerCase().includes(q)
      )
    : allHistoryItems;

  listEl.innerHTML = "";
  if (!items.length) {
    emptyEl.hidden = false;
    emptyEl.textContent = q ? "没有找到匹配的历史记录" : "暂无已读记录，分析过的文章会自动保存在这里。";
    return;
  }

  emptyEl.hidden = true;
  items.forEach((item) => {
    const card = document.createElement("div");
    card.className = "history-item";

    const top = document.createElement("div");
    top.className = "history-item-top";

    const title = document.createElement("div");
    title.className = "history-item-title";
    title.textContent = item.title || "（无标题）";

    const delBtn = document.createElement("button");
    delBtn.className = "link-btn link-btn-danger";
    delBtn.type = "button";
    delBtn.textContent = "删除";
    delBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await sendBg({ type: "DELETE_CACHE_ITEM", key: item.key });
        allHistoryItems = allHistoryItems.filter((x) => x.key !== item.key);
        renderHistoryList($("historySearchInput").value);
        showToast("已删除该条记录");
      } catch (err) {
        showToast(localizeRuntimeError(err));
      }
    });

    top.appendChild(title);
    top.appendChild(delBtn);
    card.appendChild(top);

    if (item.corePreview) {
      const preview = document.createElement("div");
      preview.className = "history-item-preview";
      preview.textContent = item.corePreview;
      card.appendChild(preview);
    }

    const meta = document.createElement("div");
    meta.className = "history-item-meta";

    const tags = document.createElement("div");
    tags.className = "history-meta-tags";

    if (item.worth_reading) {
      const bWorth = document.createElement("span");
      bWorth.className = "badge badge-worth";
      bWorth.textContent = item.worth_reading;
      tags.appendChild(bWorth);
    }

    const bMode = document.createElement("span");
    bMode.className = "badge";
    const mLabel = (MODE_UI[item.mode] || MODE_UI.general).label;
    bMode.textContent = item.autoSelected ? `AI · ${mLabel}` : mLabel;
    tags.appendChild(bMode);

    const time = document.createElement("span");
    time.className = "history-time";
    time.textContent = formatTime(item.lastAccessed || item.createdAt);

    meta.appendChild(tags);
    meta.appendChild(time);
    card.appendChild(meta);

    card.addEventListener("click", () => openCacheItemByKey(item.key));
    listEl.appendChild(card);
  });
}

async function openCacheItemByKey(key) {
  try {
    const [record, tab] = await Promise.all([
      sendBg({ type: "GET_CACHE_ITEM", key }),
      getActiveTab()
    ]);
    selectedMode = record.requestedMode || record.mode || "general";
    appliedMode = selectedMode;
    appliedMethod = record.sourceType === "paste" ? "paste" : "page";
    selectedMethod = appliedMethod;

    const samePage = Boolean(
      tab?.id &&
        tab?.url &&
        record.url &&
        !record.url.startsWith("manual://") &&
        normalizeUrlForMatch(tab.url) === normalizeUrlForMatch(record.url)
    );

    lastContext = {
      tabId: samePage ? tab.id : null,
      title: record.title,
      url: record.url,
      text: record.articleText || "",
      sourceLabel: record.sourceLabel,
      sourceType: samePage ? (record.sourceType === "paste" ? "page" : record.sourceType || "page") : "paste",
      mode: selectedMode,
      method: appliedMethod
    };
    updateControlsUI();
    switchView("main");
    hideMainError();
    renderResult(record, true);
    showToast("已打开历史笔记");
  } catch (err) {
    showToast(localizeRuntimeError(err));
  }
}

async function openHistoryView() {
  switchView("history");
  $("historySearchInput").value = "";
  try {
    const res = await sendBg({ type: "LIST_CACHE", limit: 120 });
    allHistoryItems = res.items || [];
    renderHistoryList("");
  } catch (err) {
    $("historyEmpty").hidden = false;
    $("historyEmpty").textContent = localizeRuntimeError(err);
  }
}

async function checkMissingKeyHint() {
  try {
    const { settings } = await sendBg({ type: "GET_SETTINGS" });
    let isLocal = false;
    try {
      const u = new URL((settings?.apiBase || "").trim());
      isLocal = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    } catch {
      isLocal = false;
    }
    $("missingKeyHint").hidden = isLocal || Boolean(settings?.apiKey && settings.apiKey.trim());
  } catch {
    // 忽略
  }
}

async function consumePendingSelection() {
  try {
    const { payload } = await sendBg({ type: "CONSUME_PENDING_SELECTION" });
    if (payload && payload.text) {
      const tab = await getActiveTab();
      selectedMethod = "selection";
      await executeAnalysis(
        {
          tabId: tab?.id || null,
          title: payload.title || "选中文本",
          url: payload.url || "",
          text: payload.text,
          sourceLabel: "选中文本",
          sourceType: "selection",
          mode: selectedMode,
          method: "selection"
        },
        false
      );
    }
  } catch {
    // 忽略
  }
}

// 事件绑定：模式与方式（开始页和工作台同步）
document.querySelectorAll('[data-role="mode-group"] .chip-btn').forEach((btn) => {
  btn.addEventListener("click", () => setMode(btn.dataset.mode));
});
document.querySelectorAll('[data-role="method-group"] .chip-btn').forEach((btn) => {
  btn.addEventListener("click", () => setMethod(btn.dataset.method));
});

// 顶部栏
$("brandHomeBtn").addEventListener("click", () => {
  switchView("start");
  hideStartError();
  checkActiveTabCache();
});
$("openOptionsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("startErrorOptionsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("errorOptionsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());

$("toggleHistoryBtn").addEventListener("click", () => {
  if (activeView === "history") {
    switchView(lastResponse ? "main" : "start");
  } else {
    openHistoryView();
  }
});
$("closeHistoryBtn").addEventListener("click", () => {
  switchView(lastResponse ? "main" : "start");
});
$("historySearchInput").addEventListener("input", (e) => renderHistoryList(e.target.value));

// 切标签页缓存提示条
$("openTabCacheBtn").addEventListener("click", () => {
  if (currentTabCacheHit?.key) {
    openCacheItemByKey(currentTabCacheHit.key);
  }
});
$("dismissTabCacheBtn").addEventListener("click", () => {
  if (currentTabCacheHit?.key) dismissedCacheKey = currentTabCacheHit.key;
  $("tabCacheBanner").hidden = true;
});

// 开始页按钮
$("startOptionsToggleBtn").addEventListener("click", () => {
  const panel = $("startOptionsPanel");
  const isHidden = panel.hidden;
  panel.hidden = !isHidden;
  $("startOptionsToggleBtn").classList.toggle("is-open", isHidden);
});
$("startGoBtn").addEventListener("click", () => triggerFromSelection("start"));

// 粘贴框 ✕ 关闭 & 清空
$("startPasteCloseBtn").addEventListener("click", () => closePasteDrawer("start"));
$("mainPasteCloseBtn").addEventListener("click", () => closePasteDrawer("main"));
$("startPasteClearBtn").addEventListener("click", () => {
  $("startPasteInput").value = "";
  $("startPasteInput").focus();
});
$("mainPasteClearBtn").addEventListener("click", () => {
  $("mainPasteInput").value = "";
  $("mainPasteInput").focus();
});

// 错误栏快捷切粘贴
$("errorPasteBtn").addEventListener("click", () => {
  setMethod("paste");
});

// 分析工作台：「重新开始」与「重跑本篇」
$("restartBtn").addEventListener("click", () => triggerFromSelection("main"));
$("refreshBtn").addEventListener("click", () => {
  if (lastContext && lastContext.text) {
    executeAnalysis({ ...lastContext, mode: selectedMode, method: selectedMethod }, true);
  } else {
    triggerFromSelection("main");
  }
});

// 复制笔记
$("copyMdBtn").addEventListener("click", async () => {
  if (!lastResponse) return;
  try {
    await navigator.clipboard.writeText(buildMarkdown(lastResponse));
    showToast("已复制 Markdown 笔记");
  } catch {
    showToast("复制失败，请检查剪贴板权限");
  }
});

// 追问本文
$("followUpSendBtn").addEventListener("click", onSendFollowUp);
$("followUpInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    onSendFollowUp();
  }
});
$("clearFollowUpBtn").addEventListener("click", () => {
  resetFollowUpUI();
  persistFollowUps();
});
$("cancelStreamBtn").addEventListener("click", () => {
  activeCancelFn?.();
});

// 监听右键菜单选中文本 & 切标签页自动提示缓存
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "PENDING_SELECTION_READY") {
    consumePendingSelection();
  }
});

if (chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener(() => {
    checkActiveTabCache();
  });
}
if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (tab?.active && changeInfo.status === "complete") {
      checkActiveTabCache();
    }
  });
}

(async () => {
  await loadPrefs();
  await checkMissingKeyHint();
  await checkActiveTabCache();
  await consumePendingSelection();
})();
