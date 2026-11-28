import WebSocket from "ws";

export const BASE = process.env.CHAT_URL ?? "http://localhost:8080";
const WS_BASE = BASE.replace(/^http/, "ws");

export async function http<T = any>(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(BASE + path, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: {
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

/** Cadastra (ignora 409) e faz login. */
export async function registerAndLogin(email: string, password = "senha123") {
  const name = email.split("@")[0];
  const reg = await http("/auth/register", { body: { email, name, password } });
  if (reg.status !== 201 && reg.status !== 409) throw new Error(`register ${email}: ${reg.status}`);
  const login = await http<{ token: string }>("/auth/login", { body: { email, password } });
  if (login.status !== 200) throw new Error(`login ${email}: ${login.status}`);
  return login.data.token;
}

export interface WsMessage {
  type: string;
  [k: string]: any;
}

export class ChatClient {
  ws!: WebSocket;
  instance = "";
  inbox: WsMessage[] = [];
  private waiters: Array<{ pred: (m: WsMessage) => boolean; resolve: (m: WsMessage) => void }> = [];

  constructor(public username: string, public token: string) {}

  connect(timeoutMs = 10_000): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${WS_BASE}/ws?token=${encodeURIComponent(this.token)}`);
      const t = setTimeout(() => reject(new Error(`timeout conectando ${this.username}`)), timeoutMs);
      this.ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString()) as WsMessage;
        if (m.type === "ready") {
          this.instance = m.instance;
          clearTimeout(t);
          resolve();
        }
        this.inbox.push(m);
        this.waiters = this.waiters.filter((w) => {
          if (w.pred(m)) {
            w.resolve(m);
            return false;
          }
          return true;
        });
      });
      this.ws.on("error", (e) => {
        clearTimeout(t);
        reject(e);
      });
      this.ws.on("close", (code) => {
        if (code === 4401) {
          clearTimeout(t);
          reject(new Error("unauthorized"));
        }
      });
    });
  }

  send(kind: "user" | "group", to: string, content: string, clientId?: string) {
    this.ws.send(JSON.stringify({ type: "send", kind, to, content, clientId }));
  }

  waitFor(pred: (m: WsMessage) => boolean, timeoutMs = 8000): Promise<WsMessage> {
    const found = this.inbox.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout esperando mensagem (${this.username})`)), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(t);
          resolve(m);
        },
      });
    });
  }

  close() {
    this.ws?.close();
  }
}
