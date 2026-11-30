// The plugin's local socket for `paseo-ensemble`: one JSON request line in, one JSON reply line out. Only this user may
// connect (the folder is 0700 and the socket 0600), since a command can start agents. A socket another running daemon
// already answers on is left alone; a stale one is replaced.
import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { dirname } from "node:path";
import type { ShimRequest, ShimResponse } from "./client-wire";

/** Whether something answers on the socket at `path` (another daemon's plugin). */
function answering(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!existsSync(path)) return resolve(false);
    const socket = connect(path);
    const done = (live: boolean) => {
      socket.destroy();
      resolve(live);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    setTimeout(() => done(false), 1000).unref?.();
  });
}

export async function serveClient(path: string, handle: (request: ShimRequest) => Promise<ShimResponse>, log: (message: string) => void): Promise<() => void> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    chmodSync(dirname(path), 0o700);
  } catch {
    // Not ours to change; the socket's own mode still applies.
  }
  if (await answering(path)) {
    log(`[ensemble] ${path} is in use by another Paseo daemon; paseo-ensemble reaches that one.`);
    return () => undefined;
  }
  try {
    unlinkSync(path);
  } catch {
    // No stale socket.
  }
  const server: Server = createServer((socket) => {
    let buffer = "";
    let taken = false;
    socket.setEncoding("utf8");
    socket.on("error", () => undefined);
    socket.on("data", (chunk: string) => {
      if (taken) return;
      buffer += chunk;
      if (buffer.length > 1_000_000) {
        taken = true;
        socket.end(`${JSON.stringify({ text: "The request is too large.", isError: true })}\n`);
        return;
      }
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      taken = true;
      let request: ShimRequest;
      try {
        request = JSON.parse(buffer.slice(0, end)) as ShimRequest;
        if (typeof request?.command !== "string") throw new Error("no command");
      } catch {
        socket.end(`${JSON.stringify({ text: "Malformed request.", isError: true })}\n`);
        return;
      }
      void handle(request)
        .catch((error: unknown): ShimResponse => ({ text: error instanceof Error ? error.message : String(error), isError: true }))
        .then((response) => {
          if (!socket.destroyed) socket.end(`${JSON.stringify(response)}\n`);
        });
    });
  });
  server.on("error", (error) => log(`[ensemble] paseo-ensemble socket: ${String(error)}`));
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  try {
    chmodSync(path, 0o600);
  } catch {
    // The folder's mode still keeps others out.
  }
  log(`[ensemble] paseo-ensemble listens on ${path}`);
  return () => {
    server.close();
    try {
      unlinkSync(path);
    } catch {
      // Already gone.
    }
  };
}
