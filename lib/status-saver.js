export const DEFAULT_STATUS_SAVE_ALIASES = [
  "save", "dpn", "dapan", "one", "evapan",
  "දාපන්", "ඔනේ", "ඕනේ", "සේව්", "එවපන්"
];

export function normalizeStatusAlias(value) {
  return String(value || "").trim().replace(/^\.+/, "").toLocaleLowerCase();
}

export function getStatusSaveAliases(config = {}) {
  const configured = Array.isArray(config.statusSaveAliases) ? config.statusSaveAliases : [];
  const values = Array.isArray(config.statusSaveAliases) ? configured : DEFAULT_STATUS_SAVE_ALIASES;
  return [...new Set(values.map(normalizeStatusAlias).filter(value => value && !/\\s/.test(value)))];
}

function collectContextInfo(message, depth = 0) {
  if (!message?.message || depth > 5) return [];
  const contexts = [];
  for (const value of Object.values(message.message)) {
    if (!value || typeof value !== "object") continue;
    if (value.contextInfo && typeof value.contextInfo === "object") {
      contexts.push(value.contextInfo);
      if (value.contextInfo.quotedMessage) contexts.push(...collectContextInfo({ message: value.contextInfo.quotedMessage }, depth + 1));
    }
    if (value.message && typeof value.message === "object") contexts.push(...collectContextInfo({ message: value.message }, depth + 1));
  }
  return contexts;
}

function normalizedJid(value) {
  return String(value || "").split(":")[0].toLowerCase();
}

function lookupStatus(cache, contextInfo) {
  const id = contextInfo?.stanzaId;
  if (!id || !cache?.get) return null;
  let status = cache.get("status@broadcast:" + id);
  if (!status?.message && typeof cache.entries === "function") {
    for (const [, candidate] of cache.entries()) {
      if (candidate?.key?.remoteJid === "status@broadcast" && candidate.key.id === id && candidate.message) {
        status = candidate;
        break;
      }
    }
  }
  // Some WhatsApp builds include the original Status payload directly in
  // the status-reply contextInfo.quotedMessage. Use it as a recovery source
  // when the original status event was not retained in the in-memory cache.
  if (!status?.message || status.key?.remoteJid !== "status@broadcast") {
    const quoted = contextInfo?.quotedMessage;
    if (quoted && findStatusMedia({ message: quoted })) {
      return {
        key: { remoteJid: "status@broadcast", id, participant: contextInfo?.participant },
        message: quoted,
        messageTimestamp: contextInfo?.quotedMessage?.messageTimestamp
      };
    }
    return null;
  }
  // stanzaId is the authoritative link from a status reply to its original
  // status. Participant values can legitimately differ after WhatsApp PN/LID
  // migration, companion-device sync, or status fan-out.
  return status;
}

export function findStatusForCommand(message, cache, jid) {
  for (const context of collectContextInfo(message)) {
    const found = lookupStatus(cache, context);
    if (found) return found;
  }
  if (cache?.entries) {
    const entries = [...cache.entries()].reverse();
    for (const [, candidate] of entries) {
      const sameChat = normalizedJid(candidate?.key?.remoteJid) === normalizedJid(jid);
      if (!sameChat && !candidate?.key?.fromMe) continue;
      for (const context of collectContextInfo(candidate)) {
        const found = lookupStatus(cache, context);
        if (found) return found;
      }
    }
  }
  return null;
}

export function findStatusMedia(status) {
  const content = status?.message || {};
  const candidates = [
    ["imageMessage", content.imageMessage],
    ["videoMessage", content.videoMessage],
    ["imageMessage", content.ephemeralMessage?.message?.imageMessage],
    ["videoMessage", content.ephemeralMessage?.message?.videoMessage],
    ["imageMessage", content.viewOnceMessageV2?.message?.imageMessage],
    ["videoMessage", content.viewOnceMessageV2?.message?.videoMessage],
    ["imageMessage", content.viewOnceMessage?.message?.imageMessage],
    ["videoMessage", content.viewOnceMessage?.message?.videoMessage]
  ];
  return candidates.find(([, media]) => media) || null;
}
