import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";

function sameKey(given, expected) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function page(body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="5"><title>FEI XMD pairing</title>
<style>body{font-family:system-ui,sans-serif;text-align:center;margin:40px 16px;background:#0b141a;color:#e9edef}
svg{width:min(320px,90vw);height:auto;border-radius:12px}</style></head>
<body><h1>FEI XMD</h1>${body}</body></html>`;
}

/**
 * Serves the current WhatsApp QR code. Whoever scans it links their account to
 * the bot, so the page is only shown to requests that carry the key.
 */
export async function startPairingPage({ runtime, port, key }) {
  const secret = String(key || "").trim() || randomBytes(12).toString("hex");
  let qr = "";
  runtime.on("qr", value => { qr = value; });
  runtime.on("connected", () => { qr = ""; });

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
      if (status.connected) return send(200, page("<h2>Connected</h2><p>WhatsApp is linked. You can close this page.</p>"));
      if (status.status === "logged_out") return send(200, page("<p>Logged out. Restart the bot to pair again.</p>"));
      if (!qr || status.paired) return send(200, page("<p>Connecting to WhatsApp…</p>"));
      const svg = await QRCode.toString(qr, { type: "svg", margin: 2 });
      return send(200, page(`${svg}<p>On your phone: WhatsApp → Linked devices → Link a device, then scan.</p>`));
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
