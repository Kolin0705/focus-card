import { themes } from "../lib/themes.js";
import { el } from "./dom.js";

export function themePicker(doc, settings, select) {
  return el(doc,"section",{class:"settings-section appearance","aria-labelledby":"theme-heading"},
    el(doc,"h2",{class:"panel__title",id:"theme-heading"},"外观"),
    el(doc,"p",{class:"field-hint"},settings.highContrast
      ? "高对比度已开启。关闭后会显示你选择的主题。"
      : "点选即可换色，偏好会保存在当前浏览器。"),
    el(doc,"div",{class:"palettes",role:"group","aria-labelledby":"theme-heading"},
      themes.map(([id,name])=>el(doc,"button",{
        class:"palette",type:"button","data-action":"theme-"+id,
        "aria-pressed":String(settings.theme===id),onClick:()=>select(id)
      },
        el(doc,"span",{class:"swatch","data-theme":id,"aria-hidden":"true"},
          el(doc,"i",{}),el(doc,"i",{}),el(doc,"i",{})),
        el(doc,"span",{},name),
        el(doc,"span",{class:"pick","aria-hidden":"true"},settings.theme===id?"✓":"")
      ))
    )
  );
}
