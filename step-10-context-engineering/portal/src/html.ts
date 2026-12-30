// Every page is built with html`…`, which turns each value into plain text. A supplier writes some of these values, so
// nothing from a session, a bill or a name can ever become a tag, a link or a script.

export class Html {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
// Characters nobody can see: some of them turn the text around them back to front, so a line could read as something else.
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

export const plain = (value: string | number) =>
  String(value)
    .replace(/[\t\n\r]+/g, " ")
    .replace(HIDDEN, "\u25a1")
    .replace(/[&<>"']/g, (character) => ENTITIES[character]!);

type Value = Html | string | number | false | null | undefined | Value[];
const render = (value: Value): string => {
  if (Array.isArray(value)) return value.map(render).join("");
  if (value instanceof Html) return value.text;
  return value === false || value === null || value === undefined ? "" : plain(value);
};

export const html = (strings: TemplateStringsArray, ...values: Value[]) => new Html(strings.map((part, index) => part + (index < values.length ? render(values[index]) : "")).join(""));
