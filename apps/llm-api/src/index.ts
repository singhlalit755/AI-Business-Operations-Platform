import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppFromConfig } from './app.js';
import { loadConfig } from './config.js';
import { log } from './http/errors.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
loadDotenv({ path: path.resolve(repoRoot, '.env') });
loadDotenv({ path: path.resolve(process.cwd(), '.env') });

const configuredDataDir = process.env.DATA_DIR?.trim();
process.env.DATA_DIR = path.resolve(repoRoot, configuredDataDir || 'data');

const config = loadConfig();
const app = createAppFromConfig(config);

app.listen(config.port, () => {
  log('info', 'llm api listening', {
    port: config.port,
    provider: config.defaultProvider,
    store: config.store,
    openai: Boolean(config.openaiApiKey),
    anthropic: Boolean(config.anthropicApiKey),
  });
});
