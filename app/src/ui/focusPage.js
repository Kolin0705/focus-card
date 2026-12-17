import { el } from "./dom.js";
import { trapTabKey } from "./keyboard.js";
import { getCurrentCard, getViewedCard, isTimelineEditable } from "../state/store.js";

const STATUS_LABELS = Object.freeze({
  pending: "未开始",
  active: "进行中",
  completed: "已完成",
  skipped: "已跳过"
});

function statusLabel(status) {
  return STATUS_LABELS[status] ?? "未开始";
}

// AI 不可用时的统一明确提示：说明“AI 暂不可用”的原因，并引导去设置页重置密钥（不回退本地规则）。
function aiUnavailableMessage(result, consequence = "") {
  const raw = typeof result?.message === "string" && result.message.trim()
    ? result.message.trim()
    : "请稍后再试";
  const message = raw.replace(/[。.!！]+$/u, "");
  const code = result?.code || "";
  const guidance = code === "provider_not_configured" || code === "upstream_auth_error"
    ? "请到设置页填写或重置 AI 密钥后再试。"
    : "请稍后重试；如果是密钥问题，请到设置页重置 AI 密钥。";
  return `AI 暂不可用：${message}。${guidance}${consequence}`;
}

function buildStepper(doc, status) {
  if (status === "skipped") {
    return el(doc, "p", { class: "state-note", "data-role": "state-note" }, "这一张已跳过，不记入完成数。");
  }
  const firstClass = status === "pending" ? "step step--current" : "step step--done";
  const secondClass = status === "pending"
    ? "step"
    : status === "active"
      ? "step step--current"
      : "step step--done";
  const thirdClass = status === "completed" ? "step step--done" : "step";
  const firstAriaCurrent = status === "pending" ? "step" : null;
  const ariaCurrent = status === "active" ? "step" : null;
  return el(doc, "ol", {
    class: "stepper",
    "aria-label": `当前状态：${statusLabel(status)}`
  },
    el(doc, "li", { class: firstClass, "aria-current": firstAriaCurrent },
      el(doc, "span", { class: "step-dot", "aria-hidden": "true" }),
      el(doc, "span", {}, "未开始")
    ),
    el(doc, "li", { class: secondClass, "aria-current": ariaCurrent },
      el(doc, "span", { class: "step-dot", "aria-hidden": "true" }),
      el(doc, "span", {}, "进行中")
    ),
    el(doc, "li", { class: thirdClass },
      el(doc, "span", { class: "step-dot", "aria-hidden": "true" }),
      el(doc, "span", {}, "完成")
    )
  );
}

function buildSidePanels(doc, card) {
  const materials = Array.isArray(card.materials) ? card.materials : [];
  return el(doc, "aside", { class: "side-panels", "aria-label": "卡片信息" },
    el(doc, "section", { class: "panel materials-panel", "aria-labelledby": "materials-title" },
      el(doc, "h2", { id: "materials-title", class: "panel__title" }, "手边材料"),
      el(doc, "ul", { class: "materials-list", "data-role": "materials" },
        materials.map((material) => el(doc, "li", {}, material))
      ),
      el(doc, "p", { class: "duration-row" },
        el(doc, "span", {}, "建议时长"),
        el(doc, "strong", {},
          String(card.durationMin),
          el(doc, "small", {}, "分钟")
        )
      )
    ),
    el(doc, "section", { class: "panel state-panel", "aria-labelledby": "state-title" },
      el(doc, "h2", { id: "state-title", class: "panel__title" }, "这一张走到哪了"),
      buildStepper(doc, card.status),
      el(doc, "p", { class: "state-note" }, "完成会记入完成数；跳过也是被允许的。")
    )
  );
}

export function createFocusPage({
  store,
  doc = document,
  onChange = () => {},
  announce = () => {},
  requestAi = null
}) {
  let panel = null;
  let panelCardId = null;
  let panelEl = null;
  let returnFocusAction = null;
  let panelError = "";
  let skipDraft = "";
  let editDraft = null;
  let regeneratingCardId = null;

  function resetPanel() {
    panel = null;
    panelCardId = null;
    panelEl = null;
    panelError = "";
    skipDraft = "";
    editDraft = null;
  }

  function openPanel(name, card) {
    resetPanel();
    panel = name;
    panelCardId = card.id;
    onChange();
  }

  function closePanel() {
    const closing = panel;
    resetPanel();
    if (closing === "skip" || closing === "stuck" || closing === "edit") {
      returnFocusAction = closing;
    } else {
      returnFocusAction = null;
    }
    onChange();
  }

  function consumeFocusReturn() {
    const action = returnFocusAction;
    returnFocusAction = null;
    return action;
  }

  function handleKeydown(event) {
    if (!event) {
      return;
    }
    // T4：对话框打开期间 Tab / Shift+Tab 在面板内循环（焦点陷阱）
    if (event.key === "Tab" && panel && panelEl) {
      trapTabKey(event, panelEl, doc);
      return;
    }
    if (event.key !== "Escape") {
      return;
    }
    if (panel) {
      if (typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      closePanel();
      return;
    }
    const state = store.getState();
    if (state.route !== "focus") {
      return;
    }
    if (state.viewingPrev) {
      store.goCurrent();
      return;
    }
    if (state.interrupted) {
      store.resumeCard();
    }
  }

  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", handleKeydown);
  }

  function buildSkipPanel(card) {
    let reasonInput;
    reasonInput = el(doc, "textarea", {
      id: "skip-reason",
      class: "textarea textarea--sm",
      rows: "2",
      placeholder: "为什么先跳过？（可不填）",
      "aria-label": "跳过原因（可选）",
      "data-autofocus": "true",
      onInput: (event) => {
        skipDraft = event?.target?.value ?? reasonInput.value;
      }
    });
    reasonInput.value = skipDraft;

    return el(doc, "section", {
      class: "panel-dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "skip-title",
      "data-role": "skip-panel"
    },
      el(doc, "h3", { id: "skip-title", class: "panel-dialog__title" }, "要跳过这一张吗？"),
      el(doc, "p", { class: "panel-dialog__desc" }, "跳过也是允许的，原因可以不写。"),
      el(doc, "label", { class: "field-label", for: "skip-reason" }, "跳过原因（可选）"),
      reasonInput,
      el(doc, "div", { class: "panel-dialog__actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          "data-action": "confirm-skip",
          onClick: () => {
            const reason = reasonInput.value;
            resetPanel();
            store.skipCard(reason);
          }
        }, "确认跳过"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "cancel-panel",
          onClick: closePanel
        }, "取消")
      )
    );
  }

  function buildStuckPanel(state, card) {
    const stuck = state.stuck ?? {};
    const hints = stuck.hints ?? [];
    const isLoading = Boolean(stuck.loading);
    const isFailed = Boolean(stuck.failed);
    const startAnother = () => {
      if (typeof requestAi !== "function") {
        store.setStuckFailure(aiUnavailableMessage({ code: "network_error", message: "AI 代理未启动或不可用" }, "可以稍后再试。"));
        onChange();
        return;
      }
      store.beginStuckHints();
      announce("AI 正在想更小的开始动作。");
      onChange();
      requestStuckFromAi(card);
    };

    return el(doc, "section", {
      class: "panel-dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "stuck-title",
      "data-role": "stuck-panel",
      "data-source": "ai",
      "data-loading": isLoading ? "true" : null,
      "data-failed": isFailed ? "true" : null
    },
      el(doc, "h3", { id: "stuck-title", class: "panel-dialog__title" }, "换一个更小的开始"),
      el(doc, "p", { class: "panel-dialog__desc" },
        isLoading
          ? "AI 正在想一个更小的开始，请稍候…"
          : isFailed
            ? "没有拿到更小的开始动作。"
            : "AI 给了几条更小的开始，选一条换上，先动起来 3–5 分钟就算启动。"
      ),
      !isLoading && !isFailed && hints.length > 0
        ? el(doc, "span", { class: "ai-badge", "data-role": "stuck-ai-badge" }, "AI 建议")
        : null,
      isLoading
        ? el(doc, "p", { class: "stuck-loading", role: "status", "data-role": "stuck-loading" },
          "AI 正在生成 2–3 个更小的替代动作…")
        : isFailed
          ? el(doc, "div", {
            class: "notice notice--error stuck-error",
            role: "alert",
            "data-role": "stuck-error"
          },
            el(doc, "p", { class: "stuck-error__text" }, stuck.notice || "AI 暂不可用，请稍后重试。"),
            el(doc, "div", { class: "stuck-error__actions" },
              el(doc, "button", {
                type: "button",
                class: "btn btn--soft btn--sm",
                "data-action": "retry-stuck",
                "data-autofocus": "true",
                onClick: startAnother
              }, "再试一次"),
              el(doc, "button", {
                type: "button",
                class: "btn btn--soft btn--sm",
                "data-action": "stuck-open-settings",
                onClick: () => {
                  resetPanel();
                  store.openSettings();
                }
              }, "去设置页重置 AI 密钥")
            )
          )
          : hints.length > 0
            ? el(doc, "ul", { class: "hint-list" },
              hints.map((hint, index) => el(doc, "li", {},
                el(doc, "button", {
                  type: "button",
                  class: "hint-option",
                  "data-action": "apply-hint",
                  "data-index": String(index),
                  "data-autofocus": index === 0 ? "true" : null,
                  onClick: () => {
                    resetPanel();
                    store.applyStuckHint(hint);
                  }
                },
                  el(doc, "span", { class: "hint-option__index" }, `换法 ${index + 1}`),
                  el(doc, "span", { class: "hint-option__text" }, hint)
                )
              ))
            )
            : el(doc, "p", { class: "panel-dialog__desc" }, "暂时没有更小的动作，先回到当前卡也行。"),
      el(doc, "div", { class: "panel-dialog__actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "cancel-panel",
          "data-autofocus": isLoading ? "true" : null,
          onClick: closePanel
        }, "取消")
      )
    );
  }

  function buildEditPanel(card) {
    const values = editDraft ?? {
      microTask: card.microTask,
      durationMin: String(card.durationMin),
      doneCriteria: card.doneCriteria,
      hint: card.hint ?? "",
      materials: (card.materials ?? []).join("、")
    };

    const microInput = el(doc, "textarea", {
      id: "edit-microtask",
      class: "textarea textarea--sm",
      rows: "2",
      "data-autofocus": "true"
    });
    microInput.value = values.microTask;

    const durationInput = el(doc, "input", {
      id: "edit-duration",
      class: "input input--number",
      type: "number",
      min: "1",
      step: "1"
    });
    durationInput.value = values.durationMin;

    const criteriaInput = el(doc, "textarea", {
      id: "edit-criteria",
      class: "textarea textarea--sm",
      rows: "2"
    });
    criteriaInput.value = values.doneCriteria;

    const hintInput = el(doc, "input", {
      id: "edit-hint",
      class: "input",
      type: "text"
    });
    hintInput.value = values.hint;

    const materialsInput = el(doc, "input", {
      id: "edit-materials",
      class: "input",
      type: "text",
      placeholder: "用顿号或逗号分隔"
    });
    materialsInput.value = values.materials;

    const saveEdit = () => {
      const draft = {
        microTask: microInput.value,
        durationMin: durationInput.value,
        doneCriteria: criteriaInput.value,
        hint: hintInput.value,
        materials: materialsInput.value
      };
      editDraft = draft;
      const microTask = draft.microTask.trim();
      const doneCriteria = draft.doneCriteria.trim();
      const durationValue = Number(draft.durationMin);

      if (!microTask || !doneCriteria || !Number.isFinite(durationValue) || durationValue <= 0) {
        panelError = "微任务、完成标准和至少 1 分钟的时长都要填好。";
        announce(panelError);
        onChange();
        return;
      }

      const patch = {
        microTask,
        durationMin: durationValue,
        doneCriteria
      };
      if (draft.hint.trim()) {
        patch.hint = draft.hint.trim();
      }
      if (draft.materials.trim()) {
        patch.materials = draft.materials;
      }
      resetPanel();
      store.editCard(patch);
    };

    return el(doc, "section", {
      class: "panel-dialog panel-dialog--edit",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "edit-title",
      "data-role": "edit-panel"
    },
      el(doc, "h3", { id: "edit-title", class: "panel-dialog__title" }, "编辑这张卡"),
      panelError
        ? el(doc, "p", { class: "notice notice--error", role: "alert", "data-role": "edit-error" }, panelError)
        : null,
      el(doc, "div", { class: "edit-grid" },
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "edit-microtask" }, "微任务文本"),
          microInput
        ),
        el(doc, "div", { class: "field field--inline" },
          el(doc, "label", { class: "field-label", for: "edit-duration" }, "建议时长"),
          durationInput,
          el(doc, "span", { class: "field-suffix" }, "分钟")
        ),
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "edit-criteria" }, "完成标准"),
          criteriaInput
        ),
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "edit-hint" }, "小提示"),
          hintInput
        ),
        el(doc, "div", { class: "field" },
          el(doc, "label", { class: "field-label", for: "edit-materials" }, "手边材料"),
          materialsInput
        )
      ),
      el(doc, "div", { class: "panel-dialog__actions" },
        el(doc, "button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          "data-action": "save-edit",
          onClick: saveEdit
        }, "保存修改"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "cancel-panel",
          onClick: closePanel
        }, "取消")
      )
    );
  }

  // ===== v1.2：AI 启动提示 / 重新生成 AI 卡（只用 AI，失败时明确提示不可用，不回退本地规则） =====

  async function requestStuckFromAi(card) {
    const settings = store.getState().settings;
    let result = null;
    try {
      result = await requestAi("hint", {
        card: {
          microTask: card.microTask,
          sourceTask: card.sourceTask,
          materials: Array.isArray(card.materials) ? card.materials : [],
          durationMin: card.durationMin,
          doneCriteria: card.doneCriteria,
          hint: card.hint ?? ""
        },
        sanitize: settings.sanitize !== false
      }, { title: "AI 启动提示" });
    } catch (error) {
      result = { ok: false, code: "network_error", message: "网络连接失败或 AI 代理未启动" };
    }
    if (panel !== "stuck" || panelCardId !== card.id) {
      return;
    }
    const current = getCurrentCard(store.getState());
    if (!current || current.id !== card.id) {
      resetPanel();
      onChange();
      return;
    }
    if (result && result.ok && result.data && Array.isArray(result.data.actions)
      && result.data.actions.length >= 2) {
      store.setAiStuckHints(result.data.actions);
      if (panel === "stuck") {
        announce(`AI 给出了 ${result.data.actions.length} 个更小的动作。`);
      }
      onChange();
      return;
    }
    let message;
    if (result && result.cancelled) {
      message = "已取消发送，本次没有调用 AI，也没有拿到更小的动作；可以点“再试一次”。";
    } else if (result && result.ok) {
      message = aiUnavailableMessage({ ok: false, message: "AI 返回的动作数量不足" }, "可以点“再试一次”。");
    } else {
      message = aiUnavailableMessage(result, "可以点“再试一次”。");
    }
    store.setStuckFailure(message);
    announce(message);
    onChange();
  }

  async function regenerateAiCard(card) {
    if (typeof requestAi !== "function" || regeneratingCardId) {
      return;
    }
    regeneratingCardId = card.id;
    onChange();
    const state = store.getState();
    let result = null;
    try {
      result = await requestAi("breakdown", {
        tasks: [card.microTask], single: true, context: card.sourceTask || "",
        availableMinutes: Math.max(1, Number(card.durationMin) || 10),
        energyLevel: state.settings.energyLevel,
        language: "zh-CN",
        sanitize: state.settings.sanitize !== false
      }, { title: "AI 重新生成这一张" });
    } catch (error) {
      result = { ok: false, code: "network_error", message: "网络连接失败或 AI 代理未启动" };
    }
    regeneratingCardId = null;
    const current = getCurrentCard(store.getState());
    if (!current || current.id !== card.id) {
      onChange();
      return;
    }
    if (result && result.ok && result.data && Array.isArray(result.data.cards)) {
      const list = result.data.cards;
      const match = list.find((item) => item && item.sourceTask === card.sourceTask) || list[0];
      const beforeState = store.getState();
      if (match) {
        const afterState = store.applyAiCardRegeneration(card.id, match);
        if (afterState !== beforeState) {
          onChange();
          return;
        }
      }
      store.setAiNotice(aiUnavailableMessage({ ok: false, message: "重新生成的结果无法使用" }, "已保留当前卡。"));
    } else if (result && result.cancelled) {
      store.setAiNotice("已取消发送，当前卡保持不变。");
    } else {
      store.setAiNotice(aiUnavailableMessage(result, "已保留当前卡。"));
    }
    onChange();
  }

  function renderReadOnly(state, card, cardIndex) {
    const materialsCard = card;
    panelEl = null;
    return el(doc, "section", {
      class: "page focus-page",
      "data-mode": "readonly",
      "data-role": "focus-page"
    },
      el(doc, "header", { class: "page-head" },
        el(doc, "div", {},
          el(doc, "h1", { id: "focus-title" }, "上一张卡 · 只读查看"),
          el(doc, "p", { class: "page-head__sub" }, "只看不改，当前进度和卡片状态不会被改变。")
        )
      ),
      state.notice && state.currentIndex === 0
        ? el(doc, "p", { class: "notice", role: "status", "data-role": "focus-notice" }, state.notice)
        : null,
      el(doc, "div", { class: "workspace" },
        el(doc, "section", {
          class: "focus-card focus-card--readonly",
          "aria-labelledby": "task-title"
        },
          el(doc, "div", { class: "card-top" },
            el(doc, "span", { class: "status-chip status-chip--readonly", "data-role": "status" },
              el(doc, "span", { class: "status-chip__dot", "aria-hidden": "true" }),
              `只读查看 · ${statusLabel(card.status)}`
            ),
            el(doc, "span", { class: "card-index", "data-role": "progress" }, `今日第 ${cardIndex + 1} 张`)
          ),
          el(doc, "div", { class: "card-meta" },
            el(doc, "p", { class: "kicker" }, "这一张已经过去"),
            card.aiGenerated ? el(doc, "span", { class: "ai-badge", "data-role": "ai-badge" }, "AI 生成") : null,
            el(doc, "span", { class: "duration-tag", "data-role": "duration" }, `${card.durationMin} 分钟`)
          ),
          el(doc, "h2", { id: "task-title", class: "task-title", "data-role": "microtask" }, card.microTask),
          el(doc, "div", { class: "done-block" },
            el(doc, "p", { class: "section-label" }, "做到这里就算完成"),
            el(doc, "p", { class: "criterion", "data-role": "criteria" },
              el(doc, "span", { class: "done-ring", "aria-hidden": "true" }),
              el(doc, "span", {}, card.doneCriteria)
            ),
            card.hint
              ? el(doc, "p", { class: "hint-box" },
                el(doc, "strong", {}, "小提示"),
                el(doc, "span", {}, card.hint)
              )
              : null
          ),
          el(doc, "div", { class: "actions actions--single" },
            el(doc, "button", {
              type: "button",
              class: "btn btn--primary",
              "data-action": "go-current",
              "data-autofocus": "true",
              onClick: () => store.goCurrent()
            }, "回到当前卡")
          )
        ),
        buildSidePanels(doc, materialsCard)
      )
    );
  }

  function renderCurrent(state, card, cardIndex) {
    const isPending = card.status === "pending";
    const primaryLabel = isPending ? `开始这 ${card.durationMin} 分钟` : "完成，下一张";
    const noPrev = state.currentIndex <= 0;

    const primaryButton = el(doc, "button", {
      type: "button",
      class: "btn btn--primary btn--large",
      "data-action": "primary",
      icon: isPending ? "play" : "check",
      disabled: !isPending && card.status !== "active",
      onClick: () => {
        resetPanel();
        if (isPending) {
          store.startCard();
        } else {
          store.completeCard();
        }
      }
    }, primaryLabel);

    const skipButton = el(doc, "button", {
      type: "button",
      class: "btn btn--soft",
      "data-action": "skip",
      onClick: () => {
        openPanel("skip", card);
        announce("已打开跳过确认面板。跳过原因可选，按 Esc 取消。");
      }
    }, "这张先跳过");

    const stuckButton = el(doc, "button", {
      type: "button",
      class: "btn btn--soft",
      "data-action": "stuck",
      onClick: () => {
        resetPanel();
        panel = "stuck";
        panelCardId = card.id;
        if (typeof requestAi !== "function") {
          store.beginStuckHints();
          store.setStuckFailure(aiUnavailableMessage({ code: "network_error", message: "AI 代理未启动或不可用" }, "可以稍后再试。"));
          announce("已打开更小的开始面板。AI 暂不可用，请稍后重试或到设置页重置 AI 密钥。");
          onChange();
          return;
        }
        store.beginStuckHints();
        announce("已打开更小的开始面板，AI 正在想更小的开始动作。按 Esc 取消。");
        onChange();
        requestStuckFromAi(card);
      }
    }, "卡住了，给我一个更小的开始");

    const interruptButton = el(doc, "button", {
      type: "button",
      class: "btn btn--text",
      "data-action": "interrupt",
      onClick: () => {
        resetPanel();
        store.interruptCard();
      }
    }, "我被打断了");

    const editButton = el(doc, "button", {
      type: "button",
      class: "btn btn--text",
      "data-action": "edit",
      onClick: () => {
        resetPanel();
        panel = "edit";
        panelCardId = card.id;
        editDraft = {
          microTask: card.microTask,
          durationMin: String(card.durationMin),
          doneCriteria: card.doneCriteria,
          hint: card.hint ?? "",
          materials: (card.materials ?? []).join("、")
        };
        onChange();
        announce("已打开编辑面板，可修改微任务、时长、完成标准、小提示与材料。按 Esc 取消。");
      }
    }, "编辑这张卡");

    const prevButton = el(doc, "button", {
      type: "button",
      class: "back-link",
      "data-action": "prev",
      disabled: noPrev,
      onClick: () => {
        resetPanel();
        store.goPrevView();
      }
    }, "返回上一张查看");

    const aiButtons = [];
    if (card.aiGenerated) {
      const isRegenerating = regeneratingCardId === card.id;
      aiButtons.push(
        el(doc, "button", {
          type: "button",
          class: "btn btn--text",
          "data-action": "regenerate-ai",
          disabled: isRegenerating || typeof requestAi !== "function",
          onClick: () => {
            resetPanel();
            regenerateAiCard(card);
          }
        }, isRegenerating ? "正在重新生成…" : "重新生成")
      );
    }
    if (isTimelineEditable(state)) {
      aiButtons.push(
        el(doc, "button", {
          type: "button",
          class: "btn btn--text",
          "data-action": "open-timeline",
          onClick: () => {
            resetPanel();
            store.openTimeline();
          }
        }, "查看时间轴")
      );
    }

    const children = [
      el(doc, "div", { class: "card-top" },
        el(doc, "span", { class: `status-chip status-chip--${card.status}`, "data-role": "status" },
          el(doc, "span", { class: "status-chip__dot", "aria-hidden": "true" }),
          statusLabel(card.status)
        ),
        el(doc, "span", { class: "card-index", "data-role": "progress" }, `今日第 ${cardIndex + 1} 张`)
      ),
      el(doc, "div", { class: "card-meta" },
        el(doc, "p", { class: "kicker" }, "现在只做这一步"),
        card.aiGenerated ? el(doc, "span", { class: "ai-badge", "data-role": "ai-badge" }, "AI 生成") : null,
        el(doc, "span", { class: "duration-tag", "data-role": "duration" }, `${card.durationMin} 分钟`)
      ),
      el(doc, "h2", { id: "task-title", class: "task-title", "data-role": "microtask" }, card.microTask),
      el(doc, "div", { class: "done-block" },
        el(doc, "p", { class: "section-label" }, "做到这里就算完成"),
        el(doc, "p", { class: "criterion", "data-role": "criteria" },
          el(doc, "span", { class: "done-ring", "aria-hidden": "true" }),
          el(doc, "span", {}, card.doneCriteria)
        ),
        card.hint
          ? el(doc, "p", { class: "hint-box" },
            el(doc, "strong", {}, "小提示"),
            el(doc, "span", {}, card.hint)
          )
          : null
      ),
      el(doc, "div", { class: "actions" },
        el(doc, "div", { class: "actions__main" },
          primaryButton,
          skipButton,
          stuckButton
        ),
        el(doc, "div", { class: "actions__aux" },
          interruptButton,
          editButton,
          aiButtons,
          prevButton
        )
      ),
      state.interrupted
        ? el(doc, "section", {
          class: "panel-inline",
          role: "status",
          "data-role": "interrupted-panel"
        },
          el(doc, "p", { class: "panel-inline__text" }, "记下了，这次打断不算失败。回来时就从这一张继续。"),
          el(doc, "button", {
            type: "button",
            class: "btn btn--primary btn--sm",
            "data-action": "resume",
            "data-autofocus": "true",
            onClick: () => store.resumeCard()
          }, "回到当前卡")
        )
        : null,
      card.hintUsed
        ? el(doc, "section", {
          class: "panel-inline panel-inline--soft",
          "data-role": "hint-used-panel"
        },
          el(doc, "p", { class: "panel-inline__text" }, "已用更小的开始动作替换这张卡。"),
          el(doc, "button", {
            type: "button",
            class: "btn btn--soft btn--sm",
            "data-action": "undo-stuck",
            onClick: () => store.backFromStuck(card.originalMicroTask)
          }, "撤销，回到原卡")
        )
        : null
    ];

    if (panel === "skip") {
      children.push(buildSkipPanel(card));
    } else if (panel === "stuck") {
      children.push(buildStuckPanel(state, card));
    } else if (panel === "edit") {
      children.push(buildEditPanel(card));
    }

    const page = el(doc, "section", {
      class: "page focus-page",
      "data-mode": "card",
      "data-role": "focus-page"
    },
      el(doc, "header", { class: "page-head" },
        el(doc, "div", {},
          el(doc, "h1", { id: "focus-title" }, "今天先完成这一张"),
          el(doc, "p", { class: "page-head__sub" }, "只处理眼前这一步，做完这一张再看下一张。")
        )
      ),
      state.notice && state.currentIndex === 0
        ? el(doc, "p", { class: "notice", role: "status", "data-role": "focus-notice" }, state.notice)
        : null,
      state.aiNotice
        ? el(doc, "p", { class: "notice", role: "status", "data-role": "ai-focus-notice" }, state.aiNotice)
        : null,
      el(doc, "div", { class: "workspace" },
        el(doc, "section", {
          class: "focus-card",
          "aria-labelledby": "task-title"
        }, children),
        buildSidePanels(doc, card)
      )
    );
    // T4：记录当前打开的对话框节点，供 Tab 焦点陷阱使用
    panelEl = panel ? page.querySelector('[role="dialog"]') : null;
    return page;
  }

  function render(state) {
    if (state.route !== "focus") {
      panelEl = null;
      return el(doc, "section", { class: "page" });
    }
    // 队列走完由 app.js 路由到收尾卡 summaryPage；这里只保留防御性空壳
    const finished = state.todayQueue.length === 0 || state.currentIndex >= state.todayQueue.length;
    if (finished && !state.viewingPrev) {
      return el(doc, "section", { class: "page", "data-role": "focus-finished" });
    }
    const card = getViewedCard(state);
    if (!card) {
      return el(doc, "section", { class: "page", "data-role": "focus-finished" });
    }
    if (panel && panelCardId !== card.id) {
      resetPanel();
    }
    if (state.viewingPrev) {
      return renderReadOnly(state, card, state.currentIndex - 1);
    }
    return renderCurrent(state, card, state.currentIndex);
  }

  function resetPanels() {
    resetPanel();
  }

  return { render, resetPanels, consumeFocusReturn };
}

export default createFocusPage;
