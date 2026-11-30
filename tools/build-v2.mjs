// Собирает витрину «Второй» из частей: шапка со стилями + разметка + скрипт.
// Логотип (base64) берётся из сохранённого шаблона «Первый», чтобы не раздувать части.
import fs from 'node:fs';

const DIR = 'sup-catalog';
const V2 = `${DIR}/v2`;
const OUT = `${DIR}/Index.html`;
const FIRST = `${DIR}/templates/Первый/Index.html`;

const head = fs.readFileSync(`${V2}/head.html`, 'utf8');
let body = fs.readFileSync(`${V2}/body.html`, 'utf8');
const script = fs.readFileSync(`${V2}/script.js`, 'utf8');

// настоящий логотип из сохранённого шаблона
const first = fs.readFileSync(FIRST, 'utf8');
const logo = first.match(/id="brandLogo" src="([^"]+)"/);
if (!logo) throw new Error('в шаблоне «Первый» не найден логотип #brandLogo');
body = body.replace('data:image/png;base64,iVBORw0KGgo=', logo[1]);

const html = `${head}${body}\n  <script>\n${script}\n  </script>\n</body>\n</html>\n`;
fs.writeFileSync(OUT, html, 'utf8');

console.log(`собрано: ${OUT}`);
console.log(`  символов: ${html.length}`);
console.log(`  логотип: ${logo[1].length} символов base64`);
