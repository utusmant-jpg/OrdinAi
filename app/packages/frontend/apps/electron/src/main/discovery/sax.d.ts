declare module 'sax' {
// sax has no bundled TypeScript declarations. Limit this worker to the
// strict, non-resolving streaming API used for Cellebrite report.xml.
type SaxReader = {
  onopentag: (tag: {
    name: string;
    attributes: Record<string, string>;
  }) => void;
  onclosetag: () => void;
  ondoctype: () => void;
  onerror: (error: Error) => void;
  ontext: (s: string) => void;
  oncdata: (s: string) => void;
  write: (s: string) => void;
  close: () => void;
};
export function parser(strict:true, options:{strictEntities:true}): SaxReader;
}
