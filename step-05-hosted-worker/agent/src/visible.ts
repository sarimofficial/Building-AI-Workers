// Letters that a terminal obeys instead of showing could rewrite what a person reads. Suppliers write some of the text we print.
export const visible = (text: string) => text.replaceAll(/[\p{Cc}\p{Cf}]/gu, "?");
