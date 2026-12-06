import { expect, it } from 'vitest';
import { emailMarkdownIssue } from './emailMarkdownPolicy';

it('allows supported content and refuses unsupported authored structures', () => {
  expect(emailMarkdownIssue({ type: 'paragraph' })).toBeNull();
  expect(emailMarkdownIssue({ type: 'link', url: 'mailto:person@example.test' })).toBeNull();
  expect(emailMarkdownIssue({ type: 'image', url: 'https://example.test/image' })).toBe('unsupported-syntax');
  expect(emailMarkdownIssue({ type: 'link', url: 'file:///secret' })).toBe('unsafe-link');
  expect(emailMarkdownIssue({ type: 'listItem', checked: false })).toBe('task-list');
  expect(emailMarkdownIssue({ type: 'listItem', checked: null })).toBeNull();
});
