import { motion } from '@kit.MultimodalAwarenessKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { AppSettings, DOMAIN, TAG } from '../common/AppSettings';
import { HandFollow, HandSensor, SUBSCRIBED, UNSUPPORTED } from './HandFollow';

/**
 * 智感握姿（票 486）的系统那一头：@kit.MultimodalAwarenessKit 的 motion.on / off('holdingHandChanged')（API 20 起），
 * 要 ohos.permission.DETECT_GESTURE（system_grant，只在 module.json5 里声明，不弹框）。
 * 系统里没有这个能力（canIUse 说没有）、订阅时抛 801，都当这台手机不支持。订上、退订的规矩在 HandFollow.ets
 */
const MOTION_SYSCAP = 'SystemCapability.MultimodalAwareness.Motion';

/** 系统抛的错误码；不是系统的错误（比如这个接口根本没有）当 -1 */
function errorCode(e: BusinessError): number {
  return typeof e.code === 'number' ? e.code : -1;
}

class MotionHandSensor implements HandSensor {
  private callback: ((status: motion.HoldingHandStatus) => void) | undefined = undefined;

  subscribe(onStatus: (status: number) => void): number {
    if (!canIUse(MOTION_SYSCAP)) {
      return UNSUPPORTED;
    }
    const callback = (status: motion.HoldingHandStatus): void => {
      onStatus(status as number);
    };
    try {
      motion.on('holdingHandChanged', callback);
      this.callback = callback;
      return SUBSCRIBED;
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'holding hand subscribe failed: %{public}s', JSON.stringify(e));
      return errorCode(e as BusinessError);
    }
  }

  unsubscribe(): void {
    const callback = this.callback;
    this.callback = undefined;
    if (callback === undefined) {
      return;
    }
    try {
      motion.off('holdingHandChanged', callback);
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'holding hand unsubscribe failed: %{public}s', JSON.stringify(e));
    }
  }
}

/** 整个页面一份（Index.ets 建）：开关读写 App 的偏好，样子变了经 push 推给二狗的网页 */
export function createHoldingHand(settings: AppSettings, push: (json: string) => void): HandFollow {
  return new HandFollow(new MotionHandSensor(), () => settings.holdingHandFollow(),
    (on: boolean) => settings.setHoldingHandFollow(on), push,
    (text: string) => hilog.info(DOMAIN, TAG, '%{public}s', text));
}
