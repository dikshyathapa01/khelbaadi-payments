// Settings, read from environment variables, with sandbox defaults.
// The default keys are FAKE sandbox keys for the local Kaudi Pay sandbox only.
// Never put real keys in code or in your repository.
export function loadConfig(env = process.env) {
  return {
    publicBaseUrl: env.PUBLIC_BASE_URL || 'http://localhost:3000',
    gateway: {
      baseUrl: env.KAUDI_BASE_URL || 'http://127.0.0.1:4010',
      keyId: env.KAUDI_KEY_ID || 'kp_test_khelbaadi',
      keySecret: env.KAUDI_KEY_SECRET || 'kp_test_secret_change_me',
      webhookSecret: env.KAUDI_WEBHOOK_SECRET || 'whsec_test_change_me',
      timeoutMs: Number(env.KAUDI_TIMEOUT_MS) || 5000,
    },
  };
}
