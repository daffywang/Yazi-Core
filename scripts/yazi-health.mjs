// Node.js 24. A one-shot, offline status snapshot for the Mac owner.
// Only the local heartbeat is read. Never load the app, secrets, databases or logs.
import { closeSync, constants as fs, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const compatibleRelease = '4.6.5'
const states = new Map([
  ['online', 'online'], ['offline', 'offline'], ['starting', 'starting'],
  ['connecting', 'connecting'], ['error', 'error'], ['policy', 'error'],
  ['keychain', 'error'], ['model', 'unknown']
])
function blank(now) {
  return {
    schema: 'yazi-health/v1', capturedAt: new Date(now).toISOString(),
    heartbeat: 'unknown', ageSeconds: null, qq: 'unknown', model: 'unknown',
    album: 'unknown', verifiedRecords: null, release: null
  }
}

export function summarize(record, now = Date.now()) {
  const out = blank(now)
  if (!record || typeof record !== 'object' ||
      record.release !== compatibleRelease || record.transport !== 'websocket' ||
      !states.has(record.state) || !Number.isSafeInteger(record.at) ||
      record.at <= 0 || record.at > now) return out
  out.release = compatibleRelease
  out.ageSeconds = Math.floor((now - record.at) / 1000)
  if (out.ageSeconds >= 60) return { ...out, heartbeat: 'stale' }
  out.heartbeat = 'fresh'
  out.qq = states.get(record.state)
  if (record.state === 'model' || record.modelReady === false) out.model = 'unready'
  else if (record.modelReady === true) out.model = 'ready'
  if (record.album === 'resident') out.album = 'resident'
  // Mirrors the 4.6.5 confirmation criteria in qq-online.ts and personal-album.ts.
  if (record.state === 'online' && record.album === 'full' && record.albumChecked === true) {
    out.album = 'verified'
    out.verifiedRecords = 79
  }
  return out
}

export function readSnapshot(home, now = Date.now()) {
  let handle
  try {
    const parent = join(home, 'Library', 'Application Support', 'YaziQQ')
    const uid = process.getuid()
    const dir = lstatSync(parent)
    if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o077) ||
        realpathSync(parent) !== join(realpathSync(home), 'Library', 'Application Support', 'YaziQQ')) return blank(now)
    const source = join(parent, 'status.json')
    const before = lstatSync(source)
    if (!before.isFile() || before.uid !== uid || before.nlink !== 1 ||
        (before.mode & 0o077) || before.size < 2 || before.size > 4096) return blank(now)
    handle = openSync(source, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK)
    const file = fstatSync(handle)
    if (!file.isFile() || file.dev !== before.dev || file.ino !== before.ino ||
        file.uid !== uid || file.nlink !== 1 || (file.mode & 0o077) || file.size !== before.size) return blank(now)
    const data = Buffer.alloc(file.size + 1)
    if (readSync(handle, data, 0, data.length, 0) !== file.size) return blank(now)
    return summarize(JSON.parse(data.toString('utf8', 0, file.size)), now)
  } catch {
    return blank(now)
  } finally {
    if (handle !== undefined) closeSync(handle)
  }
}

if (import.meta.main) {
  // No path arguments, services, credentials, or persistent output.
  const snapshot = process.platform === 'darwin' && process.argv.length === 2
    ? readSnapshot(homedir()) : blank(Date.now())
  process.stdout.write(JSON.stringify(snapshot) + '\n')
}
