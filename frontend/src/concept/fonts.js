import bold from './inter-display-bold.woff2?url';
import medium from './inter-display-medium.woff2?url';
import { FONT } from './scene.js';
// Inter Display (SIL OFL 1.1), subset to the letters used in the film.
let ready;
export const loadFonts = () => ready ||= Promise.all([[bold, '700'], [medium, '500']].map(async ([url, weight]) => {
  const f = new FontFace(FONT, `url(${url})`, { weight }); document.fonts.add(await f.load());
})).catch(() => {}); // falls back to system fonts
