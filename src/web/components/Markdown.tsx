import DOMPurify from "dompurify";
import { useMemo } from "react";
import { marked } from "marked";

/**
 * Progressive markdown rendering (docs/10): assistant answers stream as
 * markdown prose; each state update re-parses the accumulated text with
 * marked and sanitizes the HTML with DOMPurify in the browser before it is
 * ever injected. Native headings/lists carry the docs/10 structure.
 */
export function Markdown({ text }: { text: string }) {
  const html = useMemo(
    () => DOMPurify.sanitize(marked.parse(text, { async: false }) as string),
    [text],
  );
  return (
    <div
      className="mentor-md text-sm leading-6 text-ink"
      data-testid="msg-markdown"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
