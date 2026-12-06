import type { PlatformId } from '../../../shared/web/platformCapabilities';
import { brief } from './brief';
import { platformRevealLabel } from '../../../shared/web/platformPresentation';
/** Preload supplies the OS before renderer startup; older isolated test fakes predate this field. */
export function rendererPlatform(): PlatformId {
  return brief()?.platform ?? 'darwin';
}

export function rendererRevealLabel(): string {
  return platformRevealLabel(rendererPlatform());
}
