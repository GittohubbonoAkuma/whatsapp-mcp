# WhatsApp groups for Claude

Lets Claude (including Claude Duet) read and search the WhatsApp groups you pick, for summaries. It is read-only: there is no tool to post or join groups.

## Set up

Needs Node 24 or newer.

1. `npm install`
2. `npm run setup`: scan the QR code with your phone, choose your groups, and keep the password it prints.
3. Give port 8787 a public https address. With [Tailscale](https://tailscale.com/download) installed and signed in: `tailscale funnel --bg 8787`. It prints your address.
4. `npm start -- https://your-address` (later just `npm start`). Leave it running.
5. In Claude: Settings > Connectors > Add custom connector, enter `https://your-address/mcp`, and type the password from step 2.

To change groups, stop the server and run `npm run setup` again.

## Good to know

- Claude can only reach the server while this PC is awake and `npm start` is running.
- Claude sees only the picked groups. Messages from other chats reach this program but are never saved or shown to Claude.
- A group added later starts with new messages only. Media shows as a label and caption, such as `[image] cat`.
- This uses WhatsApp's linked-device connection through an unofficial library (Baileys). WhatsApp can restrict numbers that automate.
- `data/` holds your WhatsApp login and saved messages. Never share it.
- To cut Claude off: `tailscale funnel reset`, and remove the linked device on your phone.
