/**
 * One block of the source drawn by React inside the editor.
 */
export interface LiveBlock {
  id: number;
  source: string;
  /**
   * The element CodeMirror placed in the text, which React fills.
   */
  element: HTMLElement;
}

/**
 * The blocks CodeMirror currently shows. CodeMirror creates and drops their
 * elements; React subscribes and renders into each through a portal, so a
 * block keeps the app's context (router, translations, queries).
 */
export class LiveBlockStore {
  protected blocks: LiveBlock[] = [];
  protected listeners = new Set<() => void>();
  protected nextId = 1;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): LiveBlock[] => this.blocks;

  set(element: HTMLElement, source: string): void {
    const at = this.blocks.findIndex((block) => block.element === element);
    this.blocks =
      at < 0
        ? [...this.blocks, { id: this.nextId++, source, element }]
        : this.blocks.map((block, index) =>
            index === at ? { ...block, source } : block,
          );
    this.notify();
  }

  delete(element: HTMLElement): void {
    this.blocks = this.blocks.filter((block) => block.element !== element);
    this.notify();
  }

  protected notify(): void {
    for (const listener of this.listeners) listener();
  }
}
