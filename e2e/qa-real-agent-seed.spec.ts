import { test, expect } from './helpers/agentFixtures';

// The seed of the Playwright test agents: it opens Brief on a temporary test profile and leaves `page` ready.
test.describe('Brief', () => {
  test('seed', async ({ page }) => {
    await expect(page.locator('body')).toBeVisible();
  });
});
