// Инварианты витрины, не зависящие от шаблона: скрипт, стили, обязательные элементы, доступность.
import fs from 'node:fs';

const file = 'sup-catalog/Index.html';
const html = fs.readFileSync(file, 'utf8');
let problems = 0;

const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
scripts.forEach((m, i) => {
  try { new Function(m[1]); console.log(`✓ JS блок ${i + 1} разбирается`); }
  catch (e) { problems += 1; console.log(`✗ JS блок ${i + 1}: ${e.message}`); }
});

const style = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const open = (style.match(/{/g) || []).length;
const close = (style.match(/}/g) || []).length;
console.log(`${open === close ? '✓' : '✗'} CSS: { ${open} } ${close}`);
if (open !== close) problems += 1;

const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const refs = [...new Set([...html.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]))];
const missing = refs.filter((id) => !ids.has(id));
console.log(missing.length ? '✗ нет элементов: ' + missing.join(', ') : `✓ все ${refs.length} id, которые ищет скрипт, есть`);
if (missing.length) problems += 1;

const checks = [
  ['длинные названия переносятся', /overflow-wrap: anywhere/.test(style)],
  ['название ограничено двумя строками', /-webkit-line-clamp: 2/.test(style)],
  ['подсказка прокрутки категорий', /is-scrollable/.test(style)],
  ['фокус с клавиатуры', /:focus-visible/.test(style)],
  ['меньше движения', /prefers-reduced-motion/.test(style)],
  ['оптовая цена в карточке витрины', /card__prices/.test(style) && /class="card__prices"/.test(html)],
  ['оптовая цена в модалке', /modalPrice5/.test(html)],
  ['ловушка фокуса в модалке', /function trapFocus/.test(html) && /lastFocused/.test(html)],
  ['полное имя в title у заголовка', /class="card__title" data-open="' \+ key \+ '" title=/.test(html)],
  ['нет кнопки ручного обновления', !/id="refresh"/.test(html)],
  ['«Качество» только у двухслойных', /двухслой/i.test(html) && !/Многослойность/.test(html)],
  ['нет телефона в меню «Связаться»', !/id: 'phone'/.test(html)],
];
checks.forEach(([label, ok]) => { console.log(`${ok ? '✓' : '✗'} ${label}`); if (!ok) problems += 1; });

console.log(problems ? `\nпроблем: ${problems}` : '\nвсё на месте');
process.exitCode = problems ? 1 : 0;
