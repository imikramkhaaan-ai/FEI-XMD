import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";

function sameKey(given, expected) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readPhone(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 200) throw new Error("Request too large.");
  }
  return new URLSearchParams(body).get("phone");
}

function page(body, refresh = true) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="5">' : ""}<title>FEI XMD pairing</title>
<style>body{font-family:system-ui,sans-serif;text-align:center;margin:40px 16px;background:#0b141a;color:#e9edef}
svg{width:min(320px,90vw);height:auto;border-radius:12px}
input,button{font:inherit;padding:10px;border-radius:8px;border:0}button{background:#25d366}
.code{font:700 40px monospace;letter-spacing:4px}</style></head>
<body><h1>FEI XMD</h1>${body}</body></html>`;
}

/**
 * Serves the current WhatsApp QR code. Whoever scans it links their account to
 * the bot, so the page is only shown to requests that carry the key.
 */
export async function startPairingPage({ runtime, port, key }) {
  const secret = String(key || "").trim() || randomBytes(12).toString("hex");
  let qr = "";
  let code = "";
  runtime.on("qr", value => { qr = value; });
  runtime.on("connected", () => { qr = ""; code = ""; });
  // A code only works on the connection that issued it.
  runtime.on("socketCreated", () => { qr = ""; code = ""; });

  const server = http.createServer(async (request, response) => {
    const send = (code, html) => {
      response.writeHead(code, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer"
      });
      response.end(html);
    };
    try {
      const url = new URL(request.url, "http://localhost");
      if (url.pathname === "/health") return send(200, "ok");
      if (!sameKey(url.searchParams.get("key"), secret)) {
        return send(401, page("<p>Open the pairing link printed in the bot's logs.</p>"));
      }
      const status = runtime.getStatus();
      // The form reloads itself only while nobody is typing in it.
      const form = (message = "") => `<h2>Or use a pairing code</h2>${message}
<form method="post" action="/?key=${encodeURIComponent(secret)}">
<input name="phone" inputmode="tel" placeholder="Number with country code" required>
<button>Get code</button></form>
<script>const i=document.querySelector("input");setInterval(()=>{if(!i.value&&document.activeElement!==i)location.replace(location.href)},5000)</script>`;
      if (request.method === "POST") {
        try {
          code = (await runtime.requestPairingCode(await readPhone(request))).code;
        } catch (error) {
          console.warn("Pairing code request failed:", error.message);
          return send(200, page(`<p>Could not get a code. Check the number and try again in a minute.</p>
<p><a style="color:#25d366" href="/?key=${encodeURIComponent(secret)}">Back</a></p>`, false));
        }
        response.writeHead(303, { location: "/?key=" + encodeURIComponent(secret) });
        return response.end();
      }
      if (status.connected) return send(200, page("<h2>Connected</h2><p>WhatsApp is linked. You can close this page.</p>"));
      if (status.status === "logged_out") return send(200, page("<p>Logged out. Restart the bot to pair again.</p>"));
      if (code && !status.paired) {
        return send(200, page(`<p class="code">${code.slice(0, 4)}-${code.slice(4)}</p>
<p>On your phone: WhatsApp → Linked devices → Link a device → Link with phone number instead. Enter this code.</p>`));
      }
      if (!qr || status.paired) return send(200, page("<p>Connecting to WhatsApp…</p>"));
      const svg = await QRCode.toString(qr, { type: "svg", margin: 2 });
      return send(200, page(`${svg}<p>On your phone: WhatsApp → Linked devices → Link a device, then scan.</p>${form()}`, false));
    } catch (error) {
      console.warn("Pairing page request failed:", error.message);
      return send(500, page("<p>Something went wrong. Retrying…</p>"));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  console.log("QR pairing page: open /?key=" + secret + " on this service's domain.");

  return {
    close() {
      server.close();
      server.closeAllConnections();
    }
  };
}
