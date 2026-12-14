// this_file: tests/bank-statement.test.js
import { expect, test } from 'bun:test';
import { definitions } from './opencli-fixture.js';

await import('../vexy-wise.js');
await import('../vexy-paypal.js');

for (const [site, domain, entry] of [
  ['vexy-wise', 'wise.com', 'https://wise.com/statement'],
  ['vexy-paypal', 'paypal.com', 'https://www.paypal.com/reports/dlog'],
]) {
  test(`${site} validates the period and opens only the hardcoded export page`, async () => {
    const command = definitions.get(`${site}/statement-page`);
    const visited = [];
    const page = { goto: async (url) => visited.push(url) };
    expect(command).toMatchObject({
      access: 'read',
      defaultWindowMode: 'foreground',
      navigateBefore: false,
      siteSession: 'persistent',
    });
    await expect(command.func(page, { month: 'https://example.test/2025-02' }))
      .rejects.toMatchObject({ code: 'ARGUMENT' });
    expect(visited).toEqual([]);
    await expect(command.func(page, { month: '2025-02' })).resolves.toEqual([{ month: '2025-02' }]);
    expect(visited).toEqual([entry]);
  });

  test(`${site} waits for a completed download and returns only its safe origin and path`, async () => {
    const command = definitions.get(`${site}/statement-download`);
    const filename = '/synthetic/export.csv';
    const page = {
      waitForDownload: async (pattern, timeout) => {
        expect([pattern, timeout]).toEqual([domain, 60_000]);
        return {
          downloaded: true, filename,
          finalUrl: `blob:https://files.${domain}/opaque-download?hidden=sample`,
        };
      },
    };
    expect(command).toMatchObject({ access: 'read', navigateBefore: false });
    await expect(command.func(page)).resolves.toEqual([
      { downloaded: true, filename, source_origin: `https://files.${domain}` },
    ]);
  });
}

test('bank download waits fail on timeout, interruption or foreign redirects', async () => {
  const command = definitions.get('vexy-wise/statement-download');
  for (const [result, code] of [
    [{ downloaded: false }, 'TIMEOUT'],
    [{ downloaded: false, id: 1 }, 'COMMAND_EXEC'],
    [{
      downloaded: true, filename: '/synthetic/export.csv',
      url: 'https://wise.com/statement', finalUrl: 'https://wise.com.example.test/export',
    }, 'COMMAND_EXEC'],
  ]) {
    await expect(command.func({ waitForDownload: async () => result }))
      .rejects.toMatchObject({ code });
  }
});
