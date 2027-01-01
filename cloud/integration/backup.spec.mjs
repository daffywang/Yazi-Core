import {env} from 'cloudflare:workers'
import {test,expect} from 'vitest'
import {createHash,randomBytes} from 'node:crypto'
import schema from '../schema.sql?raw'
import worker from '../worker.mjs'
import { client,newSecret } from '../../src/cloud-wire.ts'

test('signed segment transport round-trips through runtime D1 and R2, and removes superseded parts',async()=>{
  await env.DB.exec(schema.trim().replace(/\n/g,' ').replaceAll('; CREATE',';\nCREATE'))
  const wire=client(newSecret(),(url,options)=>worker.fetch(new Request(url,{...options,redirect:'manual'}),env))
  await env.DB.prepare('INSERT INTO vaults(pub) VALUES(?)').bind(wire.pub).run()
  const original=Array.from({length:16},()=>randomBytes(58000).toString('base64url')).join('')
  const sum=s=>createHash('sha256').update(s).digest('hex')
  const sealed=await wire.seal(original,1)
  expect(sealed.length).toBeGreaterThan(1048576)
  const head=await wire.upload(sealed,1)
  expect((await env.BACKUPS.list()).objects.length).toBe(3)
  for(const store of ['pull','recover'])expect(sum(await wire.download(store,head))).toBe(sum(original))
  const next=await wire.upload(await wire.seal('small',2),2)
  expect((await env.BACKUPS.list()).objects.length).toBe(1)
  expect(await wire.download('recover',next)).toBe('small')
  await wire.request('/purge',JSON.stringify({rev:2}))
  expect((await env.BACKUPS.list()).objects.length).toBe(0)
},30000)
