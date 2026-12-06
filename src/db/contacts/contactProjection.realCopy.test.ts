/** Opt-in preparation of an owned real-data copy for consumer acceptance. */
import { it, expect } from 'vitest';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { open } from '../index';
import { contactProjectionStatus, stepContactProjection } from './contactProjection';

it.skipIf(process.env.BRIEF_REAL_CONTACT_COPY_QA !== '1')(
  'projects Contacts on an isolated real-data copy',
  async () => {
    const path = realpathSync(process.env.BRIEF_REAL_CONTACT_COPY!);
    expect(basename(path)).toBe('brief.db');
    expect(dirname(path).startsWith(join(realpathSync(tmpdir()), 'brief-real-consumer-'))).toBe(true);
    const db = open(path);
    try {
      let completed = false;
      for (let i = 0; i < 500; i++) {
        await stepContactProjection(db, 'US');
        const work = (
          db.prepare("SELECT count(*) n FROM source_projection_work WHERE target_id='canonical-contacts'").get() as {
            n: number;
          }
        ).n;
        if (contactProjectionStatus(db).pending === 0 && work === 0) {
          completed = true;
          break;
        }
      }
      const cards = (db.prepare('SELECT count(*) n FROM contact_source_cards').get() as { n: number }).n;
      // Parties associated with a Contact through their identity, card or not.
      const relations = (
        db
          .prepare(
            `SELECT count(*) n FROM source_participant_identifiers p
   JOIN contact_identities i ON i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value WHERE p.self=0 AND p.resource=0`,
          )
          .get() as { n: number }
      ).n;
      const errors = (
        db
          .prepare(
            "SELECT count(*) n FROM source_projection_work WHERE target_id='canonical-contacts' AND state='error'",
          )
          .get() as { n: number }
      ).n;
      const status = contactProjectionStatus(db);
      console.log('real-contact-projection', {
        cards,
        relations,
        pending: status.pending,
        phase: status.targetPhase,
        errors,
        completed,
      });
      expect(completed).toBe(true);
      expect(errors).toBe(0);
      expect(status.pending).toBe(0);
      expect(cards).toBeGreaterThan(0);
      expect(relations).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  },
  180_000,
);
