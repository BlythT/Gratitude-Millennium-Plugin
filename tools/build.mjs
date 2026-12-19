// npm run build [-- --source-commit <sha>]
// Packs the plugin into dist/gratitude.star. The compiler doesn't make the output folder itself.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const starlight = path.resolve('node_modules/@steambrew/starlight/bin/starlight.js');

fs.mkdirSync('dist', { recursive: true });
try {
	execFileSync(process.execPath, [starlight, 'pack', '--release', '-o', 'dist', ...process.argv.slice(2)], { stdio: 'inherit' });
} catch (error) {
	process.exit(error.status ?? 1);
}
