import {
  makeWASocket, useMultiFileAuthState, fetchLatestWaWebVersion, DisconnectReason,
  extractMessageContent, getContentType, toNumber,
} from '@whiskeysockets/baileys';

const quiet = { level: 'silent', child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {} };
const isGroup = id => !!id?.endsWith('@g.us');

export function messageText(message) {
  const content = extractMessageContent(message);
  const type = getContentType(content);
  if (!type || ['protocolMessage', 'reactionMessage', 'pollUpdateMessage'].includes(type)) return undefined;
  if (type === 'conversation') return content.conversation;
  if (type === 'extendedTextMessage') return content.extendedTextMessage.text;
  const body = content[type];
  return `[${type.replace(/Message.*$/, '')}] ${body?.caption ?? body?.name ?? body?.fileName ?? ''}`.trim();
}

export function toRow(msg) {
  const { remoteJid, id, participant, fromMe } = msg.key;
  const text = isGroup(remoteJid) && messageText(msg.message);
  if (!text) return undefined;
  const sender = fromMe ? 'me' : msg.pushName || (participant ?? msg.participant ?? 'unknown').split('@')[0];
  return { group: remoteJid, id, sender, text, ts: toNumber(msg.messageTimestamp), from_me: !!fromMe };
}

// Keeps one linked-device connection alive. `onRow` receives every group message.
export async function connectWhatsApp({ authDir, onRow, onEdit, onRemove, onQr, onOpen, onFatal }) {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  let sock, open = false, stopped = false, failures = 0;

  const ready = () => {
    if (!open) throw new Error('WhatsApp is not connected right now. Try again in a minute.');
    return sock;
  };

  async function start() {
    const { version } = await fetchLatestWaWebVersion();
    if (stopped) return;
    sock = makeWASocket({ auth: state, version, logger: quiet, markOnlineOnConnect: false });
    sock.ev.on('creds.update', saveCreds);

    const take = msgs => msgs.map(toRow).filter(Boolean).forEach(onRow);
    sock.ev.on('messages.upsert', ({ messages }) => take(messages));
    sock.ev.on('messaging-history.set', ({ messages }) => take(messages));
    sock.ev.on('messages.update', updates => {
      for (const { key, update } of updates) {
        if (!isGroup(key.remoteJid)) continue;
        if (update.message === null) onRemove?.(key.remoteJid, key.id);
        else if (update.message) {
          const text = messageText(update.message);
          if (text) onEdit?.(key.remoteJid, key.id, text);
        }
      }
    });

    sock.ev.on('connection.update', ({ connection, qr, lastDisconnect }) => {
      if (qr) onQr(qr);
      if (connection === 'open') {
        open = true;
        failures = 0;
        Promise.resolve(onOpen?.()).catch(onFatal);
      }
      if (connection !== 'close') return;
      open = false;
      if (stopped) return;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut)
        return onFatal(new Error('WhatsApp unlinked this device. Delete data/auth, then run "npm run setup" again.'));
      if (code === DisconnectReason.connectionReplaced)
        return onFatal(new Error('Another copy of this program took over the WhatsApp connection.'));
      // WhatsApp always asks for one immediate restart right after linking.
      const wait = code === DisconnectReason.restartRequired ? 0 : Math.min(60_000, 2000 * 2 ** failures++);
      setTimeout(() => start().catch(onFatal), wait);
    });
  }
  await start();

  return {
    isOpen: () => open,
    groups: async () => Object.values(await ready().groupFetchAllParticipating()).map(g => ({ id: g.id, name: g.subject || 'Unnamed group' })),
    stop: () => { stopped = true; sock?.end(undefined); },
  };
}
