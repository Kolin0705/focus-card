// AI 发送前预览对话框（T6，D-043）：所有 AI 能力共用，由 app.js 统一做焦点陷阱与 Esc 取消。
import { waitingPanel } from "./motion.js";
import { el } from "./dom.js";

export const AI_CAPABILITY_TITLES = Object.freeze({
  breakdown: "AI 微任务拆解",
  hint: "AI 启动提示",
  review: "AI 收尾复盘"
});

export function capabilityTitle(capability) {
  return AI_CAPABILITY_TITLES[capability] ?? "AI 发送前预览";
}

export function describeRedactions(redactions) {
  const count = Array.isArray(redactions) ? redactions.length : 0;
  if (count <= 0) {
    return "没有识别到需要脱敏的内容；如包含姓名、学校等隐私，请先取消并自行删改。";
  }
  return `已脱敏 ${count} 处敏感信息，原文不会发送。`;
}

// flow: { capability, stage: "loading" | "preview" | "sending", previewText, redactions }
// handlers: { onConfirm, onCancel } —— 由 app.js 统一注入预览闸门的确认 / 取消逻辑
export function buildPreviewDialog(doc, flow, handlers = {}) {
  const { onConfirm = null, onCancel = null } = handlers || {};
  const title = flow.title || capabilityTitle(flow.capability);
  const stage = flow.stage;
  if (stage === "sending") return waitingPanel(doc,flow);
  const descText = stage === "loading"
    ? "正在准备发送前预览：只做脱敏预演，不会调用 AI。"
    : "下面是将发送给 AI 代理的文本（已按当前脱敏设置处理）。确认后才会调用模型。拆分原文和调用记录将随计划保存在本机。";

  const body = stage === "preview"
    ? [
        el(doc, "p", { class: "ai-preview__meta", "data-role": "ai-redaction-summary" }, describeRedactions(flow.redactions)),
        el(doc, "pre", {
          class: "ai-preview__text",
          tabindex: "0",
          "aria-label": "将发送给 AI 的文本预览",
          "data-role": "ai-preview-text"
        }, flow.previewText || "")
      ]
    : [
        el(doc, "p", {
          class: "ai-preview__status",
          role: "status",
          tabindex: "-1",
          "data-role": "ai-preview-status"
        }, "正在准备发送前预览…")
      ];

  const actions = stage === "preview"
    ? [
        el(doc, "button", {
          type: "button",
          class: "btn btn--primary btn--sm",
          "data-action": "confirm-ai-send",
          "data-autofocus": "true",
          onClick: typeof onConfirm === "function" ? onConfirm : undefined
        }, "确认发送"),
        el(doc, "button", {
          type: "button",
          class: "btn btn--text btn--sm",
          "data-action": "cancel-ai-send",
          onClick: typeof onCancel === "function" ? onCancel : undefined
        }, "取消，不发送")
      ]
    : stage === "loading"
      ? [
          el(doc, "button", {
            type: "button",
            class: "btn btn--text btn--sm",
            "data-action": "cancel-ai-send",
            onClick: typeof onCancel === "function" ? onCancel : undefined
          }, "取消")
        ]
      : [];

  return el(doc, "section", {
    class: "panel-dialog ai-preview",
    role: "dialog",
    "aria-modal": "true",
    tabindex: "-1",
    "aria-labelledby": "ai-preview-title",
    "aria-describedby": "ai-preview-desc",
    "aria-busy": stage === "loading" ? "true" : null,
    "data-role": "ai-preview-panel",
    "data-stage": stage,
    "data-capability": flow.capability
  },
    el(doc, "p", { class: "kicker ai-preview__kicker" }, "发送前预览"),
    el(doc, "h3", { id: "ai-preview-title", class: "panel-dialog__title" }, title),
    el(doc, "p", { id: "ai-preview-desc", class: "panel-dialog__desc" }, descText),
    body,
    actions.length > 0 ? el(doc, "div", { class: "panel-dialog__actions" }, actions) : null
  );
}

export default buildPreviewDialog;
