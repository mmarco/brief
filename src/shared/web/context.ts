/**
 * The privacy context a source record carries: personal, work or ambiguous
 * (CLAUDE.md core rule 5). Contexts are stored with every record and reported
 * to the model with every tool result (brief-mcp-tools), but nothing routes on
 * them: Ask sends every context to the backend the user chose (mcp-tool-ask),
 * and Briefs, the only feature that ranked them (D48), were retired by
 * refactor-reliability-foundation. Account modes (`accountMode.ts`) show whole
 * accounts by the account's kind; they do not read this context.
 */

export type ContentContext = 'personal' | 'work' | 'ambiguous';
