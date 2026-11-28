// fake-phone-relay.ts 里的字对应的英文。左边是中文原文，右边是英文
import type { Phrases } from "./phrases.ts";

export const EN_PHONE_RELAY: Phrases = {
  "这次远程接手已经结束了": "This remote takeover has ended",
  "拖动滑块完成验证，再点「下一步」": "Drag the slider to verify, then tap “Next”",
  // 对话里的两张远程接手卡前面那句（fake-conversations.ts）
  "登录要过一个滑块验证，麻烦你在手机上来一下：": "Signing in needs a slider check. Could you handle it on your phone?",
  "验证过了，接着把值机办完了。": "The check passed, and I finished the check-in.",
  "值机网站要过一个滑块验证，我这边不能替你过，麻烦你在手机上来一下：": "The check-in site wants a slider check, which I can't do for you. Could you handle it on your phone?",
};
