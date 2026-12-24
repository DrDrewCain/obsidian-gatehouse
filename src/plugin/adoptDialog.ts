import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { ADOPT_NAME } from './adoptText';
import type { AdoptionText } from './adoptText';

const ADOPT = 'Adopt';
const CANCEL = 'Cancel';

export class AdoptDialog extends Modal {
  readonly #text: AdoptionText;
  readonly #adopt: () => void;

  constructor(app: App, text: AdoptionText, adopt: () => void) {
    super(app);
    this.#text = text;
    this.#adopt = adopt;
  }

  override onOpen(): void {
    const { contentEl, titleEl } = this;
    const doc = contentEl.ownerDocument;
    titleEl.textContent = ADOPT_NAME;
    const lines = this.#text.read.map(({ text, fromNote }) => {
      const line = doc.createElement('p');
      line.className = fromNote ? 'gatehouse-note gatehouse-from-note' : 'gatehouse-note';
      line.textContent = text;
      return line;
    });
    const adoption = doc.createElement('div');
    adoption.className = 'gatehouse-adoption';
    adoption.append(...lines);
    const own = doc.createElement('div');
    own.className = 'gatehouse-own';
    own.append(
      ...this.#text.own.map((text) => {
        const line = doc.createElement('p');
        line.textContent = text;
        return line;
      }),
    );
    const choices = doc.createElement('div');
    choices.className = 'modal-button-container';
    choices.append(
      this.#choice(ADOPT, 'mod-cta gatehouse-choice', this.#adopt),
      this.#choice(CANCEL, 'gatehouse-choice', () => undefined),
    );
    contentEl.replaceChildren(adoption, own, choices);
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
