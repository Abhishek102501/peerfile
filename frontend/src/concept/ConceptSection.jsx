import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import poster from './poster.webp';
import './concept.css';

const Animation = lazy(() => import('./PeerFileConceptAnimation.jsx')); // fetched only when the section is near

export default function ConceptSection() {
  const root = useRef(null);
  const [near, setNear] = useState(false), [shown, setShown] = useState(false), [ready, setReady] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  useEffect(() => {
    const load = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); load.disconnect(); } }, { rootMargin: '500px' });
    const enter = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); enter.disconnect(); } }, { threshold: .2 });
    load.observe(root.current); enter.observe(root.current);
    return () => { load.disconnect(); enter.disconnect(); };
  }, []);
  return <section ref={root} className={'pf-concept' + (shown ? ' is-shown' : '')} aria-labelledby="pf-concept-title">
    <h2 id="pf-concept-title">File Sharing, Reimagined.</h2>
    <p className="pf-concept-sub">See how PeerFile moves files directly between devices.</p>
    <div className="pf-concept-frame">
      <div className="pf-concept-stage">
        <img src={poster} alt="" loading="lazy" decoding="async" width="1280" height="720" />
        {near && <Suspense fallback={null}><div className={'pf-concept-film' + (ready ? ' is-ready' : '')}>
          <Animation onReady={onReady} />
        </div></Suspense>}
      </div>
    </div>
    <p className="pf-concept-note">A small tracker introduces the two devices. If their networks block a direct link, chunks pass through it in memory and are never stored.</p>
  </section>;
}
