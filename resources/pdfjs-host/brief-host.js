/* Host policy for the pinned upstream viewer. */
const knowledgeMode = new URL(location.href).searchParams.get('briefMode') === 'knowledge';
if (knowledgeMode) document.documentElement.classList.add('brief-pdf-knowledge');
document.addEventListener('webviewerloaded', () => {
  const options = window.PDFViewerApplicationOptions;
  for (const [key, value] of Object.entries({
    disablePreferences: true,
    defaultUrl: '',
    enableScripting: false,
    enableXfa: false,
    annotationEditorMode: -1,
    enableSignatureEditor: false,
    enableAltText: false,
    enableAltTextModelDownload: false,
    supportsDownloading: false,
    supportsPrinting: false,
    externalLinkTarget: 2,
  })) options.set(key, value);
  // The complete generic viewer emits localized errors but has no error panel.
  // User-approved host adapter: Electron supplies the native alert dialog.
  window.PDFViewerApplication.initializedPromise.then(() => {
    const app = window.PDFViewerApplication;
    app.eventBus.on('documentloaded', () => console.info('brief-pdf:complete'));
    const password = document.getElementById('passwordDialog');
    if (password) new MutationObserver(() => console.info(password.open ? 'brief-pdf:password-open' : 'brief-pdf:password-closed')).observe(password, {attributes: true, attributeFilter: ['open']});
    window.PDFViewerApplication.eventBus.on('documenterror', ({message}) => {
      if (knowledgeMode) console.info('brief-pdf:error');
      else {
        console.info('brief-pdf:complete');
        window.alert(message);
      }
    });
    if (knowledgeMode) {
      const container = document.getElementById('viewerContainer');
      const footer = document.createElement('div');
      footer.id = 'briefFooter';
      footer.setAttribute('role', 'toolbar');
      footer.setAttribute('aria-label', 'PDF navigation');
      document.getElementById('toolbarContainer')?.append(footer);
      for (const id of ['previous', 'pageNumber', 'numPages', 'next']) {
        const control = document.getElementById(id);
        if (control) footer.append(control);
      }
      const source = new URL(location.href).searchParams.get('briefPosition');
      let initial = null;
      try {
        const value = source && JSON.parse(source);
        if (value && Number.isSafeInteger(value.page) && value.page >= 1 && value.page <= 100000 &&
            Number.isFinite(value.offset) && value.offset >= 0 && value.offset <= 1 &&
            (typeof value.scale === 'number'
              ? Number.isFinite(value.scale) && value.scale >= 0.1 && value.scale <= 10
              : ['page-width', 'page-fit', 'auto', 'page-actual'].includes(value.scale))) initial = value;
      } catch { /* A bad position starts at the first page. */ }
      const fit = document.createElement('button');
      fit.id = 'briefFitWidth';
      fit.type = 'button';
      fit.textContent = 'Fit width';
      fit.setAttribute('aria-label', 'Fit width');
      fit.addEventListener('click', () => { app.pdfViewer.currentScaleValue = 'page-width'; });
      footer.append(fit);
      let reportTimer;
      const report = () => {
        if (!container || !app.pdfViewer.pdfDocument) return;
        const page = app.pdfViewer.currentPageNumber;
        const element = document.querySelector(`.page[data-page-number="${page}"]`);
        const offset = element && element.clientHeight > 0
          ? Math.max(0, Math.min(1, (container.scrollTop - element.offsetTop) / element.clientHeight)) : 0;
        const rawScale = app.pdfViewer.currentScaleValue;
        const numberScale = Number(rawScale);
        const scale = Number.isFinite(numberScale) && numberScale >= 0.1 && numberScale <= 10
          ? numberScale : ['page-width', 'page-fit', 'auto', 'page-actual'].includes(rawScale) ? rawScale : 'auto';
        if (Number.isSafeInteger(page) && page >= 1 && page <= 100000)
          console.info('brief-pdf:position:' + JSON.stringify({page, scale, offset}));
      };
      const queueReport = () => { clearTimeout(reportTimer); reportTimer = setTimeout(report, 100); };
      container?.addEventListener('scroll', queueReport, {passive: true});
      for (const name of ['pagechanging', 'scalechanging', 'updateviewarea']) app.eventBus.on(name, queueReport);
      app.eventBus.on('documentloaded', () => {
        if (initial) {
          app.pdfViewer.currentScaleValue = initial.scale;
          app.pdfViewer.currentPageNumber = Math.min(initial.page, app.pdfViewer.pagesCount);
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const page = document.querySelector(`.page[data-page-number="${app.pdfViewer.currentPageNumber}"]`);
            if (container && page) container.scrollTop = page.offsetTop + initial.offset * page.clientHeight;
            queueReport();
          }));
        } else queueReport();
      });
    }
  });
});
// The attachment-specific window has no general file-open or drop authority.
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && ['o', 'p', 's'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
for (const name of ['dragover', 'drop']) document.addEventListener(name, event => {
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

// A locked host script records only real pointer/keyboard activation. Main
// consumes this once before opening an allowed link in the system browser.
document.addEventListener('click', event => {
  if (!event.isTrusted) return;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (link) window.__briefPdfLinkAction = {url: link.href, time: Date.now()};
}, true);
