import type { Db } from '../index';

/** The acquisition-owned active Mail store binding, independent of the native device/inode epoch. */
export function activeAppleMailStore(db: Db, epoch: string): { path: string; device: string; inode: string } | null {
  return (
    (db.prepare('SELECT path,device,inode FROM apple_mail_stores WHERE epoch=? AND active=1').get(epoch) as
      { path: string; device: string; inode: string } | undefined) ?? null
  );
}
