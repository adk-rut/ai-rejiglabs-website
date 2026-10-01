// Takeover from Telegram (#739, spec #734). Same seam as the other handler tests: the function is
// driven the way Vercel drives it, and every assertion is on what left it — the GHL outbound post
// and the Telegram sendMessage that did or did not happen.
//   node --test test/telegram-webhook.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { fakeFetch } from "./fake-fetch.mjs";
import webhook from "../api/telegram-webhook.js";

process.env.GHL_REJIG_API_KEY = "pit-test";
process.env.REJIG_SITECHAT_TELEGRAM_BOT_TOKEN = "tg-test-token";
process.env.REJIG_SITECHAT_TELEGRAM_CHAT_ID = "-100123";

const res = () => {
  const r = { code: null, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

const GHL = "https://services.leadconnectorhq.com";
const outboundRoute = [`POST ${GHL}/conversations/messages`, { status: 201, json: { messageId: "mo_1" } }];
// The card carries only the conversation id; the outbound post 404s without a contactId (live, #739).
const conversationRoute = [`GET ${GHL}/conversations/`, { json: { id: "cv_1", contactId: "ct_1" } }];
const tgRoute = ["POST https://api.telegram.org", { json: { ok: true, result: { message_id: 7 } } }];

const CARD = [
  "🙋 asked for a person",
  "Ann Smith · ann@example.com · +66811111111 · https://rejiglabs.com/pricing · en · last visitor message 4 min ago",
  "",
  "visitor: can I talk to a person?",
  "",
  "https://app.gohighlevel.com/v2/location/loc-test/conversations/conversations/cv_1",
  "ref: cv_1",
].join("\n");

const update = ({ chatId = "-100123", text = "on my way, 2pm works", reply = CARD } = {}) => ({
  update_id: 1,
  message: {
    message_id: 22,
    chat: { id: chatId, type: "private" },
    text,
    ...(reply === null ? {} : { reply_to_message: { message_id: 7, text: reply } }),
  },
});

const run = async ({ routes = [conversationRoute, outboundRoute, tgRoute], body }) => {
  const fake = fakeFetch(routes);
  const real = globalThis.fetch;
  globalThis.fetch = fake.fetch;
  const r = res();
  try {
    await webhook({ method: "POST", body }, r);
  } finally {
    globalThis.fetch = real;
  }
  const tg = fake.calls.filter((c) => c.url.includes("api.telegram.org"));
  const outbound = fake.calls.filter((c) => c.method === "POST" && c.url.endsWith("/conversations/messages"));
  return { r, fake, tg, outbound };
};

test("reply to a card: the ref: conversation is resolved to its contact, one Rut: outbound, 200, nothing sent back", async () => {
  const { r, fake, tg, outbound } = await run({ body: update() });
  assert.equal(r.code, 200);
  assert.equal(fake.calls[0].url, `${GHL}/conversations/cv_1`);
  assert.equal(outbound.length, 1);
  assert.deepEqual(
    { type: outbound[0].body.type, contactId: outbound[0].body.contactId, conversationId: outbound[0].body.conversationId, message: outbound[0].body.message },
    { type: "Live_Chat", contactId: "ct_1", conversationId: "cv_1", message: "Rut: on my way, 2pm works" },
  );
  assert.equal(tg.length, 0);
});

test("the conversation lookup 404s: the error is echoed, nothing is posted", async () => {
  const { r, tg, outbound } = await run({
    routes: [[`GET ${GHL}/conversations/`, { status: 404, json: { message: "not found" } }], tgRoute],
    body: update(),
  });
  assert.equal(r.code, 200);
  assert.equal(outbound.length, 0);
  assert.equal(tg.length, 1);
  assert.match(tg[0].body.text, /could not send.*404/i);
});

test("not a reply: the guidance line goes back, no GHL call", async () => {
  const { r, tg, outbound } = await run({ body: update({ reply: null }) });
  assert.equal(r.code, 200);
  assert.equal(outbound.length, 0);
  assert.equal(tg.length, 1);
  assert.match(tg[0].body.text, /reply to a ping to send it/);
});

// A reply to a bot message with no ref: footer (a rehearsal gate card, a ping) is a reaction, not
// a Takeover attempt: the bot stays silent rather than nagging with the guidance line (#1131).
test("reply to something without a ref: footer: silent, 200, no calls at all", async () => {
  const { r, fake } = await run({ body: update({ reply: "🚦 gate 2: approve the booking?" }) });
  assert.equal(r.code, 200);
  assert.equal(fake.calls.length, 0);
});

test("GHL refuses the post: the error is echoed back to Rut, still 200", async () => {
  const { r, tg, outbound } = await run({
    routes: [conversationRoute, [`POST ${GHL}/conversations/messages`, { status: 422, json: { message: "bad conversation" } }], tgRoute],
    body: update(),
  });
  assert.equal(r.code, 200);
  assert.equal(outbound.length, 1);
  assert.equal(tg.length, 1);
  assert.match(tg[0].body.text, /could not send/i);
  assert.match(tg[0].body.text, /422/);
});

test("another chat id: ignored, 200, no calls at all", async () => {
  const { r, fake } = await run({ routes: [], body: update({ chatId: "-100999" }) });
  assert.equal(r.code, 200);
  assert.equal(fake.calls.length, 0);
});
