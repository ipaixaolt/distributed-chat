<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import Avatar from "./Avatar.vue";
import PersonList from "./PersonList.vue";
import {
  active,
  activeKey,
  addMembers,
  closeConversation,
  connected,
  conversationList,
  createGroup,
  deleteConversation,
  errorMsg,
  instance,
  lastOf,
  leaveConversation,
  logout,
  nameOf,
  notice,
  openConversation,
  searchUsers,
  sendMessage,
  session,
  startPrivate,
  systemText,
  titleOf,
  type Conversation,
  type Message,
  type Person,
} from "./useChat";

const search = ref(""); // filtro da lista de conversas
const draft = ref("");
const localError = ref("");
const listEnd = ref<HTMLElement | null>(null);
const inputEl = ref<HTMLInputElement | null>(null);

// "list" = conversas | "new" = Nova conversa (Novo grupo + pessoas)
// "group" = escolher participantes de um grupo novo | "add" = adicionar pessoas a um grupo existente
const panel = ref<"list" | "new" | "group" | "add">("list");
const addTarget = ref(""); // chave do grupo que está recebendo novas pessoas
const query = ref(""); // texto digitado no painel (sugestões)
const people = ref<Person[]>([]);
const picked = ref<Person[]>([]);
const groupName = ref("");
const hi = ref(0);

const norm = (s: string) => s.trim().toLowerCase();

const filtered = computed(() => {
  const q = norm(search.value);
  if (!q) return conversationList.value;
  return conversationList.value.filter((c) => norm(titleOf(c)).includes(q) || norm(c.id).includes(q));
});

// Nos painéis de grupo, quem já foi escolhido (ou já está no grupo) sai da lista.
const visiblePeople = computed(() => {
  if (panel.value === "new") return people.value;
  const existing =
    panel.value === "add" ? (conversationList.value.find((c) => c.key === addTarget.value)?.members ?? []) : [];
  return people.value.filter((p) => !picked.value.some((x) => x.email === p.email) && !existing.includes(p.email));
});

function fail(e: unknown) {
  localError.value = (e as Error).message;
  setTimeout(() => (localError.value = ""), 4000);
}

async function select(c: Conversation) {
  try {
    await openConversation(c.key);
  } catch (e) {
    fail(e);
  }
}

// ---- menu (três pontinhos) e confirmação: apagar (para todos) / sair (só para mim) ----
const menuKey = ref(""); // conversa da lista com o menu aberto
const headMenu = ref(false); // menu do cabeçalho da conversa
const confirm = ref<{ op: "delete" | "leave"; key: string } | null>(null);
const busy = ref(false);

function toggleMenu(key: string) {
  const open = menuKey.value === key;
  closeMenus();
  menuKey.value = open ? "" : key;
}
function toggleHeadMenu() {
  const open = headMenu.value;
  closeMenus();
  headMenu.value = !open;
}
function closeMenus() {
  menuKey.value = "";
  headMenu.value = false;
}
function ask(op: "delete" | "leave", key: string) {
  closeMenus();
  confirm.value = { op, key };
}

const confirmInfo = computed(() => {
  const c = confirm.value && conversationList.value.find((x) => x.key === confirm.value!.key);
  if (!confirm.value || !c) return null;
  const name = titleOf(c);
  const group = c.kind === "group";
  if (confirm.value.op === "delete") {
    return {
      title: group ? `Apagar o grupo "${name}"?` : `Apagar a conversa com ${name}?`,
      text: group
        ? "O grupo e todas as mensagens serão apagados para todos os participantes. Esta ação não pode ser desfeita."
        : `As mensagens serão apagadas para você e para ${name}. Esta ação não pode ser desfeita.`,
      action: "Apagar",
    };
  }
  return {
    title: group ? `Sair do grupo "${name}"?` : `Sair da conversa com ${name}?`,
    text: group
      ? "Você deixará de receber mensagens e o grupo será apagado apenas para você. Os outros participantes continuam com ele."
      : `A conversa será apagada apenas para você. ${name} continua com o histórico.`,
    action: "Sair",
  };
});

async function runConfirm() {
  if (!confirm.value || busy.value) return;
  const { op, key } = confirm.value;
  busy.value = true;
  try {
    await (op === "delete" ? deleteConversation(key) : leaveConversation(key));
    confirm.value = null;
  } catch (e) {
    confirm.value = null;
    fail(e);
  } finally {
    busy.value = false;
  }
}

function onGlobalKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    closeMenus();
    confirm.value = null;
  }
}
onMounted(() => {
  window.addEventListener("click", closeMenus);
  window.addEventListener("keydown", onGlobalKey);
});
onUnmounted(() => {
  window.removeEventListener("click", closeMenus);
  window.removeEventListener("keydown", onGlobalKey);
});

// ---- pessoas cadastradas + sugestões enquanto digita ----
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
async function refreshPeople() {
  const mine = ++seq;
  try {
    const r = await searchUsers(query.value);
    if (mine === seq) people.value = r; // descarta respostas atrasadas
  } catch (e) {
    if (mine === seq) {
      people.value = [];
      fail(e);
    }
  }
}
watch(query, () => {
  hi.value = 0;
  clearTimeout(timer);
  timer = setTimeout(refreshPeople, 150);
});

function enter(next: "new" | "group") {
  panel.value = next;
  query.value = "";
  people.value = [];
  hi.value = 0;
  if (next === "new") {
    picked.value = [];
    groupName.value = "";
  }
  void refreshPeople();
  void nextTick(() => inputEl.value?.focus());
}

function openAdd(key: string) {
  closeMenus();
  addTarget.value = key;
  panel.value = "add";
  picked.value = [];
  query.value = "";
  people.value = [];
  hi.value = 0;
  void refreshPeople();
  void nextTick(() => inputEl.value?.focus());
}

async function submitAdd() {
  if (!picked.value.length) return;
  try {
    await addMembers(addTarget.value, picked.value.map((p) => p.email));
    panel.value = "list";
  } catch (e) {
    fail(e);
  }
}

function back() {
  if (panel.value === "group") enter("new");
  else panel.value = "list";
}

// Clicar em uma pessoa cria (ou abre) a conversa individual.
async function startWithPerson(p: Person) {
  try {
    await startPrivate(p.email);
    panel.value = "list";
  } catch (e) {
    fail(e);
  }
}

function choose(p: Person) {
  if (!picked.value.some((x) => x.email === p.email)) picked.value.push(p);
  query.value = "";
  void nextTick(() => inputEl.value?.focus());
}

async function submitGroup() {
  if (!picked.value.length) return;
  try {
    const fallback = picked.value.map((p) => p.name.split(" ")[0]).join(", ").slice(0, 50);
    await createGroup(groupName.value.trim() || fallback, picked.value.map((p) => p.email));
    panel.value = "list";
  } catch (e) {
    fail(e);
  }
}

function onKey(e: KeyboardEvent) {
  const n = visiblePeople.value.length;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    hi.value = Math.min(hi.value + 1, n - 1);
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    hi.value = Math.max(hi.value - 1, 0);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const p = visiblePeople.value[hi.value];
    if (panel.value === "new") {
      if (p) void startWithPerson(p);
    } else if (p) choose(p);
    else void (panel.value === "add" ? submitAdd() : submitGroup());
  } else if (e.key === "Backspace" && panel.value !== "new" && !query.value) {
    picked.value.pop();
  }
}

function send() {
  const text = draft.value.trim();
  if (text && sendMessage(text)) draft.value = "";
}

// ---- formatação ----
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

function listTime(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  if (sameDay(d, now)) return hhmm(iso);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  return sameDay(d, y) ? "Ontem" : d.toLocaleDateString("pt-BR");
}

function dayLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (sameDay(d, now)) return "Hoje";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Ontem";
  return d.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
}

function preview(c: Conversation) {
  const m = lastOf(c);
  if (!m) return c.kind === "group" ? `${c.members?.length ?? 0} participantes` : "";
  if (m.event) return systemText(m);
  const mine = m.sender === session.value?.email;
  const who = mine ? "Você: " : c.kind === "group" ? `${nameOf(m.sender).split(" ")[0]}: ` : "";
  return who + m.content;
}

const COLORS = ["#1fa855", "#d4527e", "#c27a0e", "#4d7cdb", "#a15fd1", "#d5543a", "#0d8f8f", "#8b6f1a"];
function senderColor(email: string) {
  let h = 0;
  for (const ch of email) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

// separador de dia, aviso do sistema (centralizado) ou balão de mensagem
type Item =
  | { key: string; kind: "sep" | "sys"; text: string }
  | { key: string; kind: "msg"; msg: Message; first: boolean };
const items = computed<Item[]>(() => {
  const out: Item[] = [];
  let prevDay = "";
  let prevSender = "";
  for (const m of active.value?.messages ?? []) {
    const day = new Date(m.timestamp).toDateString();
    if (day !== prevDay) {
      out.push({ key: `d-${day}`, kind: "sep", text: dayLabel(m.timestamp) });
      prevDay = day;
      prevSender = "";
    }
    if (m.event) {
      out.push({ key: m.id, kind: "sys", text: systemText(m) });
      prevSender = ""; // depois de um aviso, a próxima mensagem volta a mostrar o nome de quem enviou
      continue;
    }
    out.push({ key: m.id, kind: "msg", msg: m, first: m.sender !== prevSender });
    prevSender = m.sender;
  }
  return out;
});

const subtitle = computed(() => {
  const c = active.value;
  if (!c) return "";
  if (c.kind === "group") return (c.members ?? []).map((m) => (m === session.value?.email ? "Você" : nameOf(m))).join(", ");
  return c.id;
});

watch(
  () => [activeKey.value, active.value?.messages.length],
  async () => {
    await nextTick();
    listEnd.value?.scrollIntoView();
  }
);
</script>

<template>
  <div class="shell" :class="{ 'chat-open': !!active && panel === 'list' }">
    <aside class="side">
      <!-- conversas -->
      <template v-if="panel === 'list'">
        <header class="bar">
          <Avatar :size="40" />
          <div class="account">
            <strong>{{ session?.name }}</strong>
            <small :class="connected ? 'ok' : 'bad'">{{ connected ? `Conectado · réplica ${instance}` : "Reconectando..." }}</small>
          </div>
          <button class="icon" title="Nova conversa" @click="enter('new')">
            <svg viewBox="0 0 24 24"><path d="M19 2H5a2 2 0 0 0-2 2v18l4-4h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-2 9h-4v4h-2v-4H7V9h4V5h2v4h4v2z" /></svg>
          </button>
          <button class="icon" title="Sair" @click="logout">
            <svg viewBox="0 0 24 24"><path d="M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z" /></svg>
          </button>
        </header>

        <div class="searchwrap">
          <input v-model="search" class="search" placeholder="Pesquisar conversas" />
        </div>

        <div class="list">
          <div
            v-for="c in filtered"
            :key="c.key"
            class="row"
            :class="{ on: c.key === activeKey }"
            role="button"
            tabindex="0"
            @click="select(c)"
            @keydown.enter="select(c)"
          >
            <Avatar :group="c.kind === 'group'" />
            <span class="meta rowmeta">
              <span class="texts">
                <span class="title">{{ titleOf(c) }}</span>
                <span class="prev">{{ preview(c) }}</span>
              </span>
              <span class="aside">
                <button class="dots" title="Mais opções" @click.stop="toggleMenu(c.key)">
                  <svg viewBox="0 0 24 24"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" /></svg>
                </button>
                <span class="time" :class="{ new: c.unread }">{{ listTime(lastOf(c)?.timestamp) }}</span>
                <span v-if="c.unread" class="unread">{{ c.unread }}</span>
              </span>
            </span>

            <div v-if="menuKey === c.key" class="menu rowmenu" @click.stop>
              <button v-if="c.kind === 'group'" @click="openAdd(c.key)">Adicionar pessoas</button>
              <button @click="ask('leave', c.key)">{{ c.kind === "group" ? "Sair do grupo" : "Sair da conversa" }}</button>
              <button class="danger" @click="ask('delete', c.key)">{{ c.kind === "group" ? "Apagar grupo" : "Apagar conversa" }}</button>
            </div>
          </div>

          <p v-if="!filtered.length" class="none">
            {{ search.trim() ? "Nenhuma conversa encontrada." : "Nenhuma conversa ainda. Clique no ícone de chat com + para começar." }}
          </p>
        </div>
      </template>

      <!-- Nova conversa: Novo grupo + pessoas cadastradas (clique = conversa individual) -->
      <template v-else-if="panel === 'new'">
        <header class="bar green">
          <button class="icon light" title="Voltar" @click="back">
            <svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" /></svg>
          </button>
          <strong class="me light">Nova conversa</strong>
        </header>

        <div class="searchwrap">
          <input ref="inputEl" v-model="query" class="search" placeholder="Pesquisar nome ou e-mail" @keydown="onKey" />
        </div>

        <div class="list">
          <button v-if="!query.trim()" class="row action" @click="enter('group')">
            <span class="gicon">
              <svg viewBox="0 0 24 24"><path d="M8 10H5V7H3v3H0v2h3v3h2v-3h3v-2zm10 1c1.66 0 2.99-1.34 2.99-3S19.66 5 18 5c-.32 0-.63.05-.91.14.57.81.9 1.79.9 2.86s-.34 2.04-.9 2.86c.28.09.59.14.91.14zm-5 0c1.66 0 2.99-1.34 2.99-3S14.66 5 13 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm6.62 2.16c.83.73 1.38 1.66 1.38 2.84v2h3v-2c0-1.54-2.37-2.49-4.38-2.84zM13 13c-2 0-6 1-6 3v2h12v-2c0-2-4-3-6-3z" /></svg>
            </span>
            <span class="meta"><span class="title">Novo grupo</span></span>
          </button>

          <div v-if="visiblePeople.length" class="section">Pessoas cadastradas</div>
          <PersonList :people="visiblePeople" :highlighted="hi" @pick="startWithPerson" />
          <p v-if="!visiblePeople.length" class="none">
            {{ query.trim() ? "Ninguém encontrado." : "Nenhuma outra pessoa cadastrada ainda." }}
          </p>
        </div>
      </template>

      <!-- Novo grupo: escolher participantes -->
      <template v-else>
        <header class="bar green">
          <button class="icon light" title="Voltar" @click="back">
            <svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" /></svg>
          </button>
          <strong class="me light">{{ panel === "add" ? "Adicionar pessoas" : "Novo grupo" }}</strong>
        </header>

        <div class="pickbox">
          <div class="chips">
            <span v-for="p in picked" :key="p.email" class="chip">
              {{ p.name }}<button type="button" title="Remover" @click="picked = picked.filter((x) => x.email !== p.email)">×</button>
            </span>
            <input
              ref="inputEl"
              v-model="query"
              class="pickinput"
              :placeholder="picked.length ? 'Adicionar mais pessoas' : 'Pesquisar nome ou e-mail'"
              @keydown="onKey"
            />
          </div>
        </div>

        <div class="list">
          <PersonList :people="visiblePeople" :highlighted="hi" @pick="choose" />
          <p v-if="!visiblePeople.length" class="none">
            {{ query.trim() ? "Ninguém encontrado." : "Não há mais pessoas para adicionar." }}
          </p>
        </div>

        <p v-if="panel === 'add'" class="hint">As pessoas adicionadas não verão as mensagens enviadas antes de entrarem.</p>
        <div v-if="picked.length && panel === 'group'" class="groupname">
          <input v-model="groupName" maxlength="50" placeholder="Nome do grupo (opcional)" @keydown.enter.prevent="submitGroup" />
        </div>
        <button
          class="fab"
          :title="panel === 'add' ? 'Adicionar ao grupo' : 'Criar grupo'"
          :disabled="!picked.length"
          @click="panel === 'add' ? submitAdd() : submitGroup()"
        >
          <svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>
        </button>
      </template>
    </aside>

    <section class="main">
      <div v-if="!connected" class="offline">Reconectando ao servidor...</div>
      <div v-else-if="notice" class="restored">{{ notice }}</div>

      <div v-if="!active" class="empty">
        <h2>Chat Distribuído</h2>
        <p>Envie e receba mensagens em tempo real.<br />Selecione uma conversa para começar.</p>
      </div>

      <template v-else>
        <header class="bar head">
          <button class="icon back" title="Voltar" @click="closeConversation">
            <svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" /></svg>
          </button>
          <Avatar :group="active.kind === 'group'" :size="40" />
          <div class="who">
            <strong>{{ titleOf(active) }}</strong>
            <small>{{ subtitle }}</small>
          </div>
          <div class="headmenu">
            <button class="icon" title="Mais opções" @click.stop="toggleHeadMenu">
              <svg viewBox="0 0 24 24"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" /></svg>
            </button>
            <div v-if="headMenu" class="menu" @click.stop>
              <button v-if="active.kind === 'group'" @click="openAdd(active.key)">Adicionar pessoas</button>
              <button @click="ask('leave', active.key)">{{ active.kind === "group" ? "Sair do grupo" : "Sair da conversa" }}</button>
              <button class="danger" @click="ask('delete', active.key)">{{ active.kind === "group" ? "Apagar grupo" : "Apagar conversa" }}</button>
            </div>
          </div>
        </header>

        <div class="msgs">
          <template v-for="it in items" :key="it.key">
            <div v-if="it.kind !== 'msg'" class="daysep" :class="{ sysmsg: it.kind === 'sys' }"><span>{{ it.text }}</span></div>
            <div v-else class="bubble" :class="{ out: it.msg.sender === session?.email, tail: it.first }">
              <span v-if="active.kind === 'group' && it.msg.sender !== session?.email && it.first" class="from" :style="{ color: senderColor(it.msg.sender) }">
                {{ nameOf(it.msg.sender) }}
              </span>
              <span class="text">{{ it.msg.content }}</span>
              <span class="stamp">{{ hhmm(it.msg.timestamp) }}</span>
            </div>
          </template>
          <div ref="listEnd" />
        </div>

        <p v-if="localError || errorMsg" class="toast">{{ localError || errorMsg }}</p>

        <form class="composer" @submit.prevent="send">
          <input v-model="draft" :disabled="!connected" maxlength="2000" placeholder="Digite uma mensagem" autocomplete="off" />
          <button class="send" title="Enviar" :disabled="!connected || !draft.trim()">
            <svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" /></svg>
          </button>
        </form>
      </template>
    </section>

    <div v-if="confirmInfo" class="overlay" @click.self="confirm = null">
      <div class="dialog" role="dialog" aria-modal="true">
        <h3>{{ confirmInfo.title }}</h3>
        <p>{{ confirmInfo.text }}</p>
        <div class="actions">
          <button class="btn" @click="confirm = null">Cancelar</button>
          <button class="btn danger" :disabled="busy" @click="runConfirm">{{ confirmInfo.action }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shell { width: 100%; height: 100%; display: grid; grid-template-columns: clamp(320px, 33%, 640px) 1fr; background: var(--panel); }

/* ---------- barra lateral ---------- */
.side { position: relative; display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--line); background: var(--panel); }
.bar { height: 59px; flex: none; display: flex; align-items: center; gap: 12px; padding: 0 16px; background: var(--header); }
.bar.green { background: var(--accent-dark); }
.me { flex: 1; font-weight: 400; font-size: 16px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.me.light { color: #fff; }
.icon { width: 40px; height: 40px; border: 0; border-radius: 50%; background: transparent; display: grid; place-items: center; cursor: pointer; }
.icon:hover { background: var(--hover); }
.icon.light:hover { background: rgba(255, 255, 255, 0.12); }
.icon svg { width: 24px; height: 24px; fill: var(--secondary); }
.icon.light svg { fill: #fff; }
.searchwrap { padding: 8px 12px; background: var(--panel); border-bottom: 1px solid var(--line); }
.search { width: 100%; height: 35px; padding: 0 14px; border: 0; border-radius: 8px; background: var(--header); color: var(--text); font-size: 14px; outline: none; }
.search::placeholder { color: var(--secondary); }

.list { flex: 1; overflow-y: auto; }
.row { position: relative; width: 100%; display: flex; align-items: center; gap: 15px; padding: 0 15px; height: 72px; border: 0; background: transparent; text-align: left; cursor: pointer; color: var(--text); }
.row:hover { background: var(--hover); }
.row.on { background: var(--selected); }
.row.action { height: 64px; }
.gicon { flex: none; width: 49px; height: 49px; border-radius: 50%; background: var(--accent); display: grid; place-items: center; }
.gicon svg { width: 26px; height: 26px; fill: #fff; }
.meta { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: center; gap: 3px; border-bottom: 1px solid var(--line); }
.row:last-child .meta { border-bottom: 0; }
.line { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.title { font-size: 17px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.time { flex: none; font-size: 12px; color: var(--secondary); }
.time.new { color: var(--unread); }
.prev { font-size: 14px; color: var(--secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.unread { flex: none; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: var(--unread); color: #fff; font-size: 12px; font-weight: 600; display: grid; place-items: center; }
.hint { flex: none; margin: 0; padding: 10px 16px 78px; font-size: 13px; line-height: 1.4; color: var(--secondary); background: var(--header); border-top: 1px solid var(--line); }
.rowmeta { flex-direction: row; align-items: center; gap: 8px; }
.texts { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.aside { flex: none; display: flex; flex-direction: column; align-items: flex-end; justify-content: center; gap: 1px; }
.dots { flex: none; width: 26px; height: 24px; margin-right: -6px; border: 0; border-radius: 50%; background: transparent; display: grid; place-items: center; cursor: pointer; }
.dots:hover { background: var(--selected); }
.dots svg { width: 20px; height: 20px; fill: var(--secondary); }
.menu { position: absolute; z-index: 8; right: 0; top: 46px; min-width: 190px; padding: 6px 0; background: var(--panel); border-radius: 6px; box-shadow: 0 2px 12px rgba(11, 20, 26, .22); }
.rowmenu { right: 12px; top: 44px; }
.menu button { display: block; width: 100%; padding: 11px 22px; border: 0; background: transparent; text-align: left; font-size: 14.5px; color: var(--text); cursor: pointer; }
.menu button:hover { background: var(--hover); }
.menu button.danger { color: var(--danger); }
.headmenu { position: relative; margin-left: auto; }
.overlay { position: fixed; inset: 0; z-index: 20; display: grid; place-items: center; padding: 16px; background: rgba(11, 20, 26, .5); }
.dialog { width: 100%; max-width: 400px; padding: 24px; border-radius: 8px; background: var(--panel); box-shadow: 0 8px 30px rgba(11, 20, 26, .3); }
.dialog h3 { margin: 0 0 10px; font-size: 18px; font-weight: 500; color: var(--text); }
.dialog p { margin: 0 0 22px; font-size: 14.5px; line-height: 1.45; color: var(--secondary); }
.actions { display: flex; justify-content: flex-end; gap: 10px; }
.btn { padding: 9px 20px; border: 1px solid var(--line); border-radius: 20px; background: var(--panel); color: var(--accent-dark); font-size: 14px; font-weight: 500; cursor: pointer; }
.btn.danger { border-color: var(--danger); background: var(--danger); color: #fff; }
.btn:disabled { opacity: .6; cursor: default; }
.none { padding: 24px 32px; text-align: center; color: var(--secondary); font-size: 14px; }
.section { padding: 14px 16px 6px; font-size: 13px; color: var(--accent-dark); font-weight: 600; }

.pickbox { flex: none; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--panel); max-height: 140px; overflow-y: auto; }
.pickinput { flex: 1; min-width: 140px; padding: 6px 0; border: 0; background: transparent; color: var(--text); font-size: 15px; outline: none; }
.groupname { flex: none; padding: 10px 16px 78px; border-top: 1px solid var(--line); background: var(--header); }
.groupname input { width: 100%; padding: 8px 0; border: 0; border-bottom: 2px solid var(--accent); background: transparent; color: var(--text); font-size: 15px; outline: none; }
.chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.chip { display: inline-flex; align-items: center; gap: 4px; padding: 4px 6px 4px 12px; border-radius: 16px; background: var(--selected); font-size: 13px; color: var(--text); }
.chip button { border: 0; background: transparent; color: var(--secondary); font-size: 18px; line-height: 1; cursor: pointer; }
.fab { position: absolute; right: 24px; bottom: 24px; width: 54px; height: 54px; border: 0; border-radius: 50%; background: var(--accent); display: grid; place-items: center; cursor: pointer; }
.fab:disabled { opacity: .5; cursor: default; }
.fab svg { width: 26px; height: 26px; fill: #fff; }

/* ---------- conversa ---------- */
.main { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--chat-bg); }
.offline { position: absolute; top: 0; left: 0; right: 0; z-index: 2; padding: 6px; text-align: center; font-size: 13px; background: var(--warn-bg); color: var(--warn-fg); }
.restored { position: absolute; top: 0; left: 0; right: 0; z-index: 2; padding: 6px; text-align: center; font-size: 13px; background: var(--accent); color: #fff; }
.account { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.account strong { font-weight: 400; font-size: 16px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.account small { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.account small.ok { color: var(--accent-dark); }
.account small.bad { color: var(--danger); }
.empty { flex: 1; display: grid; place-content: center; text-align: center; padding: 24px; background: var(--header); border-bottom: 6px solid var(--accent); }
.empty h2 { margin: 0 0 12px; font-size: 32px; font-weight: 300; color: var(--text); }
.empty p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--secondary); }

.head { gap: 14px; }
.back { display: none; }
.who { min-width: 0; display: flex; flex-direction: column; }
.who strong { font-weight: 400; font-size: 16px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.who small { font-size: 13px; color: var(--secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.msgs { flex: 1; overflow-y: auto; padding: 14px 7% 10px; display: flex; flex-direction: column; background-color: var(--chat-bg); background-image: radial-gradient(var(--doodle) 1px, transparent 1.2px); background-size: 22px 22px; }
.daysep { align-self: center; margin: 10px 0; }
.daysep span { padding: 5px 12px; border-radius: 8px; background: var(--sep-bg); color: var(--secondary); font-size: 12.5px; box-shadow: 0 1px .5px rgba(11, 20, 26, .13); }

.daysep.sysmsg { margin: 6px 0; max-width: 85%; text-align: center; }
.daysep.sysmsg span { display: inline-block; background: var(--warn-bg); }
.bubble { position: relative; align-self: flex-start; max-width: min(65%, 560px); margin-top: 2px; padding: 6px 7px 6px 9px; border-radius: 8px; background: var(--in); color: var(--text); box-shadow: 0 1px .5px rgba(11, 20, 26, .13); font-size: 14.2px; line-height: 19px; }
.bubble.out { align-self: flex-end; background: var(--out); }
.bubble.tail { margin-top: 10px; }
.bubble.tail:not(.out) { border-top-left-radius: 0; }
.bubble.tail.out { border-top-right-radius: 0; }
.bubble.tail:not(.out)::before, .bubble.tail.out::before { content: ""; position: absolute; top: 0; width: 8px; height: 13px; background: inherit; }
.bubble.tail:not(.out)::before { left: -8px; clip-path: polygon(100% 0, 0 0, 100% 100%); }
.bubble.tail.out::before { right: -8px; clip-path: polygon(0 0, 100% 0, 0 100%); }
.from { display: block; font-size: 12.8px; font-weight: 500; margin-bottom: 1px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
.stamp { float: right; margin: 6px 0 -3px 12px; font-size: 11px; line-height: 15px; color: var(--secondary); }

.toast { position: absolute; left: 50%; bottom: 76px; transform: translateX(-50%); margin: 0; padding: 8px 16px; border-radius: 8px; background: #323b41; color: #fff; font-size: 14px; }
.composer { flex: none; display: flex; align-items: center; gap: 10px; padding: 10px 16px; background: var(--header); }
.composer input { flex: 1; height: 42px; padding: 0 14px; border: 0; border-radius: 8px; background: var(--input); color: var(--text); font-size: 15px; outline: none; }
.composer input::placeholder { color: var(--secondary); }
.send { width: 42px; height: 42px; border: 0; border-radius: 50%; background: transparent; display: grid; place-items: center; cursor: pointer; }
.send svg { width: 26px; height: 26px; fill: var(--accent); }
.send:disabled svg { fill: var(--secondary); }
.send:disabled { cursor: default; }

/* ---------- celular: uma coluna por vez ---------- */
@media (max-width: 760px) {
  .shell { grid-template-columns: 1fr; }
  .shell:not(.chat-open) .main { display: none; }
  .shell.chat-open .side { display: none; }
  .back { display: grid; margin-left: -8px; }
  .msgs { padding: 12px 10px 8px; }
  .bubble { max-width: 82%; }
}
</style>
