type Pending = { readonly id: number; readonly run: () => void; readonly ms: number };

type SightReport = (entries: readonly { readonly isIntersecting: boolean }[]) => void;

export class FakeWindow {
  #onScreen = true;
  readonly #sights = new Set<SightReport>();
  readonly IntersectionObserver = this.#observerClass();
  #issued = 0;
  #frames: Pending[] = [];
  #timers: Pending[] = [];

  #next(run: () => void, ms: number): Pending {
    this.#issued += 1;
    return { id: this.#issued, run, ms };
  }

  #observerClass(): new (report: SightReport) => { readonly observe: () => void; readonly disconnect: () => void } {
    const sights = this.#sights;
    const isOnScreen = (): boolean => this.#onScreen;
    return class {
      readonly #report: SightReport;

      constructor(report: SightReport) {
        this.#report = report;
      }

      observe(): void {
        sights.add(this.#report);
        queueMicrotask(() => {
          if (sights.has(this.#report)) this.#report([{ isIntersecting: isOnScreen() }]);
        });
      }

      disconnect(): void {
        sights.delete(this.#report);
      }
    };
  }

  setOnScreen(isIntersecting: boolean): void {
    this.#onScreen = isIntersecting;
    for (const report of [...this.#sights]) report([{ isIntersecting }]);
  }

  sights(): number {
    return this.#sights.size;
  }

  requestAnimationFrame(run: () => void): number {
    const frame = this.#next(run, 0);
    this.#frames.push(frame);
    return frame.id;
  }

  cancelAnimationFrame(id: number): void {
    this.#frames = this.#frames.filter((frame) => frame.id !== id);
  }

  setTimeout(run: () => void, ms: number): number {
    const timer = this.#next(run, ms);
    this.#timers.push(timer);
    return timer.id;
  }

  clearTimeout(id: number): void {
    this.#timers = this.#timers.filter((timer) => timer.id !== id);
  }

  frames(): number {
    return this.#frames.length;
  }

  timers(): readonly number[] {
    return this.#timers.map((timer) => timer.ms);
  }

  runFrames(): void {
    for (const frame of this.#frames.splice(0)) frame.run();
  }

  runTimers(upTo = Number.POSITIVE_INFINITY): void {
    const due = this.#timers.filter((timer) => timer.ms <= upTo);
    this.#timers = this.#timers.filter((timer) => timer.ms > upTo);
    for (const timer of due) timer.run();
  }
}

export class FakeDocument extends EventTarget {
  readonly defaultView = new FakeWindow();
  readonly #focusListeners = new Set<unknown>();
  activeElement: FakeElement | null = null;
  windowFocused = true;

  override addEventListener(...added: Parameters<EventTarget['addEventListener']>): void {
    if (added[0] === 'focusin') this.#focusListeners.add(added[1]);
    super.addEventListener(...added);
  }

  override removeEventListener(...removed: Parameters<EventTarget['removeEventListener']>): void {
    if (removed[0] === 'focusin') this.#focusListeners.delete(removed[1]);
    super.removeEventListener(...removed);
  }

  focusListeners(): number {
    return this.#focusListeners.size;
  }

  createElement(tagName: string): FakeElement {
    return new FakeElement(this, tagName);
  }
}

export class FakeElement extends EventTarget {
  readonly ownerDocument: FakeDocument;
  readonly tagName: string;
  readonly style: Record<string, string> = {};
  readonly clientWidth = 0;
  readonly clientHeight = 0;
  readonly offsetWidth = 0;
  readonly offsetHeight = 0;
  readonly attributes = new Map<string, string>();
  className = '';
  disabled = false;
  type = '';
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  #text = '';

  constructor(ownerDocument: FakeDocument, tagName: string) {
    super();
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
  }

  get textContent(): string {
    return this.children.length === 0 ? this.#text : this.children.map((child) => child.textContent).join('');
  }

  set textContent(text: string) {
    this.replaceChildren();
    this.#text = text;
  }

  #adopt(child: FakeElement): FakeElement {
    child.remove();
    child.parent = this;
    return child;
  }

  append(...added: FakeElement[]): void {
    const adopted = added.map((child) => this.#adopt(child));
    this.children.push(...adopted);
  }

  prepend(...added: FakeElement[]): void {
    const adopted = added.map((child) => this.#adopt(child));
    this.children.unshift(...adopted);
  }

  replaceChildren(...added: FakeElement[]): void {
    for (const child of [...this.children]) child.remove();
    this.append(...added);
  }

  remove(): void {
    if (this.parent !== null) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  all(className: string): readonly FakeElement[] {
    return this.children.flatMap((child) => [...(child.className.split(' ').includes(className) ? [child] : []), ...child.all(className)]);
  }

  contains(other: FakeElement | null): boolean {
    if (other === null) return false;
    return other === this || this.contains(other.parent);
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
    if (!this.ownerDocument.windowFocused) return;
    this.ownerDocument.dispatchEvent(new Event('focusin'));
  }

  click(): void {
    if (!this.disabled) this.dispatchEvent(new Event('click'));
  }
}
