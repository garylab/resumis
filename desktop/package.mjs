import { packager } from '@electron/packager';
import electron from 'electron/package.json' with { type: 'json' };

const [platform = process.platform, arch = process.arch] = process.argv.slice(2);
await packager({ dir: 'dist/desktop', out: 'dist/packages', name: 'Resumis',
  platform, arch, overwrite: true, electronVersion: electron.version });
