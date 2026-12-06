/**
 * The text a Contact's reply box carries across channels (align-contact-page-with-mocks D6a). The mounted composer
 * registers one: `text()` reads what it holds, and `exchange(next)` saves `next` in its place and resolves to the text it
 * held, or `null` when the save failed (the composer then keeps its text).
 */
export type TextCarry = { text(): string; exchange(next: string): Promise<string | null> };
export type TextCarryRef = { current: TextCarry | null };
