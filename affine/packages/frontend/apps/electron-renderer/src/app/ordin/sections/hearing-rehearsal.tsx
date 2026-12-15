import './hearing-rehearsal.css';

import { useEffect, useRef, useState } from 'react';

import type { LibraryFile } from '../workspace-state';
import type { HearingExhibit } from './defense-record';
import { BoundedPdf, presentationUrl } from './presentation-page';
import {
  approvedMedia,
  approvedPage,
  presentationKind,
} from './presentation-rules';
import { Btn as Button } from './review-suite-ui';

type Preview =
  | { page: number }
  | { src: string; kind: 'frame' | 'audio' | 'video' }
  | { error: string };

function PrivatePreview({
  file,
  item,
  projectId,
  onEnd,
}: {
  file?: LibraryFile;
  item: HearingExhibit;
  projectId: string;
  onEnd: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();
  const fileId = file?.id,
    fileProject = file?.projectId,
    name = file?.name;
  useEffect(() => {
    let active = true;
    let lease: string | undefined;
    setPreview(undefined);
    const prepare = async (): Promise<Preview> => {
      const missing = {
        error:
          'The original could not be verified. Open it in Files to check the link.',
      };
      if (
        !fileId ||
        !name ||
        fileProject !== projectId ||
        fileId !== item.fileId
      )
        return missing;
      const check = await window.ordinDiscovery?.originalDigest?.(
        projectId,
        fileId
      );
      if (!check?.ok || check.value !== item.digest || !active) return missing;
      const kind = presentationKind(name);
      if (kind === 'pdf') {
        const page = approvedPage(item.locator);
        return page
          ? { page }
          : { error: 'Choose a single page for rehearsal.' };
      }
      if (!kind) return { error: 'Choose a PDF page or recording.' };
      const { approval } = approvedMedia(item.locator, kind);
      if (!approval)
        return { error: 'Select a recording interval or a video frame.' };
      const opened = await window.ordinRecordings?.openPreview?.({
        projectId,
        fileId: item.fileId,
        start: approval.start,
        track: approval.track,
        ...(approval.mode === 'frame'
          ? { frame: true }
          : { end: approval.end }),
      });
      if (!opened?.ok)
        return {
          error:
            'This excerpt could not be opened. Check the interval in Files.',
        };
      if (!active) {
        void window.ordinRecordings
          ?.closePreview?.(opened.value)
          ?.catch(() => {});
        return missing;
      }
      lease = opened.value;
      return {
        kind: approval.mode === 'frame' ? 'frame' : kind,
        src: presentationUrl({ id: fileId, projectId }, lease, approval),
      };
    };
    void prepare().then(
      value => {
        if (active) setPreview(value);
      },
      () => {
        if (active) setPreview({ error: 'Check the original in Files.' });
      }
    );
    return () => {
      active = false;
      if (lease)
        void window.ordinRecordings?.closePreview?.(lease)?.catch(() => {});
    };
  }, [
    fileId,
    name,
    file?.updatedAt,
    fileProject,
    item.digest,
    item.fileId,
    item.locator,
    projectId,
  ]);
  const failed = () =>
    setPreview({
      error: 'Could not open this excerpt. Check the original in Files.',
    });
  if (!preview) return <p role="status">Checking original…</p>;
  if ('error' in preview) return <p role="status">{preview.error}</p>;
  if ('page' in preview)
    return (
      <BoundedPdf
        rehearsal
        file={{ id: item.fileId, projectId }}
        page={preview.page}
      />
    );
  if (preview.kind === 'frame')
    return (
      <img alt="Private frame preview" src={preview.src} onError={failed} />
    );
  const Tag = preview.kind;
  return (
    <Tag
      src={preview.src}
      controls
      aria-label="Private clip preview"
      onError={failed}
      onEnded={onEnd}
    />
  );
}

export function HearingRehearsal({
  projectId,
  files,
  exhibits,
  index,
  choose,
}: {
  projectId: string;
  files: LibraryFile[];
  exhibits: HearingExhibit[];
  index: number;
  choose: (index: number) => void;
}) {
  const item = exhibits[index];
  const file = files.find(f => f.id === item.fileId);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);
  return (
    <div
      className="ordin-rehearsal"
      role="region"
      aria-label="Private rehearsal"
      ref={ref}
    >
      <div className="ordin-hearing-tools">
        <strong>
          Private rehearsal · {index + 1} of {exhibits.length}
        </strong>
        <Button variant="plain" onClick={() => choose(-1)}>
          End rehearsal
        </Button>
      </div>
      <div className="ordin-rehearsal-stage">
        <PrivatePreview
          key={JSON.stringify([
            projectId,
            item.id,
            item.digest,
            item.locator,
            file?.updatedAt,
          ])}
          item={item}
          file={file}
          projectId={projectId}
          onEnd={() => {
            if (index + 1 < exhibits.length) choose(index + 1);
          }}
        />
      </div>
      <div className="ordin-hearing-tools">
        <Button
          variant="secondary"
          disabled={!index}
          onClick={() => choose(index - 1)}
        >
          Previous
        </Button>
        <span>
          {file?.name} · {item.locator}
        </span>
        <Button
          variant="secondary"
          disabled={index + 1 === exhibits.length}
          onClick={() => choose(index + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
