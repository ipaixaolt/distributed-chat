import os from "node:os";
import pg from "pg";
import { buildApp } from "./app.js";
import { PgUserRepo } from "./db.js";
import { AuthService } from "./service.js";

const port = Number(process.env.PORT ?? 3001);
const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) throw new Error("JWT_SECRET ausente ou curto demais (mín. 32 caracteres).");

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://chat:chat@localhost:5432/auth_db",
  max: 10,
});
const repo = new PgUserRepo(pool);
await repo.init();

const service = new AuthService(repo, secret, Number(process.env.BCRYPT_ROUNDS ?? 10));
const instance = process.env.INSTANCE_ID ?? os.hostname();
const app = buildApp(service, instance);

await app.listen({ port, host: "0.0.0.0" });
console.log(`auth-service [${instance}] ouvindo na porta ${port}`);

// Encerramento limpo (sem isso o `docker stop` espera 10 s, pois o PID 1 ignora o SIGTERM).
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    setTimeout(() => process.exit(0), 3000).unref();
    app.close().finally(() => process.exit(0));
  });
}
