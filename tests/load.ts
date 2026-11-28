// Teste de concorrência/carga: N usuários simultâneos (padrão 100) e G grupos (padrão 20).
// Uso: npx tsx load.ts   (env: USERS, GROUPS, MSGS, BASE_URL)
import { mkdirSync, writeFileSync } from "node:fs";
import { ChatClient, http, registerAndLogin } from "./client.js";

const USERS = Number(process.env.USERS ?? 100);
const GROUPS = Number(process.env.GROUPS ?? 20);
const MSGS = Number(process.env.MSGS ?? 5); // mensagens por usuário em seu grupo
const run = Date.now().toString(36);

const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

async function pool<T, R>(items: T[], size: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    })
  );
  return out;
}

async function main() {
  console.log(`Carga: ${USERS} usuários, ${GROUPS} grupos, ${MSGS} msgs/usuário`);

  // 1) cadastro + login simultâneos (passa pelo balanceador do auth-service)
  const t0 = Date.now();
  const names = Array.from({ length: USERS }, (_, i) => `load${i}_${run}@carga.test`);
  const loginMs: number[] = [];
  const tokens = await pool(names, 25, async (n) => {
    const s = performance.now();
    const t = await registerAndLogin(n);
    loginMs.push(performance.now() - s);
    return t;
  });
  console.log(`  cadastro+login: ${Date.now() - t0} ms`);

  // 2) conexões WebSocket simultâneas (balanceadas entre as réplicas do chat)
  const clients = names.map((n, i) => new ChatClient(n, tokens[i]));
  await Promise.all(clients.map((c) => c.connect(20_000)));
  const perInstance: Record<string, number> = {};
  for (const c of clients) perInstance[c.instance] = (perInstance[c.instance] ?? 0) + 1;
  console.log("  conexões por réplica do chat:", perInstance);

  // 3) grupos: cada grupo recebe USERS/GROUPS membros (usuários distintos por grupo, mais 1 membro compartilhado
  //    do grupo vizinho para gerar sobreposição); o criador é o primeiro membro.
  const per = Math.ceil(USERS / GROUPS);
  const groups: { id: string; members: number[] }[] = [];
  await pool(Array.from({ length: GROUPS }, (_, g) => g), 10, async (g) => {
    const members = Array.from({ length: per }, (_, k) => g * per + k).filter((i) => i < USERS);
    if (members.length < 2) members.push((members[0] + 1) % USERS);
    const res = await http<{ id: string }>("/chat/groups", {
      token: tokens[members[0]],
      body: { name: `grupo-${g}`, members: members.slice(1).map((i) => names[i]) },
    });
    if (res.status !== 201) throw new Error(`criar grupo ${g}: ${res.status}`);
    groups.push({ id: res.data.id, members });
  });
  console.log(`  grupos criados: ${groups.length}`);

  // 4) todos enviam MSGS mensagens ao seu grupo ao mesmo tempo; mede latência ponta a ponta no eco do remetente
  const sentAt = new Map<string, number>();
  const latencies: number[] = [];
  let deliveries = 0;
  let expected = 0;
  let errors = 0;
  for (const c of clients) {
    c.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === "error") errors++;
      if (m.type !== "message" || m.message.kind !== "group") return;
      deliveries++;
      const t = sentAt.get(m.message.content);
      if (t !== undefined && m.message.sender === c.username) latencies.push(performance.now() - t);
    });
  }
  const groupOf = new Map<number, (typeof groups)[number]>();
  for (const g of groups) for (const i of g.members) if (!groupOf.has(i)) groupOf.set(i, g);

  const tSend = performance.now();
  for (let i = 0; i < USERS; i++) {
    const g = groupOf.get(i)!;
    expected += MSGS * g.members.length;
  }
  await Promise.all(
    clients.map(async (c, i) => {
      const g = groupOf.get(i)!;
      for (let k = 0; k < MSGS; k++) {
        const tag = `${c.username}#${k}`;
        sentAt.set(tag, performance.now());
        c.send("group", g.id, tag);
        await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
      }
    })
  );

  // aguarda entregas (até 20 s após o último envio)
  const deadline = Date.now() + 20_000;
  while (deliveries < expected && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  const sendDuration = (performance.now() - tSend) / 1000;

  // 5) confere persistência: soma do histórico de cada grupo
  let persisted = 0;
  await pool(groups, 10, async (g) => {
    const res = await http<{ messages: any[] }>(`/chat/history?kind=group&id=${g.id}`, { token: tokens[g.members[0]] });
    persisted += res.data.messages.length;
  });
  const totalSent = USERS * MSGS;

  const report = {
    when: new Date().toISOString(),
    config: { USERS, GROUPS, MSGS },
    connectionsPerChatInstance: perInstance,
    loginLatencyMs: { p50: pct(loginMs, 50), p95: pct(loginMs, 95), p99: pct(loginMs, 99) },
    messagesSent: totalSent,
    messagesPersisted: persisted,
    deliveriesExpected: expected,
    deliveriesReceived: deliveries,
    deliveryRate: +(deliveries / expected).toFixed(4),
    serverErrors: errors,
    endToEndLatencyMs: {
      p50: +pct(latencies, 50).toFixed(1),
      p95: +pct(latencies, 95).toFixed(1),
      p99: +pct(latencies, 99).toFixed(1),
      max: +Math.max(0, ...latencies).toFixed(1),
    },
    throughputDeliveriesPerSec: +(deliveries / sendDuration).toFixed(1),
  };
  console.log(JSON.stringify(report, null, 2));

  mkdirSync("results", { recursive: true });
  writeFileSync(`results/load-${USERS}u-${GROUPS}g-${run}.json`, JSON.stringify(report, null, 2));

  clients.forEach((c) => c.close());
  const ok = persisted === totalSent && deliveries === expected && errors === 0;
  console.log(ok ? "RESULTADO: OK" : "RESULTADO: FALHOU (veja o relatório acima)");
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
