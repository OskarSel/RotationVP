/**
 * animation.js
 * ---------------------------------------------------------------------------
 * Renders a simple top-down half-court diagram (SVG) driven by a lesson's
 * `animation` scene data, wires the existing Play button to animate the
 * relevant player dot(s) and ball along their path, and offers an optional
 * spoken narration of the caption via the browser's built-in speech
 * synthesis (no external service, no API key — quality depends on the
 * voices installed on the visitor's device/browser).
 *
 * A lesson with no `animation` data is left untouched — lessons.js keeps
 * showing the original static placeholder in that case.
 *
 * Motion design, in order of what a viewer actually notices:
 *  - The court draws itself in (stroke reveal) the moment the panel enters
 *    view, so the diagram feels "constructed" rather than just appearing.
 *  - Active player dots breathe with a soft glow before Play is pressed,
 *    pulling the eye toward what's about to move.
 *  - On Play, each mover takes a tiny pull-back "wind-up" before launching
 *    into its real path (an overshoot-and-settle ease), and its guide line
 *    draws itself in at the same time — the arrow isn't just present, it's
 *    drawn by the motion.
 *  - The ball actually arcs (a real lift-and-fall per leg, driven frame by
 *    frame rather than a flat CSS slide) with a little size-pop at the top
 *    of the arc and a lazy tumble, the way a real pass looks from above.
 *  - Every arrival — a player reaching its spot, the ball touching a
 *    waypoint — gets a brief impact ring, biggest on the final contact.
 */

/** Base top-down positions for the six rotation zones (percent of the
 *  court viewBox, net at y=0, end line at y=100). */
const COURT_ZONES = {
  4: { x: 18, y: 24 },
  3: { x: 50, y: 24 },
  2: { x: 82, y: 24 },
  5: { x: 18, y: 76 },
  6: { x: 50, y: 76 },
  1: { x: 82, y: 76 },
};

const DOT_WINDUP_MS = 130;
const DOT_LEG_MS = 1650;
const BALL_LEG_MS = 1150;
const BALL_LEG_GAP_MS = 220;
const JUMP_PEAK_FRACTION = 0.82; // how far into a mover's travel its jump peaks — late, like a real approach-and-jump

/** Slow-fast-slow, symmetric — so the ball's arc apex (which peaks at
 *  eased === 0.5) lands at the temporal midpoint of the leg, the way a
 *  real thrown object's highest point is at the middle of its flight
 *  time, not near the start. */
function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** True if the browser can speak text out loud. */
function canNarrate() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function speak(text) {
  if (!canNarrate()) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 0.95;
  window.speechSynthesis.speak(utterance);
}

/** Spawns a short-lived expanding ring at (x, y) in the SVG's own
 *  coordinate space, then removes itself. Used for every arrival — a
 *  player reaching its spot, the ball touching a waypoint. */
function spawnImpactRing(svg, x, y, { size = 'md', color = 'gold' } = {}) {
  if (prefersReducedMotion()) return;
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  ring.setAttribute('cx', x);
  ring.setAttribute('cy', y);
  ring.setAttribute('r', size === 'lg' ? 4 : 2.6);
  ring.setAttribute('class', `court-impact court-impact--${size} court-impact--${color}`);
  ring.style.transformOrigin = `${x}px ${y}px`;
  svg.appendChild(ring);
  ring.addEventListener('animationend', () => ring.remove(), { once: true });
  setTimeout(() => ring.remove(), 900); // safety net if animationend never fires
}

/** Spawns a tiny fading "ghost" at (x, y) — called repeatedly (throttled)
 *  while the ball travels, so it leaves a brief comet-like trail instead
 *  of moving as a bare dot. */
function spawnBallTrail(svg, x, y) {
  if (prefersReducedMotion()) return;
  const ghost = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  ghost.setAttribute('cx', x);
  ghost.setAttribute('cy', y);
  ghost.setAttribute('r', 2.3);
  ghost.setAttribute('class', 'court-ball-trail');
  ghost.style.transformOrigin = `${x}px ${y}px`;
  svg.appendChild(ghost);
  ghost.addEventListener('animationend', () => ghost.remove(), { once: true });
  setTimeout(() => ghost.remove(), 700);
}

/** One-shot: draws the static court lines in the moment the panel first
 *  enters view (or immediately, if it's already on screen). */
function initCourtEntrance(svg) {
  if (prefersReducedMotion()) {
    svg.classList.add('court-svg--drawn');
    return;
  }
  if (!('IntersectionObserver' in window)) {
    svg.classList.add('court-svg--drawn');
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      svg.classList.add('court-svg--drawn');
      observer.disconnect();
    });
  }, { threshold: 0.2 });
  observer.observe(svg);
}

/** Renders lesson.animation into #media-stage / #media-controls, and the
 *  caption into #animation-caption. Does nothing if the lesson has no
 *  animation scene (the static placeholder markup is left as-is). */
function renderCourtAnimation(lesson) {
  const scene = lesson.animation;
  if (!scene) return;

  const stage = document.getElementById('media-stage');
  const controls = document.getElementById('media-controls');
  const caption = document.getElementById('animation-caption');
  if (!stage || !controls) return;

  if (caption) caption.textContent = scene.caption;

  // A real reference photo (this chapter's rotation diagrams) — shown as-is
  // instead of an SVG court. No motion, no Play controls, just the image.
  if (scene.image) {
    stage.innerHTML = `<img class="court-photo" src="${scene.image}" alt="${scene.imageAlt || scene.caption || ''}">`;
    controls.style.display = 'none';
    return;
  }

  const active = scene.activeZones || [];
  const motions = scene.motions || {};
  const labels = scene.labels || {};

  // Opponent markers (e.g. a block forming above the net while our own
  // team is shown below it) — static placements in the extended negative-y
  // region, styled muted so they read as "the other team" rather than
  // competing with our own gold active dots. Opt-in per scene: lessons
  // that don't need the opposing side get the usual compact viewBox.
  const opponents = Array.isArray(scene.opponents) ? scene.opponents : [];
  const hasOpponents = opponents.length > 0;
  const vbTop = hasOpponents ? -42 : -14;
  const vbHeight = hasOpponents ? 142 : 114;

  // A static reference formation (this chapter's rotation diagrams): exact
  // hand-placed positions copied from the source diagram, rather than the
  // fixed six-zone grid every other animation uses. No motion, no ball —
  // just where everyone stands.
  const customLayout = scene.customLayout || null;

  let guides = '';
  let dots = '';

  if (customLayout) {
    customLayout.forEach((p, i) => {
      dots += `
        <g class="court-dot court-dot--active court-dot--static" data-zone="custom-${i}">
          <ellipse class="court-dot__shadow" cx="${p.x}" cy="${(p.y + 1.8).toFixed(2)}" rx="6.7" ry="2.6"/>
          <circle cx="${p.x}" cy="${p.y}" r="8.2"/>
          <text x="${p.x}" y="${p.y}" dy="0.35em">${p.label}</text>
        </g>`;
    });
    // Static reference formations draw their own arrows directly (no
    // reveal animation, no Play interaction) — fully visible the moment
    // the diagram renders, matching a printed coaching diagram.
    (scene.customArrows || []).forEach((a) => {
      const dash = a.dashed ? ' stroke-dasharray="2 2"' : '';
      guides += `<line class="court-guide court-guide--static" x1="${a.x1}" y1="${a.y1}" x2="${a.x2}" y2="${a.y2}" marker-end="url(#court-arrowhead)"${dash}/>`;
    });
  } else {
    Object.keys(COURT_ZONES).forEach((zoneKey) => {
      const zone = Number(zoneKey);
      const pos = COURT_ZONES[zone];
      const isActive = active.includes(zone);
      const motion = motions[zone];
      const label = labels[zone] || String(zone);

      if (isActive && motion) {
        const len = Math.hypot(motion.dx, motion.dy) || 1;
        guides += `<line class="court-guide" data-zone-guide="${zone}"
            x1="${pos.x}" y1="${pos.y}" x2="${pos.x + motion.dx}" y2="${pos.y + motion.dy}"
            marker-end="url(#court-arrowhead)" stroke-dasharray="${len}" stroke-dashoffset="${len}"/>`;
      }

      const r = isActive ? 8.2 : 4.5;
      dots += `
        <g class="court-dot${isActive ? ' court-dot--active' : ''}" data-zone="${zone}"
           style="transform: translate(0px,0px);" data-dx="${motion ? motion.dx : 0}" data-dy="${motion ? motion.dy : 0}"
           data-jump="${motion && motion.jump ? '1' : ''}">
          <ellipse class="court-dot__shadow" cx="${pos.x}" cy="${(pos.y + r * 0.22).toFixed(2)}" rx="${(r * 0.82).toFixed(2)}" ry="${(r * 0.32).toFixed(2)}"/>
          <circle cx="${pos.x}" cy="${pos.y}" r="${r}"/>
          <text x="${pos.x}" y="${pos.y}" dy="0.35em">${label}</text>
        </g>`;
    });
  }

  // Opponent dots: not movers (no dx/dy), but can still jump in place —
  // e.g. a blocker rising to meet an attack timed from our own side.
  let opponentDots = '';
  opponents.forEach((o, i) => {
    opponentDots += `
      <g class="court-dot court-dot--opponent" data-opponent="${i}" data-jump="${o.jump ? '1' : ''}">
        <ellipse class="court-dot__shadow" cx="${o.x}" cy="${(o.y + 1.6).toFixed(2)}" rx="6.1" ry="2.4"/>
        <circle cx="${o.x}" cy="${o.y}" r="7.4"/>
        <text x="${o.x}" y="${o.y}" dy="0.35em">${o.label || ''}</text>
      </g>`;
  });

  // Ball path: an array of 2+ waypoints, e.g. pass -> set -> attack away.
  // Rendered as one guide segment per leg (each draws in as the ball
  // actually travels it) rather than one static polyline for the whole
  // route.
  let ballGuides = '';
  let ballDot = '';
  const ballPath = scene.ball && scene.ball.path;
  if (ballPath && ballPath.length > 1) {
    for (let i = 1; i < ballPath.length; i++) {
      const from = ballPath[i - 1];
      const to = ballPath[i];
      const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      ballGuides += `<line class="court-guide court-guide--ball" data-ball-leg="${i - 1}"
          x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}"
          marker-end="url(#court-arrowhead)" stroke-dasharray="${len}" stroke-dashoffset="${len}"/>`;
    }
    const start = ballPath[0];
    ballDot = `
      <g class="court-ball" data-path='${JSON.stringify(ballPath)}' style="transform: translate(${start.x}px, ${start.y}px);">
        <g class="court-ball__spin">
          <circle r="2.6"/>
          <path class="court-ball__seam" d="M-2.2,-0.5 Q0,-2.3 2.2,-0.5"/>
          <path class="court-ball__seam" d="M-2.2,0.6 Q0,2.3 2.2,0.6"/>
          <path class="court-ball__seam" d="M-2.3,0.05 Q0,0.05 2.3,0.05"/>
        </g>
      </g>`;
  }

  stage.innerHTML = `
    <svg class="court-svg" viewBox="0 ${vbTop} 100 ${vbHeight}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Top-down diagram of a volleyball court half showing player positions${hasOpponents ? ', with opposing blockers at the net' : ''}">
      <defs>
        <marker id="court-arrowhead" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 Z"/>
        </marker>
        <radialGradient id="court-floor-glow" cx="50%" cy="0%" r="95%">
          <stop offset="0%" stop-color="rgba(232,163,61,0.12)"/>
          <stop offset="45%" stop-color="rgba(255,255,255,0.025)"/>
          <stop offset="100%" stop-color="rgba(0,0,0,0)"/>
        </radialGradient>
        <radialGradient id="dot-grad-gold" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stop-color="#FBD9A0"/>
          <stop offset="55%" stop-color="#E8A33D"/>
          <stop offset="100%" stop-color="#B9791E"/>
        </radialGradient>
        <radialGradient id="dot-grad-neutral" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stop-color="rgba(239,238,234,0.38)"/>
          <stop offset="100%" stop-color="rgba(239,238,234,0.12)"/>
        </radialGradient>
        <radialGradient id="dot-grad-opponent" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stop-color="rgba(239,238,234,0.42)"/>
          <stop offset="100%" stop-color="rgba(239,238,234,0.16)"/>
        </radialGradient>
        <radialGradient id="ball-grad" cx="32%" cy="28%" r="80%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="70%" stop-color="#eef0f2"/>
          <stop offset="100%" stop-color="#c7cbd1"/>
        </radialGradient>
      </defs>
      <rect class="court-floor" x="4" y="2" width="92" height="96" rx="2" fill="url(#court-floor-glow)"/>
      <line class="court-antenna" x1="4" y1="2" x2="4" y2="-9"/>
      <line class="court-antenna" x1="96" y1="2" x2="96" y2="-9"/>
      <rect class="court-outline" x="4" y="2" width="92" height="96" rx="2" pathLength="376" stroke-dasharray="376" stroke-dashoffset="376"/>
      <line class="court-net" x1="4" y1="2" x2="96" y2="2" pathLength="92" stroke-dasharray="92" stroke-dashoffset="92"/>
      <line class="court-attack-line" x1="4" y1="36" x2="96" y2="36"/>
      ${guides}
      ${ballGuides}
      ${opponentDots}
      ${dots}
      ${ballDot}
    </svg>
  `;

  const svg = stage.querySelector('.court-svg');
  initCourtEntrance(svg);

  if (customLayout) {
    // A static reference formation has nothing to play — the controls
    // bar (play button, narration toggle) doesn't apply here. Inline
    // style, since .media-controls' own display:flex (an author rule)
    // otherwise beats the `hidden` attribute (a user-agent-level rule).
    controls.style.display = 'none';
    return;
  }

  const playBtn = controls.querySelector('.media-controls__play');
  const scrub = controls.querySelector('.media-controls__scrub');
  const time = controls.querySelector('.media-controls__time');
  if (scrub) scrub.hidden = true;
  if (time) time.hidden = true;

  if (playBtn) {
    playBtn.setAttribute('aria-label', 'Play animation');
  }

  // Voice narration toggle — only offered when the browser can speak.
  let voiceToggle = controls.querySelector('.media-controls__voice');
  if (!voiceToggle && canNarrate()) {
    voiceToggle = document.createElement('label');
    voiceToggle.className = 'media-controls__voice';
    voiceToggle.innerHTML = `<input type="checkbox" id="voice-toggle"> Voice narration`;
    controls.appendChild(voiceToggle);
  }
  const voiceCheckbox = voiceToggle ? voiceToggle.querySelector('input') : null;

  let ballRafId = null;

  /** Steps the ball <circle> through its waypoint path one leg at a time,
   *  driving every frame by hand so each leg can arc (lift + fall) and
   *  pop slightly at the apex instead of sliding flat. */
  function animateBall(ballEl, guideLines) {
    const path = JSON.parse(ballEl.dataset.path);
    const spinEl = ballEl.querySelector('.court-ball__spin');
    const svg = ballEl.ownerSVGElement;
    const reduced = prefersReducedMotion();
    let legIndex = 0;

    function setPos(x, y) {
      ballEl.style.transform = `translate(${x}px, ${y}px)`;
    }

    /** The final leg's arrival gets a second, slightly delayed ring on top
     *  of the usual one — a "double thump" that reads as a harder contact
     *  (a spike meeting the floor or the block) rather than a soft tap. */
    function landingImpact(x, y, isFinalLeg) {
      spawnImpactRing(svg, x, y, { size: isFinalLeg ? 'lg' : 'sm', color: isFinalLeg ? 'gold' : 'white' });
      if (isFinalLeg) {
        setTimeout(() => spawnImpactRing(svg, x, y, { size: 'md', color: 'gold' }), 110);
      }
    }

    function runLeg() {
      if (legIndex >= path.length - 1) return;
      const from = path[legIndex];
      const to = path[legIndex + 1];
      const guide = guideLines[legIndex];
      const dist = Math.hypot(to.x - from.x, to.y - from.y);
      const lift = Math.min(14, dist * 0.35);
      const isFinalLeg = legIndex === path.length - 2;
      legIndex += 1;

      if (reduced) {
        setPos(to.x, to.y);
        if (guide) guide.style.strokeDashoffset = '0';
        landingImpact(to.x, to.y, isFinalLeg);
        setTimeout(runLeg, 60);
        return;
      }

      const guideLen = guide ? Number(guide.getAttribute('stroke-dasharray')) || dist : 0;
      let lastTrailAt = 0;

      const startTime = performance.now();
      function frame(now) {
        const t = Math.min(1, (now - startTime) / BALL_LEG_MS);
        const eased = easeInOutCubic(t);
        const x = from.x + (to.x - from.x) * eased;
        const y = from.y + (to.y - from.y) * eased;
        const arc = Math.sin(Math.PI * eased); // 0 -> 1 -> 0 across the leg
        const scale = 1 + arc * 0.28;
        const spin = eased * 220;
        const liftedY = y - arc * lift;
        setPos(x, liftedY);
        if (spinEl) spinEl.style.transform = `rotate(${spin}deg) scale(${scale})`;
        // The guide line's reveal tracks the ball's own eased progress
        // frame-for-frame, so the arrow is always drawn exactly as far as
        // the ball has actually traveled — never ahead, never behind.
        if (guide) guide.style.strokeDashoffset = String(guideLen * (1 - eased));
        if (now - lastTrailAt > 55) {
          lastTrailAt = now;
          spawnBallTrail(svg, x, liftedY);
        }
        if (t < 1) {
          ballRafId = requestAnimationFrame(frame);
        } else {
          setPos(to.x, to.y);
          if (spinEl) spinEl.style.transform = '';
          landingImpact(to.x, to.y, isFinalLeg);
          setTimeout(runLeg, BALL_LEG_GAP_MS);
        }
      }
      ballRafId = requestAnimationFrame(frame);
    }

    runLeg();
  }

  let played = false;
  if (playBtn) {
    playBtn.addEventListener('click', () => {
      const dotMovers = stage.querySelectorAll('.court-dot');
      const ballEl = stage.querySelector('.court-ball');
      const dotGuides = stage.querySelectorAll('.court-guide:not(.court-guide--ball)');
      const ballGuideLines = stage.querySelectorAll('.court-guide--ball');

      if (ballRafId) {
        cancelAnimationFrame(ballRafId);
        ballRafId = null;
      }

      if (played) {
        // Reset instantly (no transition), then replay on the next frame.
        dotMovers.forEach((el) => {
          el.style.transition = 'none';
          el.style.transform = 'translate(0px,0px)';
        });
        dotGuides.forEach((g) => { g.style.transition = 'none'; g.style.strokeDashoffset = g.getAttribute('stroke-dasharray'); });
        ballGuideLines.forEach((g) => { g.style.transition = 'none'; g.style.strokeDashoffset = g.getAttribute('stroke-dasharray'); });
        if (ballEl) {
          const path = JSON.parse(ballEl.dataset.path);
          ballEl.style.transform = `translate(${path[0].x}px, ${path[0].y}px)`;
          const spinEl = ballEl.querySelector('.court-ball__spin');
          if (spinEl) spinEl.style.transform = '';
        }
        stage.querySelectorAll('.court-impact, .court-ball-trail').forEach((el) => el.remove());
        stage.querySelectorAll('.court-dot[data-jump="1"] circle').forEach((c) => { c.style.animation = 'none'; });
        // Force reflow so the reset actually applies before re-animating.
        // eslint-disable-next-line no-unused-expressions
        stage.offsetHeight;
        dotMovers.forEach((el) => { el.style.transition = ''; });
        dotGuides.forEach((g) => { g.style.transition = ''; });
        ballGuideLines.forEach((g) => { g.style.transition = ''; });
        stage.querySelectorAll('.court-dot[data-jump="1"] circle').forEach((c) => { c.style.animation = ''; });
      }

      const reduced = prefersReducedMotion();

      /** Pops any dot flagged data-jump="1" — a quick radius pulse on its
       *  circle (never its transform, which movers already use for travel)
       *  timed to peak late, like a real approach-and-jump, with a small
       *  impact ring at the peak for the "contact" moment. Movers jump
       *  during their launch leg; stationary opponents (e.g. blockers)
       *  jump in place as soon as Play is pressed. */
      function launchJumps() {
        if (reduced) return;
        stage.querySelectorAll('.court-dot[data-jump="1"]').forEach((el) => {
          const isOpponent = el.classList.contains('court-dot--opponent');
          const circle = el.querySelector('circle');
          if (!circle) return;
          let ringX = Number(circle.getAttribute('cx'));
          let ringY = Number(circle.getAttribute('cy'));
          if (!isOpponent) {
            ringX += Number(el.dataset.dx) || 0;
            ringY += Number(el.dataset.dy) || 0;
          }
          setTimeout(() => {
            circle.style.animation = `courtDotJump ${DOT_LEG_MS}ms ease-out`;
            circle.addEventListener('animationend', () => { circle.style.animation = ''; }, { once: true });
            setTimeout(() => {
              spawnImpactRing(stage.querySelector('.court-svg'), ringX, ringY, { size: 'sm', color: 'white' });
            }, DOT_LEG_MS * JUMP_PEAK_FRACTION);
          }, isOpponent ? 0 : DOT_WINDUP_MS);
        });
      }

      function launchDots() {
        dotMovers.forEach((el) => {
          const dx = Number(el.dataset.dx) || 0;
          const dy = Number(el.dataset.dy) || 0;
          if (dx === 0 && dy === 0) return;

          const guide = stage.querySelector(`.court-guide[data-zone-guide="${el.dataset.zone}"]`);

          if (reduced) {
            el.style.transform = `translate(${dx}px, ${dy}px)`;
            if (guide) guide.style.strokeDashoffset = '0';
            return;
          }

          // Tiny pull-back "wind-up" opposite the travel direction, then
          // the real launch with an overshoot-and-settle ease. The guide
          // line starts drawing at the exact same moment as the launch
          // (not the wind-up) so the arrow and the mover stay in step.
          el.style.transition = `transform ${DOT_WINDUP_MS}ms var(--ease)`;
          el.style.transform = `translate(${(-dx * 0.05).toFixed(2)}px, ${(-dy * 0.05).toFixed(2)}px)`;

          const onArrive = () => {
            el.removeEventListener('transitionend', onArrive);
            const zone = COURT_ZONES[Number(el.dataset.zone)];
            spawnImpactRing(stage.querySelector('.court-svg'), zone.x + dx, zone.y + dy, { size: 'md', color: 'gold' });
          };

          setTimeout(() => {
            el.style.transition = `transform ${DOT_LEG_MS}ms var(--ease-out-back)`;
            el.style.transform = `translate(${dx}px, ${dy}px)`;
            if (guide) {
              guide.style.transition = `stroke-dashoffset ${DOT_LEG_MS}ms var(--ease)`;
              guide.style.strokeDashoffset = '0';
            }
            el.addEventListener('transitionend', onArrive, { once: true });
          }, DOT_WINDUP_MS);
        });
      }

      if (voiceCheckbox && voiceCheckbox.checked) {
        // Kick off narration a beat ahead of the visual motion — speech
        // synthesis has its own startup latency, so this keeps the two
        // feeling roughly in sync instead of the voice trailing behind.
        speak(scene.caption);
        setTimeout(() => {
          requestAnimationFrame(() => {
            launchDots();
            launchJumps();
            if (ballEl) animateBall(ballEl, [...ballGuideLines]);
          });
        }, 220);
      } else {
        requestAnimationFrame(() => {
          launchDots();
          launchJumps();
          if (ballEl) animateBall(ballEl, [...ballGuideLines]);
        });
      }

      if (!played) {
        stage.classList.add('is-played');
      }
      if (!played && playBtn) {
        playBtn.setAttribute('aria-label', 'Replay animation');
        playBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" width="16" height="16" aria-hidden="true"><path d="M4 12a8 8 0 0 1 13.66-5.66M20 12a8 8 0 0 1-13.66 5.66" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M17 3v4.5h-4.5M7 21v-4.5h4.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      }
      played = true;
    });
  }
}
