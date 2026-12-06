'use strict';
module.exports = async (requireRoot, report, check, artifact) => {
  await check('esbuild', async () => {
    const code = requireRoot('esbuild').transformSync('const nativeValue: number = 42', { loader: 'ts' }).code;
    report.build.esbuild = code.includes('42');
    artifact(requireRoot.resolve('@esbuild/win32-arm64/esbuild.exe'), 'esbuild');
  });
  await check('rollup', async () => {
    const { rollup } = requireRoot('rollup');
    const bundle = await rollup({
      input: 'native-smoke',
      plugins: [{ name: 'owned-input', resolveId: (id) => id, load: () => 'export const answer = 42;' }],
    });
    try {
      const output = await bundle.generate({ format: 'es' });
      report.build.rollup = output.output[0].code.includes('42');
    } finally {
      await bundle.close();
    }
  });
  await check('oxide', async () => {
    const { Scanner } = requireRoot('@tailwindcss/oxide');
    const candidates = new Scanner({ sources: [] }).scanFiles([
      { content: '<div class="text-red-500"></div>', extension: 'html' },
    ]);
    report.build.oxide = candidates.includes('text-red-500');
  });
  await check('lightningcss', async () => {
    const output = requireRoot('lightningcss')
      .transform({ filename: 'owned.css', code: Buffer.from('.owned { color: #ff0000; }'), minify: true })
      .code.toString();
    report.build.lightningcss = output.includes('.owned') && output.includes('red');
  });
};
