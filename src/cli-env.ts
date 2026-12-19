// Imported first by the CLI, so these files are read before anything else loads settings.
import { loadProcessEnvFiles } from './config/env-files.js';

try {
  loadProcessEnvFiles();
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
