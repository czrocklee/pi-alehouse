// Preloaded into both smoke processes. Catch unexpected in-process network
// attempts (including ones caught by an extension); not an OS sandbox.
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import tls from "node:tls";

function refuse() {
  process.exitCode = 1;
  process.stderr.write("Unexpected network attempt in Pi product smoke\n");
  throw new Error("Product smoke is offline");
}

globalThis.fetch = refuse;
http.request = http.get = https.request = https.get = refuse;
net.connect = net.createConnection = net.Socket.prototype.connect = tls.connect = refuse;
syncBuiltinESMExports();
