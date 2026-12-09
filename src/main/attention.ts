/**
 * Flashes the taskbar button while something needs the owner and the window isn't in front. No
 * Electron dependency, so it can be tested. It holds the flash until the window has been shown
 * (a start at sign-in is hidden), stops when the window gets focus, and stops when nothing is
 * waiting or the setting is off.
 */
export class Attention {
  private count = 0;
  private enabled = true;
  private shown = false;
  private on = false;

  constructor(
    private readonly flash: (on: boolean) => void,
    private readonly isFocused: () => boolean,
  ) {}

  /** The open needs and the flash setting, from the engine. */
  set(count: number, enabled: boolean) {
    this.count = count;
    this.enabled = enabled;
    this.update();
  }

  /** The window has been created and shown (or minimized, when started hidden). */
  windowShown() {
    this.shown = true;
    this.update();
  }

  /** The window got focus: the owner has seen it. */
  focused() {
    this.apply(false);
  }

  private update() {
    this.apply(this.shown && this.enabled && this.count > 0 && !this.isFocused());
  }

  private apply(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.flash(on);
  }
}
