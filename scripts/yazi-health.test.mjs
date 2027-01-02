import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSnapshot, summarize } from './yazi-health.mjs'
const now = Date.parse('2027-01-01T00:00:00Z')
const record = { at: now - 2000, transport: 'websocket', release: '4.6.5', state: 'online',
                 modelReady: false, album: 'full', albumChecked: true, extra: 'private-example' }
const blank = summarize(null, now)
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'yazi-metrics-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const parent = join(home, 'Library', 'Application Support', 'YaziQQ')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const file = join(parent, 'status.json')
  writeFileSync(file, JSON.stringify(record), { mode: 0o600 })
  return { home, file, parent }
}
test('only whitelisted aggregates leave the collector', t => {
  const {home, file} = fixture(t)
  assert.deepEqual(readSnapshot(home, now), { ...blank, heartbeat:'fresh', ageSeconds:2,
    qq:'online', model:'unready', album:'verified', verifiedRecords:79, release:'4.6.5' })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), record)
})
test('60s is stale and does not report current health', () => {
  assert.equal(summarize({...record, at:now - 59999}, now).heartbeat, 'fresh')
  assert.deepEqual(summarize({...record, at:now - 60000}, now), { ...blank, heartbeat:'stale', release:'4.6.5', ageSeconds:60 })
})
test('unknown transport, release, time or state cannot falsely signal health', () => {
  for (const patch of [{release:'4.6.6'}, {at:now+1}, {at:'bad'}, {state:'private-value'}, {transport:'other'}])
    assert.deepEqual(summarize({...record,...patch}, now), blank)
})
test('partial, disconnected or unchecked album does not count as verified', () => {
  for (const patch of [{state:'connecting'}, {state:'offline'}, {album:'resident'}, {albumChecked:'true'}, {albumChecked:false}])
    assert.equal(summarize({...record,...patch}, now).verifiedRecords, null)
  assert.equal(summarize({...record, album:'resident'},now).album, 'resident')
  assert.equal(summarize({...record, state:'keychain'},now).qq, 'error')
})
test('unexpected permissions, links, malformed and oversized data fail closed', t => {
  const {home, file, parent} = fixture(t)
  const alt = join(home, 'alternate')
  const check = () => assert.deepEqual(readSnapshot(home, now), blank)
  chmodSync(parent, 0o755); check(); chmodSync(parent, 0o700)
  chmodSync(file, 0o644); check(); chmodSync(file, 0o600)
  linkSync(file, alt); check()
  unlinkSync(file); check()
  symlinkSync(alt, file); check(); unlinkSync(file)
  writeFileSync(file, 'oops', {mode:0o600}); check()
  writeFileSync(file, JSON.stringify(record)+' '.repeat(4097)); check()
})
