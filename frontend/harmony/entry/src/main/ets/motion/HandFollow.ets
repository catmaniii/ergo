/**
 * 智感握姿（票 486）：二狗按钮跟着握手机的手换边。这一份不 import 东西（测试整个拿去跑，frontend/test/harmony.test.ts），
 * 系统那一头（motion.on / off('holdingHandChanged')）在 HoldingHand.ets 里，经 HandSensor 交进来。
 * - 开关开着、App 在前台时订阅握持手的变化；切到后台、开关关掉时退订（退订了就不知道握的是哪只手：hand 回到 none）；
 * - 系统报的换成网页认的三种（handOf）：只有左手握是 left，右手握是 right，双手握、没握着、不知道都是 none——
 *   网页那边 left 摆左下角，别的都在右下角；
 * - 订阅时系统抛 801（这台手机不支持）：记下"不支持"，这次 App 跑着就不再订（开关在网页设置里灰着）；别的错误写一条日志，
 *   下次回到前台再试；
 * - 样子（supported、enabled、hand）变了经 push 推给二狗的网页（window.__ergoHand），网页开场经原生桥 holdingHand() 自己取。
 * 开关存在 App 的偏好里（common/AppSettings.ets 的 holdingHandFollow），默认开。
 */

/** 系统的握持手（motion.HoldingHandStatus 的值）：左手握、右手握；另有没握着 0、双手握 3、不知道 16，都算 none */
const LEFT_HAND_HELD = 1;
const RIGHT_HAND_HELD = 2;

/** 订阅回的：订上了 */
export const SUBSCRIBED = 0;
/** 订阅回的：这台手机不支持（系统抛 801，或者系统里没有这个能力） */
export const UNSUPPORTED = 801;

/** 网页认的三种 */
export const HAND_LEFT = 'left';
export const HAND_RIGHT = 'right';
export const HAND_NONE = 'none';

/** 系统那一头：订上握持手的变化（回 SUBSCRIBED、UNSUPPORTED 或别的错误码）、退订 */
export interface HandSensor {
  subscribe(onStatus: (status: number) => void): number;
  unsubscribe(): void;
}

/** 系统报的握持手换成网页认的：只有左手握是 left、右手握是 right，别的（双手握、没握着、不知道）都是 none */
export function handOf(status: number): string {
  if (status === LEFT_HAND_HELD) {
    return HAND_LEFT;
  }
  if (status === RIGHT_HAND_HELD) {
    return HAND_RIGHT;
  }
  return HAND_NONE;
}

/** 交给网页的样子 {"supported", "enabled", "hand"} */
export class HandState {
  supported: boolean;
  enabled: boolean;
  hand: string;

  constructor(supported: boolean, enabled: boolean, hand: string) {
    this.supported = supported;
    this.enabled = enabled;
    this.hand = hand;
  }
}

export class HandFollow {
  private sensor: HandSensor;
  /** 开关开没开（读偏好） */
  private enabledNow: () => boolean;
  /** 拨开关（写偏好） */
  private saveEnabled: (on: boolean) => void;
  /** 样子变了推给二狗的网页 */
  private push: (json: string) => void;
  private log: (text: string) => void;
  private foreground: boolean = false;
  private subscribed: boolean = false;
  /** 订阅时系统说这台手机不支持（这次 App 跑着就不再订） */
  private unsupported: boolean = false;
  private hand: string = HAND_NONE;
  /** 上次推给网页的（一样的不再推） */
  private told: string = '';

  constructor(sensor: HandSensor, enabledNow: () => boolean, saveEnabled: (on: boolean) => void, push: (json: string) => void,
    log: (text: string) => void) {
    this.sensor = sensor;
    this.enabledNow = enabledNow;
    this.saveEnabled = saveEnabled;
    this.push = push;
    this.log = log;
  }

  /** App 到前台、后台（Index.ets 的 onPageShow / onPageHide；关掉页面时也当后台） */
  setForeground(on: boolean): void {
    this.foreground = on;
    this.sync();
  }

  /** 网页设置里拨开关：存下来、订上或退订，回拨完之后的样子 */
  setEnabled(on: boolean): string {
    this.saveEnabled(on);
    this.sync();
    return this.state();
  }

  /** 现在的样子（JSON） */
  state(): string {
    return JSON.stringify(new HandState(!this.unsupported, this.enabledNow(), this.hand));
  }

  /** 照开关、前后台订上或退订；没订着的时候不知道握的是哪只手 */
  private sync(): void {
    const want = this.foreground && this.enabledNow() && !this.unsupported;
    if (want && !this.subscribed) {
      // 先记成订着：系统可能在 subscribe 里头就回一次
      this.subscribed = true;
      const result = this.sensor.subscribe((status: number) => this.changed(status));
      if (result !== SUBSCRIBED) {
        this.subscribed = false;
        if (result === UNSUPPORTED) {
          this.unsupported = true;
          this.log('holding hand: not supported on this phone');
        } else {
          this.log(`holding hand: subscribe failed (${result})`);
        }
      }
    } else if (!want && this.subscribed) {
      this.subscribed = false;
      this.sensor.unsubscribe();
    }
    if (!this.subscribed) {
      this.hand = HAND_NONE;
    }
    this.tell();
  }

  /** 系统报握持手变了 */
  private changed(status: number): void {
    if (!this.subscribed) {
      return;
    }
    this.hand = handOf(status);
    this.tell();
  }

  /** 样子变了才推给网页 */
  private tell(): void {
    const json = this.state();
    if (json === this.told) {
      return;
    }
    this.told = json;
    this.push(json);
  }
}
