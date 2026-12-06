import { Button } from '../ui/button';
import { brief } from '../../lib/brief.js';
import type { GoogleDriveDetail } from '../../../../shared/web/sourceInspection';
import { DetailHeader, ImportDetails, ReaderSourceLink } from './DetailParts';
import { useEffect, useState } from 'react';
import type { DrivePreview } from '../../../../shared/web/googleDrivePreview';
import { formatRecordDate } from '../../lib/listDate.js';
import '../../styles/card-drive-readers.css';

/** Metadata and a Google-owned browser link; Brief never stores the file body. */
export function GoogleDriveDetailView({ detail }: { detail: GoogleDriveDetail }): JSX.Element {
  const [preview, setPreview] = useState<{ fileId: string; value: DrivePreview } | null>(null),
    [openFailedFor, setOpenFailedFor] = useState<string | null>(null);
  const shownPreview = preview?.fileId === detail.id ? preview.value : null;
  useEffect(() => {
    let alive = true,
      grant: string | null = null;
    setPreview(null);
    void brief()
      .drivePreview(detail.id)
      .then((value) => {
        if (value.kind !== 'unavailable') grant = value.grantId;
        if (alive) setPreview({ fileId: detail.id, value });
        else if (grant) void brief().releaseDrivePreview(grant);
      })
      .catch(() => {
        if (alive)
          setPreview({ fileId: detail.id, value: { kind: 'unavailable', reason: 'Preview could not be loaded' } });
      });
    return () => {
      alive = false;
      if (grant) void brief().releaseDrivePreview(grant);
    };
  }, [detail.id]);
  const open = async (): Promise<void> => {
    const opened = await brief()
      .openDriveFile(detail.id)
      .catch(() => false);
    setOpenFailedFor(opened ? null : detail.id);
  };
  return (
    <div className="drive-detail">
      <DetailHeader
        source="google-drive"
        accountLabel={detail.accountLabel}
        context={detail.context}
        facts={[detail.mimeType]}
        title={detail.title ?? 'Untitled file'}
        timestamp={detail.timestamp}
      />
      {detail.description ? <p className="drive-detail__description">{detail.description}</p> : null}
      <dl className="drive-detail__metadata">
        <div>
          <dt>Type</dt>
          <dd>{detail.mimeType || 'Not reported'}</dd>
        </div>
        <div>
          <dt>Owner</dt>
          <dd>{detail.ownerNames.join(', ') || detail.ownerEmails.join(', ') || 'Not reported'}</dd>
        </div>
        <div>
          <dt>Folder</dt>
          <dd>{detail.parentNames.join(' / ') || 'Not reported'}</dd>
        </div>
        <div>
          <dt>Modified</dt>
          <dd>{detail.modifiedAt ? formatRecordDate(detail.modifiedAt, false) : 'Not reported'}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{detail.size === null ? 'Not reported' : `${detail.size.toLocaleString()} bytes`}</dd>
        </div>
      </dl>
      <p className="drive-detail__provenance">Brief stores this file’s metadata. The document stays in Google Drive.</p>
      <section className="drive-detail__preview-region" aria-label="Drive preview">
        <h3>Preview</h3>
        <div className="drive-detail__preview">
          {shownPreview === null ? (
            <p role="status">Loading preview…</p>
          ) : shownPreview.kind === 'image' ? (
            <figure>
              <img
                src={shownPreview.url}
                alt="Google Drive file thumbnail"
                onError={() =>
                  setPreview({
                    fileId: detail.id,
                    value: { kind: 'unavailable', reason: 'Preview could not be displayed' },
                  })
                }
              />
              <figcaption>{shownPreview.label}</figcaption>
            </figure>
          ) : shownPreview.kind === 'cells' ? (
            <>
              <p>{shownPreview.label}</p>
              <div className="drive-detail__table-scroll">
                <table>
                  <tbody>
                    {shownPreview.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) => (
                          <td key={j}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p>{shownPreview.reason}. Open the file in Google Drive to view it.</p>
          )}
        </div>
        <p className="drive-detail__preview-note">Preview fetched from Google Drive on demand and held temporarily.</p>
      </section>
      <ReaderSourceLink label="Open in Google Drive" onOpen={() => void open()}>
        <Button onClick={() => void open()}>Open in Google Drive</Button>
      </ReaderSourceLink>
      {openFailedFor === detail.id ? <p role="alert">Could not open this file in the browser.</p> : null}
      <ImportDetails fields={detail.fields} />
    </div>
  );
}
