"use client";

import createGlobe, { type COBEOptions } from "cobe";
import { useEffect, useRef, useState } from "react";
import { usePageVisible } from "@/lib/usePageVisible";

/**
 * VenueGlobe — a photorealistic dotted globe rendered by `cobe` v2.
 *
 * Continents, coastlines, and ocean boundaries are visible as dot
 * density (no texture files required). The venue sits under a gold
 * marker; the globe auto-spins with drag to orbit.
 *
 * Implementation notes:
 *  · cobe v2 dropped the `onRender` callback present in v1 examples.
 *    We drive rotation via our own rAF loop calling `globe.update()`.
 *  · cobe needs real pixel dimensions at init — if the container
 *    hasn't laid out yet (lazy-import + below-the-fold combo), we
 *    retry on the next frame until it has size.
 *  · A React-managed wrapper `<div>` parents the canvas so React
 *    never loses track of the element when Fast Refresh swaps modules
 *    (the "removeChild" reconciliation error). All dynamic styling
 *    that used to mutate `canvas.style` directly now flows through
 *    React state + inline styles.
 */

type Props = {
  lat: number;
  lng: number;
  /**
   * Fires when the user taps near the pin without dragging. The
   * detection lives inside this component because the wrapper
   * already handles pointer events — an external overlay button
   * fights the globe's own pointer-capture logic.
   */
  onPinTap?: () => void;
};

// Max movement (px) during a pointerdown→up to still count as a tap.
const TAP_MOVEMENT_THRESHOLD = 6;
// Radius of the "pin zone" as a fraction of the min canvas dimension.
const PIN_TAP_RADIUS_RATIO = 0.18;

export function VenueGlobe({ lat, lng, onPinTap }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const pointerDownClientX = useRef<number | null>(null);
  const phiAtPointerDown = useRef(0);
  const phiRef = useRef(0);
  // Tap-vs-drag detection refs
  const tapStartRef = useRef<{ x: number; y: number } | null>(null);
  const movementRef = useRef(0);
  const [ready, setReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  const visible = usePageVisible();
  // Mirror in a ref so the rAF loop reads the latest value without
  // needing the effect to resubscribe on every visibility flip.
  const visibleRef = useRef(visible);
  // Set by the globe effect so tab-visibility changes can restart the loop.
  const startLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    visibleRef.current = visible;
    if (visible) startLoopRef.current?.();
  }, [visible]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrapper = wrapperRef.current;
    if (!canvas || !wrapper) return;

    let globe: ReturnType<typeof createGlobe> | null = null;
    let raf = 0;
    let destroyed = false;
    let inView = false;
    let lastDraw = 0;
    let lastTick = 0;
    let lastWidth = 0;
    let lastHeight = 0;
    // While the page is being scrolled we freeze the globe on its last
    // rendered frame. The orbit resumes ~160 ms after scrolling settles, so
    // WebGL never competes with scroll compositing on the way into Venue.
    let scrolling = false;
    let scrollTimer = 0;

    // cobe expects CSS-pixel dimensions here and multiplies by
    // devicePixelRatio internally. Capping DPR keeps the fragment shader
    // cheap on phones while still looking crisp.
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const initialPhi = -((lng + 180) * Math.PI) / 180;
    phiRef.current = initialPhi;

    const marker = { location: [lat, lng] as [number, number], size: 0.11 };
    const markers = [marker];

    const measure = () => {
      const rect = wrapper.getBoundingClientRect();
      return { w: Math.round(rect.width), h: Math.round(rect.height) };
    };

    const ensureGlobe = () => {
      if (globe || destroyed) return;
      const { w, h } = measure();
      if (w < 10 || h < 10) return;
      lastWidth = w;
      lastHeight = h;
      globe = createGlobe(canvas, {
        devicePixelRatio: dpr,
        width: w,
        height: h,
        phi: phiRef.current,
        theta: lat > 0 ? 0.25 : -0.15,
        dark: 0.1,
        diffuse: 1.3,
        mapSamples: 14000,
        mapBrightness: 5.4,
        baseColor: [0.72, 0.62, 0.45],
        markerColor: [0.83, 0.66, 0.29],
        glowColor: [0.92, 0.78, 0.48],
        markers,
      });
      setReady(true);
    };

    const stopLoop = () => {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    const tick = (now: number) => {
      raf = 0;
      if (destroyed || !globe || !inView || !visibleRef.current || scrolling) return;

      // Idle spin renders at ~30 fps (plenty for a slow orbit) and jumps
      // to 60 fps while the guest is dragging the globe.
      const isDragging = pointerDownClientX.current !== null;
      const minInterval = isDragging ? 0 : 1000 / 30;
      if (minInterval > 0 && now - lastDraw < minInterval - 0.5) {
        raf = window.requestAnimationFrame(tick);
        return;
      }

      const dt = lastTick ? Math.min(0.1, (now - lastTick) / 1000) : 0;
      lastDraw = now;
      lastTick = now;
      if (!isDragging) phiRef.current += 0.21 * dt; // ~0.21 rad/s

      const t = now / 1000;
      marker.size = 0.11 + Math.sin(t * 2.2) * 0.035;
      // Only phi + markers per frame: passing width/height makes cobe
      // reassign canvas.width/height (reallocating the drawing buffer) on
      // every single update — the root cause of the scroll hitch.
      globe.update({ phi: phiRef.current, markers });
      raf = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (raf || destroyed || !globe || !inView || !visibleRef.current || scrolling) {
        return;
      }
      lastDraw = 0;
      lastTick = 0;
      raf = window.requestAnimationFrame(tick);
    };
    startLoopRef.current = startLoop;

    const onScroll = () => {
      if (destroyed) return;
      if (!scrolling) {
        scrolling = true;
        stopLoop();
      }
      if (scrollTimer) window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => {
        scrollTimer = 0;
        scrolling = false;
        if (inView && visibleRef.current) startLoop();
      }, 160);
    };
    window.addEventListener("scroll", onScroll, { passive: true });

    // Resize: update the drawing buffer only when the container size changes.
    const ro = new ResizeObserver(() => {
      if (destroyed || !globe) return;
      const { w, h } = measure();
      if (w < 10 || h < 10) return;
      if (w !== lastWidth || h !== lastHeight) {
        lastWidth = w;
        lastHeight = h;
        globe.update({ width: w, height: h });
      }
    });

    // Only animate the WebGL globe while it is on (or within ~120px of)
    // screen. Scrolling through the sections above Venue is then completely
    // free of globe GPU work.
    const activeObserver = new IntersectionObserver(
      (entries) => {
        inView = entries[0]?.isIntersecting ?? false;
        if (inView) {
          ensureGlobe();
          startLoop();
        } else {
          stopLoop();
        }
      },
      { rootMargin: "120px 0px" },
    );

    // Allow WebGL init well ahead of arrival (and during idle after load)
    // so entering the Venue section never pays a cold-start cost.
    const createObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          ensureGlobe();
          createObserver.disconnect();
        }
      },
      { rootMargin: "1200px 0px" },
    );

    ro.observe(wrapper);
    activeObserver.observe(wrapper);
    createObserver.observe(wrapper);

    // Warm up WebGL while the browser is idle (long before the guest reaches
    // Venue) so the shader compile / context creation never lands inside a
    // scroll frame. `requestIdleCallback` yields to animations; the timeout
    // guarantees it still runs on browsers that never report idle.
    type IdleWindow = Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const idleWin = window as IdleWindow;
    let idleId: number | null = null;
    let idleTimer: number | null = null;
    let idleDone = false;
    const scheduleWarmup = () => {
      if (idleDone || destroyed || globe) return;
      const run = () => {
        if (idleDone || destroyed) return;
        idleDone = true;
        if (idleWin.cancelIdleCallback && idleId !== null) {
          idleWin.cancelIdleCallback(idleId);
          idleId = null;
        }
        if (idleTimer !== null) {
          window.clearTimeout(idleTimer);
          idleTimer = null;
        }
        ensureGlobe();
      };
      if (typeof idleWin.requestIdleCallback === "function") {
        idleId = idleWin.requestIdleCallback(run, { timeout: 2500 });
      } else {
        idleTimer = window.setTimeout(run, 1200);
      }
    };
    scheduleWarmup();
    // If the intro ends before warm-up ran (e.g. the guest skipped it), the
    // envelope screen is an ideal idle beat to pay the one-time init cost.
    window.addEventListener("fa-intro-complete", scheduleWarmup);

    return () => {
      destroyed = true;
      startLoopRef.current = null;
      stopLoop();
      if (idleWin.cancelIdleCallback && idleId !== null) {
        idleWin.cancelIdleCallback(idleId);
      }
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      window.removeEventListener("fa-intro-complete", scheduleWarmup);
      window.removeEventListener("scroll", onScroll);
      if (scrollTimer) window.clearTimeout(scrollTimer);
      ro.disconnect();
      activeObserver.disconnect();
      createObserver.disconnect();
      try {
        globe?.destroy();
      } catch {
        /* cobe may have already released its context */
      }
    };
  }, [lat, lng]);

  // Pointer listeners live on the wrapper (not the canvas) so they
  // aren't affected by canvas remounts from cobe's internal state.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const onPointerDown = (e: PointerEvent) => {
      pointerDownClientX.current = e.clientX;
      phiAtPointerDown.current = phiRef.current;
      tapStartRef.current = { x: e.clientX, y: e.clientY };
      movementRef.current = 0;
      setDragging(true);
      wrapper.setPointerCapture(e.pointerId);
    };
    const onPointerUp = (e: PointerEvent) => {
      // If this was a tap (minimal movement) landing near the pin
      // zone (center of the canvas), fire the pin-tap callback.
      const tapStart = tapStartRef.current;
      if (
        onPinTap &&
        tapStart &&
        movementRef.current < TAP_MOVEMENT_THRESHOLD
      ) {
        const rect = wrapper.getBoundingClientRect();
        const localX = tapStart.x - rect.left;
        const localY = tapStart.y - rect.top;
        const dx = localX - rect.width / 2;
        const dy = localY - rect.height / 2;
        const dist = Math.hypot(dx, dy);
        const maxDist =
          Math.min(rect.width, rect.height) * PIN_TAP_RADIUS_RATIO;
        if (dist <= maxDist) onPinTap();
      }
      pointerDownClientX.current = null;
      tapStartRef.current = null;
      movementRef.current = 0;
      setDragging(false);
      if (wrapper.hasPointerCapture(e.pointerId)) {
        wrapper.releasePointerCapture(e.pointerId);
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      const tapStart = tapStartRef.current;
      if (tapStart) {
        const moved = Math.hypot(
          e.clientX - tapStart.x,
          e.clientY - tapStart.y,
        );
        if (moved > movementRef.current) movementRef.current = moved;
      }
      if (pointerDownClientX.current === null) return;
      const delta = e.clientX - pointerDownClientX.current;
      phiRef.current = phiAtPointerDown.current + delta / 200;
    };

    wrapper.addEventListener("pointerdown", onPointerDown);
    wrapper.addEventListener("pointerup", onPointerUp);
    wrapper.addEventListener("pointercancel", onPointerUp);
    wrapper.addEventListener("pointermove", onPointerMove);

    return () => {
      wrapper.removeEventListener("pointerdown", onPointerDown);
      wrapper.removeEventListener("pointerup", onPointerUp);
      wrapper.removeEventListener("pointercancel", onPointerUp);
      wrapper.removeEventListener("pointermove", onPointerMove);
    };
    // Re-subscribe if the tap handler changes so handlers always
    // close over the latest `onPinTap` reference.
  }, [onPinTap]);

  return (
    <div
      ref={wrapperRef}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        touchAction: "none",
        cursor: dragging ? "grabbing" : "grab",
      }}
      aria-label="Venue location on globe"
    >
      <canvas
        ref={canvasRef}
        style={{
          width: "100%",
          height: "100%",
          display: "block",
          opacity: ready ? 1 : 0,
          transition: "opacity 0.9s ease-out",
          contain: "layout paint size",
        }}
      />
    </div>
  );
}
