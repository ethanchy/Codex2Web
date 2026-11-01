import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_ROOT = process.env.CODEX2WEB_DATA_DIR ? path.resolve(process.env.CODEX2WEB_DATA_DIR) : path.join(PROJECT_ROOT, '.codex2web');
