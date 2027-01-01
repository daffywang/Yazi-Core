import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'
import { randomBytes } from 'node:crypto'

export default defineConfig({plugins:[cloudflareTest({
  main:'../edge.mjs',
  miniflare:{
    compatibilityDate:'2026-06-01',compatibilityFlags:['nodejs_compat'],
    durableObjects:{HUB:{className:'QQCoordinator',useSQLite:true}},
    d1Databases:['RECEIPTS','DB'],r2Buckets:['BACKUPS'],
    bindings:{
      QQ_APP_SECRET:randomBytes(24).toString('hex'),
      YAZI_ROOMS:JSON.stringify({appId:'demo',auto:true,memory:true,dm:'d'.repeat(64),route:'c'.repeat(32)})
    }
  }
})]})
