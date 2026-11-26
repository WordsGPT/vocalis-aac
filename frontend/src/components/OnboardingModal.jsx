import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Sparkles, X } from 'lucide-react';
import { STORAGE_KEY } from '../utils/onboarding';
import { useI18n } from '../i18n';
import './onboarding.css';

const SECTION_IDS = ['welcome', 'conversation', 'board', 'more'];

// A deliberately short first-run tour (10 steps): only the essentials, in priority order.
// Step ids 'board-tiles' and 'speak' are also read by CommunicationBoard to reset the practice board.
const STEP_DEFS = [
  // 1. What the app does
  { id: 'welcome', section: 'welcome', view: 'conversation', target: '.aac-tabs' },

  // 2. Conversation: the mic listens, replies appear, tap one to speak it
  { id: 'listen', section: 'conversation', view: 'conversation', target: '#conversation-hearing' },
  { id: 'replies', section: 'conversation', view: 'conversation', target: '.aac-replies .aac-reply' },
  { id: 'quick', section: 'conversation', view: 'conversation', target: '.aac-quick' },
  { id: 'write', section: 'conversation', view: 'conversation', target: '#conversation-write' },

  // 3. The pictogram board
  { id: 'board-tiles', section: 'board', view: 'board', target: '.aac-tile-grid .aac-tile', interactive: true },
  { id: 'speak', section: 'board', view: 'board', target: '.aac-speak' },

  // 4. Planners, About me, Settings (voice) and where to replay the tour.
  // Planners never fetch on open, so visiting them here makes no API calls.
  { id: 'planners', section: 'more', view: 'planner-visual', target: '#tab-planner-visual' },
  { id: 'context', section: 'more', view: 'conversation', target: '#header-context-btn' },
  { id: 'ready', section: 'more', view: 'conversation', target: '#header-settings-btn' },
];

function initialStep() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved?.status !== 'in-progress') return 0;
    if (typeof saved.stepId === 'string') {
      const byId = STEP_DEFS.findIndex(item => item.id === saved.stepId);
      if (byId >= 0) return byId;
    }
    return Number.isInteger(saved.step) ? Math.max(0, Math.min(STEP_DEFS.length - 1, saved.step)) : 0;
  } catch {
    return 0;
  }
}

function remember(status, step) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ status, step, stepId: STEP_DEFS[step]?.id }));
  } catch {
    /* The tour remains usable without storage. */
  }
}

const focusableSelector = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';
const clamp = (value, min, max) => Math.max(min, Math.min(Math.max(min, max), value));
const SPOT_PAD = 6;
const MIN_GAP = 8;
const PREF_GAP = 36;
const POINTER_MIN_GAP = 28;

function findScrollableAncestor(node) {
  for (let ancestor = node?.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor === document.body || ancestor === document.documentElement) continue;
    const style = getComputedStyle(ancestor);
    if (/(auto|scroll)/.test(style.overflowY) && ancestor.scrollHeight > ancestor.clientHeight + 2) {
      return ancestor;
    }
  }
  return null;
}

function getClippedScrollerBounds(scroller) {
  const raw = scroller.getBoundingClientRect();
  let top = Math.max(0, raw.top);
  let bottom = Math.min(window.innerHeight, raw.bottom);
  for (let anc = scroller.parentElement; anc && anc !== document.body && anc !== document.documentElement; anc = anc.parentElement) {
    if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(anc).overflowY)) {
      const b = anc.getBoundingClientRect();
      top = Math.max(top, b.top);
      bottom = Math.min(bottom, b.bottom);
    }
  }
  return { top, bottom, height: Math.max(0, bottom - top) };
}

function computeVisibleSpotlight(r, node, w, h) {
  let visibleTop = r.top;
  let visibleBottom = r.bottom;
  let visibleLeft = r.left;
  let visibleRight = r.right;
  for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor === document.body || ancestor === document.documentElement) continue;
    const style = getComputedStyle(ancestor);
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      const bounds = ancestor.getBoundingClientRect();
      visibleTop = Math.max(visibleTop, bounds.top);
      visibleBottom = Math.min(visibleBottom, bounds.bottom);
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      const bounds = ancestor.getBoundingClientRect();
      visibleLeft = Math.max(visibleLeft, bounds.left);
      visibleRight = Math.min(visibleRight, bounds.right);
    }
  }
  const top = clamp(visibleTop - SPOT_PAD, 4, h - 8);
  const left = clamp(visibleLeft - SPOT_PAD, 4, w - 8);
  const bottom = clamp(visibleBottom + SPOT_PAD, top + 4, h - 4);
  const right = clamp(visibleRight + SPOT_PAD, left + 4, w - 4);
  return { top, left, right, bottom, width: right - left, height: bottom - top };
}

function overlapArea(a, b) {
  const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ox * oy;
}

function pickBestPlacement(spot, targetRect, cw, ch, w, h) {
  const margin = w <= 360 || h <= 420 ? 8 : 12;
  const maxX = Math.max(margin, w - cw - margin);
  const maxY = Math.max(margin, h - ch - margin);

  const candidates = [
    {
      side: 'right',
      x: clamp(spot.right + PREF_GAP, Math.min(spot.right + MIN_GAP, maxX), maxX),
      y: clamp(spot.top, margin, maxY),
      gap: (x) => x - spot.right,
      bias: w >= 760 ? 12 : 4,
    },
    {
      side: 'left',
      x: clamp(spot.left - PREF_GAP - cw, margin, Math.max(margin, spot.left - MIN_GAP - cw)),
      y: clamp(spot.top, margin, maxY),
      gap: (x) => spot.left - (x + cw),
      bias: w >= 760 ? 10 : 3,
    },
    {
      side: 'below',
      x: clamp(spot.left + (spot.width - cw) / 2, margin, maxX),
      y: clamp(spot.bottom + PREF_GAP, Math.min(spot.bottom + MIN_GAP, maxY), maxY),
      gap: (_, y) => y - spot.bottom,
      bias: 9,
    },
    {
      side: 'above',
      x: clamp(spot.left + (spot.width - cw) / 2, margin, maxX),
      y: clamp(spot.top - PREF_GAP - ch, margin, Math.max(margin, spot.top - MIN_GAP - ch)),
      gap: (_, y) => spot.top - (y + ch),
      bias: 7,
    },
  ].map(cand => {
    const cardRect = { left: cand.x, top: cand.y, right: cand.x + cw, bottom: cand.y + ch, width: cw, height: ch };
    const gapDist = cand.gap(cand.x, cand.y);
    const targetOv = overlapArea(cardRect, targetRect);
    const spotOv = overlapArea(cardRect, spot);
    const fitsCleanly = targetOv === 0 && spotOv === 0 && gapDist >= MIN_GAP - 0.5;
    const distPenalty = Math.hypot(
      (cardRect.left + cardRect.right) / 2 - (spot.left + spot.right) / 2,
      (cardRect.top + cardRect.bottom) / 2 - (spot.top + spot.bottom) / 2
    ) * 0.03;
    const arrowBonus = gapDist >= POINTER_MIN_GAP ? 18 : Math.max(0, gapDist) * 0.6;
    const score = (fitsCleanly ? 100000 : 0) - targetOv * 10 - spotOv * 4 + arrowBonus + cand.bias - distPenalty;
    return { ...cand, cardRect, gapDist, fitsCleanly, score };
  });

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

function pickFacingCoord(spotMin, spotMax, cardMin, cardMax) {
  const spotSpan = spotMax - spotMin;
  const spotPad = Math.min(14, Math.max(4, spotSpan * 0.2));
  const cardPad = Math.min(24, Math.max(12, (cardMax - cardMin) * 0.15));
  const sMin = spotMin + spotPad;
  const sMax = Math.max(sMin, spotMax - spotPad);
  const cMin = cardMin + cardPad;
  const cMax = Math.max(cMin, cardMax - cardPad);
  const ovMin = Math.max(sMin, cMin);
  const ovMax = Math.min(sMax, cMax);
  if (ovMax >= ovMin) {
    return clamp((spotMin + spotMax) / 2, ovMin, ovMax);
  }
  return clamp((cardMin + cardMax) / 2, sMin, sMax);
}

function buildPointer(cardRect, spot, side, gapDist) {
  if (gapDist < POINTER_MIN_GAP) return null;
  const clearance = clamp(gapDist * 0.3, 9, 12);
  const cardPadX = Math.min(26, cardRect.width * 0.2);
  const cardPadY = Math.min(24, cardRect.height * 0.2);

  if (side === 'right') {
    const endX = spot.right + clearance;
    const endY = pickFacingCoord(spot.top, spot.bottom, cardRect.top, cardRect.bottom);
    const startX = cardRect.left - 1;
    const startY = clamp(endY, cardRect.top + cardPadY, cardRect.bottom - cardPadY);
    const dx = Math.max(8, startX - endX);
    return {
      startX,
      startY,
      endX,
      endY,
      d: `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${(startX - dx * 0.45).toFixed(1)} ${startY.toFixed(1)}, ${(endX + dx * 0.45).toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`,
    };
  }
  if (side === 'left') {
    const endX = spot.left - clearance;
    const endY = pickFacingCoord(spot.top, spot.bottom, cardRect.top, cardRect.bottom);
    const startX = cardRect.right + 1;
    const startY = clamp(endY, cardRect.top + cardPadY, cardRect.bottom - cardPadY);
    const dx = Math.max(8, endX - startX);
    return {
      startX,
      startY,
      endX,
      endY,
      d: `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${(startX + dx * 0.45).toFixed(1)} ${startY.toFixed(1)}, ${(endX - dx * 0.45).toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`,
    };
  }
  if (side === 'below') {
    const endY = spot.bottom + clearance;
    const endX = pickFacingCoord(spot.left, spot.right, cardRect.left, cardRect.right);
    const startY = cardRect.top - 1;
    const startX = clamp(endX, cardRect.left + cardPadX, cardRect.right - cardPadX);
    const dy = Math.max(8, startY - endY);
    return {
      startX,
      startY,
      endX,
      endY,
      d: `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${startX.toFixed(1)} ${(startY - dy * 0.45).toFixed(1)}, ${endX.toFixed(1)} ${(endY + dy * 0.45).toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`,
    };
  }
  const endY = spot.top - clearance;
  const endX = pickFacingCoord(spot.left, spot.right, cardRect.left, cardRect.right);
  const startY = cardRect.bottom + 1;
  const startX = clamp(endX, cardRect.left + cardPadX, cardRect.right - cardPadX);
  const dy = Math.max(8, endY - startY);
  return {
    startX,
    startY,
    endX,
    endY,
    d: `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${startX.toFixed(1)} ${(startY + dy * 0.45).toFixed(1)}, ${endX.toFixed(1)} ${(endY - dy * 0.45).toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`,
  };
}

export function OnboardingModal({ onStepChange, tts, onClose }) {
  const { t } = useI18n();
  const [step, setStep] = useState(initialStep);
  const [position, setPosition] = useState(null);
  const card = useRef(null);
  const heading = useRef(null);
  const target = useRef(null);

  const steps = useMemo(
    () => STEP_DEFS.map(def => ({
      ...def,
      title: t(`onboarding.step.${def.id}.title`),
      text: t(`onboarding.step.${def.id}.text`),
    })),
    [t]
  );

  const sectionStarts = useMemo(
    () => SECTION_IDS.map(id => ({
      id,
      label: t(`onboarding.section.${id}.label`),
      short: t(`onboarding.section.${id}.short`),
      startIndex: steps.findIndex(item => item.section === id),
    })).filter(sec => sec.startIndex >= 0),
    [steps, t]
  );

  const current = steps[step];
  const callbacks = useRef({ onClose, tts, step });
  useEffect(() => {
    callbacks.current = { onClose, tts, step };
  });

  const finish = status => {
    remember(status, step);
    tts.stop();
    onClose(status === 'completed' ? 'conversation' : undefined);
  };

  useEffect(() => {
    document.body.classList.add('tour-active');
    const originalFocus = document.activeElement;
    return () => {
      document.body.classList.remove('tour-active');
      requestAnimationFrame(() => {
        if (originalFocus?.isConnected && !originalFocus.closest('[inert]')) originalFocus.focus();
        else document.querySelector('#header-settings-btn')?.focus();
      });
    };
  }, []);

  useLayoutEffect(() => {
    onStepChange({ ...current, view: current.view || 'conversation' });
    remember('in-progress', step);
    heading.current?.focus({ preventScroll: true });
  }, [step, current, onStepChange]);

  useEffect(() => {
    let frame;
    let node;
    let observer;
    let scrollAdjusted = false;

    const findTarget = () =>
      current.target
        .split(',')
        .flatMap(selector => [...document.querySelectorAll(selector.trim())])
        .find(item => item.getClientRects().length && !item.closest('[hidden]'));

    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }

    function measure() {
      const found = findTarget();
      if (!found || !card.current) {
        frame = requestAnimationFrame(measure);
        return;
      }

      const scroller = findScrollableAncestor(found);
      if (node !== found) {
        node?.removeAttribute('data-tour-active');
        node = found;
        target.current = found;
        scrollAdjusted = false;
        node.setAttribute('data-tour-active', 'true');

        if (scroller) {
          const sb = getClippedScrollerBounds(scroller);
          const initialRect = node.getBoundingClientRect();
          const pad = Math.min(18, sb.height * 0.12);
          if (initialRect.top < sb.top + pad) {
            scroller.scrollTop += initialRect.top - (sb.top + pad);
          } else if (initialRect.bottom > sb.bottom - pad) {
            const shiftDown = initialRect.bottom - (sb.bottom - pad);
            const maxShiftWithoutClippingTop = initialRect.top - (sb.top + 8);
            scroller.scrollTop += Math.min(shiftDown, Math.max(0, maxShiftWithoutClippingTop));
          }
        } else {
          const vr = node.getBoundingClientRect();
          if (vr.top < 0 || vr.bottom > window.innerHeight) {
            node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
          }
        }

        observer?.disconnect();
        observer = new ResizeObserver(schedule);
        observer.observe(node);
        observer.observe(card.current);
      }

      const w = window.innerWidth;
      const h = window.innerHeight;
      const cw = card.current.offsetWidth;
      const ch = card.current.offsetHeight;

      let r = node.getBoundingClientRect();
      let spot = computeVisibleSpotlight(r, node, w, h);
      let best = pickBestPlacement(spot, r, cw, ch, w, h);

      if ((!best.fitsCleanly || best.gapDist < POINTER_MIN_GAP) && scroller && !scrollAdjusted) {
        scrollAdjusted = true;
        const sb = getClippedScrollerBounds(scroller);
        const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const curScroll = scroller.scrollTop;
        const margin = w <= 360 || h <= 420 ? 8 : 12;

        const deltaToTop = clamp(r.top - (sb.top + 8), -curScroll, maxScroll - curScroll);
        const bottomIfTop = r.bottom - deltaToTop + SPOT_PAD;
        const freeBelow = h - margin - bottomIfTop;

        const deltaToBottom = clamp(r.bottom - (sb.bottom - 8), -curScroll, maxScroll - curScroll);
        const topIfBottom = r.top - deltaToBottom - SPOT_PAD;
        const freeAbove = topIfBottom - margin;

        const chosenDelta =
          freeBelow >= ch + MIN_GAP || freeBelow >= freeAbove ? deltaToTop : deltaToBottom;

        if (Math.abs(chosenDelta) > 1) {
          scroller.scrollTop = curScroll + chosenDelta;
          r = node.getBoundingClientRect();
          spot = computeVisibleSpotlight(r, node, w, h);
          best = pickBestPlacement(spot, r, cw, ch, w, h);
        }
      }

      const pointer = best.fitsCleanly ? buildPointer(best.cardRect, spot, best.side, best.gapDist) : null;
      setPosition({
        x: best.x,
        y: best.y,
        side: best.side,
        rect: spot,
        pointer,
      });
    }

    schedule();
    const root = document.querySelector('.vocalis-redesign') || document.body;
    const mutation = new MutationObserver(schedule);
    mutation.observe(root, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    window.visualViewport?.addEventListener('resize', schedule);

    const key = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        remember('skipped', callbacks.current.step);
        callbacks.current.tts.stop();
        callbacks.current.onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const inputs =
        current.interactive && node
          ? [node, ...node.querySelectorAll(focusableSelector)].filter(
              item => item.matches(focusableSelector) && !item.matches(':disabled') && item.getClientRects().length
            )
          : [];
      const buttons = [...card.current.querySelectorAll(focusableSelector)].filter(
        item => item.getClientRects().length
      );
      const nodes = [...inputs, ...buttons];
      if (!nodes.length) return;
      const index = nodes.indexOf(document.activeElement);
      const next =
        index < 0
          ? event.shiftKey
            ? nodes.length - 1
            : 0
          : (index + (event.shiftKey ? -1 : 1) + nodes.length) % nodes.length;
      event.preventDefault();
      nodes[next]?.focus();
    };

    const block = event => {
      if (card.current?.contains(event.target)) return;
      if (current.interactive && node?.contains(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    document.addEventListener('keydown', key, true);
    document.addEventListener('click', block, true);
    document.addEventListener('pointerdown', block, true);

    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      mutation.disconnect();
      node?.removeAttribute('data-tour-active');
      target.current = null;
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      window.visualViewport?.removeEventListener('resize', schedule);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('click', block, true);
      document.removeEventListener('pointerdown', block, true);
    };
  }, [current]);

  function go(next) {
    tts.stop();
    setStep(clamp(next, 0, steps.length - 1));
  }

  const currentSectionIdx = sectionStarts.findIndex(sec => sec.id === current.section);
  const currentSection = sectionStarts[currentSectionIdx] || sectionStarts[0];
  const nextSection = sectionStarts[currentSectionIdx + 1] || null;
  const canSkipSection = Boolean(nextSection && nextSection.startIndex > step + 1);
  const progressPct = Math.round(((step + 1) / steps.length) * 100);
  const rect = position?.rect;
  const pointer = position?.pointer;

  return (
    <div className="onboarding-tour">
      {rect && (
        <div
          className="onboarding-spotlight"
          aria-hidden="true"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
        />
      )}
      {pointer && (
        <svg className="onboarding-pointer" aria-hidden="true">
          <defs>
            <marker
              id="tour-arrow"
              markerUnits="userSpaceOnUse"
              viewBox="0 0 12 12"
              refX="10"
              refY="6"
              markerWidth="11"
              markerHeight="11"
              orient="auto"
            >
              <path d="M 1 1.5 L 10.5 6 L 1 10.5 L 3.2 6 Z" fill="#5146bd" />
            </marker>
          </defs>
          <path className="onboarding-pointer-halo" d={pointer.d} />
          <path className="onboarding-pointer-line" markerEnd="url(#tour-arrow)" d={pointer.d} />
          <circle className="onboarding-pointer-origin" cx={pointer.startX} cy={pointer.startY} r="3.5" />
        </svg>
      )}
      <section
        ref={card}
        className="onboarding-dialog"
        role="dialog"
        /* Modal on explanation steps; on "try it" steps the highlighted real control stays reachable
           (it is part of the Tab cycle), so it must not be hidden from assistive technology. */
        aria-modal={current.interactive ? 'false' : 'true'}
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-description"
        data-settings={Boolean(current.settings)}
        data-step={current.id}
        data-section={current.section}
        data-side={position?.side || 'below'}
        data-target={current.target}
        style={
          position
            ? { left: position.x, top: position.y }
            : { left: 16, top: 16, opacity: 0 }
        }
      >
        <header className="onboarding-header">
          <div className="onboarding-meta">
            <span className="onboarding-chapter-badge">{currentSection?.label}</span>
            <span className="onboarding-counter">
              {t('onboarding.stepCounter', { current: step + 1, total: steps.length })}
            </span>
          </div>
          <button
            type="button"
            className="onboarding-close"
            onClick={() => finish('skipped')}
            aria-label={t('onboarding.closeAria')}
            title={t('onboarding.closeTitle')}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="onboarding-progress" aria-hidden="true">
          <div className="onboarding-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>

        <nav className="onboarding-sections" aria-label={t('onboarding.chaptersAria')}>
          {sectionStarts.map((sec, idx) => {
            const isActive = sec.id === current.section;
            const isPast = idx < currentSectionIdx;
            return (
              <button
                key={sec.id}
                type="button"
                className={`onboarding-section-pill${isActive ? ' is-active' : ''}${isPast ? ' is-past' : ''}`}
                aria-current={isActive ? 'step' : undefined}
                onClick={() => go(sec.startIndex)}
              >
                {sec.short}
              </button>
            );
          })}
        </nav>

        <h2 ref={heading} id="onboarding-title" tabIndex={-1}>
          {current.title}
        </h2>
        <p id="onboarding-description" className="onboarding-body">
          {current.text}
        </p>
        {current.interactive && (
          <p className="onboarding-hint">
            <Sparkles size={13} aria-hidden="true" />
            <span>{t('onboarding.interactiveHint')}</span>
          </p>
        )}

        <footer className="onboarding-footer">
          <div className="onboarding-secondary-actions">
            <button type="button" onClick={() => finish('skipped')} className="onboarding-skip">
              {t('onboarding.notNow')}
            </button>
            {canSkipSection && (
              <button
                type="button"
                onClick={() => go(nextSection.startIndex)}
                className="onboarding-skip-section"
                title={t('onboarding.goToSection', { label: nextSection.label })}
              >
                {t('onboarding.skipSection')}
              </button>
            )}
          </div>
          <div className="onboarding-nav-actions">
            <button
              type="button"
              className="onboarding-prev"
              disabled={step === 0}
              onClick={() => go(step - 1)}
              aria-label={t('onboarding.prevStepAria')}
            >
              <ArrowLeft size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="onboarding-primary"
              onClick={() => (step === steps.length - 1 ? finish('completed') : go(step + 1))}
            >
              <span>{step === steps.length - 1 ? t('onboarding.finish') : t('onboarding.next')}</span>
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
