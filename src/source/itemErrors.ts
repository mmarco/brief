import { failureScope, isFailureCode } from '../shared/web/sourceFailureCodes';
import { isSetAsideKind, type SetAsideKind } from '../shared/web/setAsideKinds';

export { SET_ASIDE_KINDS, isSetAsideKind, type SetAsideKind } from '../shared/web/setAsideKinds';

/** 1 item or container that a run could not read. It travels in the batch envelope and holds no content. */
export interface SetAsideItem {
  kind: SetAsideKind;
  key: string;
  containerKey?: string;
  code: string;
}

/**
 * A failure that belongs to 1 item or 1 container (make-source-imports-resilient D1). A connector makes it on purpose,
 * where it knows that the fault is of that item. Only this error is ever set aside. Its code must be in the shared
 * table with the scope `item`. The message is the code, so the key never reaches a log.
 */
export class SourceItemError extends Error {
  constructor(
    readonly code: string,
    readonly itemKind: SetAsideKind,
    readonly itemKey: string | null,
    readonly containerKey?: string,
  ) {
    if (!isFailureCode(code) || failureScope(code) !== 'item') {
      throw new TypeError('SourceItemError needs a code of scope item');
    }
    if (!isSetAsideKind(itemKind)) throw new TypeError('SourceItemError needs a known item kind');
    super(code);
    this.name = 'SourceItemError';
  }
}

/**
 * The end of a run after 5 item reads in a row that failed with a transport fault (make-source-imports-resilient D2).
 * Its code is the `source` code that the item code names as its outage. Nothing of the page is committed, so the
 * set-aside entries of those items are dropped.
 */
export class SourceOutageError extends Error {
  constructor(readonly code: string) {
    if (!isFailureCode(code) || failureScope(code) !== 'source') {
      throw new TypeError('SourceOutageError needs a code of scope source');
    }
    super(code);
    this.name = 'SourceOutageError';
  }
}
