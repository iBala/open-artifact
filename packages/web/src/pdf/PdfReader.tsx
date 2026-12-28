import type { ReaderProps } from '../types/registry';
import { PdfViewer } from './PdfViewer';

export default function PdfReader({ artifactId }: ReaderProps) {
  return (
    <PdfViewer
      artifactId={artifactId}
      title="PDF"
      content=""
      threads={[]}
      activeThreadId={null}
      revealCount={0}
      canComment={false}
      commenting={false}
      blockCopy={false}
      onFocusThread={() => {}}
      onRevealThread={() => {}}
      onThreadsChanged={() => {}}
    />
  );
}
