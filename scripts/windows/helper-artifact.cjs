const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function legacyArtifact(lock, platform) {
  if (platform !== (lock.platform || 'darwin')) return null;
  return lock.url && lock.sha256 ? lock : null;
}
function mismatchesTarget(entry, target) {
  return Object.entries(target).some(([key, value]) => entry[key] && entry[key] !== value);
}
function invalidComponent(part) {
  return !part || part === '.' || part === '..';
}
function validExecutable(value) {
  if (typeof value !== 'string' || !value) return false;
  if (/[:\\\\]/.test(value) || value.startsWith('/')) return false;
  return !value.split('/').some(invalidComponent);
}
function windowsExecutablePinned(entry, executable, platform) {
  if (platform !== 'win32') return true;
  return !!entry && executable.endsWith('.exe') && hash(entry.executableSha256);
}
function selectionFailure(lock, entry, selected, target, executable) {
  if (mismatchesTarget(selected, target)) return 'helper-target-mismatch';
  if (!hash(selected.archiveSha256 ?? selected.sha256)) return 'helper-archive-unpinned';
  if (!lock.version || !validExecutable(executable)) return 'helper-executable-unpinned';
  if (!windowsExecutablePinned(entry, executable, target.platform)) return 'helper-executable-unpinned';
  if (![selected.url, selected.githubRelease, selected.cacheRelativeArchivePath].some(Boolean))
    return 'helper-distribution-unavailable';
  return null;
}
function selectArtifact(lock, { platform, arch }) {
  const target = platform + '-' + arch;
  const unavailable = (reason) => ({ available: false, target, reason });
  const entry = lock.artifacts?.[target],
    selected = entry ?? legacyArtifact(lock, platform);
  if (!selected) return unavailable('helper-target-unpinned');
  const executable = selected.binaryRelativePath ?? lock.binaryRelativePath ?? lock.name;
  const failure = selectionFailure(lock, entry, selected, { platform, arch, target }, executable);
  if (failure) return unavailable(failure);
  return {
    ...selected,
    available: true,
    version: lock.version,
    platform,
    arch,
    target,
    sha256: selected.archiveSha256 ?? selected.sha256,
    executable,
    archive: selected.archive ?? lock.archive ?? 'zip',
    githubRelease: selected.githubRelease ?? (platform === 'darwin' ? lock.githubRelease : undefined),
    provenance: {
      sourceCommit: selected.sourceCommit ?? selected.revision,
      patchSha256: selected.patchSha256,
      sourceBuild: selected.sourceBuild,
      distribution: selected.distribution,
    },
  };
}
module.exports = { selectArtifact };
