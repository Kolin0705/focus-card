// Privacy minimization before any text leaves the server for the LLM provider.
// Masks e-mail addresses, phone numbers, school names and personal-name forms with placeholders.
// Redactions only record { type, placeholder } — the original sensitive text is never echoed back.

export const PLACEHOLDERS = Object.freeze({
  email: "[邮箱]",
  phone: "[手机号]",
  landline: "[座机]",
  school: "[学校]",
  name: "[姓名]",
});

// Rule order matters: e-mail first (so digits inside it are not read as a phone number),
// then phone numbers, then school names, then name forms from explicit to contextual.
const RULES = [
  {
    type: "email",
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    placeholder: PLACEHOLDERS.email,
  },
  {
    type: "phone",
    pattern: /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)/g,
    placeholder: PLACEHOLDERS.phone,
  },
  {
    type: "landline",
    pattern: /(?<!\d)0\d{2,3}[-\s]?\d{7,8}(?!\d)/g,
    placeholder: PLACEHOLDERS.landline,
  },
  {
    // "北京师范大学" / "北京师范大学附属中学" / "xx学院" / "xx中学" / "xx小学";
    // "大学生" is protected by the negative lookahead so it is not treated as a school name.
    // Leading verbs/prepositions (在/读/考/准备考…) are kept outside the placeholder.
    type: "school",
    pattern: /[\u4e00-\u9fa5A-Za-z]{2,12}?(?:(?:大学|学院)(?!生)(?:附属(?:中学|小学))?|中学|小学)/g,
    placeholder: null,
    replace: (match) => {
      const lead = match.match(/^(?:准备考|准备|就读于|就读|来自|考上|考入|在读|在|读|考)/);
      if (!lead) return PLACEHOLDERS.school;
      return `${lead[0]}${PLACEHOLDERS.school}`;
    },
  },
  {
    // "我叫张三" / "名字：李四" / "姓名: 赵六" / "叫我王小明"
    type: "name",
    pattern: /(我叫|叫我|名字(?:是|叫)?|姓名(?:是|叫)?|称呼(?:是|叫)?)\s*[：:]?\s*[\u4e00-\u9fa5]{2,4}(?=$|[\s，,。.、；;:：!！?？)）])/gm,
    placeholder: null,
    replace: (match, prefix) => `${prefix}${PLACEHOLDERS.name}`,
  },
  {
    // "我是张三同学" / "我是李老师"
    type: "name",
    pattern: /(?:我是)[\u4e00-\u9fa5]{2,3}(?=同学|老师)/g,
    placeholder: null,
    replace: (match) => `我是${PLACEHOLDERS.name}`,
  },
  {
    // "张三同学" / "李同学" (avoid swallowing phrases such as 同班同学 / 男同学)
    type: "name",
    pattern: /(?<![\u4e00-\u9fa5])(?!(?:[同班个位名每这那男女老小新的了吗呢吧]|我们|你们|他们))[\u4e00-\u9fa5]{1,2}(?=同学)/g,
    placeholder: PLACEHOLDERS.name,
  },
  {
    // "王老师" / "李教授" style: surname-like 1–2 chars not preceded by Han text, or preceded by a verb like 请/找/问/给/等
    type: "name",
    pattern: /(?:(?<![\u4e00-\u9fa5])|(?<=[请找问给和跟与向对让等]))(?!(?:[请找问给和跟与向对让等同班个位名每这那男女老新大小很太真不没]|我们|你们|他们))[\u4e00-\u9fa5]{1,2}(?=老师|教授)/g,
    placeholder: PLACEHOLDERS.name,
  },
];

/**
 * Sanitize a single text.
 * @param {string} text
 * @returns {{ sanitizedText: string, redactions: Array<{type: string, placeholder: string}> }}
 */
export function sanitizeText(text) {
  const input = typeof text === "string" ? text : "";
  const redactions = [];
  let output = input;
  for (const rule of RULES) {
    if (rule.replace) {
      output = output.replace(rule.pattern, (...args) => {
        redactions.push({ type: rule.type, placeholder: PLACEHOLDERS[rule.type] });
        return rule.replace(...args);
      });
    } else {
      output = output.replace(rule.pattern, () => {
        redactions.push({ type: rule.type, placeholder: rule.placeholder });
        return rule.placeholder;
      });
    }
  }
  return { sanitizedText: output, redactions };
}

/** Count redactions by type, e.g. { email: 1, phone: 1 } (helper for docs / tests). */
export function summarizeRedactions(redactions) {
  const summary = {};
  for (const item of redactions || []) {
    summary[item.type] = (summary[item.type] || 0) + 1;
  }
  return summary;
}
