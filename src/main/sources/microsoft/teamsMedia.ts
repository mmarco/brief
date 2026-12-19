import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../../../db';
import { TeamsStore } from '../../../db/teams/store';
import {
  teamsUpload,
  confirmTeamsUpload,
  type TeamsFileTarget,
  type heldTeamsFile,
} from '../../../db/teams/teamsMedia';
import { withTeamsIdentity } from '../../../connectors/teams/identity';
import type { TeamsActionPort } from './teamsActions';

type Selection = { id: string; name: string; digest: string };
export interface TeamsMediaPort {
  select: (target: TeamsFileTarget) => Promise<Selection[]>;
  confirmUpload: (target: TeamsFileTarget, files: readonly Selection[]) => Promise<boolean>;
  verify: (target: TeamsFileTarget, selection: Selection) => Promise<boolean>;
  upload: (target: TeamsFileTarget, selection: Selection) => Promise<Selection>;
  preview: (
    file: NonNullable<ReturnType<typeof heldTeamsFile>>,
    current: () => boolean,
  ) => Promise<import('../../media/contentMedia').VerifiedPreview>;
}

export async function uploadTeamsFiles(
  db: Db,
  target: TeamsFileTarget,
  media: TeamsMediaPort,
  port: Omit<TeamsActionPort, 'journal'>,
  current: () => boolean,
) {
  const { account } = target;
  if (port.accountKey !== account || !current()) throw Error('teams-file-unavailable');
  const selected = Object.freeze((await media.select(target)).map((file) => Object.freeze({ ...file })));
  if (selected.length === 0) return [];
  if (
    !current() ||
    selected.length > 10 ||
    selected.some((file) => !file.id || !file.name || !/^[a-f0-9]{64}$/.test(file.digest)) ||
    new Set(selected.map((f) => f.digest)).size !== selected.length
  )
    throw Error('teams-file-unavailable');
  if (!(await media.confirmUpload(target, selected))) return [];
  const store = new TeamsStore(db, account);
  const result: { id: string; name: string }[] = [];
  const valid = () => current() && port.current();
  for (const selection of selected) {
    const digest = createHash('sha256')
      .update(JSON.stringify(['upload', target, selection.digest, selection.name]))
      .digest('hex');
    const attempt = randomUUID();
    let dispatched = false;
    try {
      const remote = await withTeamsIdentity(
        { provider: 'microsoft', accountKey: account },
        () => port.identity(),
        valid,
        async () => {
          if (!(await media.verify(target, selection)) || !valid()) throw Error('teams-file-unavailable');
          return withTeamsIdentity(
            { provider: 'microsoft', accountKey: account },
            () => port.identity(),
            valid,
            async () => {
              const previous = teamsUpload(db, target, { digest });
              if (previous) {
                if (previous.state === 'confirmed' && previous.id)
                  return { id: previous.id, name: previous.name, digest: selection.digest };
                throw Error('teams-upload-uncertain');
              }
              store.begin(attempt, 'upload', digest, port.now(), JSON.stringify({ ...target, name: selection.name }));
              dispatched = true;
              return media.upload(target, selection);
            },
          );
        },
      );
      if (!valid() || !remote.id || remote.name !== selection.name || remote.digest !== selection.digest)
        throw Error('teams-upload-uncertain');
      if (dispatched) confirmTeamsUpload(db, account, attempt, remote.id, port.now());
      result.push({ id: remote.id, name: remote.name });
    } catch (error) {
      if (dispatched) throw Error('teams-upload-uncertain');
      throw error;
    }
  }
  return result;
}
