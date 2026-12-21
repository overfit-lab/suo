import { memo, type ReactNode } from "react";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { languages } from "./codeLanguages";

export default memo(function CodeTokens({
  language,
  source,
}: {
  language: string;
  source: string;
}) {
  if (!Object.hasOwn(languages, language)) return source;
  const { parser } = languages[language as keyof typeof languages];
  const parts: ReactNode[] = [];
  let cursor = 0;
  highlightTree(
    parser.parse(source),
    classHighlighter,
    (from, to, className) => {
      if (from > cursor) parts.push(source.slice(cursor, from));
      parts.push(
        <span key={from} className={className}>
          {source.slice(from, to)}
        </span>,
      );
      cursor = to;
    },
  );
  parts.push(source.slice(cursor));
  return parts;
});
