import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const patch = fs.readFileSync(new URL('../scripts/patch-baileys.js', import.meta.url), 'utf8')
const packageJson = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('Baileys rc14 mapping store reports only new or changed mappings', () => {
  assert.match(patch, /Signal', 'lid-mapping\.js/)
  assert.match(patch, /storeMutex = makeMutex/)
  assert.match(patch, /return Object\.entries\(pairMap\)\.map/)
  assert.match(patch, /serialize LID mapping updates and return newly mapped pairs/)
})

test('Baileys rc14 refreshes only new LIDs and validates known LIDs normally', () => {
  assert.match(patch, /const newLidUsers = new Set\(stored\.map\(p => p\.lidUser\)\)/)
  assert.match(patch, /assertSessions\(newLids, true\)/)
  assert.match(patch, /assertSessions\(knownLids\)/)
  assert.match(patch, /force-refresh only newly mapped LIDs/)
})

test('session patch preserves auth state and is version-gated', () => {
  assert.doesNotMatch(patch, /auth_info|rmSync|unlinkSync|rmdirSync/)
  assert.match(patch, /packageJson\.version !== '7\.0\.0-rc14'/)
})

test('session patch is idempotent for both Baileys modules', () => {
  assert.match(patch, /lidSource\.includes\(mappingMarker\)/)
  assert.match(patch, /sendSource\.includes\(sessionMarker\)/)
})

test('production validation applies Baileys patches before running tests', () => {
  assert.match(packageJson.scripts.check, /^node scripts\/patch-baileys\.js &&/)
  assert.match(packageJson.scripts.check, /npm run test:session-churn-patch/)
})


test('WhatsApp transient ACK 500 errors reconnect instead of terminating the session', () => {
  const index = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(index, /function isTerminalWhatsAppDisconnect/)
  assert.match(index, /code === DisconnectReason\.loggedOut/)
  assert.match(index, /data\?\.tag === "ack"/)
  assert.match(index, /stream errored\\s\*\\\(ack\\\)|an internal server error occurred/i)
  assert.match(index, /scheduleReconnect\(generation, disconnectError\)/)
  assert.match(index, /if \(isTerminalWhatsAppDisconnect\(code, disconnectError\)\)/)
})

test('WhatsApp reconnects negotiate the current Web version on every socket generation', () => {
  const index = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(index, /fetchLatestWaWebVersion\(\)/)
  assert.match(index, /version: waVersionResult\.version/)
  assert.match(index, /reconnectScheduled/)
  assert.match(index, /generation !== socketGeneration/)
})


test('short WhatsApp open/close flaps do not reset reconnect backoff', () => {
  const index = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const openStart = index.indexOf('if (connection === "open")')
  const closeStart = index.indexOf('if (connection === "close")', openStart)
  assert.ok(openStart >= 0 && closeStart > openStart)
  const openBlock = index.slice(openStart, closeStart)
  assert.match(openBlock, /stableConnectionTimer = setTimeout/)
  assert.ok(openBlock.indexOf('reconnectAttempts = 0') > openBlock.indexOf('stableConnectionTimer = setTimeout'))
  assert.match(openBlock, /}, 60_000\)/)
  assert.match(index, /getReconnectDelay\(reconnectAttempts\+\+, pairingIssued\)/)
  assert.match(index, /getReconnectDelay/)
  assert.match(index, /clearTimeout\(stableConnectionTimer\)/)
})


test('Baileys rc14 uses an Android phone browser identity for View Once media', () => {
  const index = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(index, /browser: Browsers\\.android\\(["']13["']\\)/)
  assert.doesNotMatch(index, /browser: Browsers\\.macOS\\(["']Chrome["']\\)/)
})

test('connection lifecycle logs include timestamps for root-cause diagnosis', () => {
  const index = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(index, /new Date\(\)\.toISOString\(\).*WhatsApp connection closed/)
  assert.match(index, /timestamp: new Date\(\)\.toISOString\(\)/)
  assert.match(index, /new Date\(\)\.toISOString\(\).*Reconnecting in/)
})
