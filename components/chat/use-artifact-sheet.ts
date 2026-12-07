"use client";

import * as React from "react";
import { SHEET_MIN, SHEET_SNAPS, snapFraction } from "@/lib/panels";
import { useLayoutStore } from "@/lib/store/layout-store";
import { clamp } from "@/lib/utils";

/**
 * The artifact panel as a bottom sheet on narrow screens: drag or arrow keys
 * to resize, snapping to `SHEET_SNAPS`, and a fling below the lowest stop
 * closes it. The chosen height persists in the layout store.
 */
export function useArtifactSheet({
  panelId,
  onClose,
}: {
  /** The panel the grabber resizes, for `aria-controls`. */
  panelId: string;
  onClose: () => void;
}) {
  const chatSheetFraction = useLayoutStore((s) => s.chatSheetFraction);
  const setChatSheetFraction = useLayoutStore((s) => s.setChatSheetFraction);

  // Mobile sheet: raw pointer events rather than framer's `drag`, which
  // translates the element. We need the box to *grow*, otherwise the artifact
  // just slides off the bottom of the screen instead of revealing more of
  // itself. Enter/exit stays with framer.
  const sheetRef = React.useRef<HTMLDivElement>(null);
  const sheetDrag = React.useRef<{
    startY: number;
    startPx: number;
    fraction: number;
    velocity: number;
    lastY: number;
    lastT: number;
  } | null>(null);

  const sheetGrabberProps: React.HTMLAttributes<HTMLDivElement> & { tabIndex: number } = {
    role: "separator",
    tabIndex: 0,
    "aria-orientation": "horizontal",
    "aria-label": "Resize artifact sheet",
    "aria-controls": panelId,
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      sheetDrag.current = {
        startY: e.clientY,
        startPx: sheetRef.current?.offsetHeight ?? 0,
        fraction: chatSheetFraction,
        velocity: 0,
        lastY: e.clientY,
        lastT: performance.now(),
      };
      document.body.classList.add("atlas-resizing-y");
      document.body.setAttribute("data-atlas-resizing", "");
    },
    onPointerMove: (e) => {
      const d = sheetDrag.current;
      if (!d) return;
      const vh = window.innerHeight;
      // Dragging up (negative delta) makes the sheet taller.
      const px = clamp(d.startPx - (e.clientY - d.startY), vh * 0.2, vh * 0.92);
      const now = performance.now();
      d.velocity = ((e.clientY - d.lastY) / Math.max(1, now - d.lastT)) * 1000;
      d.lastY = e.clientY;
      d.lastT = now;
      d.fraction = px / vh;
      if (sheetRef.current) sheetRef.current.style.height = `${Math.round(px)}px`;
    },
    onPointerUp: () => {
      const d = sheetDrag.current;
      sheetDrag.current = null;
      document.body.classList.remove("atlas-resizing-y");
      document.body.removeAttribute("data-atlas-resizing");
      if (!d) return;

      // Flung down from the lowest stop, or dragged under it: close instead of
      // leaving a sliver of sheet on screen.
      if (d.fraction < SHEET_MIN || (d.velocity > 500 && d.fraction <= SHEET_SNAPS[0])) {
        onClose();
        return;
      }
      const snapped = snapFraction(d.fraction, SHEET_SNAPS, d.velocity);
      // Write the target before the state lands so the CSS transition animates
      // from where the finger left off rather than jumping a frame first.
      if (sheetRef.current) {
        sheetRef.current.style.height = `${(snapped * 100).toFixed(2)}dvh`;
      }
      setChatSheetFraction(snapped);
    },
    onKeyDown: (e) => {
      const idx = SHEET_SNAPS.indexOf(snapFraction(chatSheetFraction, SHEET_SNAPS, 0));
      const next =
        e.key === "ArrowUp" ? idx + 1 : e.key === "ArrowDown" ? idx - 1 : null;
      if (next === null) return;
      e.preventDefault();
      if (next < 0) {
        onClose();
        return;
      }
      setChatSheetFraction(SHEET_SNAPS[Math.min(next, SHEET_SNAPS.length - 1)]);
    },
  };

  return { sheetRef, chatSheetFraction, sheetGrabberProps };
}
