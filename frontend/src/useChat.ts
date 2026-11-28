import { computed, reactive, ref } from "vue";

export type Kind = "user" | "group";

export interface Message {
  id: string;
  kind: Kind;
  sender: string; // e-mail
  to: string;
  content: string;
  timestamp: string;
  /** Aviso do sistema no grupo; `sender` é quem agiu e `event.user` a pessoa afetada. */
  event?: { type: "added" | "left"; user: string };
}

export interface Group {
  id: string;
  name: string;
  members: string[];
}

export interface Conversation {
  key: string;
  kind: Kind;
  id: string; // e-mail (1:1) ou id do grupo
  groupName?: string;
  members?: string[];
  messages: Message[];
  last: Message | null;
  loaded: boolean;
  unread: number;
}

interface Session {
  token: string;
  email: string;
  name: string;
}

const SESSION_KEY = "chat-session";

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

export const session = ref<Session | null>(loadSession());
export const connected = ref(false);
export const instance = ref("");
export const activeKey = ref("");
export const errorMsg = ref("");
export const notice = ref(""); // aviso temporário, ex.: "Conexão restabelecida"
let wasDown = false;

const conversations = reactive(new Map<string, Conversation>());
const names = reactive(new Map<string, string>()); // e-mail -> nome de exibição
const pendingNames = new Set<string>();

/** Nome de exibição de um usuário (cai para o e-mail enquanto não resolve). */
export function nameOf(email: string): string {
  if (email === session.value?.email) return session.value.name;
  void fetchName(email);
  return names.get(email) ?? email;
}

async function fetchName(email: string) {
  if (names.has(email) || pendingNames.has(email) || !session.value) return;
  pendingNames.add(email);
  try {
    const u = await api<{ name: string }>(`/auth/users/${encodeURIComponent(email)}`);
    names.set(email, u.name);
  } catch {
    /* mantém o e-mail */
  } finally {
    pendingNames.delete(email);
  }
}

/** Texto de um aviso do sistema ("fulano foi adicionado" / "fulano saiu"). */
export function systemText(m: Message): string {
  if (!m.event) return m.content;
  const who = m.event.user === session.value?.email ? "Você" : nameOf(m.event.user);
  return m.event.type === "added" ? `${who} foi adicionado` : `${who} saiu`;
}

export function titleOf(c: Conversation): string {
  return c.kind === "group" ? (c.groupName ?? "Grupo") : nameOf(c.id);
}

export function lastOf(c: Conversation): Message | null {
  return c.messages.at(-1) ?? c.last;
}

export const conversationList = computed(() =>
  [...conversations.values()].sort((a, b) => {
    const ta = lastOf(a)?.timestamp ?? "";
    const tb = lastOf(b)?.timestamp ?? "";
    if (!ta !== !tb) return ta ? 1 : -1; // conversa nova, ainda sem mensagens, aparece no topo
    return tb.localeCompare(ta);
  })
);
export const active = computed(() => conversations.get(activeKey.value) ?? null);

let ws: WebSocket | null = null;
let retry = 0;
let closing = false;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body) headers["Content-Type"] = "application/json";
  if (session.value) headers.Authorization = `Bearer ${session.value.token}`;
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers: { ...headers, ...(init.headers as object) } });
  } catch {
    throw new Error("Não foi possível conectar ao servidor. Tente novamente.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && session.value && !path.startsWith("/auth/login")) logout();
    throw new Error((data as { error?: string }).error ?? `Erro ${res.status}`);
  }
  return data as T;
}

function ensureConversation(kind: Kind, id: string, extra: Partial<Conversation> = {}): Conversation {
  const key = `${kind}:${id}`;
  let c = conversations.get(key);
  if (!c) {
    conversations.set(key, { key, kind, id, messages: [], last: null, loaded: false, unread: 0 });
    c = conversations.get(key)!;
  }
  Object.assign(c, extra);
  return c;
}

function addMessage(m: Message) {
  const me = session.value!.email;
  const id = m.kind === "group" ? m.to : m.sender === me ? m.to : m.sender;
  const c = ensureConversation(m.kind, id);
  if (c.messages.some((x) => x.id === m.id)) return;
  c.messages.push(m);
  c.last = m;
  void fetchName(m.sender);
  if (m.event) void fetchName(m.event.user);
  if (c.key !== activeKey.value && m.sender !== me && !m.event) c.unread++; // avisos não contam como não lidas
  if (m.kind === "group" && !c.groupName) void loadConversations();
}

export async function loadConversations() {
  const data = await api<{
    peers: { id: string; last: Message | null }[];
    groups: (Group & { last: Message | null })[];
  }>("/chat/conversations");
  for (const g of data.groups) ensureConversation("group", g.id, { groupName: g.name, members: g.members, last: g.last });
  for (const p of data.peers) {
    ensureConversation("user", p.id, { last: p.last });
    void fetchName(p.id);
  }
}

export async function openConversation(key: string) {
  activeKey.value = key;
  const c = conversations.get(key);
  if (!c) return;
  c.unread = 0;
  c.members?.forEach((m) => void fetchName(m));
  if (!c.loaded) {
    const data = await api<{ messages: Message[] }>(`/chat/history?kind=${c.kind}&id=${encodeURIComponent(c.id)}`);
    const known = new Set(data.messages.map((m) => m.id));
    // preserva mensagens em tempo real que chegaram enquanto o histórico carregava
    c.messages = [...data.messages, ...c.messages.filter((m) => !known.has(m.id))];
    c.messages.forEach((m) => void fetchName(m.sender));
    c.loaded = true;
  }
}

/** Após uma queda de conexão, busca o que foi perdido e mescla com o que já está na tela. */
async function reloadHistory(c: Conversation) {
  try {
    const data = await api<{ messages: Message[] }>(`/chat/history?kind=${c.kind}&id=${encodeURIComponent(c.id)}`);
    const byId = new Map(c.messages.map((m) => [m.id, m]));
    for (const m of data.messages) byId.set(m.id, m);
    c.messages = [...byId.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    c.last = c.messages.at(-1) ?? c.last;
    c.messages.forEach((m) => void fetchName(m.sender));
  } catch {
    /* tenta de novo na próxima reconexão */
  }
}

export function closeConversation() {
  activeKey.value = "";
}

function removeLocal(key: string) {
  conversations.delete(key);
  if (activeKey.value === key) activeKey.value = "";
}

function target(key: string) {
  const c = conversations.get(key);
  if (!c) throw new Error("Conversa não encontrada.");
  return `kind=${c.kind}&id=${encodeURIComponent(c.id)}`;
}

/** APAGAR: remove a conversa e as mensagens para todos os participantes. */
export async function deleteConversation(key: string) {
  await api(`/chat/conversations?${target(key)}`, { method: "DELETE" });
  removeLocal(key);
}

/** SAIR: a conversa some só para quem saiu (em grupo, deixa de ser participante). */
export async function leaveConversation(key: string) {
  await api(`/chat/conversations/leave?${target(key)}`, { method: "POST" });
  removeLocal(key);
}

export interface Person {
  email: string;
  name: string;
}

/** Pessoas cadastradas; com texto, filtra por nome ou e-mail (autocomplete). */
export async function searchUsers(q: string): Promise<Person[]> {
  const term = q.trim();
  const data = await api<{ users: Person[] }>(`/auth/users?q=${encodeURIComponent(term)}`);
  for (const u of data.users) names.set(u.email, u.name);
  return data.users;
}

export async function startPrivate(email: string) {
  const id = email.trim().toLowerCase();
  if (!id || id === session.value?.email) throw new Error("Informe o e-mail de outra pessoa.");
  const u = await api<{ email: string; name: string }>(`/auth/users/${encodeURIComponent(id)}`);
  names.set(u.email, u.name);
  const c = ensureConversation("user", u.email);
  await openConversation(c.key);
}

export async function createGroup(name: string, members: string[]) {
  const g = await api<Group>("/chat/groups", { method: "POST", body: JSON.stringify({ name, members }) });
  const c = ensureConversation("group", g.id, { groupName: g.name, members: g.members });
  await openConversation(c.key);
}

/** Adiciona pessoas a um grupo; elas só veem as mensagens enviadas a partir de agora. */
export async function addMembers(key: string, emails: string[]) {
  const c = conversations.get(key);
  if (!c || c.kind !== "group") throw new Error("Grupo não encontrado.");
  const g = await api<Group>(`/chat/groups/${encodeURIComponent(c.id)}/members`, {
    method: "POST",
    body: JSON.stringify({ members: emails }),
  });
  ensureConversation("group", g.id, { groupName: g.name, members: g.members });
}

export function sendMessage(content: string) {
  const c = active.value;
  if (!c || !ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify({ type: "send", kind: c.kind, to: c.id, content, clientId: crypto.randomUUID() }));
  return true;
}

function connect() {
  if (!session.value) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(session.value.token)}`);

  ws.onopen = () => {
    retry = 0;
  };
  ws.onmessage = (ev) => {
    const data = JSON.parse(ev.data);
    if (data.type === "ready") {
      connected.value = true;
      instance.value = data.instance;
      if (wasDown) {
        wasDown = false;
        notice.value = `Conexão restabelecida (réplica ${data.instance})`;
        setTimeout(() => (notice.value = ""), 6000);
      }
      void loadConversations().catch(() => {}); // recupera o que passou durante uma queda
      for (const c of conversations.values()) if (c.loaded) void reloadHistory(c);
    } else if (data.type === "message") {
      addMessage(data.message as Message);
    } else if (data.type === "group") {
      const g = data.group as Group;
      ensureConversation("group", g.id, { groupName: g.name, members: g.members });
    } else if (data.type === "cleared") {
      // outro participante apagou a conversa, ou o próprio usuário saiu em outra aba
      removeLocal(`${data.kind}:${data.id}`);
    } else if (data.type === "error") {
      errorMsg.value = data.error;
      setTimeout(() => (errorMsg.value = ""), 4000);
    }
  };
  ws.onclose = (ev) => {
    connected.value = false;
    ws = null;
    if (closing) return;
    wasDown = true;
    if (ev.code === 4401) return logout();
    reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 8000));
  };
}

export async function start() {
  closing = false;
  await loadConversations().catch(() => {});
  connect();
}

export async function authenticate(mode: "login" | "register", email: string, name: string, password: string) {
  if (mode === "register") {
    await api("/auth/register", { method: "POST", body: JSON.stringify({ email, name, password }) });
  }
  const data = await api<Session>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
  session.value = { token: data.token, email: data.email, name: data.name };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session.value));
  await start();
}

export function logout() {
  closing = true;
  clearTimeout(reconnectTimer);
  ws?.close();
  ws = null;
  conversations.clear();
  names.clear();
  activeKey.value = "";
  connected.value = false;
  session.value = null;
  localStorage.removeItem(SESSION_KEY);
}
