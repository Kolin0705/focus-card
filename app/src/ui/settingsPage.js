import { themePicker } from "./themePicker.js";
import { el } from "./dom.js";
import { trapTabKey } from "./keyboard.js";

// 设置页（T3 / T4 / T6；v1.2 需求 1 改版）：
// 字号三档、高对比度开关、发送前脱敏开关、AI 密钥（填写 / 保存 / 重置，只存本机）、
// 清空本地数据（二次确认）、AI 使用说明与隐私说明。
export const FONT_OPTIONS = Object.freeze([
  { value: "small", label: "小" },
  { value: "medium", label: "中" },
  { value: "large", label: "大" }
]);

export function createSettingsPage({
  store,
  doc = document,
  onChange = () => {},
  onClearAll = null,
  announce = () => {},
  requestAi,
  aiKeyStore = null
} = {}) {
  let confirmingClear = false;
  let panelEl = null;
  let returnFocusAction = null;
  let keyDraft = "";
  let testing = false;
  async function verifyModel() {
    if (testing) return;
    if (keyDraft.trim()) {
      keyNotice = "请先保存新密钥，再测试。";
      keyNoticeError = true;
      onChange();
      return;
    }
    testing = true;
    const result = await requestAi("breakdown", {tasks:["给新生做三分钟读书分享。书已读完，选的是《乡土中国》的差序格局，不能用幻灯片。"],availableMinutes:10,
      energyLevel:"medium",sanitize:true}, {title:"测试模型连接 · 会消耗一次调用额度"});
    testing = false;
    keyNoticeError = !result?.ok && !result?.cancelled;
    keyNotice = result?.cancelled ? "已取消测试。" : result?.ok ?
      `${result.data.model} 调用成功，返回 ${result.data.cards.length} 个节点：${result.data.cards.map(c=>c.microTask).join(" → ")} · 服务商编号 ${result.data.receipt?.id || "未提供"}` :
      (result?.message || "连接测试失败");
    announce(keyNotice);
    onChange();
  }
  let keyNotice = "";
  let keyNoticeError = false;

  function consumeFocusReturn() {
    const action = returnFocusAction;
    returnFocusAction = null;
    return action;
  }

  function keyStatusText() {
    if (!aiKeyStore) {
      return "当前使用服务端默认密钥。";
    }
    const degraded = typeof aiKeyStore.isDegraded === "function" && aiKeyStore.isDegraded();
    if (aiKeyStore.hasKey()) {
      return degraded
        ? `当前使用本机密钥：${aiKeyStore.maskedKey()}（本机存储不可用，刷新后会丢失）`
        : `当前使用本机密钥：${aiKeyStore.maskedKey()}`;
    }
    return degraded
      ? "当前未保存本机密钥（使用服务端默认密钥）；本机存储不可用，保存的密钥只在当前页面内有效。"
      : "当前未保存本机密钥（使用服务端默认密钥）。";
  }

  function saveAiKey() {
    if (!aiKeyStore) {
      keyNoticeError = true;
      keyNotice = "当前环境无法保存本机密钥，请稍后再试。";
      announce(keyNotice);
      onChange();
      return;
    }
    const result = aiKeyStore.save(keyDraft);
    if (!result || !result.ok) {
      keyNoticeError = true;
      keyNotice = result?.message || "AI 密钥格式不正确。";
      announce(keyNotice);
      onChange();
      return;
    }
    keyNoticeError = false;
    keyDraft = "";
    keyNotice = result.degraded
      ? `已保存 AI 密钥（${result.masked}），但本机存储不可用，刷新后会丢失。`
      : `已保存 AI 密钥（${result.masked}），之后正式发送时会放进请求头发给同源 AI 代理。`;
    announce(keyNotice);
    onChange();
  }

  function resetAiKey() {
    if (!aiKeyStore) {
      keyNoticeError = true;
      keyNotice = "当前环境没有可重置的本机密钥。";
      announce(keyNotice);
      onChange();
      return;
    }
    const had = aiKeyStore.hasKey();
    aiKeyStore.clear();
    keyDraft = "";
    keyNoticeError = false;
    keyNotice = had
      ? "已重置：本机保存的 AI 密钥已清除，之后改用服务端默认密钥。"
      : "本机没有保存自定义密钥，已保持使用服务端默认密钥。";
    announce(keyNotice);
    onChange();
  }

  function handleKeydown(event) {
    if (!event) {
      return;
    }
    if (event.key === "Tab" && confirmingClear && panelEl) {
      trapTabKey(event, panelEl, doc);
      return;
    }
    if (event.key !== "Escape") {
      return;
    }
    const state = store.getState();
    if (state.route !== "settings" || !confirmingClear) {
      return;
    }
    if (typeof event.preventDefault === "function") {
      event.preventDefault();
    }
    confirmingClear = false;
    panelEl = null;
    returnFocusAction = "ask-clear-all";
    onChange();
  }

  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", handleKeydown);
  }

  function closeSettings() {
    confirmingClear = false;
    panelEl = null;
    store.closeSettings();
  }

  function render(state) {
    if (state.route !== "settings") {
      confirmingClear = false;
      panelEl = null;
      return el(doc, "section", { class: "page", "data-role": "settings-placeholder" });
    }

    const settings = state.settings;

    const fontRadios = FONT_OPTIONS.map((option) => el(doc, "label", {
      class: `segmented__option${settings.fontSize === option.value ? " is-selected" : ""}`,
      "data-role": `font-option-${option.value}`
    },
      el(doc, "input", {
        type: "radio",
        name: "fontSize",
        value: option.value,
        class: "segmented__input",
        "data-action": `font-${option.value}`,
        "aria-label": `字号：${option.label}`,
        checked: settings.fontSize === option.value,
        onChange: () => {
          store.updateSettings({ fontSize: option.value });
        }
      }),
      el(doc, "span", { class: "segmented__label" }, option.label)
    ));

    const contrastToggle = el(doc, "input", {
      id: "setting-high-contrast",
      type: "checkbox",
      class: "switch-row__input",
      "data-action": "toggle-contrast",
      "data-role": "high-contrast-toggle",
      onChange: (event) => {
        const target = event?.target ?? contrastToggle;
        store.updateSettings({ highContrast: Boolean(target.checked) });
      }
    });
    contrastToggle.checked = Boolean(settings.highContrast);

    const sanitizeToggle = el(doc, "input", {
      id: "setting-ai-sanitize",
      type: "checkbox",
      class: "switch-row__input",
      "data-action": "toggle-ai-sanitize",
      "data-role": "ai-sanitize-toggle",
      onChange: (event) => {
        const target = event?.target ?? sanitizeToggle;
        store.updateSettings({ sanitize: Boolean(target.checked) });
      }
    });
    sanitizeToggle.checked = settings.sanitize !== false;

    const keyInput = el(doc, "input", {
      id: "ai-key-input",
      name: "aiKey",
      type: "password",
      class: "input ai-key__input",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: "粘贴 8–256 位 AI 密钥；留空则使用服务端默认密钥",
      "aria-describedby": "ai-key-status",
      "data-role": "ai-key-input",
      onInput: (event) => {
        keyDraft = String(event?.target?.value ?? keyInput.value ?? "");
      }
    });
    keyInput.value = keyDraft;

    const clearPanel = confirmingClear
      ? el(doc, "section", {
        class: "panel-dialog settings-confirm",
        role: "alertdialog",
        "aria-modal": "true",
        "aria-labelledby": "clear-confirm-title",
        "aria-describedby": "clear-confirm-desc",
        "data-role": "clear-confirm-panel"
      },
        el(doc, "h3", { id: "clear-confirm-title", class: "panel-dialog__title" }, "确认清空本地数据？"),
        el(doc, "p", { id: "clear-confirm-desc", class: "panel-dialog__desc" },
          "今日队列、时间轴、完成与跳过记录、跳过原因、AI 复盘、偏好设置和本机保存的 AI 密钥都会被删除，且无法恢复。"
        ),
        el(doc, "div", { class: "panel-dialog__actions" },
          el(doc, "button", {
            type: "button",
            class: "btn btn--primary btn--sm",
            "data-action": "confirm-clear-all",
            "data-autofocus": "true",
            onClick: () => {
              confirmingClear = false;
              panelEl = null;
              keyDraft = "";
              keyNotice = "";
              keyNoticeError = false;
              if (typeof onClearAll === "function") {
                onClearAll();
              } else {
                store.clearAllData();
              }
            }
          }, "确认清空"),
          el(doc, "button", {
            type: "button",
            class: "btn btn--text btn--sm",
            "data-action": "cancel-clear-all",
            onClick: () => {
              confirmingClear = false;
              panelEl = null;
              returnFocusAction = "ask-clear-all";
              onChange();
            }
          }, "取消")
        )
      )
      : null;

    const page = el(doc, "section", {
      class: "page settings-page",
      "data-role": "settings-page",
      "aria-labelledby": "settings-title"
    },
      el(doc, "header", { class: "page-head settings-head" },
        el(doc, "div", {},
          el(doc, "p", { class: "kicker" }, "设置"),
          el(doc, "h1", {
            id: "settings-title",
            class: "settings-title",
            tabindex: "-1",
            "data-autofocus": "true"
          }, "让界面更合你的眼睛"),
          el(doc, "p", { class: "page-head__sub" }, "这些偏好只保存在这台设备的浏览器里。")
        ),
        el(doc, "button", {
          type: "button",
          class: "back-link",
          "data-action": "close-settings",
          onClick: closeSettings
        }, "返回今日焦点")
      ),
      el(doc, "div", { class: "settings-card" },
        themePicker(doc,settings,theme=>store.updateSettings({theme})),
        el(doc, "section", {
          class: "settings-section",
          "aria-labelledby": "settings-font-title",
          "data-role": "settings-font"
        },
          el(doc, "h2", { id: "settings-font-title", class: "panel__title" }, "字号"),
          el(doc, "p", { class: "field-hint" }, "整页文字大小，三档可选，立即生效。"),
          el(doc, "div", {
            class: "segmented",
            role: "radiogroup",
            "aria-labelledby": "settings-font-title"
          }, fontRadios)
        ),
        el(doc, "section", {
          class: "settings-section",
          "aria-labelledby": "settings-contrast-title",
          "data-role": "settings-contrast"
        },
          el(doc, "h2", { id: "settings-contrast-title", class: "panel__title" }, "高对比度"),
          el(doc, "p", { class: "field-hint" }, "加深文字、边框与强调色，在强光下更容易看清。"),
          el(doc, "label", { class: "switch-row", for: "setting-high-contrast" },
            contrastToggle,
            el(doc, "span", { class: "switch-row__label" }, "开启高对比度")
          )
        ),
        el(doc, "section", {
          class: "settings-section settings-ai",
          "aria-labelledby": "settings-ai-title",
          "data-role": "settings-ai"
        },
          el(doc, "h2", { id: "settings-ai-title", class: "panel__title" }, "AI 拆解"),
          el(doc, "p", { class: "field-hint" },
            "默认使用智谱 GLM-4.7，若启动时加载了 .env 则按文件配置。发送前请核对预览中的模型和域名。测试会调用一次真实模型，不改变任务列表。"
          ),
          el(doc, "label", { class: "switch-row", for: "setting-ai-sanitize" },
            sanitizeToggle,
            el(doc, "span", { class: "switch-row__label" }, "发送前脱敏（姓名、学校、邮箱、电话等替换为占位符）")
          ),
          el(doc, "div", {
            class: "ai-key",
            "aria-labelledby": "settings-ai-key-title",
            "data-role": "settings-ai-key"
          },
            el(doc, "h3", { id: "settings-ai-key-title", class: "ai-key__title" }, "AI 密钥（可选，只存本机）"),
            el(doc, "p", {
              id: "ai-key-status",
              class: "field-hint ai-key__status",
              "data-role": "ai-key-status"
            }, keyStatusText()),
            el(doc, "div", { class: "field ai-key__field" },
              el(doc, "label", { class: "field-label", for: "ai-key-input" }, "填写新的 AI 密钥"),
              keyInput
            ),
            el(doc, "div", { class: "ai-key__actions" },
              el(doc, "button", {
                type: "button",
                class: "btn btn--primary btn--sm",
                "data-action": "save-ai-key",
                onClick: saveAiKey
              }, "保存密钥"),
              el(doc,"button",{type:"button",class:"btn btn--soft btn--sm","data-action":"test-model",
                disabled:testing,onClick:verifyModel},testing ? "测试中…" : "测试 AI 拆分"),
              el(doc, "button", {
                type: "button",
                class: "btn btn--soft btn--sm",
                "data-action": "reset-ai-key",
                onClick: resetAiKey
              }, "重置密钥（清除本机密钥）")
            ),
            keyNotice
              ? el(doc, "p", {
                class: `notice${keyNoticeError ? " notice--error" : ""} ai-key__notice`,
                role: keyNoticeError ? "alert" : "status",
                "data-role": "ai-key-notice"
              }, keyNotice)
              : null,
            el(doc, "p", { class: "field-hint" },
              "密钥只保存在本机浏览器 localStorage，仅随正式发送请求的 x-llm-api-key 请求头传给同源代理，不会出现在预览文本里；留空或重置后使用服务端默认密钥。")
          ),
          el(doc, "div", { class: "ai-flow", "data-role": "ai-data-flow" },
            el(doc, "p", { class: "ai-flow__title" }, "AI 使用说明与数据流向"),
            el(doc, "ul", { class: "privacy-list" },
              el(doc, "li", {}, "只有你在“发送前预览”里点确认后，才会把脱敏后的任务/卡片文本发送到同源的 /api/* 代理。"),
              el(doc, "li", {}, "代理负责调用模型、校验 JSON 结构并限制频率与每日次数；前端默认不包含任何密钥。"),
              el(doc, "li", {}, "AI 拆解会把任务、可用时间与精力状态一起发给模型：能在可用时间内完成时会排到最后一步并祝贺完成任务；时间充裕时会提示还剩多少分钟可以自由分配；做不完时只排能完成的几步。"),
              el(doc, "li", {}, "AI 不可用、超时、密钥失效或返回不符合要求时，页面会明确提示“AI 暂不可用”，并引导你到设置页重置 AI 密钥，不会用本地规则替代。")
            )
          )
        ),
        el(doc, "section", {
          class: "settings-section settings-section--danger",
          "aria-labelledby": "settings-clear-title",
          "data-role": "settings-clear"
        },
          el(doc, "h2", { id: "settings-clear-title", class: "panel__title" }, "清空本地数据"),
          el(doc, "p", { class: "field-hint" },
            "删除今日队列、时间轴与记录，清空本机保存的 AI 密钥，并把字号、高对比度等偏好恢复默认。操作前会再确认一次，清空后回到输入页。"
          ),
          el(doc, "button", {
            type: "button",
            class: "btn btn--soft btn--sm",
            "data-action": "ask-clear-all",
            onClick: () => {
              confirmingClear = true;
              onChange();
              announce("已打开清空确认面板。清空会删除今日队列与记录、本机 AI 密钥并恢复默认偏好，按 Esc 取消。");
            }
          }, "清空本地数据"),
          clearPanel
        ),
        el(doc, "section", {
          class: "settings-section",
          "aria-labelledby": "settings-privacy-title",
          "data-role": "settings-privacy"
        },
          el(doc, "h2", { id: "settings-privacy-title", class: "panel__title" }, "隐私说明"),
          el(doc, "ul", { class: "privacy-list" },
            el(doc, "li", {}, "今日队列、时间轴与完成记录只保存在本机浏览器的 IndexedDB；字号、高对比度、可用时间与 AI 密钥等偏好只保存在本机 localStorage。"),
            el(doc, "li", {}, "每次 AI 拆解、启动提示或收尾复盘前都会展示脱敏后的将发送文本，取消则不调用 AI。"),
            el(doc, "li", {}, "刷新或重新打开页面会自动恢复今日进度；用“删除今日记录”或“清空本地数据”可立即移除本机保存的内容（包括已保存的 AI 复盘与本机 AI 密钥）。")
          )
        )
      )
    );

    // T4：记录清空确认面板节点，供 Tab 焦点陷阱使用
    panelEl = confirmingClear ? page.querySelector('[data-role="clear-confirm-panel"]') : null;
    return page;
  }

  return { render, consumeFocusReturn };
}

export default createSettingsPage;
