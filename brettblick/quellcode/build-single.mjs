// Baut brettblick.html: die ganze App in einer Datei, startet auch ohne Webserver. Aufruf: npm run build
import fs from 'fs'; import { build } from 'esbuild';
const three = { name: 'three', setup: (b) => b.onResolve({ filter: /^three$/ }, () => ({ path: process.cwd() + '/vendor/three.module.js' })) };
const pack = async (entry, globalName) => (await build({ entryPoints: [entry], bundle: true, minify: true, format: 'iife', globalName, write: false, plugins: [three], legalComments: 'inline', define: { 'import.meta.url': '"https://local.invalid/"' } })).outputFiles[0].text;
const b64 = (f) => fs.readFileSync(f).toString('base64'), safe = (js) => js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const app = await pack('src/main.js', 'BRETTBLICK_APP'), vision = await pack('src/vision-worker.js');
// Stockfish holt seine Daten sonst per fetch: hier bekommt es sie direkt mitgeliefert
const engine = `{const s=atob(${JSON.stringify(b64('vendor/stockfish-19-lite-single.wasm'))}),b=new Uint8Array(s.length);for(let i=0;i<s.length;i++)b[i]=s.charCodeAt(i);const f=self.fetch;self.fetch=(u,o)=>String(u).includes('stockfish.wasm')?Promise.resolve(new Response(b,{headers:{'content-type':'application/wasm','content-length':String(b.length)}})):f(u,o);}\n` + fs.readFileSync('vendor/stockfish-19-lite-single.js', 'utf8');
let html = fs.readFileSync('index.html', 'utf8'); const put = (a, b) => { if (!html.includes(a)) throw new Error('Nicht gefunden: ' + a); html = html.replace(a, () => b); };
put('url(vendor/figtree.woff2)', `url(data:font/woff2;base64,${b64('vendor/figtree.woff2')})`); put('url(assets/vorschau.jpg)', `url(data:image/jpeg;base64,${b64('assets/vorschau.jpg')})`);
put('<script type="importmap">{"imports":{"three":"./vendor/three.module.js"}}</script>', ''); put('href="LICENSE"', 'href="https://www.gnu.org/licenses/gpl-3.0.html"');
put('<script type="module">', `<script type="text/plain" id="w-vision">${safe(vision)}</script>\n<script type="text/plain" id="w-engine">${safe(engine)}</script>
<script>${safe(app)}</script>
<script>{const u=(id)=>URL.createObjectURL(new Blob([document.getElementById(id).textContent],{type:'text/javascript'}));window.BRETTBLICK={app:BRETTBLICK_APP,vision:u('w-vision'),engine:u('w-engine')+'#stockfish.wasm'};}</script>
<script type="module">`);
fs.writeFileSync('brettblick.html', html); console.log('brettblick.html', Math.round(html.length / 1024), 'KB');
