import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const patch = fs.readFileSync(new URL('../scripts/patch-baileys.js', import.meta.url), 'utf8')
const packageJson = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('status handler patch is restricted to the expected Baileys rc14 install', () => {
  assert.match(patch, /packageJson\.version !== '7\.0\.0-rc14'/)
  assert.match(patch, /Socket', 'messages-recv\.js'/)
})

test('top-level status stanzas use Baileys normal message processing and ACK path', () => {
  assert.match(patch, /Hasa_2_bot: route top-level WhatsApp status stanzas through message processing/)
  assert.match(patch, /ws\.on\('CB:status'/)
  assert.match(patch, /processNode\('message', node, 'processing status', handleMessage\)/)
})

test('status patch is idempotent and refuses unknown rc14 source layouts', () => {
  assert.match(patch, /recvSource\.includes\(statusAckMarker\)/)
  assert.match(patch, /Could not locate the expected Baileys rc14 receive event anchors/)
})

test('production validation runs the status ACK regression test', () => {
  assert.match(packageJson.scripts.check, /npm run test:status-ack-patch/)
})
