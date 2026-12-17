// 今日会话持久化（IndexedDB）。不可用时降级为内存保存并给出“刷新会丢失”提示（功能.md §8.8 / §10.3）。
// 零依赖；indexedDB 工厂可注入，测试用内存假实现代替真实浏览器。

export const SESSION_DB_NAME = "focus-card";
export const SESSION_DB_VERSION = 1;
export const SESSION_STORE_NAME = "sessions";
export const SESSION_KEY = "today";
export const SESSION_SCHEMA_VERSION = 3;
export const SESSION_DEGRADED_NOTICE = "本地存储不可用，已改为内存保存，刷新会丢失记录。";

const CARD_STATUSES = ["pending", "active", "completed", "skipped"];
const PLAN_OUTCOMES = ["complete", "partial", "abundant"];

function clonePlain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function normalizeCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function normalizeCard(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  if (typeof raw.id !== "string" || !raw.id) {
    return null;
  }
  if (typeof raw.microTask !== "string" || !raw.microTask.trim()) {
    return null;
  }
  const durationMin = Number(raw.durationMin);
  return {
    ...raw,
    sourceTask: typeof raw.sourceTask === "string" ? raw.sourceTask : "",
    microTask: raw.microTask,
    materials: Array.isArray(raw.materials) ? raw.materials.map((item) => String(item ?? "")) : [],
    durationMin: Number.isFinite(durationMin) && durationMin > 0 ? durationMin : 10,
    doneCriteria: typeof raw.doneCriteria === "string" ? raw.doneCriteria : "",
    hint: typeof raw.hint === "string" ? raw.hint : "",
    // v1.1（D-042）：允许保存 AI 生成卡标识；旧记录缺失时按 false 读取
    aiGenerated: raw.aiGenerated === true,
    status: CARD_STATUSES.includes(raw.status) ? raw.status : "pending",
    startedAt: typeof raw.startedAt === "string" ? raw.startedAt : null,
    completedAt: typeof raw.completedAt === "string" ? raw.completedAt : null
  };
}

// v1.2（需求 2）：AI 拆解附带的限时规划结果（outcome / closingMessage / 总时长 / 剩余可自由分配时间）。
// 只保存结构完整的计划；旧会话缺失时返回 null，由 store 恢复出兼容的默认计划。
function normalizePlan(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  if (!PLAN_OUTCOMES.includes(raw.outcome)) {
    return null;
  }
  const closingMessage = typeof raw.closingMessage === "string" ? raw.closingMessage.trim() : "";
  if (!closingMessage) {
    return null;
  }
  const totalMinutes = Number(raw.totalMinutes);
  const availableMinutes = Number(raw.availableMinutes);
  const freeMinutes = Number(raw.freeMinutes);
  if (
    !Number.isFinite(totalMinutes) || totalMinutes < 0
    || !Number.isFinite(availableMinutes) || availableMinutes <= 0
    || !Number.isFinite(freeMinutes) || freeMinutes < 0
  ) {
    return null;
  }
  return {
    brief:raw.brief || "", receipt:raw.receipt || null,
    outcome: raw.outcome,
    closingMessage,
    totalMinutes: Math.round(totalMinutes),
    availableMinutes: Math.round(availableMinutes),
    freeMinutes: Math.round(freeMinutes)
  };
}

// 用户原始输入的任务文本（v1.2）：用于“返回修改任务”时回填文本域与再次拆解。
function normalizeInputTasks(raw) {
  return Array.isArray(raw)
    ? raw.map((item) => String(item ?? "").trim()).filter(Boolean).slice(0, 20)
    : [];
}

// 只有“已保存复盘”才落盘（D-046）；未保存或字段不完整的复盘一律丢弃。
function normalizeAiReview(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
  const tomorrowFirstStep = typeof raw.tomorrowFirstStep === "string" ? raw.tomorrowFirstStep.trim() : "";
  if (!summary || !tomorrowFirstStep) {
    return null;
  }
  if (typeof raw.savedAt !== "string" || !raw.savedAt) {
    return null;
  }
  return {
    summary,
    tomorrowFirstStep,
    generatedAt: typeof raw.generatedAt === "string" ? raw.generatedAt : raw.savedAt,
    savedAt: raw.savedAt
  };
}

export function buildSessionRecord(state, now = new Date().toISOString()) {
  return {
    key: SESSION_KEY,
    schemaVersion: SESSION_SCHEMA_VERSION,
    todayQueue: clonePlain(Array.isArray(state.todayQueue) ? state.todayQueue : []),
    backlog: clonePlain(Array.isArray(state.backlog) ? state.backlog : []),
    currentIndex: normalizeCount(state.currentIndex),
    completedCount: normalizeCount(state.completedCount),
    skippedCount: normalizeCount(state.skippedCount),
    interruptions: clonePlain(Array.isArray(state.interruptions) ? state.interruptions : []),
    plan: clonePlain(normalizePlan(state.plan)),
    inputTasks: normalizeInputTasks(state.inputTasks),
    aiReview: clonePlain(normalizeAiReview(state.aiReview)),
    updatedAt: now
  };
}

export function normalizeSessionRecord(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  if (!Array.isArray(raw.todayQueue) || !Array.isArray(raw.backlog)) {
    return null;
  }
  const todayQueue = raw.todayQueue.map(normalizeCard).filter(Boolean);
  const backlog = raw.backlog.map(normalizeCard).filter(Boolean);
  const currentIndex = Math.min(normalizeCount(raw.currentIndex), todayQueue.length);
  const interruptions = Array.isArray(raw.interruptions)
    ? raw.interruptions
      .filter((item) => item && typeof item === "object" && typeof item.at === "string")
      .map((item) => ({ ...item, cardId: typeof item.cardId === "string" ? item.cardId : "" }))
    : [];

  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    todayQueue,
    backlog,
    currentIndex,
    completedCount: normalizeCount(raw.completedCount),
    skippedCount: normalizeCount(raw.skippedCount),
    interruptions,
    plan: normalizePlan(raw.plan),
    inputTasks: normalizeInputTasks(raw.inputTasks),
    aiReview: normalizeAiReview(raw.aiReview)
  };
}

export function hasSessionContent(state) {
  if (!state || typeof state !== "object") {
    return false;
  }
  const queue = Array.isArray(state.todayQueue) ? state.todayQueue.length : 0;
  const backlog = Array.isArray(state.backlog) ? state.backlog.length : 0;
  const interruptions = Array.isArray(state.interruptions) ? state.interruptions.length : 0;
  return queue > 0
    || backlog > 0
    || normalizeCount(state.completedCount) > 0
    || normalizeCount(state.skippedCount) > 0
    || interruptions > 0;
}

function resolveIndexedDB(explicit) {
  if (explicit !== undefined) {
    return explicit;
  }
  try {
    if (typeof globalThis !== "undefined" && "indexedDB" in globalThis) {
      return globalThis.indexedDB;
    }
  } catch (error) {
    return null;
  }
  return null;
}

export function createSessionStore({
  indexedDB: explicitIDB,
  dbName = SESSION_DB_NAME,
  storeName = SESSION_STORE_NAME,
  key = SESSION_KEY
} = {}) {
  let factory = resolveIndexedDB(explicitIDB);
  let degraded = false;
  let dbPromise = null;
  const memory = new Map();

  if (!factory || typeof factory.open !== "function") {
    degraded = true;
    factory = null;
  }

  function degrade() {
    degraded = true;
  }

  function openDatabase() {
    if (degraded || !factory) {
      return Promise.reject(new Error("indexedDB 不可用"));
    }
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        let request;
        try {
          request = factory.open(dbName, SESSION_DB_VERSION);
        } catch (error) {
          reject(error);
          return;
        }
        if (!request || typeof request !== "object") {
          reject(new Error("indexedDB 打开失败"));
          return;
        }
        request.onupgradeneeded = () => {
          try {
            const db = request.result;
            const names = db.objectStoreNames;
            const exists = names && typeof names.contains === "function"
              ? names.contains(storeName)
              : false;
            if (!exists) {
              db.createObjectStore(storeName, { keyPath: "key" });
            }
          } catch (error) {
            // 升级失败由 onerror 通道继续上报
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("indexedDB 打开失败"));
        request.onblocked = () => reject(new Error("indexedDB 被阻塞"));
      });
      dbPromise.catch(() => {
        dbPromise = null;
      });
    }
    return dbPromise;
  }

  async function run(mode, operation) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(storeName, mode);
      } catch (error) {
        reject(error);
        return;
      }
      const store = tx.objectStore(storeName);
      let request;
      try {
        request = operation(store);
      } catch (error) {
        reject(error);
        return;
      }
      let result;
      if (request && typeof request === "object") {
        request.onsuccess = () => {
          result = request.result;
        };
        request.onerror = () => {
          // 由事务 onerror/onabort 统一拒绝
        };
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? request?.error ?? new Error("indexedDB 事务失败"));
      tx.onabort = () => reject(tx.error ?? new Error("indexedDB 事务中止"));
    });
  }

  function memorySession() {
    return normalizeSessionRecord(memory.get(key) ?? null);
  }

  async function loadSession() {
    if (degraded) {
      return { session: memorySession(), degraded: true };
    }
    try {
      const raw = await run("readonly", (store) => store.get(key));
      const session = normalizeSessionRecord(raw);
      if (session) {
        memory.set(key, clonePlain({ ...session, key }));
      }
      return { session, degraded: false };
    } catch (error) {
      degrade();
      return { session: memorySession(), degraded: true };
    }
  }

  async function saveSession(session) {
    const normalized = normalizeSessionRecord(session);
    if (!normalized) {
      return { ok: false, degraded };
    }
    const record = {
      key,
      schemaVersion: normalized.schemaVersion,
      todayQueue: normalized.todayQueue,
      backlog: normalized.backlog,
      currentIndex: normalized.currentIndex,
      completedCount: normalized.completedCount,
      skippedCount: normalized.skippedCount,
      interruptions: normalized.interruptions,
      plan: normalized.plan,
      inputTasks: normalized.inputTasks,
      aiReview: normalized.aiReview,
      updatedAt: new Date().toISOString()
    };
    memory.set(key, clonePlain(record));
    if (degraded) {
      return { ok: true, degraded: true };
    }
    try {
      await run("readwrite", (store) => store.put(record));
      return { ok: true, degraded: false };
    } catch (error) {
      degrade();
      return { ok: true, degraded: true };
    }
  }

  async function deleteSession() {
    memory.delete(key);
    if (degraded) {
      return { ok: true, degraded: true };
    }
    try {
      await run("readwrite", (store) => store.delete(key));
      return { ok: true, degraded: false };
    } catch (error) {
      degrade();
      return { ok: true, degraded: true };
    }
  }

  return {
    dbName,
    storeName,
    key,
    loadSession,
    saveSession,
    deleteSession,
    isDegraded: () => degraded,
    getNotice: () => (degraded ? SESSION_DEGRADED_NOTICE : ""),
    // 供调试与测试检查内存降级副本（不暴露给 UI）
    peekMemory: () => clonePlain(memory.get(key) ?? null)
  };
}

export default createSessionStore;
