"use client";

import { useRef, useState } from "react";

/** The film's own length. page.tsx states it too (FILM.duration), for search engines. */
const FILM_SECONDS = 17;

/**
 * The film of the two steps, with sound, so it waits to be played. Nothing but
 * the first frame loads before that. That frame is the poster, so the film
 * starts without a jump. The film is light in both themes, and so is its button.
 */
export function SendFilm() {
  const ref = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);

  const play = () => {
    setStarted(true); // the browser's own controls take over from here, also if it refuses to start
    ref.current?.focus({ preventScroll: true });
    ref.current?.play().catch(() => {});
  };

  return (
    <div className="relative mx-auto max-w-[1080px] overflow-hidden rounded-[18px] sm:rounded-[24px]">
      <video
        ref={ref}
        className="block aspect-video w-full bg-white outline-none"
        src="/media/send-usdc-privately.mp4"
        poster="/media/send-usdc-privately.jpg"
        preload="none"
        playsInline
        controls={started}
        tabIndex={started ? 0 : -1}
        aria-label="A film: you pay Zoe 250 USDC from a normal wallet and Zoe can see the whole wallet. You add the money to a private balance, pay from there, and Zoe sees only the 250 USDC."
      />
      {!started && (
        <button
          type="button"
          onClick={play}
          aria-label={`Play the film, ${FILM_SECONDS} seconds, with sound`}
          className="group absolute inset-0 flex cursor-pointer items-end p-5 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[#0b0c0e] sm:p-12"
        >
          <span className="flex size-11 items-center justify-center gap-2.5 rounded-full bg-[#0b0c0e] text-[15px] text-white transition-transform duration-200 group-hover:scale-[1.03] motion-reduce:transition-none sm:h-12 sm:w-auto sm:pl-4 sm:pr-5">
            <svg viewBox="0 0 12 14" width="11" height="13" aria-hidden>
              <path d="M1.5 1.6v10.8a.8.8 0 0 0 1.2.7l8.6-5.4a.8.8 0 0 0 0-1.4L2.7.9a.8.8 0 0 0-1.2.7Z" fill="currentColor" />
            </svg>
            <span className="hidden sm:inline">Watch, {FILM_SECONDS} seconds</span>
          </span>
        </button>
      )}
    </div>
  );
}
