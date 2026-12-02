// 不经服务管家起守护进程时（Linux 上的 systemd 入口）从密钥区注入的模型 key（config/secrets.ts 的 keysFromSecretFiles）。
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keysFromSecretFiles } from "../../src/config/secrets.ts";
import { makeTempDir } from "../helpers/temp-dir.ts";

function dataDirWith(files: Record<string, string>): string {
  const dir = makeTempDir("ergo-secret-env-");
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

describe("从密钥区注入的模型 key", () => {
  it("每个服务商的密钥文件读得到就交回它的环境变量（去掉首尾空白）；没有的、空的不带", () => {
    const dir = dataDirWith({ "secrets/deepseek-api-key.txt": "  not-a-real-key-1\r\n", "secrets/custom-model-api-key.txt": "\n" });
    expect(keysFromSecretFiles({}, dir)).toEqual({ DEEPSEEK_API_KEY: "not-a-real-key-1" });
    expect(keysFromSecretFiles({}, dataDirWith({}))).toEqual({});
  });

  it("环境里已经设了的不覆盖", () => {
    const dir = dataDirWith({ "secrets/deepseek-api-key.txt": "from-file", "secrets/custom-model-api-key.txt": "custom-from-file" });
    expect(keysFromSecretFiles({ DEEPSEEK_API_KEY: "from-env" }, dir)).toEqual({ CUSTOM_MODEL_API_KEY: "custom-from-file" });
    // 设成空白的当没设
    expect(keysFromSecretFiles({ DEEPSEEK_API_KEY: "  " }, dir)).toMatchObject({ DEEPSEEK_API_KEY: "from-file" });
  });
});
