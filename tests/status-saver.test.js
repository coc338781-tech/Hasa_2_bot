import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STATUS_SAVE_ALIASES,
  findStatusForCommand,
  getStatusSaveAliases,
  findStatusMedia,
  normalizeStatusAlias
} from "../lib/status-saver.js";

test("default aliases include English and Sinhala commands", () => {
  assert.ok(DEFAULT_STATUS_SAVE_ALIASES.includes("save"));
  assert.ok(DEFAULT_STATUS_SAVE_ALIASES.includes("සේව්"));
  assert.equal(normalizeStatusAlias(".Save"), "save");
});

test("configured aliases are normalized and deduplicated", () => {
  assert.deepEqual(getStatusSaveAliases({ statusSaveAliases: [".Save", "dpn", "DPn", ""] }), ["save", "dpn"]);
});

test("finds a status from a quoted status reply", () => {
  const status = { key: { remoteJid: "status@broadcast", id: "status-1", participant: "94770000000@s.whatsapp.net" }, message: { imageMessage: { caption: "original" } } };
  const cache = new Map([["status@broadcast:status-1", status]]);
  const command = {
    message: {
      extendedTextMessage: {
        text: ".save",
        contextInfo: {
          quotedMessage: {
            extendedTextMessage: {
              text: "reply",
              contextInfo: {
                stanzaId: "status-1",
                participant: "94770000000@s.whatsapp.net"
              }
            }
          }
        }
      }
    }
  };
  assert.equal(findStatusForCommand(command, cache, "94770000000@s.whatsapp.net"), status);
});

test("finds the newest outgoing status reply in the same chat", () => {
  const status = { key: { remoteJid: "status@broadcast", id: "status-2", participant: "94770000000@s.whatsapp.net" }, message: { videoMessage: {} } };
  const reply = { key: { remoteJid: "94770000000@s.whatsapp.net", id: "reply-1", fromMe: true }, message: { extendedTextMessage: { text: "Nice", contextInfo: { stanzaId: "status-2", participant: "94770000000@s.whatsapp.net" } } } };
  const cache = new Map([
    ["status@broadcast:status-2", status],
    ["94770000000@s.whatsapp.net:reply-1", reply]
  ]);
  const command = { message: { conversation: ".save" } };
  assert.equal(findStatusForCommand(command, cache, "94770000000@s.whatsapp.net"), status);
});

test("finds outgoing status reply when chat JID changed to a LID", () => {
  const status = { key: { remoteJid: "status@broadcast", id: "status-lid", participant: "94770000000@s.whatsapp.net" }, message: { imageMessage: {} } };
  const reply = { key: { remoteJid: "123456789012345@lid", id: "reply-lid", fromMe: true }, message: { extendedTextMessage: { text: "Nice", contextInfo: { stanzaId: "status-lid", participant: "94770000000@s.whatsapp.net" } } } };
  const cache = new Map([
    ["status@broadcast:status-lid", status],
    ["123456789012345@lid:reply-lid", reply]
  ]);
  assert.equal(findStatusForCommand({ message: { conversation: ".sv" } }, cache, "94770000000@s.whatsapp.net"), status);
});

test("resolves status by message key when cache key is participant-qualified", () => {
  const status = { key: { remoteJid: "status@broadcast", id: "status-key", participant: "94770000000@s.whatsapp.net" }, message: { videoMessage: {} } };
  const reply = { key: { remoteJid: "94770000000@s.whatsapp.net", id: "reply-key", fromMe: true }, message: { extendedTextMessage: { text: "Nice", contextInfo: { stanzaId: "status-key", participant: "94770000000@s.whatsapp.net" } } } };
  const cache = new Map([
    ["status@broadcast:94770000000@s.whatsapp.net:status-key", status],
    ["94770000000@s.whatsapp.net:reply-key", reply]
  ]);
  assert.equal(findStatusForCommand({ message: { conversation: ".sv" } }, cache, "94770000000@s.whatsapp.net"), status);
});

test("detects supported status media", () => {
  assert.equal(findStatusMedia({ message: { imageMessage: {} } })[0], "imageMessage");
  assert.equal(findStatusMedia({ message: { videoMessage: {} } })[0], "videoMessage");
  assert.equal(findStatusMedia({ message: { conversation: "text" } }), null);
});


test("does not reject a valid status stanza because PN participant aliases differ", () => {
  const status = { key: { remoteJid: "status@broadcast", id: "status-pn-lid", participant: "94770000000@s.whatsapp.net" }, message: { imageMessage: {} } };
  const reply = { key: { remoteJid: "94770000000@s.whatsapp.net", id: "reply-pn-lid", fromMe: true }, message: { extendedTextMessage: { text: "Nice", contextInfo: { stanzaId: "status-pn-lid", participant: "123456789012345@lid" } } } };
  const cache = new Map([
    ["status@broadcast:status-pn-lid", status],
    ["94770000000@s.whatsapp.net:reply-pn-lid", reply]
  ]);
  assert.equal(findStatusForCommand({ message: { conversation: ".sv" } }, cache, "94770000000@s.whatsapp.net"), status);
});

test("finds a status reply synced into the same chat even without fromMe metadata", () => {
  const status = { key: { remoteJid: "status@broadcast", id: "status-no-fromme", participant: "94770000000@s.whatsapp.net" }, message: { videoMessage: {} } };
  const reply = { key: { remoteJid: "94770000000@s.whatsapp.net", id: "reply-no-fromme" }, message: { extendedTextMessage: { text: "Nice", contextInfo: { stanzaId: "status-no-fromme", participant: "94770000000@s.whatsapp.net" } } } };
  const cache = new Map([
    ["status@broadcast:status-no-fromme", status],
    ["94770000000@s.whatsapp.net:reply-no-fromme", reply]
  ]);
  assert.equal(findStatusForCommand({ message: { conversation: ".sv" } }, cache, "94770000000@s.whatsapp.net"), status);
});


test("recovers Status media embedded in the quoted status reply when cache misses", () => {
  const reply = {
    key: { remoteJid: "94770000000@s.whatsapp.net", id: "reply-embedded", fromMe: true },
    message: {
      extendedTextMessage: {
        text: "Nice",
        contextInfo: {
          stanzaId: "status-embedded",
          participant: "94771111111@s.whatsapp.net",
          quotedMessage: { imageMessage: { caption: "original status" } }
        }
      }
    }
  };
  const cache = new Map();
  const found = findStatusForCommand({ message: { conversation: ".sv" } }, new Map([
    ["94770000000@s.whatsapp.net:reply-embedded", reply]
  ]), "94770000000@s.whatsapp.net");
  assert.equal(found?.key?.id, "status-embedded");
  assert.equal(findStatusMedia(found)?.[0], "imageMessage");
});
