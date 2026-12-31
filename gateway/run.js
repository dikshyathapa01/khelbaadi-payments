// `npm run gateway`: runs the Kaudi Pay sandbox (fictional) on its own, on http://127.0.0.1:4010.
// Webhooks are delivered automatically to KAUDI_WEBHOOK_URL (default: the shop on port 3000).
// DO NOT CHANGE THIS FILE.
import { createGateway } from './server.js';

const port = Number(process.env.KAUDI_PORT) || 4010;
const { server } = createGateway({
  keyId: process.env.KAUDI_KEY_ID || 'kp_test_khelbaadi',
  keySecret: process.env.KAUDI_KEY_SECRET || 'kp_test_secret_change_me',
  webhookSecret: process.env.KAUDI_WEBHOOK_SECRET || 'whsec_test_change_me',
  webhookUrl: process.env.KAUDI_WEBHOOK_URL || 'http://127.0.0.1:3000/webhooks/kaudi',
  autoDeliver: true,
});
server.listen(port, '127.0.0.1', () => console.log(`Kaudi Pay sandbox (fictional) on http://127.0.0.1:${port}`));
