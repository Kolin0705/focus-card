import {themeFor} from "./lib/themes.js";
import { createStore, FONT_SIZES } from "./state/store.js";
import { el } from "./ui/dom.js";
import { createInputPage } from "./ui/inputPage.js";
import { createTimelinePage } from "./ui/timelinePage.js";
import { createFocusPage } from "./ui/focusPage.js";
import { createSummaryPage } from "./ui/summaryPage.js";
import { createSettingsPage } from "./ui/settingsPage.js";
import { getFocusable, trapTabKey } from "./ui/keyboard.js";
import { createPageMotion, startElapsed, finishProgress } from "./ui/motion.js";
import { buildPreviewDialog } from "./ui/aiPanel.js";
import { createAiClient, aiMessageFor } from "./ai/client.js";
import { createAiKeyStore } from "./ai/keyStore.js";
import {
  createSettingsStorage,
  STORAGE_DEGRADED_NOTICE
} from "./storage/settings.js";
import {
  createSessionStore,
  buildSessionRecord,
  hasSessionContent
} from "./storage/db.js";

// 应用装配（T3 / T4 / T6；v1.2）：页面路由（输入 / 时间轴 / 焦点 / 收尾 / 设置）+ 持久化订阅
// + 外观设置 + 读屏播报（aria-live）+ 对话框焦点管理 + AI 发送前预览闸门（统一由本文件弹出并等待确认）。
// store 是唯一内存事实源；AI 客户端只调用同源 /api/*，不包含任何密钥（自定义密钥由本机 keyStore 在正式发送时放进请求头）。

const FONT_LABELS = Object.freeze({ small: "小", medium: "中", large: "大" });

function sessionFingerprint(state) {
  return JSON.stringify({
    todayQueue: state.todayQueue,
    backlog: state.backlog,
    currentIndex: state.currentIndex,
    completedCount: state.completedCount,
    skippedCount: state.skippedCount,
    interruptions: state.interruptions,
    plan: state.plan,
    inputTasks: state.inputTasks,
    aiReview: state.aiReview
  });
}

function settingsFingerprint(settings) {
  return [
    settings.theme,
    settings.fontSize,
    settings.highContrast,
    settings.availableMinutes,
    settings.energyLevel,
    settings.language,
    settings.sanitize
  ].join("|");
}

function cardContentChanged(before, after) {
  if (!before || !after) {
    return false;
  }
  return before.microTask !== after.microTask
    || before.durationMin !== after.durationMin
    || before.doneCriteria !== after.doneCriteria
    || before.hint !== after.hint
    || JSON.stringify(before.materials ?? []) !== JSON.stringify(after.materials ?? []);
}

function findCardById(queue, id) {
  if (!Array.isArray(queue) || !id) {
    return null;
  }
  for (const card of queue) {
    if (card && card.id === id) {
      return card;
    }
  }
  return null;
}

// 根据前后两个只读快照推导一条简短的读屏播报（T4 aria-live）。
// 纯函数，不读写 DOM；没有可播报的变化时返回空字符串。
function planOutcomeOf(state) {
  const outcome = state?.plan?.outcome;
  return outcome === "complete" || outcome === "partial" || outcome === "abundant" ? outcome : "";
}

function queueMinutes(queue) {
  return (Array.isArray(queue) ? queue : []).reduce((sum, card) => {
    const value = Number(card?.durationMin);
    return sum + (Number.isFinite(value) && value > 0 ? value : 0);
  }, 0);
}

function availableOf(state) {
  const raw = Number(state?.plan?.availableMinutes ?? state?.settings?.availableMinutes);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
}

function queueOverrun(state) {
  return Math.max(0, queueMinutes(state?.todayQueue) - availableOf(state));
}

// 队列走完时的播报（v1.2 需求 2）：完成任务 / 时间充裕时补充庆祝与可自由分配时间；partial 只说明推进到这里。
function endedAnnouncement(state, prefix) {
  const outcome = planOutcomeOf(state);
  const completed = Number(state.completedCount) || 0;
  if (outcome === "complete" || outcome === "abundant") {
    if (completed <= 0) {
      return `${prefix}，今日队列已走完。`;
    }
    if (outcome === "abundant") {
      const free = Math.max(0, availableOf(state) - queueMinutes(state.todayQueue));
      return free > 0
        ? `${prefix}，恭喜完成任务！还剩 ${free} 分钟可以自由分配。`
        : `${prefix}，恭喜完成任务！`;
    }
    return `${prefix}，恭喜完成任务！`;
  }
  if (outcome === "partial") {
    return completed > 0
      ? `${prefix}，今天先推进到这里，剩下的下次继续。`
      : `${prefix}，今日队列已走完。`;
  }
  return `${prefix}，今日队列已走完。`;
}

export function describeAnnouncement(prev, next) {
  if (!prev || !next || prev === next) {
    return "";
  }
  const prevSettings = prev.settings ?? {};
  const nextSettings = next.settings ?? {};
  const prevQueue = Array.isArray(prev.todayQueue) ? prev.todayQueue : [];
  const nextQueue = Array.isArray(next.todayQueue) ? next.todayQueue : [];

  // 1. 设置页内：字号 / 高对比度 / 脱敏切换（AI 密钥保存与重置由设置页单独播报）
  if (prev.route === "settings" && next.route === "settings") {
    if (prevSettings.theme !== nextSettings.theme) return "已选择" + themeFor(nextSettings.theme)[1];
    if (prevSettings.fontSize !== nextSettings.fontSize) {
      return `字号已切换为${FONT_LABELS[nextSettings.fontSize] ?? "中"}号`;
    }
    if (prevSettings.highContrast !== nextSettings.highContrast) {
      return nextSettings.highContrast ? "已开启高对比度" : "已关闭高对比度";
    }
    if (prevSettings.sanitize !== nextSettings.sanitize) {
      return nextSettings.sanitize ? "已开启发送前脱敏。" : "已关闭发送前脱敏。";
    }
    return "";
  }

  // 2. 路由切换
  if (prev.route !== next.route) {
    if (next.route === "settings") {
      return "已打开设置页。";
    }
    if (prev.route === "settings") {
      if (next.route === "focus") {
        return "已返回今日焦点。";
      }
      return next.route === "timeline" ? "已返回时间轴总览。" : "已返回输入页。";
    }
    if (next.route === "focus" && prev.route === "timeline") {
      const first = nextQueue[next.currentIndex] ?? nextQueue[0] ?? null;
      const fresh = next.currentIndex === 0
        && (Number(next.completedCount) || 0) === 0
        && first?.status === "pending";
      if (fresh) {
        return first ? `开始执行第一步：${first.microTask}` : "开始执行。";
      }
      return first ? `已返回当前卡：${first.microTask}` : "已返回当前卡。";
    }
    if (next.route === "timeline" && prev.route === "focus") {
      return next.overview ? "已打开任务总览。" : "已查看时间轴总览。";
    }
  }

  // 2.5 AI 结果 / 不可用提示变更（D-043；v1.2 AI 不可用时明确播报）
  if (next.aiNotice && next.aiNotice !== (prev.aiNotice ?? "")) {
    return next.aiNotice;
  }

  // 3. 清空本地数据：会话清空且设置回到默认（仅 clearAllData 会同时发生）
  const settingsReset = prevSettings.theme !== nextSettings.theme || prevSettings.fontSize !== nextSettings.fontSize
    || prevSettings.highContrast !== nextSettings.highContrast
    || prevSettings.availableMinutes !== nextSettings.availableMinutes
    || prevSettings.energyLevel !== nextSettings.energyLevel;
  if (settingsReset && prevQueue.length > 0 && nextQueue.length === 0) {
    return "本地数据已清空，已恢复默认设置。";
  }

  // 4. 生成时间轴（AI 拆解成功，输入页 → 时间轴）
  if (next.lastGeneratedAt && next.lastGeneratedAt !== prev.lastGeneratedAt && nextQueue.length > 0) {
    const total = queueMinutes(nextQueue);
    if (nextQueue[0]?.localNode) return next.notice;
    if (next.overview) return `已手动创建 ${nextQueue.length} 项任务，预计 ${total} 分钟。`;
    return `AI 拆解完成，已生成时间轴共 ${nextQueue.length} 步，总时长 ${total} 分钟。请先看时间轴总览，再开始执行。`;
  }

  // 4.5 时间轴编辑（增 / 删 / 移动 / 改时长；超出可用时间时提示标红）
  if (
    prev.route === "timeline"
    && next.route === "timeline"
    && next.lastGeneratedAt === prev.lastGeneratedAt
  ) {
    if (nextQueue.length > prevQueue.length) {
      const added = nextQueue[nextQueue.length - 1];
      return `已添加一步：${added?.microTask ?? ""}，现在共 ${nextQueue.length} 步，总时长 ${queueMinutes(nextQueue)} 分钟。`;
    }
    if (nextQueue.length < prevQueue.length) {
      const overrun = queueOverrun(next);
      return overrun > 0
        ? `已删除一步，还剩 ${nextQueue.length} 步，总时长 ${queueMinutes(nextQueue)} 分钟，仍超出可用时间 ${overrun} 分钟。`
        : `已删除一步，还剩 ${nextQueue.length} 步，总时长 ${queueMinutes(nextQueue)} 分钟。`;
    }
    const prevIds = prevQueue.map((card) => card?.id).join(",");
    const nextIds = nextQueue.map((card) => card?.id).join(",");
    if (prevIds !== nextIds) {
      const firstDiff = nextQueue.findIndex((card, index) => prevQueue[index]?.id !== card?.id);
      const moved = nextQueue[Math.max(0, firstDiff)];
      return `已调整步骤顺序：第 ${Math.max(0, firstDiff) + 1} 步现在是 ${moved?.microTask ?? ""}。`;
    }
    const changedIndex = nextQueue.findIndex((card, index) => {
      const before = prevQueue[index];
      return Boolean(before && card) && (
        before.microTask !== card.microTask
        || before.durationMin !== card.durationMin
        || before.doneCriteria !== card.doneCriteria
        || before.hint !== card.hint
        || JSON.stringify(before.materials ?? []) !== JSON.stringify(card.materials ?? [])
      );
    });
    if (changedIndex >= 0) {
      const card = nextQueue[changedIndex];
      const overrun = queueOverrun(next);
      const overrunText = overrun > 0
        ? `总时长超出可用时间 ${overrun} 分钟，超出部分已标红。`
        : `总时长 ${queueMinutes(nextQueue)} 分钟，没有超出可用时间。`;
      return `已更新第 ${changedIndex + 1} 步：${card.microTask}，时长 ${card.durationMin} 分钟。${overrunText}`;
    }
  }

  // 5. 队列被清空并回到输入页（再来一轮 / 删除今日记录 / 返回修改任务）
  if (prevQueue.length > 0 && nextQueue.length === 0 && next.route === "input") {
    if (next.draftTasks) {
      if (prev.route === "timeline") {
        return "已返回输入页，任务已填回输入框，可修改后重新让 AI 拆解。";
      }
      return "已开始新一轮，未排进今日队列的任务已填回输入页。";
    }
    return "已返回输入页，今日记录已清空。";
  }

  // 6. 只读查看上一张
  if (!prev.viewingPrev && next.viewingPrev) {
    return "正在只读查看上一张，修改不会生效。";
  }
  if (prev.viewingPrev && !next.viewingPrev) {
    return "已回到当前卡。";
  }

  // 7. 打断与回到当前卡
  if (!prev.interrupted && next.interrupted) {
    return "已记录这次打断，回到当前卡继续。";
  }
  if (prev.interrupted && !next.interrupted) {
    return "已回到当前卡。";
  }

  // 8. “卡住了”面板打开 / AI 提示状态变化（v1.2：失败时明确提示 AI 暂不可用）
  if (!prev.stuck && next.stuck) {
    if (next.stuck.loading) {
      return "AI 正在想更小的开始动作。";
    }
    if (next.stuck.failed) {
      return next.stuck.notice || "AI 暂不可用，请稍后重试或到设置页重置 AI 密钥。";
    }
    const count = Array.isArray(next.stuck.hints) ? next.stuck.hints.length : 0;
    return `这里有 ${count} 个更小的开始动作，选一条替换当前卡。`;
  }
  if (
    prev.stuck
    && next.stuck
    && (prev.stuck.loading !== next.stuck.loading
      || prev.stuck.failed !== next.stuck.failed
      || prev.stuck.notice !== next.stuck.notice
      || prev.stuck.hints !== next.stuck.hints)
  ) {
    if (next.stuck.loading) {
      return "AI 正在想更小的开始动作。";
    }
    if (next.stuck.failed) {
      return next.stuck.notice || "AI 暂不可用，请稍后重试或到设置页重置 AI 密钥。";
    }
    const count = Array.isArray(next.stuck.hints) ? next.stuck.hints.length : 0;
    if (count > 0) {
      return `AI 给出了 ${count} 个更小的动作。`;
    }
  }

  // 8.5 AI 收尾复盘生成 / 保存
  if (!prev.aiReview && next.aiReview) {
    return "AI 复盘已生成，可保存复盘。";
  }
  if (prev.aiReview && next.aiReview && !prev.aiReview.savedAt && next.aiReview.savedAt) {
    return "复盘已保存到本地。";
  }

  // 9. 当前卡状态 / 内容变化
  const beforeCard = prevQueue[prev.currentIndex] ?? null;
  const afterCard = beforeCard ? findCardById(nextQueue, beforeCard.id) : null;
  if (beforeCard && afterCard) {
    if (beforeCard.status === "pending" && afterCard.status === "active") {
      return `已开始这一张：${afterCard.microTask}`;
    }
    if (beforeCard.status === "active" && afterCard.status === "completed") {
      if (next.currentIndex >= nextQueue.length) {
        return endedAnnouncement(next, "已完成这一张");
      }
      return `已完成这一张，进入今日第 ${next.currentIndex + 1} 张。`;
    }
    if (beforeCard.status !== "skipped" && afterCard.status === "skipped") {
      if (next.currentIndex >= nextQueue.length) {
        return "已跳过这一张，今日队列已走完。";
      }
      return `已跳过这一张，进入今日第 ${next.currentIndex + 1} 张。`;
    }
    if (!beforeCard.hintUsed && afterCard.hintUsed) {
      return `已换成更小的开始动作：${afterCard.microTask}`;
    }
    if (beforeCard.hintUsed && !afterCard.hintUsed) {
      return "已恢复原来的微任务。";
    }
    if (
      prev.currentIndex === next.currentIndex
      && beforeCard.status === afterCard.status
      && cardContentChanged(beforeCard, afterCard)
    ) {
      return "已保存对这张卡的修改。";
    }
  }

  if (next.currentIndex !== prev.currentIndex) {
    if (next.currentIndex >= nextQueue.length) {
      return "今日队列已走完。";
    }
    return `进入今日第 ${next.currentIndex + 1} 张。`;
  }

  return "";
}

export function applyAppearance(doc, settings) {
  const body = doc && doc.body;
  if (!body || !body.classList) {
    return;
  }
  const [theme,,ground] = themeFor(settings?.theme);
  body.setAttribute?.("data-theme", theme);
  doc.querySelector?.('meta[name="theme-color"]')?.setAttribute("content",settings?.highContrast?"#ffffff":ground);
  const fontSize = FONT_SIZES.includes(settings?.fontSize) ? settings.fontSize : "medium";
  for (const name of ["font-size-small", "font-size-medium", "font-size-large"]) {
    if (name !== `font-size-${fontSize}`) {
      body.classList.remove(name);
    }
  }
  body.classList.add(`font-size-${fontSize}`);
  if (typeof body.classList.toggle === "function") {
    body.classList.toggle("high-contrast", Boolean(settings?.highContrast));
  } else if (settings?.highContrast) {
    body.classList.add("high-contrast");
  } else {
    body.classList.remove("high-contrast");
  }
}

export function createApp({
  doc = document,
  root = null,
  main = null,
  store: providedStore = null,
  sessionStore: providedSessionStore = null,
  settingsStorage: providedSettingsStorage = null,
  aiClient: providedAiClient = null,
  aiKeyStore: providedAiKeyStore = null,
  sessionId = "",
  restoreSession = true,
  initialState = null,
  onQueueEnd = null
} = {}) {
  const settingsStorage = providedSettingsStorage ?? createSettingsStorage();
  const sessionStore = providedSessionStore ?? createSessionStore();
  const aiKeyStore = providedAiKeyStore ?? createAiKeyStore();
  const aiClient = providedAiClient ?? createAiClient({
    sessionId,
    getApiKey: () => aiKeyStore.load()
  });

  let loadedSettings = null;
  if (!providedStore && settingsStorage && typeof settingsStorage.load === "function") {
    try {
      loadedSettings = settingsStorage.load();
    } catch (error) {
      loadedSettings = null;
    }
  }

  const store = providedStore ?? createStore({
    initialState: loadedSettings ? { settings: loadedSettings } : (initialState ?? {}),
    onQueueEnd: typeof onQueueEnd === "function" ? onQueueEnd : undefined
  });

  let degraded = Boolean(
    (settingsStorage && typeof settingsStorage.isDegraded === "function" && settingsStorage.isDegraded())
    || (sessionStore && typeof sessionStore.isDegraded === "function" && sessionStore.isDegraded())
  );
  let lastSessionFp = sessionFingerprint(store.getState());
  let lastSettingsFp = settingsFingerprint(store.getState().settings);
  let lastAnnouncedState = store.getState();
  let hydrating = false;
  let suppressSave = false;
  const pending = new Set();

  // ===== T4：读屏播报区（aria-live） =====
  function ensureLiveRegion() {
    if (!doc || typeof doc.querySelector !== "function" || typeof doc.createElement !== "function") {
      return null;
    }
    let region = doc.querySelector('[data-role="live-region"]');
    if (!region && doc.body) {
      region = doc.createElement("div");
      region.setAttribute("id", "live-region");
      region.setAttribute("class", "sr-only");
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-atomic", "true");
      region.setAttribute("data-role", "live-region");
      doc.body.appendChild(region);
    }
    return region;
  }

  function announce(message) {
    if (typeof message !== "string" || !message.trim()) {
      return;
    }
    const region = ensureLiveRegion();
    if (!region) {
      return;
    }
    // 同一句话连续出现时用零宽空格交替，确保读屏软件重新播报
    let suffix = "";
    let toggle = "0";
    if (region.textContent === message) {
      toggle = region.getAttribute("data-announce-toggle") === "1" ? "0" : "1";
      suffix = toggle === "1" ? "\u200b" : "";
    }
    region.setAttribute("data-announce-toggle", toggle);
    region.textContent = `${message}${suffix}`;
  }

  function track(promise) {
    const tracked = Promise.resolve(promise)
      .catch(() => {})
      .finally(() => {
        pending.delete(tracked);
      });
    pending.add(tracked);
    return tracked;
  }

  function applyDegraded(result) {
    if (result && result.degraded && !degraded) {
      degraded = true;
      return true;
    }
    return false;
  }

  function persistSession(state) {
    if (!sessionStore) {
      return;
    }
    const empty = !hasSessionContent(state);
    let operation;
    try {
      if (empty) {
        if (typeof sessionStore.deleteSession !== "function") {
          return;
        }
        operation = sessionStore.deleteSession();
      } else {
        operation = sessionStore.saveSession(buildSessionRecord(state));
      }
    } catch (error) {
      applyDegraded({ degraded: true });
      return;
    }
    track(Promise.resolve(operation).then((result) => {
      if (applyDegraded(result)) {
        renderNow(store.getState());
      }
    }).catch(() => {
      if (applyDegraded({ degraded: true })) {
        renderNow(store.getState());
      }
    }));
  }

  function persistSettings(state) {
    if (!settingsStorage || typeof settingsStorage.save !== "function") {
      return;
    }
    let result;
    try {
      result = settingsStorage.save(state.settings);
    } catch (error) {
      result = { degraded: true };
    }
    applyDegraded(result);
  }

  function clearLocalData() {
    suppressSave = true;
    const operations = [];
    if (sessionStore && typeof sessionStore.deleteSession === "function") {
      operations.push(
        Promise.resolve()
          .then(() => sessionStore.deleteSession())
          .catch(() => ({ degraded: true }))
      );
    }
    if (settingsStorage && typeof settingsStorage.clear === "function") {
      operations.push(
        Promise.resolve()
          .then(() => settingsStorage.clear())
          .catch(() => ({ degraded: true }))
      );
    }
    // 清空本地数据时一并清除本机保存的 AI 密钥（属于本机数据）
    if (aiKeyStore && typeof aiKeyStore.clear === "function") {
      operations.push(
        Promise.resolve()
          .then(() => {
            const result = aiKeyStore.clear();
            return result && typeof result === "object" ? result : { ok: true, degraded: false };
          })
          .catch(() => ({ degraded: true }))
      );
    }
    const clearing = Promise.all(operations).then((results) => {
      try {
        store.clearAllData();
        lastSessionFp = sessionFingerprint(store.getState());
        lastSettingsFp = settingsFingerprint(store.getState().settings);
        let nextDegraded = false;
        for (const result of results) {
          if (result && result.degraded) {
            nextDegraded = true;
          }
        }
        if (nextDegraded) {
          degraded = true;
        }
      } finally {
        suppressSave = false;
      }
      renderNow(store.getState());
    }).catch(() => {
      try {
        store.clearAllData();
        lastSessionFp = sessionFingerprint(store.getState());
        lastSettingsFp = settingsFingerprint(store.getState().settings);
      } finally {
        suppressSave = false;
      }
      renderNow(store.getState());
    });
    track(clearing);
    return clearing;
  }

  // ===== T6：AI 发送前预览闸门（D-043） =====
  // 所有 AI 能力都通过 requestAi()：先 previewOnly 预演 → 弹预览层 → 用户确认才带 consent:true 发送。
  // 取消只关闭预览层，不发送正式请求；Esc 取消；预览阶段 Tab 焦点陷阱。
  const animatePage = createPageMotion(doc);
  let aiFlow = null;
  let aiDialogEl = null;
  let aiReturnAction = null;

  function finishAi(result) {
    const flow = aiFlow;
    flow?.stopTimer?.();
    aiFlow = null;
    aiDialogEl = null;
    if (flow && typeof flow.resolve === "function") {
      flow.resolve(result);
    }
    return flow;
  }

  function closeAiFlowReturnFocus() {
    if (aiFlow && aiFlow.returnAction) {
      aiReturnAction = aiFlow.returnAction;
    }
  }

  function cancelAiSend() {
    if (!aiFlow || aiFlow.stage === "sending") {
      return;
    }
    closeAiFlowReturnFocus();
    finishAi({ ok: false, cancelled: true, status: "cancelled" });
    announce("已取消发送，未调用 AI。");
    renderNow(store.getState());
  }

  async function confirmAiSend() {
    if (!aiFlow || aiFlow.stage !== "preview") {
      return;
    }
    const flow = aiFlow;
    flow.stage = "sending";
    renderNow(store.getState());
    announce("正在等待 AI 回复。");
    flow.stopTimer = startElapsed(() => aiFlow === flow ? aiDialogEl : null);
    let result;
    try {
      result = await aiClient.send(flow.capability, flow.payload);
    } catch {
      result = {ok:false, code:"network_error", message:aiMessageFor("network_error")};
    } finally {
      flow.stopTimer();
      flow.stopTimer = null;
    }
    if (aiFlow !== flow) return;
    if (result?.ok && result.data) {
      try { await finishProgress(aiDialogEl); } catch { /* 动效不可用时仍交付结果 */ }
    }
    if (aiFlow !== flow) return;
    closeAiFlowReturnFocus();
    finishAi(result);
    renderNow(store.getState());
  }

  function requestAi(capability, payload = {}, { title = "" } = {}) {
    if (typeof aiClient.preview !== "function" || typeof aiClient.send !== "function") {
      return Promise.resolve({
        ok: false,
        fallback: true,
        code: "network_error",
        message: aiMessageFor("network_error")
      });
    }
    if (aiFlow) {
      closeAiFlowReturnFocus();
      finishAi({ ok: false, cancelled: true, status: "cancelled" });
    }
    const active = doc ? doc.activeElement : null;
    const activeAction = active && typeof active.getAttribute === "function"
      ? active.getAttribute("data-action")
      : null;
    return new Promise((resolve) => {
      const flow = {
        capability,
        title,
        payload,
        stage: "loading",
        previewText: "",
        redactions: [],
        returnAction: activeAction && activeAction !== "confirm-ai-send" && activeAction !== "cancel-ai-send"
          ? activeAction
          : null,
        resolve
      };
      aiFlow = flow;
      renderNow(store.getState());
      announce("正在准备发送前预览。");
      Promise.resolve(aiClient.preview(capability, payload)).then((result) => {
        if (aiFlow !== flow) {
          return;
        }
        if (result && result.ok && result.preview && typeof result.preview.previewText === "string") {
          flow.stage = "preview";
          flow.previewText = result.preview.previewText;
          flow.summary = result.preview.summary;
          flow.model = result.preview.model;
          flow.redactions = Array.isArray(result.preview.redactions) ? result.preview.redactions : [];
          renderNow(store.getState());
          announce("发送前预览已打开，请确认是否发送；按 Esc 取消。");
          return;
        }
        closeAiFlowReturnFocus();
        finishAi({
          ok: false,
          fallback: true,
          stage: "preview",
          code: result?.code || "preview_failed",
          message: result?.message || aiMessageFor(result?.code || "preview_failed")
        });
        renderNow(store.getState());
      });
    });
  }

  function stopEvent(event) {
    if (typeof event.stopImmediatePropagation === "function") {
      event.stopImmediatePropagation();
    } else if (typeof event.stopPropagation === "function") {
      event.stopPropagation();
    }
    if (typeof event.preventDefault === "function") {
      event.preventDefault();
    }
  }

  function handleAiKeydown(event) {
    if (!event || !aiFlow) {
      return;
    }
    if (event.key === "Tab" && aiDialogEl) {
      // 预览层打开时键盘只属于预览层：不让底层页面 / 面板的键盘处理同时生效
      stopEvent(event);
      trapTabKey(event, aiDialogEl, doc);
      return;
    }
    if (event.key === "Escape" && aiFlow.stage !== "sending") {
      // 先截住 Esc：只取消预览层，不触发底层对话框（如“卡住了”面板）的关闭逻辑
      stopEvent(event);
      cancelAiSend();
    }
  }

  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", handleAiKeydown);
  }

  const focusPage = createFocusPage({
    store,
    doc,
    onChange: () => renderNow(store.getState()),
    announce,
    requestAi
  });
  const inputPage = createInputPage({
    store,
    doc,
    requestAi,
    onChange: () => renderNow(store.getState()),
    announce
  });
  const timelinePage = createTimelinePage({
    requestAi,
    store,
    doc,
    onChange: () => renderNow(store.getState()),
    announce
  });
  const summaryPage = createSummaryPage({
    store,
    doc,
    requestAi,
    onChange: () => renderNow(store.getState()),
    announce
  });
  const settingsPage = createSettingsPage({
    requestAi,
    store,
    doc,
    onChange: () => renderNow(store.getState()),
    onClearAll: clearLocalData,
    announce,
    aiKeyStore
  });

  function pickPage(state) {
    if (state.route === "settings") {
      return settingsPage.render(state);
    }
    if (state.route === "timeline") {
      return timelinePage.render(state);
    }
    if (state.route === "focus") {
      const finished = state.todayQueue.length > 0 && state.currentIndex >= state.todayQueue.length;
      return finished ? summaryPage.render(state) : focusPage.render(state);
    }
    return inputPage.render(state);
  }

  function renderNow(state = store.getState()) {
    if (state.route === "settings" && typeof focusPage.resetPanels === "function") {
      focusPage.resetPanels();
    }
    if (state.route !== "timeline" && state.route !== "settings") timelinePage.resetPanels();
    applyAppearance(doc, state.settings);
    if (!main) {
      if (root && root.dataset) {
        root.dataset.ready = "true";
      }
      return;
    }
    const active = doc ? doc.activeElement : null;
    const activeAction = active && typeof active.getAttribute === "function"
      ? active.getAttribute("data-action")
      : null;
    const focusReturn = typeof focusPage.consumeFocusReturn === "function"
      ? focusPage.consumeFocusReturn()
      : null;
    const settingsFocusReturn = typeof settingsPage.consumeFocusReturn === "function"
      ? settingsPage.consumeFocusReturn()
      : null;
    const returnAction = focusReturn || settingsFocusReturn || aiReturnAction;

    const banner = degraded
      ? el(doc, "p", {
        class: "notice notice--warn storage-notice",
        role: "status",
        "aria-live": "polite",
        "data-role": "storage-notice"
      }, STORAGE_DEGRADED_NOTICE)
      : null;
    const nav = state.route !== "settings"
      ? el(doc, "nav", { class: "app-nav", "aria-label": "页面导航" },
        state.route === "focus" && !state.viewingPrev
          ? el(doc, "button", { type: "button", class: "btn btn--soft btn--sm",
              "data-action": "overview", onClick: () => {
                focusPage.resetPanels();
                store.openTimeline(true);
              } }, "任务总览") : null,
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm app-nav__settings",
          "data-action": "open-settings",
          onClick: () => store.openSettings()
        }, "设置"))
      : null;
    let pageRoot = pickPage(state);
    let previewDialog = null;
    if (aiFlow) {
      previewDialog = buildPreviewDialog(doc, aiFlow, {
        onConfirm: confirmAiSend,
        onCancel: cancelAiSend
      });
      if (typeof pageRoot.appendChild === "function") {
        pageRoot.appendChild(previewDialog);
      }
    }
    aiDialogEl = previewDialog;
    const shell = el(doc, "div", { class: "app-main", "data-role": "app-main" },
      banner,
      nav,
      pageRoot
    );
    if (aiFlow) {
      for (const child of Array.from(pageRoot.children || [])) {
        if (child !== previewDialog) child.inert = true;
      }
      if (nav) nav.inert = true;
    }
    const axisScroll=main.querySelector(".axis-scroll")?.scrollLeft;
    main.replaceChildren(shell);
    const axis=main.querySelector(".axis-scroll");
    if (axis && axisScroll) axis.scrollLeft=axisScroll;
    animatePage(pageRoot,state,!!aiFlow);

    // 焦点落点：① 对话框打开时先聚焦对话框内的目标 ② 面板取消后回到触发按钮
    // ③ 重绘前聚焦的控件还在就回到它 ④ data-autofocus / 主按钮 / 标题
    let target = null;
    const dialog = previewDialog ?? pageRoot.querySelector?.('[role="dialog"], [role="alertdialog"]');
    if (dialog) {
      target = dialog.querySelector("[data-autofocus]");
      if (!target) {
        const focusables = getFocusable(dialog);
        target = focusables[0] ?? null;
      }
    }
    if (!target && returnAction) {
      target = main.querySelector(`[data-action="${returnAction}"]`);
      if (target && aiReturnAction && !focusReturn && !settingsFocusReturn) {
        aiReturnAction = null;
      }
    }
    if (!target && activeAction) {
      target = main.querySelector(`[data-action="${activeAction}"]`);
    }
    if (!target) {
      target = main.querySelector("[data-autofocus]")
        || main.querySelector('[data-action="primary"]')
        || main.querySelector("h1[tabindex]");
    }
    if (target && typeof target.focus === "function") {
      target.focus();
    }
    if (root && root.dataset) {
      root.dataset.ready = "true";
    }
  }

  function handleStateChange(state) {
    const previous = lastAnnouncedState;
    lastAnnouncedState = state;
    if (!hydrating && !suppressSave) {
      const sessionFp = sessionFingerprint(state);
      if (sessionFp !== lastSessionFp) {
        lastSessionFp = sessionFp;
        persistSession(state);
      }
      const settingsFp = settingsFingerprint(state.settings);
      if (settingsFp !== lastSettingsFp) {
        lastSettingsFp = settingsFp;
        persistSettings(state);
      }
    }
    if (!hydrating && !restoring) {
      announce(describeAnnouncement(previous, state));
    }
    renderNow(state);
  }

  let restoring = false;
  store.subscribe(handleStateChange);
  ensureLiveRegion();
  renderNow(store.getState());

  async function whenIdle() {
    while (pending.size > 0) {
      await Promise.all([...pending]);
    }
  }

  let ready;
  if (restoreSession && sessionStore && typeof sessionStore.loadSession === "function") {
    ready = (async () => {
      try {
        const result = await sessionStore.loadSession();
        applyDegraded(result);
        if (result && result.session) {
          hydrating = true;
          restoring = true;
          try {
            store.hydrate(result.session);
          } finally {
            hydrating = false;
            restoring = false;
          }
          lastSessionFp = sessionFingerprint(store.getState());
          lastAnnouncedState = store.getState();
        }
      } catch (error) {
        degraded = true;
      }
      renderNow(store.getState());
      await whenIdle();
    })();
  } else {
    ready = Promise.resolve();
  }

  return {
    store,
    pages: { inputPage, timelinePage, focusPage, summaryPage, settingsPage },
    sessionStore,
    settingsStorage,
    aiClient,
    aiKeyStore,
    requestAi,
    render: renderNow,
    whenIdle,
    clearLocalData,
    announce,
    isDegraded: () => degraded,
    ready
  };
}

export default createApp;
