// Пуш веб-приложения (каталог) + новая версия + обновление развёртывания
// node sup-catalog/deploy-catalog.mjs           — план
// node sup-catalog/deploy-catalog.mjs --apply   — запушить и обновить развёртывание
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = 'sup-catalog';
const APPLY = process.argv.includes('--apply');
const { scriptId } = JSON.parse(fs.readFileSync(path.join(DIR, '.clasp.json'), 'utf8'));
console.log('scriptId: ' + scriptId);

const creds = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.clasprc.json'), 'utf8')).tokens.default;
const tok = await (await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: creds.client_id, client_secret: creds.client_secret, refresh_token: creds.refresh_token, grant_type: 'refresh_token' }),
})).json();
if (!tok.access_token) { console.log('токен не получен'); process.exit(1); }
const auth = { Authorization: 'Bearer ' + tok.access_token, 'Content-Type': 'application/json' };
const API = 'https://script.googleapis.com/v1/projects/' + scriptId;

const cur = await (await fetch(API + '/content', { headers: auth })).json();
console.log('файлов в проекте: ' + (cur.files || []).length);
(cur.files || []).forEach((f) => console.log('   ' + f.name + ' (' + f.type + ', ' + String(f.source || '').length + ' симв.)'));

// локальные файлы, которые нужно заливать
const LOCAL = ['Code.gs', 'Index.html', 'Photos.gs'];
const local = new Map();
for (const name of LOCAL) {
  const full = path.join(DIR, name);
  if (!fs.existsSync(full)) { console.log('нет локального файла ' + name); continue; }
  const base = name.replace(/\.(gs|html)$/, '');
  const type = name.endsWith('.html') ? 'HTML' : 'SERVER_JS';
  local.set(base, { type, source: fs.readFileSync(full, 'utf8'), file: name });
}

const payload = { files: [] };
const used = new Set();
for (const f of cur.files || []) {
  if (local.has(f.name)) {
    const l = local.get(f.name);
    payload.files.push({ name: f.name, type: l.type, source: l.source });
    used.add(f.name);
    console.log('↻ ' + f.name + ' ← ' + l.file + ' (' + l.source.length + ' симв.)');
  } else {
    payload.files.push({ name: f.name, type: f.type, source: f.source || '' });
    console.log('= без изменений: ' + f.name);
  }
}
for (const [key, l] of local) {
  if (used.has(key)) continue;
  payload.files.push({ name: key, type: l.type, source: l.source });
  console.log('+ новый: ' + key + ' ← ' + l.file);
}

// развёртывания
const deps = await (await fetch(API + '/deployments', { headers: auth })).json();
console.log('\nразвёртывания:');
(deps.deployments || []).forEach((d) => console.log('   ' + d.deploymentId + '  версия ' + d.deploymentConfig.versionNumber + '  ' + d.deploymentConfig.description));

if (!APPLY) { console.log('\n(план; добавьте --apply)'); process.exit(0); }

const put = await fetch(API + '/content', { method: 'PUT', headers: auth, body: JSON.stringify(payload) });
console.log('\nпуш: HTTP ' + put.status);
if (!put.ok) { console.log((await put.text()).slice(0, 400)); process.exit(1); }

const ver = await fetch(API + '/versions', { method: 'POST', headers: auth, body: JSON.stringify({ description: 'Листы Балашихи: катамараны, каяки, аксессуары' }) });
const verJson = await ver.json();
console.log('новая версия: HTTP ' + ver.status + ' → ' + (verJson.versionNumber || JSON.stringify(verJson).slice(0, 200)));
if (!ver.ok) process.exit(1);

for (const d of deps.deployments || []) {
  if (d.deploymentConfig && d.deploymentConfig.versionNumber === undefined) continue;
  const body = { deploymentConfig: { scriptId, versionNumber: verJson.versionNumber, manifestFileName: 'appsscript', description: d.deploymentConfig.description || '' } };
  const upd = await fetch(API + '/deployments/' + d.deploymentId, { method: 'PUT', headers: auth, body: JSON.stringify(body) });
  console.log('обновление развёртывания ' + d.deploymentId + ': HTTP ' + upd.status + (upd.ok ? '' : ' ' + (await upd.text()).slice(0, 200)));
}

const after = await (await fetch(API + '/deployments', { headers: auth })).json();
console.log('\nпосле обновления:');
(after.deployments || []).forEach((d) => console.log('   ' + d.deploymentId + '  версия ' + d.deploymentConfig.versionNumber));
