import "./lib/install-session-log-redaction.js";
import "dotenv/config";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  Browsers,
  downloadContentFromMessage,
  normalizeMessageContent,
  WAMessageStubType,
  fetchLatestWaWebVersion
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import fs from "node:fs";
import readline from "node:readline";
import { loadPlugins } from "./lib/plugin-loader.js";
import { PersistentMessageCache } from "./lib/message-cache.js";
import { isMessageAllowedByMode } from "./lib/bot-mode.js";
import { restoreSubbots } from "./lib/subbot-manager.js";
import { createStatusRecovery } from "./lib/status-recovery.js";
import { getReconnectDelay } from "./lib/reconnect-policy.js";

const logger = pino({ level: process.env.LOG_LEVEL || "silent" });
const authDir = "./auth_info";
const messageCache = new PersistentMessageCache({ file: "./data/message-cache.bin", maxEntries: 2000, ttlMs: 24 * 60 * 60 * 1000 });
// Persist outgoing messages so WhatsApp retry receipts can request the original payload.
const retryMessageCache = new PersistentMessageCache({ file: "./data/outgoing-retry-cache.bin", maxEntries: 1500, ttlMs: 48 * 60 * 60 * 1000 });
const statusRecovery = createStatusRecovery();
let config;
let plugins;
let socketGeneration = 0;
let reconnectTimer;
let reconnectAttempts = 0;
let reconnectScheduled = false;
let stableConnectionTimer;
let shuttingDown = false;
let pairingRequestedFor = -1;
let pairingIssued = false;
let phoneNumber = process.env.BOT_PHONE_NUMBER || "";
let restoredSubbotsGeneration = -1;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// WhatsApp sometimes returns HTTP 500 for a transient ACK stream error.
// Baileys maps that response to badSession (500), but it is NOT a logged-out
// device. Only an actual 401 loggedOut response is terminal.
function isTerminalWhatsAppDisconnect(code, error) {
  if (code === DisconnectReason.loggedOut) return true;
  if (code !== DisconnectReason.badSession) return false;
  const payload = error?.output?.payload || {};
  const data = error?.data || {};
  const details = [error?.message, payload?.message, data?.message]
    .filter(Boolean).join(" ");
  const transientAckFailure = data?.tag === "ack" ||
    /stream errored\s*\(ack\)|an internal server error occurred/i.test(details);
  return !transientAckFailure;
}

function scheduleReconnect(generation, reason) {
  if (shuttingDown || generation !== socketGeneration || reconnectScheduled) return;
  reconnectScheduled = true;
  const delay = getReconnectDelay(reconnectAttempts++, pairingIssued);
  console.log("[" + new Date().toISOString() + "] Reconnecting in " + Math.round(delay / 1000) + " seconds...");
  reconnectTimer = setTimeout(async () => {
    reconnectScheduled = false;
    if (shuttingDown || generation !== socketGeneration) return;
    try {
      await startBot();
    } catch (error) {
      console.error("Reconnect startup failed:", error?.message || reason?.message || "unknown error");
      scheduleReconnect(socketGeneration, error);
    }
  }, delay);
}

async function askPhone() {
  if (phoneNumber) return phoneNumber.replace(/\D/g, "");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  phoneNumber = await new Promise(resolve => rl.question(
    "WhatsApp number with country code (digits only): ", answer => {
      rl.close();
      resolve(answer.trim());
    }
  ));
  phoneNumber = phoneNumber.replace(/\D/g, "");
  return phoneNumber;
}

function remember(message) {
  const key = message?.key;
  if (!key?.remoteJid || !key?.id || !message.message) return;
  messageCache.set(key.remoteJid + ":" + key.id, message);
}

async function handleStatusMessage(sock, message) {
  const mode = String(config.statusReact || "off").toLowerCase();
  const owner = message.key?.participant;
  if (!owner || !["green", "random"].includes(mode)) return;
  const emojis = ["💝", "💖", "💗", "💓", "💞", "💕", "💟", "❣️", "💔", "❤️‍🔥", "❤️‍🩹", "♥️", "❤️", "🧡", "💛", "💚", "💙", "💜", "🤎", "🖤", "🤍", "🩷", "🩵", "🩶"];
  const reaction = mode === "green" ? "💚" : emojis[Math.floor(Math.random() * emojis.length)];
  try {
    await sock.sendMessage("status@broadcast", { react: { text: reaction, key: message.key } }, { statusJidList: [owner] });
  } catch (error) { console.error("Status reaction failed:", error.message); }
}

async function captureStatusMessages(messages, sock) {
  if (!config.autoStatusSeen) return;
  for (const message of messages || []) {
    if (message?.key?.remoteJid !== "status@broadcast" || !message.key.id || !message.message) continue;
    await statusRecovery.enqueue(message);
  }
  await statusRecovery.flush(sock);
}

async function requestPairingCode(sock, state, generation) {
  if (state.creds.registered || pairingIssued || pairingRequestedFor === generation) return;
  pairingRequestedFor = generation;

  try {
    // Wait for the actual WebSocket open state, but do not add the old
    // post-open five-second delay. Sending before ws.isOpen throws
    // "Connection Closed" and never produces a pairing code.
    const deadline = Date.now() + 20_000;
    while (!sock.ws?.isOpen && Date.now() < deadline) {
      if (generation !== socketGeneration || state.creds.registered) return;
      await sleep(200);
    }
    if (generation !== socketGeneration || state.creds.registered) return;
    if (!sock.ws?.isOpen) {
      throw new Error("WebSocket did not open before the pairing request");
    }

    console.log("WhatsApp pairing socket ready; requesting code.");
    const code = await sock.requestPairingCode(phoneNumber);
    pairingIssued = true;
    console.log("\\nPAIRING CODE: " + code.match(/.{1,4}/g).join("-"));
    console.log("WhatsApp > Linked devices > Link a device > Link with phone number instead");
  } catch (error) {
    console.error("Pairing code error:", error.message);
    console.error("The saved auth_info folder was not deleted.");
  }
}

async function startBot(authState = null) {
  const generation = ++socketGeneration;
  const { state, saveCreds } = authState || await useMultiFileAuthState(authDir);
  const waVersionResult = await fetchLatestWaWebVersion();
  if (!waVersionResult?.isLatest || !Array.isArray(waVersionResult.version) || waVersionResult.version.length !== 3) {
    throw new Error("Could not resolve current WhatsApp Web version; refusing stale bundled version.");
  }
  const sock = makeWASocket({
    version: waVersionResult.version,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger)
    },
    getMessage: async key => retryMessageCache.get(key.remoteJid + ":" + key.id)?.message,
    // WhatsApp currently withholds View Once payloads from WEB-class linked devices.
    // Android companion identity is required for incoming View Once media delivery.
    browser: Browsers.android("Chrome"),
    logger,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    connectTimeoutMs: 60_000,
    defaultQueryTimeoutMs: 60_000,
    keepAliveIntervalMs: 25_000
  });
  // Cache each successfully sent payload for Baileys Signal retry requests.
  const sendMessage = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, options) => {
    const sent = await sendMessage(jid, content, options);
    try {
      if (sent?.key?.remoteJid && sent?.key?.id && sent?.message) {
        retryMessageCache.set(sent.key.remoteJid + ":" + sent.key.id, sent);
      }
    } catch (error) {
      logger.warn({ error: error?.message }, "Outgoing retry message could not be cached");
    }
    return sent;
  };
  // Attach socket listeners immediately; plugin hooks may be async and must not
  // delay the initial `connecting` event used by the pairing-code flow.
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", ({ connection, qr, lastDisconnect }) => {
    if (generation !== socketGeneration) return;
    if (qr && !state.creds.registered) {
      void requestPairingCode(sock, state, generation);
    }
    if (connection === "open") {
      reconnectScheduled = false;
      clearTimeout(reconnectTimer);
      clearTimeout(stableConnectionTimer);
      // Do not reset backoff on a brief open/close flap. Reset only after
      // the socket has stayed connected for a full minute.
      stableConnectionTimer = setTimeout(() => {
        if (generation === socketGeneration) {
          reconnectAttempts = 0;
          console.log("WhatsApp connection stable; reconnect backoff reset.");
        }
      }, 60_000);
      console.log("[" + new Date().toISOString() + "] ✅ Hasa_2_bot connected. Pairing-code login only.");
      if (config.autoStatusSeen) void statusRecovery.flush(sock);
      void plugins.onConnection?.(sock, config).catch(error => console.error("Plugin connection hook failed:", error.message));
      if (restoredSubbotsGeneration !== generation) {
        restoredSubbotsGeneration = generation;
        void restoreSubbots({ mainSock: sock, config, plugins })
          .then(owners => {
            if (owners.length) console.log("Restoring " + owners.length + " saved Subbot session(s).");
          })
          .catch(error => console.error("Subbot session restore failed:", error.message));
      }
    }
    if (connection === "close") {
      clearTimeout(stableConnectionTimer);
      const disconnectError = lastDisconnect?.error;
      const code = disconnectError?.output?.statusCode ??
        disconnectError?.statusCode ??
        (disconnectError ? new Boom(disconnectError).output?.statusCode : undefined);
      const payload = disconnectError?.output?.payload || {};
      const data = disconnectError?.data || {};
      console.log("[" + new Date().toISOString() + "] WhatsApp connection closed:", code ?? "unknown");
      console.error("Disconnect details:", JSON.stringify({
        timestamp: new Date().toISOString(),
        message: disconnectError?.message,
        statusCode: code,
        payload,
        data,
        terminal: isTerminalWhatsAppDisconnect(code, disconnectError)
      }, null, 2));
      if (isTerminalWhatsAppDisconnect(code, disconnectError)) {
        console.error("WhatsApp session was logged out/rejected (401). auth_info was NOT deleted; relinking is required.");
      } else {
        scheduleReconnect(generation, disconnectError);
      }
    }
  });

  // Pairing codes must be requested only after WhatsApp sends pair-device refs
  // and emits the QR update. Requesting earlier can create a code before the
  // server has accepted/initialized the pairing registration.

  sock.ev.on("messaging-history.set", async ({ messages }) => {
    await captureStatusMessages(messages, sock);
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify" && type !== "append" && type !== "prepend") return;
    await captureStatusMessages(messages, sock);
    for (const msg of messages || []) {
      if (!msg?.key?.remoteJid || !msg.message) continue;
      // Preserve the original wrapper before Baileys normalization for view-once extraction.
      const originalMessage = msg.message;
      const normalizedMessage = normalizeMessageContent(originalMessage) || originalMessage;
      const wrappedViewOnce = originalMessage.viewOnceMessageV2?.message ||
        originalMessage.viewOnceMessage?.message ||
        originalMessage.viewOnceMessageV2Extension?.message ||
        originalMessage.ephemeralMessage?.message?.viewOnceMessageV2?.message ||
        originalMessage.ephemeralMessage?.message?.viewOnceMessage?.message ||
        originalMessage.ephemeralMessage?.message?.viewOnceMessageV2Extension?.message ||
        normalizedMessage.viewOnceMessageV2?.message ||
        normalizedMessage.viewOnceMessage?.message ||
        normalizedMessage.viewOnceMessageV2Extension?.message;
      // Keep the untouched incoming wrapper in the cache: quoted View Once
      // messages may omit media URL/directPath, while the original upsert has them.
      remember({ ...msg, message: originalMessage });
      msg.message = normalizedMessage;
      // Append events can populate the cache, but only live notifications run plugins.
      if (type !== "notify") continue;
      const jid = msg.key.remoteJid;
      if (jid === "status@broadcast") {
        await handleStatusMessage(sock, msg);
        continue;
      }

      // Private mode restricts all chat-based features to the owner's own self-chat.
      if (!isMessageAllowedByMode(msg, sock, config)) continue;

      const viewOnceContent = wrappedViewOnce;
      if (config.viewOnce && viewOnceContent) {
        const typeName = Object.keys(viewOnceContent)[0];
        const media = viewOnceContent[typeName];
        if (["imageMessage", "videoMessage"].includes(typeName)) {
          try {
            const stream = await downloadContentFromMessage(media, typeName === "imageMessage" ? "image" : "video");
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            const buffer = Buffer.concat(chunks);
            await sock.sendMessage(jid, typeName === "imageMessage"
              ? { image: buffer, caption: "👁️ View-once media" }
              : { video: buffer, caption: "👁️ View-once media" }, { quoted: msg });
          } catch (error) {
            console.error("View-once plugin error:", error.message);
          }
        }
      }
      await plugins.handleMessage(sock, msg, config, messageCache);
    }
  });

  // Baileys v7 emits delete-for-everyone as messages.update (REVOKE),
  // not as a messages.upsert protocolMessage. Route that event to Anti-Delete.
  sock.ev.on("messages.update", async updates => {
    for (const item of updates || []) {
      if (item?.update?.messageStubType !== WAMessageStubType.REVOKE) continue;
      const key = item.key;
      if (!key?.remoteJid || !key?.id) continue;
      const revokeMessage = {
        key,
        message: {
          protocolMessage: {
            type: 0,
            key: {
              remoteJid: key.remoteJid,
              id: key.id,
              fromMe: key.fromMe
            }
          }
        }
      };
      if (!isMessageAllowedByMode(revokeMessage, sock, config)) continue;
      await plugins.handleMessage(sock, revokeMessage, config, messageCache);
    }
  });
}

async function main() {
  if (!fs.existsSync("./config.json")) {
    console.error("config.json missing. Run: cp config.example.json config.json");
    process.exit(1);
  }
  try {
    config = JSON.parse(fs.readFileSync("./config.json", "utf8"));
  } catch (error) {
    console.error("config.json is invalid JSON:", error.message);
    process.exit(1);
  }
  config.prefix ||= ".";
  config.owner ||= [];
  fs.mkdirSync(authDir, { recursive: true });
  fs.mkdirSync(config.downloadDir || "downloads", { recursive: true });
  plugins = await loadPlugins();
  globalThis.__hasaPlugins = plugins;
  console.log("Loaded " + plugins.count + " active plugins:", plugins.names.join(", "));
  const authState = await useMultiFileAuthState(authDir);
  if (authState.state.creds.registered) {
    phoneNumber = "";
    console.log("Existing WhatsApp session found. Connecting without pairing...");
  } else {
    phoneNumber = await askPhone();
    if (!/^[1-9]\d{7,14}$/.test(phoneNumber)) {
      throw new Error("Invalid number. Country code එකත් එක්ක, 0 නැතුව. උදා: 9477XXXXXXX");
    }
  }
  await startBot(authState);
}

function shutdown() {
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  console.log("\nStopping Hasa_2_bot...");
  messageCache.flush();
  process.exit(0);
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
main().catch(error => {
  console.error("Fatal startup error:", error);
  process.exit(1);
});
