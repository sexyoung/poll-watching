// pnpm build before use. Serve only the test assets on loopback.
import { build } from 'vite'
import { createServer } from 'node:http'
import { createReadStream, readdirSync, statSync, writeFileSync } from 'node:fs'
import { resolve, basename, extname } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const { chromium } = createRequire(import.meta.url)('playwright')
const dir = resolve(process.argv[2])
const root = fileURLToPath(new URL('.', import.meta.url))
const cases = [
  { file:'quick', start:1400, zone:.55 }, { file:'late', start:1820, zone:.55 },
  { file:'phone', start:45, zone:1 },
  // Additional windows are opt-in to keep the standard speed study unchanged.
  { file:'check1', start:1300, zone:.55, extra:true }, { file:'check2', start:1700, zone:.55, extra:true },
]
const workerFile = '/assets/' + readdirSync('dist/assets').find(x=>/^ballot-worker-.*\.js$/.test(x))
await build({ configFile:false, publicDir:false, logLevel:'error', build: {
  lib: { entry:resolve(root,'live-client.mjs'), formats:['es'], fileName:()=> 'client.mjs' },
  outDir:dir, emptyOutDir:false
}})
const server=createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1').pathname
  if(u==='/'){ res.setHeader('Content-Type','text/html'); res.end('<!DOCTYPE html><style>video{width:480px}</style>'); return }
  const file= u==='/client.mjs'||cases.some(c=>u==='/'+c.file+'.mp4') ? resolve(dir,basename(u))
    : /^\/(assets|models)\/[\w.\-]+$/.test(u)?resolve('dist'+u):null
  if(!file){res.writeHead(404);res.end();return}
  const size=statSync(file).size
  const range=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
  const start=range?Number(range[1]):0
  const end=range?.[2]?Math.min(+range[2],size-1):size-1
  res.setHeader('Accept-Ranges','bytes')
  res.setHeader('Content-Type',({'.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.mp4':'video/mp4'})[extname(file)]||'application/octet-stream')
  if(range){res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`)}
  res.setHeader('Content-Length',end-start+1)
  const input=createReadStream(file,{start,end})
  res.once('close',()=>input.destroy())
  input.pipe(res)
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const browser=await chromium.launch({args:['--no-sandbox']})
try{
  console.log('Chromium', browser.version())
  for(const c of cases){
    if(process.argv[3] ? c.file!==process.argv[3] : c.extra)continue
    const page=await browser.newPage()
    page.on('pageerror',e=>console.log(e.message))
    await page.goto('http://127.0.0.1:'+server.address().port)
    const result=await page.evaluate(async opts=>(await import('/client.mjs')).play(opts),{...c,workerFile,trace:process.env.BALLOT_TRACE==='1'})
    writeFileSync(resolve(dir,c.file+'.json'),JSON.stringify({...result,chromium:browser.version()}))
    const {rows,events,...meta}=result
    console.log(meta,rows.length,events.length)
    await page.close()
  }
}finally{
  await browser.close()
  server.close()
}
