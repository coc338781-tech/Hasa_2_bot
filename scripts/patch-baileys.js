import fs from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// Keep WEB_BROWSER pairing on the WEB platform.
const platformFile = new URL('../node_modules/@whiskeysockets/baileys/lib/Utils/validate-connection.js', import.meta.url)
if (!fs.existsSync(platformFile)) {
  throw new Error('Baileys validate-connection.js not found; install dependencies first.')
}

let platformSource = fs.readFileSync(platformFile, 'utf8')
if (platformSource.includes('UserAgent.Platform.MACOS')) {
  platformSource = platformSource.replace('UserAgent.Platform.MACOS', 'UserAgent.Platform.WEB')
  fs.writeFileSync(platformFile, platformSource)
  console.log('Restored Baileys WEB platform for WEB_BROWSER pairing.')
} else if (platformSource.includes('UserAgent.Platform.WEB')) {
  console.log('Baileys WEB platform is already correct.')
} else {
  throw new Error('Baileys platform declaration was not recognized; no changes made.')
}

const require = createRequire(import.meta.url)
const entry = require.resolve('@whiskeysockets/baileys')
const libDir = dirname(entry)
const packageRoot = dirname(libDir)
const packageJson = JSON.parse(fs.readFileSync(join(packageRoot, 'package.json'), 'utf8'))

if (packageJson.version !== '7.0.0-rc14') {
  throw new Error(`Refusing to patch unexpected Baileys version: ${packageJson.version}`)
}

/**
 * Hasa pairing-code protocol correction for WhatsApp's current companion flow.
 * Upstream rc14 sends companion_hello fire-and-forget and encodes nonce as the
 * UTF-8 character "0". The server can reject that IQ while rc14 still returns
 * a plausible-looking code. Use the tracked IQ query, encode nonce as one zero
 * byte, and persist the pending identity only after the server accepts it.
 */
const pairingSocketFile = join(libDir, 'Socket', 'socket.js')
if (!fs.existsSync(pairingSocketFile)) {
  throw new Error('Baileys socket module not found: ' + pairingSocketFile)
}
let pairingSocketSource = fs.readFileSync(pairingSocketFile, 'utf8')
const pairingPatchMarker = 'HASA_PAIRING_CODE_IQ_ACK_PATCH'
if (!pairingSocketSource.includes(pairingPatchMarker)) {
  const methodStart = pairingSocketSource.indexOf('const requestPairingCode = async (')
  const methodEnd = pairingSocketSource.indexOf('async function generatePairingKey()', methodStart)
  if (methodStart < 0 || methodEnd < 0) {
    throw new Error('Could not locate Baileys requestPairingCode implementation; pairing patch not applied')
  }
  let method = pairingSocketSource.slice(methodStart, methodEnd)
  const sendStart = method.indexOf('await sendNode({')
  const returnPos = method.indexOf('return authState.creds.pairingCode')
  if (sendStart < 0 || returnPos < 0 || method.indexOf('await query({') >= 0) {
    throw new Error('Unexpected Baileys pairing method shape; pairing patch not applied')
  }
  const callEnd = method.lastIndexOf('})', returnPos)
  if (callEnd < sendStart) {
    throw new Error('Could not locate companion_hello IQ boundary; pairing patch not applied')
  }
  const originalCall = method.slice(sendStart, callEnd + 2)
  const queryCall = originalCall.replace('await sendNode({', 'await query({')
  if (queryCall === originalCall || !queryCall.includes("content: '0'")) {
    throw new Error('Expected rc14 companion_hello/nonce payload not found; pairing patch not applied')
  }
  // Do not persist the provisional JID before the server confirms companion_hello.
  const emitBeforeRequest = method.lastIndexOf("ev.emit('creds.update', authState.creds)", sendStart)
  if (emitBeforeRequest < 0) {
    throw new Error('Could not locate provisional creds.update emission; pairing patch not applied')
  }
  const emitLength = "ev.emit('creds.update', authState.creds)".length
  method = method.slice(0, emitBeforeRequest) + method.slice(emitBeforeRequest + emitLength)
  const adjustedSendStart = sendStart - emitLength
  const adjustedCallEnd = callEnd - emitLength
  const guardedCall = `try {
\t\t\tconst pairingResponse = await query({
${queryCall.slice(queryCall.indexOf('{') + 1, -2)}
\t\t\t})
\t\t\tconst pairingReg = getBinaryNodeChild(pairingResponse, 'link_code_companion_reg')
\t\t\tconst pairingRef = pairingReg && getBinaryNodeChild(pairingReg, 'link_code_pairing_ref')
\t\t\tif (!pairingRef) throw new Error('WhatsApp did not confirm companion_hello; pairing reference missing')
\t\t} catch (error) {
\t\t\tdelete authState.creds.me
\t\t\tdelete authState.creds.pairingCode
\t\t\tev.emit('creds.update', authState.creds)
\t\t\tthrow error
\t\t}`
  method = method.slice(0, adjustedSendStart) + guardedCall + method.slice(adjustedCallEnd + 2)
  method = method.replace("content: '0'", 'content: Buffer.from([0])')
  method = method.replace(
    'return authState.creds.pairingCode',
    "ev.emit('creds.update', authState.creds) // " + pairingPatchMarker + "\n\t\treturn authState.creds.pairingCode"
  )
  if (!method.includes(pairingPatchMarker) || !method.includes('await query({') ||
      !method.includes('content: Buffer.from([0])') ||
      !method.includes('delete authState.creds.me')) {
    throw new Error('Baileys pairing-code patch verification failed; no file written')
  }
  pairingSocketSource = pairingSocketSource.slice(0, methodStart) + method + pairingSocketSource.slice(methodEnd)
  fs.writeFileSync(pairingSocketFile, pairingSocketSource)
  console.log('Applied Baileys rc14 pairing-code IQ/nonce validation patch.')
} else {
  console.log('Baileys pairing-code IQ/nonce validation patch already applied.')
}

// Fix LID/PN address mismatch on incoming encrypted messages.
const decryptFile = join(libDir, 'Utils', 'decode-wa-message.js')
if (!fs.existsSync(decryptFile)) {
  throw new Error(`Baileys decrypt module not found: ${decryptFile}`)
}

let decryptSource = fs.readFileSync(decryptFile, 'utf8')
const decryptMarker = 'Decrypt retry started using alternate PN/LID identity.'
const legacyDecryptMarker = 'primary identity failed to decrypt; retrying with stanza-provided PN/LID pairing'

if (decryptSource.includes(decryptMarker) || decryptSource.includes(legacyDecryptMarker)) {
  console.log('Baileys rc14 LID/PN decrypt retry patch already applied.')
} else {
  const originalDecrypt = /case ['"]pkmsg['"]:\s*case ['"]msg['"]:\s*msgBuffer\s*=\s*await repository\.decryptMessage\(\{\s*jid:\s*decryptionJid,\s*type:\s*e2eType,\s*ciphertext:\s*content\s*\}\)\s*;?\s*break\s*;?/

  const replacementDecrypt = `case 'pkmsg':
case 'msg': {
  try {
    msgBuffer = await repository.decryptMessage({
      jid: decryptionJid,
      type: e2eType,
      ciphertext: content
    })
  } catch (err) {
    const retryJid = isLidUser(decryptionJid)
      ? stanza.attrs.participant_pn || stanza.attrs.sender_pn || stanza.attrs.peer_recipient_pn
      : stanza.attrs.participant_lid || stanza.attrs.sender_lid || stanza.attrs.peer_recipient_lid
    if (!retryJid || retryJid === decryptionJid) {
      throw err
    }

    console.warn('[Hasa_2_bot] Decrypt retry started using alternate PN/LID identity.')
    try {
      msgBuffer = await repository.decryptMessage({
        jid: retryJid,
        type: e2eType,
        ciphertext: content
      })
      console.warn('[Hasa_2_bot] Alternate PN/LID decrypt retry succeeded.')
    } catch {
      // Preserve the original failure (for example, Bad MAC).
      console.warn('[Hasa_2_bot] Alternate PN/LID decrypt retry failed.')
      throw err
    }
  }
  break
}`

  if (!originalDecrypt.test(decryptSource)) {
    throw new Error('Could not find the expected Baileys rc14 decrypt block; no files changed')
  }

  decryptSource = decryptSource.replace(originalDecrypt, replacementDecrypt)
  fs.writeFileSync(decryptFile, decryptSource)
  console.log('Applied isolated Baileys rc14 LID/PN decrypt retry patch.')
}

// Apply the upstream Baileys LID session fix: only force-refresh sessions for
// newly created or changed PN↔LID mappings. Known LIDs use normal validation.
const lidFile = join(libDir, 'Signal', 'lid-mapping.js')
if (!fs.existsSync(lidFile)) {
  throw new Error(`Baileys LID mapping module not found: ${lidFile}`)
}

let lidSource = fs.readFileSync(lidFile, 'utf8')
const mappingMarker = 'Hasa_2_bot: serialize LID mapping updates and return newly mapped pairs'
if (lidSource.includes(mappingMarker)) {
  console.log('Baileys rc14 LID mapping concurrency patch already applied.')
} else {
  const mutexImport = "import { makeMutex } from '../Utils/make-mutex.js';"
  if (!lidSource.includes(mutexImport)) {
    const importAnchor = "import { LRUCache } from 'lru-cache';"
    if (!lidSource.includes(importAnchor)) {
      throw new Error('Could not find the Baileys LID mapping import anchor; no LID mapping patch applied')
    }
    lidSource = lidSource.replace(importAnchor, importAnchor + '\n' + mutexImport)
  }

  const constructorAnchor = '        this.logger = logger;\n    }'
  if (!lidSource.includes('this.storeMutex = makeMutex();')) {
    if (!lidSource.includes(constructorAnchor)) {
      throw new Error('Could not find the Baileys LID mapping constructor anchor; no LID mapping patch applied')
    }
    lidSource = lidSource.replace(
      constructorAnchor,
      '        this.logger = logger;\n        this.storeMutex = makeMutex();\n    }'
    )
  }

  const methodStart = lidSource.indexOf('    async storeLIDPNMappings(pairs) {')
  const methodEnd = lidSource.indexOf('    async getLIDForPN(pn) {', methodStart)
  if (methodStart < 0 || methodEnd < 0) {
    throw new Error('Could not locate the Baileys storeLIDPNMappings method; no LID mapping patch applied')
  }

  const method = `    async storeLIDPNMappings(pairs) {
        // ${mappingMarker}
        if (pairs.length === 0)
            return [];
        const validatedPairs = [];
        for (const { lid, pn } of pairs) {
            if (!((isLidUser(lid) && isPnUser(pn)) || (isPnUser(lid) && isLidUser(pn)))) {
                this.logger.warn('Invalid LID-PN mapping: ' + lid + ', ' + pn);
                continue;
            }
            const lidDecoded = jidDecode(lid);
            const pnDecoded = jidDecode(pn);
            if (!lidDecoded || !pnDecoded)
                continue;
            validatedPairs.push({ pnUser: pnDecoded.user, lidUser: lidDecoded.user });
        }
        if (validatedPairs.length === 0)
            return [];
        if (validatedPairs.every(({ pnUser, lidUser }) => this.mappingCache.get('pn:' + pnUser) === lidUser)) {
            return [];
        }
        return this.storeMutex.mutex(async () => {
            const cacheMissSet = new Set();
            const existingMappings = new Map();
            for (const { pnUser } of validatedPairs) {
                const cached = this.mappingCache.get('pn:' + pnUser);
                if (cached) {
                    existingMappings.set(pnUser, cached);
                }
                else {
                    cacheMissSet.add(pnUser);
                }
            }
            if (cacheMissSet.size > 0) {
                const cacheMisses = [...cacheMissSet];
                this.logger.trace('Batch fetching ' + cacheMisses.length + ' LID mappings from database');
                const stored = await this.keys.get('lid-mapping', cacheMisses);
                for (const pnUser of cacheMisses) {
                    const existingLidUser = stored[pnUser];
                    if (existingLidUser) {
                        existingMappings.set(pnUser, existingLidUser);
                        this.mappingCache.set('pn:' + pnUser, existingLidUser);
                        this.mappingCache.set('lid:' + existingLidUser, pnUser);
                    }
                }
            }
            const pairMap = {};
            for (const { pnUser, lidUser } of validatedPairs) {
                const existingLidUser = existingMappings.get(pnUser);
                if (existingLidUser === lidUser) {
                    this.logger.debug({ pnUser, lidUser }, 'LID mapping already exists, skipping');
                    continue;
                }
                pairMap[pnUser] = lidUser;
            }
            if (Object.keys(pairMap).length === 0)
                return [];
            this.logger.trace({ pairMap }, 'Storing ' + Object.keys(pairMap).length + ' pn mappings');
            const batchData = {};
            for (const [pnUser, lidUser] of Object.entries(pairMap)) {
                batchData[pnUser] = lidUser;
                batchData[lidUser + '_reverse'] = pnUser;
            }
            await this.keys.transaction(async () => {
                await this.keys.set({ 'lid-mapping': batchData });
            }, 'lid-mapping');
            for (const [pnUser, lidUser] of Object.entries(pairMap)) {
                this.mappingCache.set('pn:' + pnUser, lidUser);
                this.mappingCache.set('lid:' + lidUser, pnUser);
            }
            return Object.entries(pairMap).map(([pnUser, lidUser]) => ({ pnUser, lidUser }));
        });
    }
`

  lidSource = lidSource.slice(0, methodStart) + method + lidSource.slice(methodEnd)
  fs.writeFileSync(lidFile, lidSource)
  console.log('Applied Baileys rc14 LID mapping concurrency patch.')
}

const sendFile = join(libDir, 'Socket', 'messages-send.js')
if (!fs.existsSync(sendFile)) {
  throw new Error(`Baileys send module not found: ${sendFile}`)
}

let sendSource = fs.readFileSync(sendFile, 'utf8')
const sessionMarker = 'const newLidUsers = new Set(stored.map(p => p.lidUser))'
if (sendSource.includes(sessionMarker)) {
  console.log('Baileys rc14 new-LID-only session refresh patch already applied.')
} else {
  const callStart = sendSource.indexOf('                await signalRepository.lidMapping.storeLIDPNMappings(')
  const extractedMarker = '            const extracted = extractDeviceJids'
  const callEnd = sendSource.indexOf(extractedMarker, callStart)
  if (callStart < 0 || callEnd < 0) {
    throw new Error('Could not locate the Baileys device LID mapping/session assertion block; no send patch applied')
  }

  const newBlock = `                const stored = await signalRepository.lidMapping.storeLIDPNMappings(lidResults.map(a => ({ lid: a.lid, pn: a.id })));
                // Hasa_2_bot: force-refresh only newly mapped LIDs; validate known LIDs normally.
                ${sessionMarker};
                const isNewlyMapped = lid => newLidUsers.has(jidDecode(lid)?.user ?? '');
                const lids = lidResults.map(a => a.lid);
                const newLids = lids.filter(isNewlyMapped);
                const knownLids = lids.filter(lid => !isNewlyMapped(lid));
                if (newLids.length) {
                    try {
                        await assertSessions(newLids, true);
                    }
                    catch (err) {
                        logger.warn({ err, count: newLids.length }, 'failed to assert sessions for newly mapped LIDs');
                    }
                }
                if (knownLids.length) {
                    try {
                        await assertSessions(knownLids);
                    }
                    catch (err) {
                        logger.warn({ err, count: knownLids.length }, 'failed to assert sessions for known LIDs');
                    }
                }
            }
`
  sendSource = sendSource.slice(0, callStart) + newBlock + sendSource.slice(callEnd)
  fs.writeFileSync(sendFile, sendSource)
  console.log('Applied Baileys rc14 new-LID-only session refresh patch.')
}


// Baileys rc14 does not acknowledge top-level WhatsApp <status> stanzas.
// Route them through the offline-node processor in order, ACK ordinary status
// stanzas, and decrypt encrypted group-status stanzas as normal messages.
const recvFile = join(libDir, 'Socket', 'messages-recv.js')
if (!fs.existsSync(recvFile)) {
  throw new Error('Baileys messages-recv module not found: ' + recvFile)
}

let recvSource = fs.readFileSync(recvFile, 'utf8')
const statusAckMarker = '/* Hasa_2_bot status-ack patch (Baileys#2858) */'
if (recvSource.includes(statusAckMarker)) {
  console.log('Baileys rc14 top-level status ACK patch is already applied.')
} else {
  const legacyStatusMarker = '// Hasa_2_bot: route top-level WhatsApp status stanzas through message processing'
  if (recvSource.includes(legacyStatusMarker)) {
    const legacyListener = /\/\/ Hasa_2_bot: route top-level WhatsApp status stanzas through message processing\s*ws\.on\('CB:status', async \(node\) => \{\s*await processNode\('message', node, 'processing status', handleMessage\)\s*\}\)\s*/
    if (!legacyListener.test(recvSource)) {
      throw new Error('Found the old Hasa status handler marker but could not safely replace its listener.')
    }
    recvSource = recvSource.replace(legacyListener, '')
  }

  const handler = [
    statusAckMarker,
    '  const handleStatus = async (node) => {',
    '    try {',
    "      // Group statuses carry an encrypted payload and must be decrypted normally.",
    "      if (getBinaryNodeChild(node, 'enc')) {",
    '        await handleMessage(node)',
    '      } else {',
    '        await sendMessageAck(node)',
    '      }',
    '    }',
    '    catch (error) {',
    "      onUnexpectedError(error, 'acking status stanza')",
    '    }',
    '  };',
    ''
  ].join('\n')

  const offlineMap = /(const offlineNodeProcessor = makeOfflineNodeProcessor\(new Map\(\[\s*\['message', handleMessage\],\s*\['call', handleCall\],\s*\['receipt', handleReceipt\],\s*\['notification', handleNotification\])([\s]*\]\),\s*\{)/g
  const mapMatches = [...recvSource.matchAll(offlineMap)]
  if (mapMatches.length !== 1) {
    throw new Error('Could not find one unambiguous Baileys rc14 offline-node processor map; status patch not applied.')
  }
  recvSource = recvSource.replace(offlineMap, (_match, before, after) =>
    handler + before + ",\n\t\t\t['status', handleStatus]" + after
  )

  const notificationListener = /(ws\.on\('CB:notification', async \(node\) => \{\s*await processNode\('notification', node, 'handling notification', handleNotification\);\s*\}\);)/g
  const listenerMatches = [...recvSource.matchAll(notificationListener)]
  if (listenerMatches.length !== 1) {
    throw new Error('Could not find one unambiguous Baileys rc14 notification listener; status listener not applied.')
  }
  recvSource = recvSource.replace(
    notificationListener,
    "$1\n\tws.on('CB:status', async (node) => {\n\t\tawait processNode('status', node, 'acking status stanza', handleStatus).catch(error => onUnexpectedError(error, 'acking status stanza'))\n\t});"
  )

  fs.writeFileSync(recvFile, recvSource)
  if (!recvSource.includes(statusAckMarker) ||
      !recvSource.includes("['status', handleStatus]") ||
      !recvSource.includes("ws.on('CB:status'") ||
      !recvSource.includes("processNode('status', node, 'acking status stanza', handleStatus)")) {
    throw new Error('Baileys rc14 status ACK patch verification failed after write.')
  }
  console.log('Applied Baileys rc14 status ACK + offline queue patch.')
}
