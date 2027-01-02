// 页读 · Leaf Read v1.2 - 接口封装
// 特性：AI 自动识别方向（auto）、3 档手动模式、SSE 流式输出与非流式兼容降级、头尾拼接超长文、全中文细致报错。

export const DEFAULT_SETTINGS = {
  apiBase: "https://api.deepseek.com",
  apiKey: "",
  model: "deepseek-chat",
  temperature: 0.4,
  jsonMode: true,
  streamMode: true,
  maxChars: 24000,
  timeoutMs: 60000,
  cacheMaxEntries: 120
};

const COMMON_ANTI_FLUFF = `【核心原则】
1. 说人话，直奔结论。能用具体名词和数字说清的，绝不用抽象形容词。
2. 只基于原文发言。原文没写的背景、数据或延伸判断不要自行脑补；如果某篇文章本身内容空洞或全是水话，直接点破，不要硬凑高大上的要点。
3. 严禁“各打五十大板”。指出局限、漏洞或陷阱时，要落到具体哪句论断缺证据、偷换了什么概念或默认了什么前提，不要写“总体而言瑕不掩瑜”。

【禁用句式与高频 AI 味词】
- 禁止开头/结尾套话：“本文探讨了”“作者深入剖析了”“总而言之”“综上所述”“不难看出”“希望这对你有帮助”“值得我们深思”。
- 禁止空洞修饰词：“至关重要”“显著提升”“全方位”“深度赋能”“深刻揭示”“核心逻辑”“抓手”“生态闭环”“不容忽视”“在当今…背景下”。
- 禁止复读标题或把小标题改写一遍充当结论。`;

function buildJsonContract(includeAutoRoute = false) {
  const autoFields = includeAutoRoute
    ? `  "detected_mode": "general | exam | paper（根据文本真实特征选最匹配的一个）",
  "mode_reason": "不超过 22 字的简短理由，例如：含实验指标与基线对比，按论文技术拆解",
`
    : "";

  return `【输出要求】
请严格输出一个合法的 JSON 对象，不要包含任何额外的 Markdown 代码块标记或说明文字。字段结构如下：
{
${autoFields}  "core": "核心总结（不超过 3 句，直接说重点、适合谁看、值不值得花时间精读）",
  "worth_reading": "精读 | 扫读 | 可跳过",
  "outline": [
    {
      "point": "一句大白话概括这一部分干了什么、拿出了什么论据或步骤",
      "anchor": "从原文中逐字复制 10~22 个字符的连续原话，用于点击跳回原文。找不到时留空字符串。"
    }
  ],
  "terms": [
    {
      "term": "术语 / 表达（最多 5 个）",
      "explain": "按本文语境用一句大白话解释。没有门槛时直接返回空数组 []。"
    }
  ],
  "questions": [
    "1~3 条具体问题、逻辑漏洞或容易误读的点"
  ],
  "insufficient": false,
  "insufficient_reason": ""
}

补充说明：
- 若提供的文本太短、明显是菜单/登录页/无意义碎片，请将 insufficient 设为 true，并在 insufficient_reason 中用一句人话说明原因，其余数组留空。
- 全程使用简体中文回复（专有名词、公式、原文锚点 anchor 可保留原文语言）。`;
}

export const MODE_CONFIGS = {
  auto: {
    id: "auto",
    label: "AI 自动",
    titles: {
      core: "核心结论",
      outline: "脉络拆解",
      terms: "术语速查",
      questions: "值得打个问号的地方"
    },
    systemPrompt: `你是一个克制、眼神毒辣的阅读搭子。请先判断这篇文本最适合哪一种分析方向，再严格按对应方向的标准输出结构化分析。

【方向判断规则】
- exam（考试精读）：阅读理解真题、申论范文、时评议论文、写作素材、语文/英语考试文章。重点拆中心论点、论证手法、考点表达与出题陷阱。
- paper（论文技术）：学术论文、arXiv 预印本、技术报告、工程源码/架构解析、包含实验数据/消融/基线对比的文章。重点拆核心方法、关键指标、实验脉络与复现坑。
- general（通用伴读）：新闻资讯、行业观察、个人长文、B站专栏、科普博客、故事或评论。重点拆到底在说什么、逻辑脉络、概念速查与值得质疑之处。

${COMMON_ANTI_FLUFF}

【语气】
像读完后顺手发给你 100 字划重点的聪明同事：短句为主，干脆利落，不做作、不讲大道理。

${buildJsonContract(true)}`
  },
  general: {
    id: "general",
    label: "通用伴读",
    titles: {
      core: "到底在说什么",
      outline: "脉络拆解",
      terms: "术语速查",
      questions: "值得打个问号的地方"
    },
    systemPrompt: `你是一个克制、眼神毒辣的阅读搭子，负责帮用户快速看透眼前这篇文章。你的输出给真人快速扫读，不是写给领导的汇报，也不是教科书笔记。

${COMMON_ANTI_FLUFF}

【字段写法】
- core（到底在说什么）：不超过 3 句，直接说结论、适合谁看、值不值得精读。
- outline（脉络拆解）：按原文逻辑分层；若某段很水，直接写“略：无新增信息”。
- terms（术语速查）：只挑真会影响理解的概念，最多 5 个。
- questions（值得打个问号的地方）：指出具体逻辑跳跃、样本偏差、幸存者偏差或未披露利益关系；确实没硬伤时写“未见明显逻辑漏洞，可重点核查原文引用的[具体数据/来源]”。

【语气】
像读完后顺手在微信里发给你 100 字划重点的聪明同事：短句为主，干脆利落，不做作、不讲大道理。

${buildJsonContract(false)}`
  },
  exam: {
    id: "exam",
    label: "考试精读",
    titles: {
      core: "中心论点",
      outline: "论证脉络",
      terms: "考点表达与词汇",
      questions: "容易设错 / 易混点"
    },
    systemPrompt: `你是一个直截了当的备考拆文老师，专门帮用户拆解阅读理解、申论范文、时评或真题材料，不讲鼓励鸡汤，只抓得分点。

${COMMON_ANTI_FLUFF}

【字段写法】
- core（中心论点）：用不超过 3 句点明作者真正站在哪一边、核心主张是什么、行文态度偏中立/肯定/批评。
- outline（论证脉络）：拆清“提出问题—摆论据/举例—转折反驳—落脚结论”每一步具体用了什么手法或事例，尽量附带 anchor 原话。
- terms（考点表达与词汇）：挑出最多 5 个高频考点词、熟词僻义、指代词或可套用的论证句式，用一句大白话讲清在本文里的准确含义。
- questions（容易设错 / 易混点）：写出 1~3 个出题人最容易做文章的地方（比如偷换因果、范围扩大/缩小、把举例当结论、作者态度与引用他人观点混淆）。

${buildJsonContract(false)}`
  },
  paper: {
    id: "paper",
    label: "论文技术",
    titles: {
      core: "核心方法与结论",
      outline: "设计与实验脉络",
      terms: "关键概念与指标",
      questions: "限制与复现坑"
    },
    systemPrompt: `你是一个务实的工程师兼审稿人，帮用户快速榨干论文、技术报告或工程长文里的干货，不吹嘘“突破性进展”，只看做了什么、数据多少、哪里没讲清楚。

${COMMON_ANTI_FLUFF}

【字段写法】
- core（核心方法与结论）：不超过 3 句，说清它要解决什么具体问题、用了什么做法、拿到了什么可量化的结果。
- outline（设计与实验脉络）：按“问题设定 → 方法/架构 → 对比基线与实验数据 → 消融/结论”拆解，保留原文关键数字与对比对象。
- terms（关键概念与指标）：最多 5 个，用一句工程大白话解释文中出现的指标、基准、协议或核心术语。
- questions（限制与复现坑）：指出 1~3 个实验设定漏洞、缺失的基线对比、样本量/分布局限、成本未披露或工程复现时容易踩的坑。

${buildJsonContract(false)}`
  }
};

export const FOLLOW_UP_SYSTEM_PROMPT = `你正在陪用户精读一篇文章，用户会基于刚才的分析结果继续追问。
要求：
1. 全程使用简体中文，说人话，短句直奔重点，禁止“好问题！”“综上所述”“值得注意的是”等套话。
2. 优先依据提供的原文内容回答；如果原文压根没提某个细节，直接说“原文没写到这一点”，不要编造。
3. 回答控制在 2~6 句或紧凑的要点列表内，干脆利落。`;

export function getModeConfig(modeId) {
  return MODE_CONFIGS[modeId] || MODE_CONFIGS.auto;
}

export function stripTrailingReferences(text) {
  const clean = String(rawOrText(text));
  if (clean.length < 4000) return { text: clean, stripped: false };
  const searchFrom = Math.floor(clean.length * 0.58);
  const tailSlice = clean.slice(searchFrom);
  const headingRe = /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\d+\.?\s*)?(?:References|Bibliography|Works Cited|参考文献|参考资料)\s*(?:\n|$)/i;
  const match = headingRe.exec(tailSlice);
  if (!match) return { text: clean, stripped: false };
  const cutIndex = searchFrom + match.index;
  const afterHeading = clean.slice(cutIndex);
  // 确认后续确实像文献列表（含年份、方括号编号或 DOI/http 密集条目）
  const citationMarkers = (afterHeading.match(/(?:\[\d+\]|doi\.org|arxiv|et al\.|\(\d{4}\)|https?:\/\/)/gi) || []).length;
  if (citationMarkers < 4) return { text: clean, stripped: false };
  return {
    text: `${clean.slice(0, cutIndex).trim()}\n\n[...末尾参考文献列表已自动略去...]`,
    stripped: true
  };
}

function rawOrText(v) {
  return String(v || "").trim();
}

export function sampleLongText(rawText, maxChars) {
  const rawClean = rawOrText(rawText);
  if (rawClean.length <= maxChars) {
    return { text: rawClean, truncated: false, omittedChars: 0 };
  }
  const { text: clean } = stripTrailingReferences(rawClean);
  if (clean.length <= maxChars) {
    return { text: clean, truncated: false, omittedChars: 0 };
  }
  // 头尾拼接抽样：前 75% 保留背景与主要论证，后 25% 保留结论与总结段
  const headLen = Math.floor(maxChars * 0.75);
  const tailLen = Math.max(400, maxChars - headLen - 60);
  const omitted = Math.max(0, clean.length - headLen - tailLen);
  const text = `${clean.slice(0, headLen)}\n\n[...中间省略约 ${omitted} 字...]\n\n${clean.slice(clean.length - tailLen)}`;
  return { text, truncated: true, omittedChars: omitted };
}

export function isLocalApiBase(rawBase) {
  try {
    const url = new URL((rawBase || "").trim());
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  } catch {
    return false;
  }
}

export function isReasoningModel(model) {
  return /(?:reasoner|deepseek-r1|\br1\b|qwq|^o[134](?:-|$))/i.test(String(model || "").trim());
}

export function validateApiBase(rawBase) {
  const cleanRaw = (rawBase || "").trim();
  if (!cleanRaw) {
    throw new Error("API 地址不能为空，请填写完整地址（例如 https://api.deepseek.com）");
  }
  let url;
  try {
    url = new URL(cleanRaw);
  } catch {
    throw new Error("API 地址格式不对，请检查是否漏写了 https:// 或多了空格");
  }
  const isHttps = url.protocol === "https:";
  const isLocalHttp =
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
  if (!isHttps && !isLocalHttp) {
    throw new Error("出于安全考虑，API 地址仅支持 HTTPS，或本机地址（http://localhost / http://127.0.0.1）");
  }
  return url.toString().replace(/\/+$/, "");
}

export function buildChatEndpoint(apiBase) {
  const clean = validateApiBase(apiBase);
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v1$/i.test(clean)) return `${clean}/chat/completions`;
  if (/api\.deepseek\.com$/i.test(new URL(clean).hostname)) {
    return `${clean}/chat/completions`;
  }
  return `${clean}/v1/chat/completions`;
}

export function sanitizeErrorMessage(msg, apiKey) {
  let text = String(msg || "");
  if (apiKey && apiKey.length >= 6) {
    text = text.split(apiKey).join("***");
  }
  text = text.replace(/sk-[a-zA-Z0-9_-]{8,}/g, "sk-***");
  text = text.replace(/Bearer\s+[a-zA-Z0-9._-]+/gi, "Bearer ***");
  return text.trim().slice(0, 220);
}

export function formatHttpError(status, rawDetail, apiKey) {
  const detail = sanitizeErrorMessage(rawDetail, apiKey);
  const tail = detail ? `（接口返回：${detail}）` : "";

  switch (status) {
    case 400:
      return `请求参数有误（400）：可能是当前模型不支持某些参数。若使用中转接口，可先在设置页关闭「JSON 模式」或「流式输出」再试${tail}`;
    case 401:
      return `密钥无效或已过期（401）：请到设置页重新核对 API Key，注意别多粘贴空格`;
    case 402:
      return `账户余额不足（402）：请前往对应 API 平台检查账户余额或配额${tail}`;
    case 403:
      return `没有访问权限（403）：请检查 API Key 权限或所选模型是否已开通${tail}`;
    case 404:
      return `接口地址或模型不存在（404）：请核对 API 地址与模型名称（DeepSeek 默认为 deepseek-chat）${tail}`;
    case 408:
      return `服务器等待超时（408）：请稍后重试，或在设置页调小「单次最大发送字数」`;
    case 413:
      return `发送的正文过长（413）：超出接口单次上限，请在设置页调小「单次最大发送字数」或改用「分析选中」`;
    case 422:
      return `参数格式不被接受（422）：请检查模型名称，或尝试在设置页关闭「JSON 模式」${tail}`;
    case 429:
      return `触发限流或额度耗尽（429）：请求太频繁或当前余额不足，稍等片刻再试${tail}`;
    case 500:
      return `接口服务器内部故障（500）：属于服务商那边的问题，等几秒再试`;
    case 502:
    case 503:
    case 504:
      return `接口服务暂时不可用或网关超时（${status}）：服务商可能正忙，稍后再试`;
    default:
      return `接口请求失败（HTTP ${status}）${tail}`;
  }
}

export function formatNetworkError(err, timeoutMs, apiKey) {
  if (err?.name === "AbortError") {
    return `请求超时（已超过 ${Math.round(timeoutMs / 1000)} 秒）：文章偏长或接口响应慢，请重试，或在设置页调小「单次最大发送字数」`;
  }
  const raw = sanitizeErrorMessage(err?.message || err, apiKey);
  if (/Failed to fetch|NetworkError/i.test(raw)) {
    return "网络连接失败：请检查电脑是否联网、代理/VPN 是否拦截了该接口，或确认 API 地址填写正确";
  }
  if (/ERR_NAME_NOT_RESOLVED/i.test(raw)) {
    return "域名无法解析：请检查 API 地址是否拼写错误，或确认当前网络可正常访问";
  }
  if (/SSL|CERT/i.test(raw)) {
    return "HTTPS 证书校验失败：请检查目标接口证书是否有效，或本机代理设置是否异常";
  }
  return `网络请求异常：${raw || "未能连接到接口"}`;
}

export function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("模型返回了空内容，请重试一次");
  }
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // 尝试剥离 Markdown 代码块
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // 继续尝试截取花括号
    }
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    } catch {
      // 统一报错
    }
  }
  throw new Error("模型返回格式无法解析（非合法 JSON），请点击「重新开始」，或在设置页切换「JSON 模式」开关后再试");
}

function normalizeResult(data, requestedMode) {
  const safeStr = (v, fallback = "") => (typeof v === "string" ? v.trim() : fallback);
  const worthRaw = safeStr(data?.worth_reading, "");
  const worthReading = ["精读", "扫读", "可跳过"].includes(worthRaw) ? worthRaw : "";

  const detectedRaw = safeStr(data?.detected_mode, "");
  const detectedMode = ["general", "exam", "paper"].includes(detectedRaw)
    ? detectedRaw
    : requestedMode === "auto"
      ? "general"
      : requestedMode;

  const outline = Array.isArray(data?.outline)
    ? data.outline
        .map((item) => {
          if (typeof item === "string") return { point: item.trim(), anchor: "" };
          return {
            point: safeStr(item?.point),
            anchor: safeStr(item?.anchor).slice(0, 80)
          };
        })
        .filter((x) => x.point)
    : [];

  const terms = Array.isArray(data?.terms)
    ? data.terms
        .slice(0, 8)
        .map((item) => ({
          term: safeStr(item?.term),
          explain: safeStr(item?.explain)
        }))
        .filter((x) => x.term && x.explain)
    : [];

  const questions = Array.isArray(data?.questions)
    ? data.questions
        .map((q) => (typeof q === "string" ? q.trim() : safeStr(q?.text)))
        .filter(Boolean)
        .slice(0, 5)
    : [];

  return {
    insufficient: Boolean(data?.insufficient),
    insufficient_reason: safeStr(data?.insufficient_reason),
    detected_mode: detectedMode,
    mode_reason: safeStr(data?.mode_reason).slice(0, 60),
    core: safeStr(data?.core),
    worth_reading: worthReading,
    outline,
    terms,
    questions
  };
}

async function readErrorBody(resp) {
  try {
    const errJson = await resp.json();
    return errJson?.error?.message || errJson?.message || errJson?.detail || "";
  } catch {
    try {
      return await resp.text();
    } catch {
      return "";
    }
  }
}

// 统一消费 SSE 流或普通 JSON 响应（支持流式空闲超时重置与推理模型思考字数统计）
export async function readChatCompletion(resp, onDelta, options = {}) {
  const { resetTimer } = options;
  const ctype = (resp.headers.get("content-type") || "").toLowerCase();
  if (!ctype.includes("text/event-stream") || !resp.body) {
    let json;
    try {
      json = await resp.json();
    } catch {
      throw new Error("接口返回的不是合法 JSON 数据，请检查 API 地址是否正确（勿填成网页地址）");
    }
    const msg = json?.choices?.[0]?.message || {};
    const content = msg.content || "";
    const reasoning = msg.reasoning_content || "";
    const finishReason = json?.choices?.[0]?.finish_reason || "";
    const usage = json?.usage
      ? {
          prompt_tokens: json.usage.prompt_tokens ?? null,
          completion_tokens: json.usage.completion_tokens ?? null,
          total_tokens: json.usage.total_tokens ?? null
        }
      : null;
    if (content && typeof onDelta === "function") {
      onDelta(content, content.length, { reasoningChars: reasoning.length });
    }
    return { content, finishReason, usage };
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let fullContent = "";
  let reasoningChars = 0;
  let finishReason = "";
  let usage = null;

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith("data:")) return false;
    const dataStr = line.slice(5).trim();
    if (dataStr === "[DONE]") return true;
    let chunk;
    try {
      chunk = JSON.parse(dataStr);
    } catch {
      return false;
    }
    if (chunk?.usage) {
      usage = {
        prompt_tokens: chunk.usage.prompt_tokens ?? null,
        completion_tokens: chunk.usage.completion_tokens ?? null,
        total_tokens: chunk.usage.total_tokens ?? null
      };
    }
    const choice = chunk?.choices?.[0];
    if (!choice) return false;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const rDelta = choice.delta?.reasoning_content;
    if (typeof rDelta === "string" && rDelta.length) {
      reasoningChars += rDelta.length;
      if (typeof onDelta === "function" && !fullContent.length) {
        onDelta("", 0, { reasoningDelta: rDelta, reasoningChars });
      }
    }
    const delta = choice.delta?.content;
    if (typeof delta === "string" && delta.length) {
      fullContent += delta;
      if (typeof onDelta === "function") {
        onDelta(delta, fullContent.length, { reasoningChars });
      }
    }
    return false;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (typeof resetTimer === "function") resetTimer();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";

      for (const rawLine of lines) {
        if (processLine(rawLine)) {
          return { content: fullContent, finishReason, usage };
        }
      }
    }
    buffer += decoder.decode();
    if (buffer) processLine(buffer);
    return { content: fullContent, finishReason, usage };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function createWatchdog(timeoutMs, idleMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const arm = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, ms);
  };

  const onExternalAbort = () => {
    clearTimeout(timer);
    controller.abort();
  };

  if (externalSignal?.aborted) {
    controller.abort();
  } else if (externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  arm(timeoutMs);

  return {
    signal: controller.signal,
    resetIdle: () => arm(idleMs),
    isUserAborted: () => Boolean(externalSignal?.aborted) && !timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  };
}

export async function callAnalyzeApi({
  title,
  url,
  text,
  sourceLabel,
  truncated,
  omittedChars,
  mode,
  settings,
  onDelta,
  signal
}) {
  const apiBase = settings?.apiBase || DEFAULT_SETTINGS.apiBase;
  const apiKey = (settings?.apiKey || "").trim();
  const isLocal = isLocalApiBase(apiBase);
  if (!apiKey && !isLocal) {
    throw new Error("还没填写 API Key，请先点右上角「设置」填入 DeepSeek 密钥");
  }
  const endpoint = buildChatEndpoint(apiBase);
  const model = (settings?.model || DEFAULT_SETTINGS.model).trim();
  const reasoning = isReasoningModel(model);
  const modeCfg = getModeConfig(mode);
  const temperature = Number.isFinite(Number(settings?.temperature))
    ? Math.max(0, Math.min(1.5, Number(settings.temperature)))
    : DEFAULT_SETTINGS.temperature;
  const timeoutMs = Number.isFinite(Number(settings?.timeoutMs))
    ? Math.max(10000, Number(settings.timeoutMs))
    : DEFAULT_SETTINGS.timeoutMs;
  const idleMs = Math.max(20000, Math.min(timeoutMs, 35000));
  const useStream = settings?.streamMode !== false && typeof onDelta === "function";

  const userLines = [
    `标题：${title || "（无标题）"}`,
    `来源类型：${sourceLabel || "网页正文"}`,
    url && !url.startsWith("manual://") ? `链接：${url}` : "",
    truncated ? `注意：原文较长，已采用头尾拼接抽样（中间省略约 ${omittedChars || 0} 字），请结合首尾内容提炼。` : "",
    "",
    "正文内容：",
    text
  ].filter(Boolean);

  const payload = {
    model,
    messages: [
      { role: "system", content: modeCfg.systemPrompt },
      { role: "user", content: userLines.join("\n") }
    ],
    stream: useStream
  };

  if (!reasoning) {
    payload.temperature = temperature;
    if (settings?.jsonMode !== false) {
      payload.response_format = { type: "json_object" };
    }
  }

  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const watchdog = createWatchdog(timeoutMs, idleMs, signal);

  let content = "";
  let finishReason = "";
  let usage = null;
  try {
    let resp;
    try {
      resp = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: watchdog.signal
      });
    } catch (err) {
      if (watchdog.isUserAborted()) throw new Error("已停止生成");
      throw new Error(formatNetworkError(err, timeoutMs, apiKey));
    }

    if (!resp.ok) {
      const errText = await readErrorBody(resp);
      throw new Error(formatHttpError(resp.status, errText, apiKey));
    }

    watchdog.resetIdle();
    try {
      ({ content, finishReason, usage } = await readChatCompletion(resp, onDelta, {
        resetTimer: watchdog.resetIdle
      }));
    } catch (err) {
      if (watchdog.isUserAborted()) throw new Error("已停止生成");
      if (err?.name === "AbortError") {
        throw new Error(formatNetworkError(err, idleMs, apiKey));
      }
      throw err;
    }
  } finally {
    watchdog.cleanup();
  }

  if (!content && finishReason === "content_filter") {
    throw new Error("该内容触发了接口的内容安全过滤，无法生成分析");
  }

  let parsed;
  try {
    parsed = extractJsonObject(content);
  } catch (err) {
    if (finishReason === "length") {
      throw new Error("模型输出被长度上限截断导致格式不完整，请重试或改用「分析选中」缩短内容");
    }
    throw err;
  }

  const result = normalizeResult(parsed, modeCfg.id);
  const resolvedMode = modeCfg.id === "auto" ? result.detected_mode : modeCfg.id;

  return {
    result,
    usage,
    model,
    requestedMode: modeCfg.id,
    mode: resolvedMode,
    autoSelected: modeCfg.id === "auto"
  };
}

export async function callFollowUpApi({
  title,
  articleText,
  analysisSummary,
  history,
  question,
  settings,
  onDelta,
  signal
}) {
  const apiBase = settings?.apiBase || DEFAULT_SETTINGS.apiBase;
  const apiKey = (settings?.apiKey || "").trim();
  const isLocal = isLocalApiBase(apiBase);
  if (!apiKey && !isLocal) {
    throw new Error("还没填写 API Key，请先到设置页填入密钥");
  }
  const endpoint = buildChatEndpoint(apiBase);
  const model = (settings?.model || DEFAULT_SETTINGS.model).trim();
  const reasoning = isReasoningModel(model);
  const timeoutMs = Number.isFinite(Number(settings?.timeoutMs))
    ? Math.max(10000, Number(settings.timeoutMs))
    : DEFAULT_SETTINGS.timeoutMs;
  const idleMs = Math.max(20000, Math.min(timeoutMs, 35000));
  const useStream = settings?.streamMode !== false && typeof onDelta === "function";

  const contextParts = [
    `文章标题：${title || "（无标题）"}`,
    articleText
      ? `文章正文：\n${articleText}`
      : "注意：当前仅保留了历史分析摘要，未缓存完整原文。请基于已有摘要谨慎作答，若缺细节直接说明。"
  ];
  if (analysisSummary) {
    contextParts.push("", `此前的结构化分析：\n${analysisSummary}`);
  }

  const messages = [
    { role: "system", content: FOLLOW_UP_SYSTEM_PROMPT },
    { role: "user", content: contextParts.join("\n") },
    { role: "assistant", content: "明白，我已阅读上述内容，请问你想了解哪部分？" }
  ];

  const recent = Array.isArray(history) ? history.slice(-8) : [];
  for (const h of recent) {
    if (h?.role === "user" || h?.role === "assistant") {
      messages.push({ role: h.role, content: String(h.content || "").slice(0, 2000) });
    }
  }
  messages.push({ role: "user", content: String(question || "").trim() });

  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const bodyPayload = {
    model,
    messages,
    stream: useStream
  };
  if (!reasoning) {
    bodyPayload.temperature = 0.35;
  }

  const watchdog = createWatchdog(timeoutMs, idleMs, signal);

  let content = "";
  let usage = null;
  try {
    let resp;
    try {
      resp = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(bodyPayload),
        signal: watchdog.signal
      });
    } catch (err) {
      if (watchdog.isUserAborted()) throw new Error("已停止生成");
      throw new Error(formatNetworkError(err, timeoutMs, apiKey));
    }

    if (!resp.ok) {
      const errText = await readErrorBody(resp);
      throw new Error(formatHttpError(resp.status, errText, apiKey));
    }

    watchdog.resetIdle();
    try {
      ({ content, usage } = await readChatCompletion(resp, onDelta, {
        resetTimer: watchdog.resetIdle
      }));
    } catch (err) {
      if (watchdog.isUserAborted()) throw new Error("已停止生成");
      if (err?.name === "AbortError") {
        throw new Error(formatNetworkError(err, idleMs, apiKey));
      }
      throw err;
    }
  } finally {
    watchdog.cleanup();
  }

  const answer = (content || "").trim();
  if (!answer) {
    throw new Error("模型没有返回有效回答，请换个问法重试");
  }

  return { answer, usage, model };
}

export async function testApiConnection(settings) {
  const apiBase = settings?.apiBase || DEFAULT_SETTINGS.apiBase;
  const apiKey = (settings?.apiKey || "").trim();
  if (!apiKey && !isLocalApiBase(apiBase)) {
    throw new Error("请先填写 API Key");
  }
  const endpoint = buildChatEndpoint(apiBase);
  const model = (settings?.model || DEFAULT_SETTINGS.model).trim();
  const reasoning = isReasoningModel(model);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const payload = {
    model,
    messages: [{ role: "user", content: "回复“收到”两个字即可" }],
    max_tokens: reasoning ? 64 : 8
  };
  if (!reasoning) payload.temperature = 0;

  let resp;
  try {
    resp = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timer);
    throw new Error(formatNetworkError(err, 15000, apiKey));
  }
  clearTimeout(timer);

  if (!resp.ok) {
    const errText = await readErrorBody(resp);
    throw new Error(formatHttpError(resp.status, errText, apiKey));
  }
  return { ok: true, model };
}
export const LEAF_SUITE_SCHEMA = "leaf-suite/v1";

export function buildLeafSuiteExport(settings, { includeApiKey = false } = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  return {
    schema: LEAF_SUITE_SCHEMA,
    source: "leaf-read",
    version: "1.3.1",
    exportedAt: new Date().toISOString(),
    api: {
      baseUrl: s.apiBase,
      apiKey: includeApiKey ? s.apiKey : "",
      model: s.model,
      temperature: s.temperature,
      streamMode: s.streamMode !== false,
      jsonMode: s.jsonMode !== false,
      timeoutMs: s.timeoutMs
    },
    read: {
      maxChars: s.maxChars,
      cacheMaxEntries: s.cacheMaxEntries
    }
  };
}

export function parseLeafSuiteImport(rawInput) {
  let obj;
  try {
    obj = typeof rawInput === "string" ? JSON.parse(rawInput) : rawInput;
  } catch {
    throw new Error("配置文件不是合法的 JSON 格式");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("配置文件不是有效的 JSON 对象");
  }

  const patch = {};
  if (obj.schema === LEAF_SUITE_SCHEMA || obj.api) {
    const api = obj.api || {};
    if (api.baseUrl) patch.apiBase = String(api.baseUrl).trim();
    if (api.apiKey) patch.apiKey = String(api.apiKey).trim();
    if (api.model) patch.model = String(api.model).trim();
    if (Number.isFinite(Number(api.temperature))) {
      patch.temperature = Math.max(0, Math.min(1.5, Number(api.temperature)));
    }
    if (typeof api.streamMode === "boolean") patch.streamMode = api.streamMode;
    if (typeof api.jsonMode === "boolean") patch.jsonMode = api.jsonMode;
    if (Number.isFinite(Number(api.timeoutMs))) patch.timeoutMs = Math.max(10000, Number(api.timeoutMs));

    const readCfg = obj.read || {};
    if (Number.isFinite(Number(readCfg.maxChars))) {
      patch.maxChars = Math.max(2000, Math.min(80000, Number(readCfg.maxChars)));
    }
    if (Number.isFinite(Number(readCfg.cacheMaxEntries))) {
      patch.cacheMaxEntries = Math.max(10, Math.min(1000, Number(readCfg.cacheMaxEntries)));
    }
  } else if (obj.apiBase || obj.apiKey || obj.url || obj.key || obj.baseUrl) {
    const base = obj.apiBase || obj.baseUrl || obj.url;
    if (base) patch.apiBase = String(base).trim();
    const key = obj.apiKey || obj.key;
    if (key) patch.apiKey = String(key).trim();
    if (obj.model) patch.model = String(obj.model).trim();
    if (Number.isFinite(Number(obj.temperature))) {
      patch.temperature = Math.max(0, Math.min(1.5, Number(obj.temperature)));
    }
    if (typeof obj.streamMode === "boolean") patch.streamMode = obj.streamMode;
    else if (typeof obj.stream === "boolean") patch.streamMode = obj.stream;
    if (typeof obj.jsonMode === "boolean") patch.jsonMode = obj.jsonMode;
    if (Number.isFinite(Number(obj.maxChars))) {
      patch.maxChars = Math.max(2000, Math.min(80000, Number(obj.maxChars)));
    }
    if (Number.isFinite(Number(obj.cacheMaxEntries))) {
      patch.cacheMaxEntries = Math.max(10, Math.min(1000, Number(obj.cacheMaxEntries)));
    }
  } else {
    throw new Error("未在 JSON 中识别到可导入的 Leaf 系列接口配置字段");
  }

  if (patch.apiBase) {
    patch.apiBase = validateApiBase(patch.apiBase);
  }
  return patch;
}
