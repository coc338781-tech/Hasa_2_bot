import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const patch = fs.readFileSync(new URL('../scripts/patch-baileys.js', import.meta.url), 'utf8')
const packageJson = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('status patch is restricted to the expected Baileys rc14 install', () => {
  assert.match(patch, /packageJson\.version !== '7\.0\.0-rc14'/)
  assert.match(patch, /Socket', 'messages-recv\.js'/)
})

test('plain status stanzas are ACKed without trying to decrypt them', () => {
  assert.match(patch, /Hasa_2_bot status-ack patch \(Baileys#2858\)/)
  assert.match(patch, /await sendMessageAck\(node\)/)
  assert.match(patch, /onUnexpectedError\(error, 'acking status stanza'\)/)
})

test('encrypted group-status stanzas use normal message decryption', () => {
  assert.match(patch, /getBinaryNodeChild\(node, 'enc'\)/)
  assert.match(patch, /await handleMessage\(node\)/)
})

test('status stanzas are registered in the offline queue and live websocket handler', () => {
  assert.match(patch, /\['status', handleStatus\]/)
  assert.match(patch, /ws\.on\('CB:status'/)
  assert.match(patch, /processNode\('status', node, 'acking status stanza', handleStatus\)/)
})

test('legacy incorrect message-decryption status listener is safely replaced', () => {
  assert.match(patch, /legacyStatusMarker/)
  assert.match(patch, /processing status', handleMessage/)
  assert.match(patch, /legacyListener/)
})

test('patch is idempotent and fails closed on unknown rc14 source layouts', () => {
  assert.match(patch, /recvSource\.includes\(statusAckMarker\)/)
  assert.match(patch, /offlineMap/)
  assert.match(patch, /notificationListener/)
})

test('production validation runs the status ACK regression test', () => {
  assert.match(packageJson.scripts.check, /npm run test:status-ack-patch/)
})
