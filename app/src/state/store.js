import {resizeSteps} from "../lib/timeline.js";
import {themeFor} from "../lib/themes.js";
import { buildCardsFromAi, buildPlanFromAi, extractAiCardPatch } from "../ai/cards.js";
import { TRUNCATED_INPUT_NOTICE } from "../lib/tasks.js";

// AI 与手动建卡共用时间轴。兼容旧的本地卡记录。

export const DEFAULT_SETTINGS = Object.freeze({
  availableMinutes: 10,
  energyLevel: "medium",
  language: "zh-CN",
  theme: "berry",
  fontSize: "medium",
  highContrast: false,
  sanitize: true
});

export const ROUTES = Object.freeze(["input", "timeline", "focus", "settings"]);
const ENERGY_LEVELS = ["low", "medium", "high"];
export const FONT_SIZES = Object.freeze(["small", "medium", "large"]);
const PLAN_OUTCOMES = ["complete", "partial", "abundant"];
const TIMELINE_MIN_DURATION = 1;
const TIMELINE_MAX_DURATION = 600;

function cloneCard(card) {
  return {
    ...card,
    materials: Array.isArray(card.materials) ? [...card.materials] : []
  };
}

function normalizeSettings(input, previous) {
  const raw = input && typeof input === "object" ? input : {};
  const base = previous ?? DEFAULT_SETTINGS;
  const rawMinutes = raw.availableMinutes ?? base.availableMinutes;
  const minutes = Number(rawMinutes);
  const availableMinutes = Number.isFinite(minutes) && minutes > 0
    ? Math.round(minutes)
    : base.availableMinutes;
  const energyLevel = ENERGY_LEVELS.includes(raw.energyLevel)
    ? raw.energyLevel
    : base.energyLevel;
  const fontSize = FONT_SIZES.includes(raw.fontSize)
    ? raw.fontSize
    : base.fontSize;
  const highContrast = typeof raw.highContrast === "boolean"
    ? raw.highContrast
    : base.highContrast;
  // v1.2：AI 拆解为唯一路径，不再有 AI 总开关/规划实验开关；脱敏默认开启。
  const sanitize = typeof raw.sanitize === "boolean"
    ? raw.sanitize
    : base.sanitize;

  return {
    ...base,
    theme: themeFor(raw.theme,base.theme)[0],
    availableMinutes,
    energyLevel,
    language: "zh-CN",
    fontSize,
    highContrast,
    sanitize
  };
}

function nonNegativeInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function clampIndex(value, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    return 0;
  }
  const integer = Math.floor(number);
  return integer > max ? max : integer;
}

function uniqueSourceTasks(cards) {
  const seen = new Set();
  const tasks = [];
  for (const card of Array.isArray(cards) ? cards : []) {
    const sourceTask = typeof card?.sourceTask === "string" ? card.sourceTask.trim() : "";
    if (sourceTask && !seen.has(sourceTask)) {
      seen.add(sourceTask);
      tasks.push(sourceTask);
    }
  }
  return tasks;
}

function normalizeMaterials(value) {
  const list = Array.isArray(value)
    ? value
    : String(value ?? "").split(/[、,，\n]/u);
  return list.map((item) => String(item ?? "").trim()).filter(Boolean).slice(0, 12);
}

function normalizePlan(raw, queue, fallbackMinutes) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const cards = Array.isArray(queue) ? queue : [];
  const totalMinutes = cards.reduce((sum, card) => {
    const value = Number(card?.durationMin);
    return sum + (Number.isFinite(value) && value > 0 ? value : 0);
  }, 0);
  const rawAvailable = Number(raw.availableMinutes ?? fallbackMinutes);
  const availableMinutes = Number.isFinite(rawAvailable) && rawAvailable > 0
    ? Math.round(rawAvailable)
    : Math.max(totalMinutes, 10);
  const outcome = PLAN_OUTCOMES.includes(raw.outcome) ? raw.outcome : "complete";
  const closingMessage = typeof raw.closingMessage === "string" && raw.closingMessage.trim()
    ? raw.closingMessage.trim()
    : "按顺序做完这些步骤就完成任务了，恭喜完成任务！";
  const freeMinutes = outcome === "abundant" ? Math.max(0, availableMinutes - totalMinutes) : 0;
  return { brief:raw.brief || "", receipt:raw.receipt || null, outcome, closingMessage, totalMinutes, availableMinutes, freeMinutes };
}

function createInitialState(overrides = {}) {
  return {
    schemaVersion: 3,
    todayQueue: [],
    backlog: [],
    currentIndex: 0,
    completedCount: 0,
    skippedCount: 0,
    interruptions: [],
    settings: normalizeSettings(overrides.settings ?? {}, DEFAULT_SETTINGS),
    route: "input",
    settingsReturn: null,
    notice: "",
    truncated: false,
    viewingPrev: false,
    interrupted: false,
    stuck: null,
    lastGeneratedAt: null,
    draftTasks: "",
    draftToken: 0,
    aiNotice: "",
    inputTasks: [],
    plan: null,
    aiReview: null
  };
}

export function getCurrentCard(state) {
  return state.todayQueue[state.currentIndex] ?? null;
}

export function getViewedCard(state) {
  if (state.viewingPrev) {
    return state.todayQueue[state.currentIndex - 1] ?? null;
  }
  return getCurrentCard(state);
}

export function isQueueFinished(state) {
  return state.todayQueue.length > 0 && state.currentIndex >= state.todayQueue.length;
}

// 时间轴只有“尚未开始执行”时可编辑（全部 pending、无完成/跳过/当前步）。
export function isTimelineEditable(state) {
  return Boolean(
    state
    && Array.isArray(state.todayQueue)
    && state.todayQueue.length > 0
    && state.currentIndex === 0
    && state.completedCount === 0
    && state.skippedCount === 0
    && state.todayQueue.every((card) => card && card.status === "pending")
  );
}

function nextOpenIndex(queue, fromIndex) {
  let index = fromIndex + 1;
  while (index < queue.length) {
    const status = queue[index].status;
    if (status !== "completed" && status !== "skipped") {
      break;
    }
    index += 1;
  }
  return index;
}

// D-051 保留：旧会话可能把未展示步骤留在 backlog；走完当前队列时自动接续，全部步骤走完才收尾。
function advanceQueue(queue, backlog, fromIndex) {
  let todayQueue = queue;
  let nextBacklog = Array.isArray(backlog) ? backlog : [];
  let nextIndex = nextOpenIndex(todayQueue, fromIndex);
  if (nextIndex >= todayQueue.length && nextBacklog.length > 0) {
    todayQueue = [...todayQueue, ...nextBacklog.map(cloneCard)];
    nextBacklog = [];
    nextIndex = nextOpenIndex(todayQueue, fromIndex);
  }
  return {
    todayQueue,
    backlog: nextBacklog,
    nextIndex,
    ended: nextIndex >= todayQueue.length
  };
}

function replaceCard(queue, index, updater) {
  return queue.map((card, cardIndex) => (
    cardIndex === index ? updater({ ...card, materials: [...(card.materials ?? [])] }) : card
  ));
}

function nextCardId(queue) {
  let max = 0;
  for (const card of queue) {
    const match = typeof card?.id === "string" ? card.id.match(/^card_(\d+)$/u) : null;
    if (match) {
      max = Math.max(max, Number(match[1]));
    }
  }
  const existing = new Set(queue.map((card) => card.id));
  let candidate = max + 1;
  while (existing.has(`card_${candidate}`)) {
    candidate += 1;
  }
  return `card_${candidate}`;
}

function parseTimelineDuration(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }
  const rounded = Math.round(number);
  if (rounded < TIMELINE_MIN_DURATION || rounded > TIMELINE_MAX_DURATION) {
    return null;
  }
  return rounded;
}

export function createStore(options = {}) {
  const { onQueueEnd = null, initialState = {} } = options;
  let state = createInitialState(initialState);
  const listeners = new Set();

  function notify(next) {
    state = next;
    for (const listener of [...listeners]) {
      listener(state);
    }
    return state;
  }

  function commit(next, { ended = false } = {}) {
    if (next.plan && next.todayQueue !== state.todayQueue) {
      next = { ...next, plan: normalizePlan(next.plan, next.todayQueue, next.settings.availableMinutes) };
    }
    notify(next);
    if (ended && typeof onQueueEnd === "function") {
      onQueueEnd(state);
    }
    return state;
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      return () => {};
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getState() {
    return state;
  }

  // ===== 创建任务队列=====

  // rawCards：/api/breakdown 返回的 cards；rawPlan：{ outcome, closingMessage, ... }；
  // options：{ tasks: 原始任务文本数组, availableMinutes, truncated }
  function applyManualQueue(tasks, availableMinutes) {
    if (state.route !== "input" || !tasks.length) return state;
    const per = Math.max(1, Math.floor(availableMinutes / tasks.length));
    const extra = Math.max(0, availableMinutes - per * tasks.length);
    const cards = tasks.map((microTask, i) => ({
      microTask, sourceTask: microTask, durationMin: per + Number(i < extra)
    }));
    return applyAiQueue(cards, {}, { tasks, availableMinutes, manual: true });
  }

  function applyAiQueue(rawCards, rawPlan = {}, options = {}) {
    if (state.viewingPrev || (state.route !== "input" && state.route !== "timeline")) {
      return state;
    }
    const built = buildCardsFromAi(rawCards);
    if (built.length === 0) {
      return state;
    }
    const opts = options && typeof options === "object" ? options : {};
    const requested = Number(opts.availableMinutes ?? rawPlan?.availableMinutes);
    const availableMinutes = Number.isFinite(requested) && requested > 0
      ? Math.round(requested)
      : state.settings.availableMinutes;
    const plan = buildPlanFromAi(rawPlan ?? {}, built, availableMinutes);
    const inputTasks = Array.isArray(opts.tasks)
      ? opts.tasks.map((item) => String(item ?? "").trim()).filter(Boolean)
      : [...(state.inputTasks ?? [])];
    return commit({
      ...state,
      schemaVersion: 3,
      todayQueue: built.map(card => ({ ...cloneCard(card), aiGenerated: !opts.manual })),
      overview: Boolean(opts.manual),
      backlog: [],
      currentIndex: 0,
      completedCount: 0,
      skippedCount: 0,
      interruptions: [],
      route: "timeline",
      settingsReturn: null,
      notice: opts.notice || (opts.truncated ? TRUNCATED_INPUT_NOTICE : ""),
      truncated: Boolean(opts.truncated),
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      lastGeneratedAt: new Date().toISOString(),
      aiNotice: "",
      inputTasks,
      plan,
      aiReview: null
    });
  }

  function refineTask(original, rawCards) {
    if (state.route !== "timeline" || original.status !== "pending") return state;
    const index = state.todayQueue.findIndex(c=>c.id===original.id && c.status==="pending" && c.microTask===original.microTask && c.durationMin===original.durationMin);
    const children = buildCardsFromAi(rawCards);
    if (index < 0 || children.length < 2 || state.todayQueue.length + children.length > 41 ||
        children.reduce((sum,c)=>sum+c.durationMin,0) > original.durationMin) return state;
    const used = [...state.todayQueue];
    for (const card of children) {
      card.sourceTask = original.sourceTask || original.microTask;
      card.id = nextCardId(used);
      used.push(card);
    }
    const todayQueue = [...state.todayQueue];
    todayQueue.splice(index,1,...children);
    return commit({...state, todayQueue, notice:`已将第 ${index+1} 步细分为 ${children.length} 个节点。`,aiNotice:""});
  }

  function applyAiCardRegeneration(cardId, rawCard) {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const index = state.todayQueue.findIndex((card) => card && card.id === cardId);
    if (index < 0) {
      return state;
    }
    const patch = extractAiCardPatch(rawCard);
    if (!patch) {
      return state;
    }
    const todayQueue = replaceCard(state.todayQueue, index, (current) => ({
      ...current,
      ...patch,
      materials: patch.materials ? [...patch.materials] : [...current.materials]
    }));
    return commit({
      ...state,
      todayQueue,
      stuck: null,
      aiNotice: "已重新生成这一张 AI 卡。"
    });
  }

  // ===== 时间轴（timeline）动作 =====

  function startFocus() {
    if (state.route !== "timeline" || state.todayQueue.length === 0) {
      return state;
    }
    return commit({
      ...state,
      route: "focus",
      settingsReturn: null,
      viewingPrev: false,
      interrupted: false,
      stuck: null
    });
  }

  function setOverview(overview) {
    if (state.route !== "timeline") return state;
    return commit({ ...state, overview });
  }

  function openTimeline(overview = false) {
    if (state.route !== "focus" || state.todayQueue.length === 0 || state.viewingPrev) {
      return state;
    }
    return commit({
      ...state,
      route: "timeline",
      overview
    });
  }

  function closeTimeline() {
    if (state.route !== "timeline" || state.todayQueue.length === 0) {
      return state;
    }
    return commit({
      ...state,
      route: "focus",
      settingsReturn: null
    });
  }

  // 时间轴阶段“返回输入页修改任务”：保留用户原始任务文本，清空当前拆解结果。
  function backToInput() {
    if (state.route !== "timeline" || !isTimelineEditable(state)) {
      return state;
    }
    const draftTasks = state.todayQueue.every(card => !card.aiGenerated && !card.localNode)
      ? state.todayQueue.map(card => card.microTask).join("\n")
      : Array.isArray(state.inputTasks) && state.inputTasks.length > 0
      ? state.inputTasks.join("\n")
      : uniqueSourceTasks(state.todayQueue).join("\n");
    return commit({
      ...state,
      todayQueue: [],
      backlog: [],
      currentIndex: 0,
      completedCount: 0,
      skippedCount: 0,
      interruptions: [],
      route: "input",
      settingsReturn: null,
      notice: "",
      truncated: false,
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      draftTasks,
      draftToken: state.draftToken + 1,
      aiNotice: "",
      inputTasks: [],
      plan: null,
      aiReview: null
    });
  }

  function resizeBoundary(cardId,value) {
    if (state.route !== "timeline") return state;
    const index=state.todayQueue.findIndex(card=>card.id===cardId && ["pending","active"].includes(card.status));
    const todayQueue=resizeSteps(state.todayQueue,index,value);
    return todayQueue===state.todayQueue ? state : commit({...state,todayQueue,aiNotice:""});
  }

  function updateTimelineCard(cardId, patch = {}) {
    const liveEdit = state.route === "timeline" && state.overview
      && state.todayQueue.some(c => c.id === cardId && ["active", "pending"].includes(c.status));
    if ((!isTimelineEditable(state) && !liveEdit) || typeof patch !== "object" || patch === null) {
      return state;
    }
    const index = state.todayQueue.findIndex((card) => card && card.id === cardId);
    if (index < 0) {
      return state;
    }
    const current = state.todayQueue[index];
    const changes = {};

    if (patch.microTask !== undefined) {
      const microTask = typeof patch.microTask === "string" ? patch.microTask.trim() : "";
      if (!microTask) {
        return state;
      }
      changes.microTask = microTask;
    }
    if (patch.durationMin !== undefined) {
      const durationMin = parseTimelineDuration(patch.durationMin);
      if (durationMin === null) {
        return state;
      }
      changes.durationMin = durationMin;
    }
    if (patch.doneCriteria !== undefined) {
      changes.doneCriteria = String(patch.doneCriteria ?? "").trim();
    }
    if (patch.hint !== undefined) {
      changes.hint = String(patch.hint ?? "").trim();
    }
    if (patch.materials !== undefined) {
      changes.materials = normalizeMaterials(patch.materials);
    }
    if (typeof patch.sourceTask === "string" && patch.sourceTask.trim()) {
      changes.sourceTask = patch.sourceTask.trim();
    }
    if (Object.keys(changes).length === 0) {
      return state;
    }
    const todayQueue = replaceCard(state.todayQueue, index, (card) => ({
      ...card,
      ...changes
    }));
    return commit({
      ...state,
      todayQueue,
      aiNotice: ""
    });
  }

  function addTimelineCard(input = {}) {
    if (!isTimelineEditable(state) || typeof input !== "object" || input === null) {
      return state;
    }
    const microTask = typeof input.microTask === "string" ? input.microTask.trim() : "";
    if (!microTask) {
      return state;
    }
    const durationMin = parseTimelineDuration(input.durationMin ?? 10);
    if (durationMin === null) {
      return state;
    }
    const sourceTask = typeof input.sourceTask === "string" && input.sourceTask.trim()
      ? input.sourceTask.trim()
      : (state.todayQueue[0]?.sourceTask || "手动添加");
    const card = {
      id: nextCardId(state.todayQueue),
      sourceTask,
      microTask,
      materials: normalizeMaterials(input.materials ?? []),
      durationMin,
      doneCriteria: String(input.doneCriteria ?? "").trim(),
      hint: String(input.hint ?? "").trim(),
      aiGenerated: false,
      status: "pending",
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      schemaVersion: 1
    };
    return commit({
      ...state,
      todayQueue: [...state.todayQueue.map(cloneCard), card],
      aiNotice: ""
    });
  }

  function deleteTimelineCard(cardId) {
    if (!isTimelineEditable(state) || state.todayQueue.length <= 1) {
      return state;
    }
    const index = state.todayQueue.findIndex((card) => card && card.id === cardId);
    if (index < 0) {
      return state;
    }
    return commit({
      ...state,
      todayQueue: state.todayQueue.filter((_, cardIndex) => cardIndex !== index),
      aiNotice: ""
    });
  }

  function moveTimelineCard(cardId, toIndex) {
    if (!isTimelineEditable(state)) {
      return state;
    }
    const from = state.todayQueue.findIndex((card) => card && card.id === cardId);
    if (from < 0) {
      return state;
    }
    const target = Number(toIndex);
    if (!Number.isFinite(target)) {
      return state;
    }
    const bounded = Math.max(0, Math.min(state.todayQueue.length - 1, Math.round(target)));
    if (bounded === from) {
      return state;
    }
    const next = state.todayQueue.map(cloneCard);
    const [moved] = next.splice(from, 1);
    next.splice(bounded, 0, moved);
    return commit({
      ...state,
      todayQueue: next,
      aiNotice: ""
    });
  }

  function moveTimelineCardBy(cardId, delta) {
    const from = state.todayQueue.findIndex((card) => card && card.id === cardId);
    if (from < 0) {
      return state;
    }
    const step = Number(delta);
    if (!Number.isFinite(step)) {
      return state;
    }
    return moveTimelineCard(cardId, from + (step < 0 ? -1 : 1));
  }

  // ===== AI 复盘 =====

  function setAiReview(review) {
    if (!review || typeof review !== "object") {
      return state;
    }
    const summary = typeof review.summary === "string" ? review.summary.trim() : "";
    const tomorrowFirstStep = typeof review.tomorrowFirstStep === "string" ? review.tomorrowFirstStep.trim() : "";
    if (!summary || !tomorrowFirstStep) {
      return state;
    }
    return commit({
      ...state,
      aiReview: {
        summary,
        tomorrowFirstStep,
        generatedAt: new Date().toISOString(),
        savedAt: null
      }
    });
  }

  function saveAiReview() {
    if (!state.aiReview || state.aiReview.savedAt) {
      return state;
    }
    return commit({
      ...state,
      aiReview: {
        ...state.aiReview,
        savedAt: new Date().toISOString()
      }
    });
  }

  function clearAiReview() {
    if (!state.aiReview) {
      return state;
    }
    return commit({
      ...state,
      aiReview: null
    });
  }

  function setAiNotice(text) {
    const next = typeof text === "string" ? text : "";
    if (state.aiNotice === next) {
      return state;
    }
    return commit({
      ...state,
      aiNotice: next
    });
  }

  function setNotice(text) {
    const next = typeof text === "string" ? text : "";
    if (state.notice === next) {
      return state;
    }
    return commit({
      ...state,
      notice: next
    });
  }

  // ===== 执行焦点卡 =====

  function startCard() {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || card.status !== "pending") {
      return state;
    }
    const now = new Date().toISOString();
    return commit({
      ...state,
      todayQueue: replaceCard(state.todayQueue, state.currentIndex, (current) => ({
        ...current,
        status: "active",
        startedAt: now
      })),
      aiNotice: ""
    });
  }

  function completeCard() {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || card.status !== "active") {
      return state;
    }
    const now = new Date().toISOString();
    const updatedQueue = replaceCard(state.todayQueue, state.currentIndex, (current) => ({
      ...current,
      status: "completed",
      completedAt: now
    }));
    const advanced = advanceQueue(updatedQueue, state.backlog, state.currentIndex);
    return commit({
      ...state,
      todayQueue: advanced.todayQueue,
      backlog: advanced.backlog,
      currentIndex: advanced.nextIndex,
      completedCount: state.completedCount + 1,
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      aiNotice: ""
    }, { ended: advanced.ended });
  }

  function skipCard(reason) {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || (card.status !== "pending" && card.status !== "active")) {
      return state;
    }
    const now = new Date().toISOString();
    const cleanReason = typeof reason === "string" ? reason.trim() : "";
    const updatedQueue = replaceCard(state.todayQueue, state.currentIndex, (current) => ({
      ...current,
      status: "skipped",
      skipReason: cleanReason || null,
      skippedAt: now
    }));
    const advanced = advanceQueue(updatedQueue, state.backlog, state.currentIndex);
    return commit({
      ...state,
      todayQueue: advanced.todayQueue,
      backlog: advanced.backlog,
      currentIndex: advanced.nextIndex,
      skippedCount: state.skippedCount + 1,
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      aiNotice: ""
    }, { ended: advanced.ended });
  }

  function interruptCard() {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card) {
      return state;
    }
    const now = new Date().toISOString();
    return commit({
      ...state,
      interruptions: [...state.interruptions, { at: now, cardId: card.id }],
      interrupted: true
    });
  }

  function resumeCard() {
    if (!state.interrupted) {
      return state;
    }
    return commit({
      ...state,
      interrupted: false
    });
  }

  // “卡住了”：只用 AI 提示；加载 → 成功或失败（不再回退本地规则）
  function beginStuckHints() {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card) {
      return state;
    }
    return commit({
      ...state,
      stuck: {
        cardId: card.id,
        hints: [],
        source: "ai",
        loading: true,
        failed: false,
        notice: ""
      }
    });
  }

  function setAiStuckHints(actions) {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || !state.stuck || state.stuck.cardId !== card.id) {
      return state;
    }
    const hints = Array.isArray(actions)
      ? actions.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean).slice(0, 3)
      : [];
    if (hints.length < 2) {
      return state;
    }
    return commit({
      ...state,
      stuck: {
        cardId: card.id,
        hints,
        source: "ai",
        loading: false,
        failed: false,
        notice: ""
      }
    });
  }

  function setStuckFailure(message) {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || !state.stuck || state.stuck.cardId !== card.id) {
      return state;
    }
    return commit({
      ...state,
      stuck: {
        cardId: card.id,
        hints: [],
        source: "ai",
        loading: false,
        failed: true,
        notice: typeof message === "string" && message ? message : "AI 暂不可用，请稍后重试。"
      }
    });
  }

  function applyStuckHint(action) {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || !state.stuck) {
      return state;
    }
    const hints = state.stuck.hints ?? [];
    const chosen = typeof action === "number" ? hints[action] : action;
    if (typeof chosen !== "string" || !hints.includes(chosen)) {
      return state;
    }
    const todayQueue = replaceCard(state.todayQueue, state.currentIndex, (current) => ({
      ...current,
      originalMicroTask: current.originalMicroTask ?? current.microTask,
      microTask: chosen,
      hintUsed: true
    }));
    return commit({
      ...state,
      todayQueue,
      stuck: null,
      aiNotice: ""
    });
  }

  function backFromStuck(original) {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || (!card.hintUsed && typeof card.originalMicroTask !== "string")) {
      return state;
    }
    const restored = typeof original === "string" && original.trim()
      ? original
      : card.originalMicroTask;
    if (typeof restored !== "string" || !restored.trim()) {
      return state;
    }
    const todayQueue = replaceCard(state.todayQueue, state.currentIndex, (current) => {
      const { hintUsed, originalMicroTask, ...rest } = current;
      return {
        ...rest,
        microTask: restored
      };
    });
    return commit({
      ...state,
      todayQueue,
      stuck: null,
      aiNotice: ""
    });
  }

  function editCard(patch = {}) {
    if (state.viewingPrev || state.route !== "focus") {
      return state;
    }
    const card = getCurrentCard(state);
    if (!card || typeof patch !== "object" || patch === null) {
      return state;
    }
    const changes = {};

    if (typeof patch.microTask === "string" && patch.microTask.trim()) {
      changes.microTask = patch.microTask.trim();
    }
    if (patch.durationMin !== undefined) {
      const duration = Number(patch.durationMin);
      if (Number.isFinite(duration) && duration > 0) {
        changes.durationMin = Math.round(duration);
      }
    }
    if (typeof patch.doneCriteria === "string" && patch.doneCriteria.trim()) {
      changes.doneCriteria = patch.doneCriteria.trim();
    }
    if (typeof patch.hint === "string" && patch.hint.trim()) {
      changes.hint = patch.hint.trim();
    }
    if (patch.materials !== undefined) {
      const materials = normalizeMaterials(patch.materials);
      if (materials.length > 0) {
        changes.materials = materials;
      }
    }

    if (Object.keys(changes).length === 0) {
      return state;
    }

    const todayQueue = replaceCard(state.todayQueue, state.currentIndex, (current) => ({
      ...current,
      ...changes
    }));
    return commit({
      ...state,
      todayQueue,
      aiNotice: ""
    });
  }

  function goPrevView() {
    if (state.route !== "focus" || state.viewingPrev || state.currentIndex <= 0) {
      return state;
    }
    return commit({
      ...state,
      viewingPrev: true,
      stuck: null
    });
  }

  function goCurrent() {
    if (!state.viewingPrev) {
      return state;
    }
    return commit({
      ...state,
      viewingPrev: false
    });
  }

  // ===== 持久化恢复、收尾卡、设置页动作 =====

  function hydrate(session) {
    if (!session || typeof session !== "object") {
      return state;
    }
    const todayQueue = Array.isArray(session.todayQueue) ? session.todayQueue.map(cloneCard) : [];
    const backlog = Array.isArray(session.backlog) ? session.backlog.map(cloneCard) : [];
    const hasQueue = todayQueue.length > 0;
    const currentIndex = hasQueue ? clampIndex(session.currentIndex, todayQueue.length) : 0;
    const interruptions = hasQueue && Array.isArray(session.interruptions)
      ? session.interruptions
        .filter((item) => item && typeof item === "object")
        .map((item) => ({ ...item }))
      : [];
    const sourceReview = hasQueue ? session.aiReview : null;
    const aiReview = sourceReview
      && typeof sourceReview.summary === "string"
      && typeof sourceReview.tomorrowFirstStep === "string"
      && typeof sourceReview.savedAt === "string"
      ? {
          summary: sourceReview.summary,
          tomorrowFirstStep: sourceReview.tomorrowFirstStep,
          generatedAt: typeof sourceReview.generatedAt === "string" ? sourceReview.generatedAt : sourceReview.savedAt,
          savedAt: sourceReview.savedAt
        }
      : null;

    // D-051 兼容：旧的“今日队列已走完但 backlog 还有步骤”的会话恢复时自动接续。
    let restoredQueue = todayQueue;
    let restoredBacklog = hasQueue ? backlog : [];
    let restoredIndex = currentIndex;
    if (hasQueue && restoredIndex >= restoredQueue.length && restoredBacklog.length > 0) {
      restoredIndex = restoredQueue.length;
      restoredQueue = [...restoredQueue, ...restoredBacklog.map(cloneCard)];
      restoredBacklog = [];
    }

    const plan = hasQueue
      ? (normalizePlan(session.plan, restoredQueue, state.settings.availableMinutes)
        ?? normalizePlan(
          { outcome: "partial", closingMessage: "这是升级前保留的步骤，按顺序做完就算完成这一轮。" },
          restoredQueue,
          Math.max(state.settings.availableMinutes, 10)
        ))
      : null;
    const inputTasks = hasQueue && Array.isArray(session.inputTasks)
      ? session.inputTasks.map((item) => String(item ?? "").trim()).filter(Boolean)
      : (hasQueue ? uniqueSourceTasks(restoredQueue) : []);
    const allPending = hasQueue && restoredIndex === 0 && restoredQueue.every((card) => card.status === "pending");

    return commit({
      ...state,
      schemaVersion: 3,
      overview: allPending && restoredQueue.every(card => !card.aiGenerated && !card.localNode),
      todayQueue: restoredQueue,
      backlog: restoredBacklog,
      currentIndex: restoredIndex,
      completedCount: hasQueue ? nonNegativeInteger(session.completedCount) : 0,
      skippedCount: hasQueue ? nonNegativeInteger(session.skippedCount) : 0,
      interruptions,
      route: hasQueue ? (allPending ? "timeline" : "focus") : "input",
      settingsReturn: null,
      notice: "",
      truncated: false,
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      aiNotice: "",
      inputTasks,
      plan,
      aiReview
    });
  }

  function updateSettings(patch = {}) {
    if (!patch || typeof patch !== "object") {
      return state;
    }
    const next = normalizeSettings(patch, state.settings);
    const previous = state.settings;
    const changed = next.availableMinutes !== previous.availableMinutes
      || next.energyLevel !== previous.energyLevel
      || next.theme !== previous.theme
      || next.fontSize !== previous.fontSize
      || next.highContrast !== previous.highContrast
      || next.language !== previous.language
      || next.sanitize !== previous.sanitize;
    if (!changed) {
      return state;
    }
    return commit({
      ...state,
      settings: next
    });
  }

  function startNewRound() {
    const draftTasks = uniqueSourceTasks(state.backlog).join("\n");
    return commit({
      ...state,
      todayQueue: [],
      backlog: [],
      currentIndex: 0,
      completedCount: 0,
      skippedCount: 0,
      interruptions: [],
      route: "input",
      settingsReturn: null,
      notice: "",
      truncated: false,
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      draftTasks,
      draftToken: state.draftToken + 1,
      aiNotice: "",
      inputTasks: [],
      plan: null,
      aiReview: null
    });
  }

  function deleteToday() {
    return commit({
      ...state,
      todayQueue: [],
      backlog: [],
      currentIndex: 0,
      completedCount: 0,
      skippedCount: 0,
      interruptions: [],
      route: "input",
      settingsReturn: null,
      notice: "",
      truncated: false,
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      draftTasks: "",
      draftToken: state.draftToken + 1,
      aiNotice: "",
      inputTasks: [],
      plan: null,
      aiReview: null
    });
  }

  function clearAllData() {
    return commit({
      ...state,
      todayQueue: [],
      backlog: [],
      currentIndex: 0,
      completedCount: 0,
      skippedCount: 0,
      interruptions: [],
      settings: normalizeSettings({}, DEFAULT_SETTINGS),
      route: "input",
      settingsReturn: null,
      notice: "",
      truncated: false,
      viewingPrev: false,
      interrupted: false,
      stuck: null,
      lastGeneratedAt: null,
      draftTasks: "",
      draftToken: state.draftToken + 1,
      aiNotice: "",
      inputTasks: [],
      plan: null,
      aiReview: null
    });
  }

  function openSettings() {
    if (state.route === "settings") {
      return state;
    }
    return commit({
      ...state,
      route: "settings",
      settingsReturn: state.route === "focus" ? "focus" : state.route === "timeline" ? "timeline" : "input",
      viewingPrev: false,
      interrupted: false,
      stuck: null
    });
  }

  function closeSettings() {
    if (state.route !== "settings") {
      return state;
    }
    let target = "input";
    if (state.todayQueue.length > 0) {
      if (state.settingsReturn === "focus") {
        target = "focus";
      } else if (state.settingsReturn === "timeline") {
        target = "timeline";
      }
    }
    return commit({
      ...state,
      route: target,
      settingsReturn: null
    });
  }

  return {
    getState,
    subscribe,
    refineTask,
    applyManualQueue,
    setOverview,
    applyAiQueue,
    applyAiCardRegeneration,
    startFocus,
    openTimeline,
    closeTimeline,
    backToInput,
    resizeBoundary,
    updateTimelineCard,
    addTimelineCard,
    deleteTimelineCard,
    moveTimelineCard,
    moveTimelineCardBy,
    startCard,
    completeCard,
    skipCard,
    interruptCard,
    resumeCard,
    beginStuckHints,
    setAiStuckHints,
    setStuckFailure,
    applyStuckHint,
    backFromStuck,
    editCard,
    goPrevView,
    goCurrent,
    hydrate,
    updateSettings,
    startNewRound,
    deleteToday,
    clearAllData,
    openSettings,
    closeSettings,
    setAiReview,
    saveAiReview,
    clearAiReview,
    setAiNotice,
    setNotice
  };
}

export const store = createStore();
export default store;
