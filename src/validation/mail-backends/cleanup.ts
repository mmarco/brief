import { readFileSync } from 'node:fs';
import { docker } from './provision';
import { assertOwnedResource, saveRun, verifyRun, type RunManifest } from './run';

export function cleanup(run: RunManifest): void {
  verifyRun(run);
  for (const resource of [...run.resources].reverse()) {
    const inspect =
      resource.kind === 'container' ? ['inspect', resource.name] : [resource.kind, 'inspect', resource.name];
    let info: { Config?: { Labels?: Record<string, string> }; Labels?: Record<string, string> }[];
    try {
      info = JSON.parse(docker(inspect));
    } catch {
      throw new Error('resource-inspection-failed');
    }
    const labels = resource.kind === 'container' ? info[0]?.Config?.Labels : info[0]?.Labels;
    assertOwnedResource(run, resource.kind, resource.name, labels ?? {});
    docker(resource.kind === 'container' ? ['rm', '-f', resource.name] : [resource.kind, 'rm', resource.name]);
    run.resources = run.resources.filter((r) => r !== resource);
    saveRun(run);
  }
}
if (process.argv[1]?.endsWith('/cleanup.ts')) {
  const manifest = process.argv[2];
  if (!manifest) throw new Error('manifest-required');
  cleanup(JSON.parse(readFileSync(manifest, 'utf8')) as RunManifest);
  console.log('Removed manifest-owned containers, network and volume; private evidence retained.');
}
