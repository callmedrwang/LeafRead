// 页读 · Leaf Read v1.2 - 设置页逻辑（全中文提示）
const $ = (id) => document.getElementById(id);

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

$("clearCacheBtn").addEventListener("click", async () => {
  try {
    await sendBg({ type: "CLEAR_CACHE" });
    await refreshCacheStats();
    showMsg("本地缓存已清空", "ok");
  } catch (err) {
    showMsg(`清空失败：${err.message}`, "err");
  }
});

loadAll();
