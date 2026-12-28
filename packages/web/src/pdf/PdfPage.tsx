import type { LiveEditorProps } from '../types/registry';
import { PdfViewer } from './PdfViewer';

export default function PdfPage(props: LiveEditorProps) {
  const blockCopy = props.artifact.reading?.blockCopy === true && !props.isOwner && !props.artifact.youMay?.edit;
  return (
    <PdfViewer
      artifactId={props.artifact.id}
      title={props.artifact.title}
      content={props.artifact.content}
      threads={props.threads}
      activeThreadId={props.activeThreadId}
      revealCount={props.revealCount}
      canComment={props.canComment}
      commenting={props.commenting}
      blockCopy={blockCopy}
      onFocusThread={props.onFocusThread}
      onRevealThread={props.onRevealThread}
      onThreadsChanged={props.onThreadsChanged}
    />
  );
}
