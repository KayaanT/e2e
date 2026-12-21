import { basics } from './basics.mjs';
import { canvas } from './canvas.mjs';
import { controls } from './controls.mjs';
import { downloads } from './downloads.mjs';
import { interaction } from './interaction.mjs';

const groups = [basics, interaction, canvas, downloads, controls];

export const pages = Object.assign({}, ...groups.map((group) => group.pages));

export const nav = groups.flatMap((group) => group.nav);

for (const { path } of nav) {
  if (!(path in pages)) throw new Error(`nav entry without a page: ${path}`);
}
