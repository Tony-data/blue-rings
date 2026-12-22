/** Is someone at this page? A board left open on a second screen reloaded every minute, day and night: that alone kept the
 *  database awake (lib/signals/bell.ts). New pings still reach it. */
let touched = Date.now();
if (typeof window !== "undefined")
  for (const e of ["pointermove", "pointerdown", "keydown", "scroll", "focus"])
    window.addEventListener(e, () => { touched = Date.now(); }, { passive: true });

export const someone = () => !document.hidden && Date.now() - touched < 10 * 60_000;
