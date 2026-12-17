import { el } from "./dom.js";
import { getTimelineTotals } from "../lib/timeline.js";

// 收尾卡（T3，T6；v1.2 需求 2 扩展庆祝完成任务）：
// 完成数、跳过数、AI 限时规划结语（complete / abundant / partial）、静态鼓励语、再来一轮、删除今日记录。
// AI 复盘在点击按钮并确认预览后才请求（D-043），未点“保存复盘”不落盘。
// v1.2：AI 拆解为唯一路径，收尾复盘区块始终显示；失败只明确提示“AI 暂不可用”，不回退规则。

export function buildEncouragement(completedCount) {
  return `今天已经启动了 ${completedCount} 次。完成比完美重要。`;
}

const CELEBRATE_OUTCOMES = ["complete", "partial", "abundant"];

function buildCelebration(doc, state) {
  const plan = state.plan && typeof state.plan === "object" ? state.plan : null;
  if (!plan) {
    return null;
  }
  const completed = Number.isFinite(Number(state.completedCount)) ? Number(state.completedCount) : 0;
  const skipped = Number.isFinite(Number(state.skippedCount)) ? Number(state.skippedCount) : 0;
  const rawAvailable = Number(plan.availableMinutes ?? state.settings?.availableMinutes);
  const available = Number.isFinite(rawAvailable) && rawAvailable > 0 ? Math.round(rawAvailable) : 0;
  const totals = getTimelineTotals(state.todayQueue, available);
  const freeMinutes = Math.max(0, available - totals.totalMinutes);
  const outcome = CELEBRATE_OUTCOMES.includes(plan.outcome) ? plan.outcome : null;
  const closingMessage = typeof plan.closingMessage === "string" ? plan.closingMessage.trim() : "";

  if (completed === 0 && skipped > 0) {
    return el(doc, "section", {
      class: "summary-celebrate summary-celebrate--soft",
      "data-role": "celebrate",
      "data-outcome": "skipped"
    },
      el(doc, "p", { class: "kicker" }, "这一轮"),
      el(doc, "h2", { class: "summary-celebrate__title", "data-role": "celebrate-title" }, "今天先到这里"),
      el(doc, "p", { class: "summary-celebrate__text", "data-role": "closing-message" },
        "这次跳过了所有步骤，没关系，下一次从更小的一步开始就好。")
    );
  }

  if (outcome === "partial") {
    return el(doc, "section", {
      class: "summary-celebrate summary-celebrate--soft",
      "data-role": "celebrate",
      "data-outcome": "partial"
    },
      el(doc, "p", { class: "kicker" }, "时间有限也没关系"),
      el(doc, "h2", { class: "summary-celebrate__title", "data-role": "celebrate-title" }, "今天先推进到这里"),
      closingMessage
        ? el(doc, "p", { class: "summary-celebrate__text", "data-role": "closing-message" }, closingMessage)
        : null,
      el(doc, "p", { class: "summary-celebrate__note" }, "没排进这次时间里的步骤不算失败，下次可以从这里接着来。")
    );
  }

  if (outcome === "complete" || outcome === "abundant") {
    const abundant = outcome === "abundant";
    return el(doc, "section", {
      class: "summary-celebrate",
      "data-role": "celebrate",
      "data-outcome": outcome
    },
      el(doc, "p", { class: "kicker" }, "按时间轴走到了最后一步"),
      el(doc, "h2", { class: "summary-celebrate__title", "data-role": "celebrate-title" }, "恭喜完成任务！"),
      closingMessage
        ? el(doc, "p", { class: "summary-celebrate__text", "data-role": "closing-message" }, closingMessage)
        : null,
      abundant && freeMinutes > 0
        ? el(doc, "p", { class: "summary-celebrate__free", "data-role": "free-minutes" },
          `还剩 ${freeMinutes} 分钟可以自由分配，做点喜欢的事或休息一下都可以。`)
        : abundant
          ? el(doc, "p", { class: "summary-celebrate__note", "data-role": "free-minutes" },
            "时间刚好用完，没有剩余的自由分配时间。")
          : null
    );
  }

  return null;
}

export function createSummaryPage({
  store,
  doc = document,
  requestAi = null,
  onChange = () => {},
  announce = () => {}
} = {}) {
  let reviewLoading = false;
  let reviewNotice = "";
  let lastStateRef = null;

  function resetLocal() {
    reviewLoading = false;
    reviewNotice = "";
  }

  async function generateReview(state) {
    if (typeof requestAi !== "function" || reviewLoading) {
      return;
    }
    reviewLoading = true;
    reviewNotice = "";
    onChange();
    announce("正在准备发送前预览。");
    const records = state.todayQueue.map((card) => ({
      sourceTask: card.sourceTask,
      microTask: card.microTask,
      status: card.status,
      skipReason: card.skipReason ?? ""
    }));
    let result = null;
    try {
      result = await requestAi("review", {
        completedCount: state.completedCount,
        skippedCount: state.skippedCount,
        records,
        sanitize: state.settings.sanitize !== false
      }, { title: "AI 收尾复盘" });
    } catch (error) {
      result = { ok: false, code: "network_error", message: "网络连接失败或 AI 代理未启动" };
    }
    reviewLoading = false;
    if (result && result.ok && result.data && result.data.summary && result.data.tomorrowFirstStep) {
      reviewNotice = "";
      store.setAiReview(result.data);
      return;
    }
    if (result && result.cancelled) {
      reviewNotice = "已取消发送，未调用 AI，也没有生成 AI 复盘。";
    } else {
      const raw = typeof result?.message === "string" && result.message.trim()
        ? result.message.trim().replace(/[。.!！]+$/u, "")
        : "请稍后再试";
      const code = result?.code || "";
      const guidance = code === "provider_not_configured" || code === "upstream_auth_error"
        ? "请到设置页填写或重置 AI 密钥后再试。"
        : "请稍后重试；如果是密钥问题，请到设置页重置 AI 密钥。";
      reviewNotice = `AI 暂不可用：${raw}。${guidance}收尾卡其他内容不受影响。`;
    }
    announce(reviewNotice);
    onChange();
  }

  function render(state) {
    if (lastStateRef !== state) {
      lastStateRef = state;
      if (state.route !== "focus" || state.todayQueue.length === 0) {
        resetLocal();
      }
    }
    const completed = Number.isFinite(Number(state.completedCount)) ? Number(state.completedCount) : 0;
    const skipped = Number.isFinite(Number(state.skippedCount)) ? Number(state.skippedCount) : 0;
    const encouragement = buildEncouragement(completed);
    const review = state.aiReview ?? null;
    const celebration = buildCelebration(doc, state);

    const reviewBlock = el(doc, "section", {
      class: "ai-review",
      "aria-labelledby": "ai-review-title",
      "data-role": "ai-review"
    },
      el(doc, "h2", { id: "ai-review-title", class: "ai-review__title" }, "AI 收尾复盘"),
      el(doc, "p", { class: "field-hint" },
        "可选。点“生成 AI 复盘”后会先展示将发送的脱敏文本，确认后才发送；失败不影响上面的统计，也不会用本地规则替代。"
      ),
      review
        ? el(doc, "div", { class: "ai-review__body", "data-role": "ai-review-body" },
          el(doc, "span", { class: "ai-badge", "data-role": "ai-review-badge" }, "AI 生成"),
          el(doc, "p", { class: "ai-review__summary", "data-role": "ai-review-summary" }, review.summary),
          el(doc, "p", { class: "ai-review__next", "data-role": "ai-tomorrow-step" },
            el(doc, "strong", {}, "明天第一小步："),
            review.tomorrowFirstStep
          ),
          review.savedAt
            ? el(doc, "p", { class: "ai-review__saved", role: "status", "data-role": "ai-review-saved" }, "已保存复盘到本地今日记录。")
            : el(doc, "div", { class: "ai-review__actions" },
              el(doc, "button", {
                type: "button",
                class: "btn btn--soft btn--sm",
                "data-action": "save-ai-review",
                onClick: () => {
                  store.saveAiReview();
                  announce("复盘已保存到本地。");
                }
              }, "保存复盘")
            )
        )
        : reviewLoading
          ? el(doc, "p", { class: "ai-review__loading", role: "status", "data-role": "ai-review-loading" },
            "正在准备 AI 复盘前预览，请稍候…"
          )
          : el(doc, "div", { class: "ai-review__actions" },
            el(doc, "button", {
              type: "button",
              class: "btn btn--soft btn--sm",
              "data-action": "generate-ai-review",
              disabled: typeof requestAi !== "function",
              onClick: () => generateReview(store.getState())
            }, "生成 AI 复盘")
          ),
      reviewNotice
        ? el(doc, "p", {
          class: "notice ai-review__notice",
          role: "status",
          "data-role": "ai-review-notice"
        }, reviewNotice)
        : null
    );

    return el(doc, "section", {
      class: "page summary-page",
      "data-role": "summary-page",
      "aria-labelledby": "summary-title"
    },
      el(doc, "header", { class: "page-head" },
        el(doc, "div", {},
          el(doc, "p", { class: "kicker" }, "这一轮先到这里"),
          el(doc, "h1", {
            id: "summary-title",
            class: "summary-title",
            tabindex: "-1",
            "data-autofocus": "true"
          }, "今日队列已走完"),
          el(doc, "p", { class: "page-head__sub" }, "不管完成还是跳过，你都认真看过今天要做的事了。")
        )
      ),
      el(doc, "div", { class: "summary-card" },
        el(doc, "div", { class: "summary-stats" },
          el(doc, "div", { class: "stat stat--completed" },
            el(doc, "span", { class: "stat__label" }, "完成"),
            el(doc, "strong", {
              class: "stat__value",
              "data-role": "completed-count"
            }, String(completed)),
            el(doc, "span", { class: "stat__unit" }, "张")
          ),
          el(doc, "div", { class: "stat stat--skipped" },
            el(doc, "span", { class: "stat__label" }, "跳过"),
            el(doc, "strong", {
              class: "stat__value",
              "data-role": "skipped-count"
            }, String(skipped)),
            el(doc, "span", { class: "stat__unit" }, "张")
          )
        ),
        celebration,
        el(doc, "p", {
          class: "summary-encouragement",
          "data-role": "encouragement"
        }, encouragement),
        el(doc, "div", { class: "summary-actions" },
          el(doc, "button", {
            type: "button",
            class: "btn btn--primary btn--large",
            "data-action": "new-round",
            onClick: () => store.startNewRound()
          }, "再来一轮"),
          el(doc, "button", {
            type: "button",
            class: "btn btn--text",
            "data-action": "delete-today",
            onClick: () => store.deleteToday()
          }, "删除今日记录")
        ),
        reviewBlock,
        el(doc, "p", { class: "privacy-note summary-note" },
          el(doc, "strong", {}, "这两个按钮会做什么："),
          "“再来一轮”清空这一轮的队列、时间轴与计数（包括未保存的 AI 复盘），把没排进今日队列的任务放回输入页文本域（没有就留空），确认后再让 AI 重新拆解；“删除今日记录”直接移除今天的队列、记录与已保存的 AI 复盘，并回到输入页。"
        )
      )
    );
  }

  return { render };
}

export default createSummaryPage;
