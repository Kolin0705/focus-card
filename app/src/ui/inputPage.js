import { el } from "./dom.js";
import { splitTasks, EMPTY_INPUT_NOTICE, MAX_TASKS, TRUNCATED_INPUT_NOTICE } from "../lib/tasks.js";

// AI 拆解与手动建卡分别触发，真实模型请求需先预览确认。

export const SAMPLE_TASKS = Object.freeze([
  "写历史论文",
  "复习高数",
  "准备英语演讲",
  "整理生物笔记",
  "回复老师邮件"
]);

const ENERGY_LEVELS = ["low", "medium", "high"];

export function buildAiUnavailableNotice(result) {
  const raw = typeof result?.message === "string" && result.message.trim()
    ? result.message.trim()
    : "请稍后再试";
  const message = raw.replace(/[。.!！]+$/u, "");
  const code = result?.code || "";
  if (code === "provider_not_configured" || code === "upstream_auth_error") {
    return `AI 暂不可用：${message}。请到设置页填写或重置 AI 密钥后再试。`;
  }
  return `AI 暂不可用：${message}。${result?.errors?.[0] || ""} 本次未生成时间轴，请调整后重试。`;
}

export function createInputPage({
  store,
  doc = document,
  requestAi = null,
  onChange = () => {},
  announce = () => {}
} = {}) {
  const initialSettings = store.getState().settings;
  let draft = "";
  let context = "";
  let question = "";
  let lastDraftToken = null;
  let minutes = String(initialSettings.availableMinutes ?? 10);
  let energy = ENERGY_LEVELS.includes(initialSettings.energyLevel)
    ? initialSettings.energyLevel
    : "medium";
  let countDraft = "";
  let generating = false;

  async function handleGenerate({ rawTasks, availableMinutes, energyLevel }) {
    if (generating) {
      return;
    }
    const allTasks = splitTasks([rawTasks]);
    if (allTasks.length === 0) {
      store.setNotice(EMPTY_INPUT_NOTICE);
      store.setAiNotice("");
      announce(EMPTY_INPUT_NOTICE);
      return;
    }
    if (allTasks.length > MAX_TASKS || !Number.isInteger(availableMinutes) || availableMinutes < Math.max(5,allTasks.length*2) || availableMinutes > 180) {
      store.setNotice(allTasks.length > MAX_TASKS ? "每轮最多 20 项，请分批拆分。" : `请输入 ${Math.max(5,allTasks.length*2)} 到 180 之间的整数分钟，每项任务至少预留 2 分钟。`);
      return;
    }
    const targetCount=countDraft==="" ? undefined : Number(countDraft);
    if(targetCount!==undefined && (!Number.isInteger(targetCount)||targetCount<2*allTasks.length||targetCount>Math.min(40,availableMinutes))){
      store.setNotice(`本轮 AI 节点总数请填 ${2*allTasks.length} 至 ${Math.min(40,availableMinutes)} 的整数，或留空自动分配。`);
      return;
    }
    if (question && question.length + context.length > 790) {
      store.setNotice("请精简补充内容后再提交。");
      return;
    }
    const tasks = allTasks;
    store.setNotice("");
    store.setAiNotice("");
    store.updateSettings({ availableMinutes, energyLevel });

    if (typeof requestAi !== "function") {
      const notice = buildAiUnavailableNotice({ code: "network_error", message: "AI 代理未启动或不可用" });
      store.setAiNotice(notice);
      announce(notice);
      return;
    }

    generating = true;
    announce("正在准备发送前预览，请确认后再发送给 AI。");
    onChange();
    let result = null;
    try {
      result = await requestAi("breakdown", {
        tasks, targetCount, context: question ? question + " · 用户补充：" + context : context,
        allowQuestion:!question,
        availableMinutes,
        energyLevel,
        language: "zh-CN",
        sanitize: store.getState().settings.sanitize !== false
      }, { title: "AI 微任务拆解" });
    } catch (error) {
      result = { ok: false, code: "network_error", message: "网络连接失败或 AI 代理未启动" };
    }
    generating = false;

    if (result?.ok && result.data?.question) {
      question = result.data.question;
      announce(question);
      onChange();
      return;
    }
    if (result && result.ok && result.data && Array.isArray(result.data.cards) && result.data.cards.length > 0) {
      question = "";
      const before = store.getState();
      const after = store.applyAiQueue(result.data.cards, result.data, {
        tasks,
        availableMinutes,
        notice: `${result.data.model || "AI"} 已将 ${tasks.length} 项任务拆成 ${result.data.cards.length} 个节点。` +
          (result.data.outcome === "partial" ? "本轮只能完成部分工作。" : "")
      });
      if (after === before) {
        const notice = "AI 暂不可用：AI 拆解结果无法使用，本次没有生成时间轴，请稍后重试；如果是密钥问题，请到设置页重置 AI 密钥。";
        store.setAiNotice(notice);
        announce(notice);
      }
      onChange();
      return;
    }

    let notice;
    if (result && result.cancelled) {
      notice = "已取消发送，本次没有调用 AI，也没有生成时间轴；可以修改任务后重试。";
    } else if (result && result.ok) {
      notice = "AI 暂不可用：AI 返回的步骤为空，本次没有生成时间轴，请稍后重试；如果是密钥问题，请到设置页重置 AI 密钥。";
    } else {
      notice = buildAiUnavailableNotice(result);
    }
    store.setAiNotice(notice);
    announce(notice);
    onChange();
  }

  function render(state) {
    // T3：设置恢复 / “再来一轮”回填 backlog / 删除记录清空草稿，都通过 draftToken 同步到文本域
    const stateToken = Number.isFinite(Number(state.draftToken)) ? Number(state.draftToken) : 0;
    if (stateToken !== lastDraftToken) {
      lastDraftToken = stateToken;
      if (!state.draftTasks) {context = ""; question = "";}
      draft = typeof state.draftTasks === "string" ? state.draftTasks : "";
      const nextSettings = state.settings ?? initialSettings;
      minutes = String(nextSettings.availableMinutes ?? 10);
      energy = ENERGY_LEVELS.includes(nextSettings.energyLevel)
        ? nextSettings.energyLevel
        : "medium";
    }
    const notice = state.route === "input" ? state.notice : "";
    const aiNotice = state.route === "input" ? (state.aiNotice ?? "") : "";
    const questionNotice = question ? el(doc,"p",{class:"notice",role:"status"},"AI 想确认一件事："+question+" 请在下方补充后再点一次智能拆分。") : null;
    let textarea;
    let countNode;
    let minutesInput;
    let energyButtons = [];
    let timeButtons = [];
    const syncOptions = () => {
      for (const btn of timeButtons) btn.setAttribute("aria-pressed",String(Number(minutes) === Number(btn.getAttribute("data-minutes"))));
      for (const btn of energyButtons) btn.setAttribute("aria-pressed",String(btn.getAttribute("data-level") === energy));
    };

    const refreshCount = () => {
      const list = splitTasks([textarea.value]);
      const count = list.length;
      if (count === 0) {
        countNode.textContent = "还空着，每行写一条";
      } else if (count > MAX_TASKS) {
        countNode.textContent = `已识别 ${count} 条，超过 ${MAX_TASKS} 条，请分批拆分`;
      } else {
        countNode.textContent = `已识别 ${count} 条`;
      }
    };

    textarea = el(doc, "textarea", {
      id: "tasks",
      name: "tasks",
      class: "textarea",
      rows: "7",
      placeholder: "每行写一件事，比如：\n写历史论文\n复习高数\n准备英语演讲",
      "aria-describedby": "tasks-count",
      "data-autofocus": "true",
      onInput: (event) => {
        if (question) {question = ""; questionNotice?.remove();}
        draft = event?.target?.value ?? textarea.value;
        refreshCount();
      }
    });
    textarea.value = draft;

    countNode = el(doc, "p", {
      id: "tasks-count",
      class: "field-hint",
      "data-role": "task-count",
      "aria-live": "polite"
    });

    const fillButton = el(doc, "button", {
      type: "button",
      class: "btn btn--soft btn--sm",
      "data-action": "fill-sample",
      onClick: () => {
        question = ""; questionNotice?.remove();
        draft = SAMPLE_TASKS.join("\n");
        textarea.value = draft;
        refreshCount();
        if (typeof textarea.focus === "function") {
          textarea.focus();
        }
      }
    }, "填入示例");

    minutesInput = el(doc, "input", {
      id: "available-minutes",
      name: "availableMinutes",
      class: "input input--number",
      type: "number",
      min: "5",
      max: "180",
      step: "1",
      inputmode: "numeric",
      onInput: (event) => {
        minutes = String(event?.target?.value ?? minutesInput.value);
        syncOptions();
      }
    });
    minutesInput.value = minutes;

    timeButtons = [10,25,45,60].map(num=>el(doc,"button",{
      type:"button",class:"choice", "data-minutes":num,"data-action":"time-"+num,"aria-label":num+" 分钟",
      onClick:()=>{ minutes=String(num);minutesInput.value=minutes;syncOptions(); }
    },String(num)));
    energyButtons = [["low","有点累"],["medium","一般"],["high","充沛"]].map(([level,name])=>
      el(doc,"button",{type:"button",class:"choice energy-choice","data-level":level,"data-action":"energy-"+level,
        onClick:()=>{energy=level;syncOptions();}
      },name)
    );
    syncOptions();

    const generateButton = el(doc, "button", {
      type: "button",
      class: "btn btn--primary btn--large",
      "data-action": "generate",
      disabled: generating,
      onClick: () => {
        if (generating) {
          return;
        }
        const rawMinutes = Number(minutesInput.value);
        const availableMinutes = rawMinutes;
        const energyLevel = energy;
        minutes = String(minutesInput.value);
        energy = energyLevel;
        handleGenerate({
          rawTasks: textarea.value,
          availableMinutes,
          energyLevel
        });
      }
    }, generating ? "AI 正在拆解…" : "AI 智能拆分");

    const manual = el(doc, "button", {
      type: "button", class: "btn btn--soft", "data-action": "manual-plan",
      disabled: generating,
      onClick: () => {
        const tasks = splitTasks(textarea.value);
        const availableMinutes = Number(minutesInput.value);
        if (!tasks.length || tasks.length > MAX_TASKS || !Number.isInteger(availableMinutes)
            || availableMinutes < 5 || availableMinutes > 180) {
          store.setNotice(!tasks.length ? EMPTY_INPUT_NOTICE : tasks.length > MAX_TASKS
            ? "手动建卡最多 20 条，请先精简任务。" : "请填写 5 到 180 之间的整数分钟。");
          return;
        }
        store.updateSettings({ availableMinutes, energyLevel: energy });
        store.applyManualQueue(tasks, availableMinutes);
      }
    }, "手动建卡");

    const page = el(doc, "section", {
      class: "page input-page",
      "data-role": "input-page",
      "aria-labelledby": "input-title"
    },
      el(doc, "header", { class: "page-head page-head--input" },
        el(doc, "div", {},
          el(doc, "p", { class: "kicker" }, "Focus Card · AI 1.9.2"),
          el(doc, "h1", { id: "input-title", class: "input-title" }, "现在，只做下一小步。"),
          el(doc, "p", { class: "page-head__sub" }, "每行写一件事，再选好时间和精力。AI 会按你的进度拆分步骤。")
        ),
        el(doc,"div",{class:"orbit","aria-hidden":"true"},
          el(doc,"span",{class:"orbit-line"}),
          el(doc,"span",{class:"orbit-card"},el(doc,"i",{})),
          el(doc,"span",{class:"orbit-star"},"✦")
        )
      ),
      notice
        ? el(doc, "p", {
          class: "notice notice--error",
          role: "alert",
          "data-role": "input-notice"
        }, notice)
        : null,
      aiNotice
        ? el(doc, "div", {
          class: "notice notice--error input-ai-notice",
          role: "alert",
          "data-role": "input-ai-notice"
        },
          el(doc, "p", { class: "input-ai-notice__text" }, aiNotice),
          el(doc, "button", {
            type: "button",
            class: "btn btn--soft btn--sm",
            "data-action": "input-open-settings",
            onClick: () => store.openSettings()
          }, "去设置页填写或重置 AI 密钥")
        )
        : null,
      questionNotice,
      el(doc, "div", { class: "input-card" },
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "tasks" }, "今天想推进的事"),
          textarea,
          el(doc, "div", { class: "field-row field-row--between" }, countNode, fillButton),
          el(doc, "label", { class:"field-label", for:"task-context" },
            "当前进度与要求（可选）"),
          el(doc, "textarea", { class:"textarea textarea--sm", id:"task-context", rows:"2", maxlength:"800",
            placeholder:"例如：已经收齐问卷，用 SPSS 分析，今晚先完成图表。", value:context,
            onInput:e=>{context=e.target.value;} })
        ),
        el(doc, "div", { class: "planning" },
        el(doc, "div", { class: "input-options" },
          el(doc, "div", { class: "field field--inline" },
            el(doc, "label", { class: "field-label", for: "available-minutes" }, "可用时间"),
            minutesInput,
            el(doc, "span", { class: "field-suffix" }, "分钟")
          ),
          el(doc,"div",{class:"choice-row time-choices",role:"group","aria-label":"常用时长（分钟）"},timeButtons),
          el(doc,"div",{class:"field field--inline"},
            el(doc,"label",{class:"field-label",for:"node-count"},"AI 节点总数"),
            el(doc,"input",{id:"node-count",class:"input input--number",type:"number",min:"2",max:"40",
              step:"1",placeholder:"智能",value:countDraft,onInput:e=>{countDraft=e.target.value;}}),
            el(doc,"span",{class:"field-suffix"},"个")
          ),
          el(doc,"span",{class:"field-label energy-label",id:"energy-title"},"现在的精力"),
          el(doc,"div",{class:"choice-row energy-choices",role:"group","aria-labelledby":"energy-title"},energyButtons)
        ),
        el(doc, "div", { class: "input-actions" }, generateButton, manual),
        el(doc, "p", { class: "field-hint" }, "手动建卡每行一张，无需联网。")
        ),
        el(doc, "p", { class: "privacy-note", "data-role": "privacy-note" },
          el(doc, "strong", {}, "AI 拆解与隐私："),
          "发送前可检查脱敏内容，确认后才会调用模型。"
        )
      )
    );

    refreshCount();
    return page;
  }

  return { render };
}

export { TRUNCATED_INPUT_NOTICE };
export default createInputPage;
