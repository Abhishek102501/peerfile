import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import poster from './poster.webp';
import './concept.css';

const Animation = lazy(() => import('./PeerFileConceptAnimation.jsx')); // fetched only when the section is near

const Icon = ({ d }) => <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d={d} /></svg>;
const PLAY = 'M8 5.6v12.8a1 1 0 0 0 1.5.86l10.6-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6Z';
const PAUSE = 'M7.5 5h2A1.5 1.5 0 0 1 11 6.5v11A1.5 1.5 0 0 1 9.5 19h-2A1.5 1.5 0 0 1 6 17.5v-11A1.5 1.5 0 0 1 7.5 5Zm7 0h2A1.5 1.5 0 0 1 18 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-2a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 14.5 5Z';
const REPLAY = 'M12 5V2.4a.7.7 0 0 0-1.18-.5L6.6 5.7a.7.7 0 0 0 0 1l4.22 3.8a.7.7 0 0 0 1.18-.5V7a5.5 5.5 0 1 1-5.46 6.2 1 1 0 0 0-1.98.26A7.5 7.5 0 1 0 12 5Z';

export default function ConceptSection() {
  const root = useRef(null), film = useRef(null), progress = useRef(null);
  const [near, setNear] = useState(false), [shown, setShown] = useState(false), [ready, setReady] = useState(false), [playing, setPlaying] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  useEffect(() => {
    const load = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); load.disconnect(); } }, { rootMargin: '500px' });
    const enter = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); enter.disconnect(); } }, { threshold: .2 });
    load.observe(root.current); enter.observe(root.current);
    return () => { load.disconnect(); enter.disconnect(); };
  }, []);
  return <section ref={root} className={'pf-concept' + (shown ? ' is-shown' : '') + (playing ? ' is-playing' : '')} aria-labelledby="pf-concept-title">
    <h2 id="pf-concept-title">File Sharing, Reimagined.</h2>
    <p className="pf-concept-sub">See how PeerFile moves files directly between devices.</p>
    <div className="pf-concept-frame">
      <div className="pf-concept-stage">
        <img src={poster} alt="" loading="lazy" decoding="async" width="1280" height="720" />
        {near && <Suspense fallback={null}><div className={'pf-concept-film' + (ready ? ' is-ready' : '')}>
          <Animation ref={film} progressRef={progress} onReady={onReady} onPlayingChange={setPlaying} />
        </div></Suspense>}
      </div>
      <div className="pf-concept-bar">
        <button type="button" disabled={!ready} onClick={() => playing ? film.current.pause() : film.current.play()} aria-label={playing ? 'Pause animation' : 'Play animation'}><Icon d={playing ? PAUSE : PLAY} /></button>
        <button type="button" disabled={!ready} onClick={() => film.current.replay()} aria-label="Replay animation from the start"><Icon d={REPLAY} /></button>
        <div className="pf-concept-track" aria-hidden="true"><i ref={progress} /></div>
      </div>
    </div>
    <p className="pf-concept-note">A small tracker introduces the two devices. If their networks block a direct link, chunks pass through it in memory and are never stored.</p>
  </section>;
}
