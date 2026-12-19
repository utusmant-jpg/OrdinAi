import { useState } from 'react';

import type { LibraryFile } from '../workspace-state';

export function RelinkOriginal({
  file,
  onRelinked,
}: {
  file: LibraryFile;
  onRelinked: () => void;
}) {
  const [relinking, setRelinking] = useState(false);
  const [notice, setNotice] = useState('');
  if (!file.projectId || !window.ordinDiscovery?.relinkOriginal) return null;
  const projectId = file.projectId;
  const chooseReplacement = async () => {
    if (relinking) return;
    setRelinking(true);
    setNotice('');
    try {
      const result = await window.ordinDiscovery?.relinkOriginal?.(
        projectId,
        file.id
      );
      if (result?.ok && result.value === true) onRelinked();
      else if (result?.ok && result.value === 'canceled')
        setNotice('Nothing was changed. Ordin still points to the old place.');
      else if (result?.ok)
        setNotice(
          'That is a different file. Choose the exact file that was first added to this case.'
        );
      else
        setNotice(
          result?.error ?? 'Ordin could not check the file you chose. Try again.'
        );
    } finally {
      setRelinking(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="o-btn"
        disabled={relinking}
        title="Use this when the file was moved or renamed on this computer"
        onClick={() => void chooseReplacement()}
      >
        {relinking ? 'Checking the file…' : 'Show Ordin where the file is'}
      </button>
      {notice && (
        <p className="odi-relink-notice" role="status">
          {notice}
        </p>
      )}
    </>
  );
}
