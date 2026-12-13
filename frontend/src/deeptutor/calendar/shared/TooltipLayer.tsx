// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/shared/ui/TooltipLayer.tsx @ 1961fbe
// Modified for Cortex: relative imports only; theme variables mapped in calendar.css.
"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { shortcutKeys, type Shortcut } from "./shortcuts";
import {
  placeTooltip,
  type TooltipPosition,
  type TooltipSide,
} from "./tooltip-position";

export default function TooltipLayer({
  anchorRef,
  id,
  label,
  description,
  shortcut,
  side,
  onMount,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  id: string;
  label: string;
  description?: string;
  shortcut?: Shortcut;
  side: TooltipSide;
  onMount: () => void;
}) {
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  useLayoutEffect(() => {
    onMount();
    const update = () => {
      if (!anchorRef.current || !tooltipRef.current) return;
      setPosition(
        placeTooltip(
          anchorRef.current.getBoundingClientRect(),
          tooltipRef.current.getBoundingClientRect(),
          side,
          window.innerWidth,
          window.innerHeight,
        ),
      );
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef, onMount, side]);

  return createPortal(
    <span
      ref={tooltipRef}
      id={id}
      role="tooltip"
      data-side={position?.side ?? side}
      style={
        position
          ? { left: position.left, top: position.top }
          : { left: 0, top: 0 }
      }
      className={`dt-tooltip-layer ${position ? "opacity-100" : "opacity-0"}`}
    >
      {shortcut ? (
        <span className="dt-tooltip-row">
          <span>{label}</span>
          <kbd className="dt-tooltip-keys">
            {shortcutKeys(shortcut).map((key) => (
              <span key={key}>{key}</span>
            ))}
          </kbd>
        </span>
      ) : (
        <span className="dt-tooltip-label">{label}</span>
      )}
      {description ? (
        <span className="dt-tooltip-desc">
          {description}
        </span>
      ) : null}
    </span>,
    document.body,
  );
}
