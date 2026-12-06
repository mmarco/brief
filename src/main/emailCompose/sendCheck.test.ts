import { expect, it, vi } from 'vitest';
import type { ComposeStatus } from '../../shared/web/emailCompose';
import { composeStatusEmitter } from './sendCheck';

const status = (state: Partial<ComposeStatus> & Pick<ComposeStatus, 'state'>): ComposeStatus =>
  ({
    composeId: 'gmail-draft',
    revision: 2,
    localSavedRevision: 2,
    providerSavedRevision: 2,
    operationId: 'op',
    ...state,
  }) as ComposeStatus;

// Value: protects=D11's third leg (BUG-016): main requests one acquisition check (a read) after an unknown send, so a
// lost Gmail send's bound identity can be confirmed without waiting for the 60 s cadence; fails_when=the emitter stops
// asking after an unknown send, asks after an unknown save or a plain status, or asks more than once per event;
// why_new=WS-08 final review must-fix Minor 1 (the e2e passes on the cadence alone); seam=composeStatusEmitter
it('an unknown Gmail send requests one acquisition check', () => {
  const sent: ComposeStatus[] = [];
  const requestCheck = vi.fn();
  const emit = composeStatusEmitter({ send: (event) => sent.push(event), requestCheck });
  emit(status({ state: 'unknown', operation: 'send' }));
  expect(requestCheck).toHaveBeenCalledTimes(1);
  expect(requestCheck).toHaveBeenCalledWith('gmail-draft');
  emit(status({ state: 'unknown', operation: 'save' }));
  emit(status({ state: 'saved' }));
  emit(status({ state: 'undo', attemptId: 'a', sendsAt: 1 }));
  expect(requestCheck).toHaveBeenCalledTimes(1);
  emit(status({ state: 'accepted' }));
  emit(status({ state: 'sent' }));
  expect(requestCheck).toHaveBeenCalledTimes(3);
  expect(sent.map((event) => event.state)).toEqual(['unknown', 'unknown', 'saved', 'undo', 'accepted', 'sent']);
});
