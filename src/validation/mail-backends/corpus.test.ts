import { it, expect } from 'vitest';
import { corpus, mime, attachmentDigests } from './corpus';
it('defines 48 stable independent identities and preserves intentional RFC duplicates', () => {
  const cases = corpus();
  expect(cases).toHaveLength(48);
  expect(new Set(cases.map((c) => c.id)).size).toBe(48);
  expect(cases.filter((c) => c.rfcId === '<duplicate@fixture.test>')).toHaveLength(4);
  expect(cases.find((c) => c.id === 'case-17')?.received).toBeNull();
  expect(cases.find((c) => c.id === 'case-47')?.local).toBe('local-only');
  for (const c of cases) expect(mime(c).toString()).toContain(`X-Brief-Case: ${c.id}`);
});
it('uses distinct attachment identity even with identical filenames, including zero bytes', () => {
  const cases = corpus();
  const same = attachmentDigests(cases[28]!);
  expect(same).toHaveLength(2);
  expect(same[0]!.part).not.toBe(same[1]!.part);
  expect(same[0]!.sha256).not.toBe(same[1]!.sha256);
  expect(attachmentDigests(cases[26]!)[0]).toMatchObject({
    bytes: 0,
    sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  });
  expect(attachmentDigests(corpus(true)[27]!)[0]?.bytes).toBe(67108864);
});
