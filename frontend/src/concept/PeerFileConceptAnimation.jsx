import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { drawScene, W, H, DURATION, POSTER_TIME } from './scene.js';
import { loadFonts } from './fonts.js';

const MAX_WIDTH = 1600; // sharper than this is invisible in motion and costs frames
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The PeerFile concept film, drawn live on one canvas. Silent, loops, and only
 * runs while it is on screen. React renders on play/pause only; every frame is
 * imperative. ref: { play, pause, replay }.
 */
export default function PeerFileConceptAnimation({ ref, onPlayingChange, onReady, progressRef }) {
  const canvasRef = useRef(null); const api = useRef(null);
  const [playing, setPlaying] = useState(() => !reducedMotion());
  useEffect(() => { onPlayingChange?.(playing); }, [playing, onPlayingChange]);
  useImperativeHandle(ref, () => ({
    play: () => setPlaying(true), pause: () => setPlaying(false),
    replay: () => { api.current?.seek(0); setPlaying(true); },
  }), []);
  useEffect(() => { api.current?.setPlaying(playing); }, [playing]);

  useEffect(() => {
    const canvas = canvasRef.current, ctx = canvas.getContext('2d', { alpha: false });
    let time = reducedMotion() ? POSTER_TIME : 0, want = !reducedMotion(), visible = false, ready = false, raf = 0, last = 0;
    let quality = 1, cost = 0, frames = 0, textScale = 1, dead = false;
    const draw = () => {
      ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
      drawScene(ctx, time, { textScale });
      if (progressRef?.current) progressRef.current.style.transform = `scaleX(${time / DURATION})`;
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
    api.current = { setPlaying: p => { want = p; sync(); }, seek: t => { time = t; if (ready) draw(); } };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }, { threshold: .15 });
    const ro = new ResizeObserver(() => resize());
    io.observe(canvas); ro.observe(canvas); document.addEventListener('visibilitychange', sync);
    loadFonts().then(() => { if (dead) return; ready = true; resize(); onReady?.(); sync(); });
    return () => { dead = true; cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); document.removeEventListener('visibilitychange', sync); api.current = null; };
  }, []);

  return <canvas ref={canvasRef} width={W / 2} height={H / 2} role="img"
    aria-label="Animation: a file on one laptop splits into chunks, travels straight to a second laptop, and is rebuilt and verified there." />;
}
