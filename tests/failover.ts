// Teste de falha (alta disponibilidade): derruba réplicas durante o uso e mede o impacto.
//   Cenário A: derruba (docker kill) a réplica do chat com mais conexões, com usuários trocando mensagens.
//   Cenário B: derruba uma réplica do auth enquanto usuários fazem login.
// Exige a stack no ar (3 réplicas de chat, 2 de auth) e Docker acessível via `wsl`.
// Uso: npx tsx failover.ts   (env: USERS, GROUPS, SEND_MS, CHAT_URL)
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import WebSocket from "ws";
import { BASE, http, registerAndLogin } from "./client.js";

const USERS = Number(process.env.USERS ?? 60);
const GROUPS = Number(process.env.GROUPS ?? 12);
const SEND_MS = Number(process.env.SEND_MS ?? 1000); // intervalo entre mensagens de cada usuário
const WARM = 5_000; // envio normal antes da falha
const DOWN = 14_000; // tempo com a réplica fora do ar
const TAIL = 7_000; // envio depois da réplica voltar
const run = Date.now().toString(36);
const WS_BASE = BASE.replace(/^http/, "ws");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) => execFileSync("wsl", ["-e", "docker", ...args], { encoding: "utf8" }).trim();
const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

/** Nome do container a partir do id curto (o chat informa os 12 primeiros caracteres como "instance"). */
function containerName(idOrPrefix: string): string {
  const line = docker("ps", "--format", "{{.ID}} {{.Names}}")
    .split(/\r?\n/)
    .find((l) => l.startsWith(idOrPrefix));
  if (!line) throw new Error(`container ${idOrPrefix} não encontrado`);
  return line.split(" ")[1];
}

/** Cliente que se comporta como o front-end: reconecta com recuo exponencial (1 s, 2 s, 4 s, até 8 s). */
class Peer {
  ws?: WebSocket;
  instance = "";
  connected = false;
  closed = false;
  retry = 0;
  downSince: number | null = null;
  reconnectMs: number[] = [];
  received = new Set<string>();
  acked = new Set<string>();
  sent = new Set<string>();
  offlineSkips = 0;
  errors = 0;
  private onReady?: () => void;

  constructor(public email: string, public token: string, public gid = "") {}

  open() {
    const ws = new WebSocket(`${WS_BASE}/ws?token=${encodeURIComponent(this.token)}`);
    this.ws = ws;
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "ready") {
        this.connected = true;
        this.instance = m.instance;
        this.retry = 0;
        if (this.downSince !== null) {
          this.reconnectMs.push(performance.now() - this.downSince);
          this.downSince = null;
        }
        this.onReady?.();
      } else if (m.type === "ack") {
        this.acked.add(m.clientId);
      } else if (m.type === "error") {
        this.errors++;
      } else if (m.type === "message" && m.message.kind === "group") {
        this.received.add(m.message.content);
      }
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      this.connected = false;
      if (this.closed) return;
      if (this.downSince === null) this.downSince = performance.now();
      setTimeout(() => this.open(), Math.min(1000 * 2 ** this.retry++, 8000));
    });
  }

  firstConnect(timeoutMs = 20_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout conectando ${this.email}`)), timeoutMs);
      this.onReady = () => {
        clearTimeout(t);
        this.onReady = undefined;
        resolve();
      };
      this.open();
    });
  }

  send(content: string) {
    if (!this.connected || this.ws?.readyState !== WebSocket.OPEN) {
      this.offlineSkips++;
      return;
    }
    this.sent.add(content);
    this.ws.send(JSON.stringify({ type: "send", kind: "group", to: this.gid, content, clientId: content }));
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }
}

async function scenarioChat() {
  console.log(`\n== Cenário A: queda de uma réplica do chat (${USERS} usuários, ${GROUPS} grupos) ==`);
  const emails = Array.from({ length: USERS }, (_, i) => `fo${i}_${run}@carga.test`);
  const tokens: string[] = [];
  for (let i = 0; i < emails.length; i += 20) {
    tokens.push(...(await Promise.all(emails.slice(i, i + 20).map((e) => registerAndLogin(e)))));
  }
  const peers = emails.map((e, i) => new Peer(e, tokens[i]));
  await Promise.all(peers.map((p) => p.firstConnect()));

  // grupos: usuários distribuídos igualmente
  const per = Math.ceil(USERS / GROUPS);
  const groups: { id: string; members: Peer[] }[] = [];
  for (let g = 0; g < GROUPS; g++) {
    const members = peers.slice(g * per, g * per + per);
    if (members.length < 2) continue;
    const res = await http<{ id: string }>("/chat/groups", {
      token: members[0].token,
      body: { name: `ha-${g}`, members: members.slice(1).map((m) => m.email) },
    });
    if (res.status !== 201) throw new Error(`criar grupo ${g}: ${res.status}`);
    for (const m of members) m.gid = res.data.id;
    groups.push({ id: res.data.id, members });
  }

  const before: Record<string, number> = {};
  for (const p of peers) before[p.instance] = (before[p.instance] ?? 0) + 1;
  console.log("  conexões por réplica antes da falha:", before);
  const victim = Object.entries(before).sort((a, b) => b[1] - a[1])[0][0];
  const victimName = containerName(victim);
  const affected = peers.filter((p) => p.instance === victim);

  // envio contínuo
  let sending = true;
  const counters = new Map<Peer, number>();
  const loops = peers
    .filter((p) => p.gid)
    .map(async (p) => {
      await sleep(Math.random() * SEND_MS);
      while (sending) {
        const n = (counters.get(p) ?? 0) + 1;
        counters.set(p, n);
        p.send(`${p.email}#${n}`);
        await sleep(SEND_MS * (0.8 + Math.random() * 0.4));
      }
    });

  await sleep(WARM);
  const killedAt = performance.now();
  console.log(`  >> derrubando ${victimName} (${affected.length} usuários conectados nela)`);
  docker("kill", victimName);

  await sleep(DOWN);
  console.log(`  >> religando ${victimName}`);
  docker("start", victimName);
  await sleep(TAIL);
  sending = false;
  await Promise.all(loops);
  await sleep(4_000); // acks e entregas finais

  const after: Record<string, number> = {};
  for (const p of peers) if (p.connected) after[p.instance] = (after[p.instance] ?? 0) + 1;
  const notBack = peers.filter((p) => !p.connected);

  // persistência: todo ack precisa estar no histórico do grupo
  let acked = 0, ackedPersisted = 0, unacked = 0, unackedPersisted = 0;
  let expected = 0, delivered = 0;
  for (const g of groups) {
    const h = await http<{ messages: { content: string }[] }>(`/chat/history?kind=group&id=${g.id}`, {
      token: g.members[0].token,
    });
    const stored = new Set(h.data.messages.map((m) => m.content));
    const allAcked = new Set<string>();
    const allSent = new Set<string>();
    for (const m of g.members) {
      m.acked.forEach((x) => allAcked.add(x));
      m.sent.forEach((x) => allSent.add(x));
    }
    for (const id of allSent) {
      if (allAcked.has(id)) {
        acked++;
        if (stored.has(id)) ackedPersisted++;
      } else {
        unacked++;
        if (stored.has(id)) unackedPersisted++;
      }
    }
    for (const id of allAcked) {
      for (const m of g.members) {
        expected++;
        if (m.received.has(id)) delivered++;
      }
    }
  }

  const reconnect = affected.flatMap((p) => p.reconnectMs);
  const report = {
    cenario: "queda de réplica do chat",
    config: { USERS, GROUPS, SEND_MS, WARM_ms: WARM, DOWN_ms: DOWN, TAIL_ms: TAIL },
    replicaDerrubada: victimName,
    conexoesPorReplicaAntes: before,
    conexoesPorReplicaDepois: after,
    usuariosAfetados: affected.length,
    usuariosQueNaoReconectaram: notBack.length,
    tempoParaReconectarMs: { p50: Math.round(pct(reconnect, 50)), p95: Math.round(pct(reconnect, 95)), max: Math.round(Math.max(0, ...reconnect)) },
    mensagens: {
      tentativasOffline: peers.reduce((a, p) => a + p.offlineSkips, 0),
      enviadasOnline: acked + unacked,
      confirmadasPeloServidor: acked,
      confirmadasEPersistidas: ackedPersisted,
      semConfirmacao: unacked,
      semConfirmacaoMasPersistidas: unackedPersisted,
    },
    entregaEmTempoReal: { esperadas: expected, recebidas: delivered, taxa: +(delivered / Math.max(1, expected)).toFixed(4) },
    errosDoServidor: peers.reduce((a, p) => a + p.errors, 0),
    duracaoTotalS: +((performance.now() - killedAt) / 1000).toFixed(1),
  };
  console.log(JSON.stringify(report, null, 2));
  peers.forEach((p) => p.close());
  const ok = notBack.length === 0 && ackedPersisted === acked;
  return { report, ok, tokens, emails };
}

async function scenarioAuth(emails: string[]) {
  console.log("\n== Cenário B: queda de uma réplica do auth durante logins ==");
  const authNames = docker("ps", "--format", "{{.Names}}").split(/\r?\n/).filter((n) => /-auth-\d+$/.test(n));
  if (authNames.length < 2) throw new Error("é preciso ao menos 2 réplicas de auth no ar");
  const victim = authNames[0];

  const results: { ok: boolean; ms: number }[] = [];
  let go = true;
  const worker = async (w: number) => {
    let i = w;
    while (go) {
      const email = emails[i % emails.length];
      i += 4;
      const s = performance.now();
      try {
        const r = await http("/auth/login", { body: { email, password: "senha123" } });
        results.push({ ok: r.status === 200, ms: performance.now() - s });
      } catch {
        results.push({ ok: false, ms: performance.now() - s });
      }
      await sleep(50);
    }
  };
  const workers = [0, 1, 2, 3].map(worker);
  await sleep(2_000);
  const mark = results.length;
  console.log(`  >> derrubando ${victim}`);
  docker("kill", victim);
  await sleep(6_000);
  console.log(`  >> religando ${victim}`);
  docker("start", victim);
  await sleep(3_000);
  go = false;
  await Promise.all(workers);

  const during = results.slice(mark);
  const report = {
    cenario: "queda de réplica do auth",
    replicaDerrubada: victim,
    loginsAntesDaFalha: mark,
    loginsDuranteEDepois: during.length,
    sucessos: during.filter((r) => r.ok).length,
    falhas: during.filter((r) => !r.ok).length,
    taxaDeSucesso: +(during.filter((r) => r.ok).length / Math.max(1, during.length)).toFixed(4),
    latenciaMs: { p50: Math.round(pct(during.map((r) => r.ms), 50)), p95: Math.round(pct(during.map((r) => r.ms), 95)), max: Math.round(Math.max(0, ...during.map((r) => r.ms))) },
  };
  console.log(JSON.stringify(report, null, 2));
  return { report, ok: report.falhas === 0 };
}

async function main() {
  const a = await scenarioChat();
  await sleep(3_000);
  const b = await scenarioAuth(a.emails);

  mkdirSync("results", { recursive: true });
  writeFileSync(`results/failover-${run}.json`, JSON.stringify({ chat: a.report, auth: b.report }, null, 2));
  console.log(`\nRESULTADO A (chat): ${a.ok ? "OK" : "FALHOU"}  |  RESULTADO B (auth): ${b.ok ? "OK" : "COM FALHAS (ver relatório)"}`);
  process.exit(a.ok && b.ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
