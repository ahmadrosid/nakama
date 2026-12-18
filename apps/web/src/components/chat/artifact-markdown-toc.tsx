import { cn } from "@nakama/ui/utils";
import { ArrowDown01Icon } from "hugeicons-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import {
  findActiveHeadingIndex,
  findHeadingElement,
  MARKDOWN_TOC_MIN_HEADINGS,
  type MarkdownHeading,
} from "@/lib/markdown-toc";

const LEVEL_INDENT = new Map([
  [1, "pl-0"],
  [2, "pl-3"],
  [3, "pl-6"],
]);

const RAIL_LEVEL_INDENT = new Map([
  [1, "pl-3"],
  [2, "pl-6"],
  [3, "pl-9"],
]);

/** A heading this close below the rail's top counts as the one being read. */
const RAIL_ACTIVE_OFFSET_PX = 24;

function scrollToHeading(
  contentRef: RefObject<HTMLElement | null>,
  heading: MarkdownHeading
) {
  findHeadingElement(contentRef.current, heading)?.scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
}

/** Inline outline for narrow panels; wide panels show the rail instead. */
export function ArtifactMarkdownToc({
  contentRef,
  headings,
}: {
  contentRef: RefObject<HTMLElement | null>;
  headings: MarkdownHeading[];
}) {
  if (headings.length < MARKDOWN_TOC_MIN_HEADINGS) {
    return null;
  }

  return (
    <details className="group @3xl:hidden rounded-lg border border-border bg-muted/40 px-3 py-2">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-muted-foreground text-xs [&::-webkit-details-marker]:hidden">
        <ArrowDown01Icon
          aria-hidden
          className="size-3.5 -rotate-90 transition-transform group-open:rotate-0"
        />
        Contents
      </summary>
      <nav aria-label="Table of contents" className="mt-2">
        <ul className="space-y-0.5">
          {headings.map((heading) => (
            <li
              className={LEVEL_INDENT.get(heading.level)}
              key={`${heading.level}-${heading.occurrence}-${heading.text}`}
            >
              <button
                className={cn(
                  "block w-full truncate rounded px-1 py-0.5 text-left text-muted-foreground text-xs transition-colors hover:bg-muted hover:text-foreground",
                  heading.level === 1 && "font-medium text-foreground"
                )}
                onClick={() => scrollToHeading(contentRef, heading)}
                type="button"
              >
                {heading.text}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </details>
  );
}

/** Sticky outline beside the document, shown once the panel is wide enough. */
export function ArtifactMarkdownTocRail({
  contentRef,
  headings,
}: {
  contentRef: RefObject<HTMLElement | null>;
  headings: MarkdownHeading[];
}) {
  const railRef = useRef<HTMLElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const showRail = headings.length >= MARKDOWN_TOC_MIN_HEADINGS;

  useEffect(() => {
    if (!showRail) {
      return;
    }

    let frame = 0;

    const update = () => {
      frame = 0;
      const rail = railRef.current;

      // Hidden below the container breakpoint: the inline outline shows instead.
      if (!rail?.offsetParent) {
        return;
      }

      setActiveIndex(
        findActiveHeadingIndex(
          contentRef.current,
          headings,
          rail.getBoundingClientRect().top + RAIL_ACTIVE_OFFSET_PX
        )
      );
    };

    const handleScroll = () => {
      if (!frame) {
        frame = requestAnimationFrame(update);
      }
    };

    // Scroll does not bubble; capture sees the panel body scroll without a ref to it.
    document.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    frame = requestAnimationFrame(update);

    return () => {
      document.removeEventListener("scroll", handleScroll, { capture: true });
      cancelAnimationFrame(frame);
    };
  }, [contentRef, headings, showRail]);

  if (!showRail) {
    return null;
  }

  const currentIndex = Math.min(activeIndex, headings.length - 1);

  return (
    <nav
      aria-label="On this page"
      className="sticky top-0 @3xl:block hidden w-44 shrink-0 pt-1"
      ref={railRef}
    >
      <p className="mb-3 font-medium text-muted-foreground text-xs">
        On this page
      </p>
      <ul className="border-border border-l">
        {headings.map((heading, index) => {
          const current = index === currentIndex;

          return (
            <li key={`${heading.level}-${heading.occurrence}-${heading.text}`}>
              <button
                aria-current={current ? "location" : undefined}
                className={cn(
                  "-ml-px block w-full truncate border-l-2 py-1 pr-1 text-left text-[13px] transition-colors",
                  RAIL_LEVEL_INDENT.get(heading.level),
                  current
                    ? "border-primary font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
                onClick={() => scrollToHeading(contentRef, heading)}
                type="button"
              >
                {heading.text}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
