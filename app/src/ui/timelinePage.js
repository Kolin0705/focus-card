import { taskAxis } from "./taskAxis.js";
import { el } from "./dom.js";
import { trapTabKey } from "./keyboard.js";
import { isTimelineEditable } from "../state/store.js";
import {
  getTimelineTotals,
  shortenMicroTask,
  computeStepSpans
} from "../lib/timeline.js";

// 时间轴总览页（v1.2 需求 3）：
// - 总览：每一步显示“分钟数 + 小任务简称”，顶部给出总时长 / 可用时间 / 剩余或超出（超出部分标红）；
// - 点击某一步弹出详情（全称、完成标准、提示、材料）；
// - 支持编辑：增加一步、删除一步、上移 / 下移、拖动调整前后顺序、修改时长（允许总时长超过原可用时间，超出部分标红）；
// - 用户确认“开始执行”后才进入逐张焦点卡（focus）；开始执行后锁定顺序。

const STATUS_LABELS = Object.freeze({
  pending: "未开始",
  active: "进行中",
  completed: "已完成",
  skipped: "已跳过"
});

function statusLabel(status) {
  return STATUS_LABELS[status] ?? "未开始";
}

function resolveAvailable(state) {
  const planMinutes = Number(state.plan?.availableMinutes);
  if (Number.isFinite(planMinutes) && planMinutes > 0) {
    return Math.round(planMinutes);
  }
  const settingMinutes = Number(state.settings?.availableMinutes);
  return Number.isFinite(settingMinutes) && settingMinutes > 0 ? Math.round(settingMinutes) : 10;
}

function validDuration(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return null;
  }
  const rounded = Math.round(number);
  if (!Number.isInteger(number) || rounded < 1 || rounded > 600) {
    return null;
  }
  return rounded;
}

export function createTimelinePage({
  store, requestAi,
  doc = document,
  onChange = () => {},
  announce = () => {}
} = {}) {
  let dialog = null; // { type: "detail" | "edit" | "add", cardId }
  let dialogEl = null;
  let dialogError = "";
  let editDraft = null;
  let addDraft = null;
  let dragCardId = null;

  function resetDialog() {
    dialog = null;
    dialogEl = null;
    dialogError = "";
    editDraft = null;
    addDraft = null;
  }

  function closeDialog() {
    resetDialog();
    onChange();
  }

  function handleKeydown(event) {
    if (!event) {
      return;
    }
    const state = store.getState();
    if (state.route !== "timeline") {
      return;
    }
    if (event.key === "Tab" && dialog && dialogEl) {
      trapTabKey(event, dialogEl, doc);
      return;
    }
    if (event.key === "Escape" && dialog) {
      if (typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      closeDialog();
    }
  }

  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", handleKeydown);
  }

  function openDetail(card) {
    resetDialog();
    dialog = { type: "detail", cardId: card.id };
    announce("已打开这一步的详情，按 Esc 关闭。");
    onChange();
  }

  function openEdit(card) {
    resetDialog();
    dialog = { type: "edit", cardId: card.id };
    editDraft = {
      sourceTask: card.sourceTask,
      microTask: card.microTask,
      durationMin: String(card.durationMin),
      doneCriteria: card.doneCriteria ?? "",
      hint: card.hint ?? "",
      materials: (Array.isArray(card.materials) ? card.materials : []).join("、")
    };
    announce("已打开编辑面板，可修改文本、时长、完成标准、提示与材料。按 Esc 取消。");
    onChange();
  }

  function openAdd() {
    resetDialog();
    dialog = { type: "add", cardId: null };
    addDraft = {
      microTask: "",
      durationMin: "10",
      doneCriteria: "",
      hint: "",
      materials: ""
    };
    announce("已打开添加步骤面板。按 Esc 取消。");
    onChange();
  }

  function moveCard(cardId, delta) {
    const state = store.getState();
    const from = state.todayQueue.findIndex((card) => card && card.id === cardId);
    if (from < 0) {
      return;
    }
    const before = state;
    const after = store.moveTimelineCardBy(cardId, delta);
    if (after === before) {
      return;
    }
    announce(`已把第 ${from + 1} 步移到第 ${from + (delta < 0 ? 0 : 2)} 步。`);
  }

  function deleteCard(cardId) {
    const state = store.getState();
    const index = state.todayQueue.findIndex((card) => card && card.id === cardId);
    if (index < 0) {
      return;
    }
    const before = state;
    const after = store.deleteTimelineCard(cardId);
    if (after === before) {
      return;
    }
    resetDialog();
    announce(`已删除第 ${index + 1} 步，还剩 ${after.todayQueue.length} 步。`);
    onChange();
  }

  function handleDrop(draggedId, targetId) {
    const state = store.getState();
    if (!isTimelineEditable(state) || !draggedId || !targetId || draggedId === targetId) {
      return;
    }
    const from = state.todayQueue.findIndex((card) => card && card.id === draggedId);
    const to = state.todayQueue.findIndex((card) => card && card.id === targetId);
    if (from < 0 || to < 0) {
      return;
    }
    const before = state;
    const after = store.moveTimelineCard(draggedId, to);
    if (after === before) {
      return;
    }
    announce(`已把第 ${from + 1} 步移到第 ${to + 1} 步。`);
  }

  function buildSummary(state, totals, available) {
    const editable=isTimelineEditable(state);
    const notice=el(doc,"p",{class:"notice","data-role":"axis-notice"});
    function refresh(t) {
      const over=t.overrunMinutes>0;
      const label=over?"超出":"剩余";
      const balance=stats.querySelector('[data-role="axis-balance"]');
      balance.classList.toggle("timeline-stat--overrun",over);
      balance.querySelector("dt").textContent=label;
      const value=balance.querySelector("dd");
      value.setAttribute("data-role",over?"timeline-overrun":"timeline-remaining");
      value.textContent=(over?t.overrunMinutes:t.remainingMinutes)+" 分钟";
      stats.querySelector('[data-role="timeline-total"]').textContent=t.totalMinutes+" 分钟";
      notice.setAttribute("data-role",over?"timeline-overrun-notice":"timeline-remaining-notice");
      notice.classList.toggle("notice--error",over);
      notice.hidden=!over && !t.remainingMinutes;
      notice.textContent=over ? "总时长超出可用时间 "+t.overrunMinutes+" 分钟，超时任务已标红。"
        : t.remainingMinutes ? "还有 "+t.remainingMinutes+" 分钟可以自由分配。" : "";
    }
    const stats=el(doc, "dl", { class: "timeline-stats" },
        el(doc, "div", { class: "timeline-stat" },
          el(doc, "dt", { class: "timeline-stat__label" }, "总时长"),
          el(doc, "dd", { class: "timeline-stat__value", "data-role": "timeline-total" }, `${totals.totalMinutes} 分钟`)
        ),
        el(doc, "div", { class: "timeline-stat" },
          el(doc, "dt", { class: "timeline-stat__label" }, "可用时间"),
          el(doc, "dd", { class: "timeline-stat__value", "data-role": "timeline-available" }, `${available} 分钟`)
        ),
        el(doc,"div",{class:"timeline-stat","data-role":"axis-balance"},
          el(doc,"dt",{class:"timeline-stat__label"}),el(doc,"dd",{class:"timeline-stat__value"}))
      );
    refresh(totals);
    return el(doc,"section",{class:"timeline-summary","aria-label":"时间轴总览"},stats,
      taskAxis(doc,state.todayQueue,available,editable,openDetail,refresh,
        (id,value)=>store.resizeBoundary(id,value)),notice);
  }

  function buildItem(state, span, index, editable, queueLength) {
    const card = span.card;
    const shortName = shortenMicroTask(card.microTask);
    const overrun = Boolean(span.overrun);
    const metaText = `${card.durationMin} 分钟 · 第 ${span.startMin}–${span.endMin} 分钟`;
    const cardId = card.id;

    const controls = editable
      ? el(doc, "span", { class: "timeline-item__actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "timeline-up",
          "data-card-id": cardId,
          "aria-label": `上移第 ${index + 1} 步：${shortName}`,
          disabled: index === 0,
          onClick: () => moveCard(cardId, -1)
        }, "上移"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "timeline-down",
          "data-card-id": cardId,
          "aria-label": `下移第 ${index + 1} 步：${shortName}`,
          disabled: index === queueLength - 1,
          onClick: () => moveCard(cardId, 1)
        }, "下移"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "timeline-edit",
          "data-card-id": cardId,
          "aria-label": `编辑第 ${index + 1} 步：${shortName}`,
          onClick: () => openEdit(card)
        }, "编辑"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "timeline-delete",
          "data-card-id": cardId,
          "aria-label": `删除第 ${index + 1} 步：${shortName}`,
          disabled: queueLength <= 1,
          onClick: () => deleteCard(cardId)
        }, "删除")
      )
      : el(doc, "span", {
        class: "timeline-item__status",
        "data-role": "timeline-step-status"
      }, statusLabel(card.status));

    const dragProps = editable
      ? {
          draggable: "true",
          onDragstart: (event) => {
            dragCardId = cardId;
            const transfer = event?.dataTransfer;
            if (transfer && typeof transfer.setData === "function") {
              try {
                transfer.setData("text/plain", cardId);
                transfer.effectAllowed = "move";
              } catch (error) {
                // 某些浏览器在只读模式下不允许写入 dataTransfer，忽略即可
              }
            }
          },
          onDragover: (event) => {
            if (typeof event?.preventDefault === "function") {
              event.preventDefault();
            }
          },
          onDrop: (event) => {
            if (typeof event?.preventDefault === "function") {
              event.preventDefault();
            }
            let draggedId = dragCardId;
            const transfer = event?.dataTransfer;
            if (transfer && typeof transfer.getData === "function") {
              try {
                const value = transfer.getData("text/plain");
                if (value) {
                  draggedId = value;
                }
              } catch (error) {
                // 取不到就用 dragstart 记住的 id
              }
            }
            dragCardId = null;
            handleDrop(draggedId, cardId);
          },
          onDragend: () => {
            dragCardId = null;
          }
        }
      : {};

    return el(doc, "li", {
      class: `timeline-item${overrun ? " is-overrun" : ""}`,
      "data-role": "timeline-item",
      "data-card-id": cardId,
      "data-overrun": overrun ? "true" : "false",
      ...dragProps
    },
      el(doc, "span", { class: "timeline-item__index", "aria-hidden": "true" }, String(index + 1)),
      el(doc, "button", {
        type: "button",
        class: "timeline-item__main",
        "data-action": "timeline-open",
        "data-card-id": cardId,
        "aria-label": `查看第 ${index + 1} 步详情：${card.microTask}，${card.durationMin} 分钟${overrun ? "，已超出可用时间" : ""}`,
        onClick: () => openDetail(card)
      },
        el(doc, "span", {
          class: "timeline-item__name",
          "data-role": "timeline-short"
        }, card.microTask),
        card.hint ? el(doc,"span",{class:"node-method"},card.hint) : null,
        card.doneCriteria ? el(doc,"span",{class:"node-output"},"完成时应看到 · "+card.doneCriteria) : null,
        el(doc, "span", {
          class: "timeline-item__meta",
          "data-role": "timeline-duration"
        }, state.inputTasks?.length > 1 && card.sourceTask && card.sourceTask !== card.microTask ? card.sourceTask + " · " + metaText : metaText),
        overrun
          ? el(doc, "span", {
            class: "timeline-item__badge",
            "data-role": "timeline-overrun-badge"
          }, "超出可用时间")
          : null
      ),
      controls
    );
  }

  async function refine(card) {
    resetDialog();
    const settings = store.getState().settings;
    const result = await requestAi("breakdown", {
      capacity:41-store.getState().todayQueue.length,
      tasks:[card.microTask], context:[card.sourceTask,card.doneCriteria].filter(Boolean).join(" · "),
      availableMinutes:card.durationMin, energyLevel:settings.energyLevel,
      sanitize:settings.sanitize !== false
    }, {title:"AI 进一步拆分此节点"});
    if (result?.cancelled) return;
    if (!result?.ok || !result.data?.cards) {
      store.setAiNotice(result?.errors?.[0] || result?.message || "未能拆分，原节点已保留。");
      return;
    }
    const before = store.getState();
    if (store.refineTask(card,result.data.cards) === before)
      store.setAiNotice("未修改原节点。请检查计划是否已变更，或细分后超过 40 个节点。");
  }

  function buildDetailDialog(state, card, span, index, total, editable) {
    const materials = Array.isArray(card.materials) && card.materials.length > 0 ? card.materials : [];
    const rows = [
      el(doc, "p", { class: "kicker timeline-dialog__kicker" }, `第 ${index + 1} 步 · 共 ${total} 步`),
      el(doc, "h3", {
        id: "timeline-detail-title",
        class: "panel-dialog__title",
        "data-role": "detail-microtask"
      }, card.microTask),
      el(doc, "p", { class: "timeline-dialog__meta", "data-role": "detail-meta" },
        `来源任务：${card.sourceTask || "未填写"} · ${card.durationMin} 分钟 · 第 ${span.startMin}–${span.endMin} 分钟`
      )
    ];
    if (span.overrun) {
      rows.push(el(doc, "p", {
        class: "notice notice--error timeline-dialog__overrun",
        "data-role": "detail-overrun"
      }, `这一步超出了可用时间（可用 ${resolveAvailable(state)} 分钟，到第 ${span.endMin} 分钟结束）。`));
    }
    rows.push(
      el(doc, "section", { class: "timeline-dialog__block", "aria-labelledby": "timeline-detail-criteria-title" },
        el(doc, "h4", { id: "timeline-detail-criteria-title", class: "timeline-dialog__label" }, "完成标准"),
        el(doc, "p", { class: "timeline-dialog__value", "data-role": "detail-criteria" },
          card.doneCriteria || "（这一步没有填写完成标准）")
      ),
      el(doc, "section", { class: "timeline-dialog__block", "aria-labelledby": "timeline-detail-hint-title" },
        el(doc, "h4", { id: "timeline-detail-hint-title", class: "timeline-dialog__label" }, "小提示"),
        el(doc, "p", { class: "timeline-dialog__value", "data-role": "detail-hint" },
          card.hint || "（这一步没有提示）")
      ),
      el(doc, "section", { class: "timeline-dialog__block", "aria-labelledby": "timeline-detail-materials-title" },
        el(doc, "h4", { id: "timeline-detail-materials-title", class: "timeline-dialog__label" }, "手边材料"),
        materials.length > 0
          ? el(doc, "ul", { class: "materials-list", "data-role": "detail-materials" },
            materials.map((material) => el(doc, "li", {}, material)))
          : el(doc, "p", { class: "timeline-dialog__value", "data-role": "detail-materials" }, "（无需材料）")
      )
    );

    const actions = [];
    if (editable) {
      actions.push(el(doc, "button", {
        type: "button",
        class: "btn btn--primary btn--sm",
        "data-action": "timeline-detail-edit",
        "data-autofocus": "true",
        onClick: () => openEdit(card)
      }, "编辑这一步"));
      if (card.status === "pending" && card.durationMin >= 2 && total < 40 && requestAi) {
        actions.push(el(doc,"button",{type:"button",class:"btn btn--soft btn--sm",
          "data-action":"refine-task",onClick:()=>refine(card)},"AI 进一步拆分"));
      }
    }
    actions.push(el(doc, "button", {
      type: "button",
      class: "btn btn--text btn--sm",
      "data-action": "timeline-dialog-close",
      "data-autofocus": editable ? null : "true",
      onClick: closeDialog
    }, "关闭"));

    return el(doc, "section", {
      class: "panel-dialog timeline-dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "timeline-detail-title",
      "data-role": "timeline-detail-panel",
      "data-card-id": card.id
    }, rows, el(doc, "div", { class: "panel-dialog__actions" }, actions));
  }

  function buildEditDialog(state, card, index, total, editable) {
    const values = editDraft ?? {
      microTask: card.microTask,
      durationMin: String(card.durationMin),
      doneCriteria: card.doneCriteria ?? "",
      hint: card.hint ?? "",
      materials: (Array.isArray(card.materials) ? card.materials : []).join("、")
    };

    const sourceInput = el(doc, "input", { id: "task-source", class: "input",
      value: values.sourceTask || "", onInput: e => { editDraft.sourceTask = e.target.value; } });
    const microInput = el(doc, "textarea", {
      id: "timeline-edit-microtask",
      class: "textarea textarea--sm",
      rows: "2",
      "data-autofocus": "true",
      onInput: (event) => {
        if (editDraft) {
          editDraft.microTask = event?.target?.value ?? microInput.value;
        }
      }
    });
    microInput.value = values.microTask;

    const durationInput = el(doc, "input", {
      id: "timeline-edit-duration",
      class: "input input--number",
      type: "number",
      min: "1",
      max: "600",
      step: "1",
      onInput: (event) => {
        if (editDraft) {
          editDraft.durationMin = event?.target?.value ?? durationInput.value;
        }
      }
    });
    durationInput.value = values.durationMin;

    const criteriaInput = el(doc, "textarea", {
      id: "timeline-edit-criteria",
      class: "textarea textarea--sm",
      rows: "2",
      onInput: (event) => {
        if (editDraft) {
          editDraft.doneCriteria = event?.target?.value ?? criteriaInput.value;
        }
      }
    });
    criteriaInput.value = values.doneCriteria;

    const hintInput = el(doc, "input", {
      id: "timeline-edit-hint",
      class: "input",
      type: "text",
      onInput: (event) => {
        if (editDraft) {
          editDraft.hint = event?.target?.value ?? hintInput.value;
        }
      }
    });
    hintInput.value = values.hint;

    const materialsInput = el(doc, "input", {
      id: "timeline-edit-materials",
      class: "input",
      type: "text",
      placeholder: "用顿号或逗号分隔",
      onInput: (event) => {
        if (editDraft) {
          editDraft.materials = event?.target?.value ?? materialsInput.value;
        }
      }
    });
    materialsInput.value = values.materials;

    const saveEdit = () => {
      const draft = {
        sourceTask: sourceInput.value,
        microTask: microInput.value,
        durationMin: durationInput.value,
        doneCriteria: criteriaInput.value,
        hint: hintInput.value,
        materials: materialsInput.value
      };
      const microTask = draft.microTask.trim();
      const duration = validDuration(draft.durationMin);
      if (!microTask || duration === null || (card.sourceTask && !draft.sourceTask.trim())) {
        editDraft = draft;
        dialogError = card.sourceTask && !draft.sourceTask.trim() ? "所属任务不能为空。" : "微任务文本不能为空，时长需为 1–600 分钟的整数。";
        announce(dialogError);
        onChange();
        return;
      }
      editDraft = draft;
      dialogError = "";
      const before = store.getState();
      const after = store.updateTimelineCard(card.id, {
        sourceTask: !card.aiGenerated && draft.sourceTask === card.microTask && card.sourceTask === card.microTask
          ? microTask : draft.sourceTask,
        microTask,
        durationMin: duration,
        doneCriteria: draft.doneCriteria,
        hint: draft.hint,
        materials: draft.materials
      });
      if (after === before) {
        dialogError = "修改没有生效，请检查填写内容后再试。";
        announce(dialogError);
        onChange();
        return;
      }
      resetDialog();
      onChange();
    };

    return el(doc, "section", {
      class: "panel-dialog timeline-dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "timeline-edit-title",
      "data-role": "timeline-edit-panel"
    },
      el(doc, "p", { class: "kicker timeline-dialog__kicker" }, `编辑第 ${index + 1} 步 · 共 ${total} 步`),
      el(doc, "h3", { id: "timeline-edit-title", class: "panel-dialog__title" }, state.overview ? "编辑任务" : "编辑这一步"),
      dialogError
        ? el(doc, "p", {
          class: "notice notice--error",
          role: "alert",
          "data-role": "timeline-dialog-error"
        }, dialogError)
        : null,
      el(doc, "div", { class: "edit-grid" },
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "timeline-edit-microtask" }, "小任务全称"),
          microInput
        ),
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "task-source" }, "所属任务"), sourceInput
        ),
        el(doc, "div", { class: "field field--inline" },
          el(doc, "label", { class: "field-label", for: "timeline-edit-duration" }, "时长"),
          durationInput,
          el(doc, "span", { class: "field-suffix" }, "分钟")
        ),
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "timeline-edit-criteria" }, "完成标准"),
          criteriaInput
        ),
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "timeline-edit-hint" }, "小提示"),
          hintInput
        ),
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "timeline-edit-materials" }, "手边材料"),
          materialsInput
        )
      ),
      el(doc, "p", { class: "field-hint timeline-dialog__hint" },
        "时长可以改到超过原来的可用时间；超出部分会在时间轴上标红。"),
      el(doc, "div", { class: "panel-dialog__actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          "data-action": "timeline-save",
          onClick: saveEdit
        }, "保存修改"),
        editable
          ? el(doc, "button", {
            type: "button",
            class: "btn btn--text btn--sm",
            "data-action": "timeline-dialog-delete",
            disabled: total <= 1,
            onClick: () => deleteCard(card.id)
          }, "删除这一步")
          : null,
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "timeline-dialog-cancel",
          onClick: closeDialog
        }, "取消")
      )
    );
  }

  function buildAddDialog(state) {
    const values = addDraft ?? {
      microTask: "",
      durationMin: "10",
      doneCriteria: "",
      hint: "",
      materials: ""
    };

    const microInput = el(doc, "textarea", {
      id: "timeline-add-microtask",
      class: "textarea textarea--sm",
      rows: "2",
      placeholder: "写下要添加的小步骤，比如：打开课本目录，圈出第 3 章",
      "data-autofocus": "true",
      onInput: (event) => {
        if (addDraft) {
          addDraft.microTask = event?.target?.value ?? microInput.value;
        }
      }
    });
    microInput.value = values.microTask;

    const durationInput = el(doc, "input", {
      id: "timeline-add-duration",
      class: "input input--number",
      type: "number",
      min: "1",
      max: "600",
      step: "1",
      onInput: (event) => {
        if (addDraft) {
          addDraft.durationMin = event?.target?.value ?? durationInput.value;
        }
      }
    });
    durationInput.value = values.durationMin;

    const criteriaInput = el(doc, "textarea", {
      id: "timeline-add-criteria",
      class: "textarea textarea--sm",
      rows: "2",
      onInput: (event) => {
        if (addDraft) {
          addDraft.doneCriteria = event?.target?.value ?? criteriaInput.value;
        }
      }
    });
    criteriaInput.value = values.doneCriteria;

    const hintInput = el(doc, "input", {
      id: "timeline-add-hint",
      class: "input",
      type: "text",
      onInput: (event) => {
        if (addDraft) {
          addDraft.hint = event?.target?.value ?? hintInput.value;
        }
      }
    });
    hintInput.value = values.hint;

    const materialsInput = el(doc, "input", {
      id: "timeline-add-materials",
      class: "input",
      type: "text",
      placeholder: "用顿号或逗号分隔",
      onInput: (event) => {
        if (addDraft) {
          addDraft.materials = event?.target?.value ?? materialsInput.value;
        }
      }
    });
    materialsInput.value = values.materials;

    const saveAdd = () => {
      const draft = {
        microTask: microInput.value,
        durationMin: durationInput.value,
        doneCriteria: criteriaInput.value,
        hint: hintInput.value,
        materials: materialsInput.value
      };
      const microTask = draft.microTask.trim();
      const duration = validDuration(draft.durationMin);
      if (!microTask || duration === null) {
        addDraft = draft;
        dialogError = "小任务不能为空，时长需为 1–600 分钟的整数。";
        announce(dialogError);
        onChange();
        return;
      }
      addDraft = draft;
      dialogError = "";
      const before = store.getState();
      const after = store.addTimelineCard({
        microTask,
        durationMin: duration,
        doneCriteria: draft.doneCriteria,
        hint: draft.hint,
        materials: draft.materials
      });
      if (after === before) {
        dialogError = "添加没有生效，请稍后再试。";
        announce(dialogError);
        onChange();
        return;
      }
      resetDialog();
      onChange();
    };

    return el(doc, "section", {
      class: "panel-dialog timeline-dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "timeline-add-title",
      "data-role": "timeline-add-panel"
    },
      el(doc, "p", { class: "kicker timeline-dialog__kicker" }, "添加到时间轴末尾"),
      el(doc, "h3", { id: "timeline-add-title", class: "panel-dialog__title" }, "添加一步"),
      dialogError
        ? el(doc, "p", {
          class: "notice notice--error",
          role: "alert",
          "data-role": "timeline-dialog-error"
        }, dialogError)
        : null,
      el(doc, "div", { class: "edit-grid" },
        el(doc, "label", { class: "field-label", for: "timeline-add-microtask" }, "小任务全称"),
        microInput,
        el(doc, "div", { class: "field field--inline" },
          el(doc, "label", { class: "field-label", for: "timeline-add-duration" }, "时长"),
          durationInput,
          el(doc, "span", { class: "field-suffix" }, "分钟")
        ),
        el(doc, "label", { class: "field-label", for: "timeline-add-criteria" }, "完成标准（可选）"),
        criteriaInput,
        el(doc, "label", { class: "field-label", for: "timeline-add-hint" }, "小提示（可选）"),
        hintInput,
        el(doc, "label", { class: "field-label", for: "timeline-add-materials" }, "手边材料（可选）"),
        materialsInput
      ),
      el(doc, "div", { class: "panel-dialog__actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          "data-action": "timeline-add-save",
          onClick: saveAdd
        }, "添加这一步"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "timeline-dialog-cancel",
          onClick: closeDialog
        }, "取消")
      )
    );
  }

  let filter = "all";
  const canEdit = card => card && ["pending", "active"].includes(card.status);

  function buildOverview(state, totals) {
    const queue = state.todayQueue;
    const remaining = queue.filter(canEdit).reduce((sum, c) => sum + c.durationMin, 0);
    const tabs = [["all", "全部"], ...Object.entries(STATUS_LABELS)];
    const rows = queue.flatMap((card, index) => {
      if (filter !== "all" && filter !== card.status) return [];
      return [el(doc, "li", { class: "task-row " + card.status },
        el(doc, "span", { class: "task-number" }, String(index + 1).padStart(2, "0")),
        el(doc, "button", { type: "button", class: "task-name",
          "data-action": "detail-" + index, onClick: () => openDetail(card) },
          el(doc, "strong", {}, card.microTask),
          el(doc, "small", {}, [card.sourceTask !== card.microTask && card.sourceTask,
            card.durationMin + " 分钟"].filter(Boolean).join(" · "))),
        el(doc, "span", { class: "task-status" }, statusLabel(card.status)),
        el(doc, "button", { class: "btn btn--soft btn--sm", type: "button",
          "data-action": "task-" + index, "aria-label": (canEdit(card) ? "编辑" : "查看") + card.microTask,
          onClick: () => canEdit(card) ? openEdit(card) : openDetail(card)
        }, canEdit(card) ? "编辑" : "查看")
      )];
    });
    return el(doc, "section", { class: "overview", "data-role": "overview" },
      el(doc, "div", { class: "overview-progress" },
        el(doc, "strong", {}, `已完成 ${state.completedCount} / ${queue.length} 项`),
        el(doc, "span", {}, `预计还需 ${remaining} 分钟 · 共 ${totals.totalMinutes} 分钟`),
        el(doc, "progress", { max: queue.length, value: state.completedCount, "aria-label": "完成进度" })),
      totals.overrunMinutes ? el(doc, "p", { class: "notice" }, `计划超出可用时间 ${totals.overrunMinutes} 分钟`) : null,
      el(doc, "div", { class: "filters" }, tabs.map(([key, label]) =>
        el(doc, "button", { type: "button", class: "btn btn--sm", "aria-pressed": String(filter === key),
          "data-action": "filter-" + key, onClick: () => { filter = key; onChange(); }
        }, label + " " + queue.filter(c => key === "all" || c.status === key).length))),
      rows.length ? el(doc, "ol", { class: "tasks-list" }, rows)
        : el(doc, "p", { class: "empty-list", role: "status" }, "当前筛选下没有任务。")
    );
  }

  function render(state) {
    if (state.route !== "timeline") {
      dialog = null;
      dialogEl = null;
      dialogError = "";
      editDraft = null;
      addDraft = null;
      return el(doc, "section", { class: "page", "data-role": "timeline-placeholder" });
    }

    const queue = Array.isArray(state.todayQueue) ? state.todayQueue : [];
    if (queue.length === 0) {
      resetDialog();
      return el(doc, "section", {
        class: "page timeline-page",
        "data-role": "timeline-page",
        "aria-labelledby": "timeline-title"
      },
        el(doc, "header", { class: "page-head" },
          el(doc, "div", {},
            el(doc, "p", { class: "kicker" }, "Focus Card · 时间轴"),
            el(doc, "h1", { id: "timeline-title", class: "input-title" }, "时间轴总览"),
            el(doc, "p", { class: "page-head__sub" }, "当前没有可查看的步骤，请回到输入页重新拆解。")
          )
        ),
        el(doc, "p", { class: "notice", role: "status", "data-role": "timeline-empty" },
          "还没有步骤。请返回输入页写下任务，由 AI 拆解成时间轴。")
      );
    }

    const editable = isTimelineEditable(state);
    const overview = state.overview;
    const allowEdit = index => editable || (overview && canEdit(queue[index]));
    const available = resolveAvailable(state);
    const totals = getTimelineTotals(queue, available);
    const spans = computeStepSpans(queue, available);

    // 弹层引用的步骤可能已被删除或已经离开可编辑状态 → 自动收起
    if (dialog) {
      const targetIndex = queue.findIndex((card) => card && card.id === dialog.cardId);
      if (dialog.type !== "add" && (targetIndex < 0 || (dialog.type === "edit" && !allowEdit(targetIndex)))) {
        resetDialog();
      }
    }

    const list = el(doc, "ol", {
      class: "timeline-list",
      "data-role": "timeline-list",
      "aria-label": editable ? "步骤时间轴（可拖动调整顺序）" : "步骤时间轴"
    }, spans.map((span, index) => buildItem(state, span, index, editable, queue.length)));

    let dialogNode = null;
    if (dialog?.type === "detail") {
      const index = queue.findIndex((card) => card && card.id === dialog.cardId);
      if (index >= 0) {
        dialogNode = buildDetailDialog(state, queue[index], spans[index], index, queue.length, allowEdit(index));
      }
    } else if (dialog?.type === "edit") {
      const index = queue.findIndex((card) => card && card.id === dialog.cardId);
      if (index >= 0 && allowEdit(index)) {
        dialogNode = buildEditDialog(state, queue[index], index, queue.length, editable);
      }
    } else if (dialog?.type === "add" && editable) {
      dialogNode = buildAddDialog(state);
    }

    const header = el(doc, "header", { class: "page-head" },
      el(doc, "div", {},
        el(doc, "p", { class: "kicker" }, "Focus Card · 时间轴"),
        el(doc, "h1", { id: "timeline-title", class: "input-title" }, overview ? "任务总览" : editable ? "先看看今天的时间轴" : "时间轴总览"),
        el(doc, "p", { class: "page-head__sub" },
          overview ? "点击任务名查看详情。未开始和进行中的任务可以随时编辑。" : editable
            ? "点时间轴上的任务查看详情，拖动下方列表中的卡片调整顺序。"
            : "进行中和未开始的任务仍可调整时长，已完成和跳过的任务已锁定。")
      )
    );

    const actions = editable
      ? el(doc, "div", { class: "timeline-actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--primary btn--large",
          "data-action": "start-focus",
          "data-autofocus": "true",
          onClick: () => store.startFocus()
        }, "开始执行"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--soft",
          "data-action": "timeline-add",
          onClick: openAdd
        }, "添加一步"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text",
          "data-action": "back-to-input",
          onClick: () => store.backToInput()
        }, "返回修改任务")
      )
      : el(doc, "div", { class: "timeline-actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--primary btn--large",
          "data-action": "close-timeline",
          "data-autofocus": "true",
          onClick: () => store.closeTimeline()
        }, state.currentIndex >= queue.length ? "返回总结" : "返回当前卡")
      );

    const receipt = state.plan?.receipt;
    const page = el(doc, "section", {
      class: "page timeline-page",
      "data-role": "timeline-page",
      "data-mode": editable ? "edit" : "execution"
    },
      header,
      el(doc, "div", { class: "view-switch" },
        [true, false].map(value => el(doc, "button", {
          type: "button", class: "btn btn--sm", "aria-pressed": String(Boolean(overview) === value),
          "data-action": value ? "show-overview" : "show-timeline",
          onClick: () => { filter = "all"; store.setOverview(value); }
        }, value ? "任务总览" : "时间轴"))),
      overview ? null : el(doc, "p", { class: "field-hint timeline-hint" },
        editable
          ? "悬停查看详情，拖动色块右边缘调整该任务时长。"
          : "悬停查看详情，拖动右边缘调整时长。"),
      state.notice
        ? el(doc, "p", { class: "notice", role: "status", "data-role": "timeline-notice" }, state.notice)
        : null,
      state.aiNotice
        ? el(doc, "p", { class: "notice", role: "status", "data-role": "timeline-ai-notice" }, state.aiNotice)
        : null,
      actions,
      receipt ? el(doc,"section",{class:"plan-explanation"},
        state.plan.brief ? el(doc,"p",{},state.plan.brief) : null,
        el(doc,"details",{},
          el(doc,"summary",{},"查看首次拆分的模型原文和调用记录"),
          el(doc,"p",{},[receipt.host,receipt.model || ("配置模型 "+receipt.requestedModel),
            new Date(receipt.at).toLocaleString("zh-CN"),receipt.tokens ? receipt.tokens+" tokens" : ""].filter(Boolean).join(" · ")),
          el(doc,"p",{},"服务商返回的编号 · "+(receipt.id || "未提供")),
          el(doc,"pre",{},receipt.raw)
        )) : null,
      overview ? buildOverview(state, totals) : [buildSummary(state, totals, available), list],
      dialogNode
    );

    dialogEl = dialog && dialogNode ? page.querySelector('[role="dialog"]') : null;
    return page;
  }

  return { render, resetPanels() { filter = "all"; resetDialog(); } };
}

export default createTimelinePage;
