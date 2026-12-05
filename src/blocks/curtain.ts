// The workbench curtain masks layout restore and shutdown. The main editor area can be
// revealed before the remaining parts once saved editor groups have finished restoring.

/** On the main window's workbench while it loads or shuts down. */
export const CURTAIN = "cedian-curtain";
/** Exempts the restored editor area from the remaining curtain and fade. */
export const PRIMARY_REVEALED = "cedian-primary-revealed";
/** On it for one fade as the curtain lifts (with motion only). */
export const LIFTING = "cedian-curtain-lifting";
/** The longest the curtain stays down from the restore phase, whatever is still loading. */
export const CURTAIN_MAX_MS = 2000;
/** The fade as it lifts. */
export const LIFT_MS = 120;

export const curtainDown = (workbench: HTMLElement): boolean => workbench.classList.contains(CURTAIN);

/** Puts the curtain down. */
export function lower(workbench: HTMLElement): void {
  workbench.classList.remove(LIFTING, PRIMARY_REVEALED);
  workbench.classList.add(CURTAIN);
}

/** Shows the restored editor area while the other parts stay covered. */
export function revealPrimary(workbench: HTMLElement): boolean {
  if (!curtainDown(workbench) || workbench.classList.contains(PRIMARY_REVEALED)) return false;
  workbench.classList.add(PRIMARY_REVEALED);
  return true;
}

/** Completes an in-progress fade. A covered workbench still waits for its layout. */
export function finishLift(workbench: HTMLElement): void {
  if (workbench.classList.contains(LIFTING)) workbench.classList.remove(LIFTING, PRIMARY_REVEALED);
}

/** Lifts it, fading the window in when it moves; true when it was down. */
export function lift(workbench: HTMLElement, fade: boolean, later: (run: () => void, ms: number) => unknown = setTimeout): boolean {
  if (!curtainDown(workbench)) return false;
  workbench.classList.remove(CURTAIN);
  if (fade) {
    workbench.classList.add(LIFTING);
    later(() => finishLift(workbench), LIFT_MS + 40);
  } else {
    workbench.classList.remove(PRIMARY_REVEALED);
  }
  return true;
}
