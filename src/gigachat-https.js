import { readFileSync } from "node:fs";
import https from "node:https";
import { Readable } from "node:stream";
import { getCACertificates } from "node:tls";

const rootCA = readFileSync(new URL("../certs/russian-ca.pem", import.meta.url), "utf8");
const agent = new https.Agent({
  keepAlive: true,
  ca: [...getCACertificates("default"), rootCA],
});

// Этот агент используется только для OAuth и генерации GigaChat.
export function postToGigaChat(url, { headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, { agent, method: "POST", headers, signal }, (incoming) => {
      const { statusCode: status } = incoming;
      const empty = status === 204 || status === 205 || status === 304;
      if (empty) incoming.resume();
      resolve(new Response(empty ? null : Readable.toWeb(incoming), { status, headers: incoming.headers }));
    });
    request.on("error", reject);
    request.end(body.toString());
  });
}
