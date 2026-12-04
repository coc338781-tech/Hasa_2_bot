import test from 'node:test'
import assert from 'node:assert/strict'
import { getReconnectDelay } from '../lib/reconnect-policy.js'

test('registered sessions start with a gentler 15 second reconnect delay', () => {
  assert.equal(getReconnectDelay(0, false, () => 0.5), 15_000)
})

test('pairing flow retains a 10 second initial delay', () => {
  assert.equal(getReconnectDelay(0, true, () => 0.5), 10_000)
})

test('reconnect delay increases exponentially after short-lived connections', () => {
  assert.equal(getReconnectDelay(1, false, () => 0.5), 30_000)
  assert.equal(getReconnectDelay(2, false, () => 0.5), 60_000)
  assert.equal(getReconnectDelay(3, false, () => 0.5), 120_000)
})

test('reconnect delay is capped at five minutes', () => {
  assert.equal(getReconnectDelay(5, false, () => 0.5), 300_000)
  assert.equal(getReconnectDelay(5, true, () => 1), 300_000)
})

test('jitter spreads reconnect attempts while staying within safe bounds', () => {
  assert.equal(getReconnectDelay(0, false, () => 0), 12_000)
  assert.equal(getReconnectDelay(0, false, () => 1), 18_000)
})
