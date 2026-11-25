// 复制一段文字到剪贴板（聊天里每条消息的"复制"、语音气泡的"复制文字"、Debug 工具集、备份页、数据源详情共用）：
// 先用 navigator.clipboard；两个 App 的网页里（鸿蒙 ArkWeb、安卓 WebView）、http 页面上它可能没有或被拒，
// 就退回选中文字的老办法：临时放一个看不见的文本框，选中，execCommand("copy")。

/** 复制一段文字：成了回 true；clipboard 不行时退回老办法，老办法也不行回 false */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // ArkWeb、http 页面上 clipboard 可能被拒：走老办法
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
