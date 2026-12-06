import { useEffect } from 'react';
import { brief } from './brief';

/** A selected Slack message or file keeps its downloaded copies recent for space reclaim. */
export function useSlackFileViews(
  files: readonly { id: string; state: string }[] | null | undefined,
  active: boolean,
): void {
  const ids = active
    ? files
        ?.filter((file) => file.state === 'downloaded')
        .map((file) => file.id)
        .join('\n')
    : '';
  useEffect(() => {
    if (!ids) return;
    for (const id of ids.split('\n')) {
      void brief()
        .attachmentAction(id, 'view')
        .catch(() => undefined);
    }
  }, [ids]);
}
