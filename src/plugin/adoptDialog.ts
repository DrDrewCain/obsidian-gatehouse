import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { ADOPT_NAME } from './adoptText';

const ADOPT = 'Adopt';
const CANCEL = 'Cancel';

export class AdoptDialog extends Modal {
  readonly #lines: readonly string[];
  readonly #adopt: () => void;

  constructor(app: App, lines: readonly string[], adopt: () => void) {
    super(app);
    this.#lines = lines;
    this.#adopt = adopt;
  }

  override onOpen(): void {
    const { contentEl, titleEl } = this;
    const doc = contentEl.ownerDocument;
    titleEl.textContent = ADOPT_NAME;
    const lines = this.#lines.map((text) => {
      const line = doc.createElement('p');
      line.className = 'gatehouse-note';
      line.textContent = text;
      return line;
    });
    const choices = doc.createElement('div');
    choices.className = 'modal-button-container';
    choices.append(
      this.#choice(ADOPT, 'mod-cta gatehouse-choice', this.#adopt),
      this.#choice(CANCEL, 'gatehouse-choice', () => undefined),
    );
    contentEl.replaceChildren(...lines, choices);
  }

  override onClose(): void {
    this.contentEl.replaceChildren();
  }

  #choice(text: string, className: string, choose: () => void): HTMLButtonElement {
    const button = this.contentEl.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = text;
    button.addEventListener('click', () => {
      this.close();
      choose();
    });
    return button;
  }
}
