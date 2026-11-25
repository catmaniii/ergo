// 编辑系统提示词时编辑框旁边的「从文件导入」（设置 · 系统提示词的编辑页、各 agent 的 ⚙ 里单独的提示词共用）：
// 点了弹这台设备的选文件框（网页的 <input type="file">，和对话框发附件同一条路：电脑上选本地文件；鸿蒙 App 的主网页没接
// onShowFileSelector，ArkWeb 弹系统默认的选文件界面；安卓 App 的主网页要 App 接了 onShowFileChooser 才弹，见 MainActivity 的 MainChrome）。
// 手机 App 里选文件框不按类型筛（promptFileAccept）：安卓不认 .md 的类型，读进来再判是不是文本。
// 选一个文本文件，网页自己按 UTF-8 读（app/prompt-file.ts，说法在 state/prompt-file.ts），内容交给 onText 替换编辑框里的——和粘贴一样还没保存，
// 占位符写错照样就地提示，点"保存"才生效。编辑框里有没保存的修改时，先在页面上问一句再换（挂到 body 上：⚙ 是弹层）。
// 太大、不是文本、空的就地说清楚，不填进去。导入之后的那一句（换成了哪个文件、还没保存）由调用方给 imported，保存、撤销后清掉。
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageNativeApp } from "../app/page-native.ts";
import { decodePromptFile } from "../app/prompt-file.ts";
import { promptFileAccept, promptFileReadFailed, promptFileTooBig, promptImportedNote, t } from "../state/index.ts";
import { Sheet } from "./common.tsx";
import { Icon } from "./icons.tsx";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function PromptFileImport({
  dirty,
  disabled = false,
  imported,
  changed,
  onText,
}: {
  /** 编辑框里有没保存的修改：有就先问一句再换 */
  dirty: boolean;
  disabled?: boolean;
  /** 上一次导入的文件名：调用方在保存、撤销、恢复默认之后清掉 */
  imported: string | undefined;
  /** 编辑框里的和存着的不一样（导入之后那一句按它说还没保存还是不用保存） */
  changed: boolean;
  /** 读出来的文字：替换编辑框里的内容 */
  onText(text: string, fileName: string): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** 读好了、等用户确认要不要盖掉没保存的修改 */
  const [pending, setPending] = useState<{ name: string; text: string }>();

  const picked = (file: File) => {
    setProblem(undefined);
    const big = promptFileTooBig(file);
    if (big) return setProblem(big);
    setReading(true);
    file
      .arrayBuffer()
      .then(
        (buffer) => {
          const read = decodePromptFile(file.name, new Uint8Array(buffer));
          if (!read.ok) return setProblem(read.problem);
          if (dirty) setPending({ name: file.name, text: read.text });
          else onText(read.text, file.name);
        },
        (err: unknown) => setProblem(promptFileReadFailed(file.name, errorText(err))),
      )
      .finally(() => setReading(false));
  };

  return (
    <div className="prompt-import">
      <button type="button" className="btn ghost small prompt-import-btn" disabled={disabled || reading} title={t("ui.promptFile.importHint")} onClick={() => input.current?.click()}>
        <Icon name="file" />
        {reading ? t("ui.promptFile.reading") : t("ui.promptFile.import")}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept={promptFileAccept(pageNativeApp() !== undefined)}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          // 清掉：同一个文件再选一次也要触发
          e.currentTarget.value = "";
          if (file) picked(file);
        }}
      />
      {problem ? (
        <div className="field-error prompt-import-note" role="alert">
          {problem}
        </div>
      ) : (
        imported !== undefined && (
          <div className="prompt-import-note prompt-imported" role="status">
            {promptImportedNote(imported, changed)}
          </div>
        )
      )}
      {pending &&
        createPortal(
          <Sheet title={t("ui.promptFile.confirmTitle")} onClose={() => setPending(undefined)} center>
            <div className="modal-body">
              <p>{t("ui.promptFile.confirmBody", { name: pending.name })}</p>
            </div>
            <div className="auth-actions">
              <button type="button" className="btn ghost" onClick={() => setPending(undefined)}>
                {t("ui.promptFile.cancel")}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  onText(pending.text, pending.name);
                  setPending(undefined);
                }}
              >
                {t("ui.promptFile.confirm")}
              </button>
            </div>
          </Sheet>,
          document.body,
        )}
    </div>
  );
}
