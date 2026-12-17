export const themes = [
  ["berry","蓝莓云朵","#f5f5ff"], ["peach","白桃气泡","#fff8f6"],
  ["mint","薄荷苏打","#f3faf7"], ["vanilla","奶油布丁","#faf6ed"],
  ["candy","糖果积木","#f8f7f2"], ["night","午夜星河","#171827"]
];
export const themeFor = (id, fallback) => themes.find(t=>t[0]===id)
  ?? themes.find(t=>t[0]===fallback) ?? themes[0];
