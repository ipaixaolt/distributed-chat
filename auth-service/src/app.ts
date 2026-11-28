import Fastify, { type FastifyRequest } from "fastify";
import { AuthError, type AuthService } from "./service.js";

export function buildApp(service: AuthService, instance: string) {
  const app = Fastify({ logger: false });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof AuthError) return reply.status(err.status).send({ error: err.message });
    if (err?.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    console.error(err);
    return reply.status(500).send({ error: "Erro interno." });
  });

  const requireUser = (req: FastifyRequest): string => {
    const h = req.headers.authorization ?? "";
    if (!h.startsWith("Bearer ")) throw new AuthError("Não autenticado.", 401);
    return service.verify(h.slice(7));
  };

  app.get("/health", async () => ({ status: "ok", service: "auth", instance }));

  app.post("/auth/register", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    await service.register(String(b.email ?? ""), String(b.name ?? ""), String(b.password ?? ""));
    return reply.status(201).send({ message: "Usuário criado com sucesso." });
  });

  app.post("/auth/login", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const result = await service.login(String(b.email ?? ""), String(b.password ?? ""));
    return { ...result, instance };
  });

  // Usado pelo chat-service para validar destinatários (integração entre serviços)
  // e pelo front-end para exibir o nome de cada contato.
  app.get("/auth/users/:email", async (req, reply) => {
    requireUser(req);
    const user = await service.getUser((req.params as { email: string }).email);
    if (!user) return reply.status(404).send({ error: "Usuário não encontrado." });
    return user;
  });

  // Autocomplete de pessoas (por nome ou e-mail).
  app.get("/auth/users", async (req) => {
    const me = requireUser(req);
    const q = String((req.query as Record<string, unknown>).q ?? "");
    return { users: await service.search(q, me) };
  });

  return app;
}
