import { build } from 'vite'
import { createServer } from 'node:http'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const { chromium } = createRequire(import.meta.url)('playwright')
const cache=resolve(process.argv[2]), dir=resolve(process.argv[3])
const entry=fileURLToPath(new URL('replay-client.mjs',import.meta.url))
const input=name=>JSON.parse(readFileSync(resolve(cache,name)))
const reference=input('rings-result.json')
const frames=Array.from({length:Math.ceil(reference.frames/3000)},(_,i)=>input('wide-'+3000*i+'.json').frames).flat()
const rows=input('ring-data.json')
assert(!rows.some(r=>r.face),'Handle new face evidence before extending this study')
assert.equal(frames.length,reference.frames)
const bundle=await build({configFile:false,publicDir:false,logLevel:'error',build:{
  lib:{entry,formats:['es'],fileName:()=> 'study.mjs'},write:false
}})
const files = new Map((Array.isArray(bundle)?bundle[0]:bundle).output.map(v=>['/'+v.fileName,v.code??v.source]))
files.set('/inputs.json',JSON.stringify({frames,rows}))
files.set('/rings.onnx',readFileSync('public/models/ballot-rings.onnx'))
const wasm=readdirSync('dist/assets').find(n=>/^ort-wasm-simd-threaded-.*\.wasm$/.test(n))
files.set('/ort.wasm', readFileSync(resolve('dist/assets',wasm)))
const server=createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1').pathname
  res.setHeader('Cross-Origin-Opener-Policy','same-origin')
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp')
  if(u==='/'){res.setHeader('Content-Type','text/html');res.end('<!DOCTYPE html>');return}
  if(!files.has(u)){res.writeHead(404);res.end();return}
  res.setHeader('Content-Type',({'.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.json':'application/json'})[extname(u)]||'application/octet-stream')
  res.end(files.get(u))
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const browser=await chromium.launch({args:['--no-sandbox']})
try{
  const page=await browser.newPage()
  page.on('pageerror',e=>console.error(e))
  await page.goto('http://127.0.0.1:'+server.address().port)
  assert(await page.evaluate(()=>crossOriginIsolated))
  const results=await page.evaluate(async()=> (await import('/study.mjs')).compare('/ort.wasm'))
  const times=events=>events.map(e=>[e.start,e.end])
  for(const [k,r] of Object.entries(results)){
    assert.deepEqual(times(r.events),times(reference.events))
    console.log(k,r.events.length,'events',r.matches,'aligned columns',r.cost.length,'timed calls')
  }
  assert.deepEqual(results.base.events.map(e=>e.candidate),reference.events.map(e=>e.candidate))
  writeFileSync(resolve(dir,'trials.json'),JSON.stringify(results))
} finally {await browser.close();server.close()}
