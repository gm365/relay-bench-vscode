// 可选的 Key 记忆：只在用户勾选「记住到系统凭据库」时写入 VS Code SecretStorage（系统钥匙串）。
// 按站点 origin 存一条；索引也放在 SecretStorage 里，不进 globalState、不落盘明文。

export interface SecretLike {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

const INDEX = "relaybench.keys.index";
const slot = (origin: string) => `relaybench.key:${origin}`;

export function originOf(base: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(base) ? base : `https://${base}`);
    return u.origin;
  } catch {
    return "";
  }
}

export class KeyStore {
  private secrets: SecretLike;
  constructor(secrets: SecretLike) {
    this.secrets = secrets;
  }

  private async index(): Promise<string[]> {
    try {
      const raw = JSON.parse((await this.secrets.get(INDEX)) || "[]");
      return Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  async has(base: string): Promise<boolean> {
    const o = originOf(base);
    return Boolean(o && (await this.secrets.get(slot(o))));
  }

  async get(base: string): Promise<string> {
    const o = originOf(base);
    return (o && (await this.secrets.get(slot(o)))) || "";
  }

  async set(base: string, key: string): Promise<void> {
    const o = originOf(base);
    if (!o || !key) return;
    await this.secrets.store(slot(o), key);
    const idx = await this.index();
    if (!idx.includes(o)) await this.secrets.store(INDEX, JSON.stringify([...idx, o]));
  }

  async forget(base: string): Promise<void> {
    const o = originOf(base);
    if (!o) return;
    await this.secrets.delete(slot(o));
    await this.secrets.store(INDEX, JSON.stringify((await this.index()).filter((x) => x !== o)));
  }

  /** 一键清空，返回清掉的条数 */
  async clearAll(): Promise<number> {
    const idx = await this.index();
    for (const o of idx) await this.secrets.delete(slot(o));
    await this.secrets.delete(INDEX);
    return idx.length;
  }
}
