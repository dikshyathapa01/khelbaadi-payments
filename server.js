// Starts the Khelbaadi shop on http://localhost:3000.
//   npm start      the shop only (start the sandbox yourself with `npm run gateway`)
//   npm run demo   the shop AND the Kaudi Pay sandbox (fictional) on http://127.0.0.1:4010,
//                  with the clock starting at Thursday 17 Dec 2026, 10:00 in India
import { createGateway } from './gateway/server.js';
import { createApp } from './src/app.js';
import { clock } from './src/clock.js';
import { loadConfig } from './src/config.js';

const nowArg = process.argv.find((a) => a.startsWith('--now='));
if (nowArg) clock.startAt(Date.parse(nowArg.slice('--now='.length)));

const config = loadConfig();
const port = Number(process.env.PORT) || 3000;
const { server } = createApp({ dbPath: process.env.KB_DB || 'khelbaadi-pay.db', ...config });
server.listen(port, '127.0.0.1', () => console.log(`Khelbaadi shop on http://localhost:${port}`));

if (process.argv.includes('--with-gateway')) {
  const gw = createGateway({ ...config.gateway, webhookUrl: `http://127.0.0.1:${port}/webhooks/kaudi`, autoDeliver: true });
  const gwPort = Number(new URL(config.gateway.baseUrl).port) || 4010;
  gw.server.listen(gwPort, '127.0.0.1', () => console.log(`Kaudi Pay sandbox (fictional) on http://127.0.0.1:${gwPort}`));
}
