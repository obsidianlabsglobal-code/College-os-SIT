import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { randomBytes } from "node:crypto";
import { ChannelError } from "../channel-transport";

// A small SMTP client for one provider shape: implicit TLS on port 465 (Gmail's smtp.gmail.com), AUTH PLAIN with an app
// password, one plain-text message per connection. No dependency. The server certificate is always checked. Errors become
// ChannelError categories and never carry a recipient, a subject, a body, the login or the server's reply text.

export type SmtpSocket = Pick<TLSSocket, "write" | "end" | "destroy" | "on" | "once" | "setTimeout">;
export type SmtpConnect = (host: string, port: number) => SmtpSocket;
export type SmtpMessage = { from: string; fromName?: string; to: string; subject: string; text: string };
export type SmtpOptions = { host: string; port: number; user: string; password: string; timeoutMs: number; connect?: SmtpConnect };

const defaultConnect: SmtpConnect = (host, port) => tlsConnect({ host, port, servername: host, minVersion: "TLSv1.2", rejectUnauthorized: true });

/** RFC 2047 encoded word for a header value with any non-ASCII character; plain ASCII passes through unchanged. */
export function encodeHeader(value: string) {
  const clean = value.replace(/[\r\n]+/g, " ");
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

/** The full message in RFC 5322 form, body base64 in 76-character lines so no line is too long and no line starts with ".". */
export function buildMessage(message: SmtpMessage, now = new Date()) {
  const domain = message.from.split("@")[1] ?? "localhost";
  const from = message.fromName ? `${encodeHeader(message.fromName)} <${message.from}>` : message.from;
  const body = Buffer.from(message.text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
  return [
    `From: ${from}`, `To: ${message.to}`, `Subject: ${encodeHeader(message.subject)}`, `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomBytes(16).toString("hex")}@${domain}>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64", "", body,
  ].join("\r\n");
}

/** Plain category for an SMTP reply code that is not the one expected. */
export function smtpCategory(code: number) {
  if (code === 535 || code === 534 || code === 530) return "auth" as const;
  if (code === 421 || code === 450 || code === 451 || code === 452) return code === 421 || code === 452 ? "rate_limited" as const : "provider_unavailable" as const;
  if (code >= 400 && code < 500) return "provider_unavailable" as const;
  if (code === 550 || code === 553 || code === 501) return "rejected" as const;
  return "rejected" as const;
}

/** Sends one message. Resolves when the server has accepted it (250 after DATA). */
export function sendSmtp(message: SmtpMessage, options: SmtpOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    let socket: SmtpSocket;
    let settled = false;
    let buffer = "";
    let waiting: ((code: number) => void) | null = null;
    const finish = (error?: ChannelError) => {
      if (settled) return;
      settled = true;
      try { if (error) socket.destroy(); else socket.end(); } catch { /* already closed */ }
      if (error) reject(error); else resolve();
    };
    try {
      socket = (options.connect ?? defaultConnect)(options.host, options.port);
    } catch {
      reject(new ChannelError("network", "email"));
      return;
    }
    socket.setTimeout(options.timeoutMs);
    socket.on("timeout", () => finish(new ChannelError("timeout", "email")));
    socket.on("error", () => finish(new ChannelError("network", "email")));
    socket.on("close", () => finish(new ChannelError("network", "email")));
    socket.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      // A reply ends with a line "NNN text"; earlier lines of a multi-line reply are "NNN-text".
      for (;;) {
        const end = buffer.indexOf("\r\n");
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (/^\d{3}-/.test(line)) continue;
        const code = /^(\d{3})/.exec(line) ? Number(line.slice(0, 3)) : 0;
        const next = waiting;
        waiting = null;
        next?.(code);
      }
    });
    const reply = () => new Promise<number>(r => { waiting = r; });
    const expect = async (codes: number[], send?: string) => {
      if (send !== undefined) socket.write(send);
      const code = await reply();
      if (!codes.includes(code)) throw new ChannelError(code ? smtpCategory(code) : "network", "email");
    };
    (async () => {
      await expect([220]);
      await expect([250], `EHLO ${options.host === "localhost" ? "localhost" : "nexus"}\r\n`);
      const plain = Buffer.from(`\0${options.user}\0${options.password}`, "utf8").toString("base64");
      await expect([235], `AUTH PLAIN ${plain}\r\n`);
      await expect([250], `MAIL FROM:<${message.from}>\r\n`);
      await expect([250, 251], `RCPT TO:<${message.to}>\r\n`);
      await expect([354], "DATA\r\n");
      await expect([250], `${buildMessage(message)}\r\n.\r\n`);
      socket.write("QUIT\r\n");
      finish();
    })().catch(error => finish(error instanceof ChannelError ? error : new ChannelError("network", "email")));
  });
}
