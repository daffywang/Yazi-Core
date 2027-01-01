import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import { randomBytes,generateKeyPairSync } from 'node:crypto'

const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const pub=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64url')

export default defineConfig({test:{include:['pair-device.check.mjs']},plugins:[cloudflareTest({
  main:'../edge.mjs',
  miniflare:{
    compatibilityDate:'2026-06-01',compatibilityFlags:['nodejs_compat'],
    durableObjects:{HUB:{className:'QQCoordinator',useSQLite:true}},
    d1Databases:['RECEIPTS'],
    bindings:{
      YAZI_MAC_PAIR:JSON.stringify({pub,key:randomBytes(32).toString('base64')}),
      TEST_ONLY_SIGNER:privateKey.export({format:'der',type:'pkcs8'}).toString('base64')
    }
  }
})]})
