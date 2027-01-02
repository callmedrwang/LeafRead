// 页读 · Leaf Read v1.3 - 设置页逻辑（含服务商预设、密钥显隐与清空二次确认）
const $ = (id) => document.getElementById(id);

const PRESETS = {
  deepseek: { apiBase: "https://api.deepseek.com", model: "deepseek-chat" },
  openai: { apiBase: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  qwen: { apiBase: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  local: { apiBase: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b" }
};

function syncPresetSelect() {
  const base = $("apiBase").value.trim().replace(/\/+$/, "");
  const match = Object.entries(PRESETS).find(([, v]) => v.apiBase === base);
  $("apiPreset").value = match ? match[0] : "custom";
}

function showMsg(text, kind = "") {
  const el = $("saveMsg");
  el.textContent = text;
  el.className = `msg ${kind}`.trim();
}

async function sendBg(message) {
  const res = await chrome.runtime.sendMessage(message);
  if (!res || !res.ok) {
    throw new Error(res?.error || "操作失败，请刷新设置页后重试");
  }
  return res;
}

function readForm() {
  return {
    apiBase: $("apiBase").value.trim() || "https://api.deepseek.com",
    apiKey: $("apiKey").value.trim(),
    model: $("model").value.trim() || "deepseek-chat",
    temperature: Number($("temperature").value),
    streamMode: $("streamMode").checked,
    jsonMode: $("jsonMode").checked,
    maxChars: Number($("maxChars").value) || 24000,
    cacheMaxEntries: Number($("cacheMaxEntries").value) || 120
  };
}

async function loadAll() {
  try {
    const { settings } = await sendBg({ type: "GET_SETTINGS" });
    $("apiBase").value = settings.apiBase || "https://api.deepseek.com";
    $("apiKey").value = settings.apiKey || "";
    $("model").value = settings.model || "deepseek-chat";
    $("temperature").value = settings.temperature ?? 0.4;
    $("streamMode").checked = settings.streamMode !== false;
    $("jsonMode").checked = settings.jsonMode !== false;
    $("maxChars").value = settings.maxChars || 24000;
    $("cacheMaxEntries").value = settings.cacheMaxEntries || 120;
    syncPresetSelect();
  } catch (err) {
    showMsg(`读取设置失败：${err.message}`, "err");
  }
  await refreshCacheStats();
}

async function refreshCacheStats() {
  try {
    const { count } = await sendBg({ type: "GET_CACHE_STATS" });
    $("cacheStats").textContent = `当前本地已缓存 ${count} 篇文章分析`;
  } catch {
    $("cacheStats").textContent = "暂时无法读取缓存统计";
  }
}

$("saveBtn").addEventListener("click", async () => {
  const settings = readForm();
  try {
    await sendBg({ type: "SAVE_SETTINGS", settings });
    showMsg("设置已保存", "ok");
  } catch (err) {
    showMsg(`保存失败：${err.message}`, "err");
  }
});

$("testBtn").addEventListener("click", async () => {
  const settings = readForm();
  showMsg("正在测试连接…");
  try {
    const res = await sendBg({ type: "TEST_API", settings });
    showMsg(`连接成功（当前模型：${res.model}）`, "ok");
  } catch (err) {
    showMsg(`连接失败：${err.message}`, "err");
  }
});

$("apiPreset").addEventListener("change", () => {
  const preset = PRESETS[$("apiPreset").value];
  if (!preset) return;
  const prevOrigin = (() => {
    try {
      return new URL($("apiBase").value.trim()).origin;
    } catch {
      return "";
    }
  })();
  const nextOrigin = new URL(preset.apiBase).origin;
  if (prevOrigin && prevOrigin !== nextOrigin) {
    $("apiKey").value = "";
  }
  $("apiBase").value = preset.apiBase;
  $("model").value = preset.model;
});

$("apiBase").addEventListener("input", syncPresetSelect);

$("toggleKeyBtn").addEventListener("click", () => {
  const hidden = $("apiKey").type === "password";
  $("apiKey").type = hidden ? "text" : "password";
  $("toggleKeyBtn").textContent = hidden ? "隐藏" : "显示";
});

$("clearCacheBtn").addEventListener("click", async () => {
  if (!confirm("确定清空全部本地已读缓存与历史笔记吗？此操作无法撤销。")) return;
  try {
    await sendBg({ type: "CLEAR_CACHE" });
    await refreshCacheStats();
    showMsg("本地缓存已清空", "ok");
  } catch (err) {
    showMsg(`清空失败：${err.message}`, "err");
  }
});

function showSuiteMsg(text, kind = "") {
  const el = $("suiteMsg");
  el.textContent = text;
  el.className = `msg ${kind}`.trim();
}

$("exportSuiteBtn").addEventListener("click", async () => {
  try {
    const includeApiKey = $("exportIncludeKey").checked;
    const { payload } = await sendBg({ type: "EXPORT_SUITE_CONFIG", includeApiKey });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "leaf-suite-config.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showSuiteMsg(includeApiKey ? "已导出含密钥的 leaf-suite/v1 配置，请妥善保管" : "已导出 leaf-suite/v1 配置（不含密钥）", "ok");
  } catch (err) {
    showSuiteMsg(`导出失败：${err.message}`, "err");
  }
});

$("importSuiteBtn").addEventListener("click", () => $("importSuiteFile").click());

$("importSuiteFile").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const raw = await file.text();
    const { settings } = await sendBg({ type: "IMPORT_SUITE_CONFIG", raw });
    $("apiBase").value = settings.apiBase || "https://api.deepseek.com";
    $("apiKey").value = settings.apiKey || "";
    $("model").value = settings.model || "deepseek-chat";
    $("temperature").value = settings.temperature ?? 0.4;
    $("streamMode").checked = settings.streamMode !== false;
    $("jsonMode").checked = settings.jsonMode !== false;
    $("maxChars").value = settings.maxChars || 24000;
    $("cacheMaxEntries").value = settings.cacheMaxEntries || 120;
    syncPresetSelect();
    showSuiteMsg(settings.apiKey ? "已导入并保存配置" : "已导入配置（未含密钥，如更换服务商请补充 API Key）", "ok");
  } catch (err) {
    showSuiteMsg(`导入失败：${err.message}`, "err");
  }
});

loadAll();
