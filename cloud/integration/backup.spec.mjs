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

test('runtime keeps the prior head readable while another client resumes exactly the missing part',async()=>{
  await env.DB.exec(schema.trim().replace(/\n/g,' ').replaceAll('; CREATE',';\nCREATE'))
  const secret=newSecret()
  const transport=(url,options)=>worker.fetch(new Request(url,{...options,redirect:'manual'}),env)
  const wire=client(secret,transport)
  await env.DB.prepare('INSERT INTO vaults(pub) VALUES(?)').bind(wire.pub).run()
  const old=await wire.upload(await wire.seal('old',1),1)
  const update=Array.from({length:16},()=>randomBytes(58000).toString('base64url')).join('')
  const sealed=await wire.seal(update,2)
  let cursor=0
  await expect(wire.upload(sealed,2,()=>cursor===0,{next:0,accepted:n=>{cursor=n}})).rejects.toThrow('changed')
  expect(cursor).toBe(1)
  for(const store of ['pull','recover'])expect(await wire.download(store,old)).toBe('old')
  const slots=[]
  const next=client(secret,(url,options)=>{
    if(url.endsWith('/stage'))slots.push(JSON.parse(options.body).slot)
    return transport(url,options)
  })
  const head=await next.upload(sealed,2,()=>true,{next:cursor,accepted:n=>{cursor=n}})
  expect(slots).toEqual([1])
  expect(cursor).toBe(2)
  for(const store of ['pull','recover'])expect(await next.download(store,head)).toBe(update)
  await next.request('/purge',JSON.stringify({rev:head.rev}))
},30000)
