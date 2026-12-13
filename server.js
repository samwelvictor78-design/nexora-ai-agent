require("dotenv").config();
const express = require("express");
const session = require("express-session");
const MongoStore = require("connect-mongo");
const mongoose = require("mongoose");
const rateLimit = require("express-rate-limit");
const axios = require("axios");
const OpenAI = require("openai");
const crypto = require("crypto");
const path = require("path");

const app = express();
app.set("trust proxy", 1);
app.use(express.json({
  limit: "1mb",
  verify: (req, res, buf) => { req.rawBody = Buffer.from(buf); }
}));
app.use(express.urlencoded({ extended: false }));
app.use(rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false }));

const sessionOptions = {
  secret: process.env.SESSION_SECRET || "development-only-change-this-secret",
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 8 * 60 * 60 * 1000 }
};
if (process.env.MONGODB_URI) {
  sessionOptions.store = MongoStore.create({ mongoUrl: process.env.MONGODB_URI, collectionName: "sessions" });
}
app.use(session(sessionOptions));

let dbReady = false;
const messageSchema = new mongoose.Schema({
  channel: { type: String, required: true },
  contact: String,
  contactName: String,
  direction: { type: String, enum: ["in", "out"], required: true },
  text: String,
  status: { type: String, default: "received" },
  externalId: { type: String, index: true },
  createdAt: { type: Date, default: Date.now }
});
messageSchema.index({ createdAt: -1 });
const Message = mongoose.models.Message || mongoose.model("Message", messageSchema);
const memoryMessages = [];
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

async function saveMessage(item) {
  const record = { ...item, createdAt: new Date() };
  if (dbReady) {
    try { await Message.create(record); return; } catch (e) { console.error("Message save:", e.message); }
  }
  memoryMessages.unshift(record);
  if (memoryMessages.length > 300) memoryMessages.pop();
}
async function listMessages() {
  if (dbReady) {
    try { return await Message.find().sort({ createdAt: -1 }).limit(150).lean(); } catch {}
  }
  return memoryMessages.slice(0, 150);
}
function requireAuth(req, res, next) {
  if (req.session && req.session.authenticated) return next();
  return res.status(401).json({ error: "Please sign in." });
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function verifyMetaSignature(req) {
  if (!process.env.META_APP_SECRET) return true; // Configure this secret in production.
  const signature = req.get("x-hub-signature-256") || "";
  if (!signature.startsWith("sha256=") || !req.rawBody) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", process.env.META_APP_SECRET).update(req.rawBody).digest("hex");
  return safeEqual(signature, expected);
}
async function aiReply(text, channel) {
  if (!openai) return "Thanks for contacting us. Your message has been received. A team member will get back to you shortly.";
  const completion = await openai.chat.completions.create({
    model: process.env.OPENAI_MODEL || "gpt-4o-mini",
    temperature: 0.4,
    max_tokens: 250,
    messages: [
      { role: "system", content: `${process.env.BOT_INSTRUCTIONS || "Be helpful, polite and concise."}\nYou are ${process.env.BOT_NAME || "NEXORA AI"} assisting ${process.env.BUSINESS_NAME || "the business"}. You are replying on ${channel}. Do not claim to have completed payments, bookings, refunds, account changes, or other real-world actions. Never request passwords, verification codes, or payment card details. For sensitive or uncertain issues, direct the person to a human.` },
      { role: "user", content: String(text).slice(0, 4000) }
    ]
  });
  return completion.choices?.[0]?.message?.content?.trim() || "Thanks for your message. A team member will assist you shortly.";
}
async function sendWhatsApp(to, text) {
  const { WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_API_VERSION = "v23.0" } = process.env;
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) throw new Error("WhatsApp credentials are not configured.");
  const url = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const response = await axios.post(url, {
    messaging_product: "whatsapp", recipient_type: "individual", to,
    type: "text", text: { preview_url: false, body: text }
  }, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
  await saveMessage({ channel: "whatsapp", contact: to, direction: "out", text, status: "sent", externalId: response.data?.messages?.[0]?.id });
}
async function sendFacebook(recipientId, text) {
  const { FACEBOOK_PAGE_ACCESS_TOKEN, GRAPH_API_VERSION = "v23.0" } = process.env;
  if (!FACEBOOK_PAGE_ACCESS_TOKEN) throw new Error("Facebook Page access token is not configured.");
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/me/messages`;
  await axios.post(url, { recipient: { id: recipientId }, message: { text } }, {
    params: { access_token: FACEBOOK_PAGE_ACCESS_TOKEN }
  });
  await saveMessage({ channel: "facebook", contact: recipientId, direction: "out", text, status: "sent" });
}
async function handleIncoming(channel, sender, text, name) {
  if (!sender || !text) return;
  await saveMessage({ channel, contact: sender, contactName: name || "", direction: "in", text, status: "received" });
  if (String(process.env.AUTO_REPLY).toLowerCase() !== "true") return;
  try {
    const answer = await aiReply(text, channel);
    if (channel === "whatsapp") await sendWhatsApp(sender, answer);
    else if (channel === "facebook") await sendFacebook(sender, answer);
  } catch (e) { console.error(`${channel} auto-reply failed:`, e.response?.data || e.message); }
}

app.get("/health", (req, res) => res.json({ ok: true, service: "NEXORA AI AGENT", database: dbReady ? "connected" : "not-connected", time: new Date().toISOString() }));
app.get("/webhook/whatsapp", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && safeEqual(token, process.env.WHATSAPP_VERIFY_TOKEN)) return res.status(200).send(challenge);
  return res.sendStatus(403);
});
app.post("/webhook/whatsapp", async (req, res) => {
  res.sendStatus(200);
  try {
    for (const entry of req.body.entry || []) for (const change of entry.changes || []) {
      for (const msg of change.value?.messages || []) {
        const contact = (change.value.contacts || []).find(c => c.wa_id === msg.from);
        const text = msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title;
        if (text) await handleIncoming("whatsapp", msg.from, text, contact?.profile?.name);
      }
    }
  } catch (e) { console.error("WhatsApp webhook:", e.message); }
});
app.get("/webhook/facebook", (req, res) => {
  if (req.query["hub.mode"] === "subscribe" && safeEqual(req.query["hub.verify_token"], process.env.META_VERIFY_TOKEN)) {
    return res.status(200).send(req.query["hub.challenge"]);
  }
  return res.sendStatus(403);
});
app.post("/webhook/facebook", async (req, res) => {
  if (!verifyMetaSignature(req)) return res.sendStatus(403);
  res.sendStatus(200);
  try {
    if (req.body.object !== "page") return;
    for (const entry of req.body.entry || []) for (const event of entry.messaging || []) {
      if (event.message && !event.message.is_echo) {
        await handleIncoming("facebook", event.sender?.id, event.message.text, "");
      }
    }
  } catch (e) { console.error("Facebook webhook:", e.message); }
});

app.post("/api/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }), (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (!process.env.ADMIN_PASSWORD || !process.env.ADMIN_EMAIL) return res.status(503).json({ error: "Set ADMIN_EMAIL and ADMIN_PASSWORD in your hosting environment first." });
  if (safeEqual(email, process.env.ADMIN_EMAIL.toLowerCase()) && safeEqual(password, process.env.ADMIN_PASSWORD)) {
    req.session.authenticated = true;
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: "Incorrect email or password." });
});
app.post("/api/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get("/api/me", (req, res) => res.json({ authenticated: !!req.session?.authenticated }));
app.get("/api/status", requireAuth, (req, res) => res.json({
  database: dbReady ? "connected" : "memory-only",
  ai: !!openai,
  whatsapp: !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID),
  facebook: !!(process.env.FACEBOOK_PAGE_ACCESS_TOKEN && process.env.FACEBOOK_PAGE_ID),
  autoReply: String(process.env.AUTO_REPLY).toLowerCase() === "true"
}));
app.get("/api/messages", requireAuth, async (req, res) => res.json(await listMessages()));
app.post("/api/reply", requireAuth, async (req, res) => {
  const { channel, recipient, text } = req.body || {};
  if (!["whatsapp", "facebook"].includes(channel) || !recipient || !text || String(text).length > 4000) return res.status(400).json({ error: "Provide a valid channel, recipient and message (max 4000 characters)." });
  try {
    if (channel === "whatsapp") await sendWhatsApp(recipient, text);
    else await sendFacebook(recipient, text);
    return res.json({ ok: true });
  } catch (e) { return res.status(400).json({ error: e.response?.data?.error?.message || e.message }); }
});
app.post("/api/draft", requireAuth, async (req, res) => {
  const text = String(req.body?.text || "").trim();
  if (!text) return res.status(400).json({ error: "Enter a message to draft a reply." });
  try { res.json({ reply: await aiReply(text, "dashboard draft") }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const port = process.env.PORT || 3000;
(async () => {
  if (process.env.MONGODB_URI) {
    try { await mongoose.connect(process.env.MONGODB_URI); dbReady = true; console.log("MongoDB connected"); }
    catch (e) { console.error("MongoDB connection failed; using temporary memory storage:", e.message); }
  }
  app.listen(port, "0.0.0.0", () => console.log(`NEXORA AI AGENT listening on ${port}`));
})();
