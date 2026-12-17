import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import qrcode from 'qrcode-terminal';
import { openStore } from './store.js';
import { connectWhatsApp } from './whatsapp.js';
import { createApp } from './server.js';

const PORT = 8787;
const dataDir = join(import.meta.dirname, 'data');
const authDir = join(dataDir, 'auth');
mkdirSync(dataDir, { recursive: true });
const store = openStore(join(dataDir, 'whatsapp.db'));
const fail = error => { console.error(`\n${error.message}`); process.exit(1); };

async function setup() {
  let firstLink = false;
  // WhatsApp sends history only once, while you are still picking groups, so hold it in memory until then.
  let held = [];
  let opened;
  const isOpen = new Promise(resolve => { opened = resolve; });
  const wa = await connectWhatsApp({
    authDir, onFatal: fail, onOpen: opened,
    onRow: row => (held ? held.push(row) : store.save(row)),
    onQr: qr => {
      firstLink = true;
      console.log('\nOn your phone: WhatsApp > Linked devices > Link a device, then scan:\n');
      qrcode.generate(qr, { small: true });
    },
  });
  await isOpen;

  const all = (await wa.groups()).sort((a, b) => a.name.localeCompare(b.name));
  console.log('\nYour groups ([x] = Claude can use it):\n');
  all.forEach((g, i) => console.log(`${String(i + 1).padStart(4)}. [${store.isAllowed(g.id) ? 'x' : ' '}] ${g.name}`));
  console.log('\nType the numbers Claude may read, like 1,4,7. This replaces the current picks,');
  console.log('and saved messages of any group you leave out are deleted. Press Enter to change nothing.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let picked;
  while (!picked) {
    const answer = (await rl.question('> ')).trim();
    if (!answer) break;
    const numbers = answer.split(/[\s,]+/).filter(Boolean).map(Number);
    if (numbers.every(n => all[n - 1])) picked = numbers.map(n => all[n - 1]);
    else console.log('Some of those numbers are not on the list. Try again.');
  }
  rl.close();
  if (picked) {
    const keep = new Set(picked.map(g => g.id));
    store.groups().filter(g => !keep.has(g.id)).forEach(g => store.disallow(g.id));
    picked.forEach(g => store.allow(g.id, g.name));
  }
  const rows = held;
  held = null;
  rows.forEach(row => store.save(row));
  if (firstLink) {
    console.log('\nSaving recent messages for a minute...');
    await sleep(60_000);
  }
  wa.stop();

  if (!store.getSetting('password')) store.setSetting('password', randomBytes(18).toString('base64url'));
  console.log(`\nDone. Claude can use: ${store.groups().map(g => g.name).join(', ') || 'no groups yet'}`);
  console.log(`Password for connecting Claude (keep it secret): ${store.getSetting('password')}`);
  process.exit(0);
}

async function serve(url) {
  if (url) {
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') fail(new Error('The public address must start with https://'));
    store.setSetting('publicUrl', new URL(url).origin);
  }
  const publicUrl = store.getSetting('publicUrl');
  const password = store.getSetting('password');
  if (!password) fail(new Error('Run "npm run setup" first.'));
  if (!publicUrl) fail(new Error('Pass your public address once: npm start -- https://your-address'));

  const wa = await connectWhatsApp({
    authDir, onFatal: fail,
    onQr: () => fail(new Error('WhatsApp is not linked. Run "npm run setup" first.')),
    onRow: row => store.save(row),
    onEdit: store.edit,
    onRemove: store.remove,
    onOpen: async () => {
      console.log('WhatsApp connected.');
      for (const g of await wa.groups()) if (store.isAllowed(g.id)) store.allow(g.id, g.name); // pick up renames
    },
  });
  createApp({ store, wa, publicUrl, password }).listen(PORT, '127.0.0.1', error => {
    if (error) fail(error);
    console.log(`Running on port ${PORT}. Connector address for Claude: ${publicUrl}/mcp`);
  });
}

const [command, arg] = process.argv.slice(2);
if (command === 'setup') await setup().catch(fail);
else if (command === 'serve') await serve(arg).catch(fail);
else fail(new Error('Use "npm run setup" or "npm start".'));
