import {themeFor} from "../lib/themes.js";
// 设置持久化（localStorage）。不可用时降级为内存保存并给出“刷新会丢失”提示（功能.md §8.8 / §10.3）。
// 零依赖。v1.2（D-052）：记录 schemaVersion=3，删除 v1.1 的 AI 总开关与 AI 队列规划实验开关
// （AI 拆解已是唯一路径、时间轴取代规划实验）；保留字号、高对比度、可用时长、精力状态与发送前脱敏。
// 键名沿用 focusCard.settings.v1，旧记录缺字段/多字段时按白名单归一化。

export const SETTINGS_STORAGE_KEY = "focusCard.settings.v1";
export const SETTINGS_SCHEMA_VERSION = 3;
export const STORAGE_DEGRADED_NOTICE = "本地存储不可用，已改为内存保存，刷新会丢失记录。";

const FONT_SIZES = ["small", "medium", "large"];
const ENERGY_LEVELS = ["low", "medium", "high"];

export const DEFAULT_PERSISTED_SETTINGS = Object.freeze({
  theme: "berry",
  fontSize: "medium",
  highContrast: false,
  availableMinutes: 10,
  energyLevel: "medium",
  language: "zh-CN",
  sanitize: true
});

export function normalizePersistedSettings(raw, base = DEFAULT_PERSISTED_SETTINGS) {
  const source = raw && typeof raw === "object" ? raw : {};
  const fallback = base ?? DEFAULT_PERSISTED_SETTINGS;

  const rawMinutes = source.availableMinutes ?? fallback.availableMinutes;
  const minutes = Number(rawMinutes);
  const availableMinutes = Number.isFinite(minutes) && minutes > 0
    ? Math.round(minutes)
    : fallback.availableMinutes;

  return {
    theme: themeFor(source.theme,fallback.theme)[0],
    fontSize: FONT_SIZES.includes(source.fontSize) ? source.fontSize : fallback.fontSize,
    highContrast: typeof source.highContrast === "boolean"
      ? source.highContrast
      : fallback.highContrast,
    availableMinutes,
    energyLevel: ENERGY_LEVELS.includes(source.energyLevel)
      ? source.energyLevel
      : fallback.energyLevel,
    language: "zh-CN",
    sanitize: typeof source.sanitize === "boolean" ? source.sanitize : fallback.sanitize
  };
}

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) {
    return explicitStorage;
  }
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage;
    }
  } catch (error) {
    return null;
  }
  return null;
}

function parseSettings(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    return normalizePersistedSettings(parsed);
  } catch (error) {
    return null;
  }
}

export function createSettingsStorage({ storage, key = SETTINGS_STORAGE_KEY } = {}) {
  let backing = null;
  let degraded = false;
  const memory = new Map();

  try {
    const candidate = resolveStorage(storage);
    if (
      candidate
      && typeof candidate.getItem === "function"
      && typeof candidate.setItem === "function"
      && typeof candidate.removeItem === "function"
    ) {
      backing = candidate;
    } else {
      degraded = true;
    }
  } catch (error) {
    degraded = true;
  }

  function degrade() {
    degraded = true;
    backing = null;
  }

  function load() {
    if (degraded || !backing) {
      return parseSettings(memory.get(key));
    }
    try {
      return parseSettings(backing.getItem(key));
    } catch (error) {
      degrade();
      return parseSettings(memory.get(key));
    }
  }

  function save(settings) {
    const record = {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      ...normalizePersistedSettings(settings),
      updatedAt: new Date().toISOString()
    };
    const serialized = JSON.stringify(record);
    memory.set(key, serialized);
    if (!degraded && backing) {
      try {
        backing.setItem(key, serialized);
      } catch (error) {
        degrade();
      }
    }
    return { ok: true, degraded, settings: normalizePersistedSettings(record) };
  }

  function clear() {
    memory.delete(key);
    if (!degraded && backing) {
      try {
        backing.removeItem(key);
      } catch (error) {
        degrade();
      }
    }
    return { ok: true, degraded };
  }

  return {
    key,
    load,
    save,
    clear,
    isDegraded: () => degraded,
    getNotice: () => (degraded ? STORAGE_DEGRADED_NOTICE : "")
  };
}

export default createSettingsStorage;
