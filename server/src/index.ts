import "./env.js";
import http from "node:http";
import express from "express";
import { env } from "./env.js";
import { attachMediaServer } from "./media-server.js";
import { startDialer } from "./dialer.js";

const app = express();
app.get("/health", (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

const server = http.createServer(app);
attachMediaServer(server, "/media-stream");

server.listen(env.port, () => {
  console.log(`[server] voice relay & dialer listening on :${env.port}`);
  if (process.env.DISABLE_DIALER !== "true") startDialer();
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`[server] ${sig} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
