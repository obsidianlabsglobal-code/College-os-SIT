import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mailStatus, sendMail } from "../lib/email";
import { mailCaps } from "../lib/email/quota";
import { buildMessage, encodeHeader, sendSmtp, type SmtpSocket } from "../lib/email/smtp";
import { ChannelError } from "../lib/channel-transport";

const remote = "postgresql://nexus_app@db.example/neondb";
const gmailEnv = { DATABASE_URL: remote, NEXUS_MAIL_PROVIDER: "gmail", NEXUS_GMAIL_USER: "College.OS@gmail.com", NEXUS_GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop" };

/** A fake SMTP server: answers each command from a script and records what the client wrote. */
function fakeServer(answers: Record<string, string>, greeting = "220 smtp.gmail.com ESMTP\r\n") {
  const written: string[] = [];
  let connectedTo = "";
  const connect = (host: string, port: number) => {
    connectedTo = `${host}:${port}`;
    const socket = new EventEmitter() as EventEmitter & SmtpSocket;
    let inData = false;
    socket.setTimeout = (() => socket) as unknown as SmtpSocket["setTimeout"];
    socket.end = (() => socket) as unknown as SmtpSocket["end"];
    socket.destroy = (() => socket) as unknown as SmtpSocket["destroy"];
    socket.write = ((chunk: string) => {
      written.push(chunk);
      const verb = inData ? "BODY" : chunk.split(/[ :\r]/)[0];
      if (verb === "DATA") inData = true;
      if (verb === "BODY") inData = false;
      const answer = answers[verb];
      if (answer !== undefined) setImmediate(() => socket.emit("data", Buffer.from(answer)));
      return true;
    }) as unknown as SmtpSocket["write"];
    setImmediate(() => socket.emit("data", Buffer.from(greeting)));
    return socket;
  };
  return { connect, written, target: () => connectedTo };
}

const happy = { EHLO: "250-smtp.gmail.com at your service\r\n250-AUTH LOGIN PLAIN\r\n250 SMTPUTF8\r\n", AUTH: "235 2.7.0 Accepted\r\n",
  MAIL: "250 2.1.0 OK\r\n", RCPT: "250 2.1.5 OK\r\n", DATA: "354 Go ahead\r\n", BODY: "250 2.0.0 OK queued\r\n", QUIT: "221 bye\r\n" };

test("gmail is chosen only from the environment and its status never shows the password or the address", () => {
  const live = mailStatus(gmailEnv);
  assert.deepEqual(live, { state: "live", provider: "gmail", detail: "Sent through Gmail from gmail.com." });
  assert.equal(mailStatus({ ...gmailEnv, NEXUS_GMAIL_APP_PASSWORD: "" }).state, "not_configured");
  assert.equal(mailStatus({ ...gmailEnv, NEXUS_GMAIL_APP_PASSWORD: "short" }).state, "not_configured");
  assert.equal(mailStatus({ ...gmailEnv, NEXUS_GMAIL_USER: "not an address" }).state, "not_configured");
  assert.ok(!JSON.stringify(live).includes("college.os"));
});

test("gmail applies its own daily and monthly caps unless set", () => {
  assert.deepEqual(mailCaps(gmailEnv), { daily: 400, monthly: 12000, reserve: 30 });
  assert.deepEqual(mailCaps({ ...gmailEnv, NEXUS_MAIL_DAILY_CAP: "50" }), { daily: 50, monthly: 12000, reserve: 30 });
});

test("a message goes to smtp.gmail.com:465 with AUTH PLAIN, from the Gmail address, body base64", async () => {
  const server = fakeServer(happy);
  const sent = await sendMail({ to: " riya@college.example ", subject: "482913 is your NEXUS\r\nsign-in code", text: "Your code is 482913." },
    { env: { ...gmailEnv, NEXUS_MAIL_FROM: "NEXUS College OS" }, smtpConnect: server.connect });
  assert.deepEqual(sent, { provider: "gmail", id: null });
  assert.equal(server.target(), "smtp.gmail.com:465");
  const auth = server.written.find(w => w.startsWith("AUTH PLAIN "))!;
  assert.equal(Buffer.from(auth.slice(11).trim(), "base64").toString(), "\0college.os@gmail.com\0abcdefghijklmnop");
  assert.ok(server.written.includes("MAIL FROM:<college.os@gmail.com>\r\n"));
  assert.ok(server.written.includes("RCPT TO:<riya@college.example>\r\n"));
  const body = server.written.find(w => w.startsWith("From:"))!;
  assert.match(body, /^From: NEXUS College OS <college\.os@gmail\.com>\r\n/);
  assert.match(body, /\r\nSubject: 482913 is your NEXUS sign-in code\r\n/);
  assert.match(body, /\r\n\.\r\n$/);
  assert.ok(body.includes(Buffer.from("Your code is 482913.").toString("base64")));
  assert.equal(server.written.at(-1), "QUIT\r\n");
});

test("smtp failures become plain categories with no server text", async () => {
  const cases: [Record<string, string>, string][] = [
    [{ ...happy, AUTH: "535-5.7.8 Username and Password not accepted\r\n535 5.7.8 riya@college.example\r\n" }, "auth"],
    [{ ...happy, RCPT: "550 5.1.1 riya@college.example does not exist\r\n" }, "rejected"],
    [{ ...happy, BODY: "421 4.7.0 Try again later\r\n" }, "rate_limited"],
    [{ ...happy, MAIL: "451 4.3.0 Temporary\r\n" }, "provider_unavailable"],
  ];
  for (const [answers, category] of cases) {
    const server = fakeServer(answers);
    await assert.rejects(sendSmtp({ from: "a@gmail.com", to: "riya@college.example", subject: "s", text: "t" },
      { host: "smtp.gmail.com", port: 465, user: "a@gmail.com", password: "abcdefghijklmnop", timeoutMs: 2000, connect: server.connect }),
    (error: unknown) => error instanceof ChannelError && error.category === category && !error.message.includes("riya"), category);
  }
});

test("a closed connection or a connect error is a network failure", async () => {
  const closing = (host: string, port: number) => {
    const socket = fakeServer(happy, "").connect(host, port) as EventEmitter & SmtpSocket;
    setImmediate(() => socket.emit("close"));
    return socket;
  };
  await assert.rejects(sendSmtp({ from: "a@gmail.com", to: "b@x.example", subject: "s", text: "t" },
    { host: "smtp.gmail.com", port: 465, user: "a@gmail.com", password: "abcdefghijklmnop", timeoutMs: 2000, connect: closing }),
  (error: unknown) => error instanceof ChannelError && error.category === "network");
});

test("headers are encoded and the body never has a line starting with a dot", () => {
  assert.equal(encodeHeader("plain"), "plain");
  assert.equal(encodeHeader("ಕನ್ನಡ"), `=?UTF-8?B?${Buffer.from("ಕನ್ನಡ").toString("base64")}?=`);
  const message = buildMessage({ from: "a@gmail.com", to: "b@x.example", subject: "s", text: ".\n.hidden\n" + "x".repeat(300) });
  const body = message.split("\r\n\r\n")[1];
  assert.ok(body.split("\r\n").every(line => !line.startsWith(".") && line.length <= 76));
});
