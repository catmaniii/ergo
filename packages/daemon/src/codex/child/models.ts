// 会话原来的模型现在还能不能用（接管已有的 Codex 会话时核对）：Codex 的会话记着它当初的模型，thread/resume、按它分叉都接着用；
// 账号现在用不了它（真账号实测：2 月的会话是 gpt-5.2-codex，ChatGPT 账号不认了），接管后第一轮就失败。
// - 看 app-server 的模型列表（model/list，隐藏的也算）：列表里没有的算用不了；
// - 列表说了算的只有 ChatGPT 账号登录、用 OpenAI 的模型服务时（列表就是这个账号能用的）。API key 登录、别家的模型服务（config 里的 model_provider）
//   列表只是内置的那几个，没列的照样能用：这时一律当能用，照旧接着原来的；
// - 用不了时改用哪个：Codex 配置里的模型（在列表里的话），不然是列表里标默认的那个，再不然是列表里第一个能看到的；
// - 列表读不到（出错、太久没回）：照旧接着原来的（以前的行为）。
// 一次性子进程（sessions.ts：读前情时核对，接管说明里写明换了）和负责人的适配子进程（session.ts：接着接管来的会话时照同一条规矩换）都用这里。
// @i18n-ignore-file log
import type { CodexRpc } from "./app-server.ts";

/** 模型列表最多等多久（ChatGPT 账号可能要联网拿）：到点没回当读不到 */
const CATALOG_WAIT_MS = 15_000;
/** 模型列表最多翻几页 */
const CATALOG_PAGES = 5;

export interface CodexModelCatalog {
  /** 列表里的模型（隐藏的也算） */
  models: ReadonlySet<string>;
  /** 用不了时改用的那个；列表是空的是 undefined */
  fallback: string | undefined;
  /** 列表说了算（见文件开头） */
  authoritative: boolean;
}

interface ListedModel {
  model?: string;
  hidden?: boolean;
  isDefault?: boolean;
}

/** 按读到的列表、配置、登录定下来（见文件开头） */
export function modelCatalog(listed: readonly ListedModel[], config: { model?: string | null; model_provider?: string | null } | undefined, accountType: string | undefined): CodexModelCatalog {
  const named = listed.filter((m): m is ListedModel & { model: string } => typeof m.model === "string" && m.model !== "");
  const models = new Set(named.map((m) => m.model));
  const visible = named.filter((m) => m.hidden !== true);
  const configured = config?.model ?? undefined;
  const fallback = configured !== undefined && models.has(configured) ? configured : (visible.find((m) => m.isDefault === true) ?? visible[0] ?? named[0])?.model;
  const provider = config?.model_provider ?? undefined;
  return { models, fallback, authoritative: accountType === "chatgpt" && (provider === undefined || provider === "openai") };
}

/** 问 app-server 的模型列表（隐藏的也要）；读不到、到点没回是 undefined */
export async function listModels(rpc: Pick<CodexRpc, "request">, log: (line: string) => void): Promise<ListedModel[] | undefined> {
  const read = async (): Promise<ListedModel[]> => {
    const all: ListedModel[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < CATALOG_PAGES; page++) {
      const listed = await rpc.request<{ data?: ListedModel[]; nextCursor?: string | null }>("model/list", { limit: 100, includeHidden: true, ...(cursor ? { cursor } : {}) });
      all.push(...(listed.data ?? []));
      cursor = listed.nextCursor ?? undefined;
      if (cursor === undefined) break;
    }
    return all;
  };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      log(`问 Codex 的模型列表 ${CATALOG_WAIT_MS / 1000} 秒没回，当读不到`);
      resolve(undefined);
    }, CATALOG_WAIT_MS);
    timer.unref();
  });
  try {
    return await Promise.race([read(), late]);
  } catch (err) {
    log(`问 Codex 的模型列表出错：${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** 一次性子进程里用的：自己问配置、登录和模型列表；模型列表读不到是 undefined（配置、登录读不到的当没有） */
export async function readModelCatalog(rpc: Pick<CodexRpc, "request">, cwd: string | undefined, log: (line: string) => void): Promise<CodexModelCatalog | undefined> {
  const listed = await listModels(rpc, log);
  if (listed === undefined) return undefined;
  const config = await rpc.request<{ config?: { model?: string | null; model_provider?: string | null } }>("config/read", cwd ? { cwd } : {}).then(
    (read) => read.config,
    () => undefined,
  );
  const account = await rpc.request<{ account?: { type?: string } | null }>("account/read", {}).then(
    (read) => read.account?.type,
    () => undefined,
  );
  return modelCatalog(listed, config, account);
}

/** 这个模型现在用不了时改用哪个；能用、核对不了、没有能改用的是 undefined */
export function replacementFor(catalog: CodexModelCatalog | undefined, model: string | undefined): string | undefined {
  if (!catalog?.authoritative || model === undefined || model === "" || catalog.models.size === 0 || catalog.models.has(model)) return undefined;
  return catalog.fallback !== undefined && catalog.fallback !== model ? catalog.fallback : undefined;
}
