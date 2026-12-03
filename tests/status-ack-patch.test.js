import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const patch = fs.readFileSync(new URL('../scripts/patch-baileys.js', import.meta.url), 'utf8')
const packageJson = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('status ACK patch is restricted to the expected Baileys rc14 install', () => {
  assert.match(patch, /packageJson\.version !== '7\.0\.0-rc14'/)
  assert.match(patch, /Socket', 'messages-recv\.js'/)
})

test('status stanzas are acknowledged and errors are safely reported', () => {
  assert.match(patch, /Hasa_2_bot: acknowledge top-level WhatsApp status stanzas/)
  assert.match(patch, /await sendMessageAck\(node\)/)
  assert.match(patch, /onUnexpectedError\(error, 'acking status stanza'\)/)
})

test('status stanzas enter the offline queue and are processed as a dedicated node type', () => {
  assert.match(patch, /\['status', handleStatus\]/)
  assert.match(patch, /processNode\('status', node, 'acking status stanza', handleStatus\)/)
  assert.match(patch, /ws\.on\('CB:status'/)
})

test('status patch is idempotent and refuses unknown rc14 source layouts', () => {
  assert.match(patch, /recvSource\.includes\(statusAckMarker\)/)
  assert.match(patch, /Could not locate the expected Baileys rc14 message receive anchors/)
})

test('production validation runs the status ACK regression test', () => {
  assert.match(packageJson.scripts.check, /npm run test:status-ack-patch/)
})
