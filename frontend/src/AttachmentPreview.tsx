/// <reference types="vite/client" />
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import "./lifeAdmin.css";

export type PreviewFile = { url: string; filename: string; label: string };

export function AttachmentPreview({
  file,
  close,
}: {
  file: PreviewFile;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("Loading preview…");
  const [zoom, setZoom] = useState(false);
  const unavailable =
    "Preview unavailable. Download the original to open it locally.";

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const controller = new AbortController();
    const { signal } = controller;
    let destroy: (() => void) | undefined;
    async function load() {
      const response = await fetch(file.url, {
        signal,
        mode: "same-origin",
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) throw Error();
      const data = await response.arrayBuffer();
      // Never navigate to uploaded bytes or mount document scripts, links or forms.
      if (/\.pdf$/i.test(file.filename)) {
        const [viewer, worker] = await Promise.all([
          import("pdfjs-dist/legacy/build/pdf.mjs"),
          import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
        ]);
        if (signal.aborted) return;
        viewer.GlobalWorkerOptions.workerSrc = worker.default;
        const task = viewer.getDocument({
          data,
          enableXfa: false,
          useWasm: false,
          useWorkerFetch: false,
          maxImageSize: 32000000,
        });
        destroy = () => {
          void task.destroy().catch(() => {});
        };
        const document = await task.promise;
        if (!signal.aborted) setPdf(document);
      } else {
        const bitmap = await createImageBitmap(new Blob([data]));
        try {
          if (signal.aborted) return;
          const surface = canvas.current!;
          const scale = Math.min(
            1,
            3000 / Math.max(bitmap.width, bitmap.height),
          );
          surface.width = Math.max(1, Math.round(bitmap.width * scale));
          surface.height = Math.max(1, Math.round(bitmap.height * scale));
          surface
            .getContext("2d")!
            .drawImage(bitmap, 0, 0, surface.width, surface.height);
          setStatus("");
        } finally {
          bitmap.close();
        }
      }
    }
    load().catch(() => {
      if (!signal.aborted) setStatus(unavailable);
    });
    return () => {
      controller.abort();
      destroy?.();
      modal.close();
    };
  }, [file]);

  useEffect(() => {
    if (!pdf) return;
    let active = true;
    let cancel: (() => void) | undefined;
    async function paint(document: PDFDocumentProxy) {
      setStatus("Rendering page…");
      const sheet = await document.getPage(page);
      if (!active) return;
      const size = sheet.getViewport({ scale: 1 });
      const viewport = sheet.getViewport({
        scale: Math.min(2000 / size.width, 3000 / size.height),
      });
      const surface = canvas.current!;
      surface.width = Math.ceil(viewport.width);
      surface.height = Math.ceil(viewport.height);
      const task = sheet.render({ canvas: surface, viewport });
      cancel = () => task.cancel();
      await task.promise;
      if (active) setStatus("");
    }
    paint(pdf).catch(() => {
      if (active) setStatus(unavailable);
    });
    return () => {
      active = false;
      cancel?.();
    };
  }, [pdf, page]);

  return (
    <dialog
      ref={dialog}
      className="la-dialog file-preview"
      aria-labelledby="preview-heading"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      onCancel={close}
    >
      <div className="la-dialog-surface">
        <header className="la-dialog-head">
          <div className="la-dialog-head-copy">
            <span className="la-kicker">DOCUMENT PREVIEW</span>
            <h2 id="preview-heading">{file.label}</h2>
          </div>
          <button type="button" className="la-btn-secondary" onClick={close}>
            Close preview
          </button>
        </header>

        <div className="la-preview-toolbar">
          <a className="la-btn-secondary" download href={file.url}>
            Download {file.filename}
          </a>
          <div className="la-preview-nav">
            {pdf && (
              <>
                <button
                  type="button"
                  className="la-btn-secondary"
                  disabled={page === 1}
                  onClick={() => setPage(page - 1)}
                >
                  Previous page
                </button>
                <span className="la-preview-page-count" aria-live="polite">
                  Page {page} of {pdf.numPages}
                </span>
                <button
                  type="button"
                  className="la-btn-secondary"
                  disabled={page === pdf.numPages}
                  onClick={() => setPage(page + 1)}
                >
                  Next page
                </button>
              </>
            )}
            {!status && (
              <button
                type="button"
                className="la-btn-secondary"
                onClick={() => setZoom(!zoom)}
              >
                {zoom ? "Fit width" : "Zoom in"}
              </button>
            )}
          </div>
        </div>

        <div className="la-preview-status" role="status">
          {status}
        </div>
        <div
          className="preview-scroll la-preview-scroll"
          tabIndex={0}
          aria-label="Document preview"
          role="region"
          key={page}
        >
          <canvas
            ref={canvas}
            role="img"
            aria-label={file.label + (pdf ? " · page " + page : "")}
            hidden={!!status}
            style={{ width: zoom ? "200%" : "100%" }}
          />
        </div>
      </div>
    </dialog>
  );
}
