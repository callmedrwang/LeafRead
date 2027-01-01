// 页读 · Leaf Read - 按需注入的正文提取与锚点跳转脚本
// 原则：不常驻监听网页，仅在用户点击分析或跳转时由 sidepanel 通过 activeTab 注入执行。

(function () {
  if (window.__leafReadExtractLoaded) return;
  window.__leafReadExtractLoaded = true;

  const NOISE_SELECTORS = [
    "script",
    "style",
    "noscript",
    "svg",
    "canvas",
    "iframe",
    "header",
    "footer",
    "nav",
    "aside",
    "form[role='search']",
    ".search-form",
    ".login-form",
    "button",
    "input",
    "select",
    "textarea",
    "[data-leaf-translation]",
    "[data-leaf-ui]",
    "[role='navigation']",
    "[role='banner']",
    "[role='contentinfo']",
    "[role='complementary']",
    "[aria-hidden='true']",
    ".comment",
    ".comments",
    "#comments",
    ".comment-list",
    ".reply-list",
    ".bili-comment",
    ".sidebar",
    ".side-bar",
    ".recommend",
    ".recommended",
    ".related",
    ".related-articles",
    ".hot-list",
    ".share-bar",
    ".toolbar",
    ".ad",
    ".ads",
    ".advertisement",
    ".banner",
    ".cookie-banner",
    ".breadcrumb",
    ".pagination",
    ".copyright"
  ];

  // 常见站点正文容器优先级适配（B 站专栏/动态、新闻门户、博客文档）
  function getSiteSpecificCandidates() {
    const host = location.hostname;
    const path = location.pathname;

    // B 站专栏（含新版 opus 图文）
    if (host.includes("bilibili.com") && (path.startsWith("/read/") || path.startsWith("/opus/"))) {
      return {
        label: "B站专栏",
        selectors: [
          "#read-article-holder",
          ".opus-module-content",
          ".article-holder",
          ".read-article-box",
          ".opus-read-module"
        ]
      };
    }

    // B 站动态页
    if (host === "t.bilibili.com" || (host.includes("bilibili.com") && path.includes("/dynamic"))) {
      return {
        label: "B站动态",
        selectors: [
          ".bili-dyn-item__body .bili-rich-text",
          ".opus-module-content",
          ".dyn-card-opus__summary",
          ".bili-dyn-content"
        ]
      };
    }

    // 常见中文新闻与门户/资讯站
    const newsSelectors = [
      "article .article-content",
      ".article-content",
      ".article_content",
      ".post-content",
      ".entry-content",
      ".news_txt",
      ".newstext",
      ".content_body",
      ".detail-content",
      ".RichContent-inner", // 知乎回答/文章片段
      ".Post-RichTextContainer", // 知乎专栏
      "#js_content", // 微信公众号文章
      ".markdown-body",
      "article",
      "main"
    ];

    return { label: "网页正文", selectors: newsSelectors };
  }

  function cleanText(raw) {
    return String(raw || "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function extractFromNode(root) {
    if (!root) return "";
    const clone = root.cloneNode(true);
    try {
      clone.querySelectorAll(NOISE_SELECTORS.join(",")).forEach((el) => el.remove());
    } catch {
      // 某些选择器异常时不中断
    }

    // 优先收集语义段落并剔除父子嵌套重复；若页面以 div/section 承载主体正文导致采集不全，则自动回退到全量文本
    const blocks = [];
    const rawBlocks = Array.from(clone.querySelectorAll("h1, h2, h3, h4, p, li, blockquote, pre, tr"));
    const blockSet = new Set(rawBlocks);
    const topBlocks = rawBlocks.filter((el) => {
      let parent = el.parentElement;
      while (parent && parent !== clone) {
        if (blockSet.has(parent)) return false;
        parent = parent.parentElement;
      }
      return true;
    });

    if (topBlocks.length >= 3) {
      topBlocks.forEach((el) => {
        const txt = cleanText(el.innerText || el.textContent);
        if (!txt) return;
        if (el.tagName === "LI") {
          blocks.push(`- ${txt}`);
        } else {
          blocks.push(txt);
        }
      });
    }

    const fallback = cleanText(clone.innerText || clone.textContent);
    const joined = cleanText(blocks.join("\n\n"));
    if (joined.length >= 80 && joined.length >= fallback.length * 0.55) return joined;
    return fallback;
  }

  function scoreElement(el) {
    if (!el || !el.innerText) return -1;
    const tag = el.tagName;
    if (["BODY", "HTML", "SCRIPT", "STYLE", "NAV", "FOOTER", "HEADER"].includes(tag)) return -1;
    const text = cleanText(el.innerText);
    const len = text.length;
    if (len < 120) return -1;

    const pCount = el.querySelectorAll("p").length;
    const linkTextLen = Array.from(el.querySelectorAll("a")).reduce(
      (sum, a) => sum + (a.innerText ? a.innerText.length : 0),
      0
    );
    const linkDensity = linkTextLen / Math.max(len, 1);
    if (linkDensity > 0.55) return -1;

    const punctCount = (text.match(/[，。；：！？,.;:!?]/g) || []).length;
    return (len + pCount * 80 + punctCount * 15) * (1 - Math.min(linkDensity, 0.5));
  }

  function extractArticle(preferSelection = false) {
    const selection = cleanText(window.getSelection ? window.getSelection().toString() : "");
    if (preferSelection && selection.length >= 15) {
      return {
        title: document.title || "选中文本",
        url: location.href,
        sourceLabel: "选中文本",
        sourceType: "selection",
        text: selection,
        isPdfLike: false
      };
    }

    const isPdfLike =
      document.contentType === "application/pdf" ||
      /\.pdf(\?|#|$)/i.test(location.pathname) ||
      Boolean(document.querySelector("embed[type='application/pdf']"));

    if (isPdfLike && selection.length < 15) {
      return {
        title: document.title || "PDF 文档",
        url: location.href,
        sourceLabel: "PDF 预览页",
        sourceType: "page",
        text: "",
        isPdfLike: true
      };
    }

    const { label, selectors } = getSiteSpecificCandidates();

    // 1. 先试站点/通用高置信选择器
    let bestText = "";
    let bestLabel = label;

    for (const sel of selectors) {
      let node;
      try {
        node = document.querySelector(sel);
      } catch {
        continue;
      }
      if (!node) continue;
      const candidate = extractFromNode(node);
      if (candidate.length >= 120) {
        bestText = candidate;
        break;
      }
    }

    // 2. B 站动态流若命中多条，优先提示选区；单条或兜底走通用密度打分
    if (bestText.length < 120) {
      let bestScore = -1;
      let bestNode = null;
      const allContainers = document.querySelectorAll("div, section, article, main");
      for (const el of allContainers) {
        const sc = scoreElement(el);
        if (sc > bestScore) {
          bestScore = sc;
          bestNode = el;
        }
      }
      if (bestNode) {
        bestText = extractFromNode(bestNode);
        bestLabel = "智能正文提取";
      }
    }

    // 3. 兜底取 body 文本（防结构极简页面）
    if (bestText.length < 80 && document.body) {
      const bodyFallback = extractFromNode(document.body);
      if (bodyFallback.length >= 80) {
        bestText = bodyFallback;
        bestLabel = "页面文本";
      }
    }

    // 取更可靠的标题
    const h1 = document.querySelector("h1");
    const h1Text = h1 ? cleanText(h1.innerText || h1.textContent) : "";
    const title = h1Text && h1Text.length <= 120 ? h1Text : document.title || location.hostname;

    return {
      title,
      url: location.href,
      sourceLabel: bestLabel,
      sourceType: "page",
      text: bestText,
      hasSelection: selection.length >= 15,
      isPdfLike
    };
  }

  function highlightElement(el) {
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    if (el.__leafHlTimer) {
      clearTimeout(el.__leafHlTimer);
    }
    if (!el.__leafOrigStyle) {
      el.__leafOrigStyle = {
        transition: el.style.transition,
        bg: el.style.backgroundColor,
        outline: el.style.outline,
        radius: el.style.borderRadius
      };
    }

    el.style.transition = "background-color 0.35s ease, outline-color 0.35s ease";
    el.style.backgroundColor = "rgba(255, 224, 102, 0.42)";
    el.style.outline = "2px solid rgba(217, 155, 0, 0.55)";
    el.style.borderRadius = "4px";

    el.__leafHlTimer = setTimeout(() => {
      const orig = el.__leafOrigStyle;
      if (orig) {
        el.style.backgroundColor = orig.bg;
        el.style.outline = orig.outline;
        el.style.borderRadius = orig.radius;
        setTimeout(() => {
          el.style.transition = orig.transition;
          el.__leafOrigStyle = null;
        }, 400);
      }
      el.__leafHlTimer = null;
    }, 2600);
  }

  function normalizeForSearch(s) {
    return String(s || "").replace(/\s+/g, "").toLowerCase();
  }

  function scrollToAnchor(anchorText) {
    const raw = String(anchorText || "").trim();
    if (!raw || raw.length < 4) return { ok: false, reason: "锚点为空" };

    const targetNorm = normalizeForSearch(raw);
    const shortNorm = targetNorm.slice(0, Math.min(targetNorm.length, 14));

    const candidates = document.querySelectorAll("p, li, h1, h2, h3, h4, blockquote, div, td");
    let best = null;
    let bestLen = Infinity;

    for (const el of candidates) {
      if (el.children.length > 6 && el.tagName === "DIV") continue;
      const txt = el.innerText || el.textContent || "";
      if (!txt || txt.length < 4) continue;
      const norm = normalizeForSearch(txt);
      if (norm.includes(targetNorm)) {
        if (txt.length < bestLen) {
          best = el;
          bestLen = txt.length;
        }
      } else if (!best && shortNorm.length >= 6 && norm.includes(shortNorm)) {
        best = el;
        bestLen = txt.length;
      }
    }

    if (best) {
      highlightElement(best);
      return { ok: true };
    }

    // 最后尝试浏览器原生 window.find
    if (typeof window.find === "function") {
      const found = window.find(raw.slice(0, 20), false, false, true, false, false, false);
      if (found) return { ok: true };
    }

    return { ok: false, reason: "未在当前页面找到对应原话" };
  }

  window.__leafReadExtract = extractArticle;
  window.__leafReadScrollToAnchor = scrollToAnchor;
})();
