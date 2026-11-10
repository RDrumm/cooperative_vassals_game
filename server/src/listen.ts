/** Starts listening on the configured address and warns when that exposes the server to the network. */
import type { Config } from "./config.ts";

/** The part of a Fastify instance `startListening` needs. */
export interface Listenable {
  listen: (options: { port: number; host: string }) => Promise<string>;
  log: { warn: (fields: object, message: string) => void };
}

/** Binds to `config.host` and `config.port`; never to anything else. */
export async function startListening(app: Listenable, config: Pick<Config, "port" | "host" | "listensOnNetwork">): Promise<void> {
  await app.listen({ port: config.port, host: config.host });
  if (config.listensOnNetwork) {
    app.log.warn({ host: config.host }, "listening on the network: other machines can connect (plain HTTP)");
  }
}
