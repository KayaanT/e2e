const theme = { dark: 'pierre-dark', light: 'pierre-light' };

function swap(pre) {
  const host = document.createElement('div');
  host.className = 'diff';
  pre.replaceWith(host);
  return host;
}

import('https://esm.sh/@pierre/diffs@1.7.2').then(({ File, FileDiff, parsePatchFiles }) => {
  for (const pre of document.querySelectorAll('pre.patch')) {
    const { path, hunk, select = '' } = pre.dataset;
    const patch = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk}\n${pre.textContent}\n`;
    const fileDiff = parsePatchFiles(patch)[0]?.files[0];
    if (!fileDiff) continue;
    const view = new FileDiff({ theme, diffStyle: 'unified', overflow: 'scroll', disableFileHeader: true, hunkSeparators: 'simple', expandUnchanged: false });
    view.render({ fileDiff, containerWrapper: swap(pre) });
    const [start, end = start] = select.split('-').map(Number);
    if (start) view.setSelectedLines({ start, end, side: 'additions' });
  }
  for (const pre of document.querySelectorAll('pre[data-lang]')) {
    const file = { name: `snippet.${pre.dataset.lang}`, contents: pre.textContent };
    new File({ theme, overflow: 'scroll', disableFileHeader: true, disableLineNumbers: true }).render({ file, containerWrapper: swap(pre) });
  }
}, () => {});

import('https://cdn.jsdelivr.net/npm/mermaid@12.4.1/dist/mermaid.esm.min.mjs').then(async ({ default: mermaid }) => {
  mermaid.initialize({
    startOnLoad: false,
    theme: 'base',
    fontFamily: 'inherit',
    themeVariables: { fontSize: '13px' },
    flowchart: { curve: 'linear', padding: 14, nodeSpacing: 14, rankSpacing: 44, wrappingWidth: 260 },
  });
  await mermaid.run({ querySelector: 'pre.mermaid' });
}, () => {});
