import os from "node:os";
import { MongoClient } from "mongodb";
import { buildApp } from "./app.js";
import { ChatCore } from "./core.js";
import { Hub } from "./hub.js";
import { HttpUserDirectory, MongoStore, RedisBus } from "./infra.js";

const port = Number(process.env.PORT ?? 3002);
const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32) throw new Error("JWT_SECRET ausente ou curto demais (mín. 32 caracteres).");

const instance = process.env.INSTANCE_ID ?? os.hostname();

const store = new MongoStore(
  new MongoClient(process.env.MONGO_URL ?? "mongodb://localhost:27017", { maxPoolSize: 20 }),
  process.env.MONGO_DB ?? "chat"
);
await store.init();

const bus = new RedisBus(process.env.REDIS_URL ?? "redis://localhost:6379");
const hub = new Hub();
// Todo evento (publicado por qualquer réplica) chega aqui e é entregue às conexões locais.
bus.onEvent((e) => hub.deliver(e));

const core = new ChatCore(store, bus, new HttpUserDirectory(process.env.AUTH_URL ?? "http://localhost:3001"));
const app = await buildApp({ core, hub, secret, instance });

await app.listen({ port, host: "0.0.0.0" });
console.log(`chat-service [${instance}] ouvindo na porta ${port}`);
