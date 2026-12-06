import { Button } from '../components/ui/button';
import { useCallback, useContext, useEffect } from 'react';
import { AssistantScreenSource } from '../lib/assistantDraft';
import { useLocation, useParams } from 'react-router-dom';
import { isBrandId } from '../../../shared/web/sourceBrands';
import { INSPECTION_SOURCES, type AccountContentRequest } from '../../../shared/web/sourceInspection';
import { brief } from '../lib/brief';
import { InspectedContentReader } from '../components/content-detail/InspectedContentReader';
import { useInspectedContent } from '../lib/useInspectedContent';
import { RetainedRecordScope } from '../lib/retainedRecordScope';
import { useNavigationNavigate, useOptionalNavigationHistory } from '../lib/navigationHistoryContext.js';
/** `/content/:id`: loads one item and hands it to its source's own detail view. */
export function InspectedContentPage(): JSX.Element {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  if (!params.has('scopeBrand') && !params.has('scopeAccount')) return <RecordView />;
  const brand = params.get('scopeBrand'),
    key = params.get('scopeAccount');
  const sourceParam = params.get('source');
  const source =
    sourceParam === null || sourceParam === 'all' ? 'all' : INSPECTION_SOURCES.find((value) => value === sourceParam);
  if (!isBrandId(brand) || !key || !source)
    return (
      <main>
        <p role="status">This account is not available in Content.</p>
      </main>
    );
  return <RecordView key={search} scope={{ brand, key, source }} returnTo={'/content' + search} />;
}

function RecordView({
  scope,
  returnTo,
}: {
  scope?: Pick<AccountContentRequest, 'brand' | 'key' | 'source'>;
  returnTo?: string;
}): JSX.Element {
  const { id } = useParams<{ id: string }>(),
    navigate = useNavigationNavigate('root');
  const { brand, key, source } = scope ?? {};
  const loadScoped = useCallback(
    (recordId: string, lane: 'foreground' | 'background' = 'foreground') =>
      brand && key
        ? brief(lane).inspectContent(recordId, { brand, key, ...(source ? { source } : {}) })
        : Promise.resolve(null),
    [brand, key, source],
  );
  const inspection = useInspectedContent(id, 'content', undefined, scope ? loadScoped : undefined);
  const setScreenSource = useContext(AssistantScreenSource);
  useEffect(() => {
    setScreenSource(inspection.detail?.source ?? null);
    return () => setScreenSource(null);
  }, [inspection.detail?.source, setScreenSource]);
  const navigationHistory = useOptionalNavigationHistory();
  useEffect(() => {
    if (inspection.detail?.title) navigationHistory?.setLabel(inspection.detail.title);
  }, [inspection.detail?.title, navigationHistory?.setLabel]);
  const back = () => {
    navigate(returnTo ?? `/content?source=${inspection.detail?.source ?? 'gmail'}`);
  };
  return (
    <main className="page page--content" data-testid="content-detail">
      {!navigationHistory?.back && (
        <Button className="content-detail__back" onClick={back}>
          ← Content
        </Button>
      )}
      <RetainedRecordScope.Provider value={true}>
        <InspectedContentReader inspection={inspection} recordId={id} />
      </RetainedRecordScope.Provider>
    </main>
  );
}
