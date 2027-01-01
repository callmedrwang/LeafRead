// 页读 · Leaf Read - IndexedDB 本地双键缓存（归一化 URL + 内容哈希）
// 支持按 URL 查找最近已读记录、容量上限与最久未访问自动淘汰。

const DB_NAME = "leaf_read_cache_v1";
const DB_VERSION = 1;
const STORE_NAME = "analyses";

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
        store.createIndex("lastAccessed", "lastAccessed", { unique: false });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error("本地缓存数据库打开失败"));
    };
  });
  return dbPromise;
}

export function normalizeUrl(rawUrl) {
  if (!rawUrl) return "manual://paste";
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

export async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text || ""));
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function buildCacheKey({ url, text, model, sourceType, mode }) {
  const normUrl = normalizeUrl(url);
  const contentHash = await sha256Hex(`${mode || "auto"}|${sourceType || "page"}|${model || ""}|${text || ""}`);
  return {
    key: `${normUrl}::${contentHash}`,
    normUrl,
    contentHash
  };
}

export async function getCachedAnalysis(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result;
        if (!record) {
          resolve(null);
          return;
        }
        record.lastAccessed = Date.now();
        store.put(record);
        resolve(record);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

// 切标签页时快速检查当前 URL 是否已有已读缓存（不读取正文、不烧 Token）
export async function findLatestByUrl(rawUrl) {
  const normUrl = normalizeUrl(rawUrl);
  if (!normUrl || normUrl.startsWith("manual://")) return null;
  const prefix = `${normUrl}::`;
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const idx = tx.objectStore(STORE_NAME).index("lastAccessed");
      const req = idx.openCursor(null, "prev");
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor) {
          resolve(null);
          return;
        }
        const v = cursor.value;
        if (typeof v?.key === "string" && v.key.startsWith(prefix)) {
          resolve({
            key: v.key,
            title: v.title || "（无标题）",
            mode: v.mode || "general",
            worth_reading: v.result?.worth_reading || "",
            lastAccessed: v.lastAccessed || v.createdAt || 0
          });
          return;
        }
        cursor.continue();
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function evictIfNeeded(db, maxEntries = 120) {
  const cap = Math.max(10, Number(maxEntries) || 120);
  await new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const countReq = store.count();
    countReq.onsuccess = () => {
      const total = countReq.result || 0;
      if (total <= cap) {
        resolve();
        return;
      }
      let toRemove = total - cap;
      const idx = store.index("lastAccessed");
      const cursorReq = idx.openCursor();
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor || toRemove <= 0) {
          resolve();
          return;
        }
        cursor.delete();
        toRemove -= 1;
        cursor.continue();
      };
      cursorReq.onerror = () => resolve();
    };
    countReq.onerror = () => resolve();
  });
}

export async function setCachedAnalysis(record, maxEntries = 120) {
  try {
    const db = await openDb();
    const now = Date.now();
    const item = {
      ...record,
      createdAt: record.createdAt || now,
      lastAccessed: now
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await evictIfNeeded(db, maxEntries);
  } catch {
    // 缓存写入失败不阻断主流程
  }
}

export async function listCachedAnalyses(limit = 120) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index("lastAccessed");
      const items = [];
      const req = idx.openCursor(null, "prev");
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor || items.length >= limit) {
          resolve(items);
          return;
        }
        const v = cursor.value;
        items.push({
          key: v.key,
          title: v.title || "（无标题）",
          url: v.url || "",
          sourceLabel: v.sourceLabel || "网页正文",
          mode: v.mode || "general",
          autoSelected: Boolean(v.autoSelected),
          worth_reading: v.result?.worth_reading || "",
          corePreview: (v.result?.core || "").slice(0, 72),
          createdAt: v.createdAt || v.lastAccessed || 0,
          lastAccessed: v.lastAccessed || 0
        });
        cursor.continue();
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function updateCachedFollowUps(key, followUps) {
  if (!key) return false;
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result;
        if (!record) {
          resolve(false);
          return;
        }
        record.followUps = Array.isArray(followUps)
          ? followUps
              .filter((h) => (h?.role === "user" || h?.role === "assistant") && h?.content)
              .slice(-24)
              .map((h) => ({ role: h.role, content: String(h.content).slice(0, 4000) }))
          : [];
        record.lastAccessed = Date.now();
        store.put(record);
      };
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function deleteCachedAnalysis(key) {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    return true;
  } catch {
    return false;
  }
}

export async function getCacheStats() {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).count();
      req.onsuccess = () => resolve({ count: req.result || 0 });
      req.onerror = () => resolve({ count: 0 });
    });
  } catch {
    return { count: 0 };
  }
}

export async function clearAllCache() {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    return true;
  } catch {
    return false;
  }
}
