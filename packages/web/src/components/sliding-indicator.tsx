import { useLayoutEffect, useRef } from "react";

// A marker that glides to whichever child of its parent is selected: the
// lit page in the side navigation, the open tab under a tab strip. It reads
// the selection from the DOM (`selector`) rather than taking it as a prop,
// so a tab strip only has to drop it in. It measures after every render of
// its parent and whenever the parent resizes, so a collapsing sidebar or a
// count that widens a tab moves it too.
//
// The first placement is made without a transition (`is-ready` is added a
// frame later), so a page load shows it in place rather than sliding in
// from the top corner.
export function SlidingIndicator({
  selector,
  axis,
  className,
}: {
  selector: string;
  axis: "x" | "y";
  className: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const marker = ref.current;
    const parent = marker?.parentElement;
    if (!marker || !parent) return;

    const place = () => {
      const target = parent.querySelector<HTMLElement>(selector);
      if (!target) {
        marker.style.opacity = "0";
        return;
      }
      const p = parent.getBoundingClientRect();
      const t = target.getBoundingClientRect();
      marker.style.opacity = "1";
      if (axis === "y") {
        marker.style.transform = `translateY(${t.top - p.top + parent.scrollTop}px)`;
        marker.style.height = `${t.height}px`;
      } else {
        marker.style.transform = `translateX(${t.left - p.left + parent.scrollLeft}px)`;
        marker.style.width = `${t.width}px`;
      }
    };

    place();
    const frame = requestAnimationFrame(() => marker.classList.add("is-ready"));
    const observer = new ResizeObserver(place);
    observer.observe(parent);
    for (const child of Array.from(parent.children)) observer.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  });

  return <span ref={ref} className={className} aria-hidden="true" />;
}
