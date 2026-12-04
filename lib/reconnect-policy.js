export function getReconnectDelay(attempt, pairingIssued = false, random = Math.random) {
  const baseMs = pairingIssued ? 10_000 : 15_000;
  const exponent = Math.min(5, Math.max(0, Math.floor(Number(attempt) || 0)));
  const cappedMs = Math.min(300_000, baseMs * (2 ** exponent));
  const sample = Math.min(1, Math.max(0, Number(random()) || 0));
  const jittered = Math.round(cappedMs * (0.8 + sample * 0.4));
  return Math.min(300_000, jittered);
}
