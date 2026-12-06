export const DEFAULT_STATUS_SAVE_ALIASES = [
  "save", "dpn", "dapan", "one", "evapan",
  "දාපන්", "ඔනේ", "ඕනේ", "සේව්", "එවපන්"
];

export function normalizeStatusAlias(value) {
  return String(value || "").trim().replace(/^\\.+/, "").toLocaleLowerCase();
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
  if (!status?.message || status.key?.remoteJid !== "status@broadcast") return null;
  const expected = normalizedJid(contextInfo.participant);
  const actual = normalizedJid(status.key?.participant);
  // WhatsApp may represent the same account as PN or LID; stanzaId remains
  // the primary lookup key. Reject only an unambiguous same-namespace conflict.
  if (expected && actual && expected.includes("@") && actual.includes("@") &&
      expected.split("@")[1] === actual.split("@")[1] && expected !== actual) return null;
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
      if (!candidate?.key?.fromMe) continue;
      const sameChat = normalizedJid(candidate.key.remoteJid) === normalizedJid(jid);
      for (const context of collectContextInfo(candidate)) {
        const found = lookupStatus(cache, context);
        if (!found) continue;
        const replyParticipant = normalizedJid(context.participant);
        const statusParticipant = normalizedJid(found.key?.participant);
        const participantMatches = !replyParticipant || !statusParticipant ||
          replyParticipant === statusParticipant ||
          replyParticipant.split("@")[0] === statusParticipant.split("@")[0];
        if (sameChat || participantMatches) return found;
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
