import React, { useEffect, useRef } from 'react';
import { drawScene, W, H, DURATION, POSTER_TIME } from './scene.js';
import { loadFonts } from './fonts.js';

const MAX_WIDTH = 1600; // sharper than this is invisible in motion and costs frames
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The PeerFile concept film, drawn live on one canvas. Autoplays silently
 * inline, loops, has no controls, and only runs while it is on screen
 * (a still poster frame is shown instead under prefers-reduced-motion).
 * Every frame is imperative; React renders once.
 */
export default function PeerFileConceptAnimation({ onReady }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current, ctx = canvas.getContext('2d', { alpha: false });
    let time = reducedMotion() ? POSTER_TIME : 0, want = !reducedMotion(), visible = false, ready = false, raf = 0, last = 0;
    let quality = 1, cost = 0, frames = 0, textScale = 1, dead = false;
    const draw = () => {
      ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
      drawScene(ctx, time, { textScale });
    };
    const resize = (still = !raf) => { // a still frame is always drawn at full sharpness
      const css = canvas.clientWidth; if (!css) return;
      textScale = Math.min(1.7, Math.max(1, 760 / css)); // keep titles readable on phones
      const full = Math.min(MAX_WIDTH, css * Math.min(2, devicePixelRatio || 1));
      const w = Math.round(still ? full : Math.max(full * quality, Math.min(full, 800))), h = Math.round(w * H / W);
      if (w !== canvas.width) { canvas.width = w; canvas.height = h; }
      if (ready) draw();
    };
    const tick = now => {
      raf = requestAnimationFrame(tick);
      const dt = last ? Math.min(.1, (now - last) / 1000) : 0; last = now;
      time = (time + dt) % DURATION; draw();
      cost += dt; // slow device: give up resolution before giving up smoothness
      if (++frames === 45) { if (cost / 45 > .026 && quality > .5) { quality *= .75; resize(); } cost = frames = 0; }
    };
    const sync = () => {
      const run = want && visible && ready && !document.hidden;
      if (run && !raf) { last = cost = frames = 0; raf = requestAnimationFrame(tick); resize(); }
      if (!run && raf) { cancelAnimationFrame(raf); raf = 0; if (visible) resize(); }
    };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }, { threshold: .15 });
    const ro = new ResizeObserver(() => resize());
    io.observe(canvas); ro.observe(canvas); document.addEventListener('visibilitychange', sync);
    loadFonts().then(() => { if (dead) return; ready = true; resize(); onReady?.(); sync(); });
    return () => { dead = true; cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); document.removeEventListener('visibilitychange', sync); };
  }, []);

  return <canvas ref={canvasRef} width={W / 2} height={H / 2} role="img"
    aria-label="Animation: a file on one laptop splits into chunks, travels straight to a second laptop, and is rebuilt and verified there." />;
}
