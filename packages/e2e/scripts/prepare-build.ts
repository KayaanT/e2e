import { cpSync, globSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

for (const dir of ['dist', 'skills', 'docs']) rmSync(dir, { recursive: true, force: true });
cpSync('../../skills/e2e', 'skills/e2e', { recursive: true });
for (const page of globSync(['**/*.mdx', 'snippets/*.jsx'], {
  cwd: '../../docs',
  exclude: [
    'node_modules/**', 'ja/**', 'zh/**', 'cs/**', 'es/**', 'pt/**',
    'hi/**', 'fr/**', 'pl/**', 'id/**', 'uk/**', 'ko/**', 'tr/**', 'sw/**',
  ],
})) {
  cpSync(`../../docs/${page}`, `docs/${page}`);
}

const readme = readFileSync('../../README.md', 'utf8')
  .replaceAll('src="./', 'src="https://raw.githubusercontent.com/e2e-inc/e2e/main/')
  .replaceAll(/(href="|\]\()\.\//g, '$1https://github.com/e2e-inc/e2e/blob/main/');
writeFileSync('README.md', readme);
