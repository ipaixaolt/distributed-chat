import Fastify, { type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import jwt from "jsonwebtoken";
import { ChatError, type ChatCore } from "./core.js";
import type { Hub } from "./hub.js";

export function verifyToken(token: string, secret: string): string | null {
  try {
    const p = jwt.verify(token, secret) as jwt.JwtPayload;
    return p.sub ?? null;
  } catch {
    return null;
  }
}

export async function buildApp(opts: { core: ChatCore; hub: Hub; secret: string; instance: string }) {
  const { core, hub, secret, instance } = opts;
  const app = Fastify({ logger: false });

  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  // Aceita corpo JSON vazio (ex.: POST/DELETE sem corpo enviados com Content-Type json).
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (!body) return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      const err = new Error("JSON inválido.") as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof ChatError) return reply.status(err.status).send({ error: err.message });
    if (err?.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    console.error(err);
    return reply.status(500).send({ error: "Erro interno." });
  });

  const bearer = (req: FastifyRequest): string => (req.headers.authorization ?? "").replace(/^Bearer /, "");
  const requireUser = (req: FastifyRequest): { user: string; token: string } => {
    const token = bearer(req);
    const user = token ? verifyToken(token, secret) : null;
    if (!user) throw new ChatError("Não autenticado.", 401);
    return { user, token };
  };

  app.get("/health", async () => ({ status: "ok", service: "chat", instance, connections: hub.count() }));

  app.get("/chat/conversations", async (req) => core.conversations(requireUser(req).user));

  // "Apagar conversa": remove as mensagens para TODOS os participantes.
  app.delete("/chat/conversations", async (req) => {
    const { user } = requireUser(req);
    const q = req.query as Record<string, unknown>;
    await core.deleteConversation(user, q.kind, q.id);
    return { ok: true };
  });

  // "Sair da conversa": some apenas para quem saiu (em grupo, deixa de ser participante).
  app.post("/chat/conversations/leave", async (req) => {
    const { user } = requireUser(req);
    const q = req.query as Record<string, unknown>;
    await core.leaveConversation(user, q.kind, q.id);
    return { ok: true };
  });

  app.get("/chat/history", async (req) => {
    const { user } = requireUser(req);
    const q = req.query as Record<string, unknown>;
    return { messages: await core.history(user, q.kind, q.id) };
  });

  app.post("/chat/groups", async (req, reply) => {
    const { user, token } = requireUser(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const group = await core.createGroup(user, b.name, b.members, token);
    return reply.status(201).send(group);
  });

  // Adiciona pessoas a um grupo existente (novos participantes não veem mensagens anteriores).
  app.post("/chat/groups/:id/members", async (req) => {
    const { user, token } = requireUser(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    return core.addMembers(user, (req.params as { id: string }).id, b.members, token);
  });

  app.get("/ws", { websocket: true }, (socket, req) => {
    const token = new URL(req.url, "http://localhost").searchParams.get("token") ?? "";
    const user = verifyToken(token, secret);
    if (!user) {
      socket.close(4401, "unauthorized");
      return;
    }

    hub.add(user, socket);
    socket.send(JSON.stringify({ type: "ready", user, instance }));

    const ping = setInterval(() => {
      if (socket.readyState === 1) socket.ping();
    }, 25_000);

    socket.on("message", async (raw: Buffer) => {
      let data: any;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        socket.send(JSON.stringify({ type: "error", error: "JSON inválido." }));
        return;
      }
      if (data?.type !== "send") {
        socket.send(JSON.stringify({ type: "error", error: "Tipo de frame desconhecido." }));
        return;
      }
      try {
        // O remetente é SEMPRE o usuário autenticado no handshake (nunca vem do cliente).
        const msg = await core.send(user, data, token);
        socket.send(JSON.stringify({ type: "ack", clientId: data.clientId ?? null, id: msg.id }));
      } catch (err: any) {
        const error = err instanceof ChatError ? err.message : "Erro interno.";
        if (!(err instanceof ChatError)) console.error(err);
        socket.send(JSON.stringify({ type: "error", clientId: data.clientId ?? null, error }));
      }
    });

    socket.on("close", () => {
      clearInterval(ping);
      hub.remove(user, socket);
    });
    socket.on("error", () => socket.close());
  });

  return app;
}
