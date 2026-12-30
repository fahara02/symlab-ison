/**
 * Holds a screen wake lock while recording, where the browser has the API. A refusal is a hint, never an error; a
 * browser without the API is left alone.
 */

interface Sentinel {
  readonly released?: boolean;
  release(): Promise<void>;
}

interface WakeLockApi {
  request(type: "screen"): Promise<Sentinel>;
}

function wakeLockApi(): WakeLockApi | undefined {
  try {
    const api = (globalThis.navigator as { wakeLock?: Partial<WakeLockApi> } | undefined)?.wakeLock;
    return typeof api?.request === "function" ? (api as WakeLockApi) : undefined;
  } catch {
    return undefined;
  }
}

function pageDocument(): Document | undefined {
  return typeof document === "object" && document !== null ? document : undefined;
}

function releaseQuietly(sentinel: Sentinel | undefined): void {
  try {
    void Promise.resolve(sentinel?.release()).catch(() => undefined);
  } catch {
    return;
  }
}

/** Asks for the lock at start, asks again when the page is shown after the system let it go, and lets go at stop. */
export class WakeLockHold {
  private sentinel: Sentinel | undefined;
  private held = false;
  private asking = false;
  private readonly onVisible = (): void => {
    if (pageDocument()?.visibilityState !== "visible") return;
    if (!this.sentinel || this.sentinel.released) this.request();
  };

  constructor(private readonly onRefused: () => void) {}

  /** Starts holding the lock. */
  acquire(): void {
    if (this.held) return;
    this.held = true;
    pageDocument()?.addEventListener?.("visibilitychange", this.onVisible);
    this.request();
  }

  /** Lets the lock go; safe to call more than once. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    pageDocument()?.removeEventListener?.("visibilitychange", this.onVisible);
    releaseQuietly(this.sentinel);
    this.sentinel = undefined;
  }

  private request(): void {
    const api = wakeLockApi();
    if (!api || this.asking) return;
    this.asking = true;
    let asked: Promise<Sentinel>;
    try {
      asked = Promise.resolve(api.request("screen"));
    } catch {
      asked = Promise.reject(new Error("wake lock refused"));
    }
    asked.then(
      (sentinel) => this.granted(sentinel),
      () => this.refused(),
    );
  }

  private granted(sentinel: Sentinel): void {
    this.asking = false;
    if (this.held) this.sentinel = sentinel;
    else releaseQuietly(sentinel);
  }

  private refused(): void {
    this.asking = false;
    if (this.held) this.onRefused();
  }
}
