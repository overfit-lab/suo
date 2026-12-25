import { lazy, memo, Suspense } from "react";
import Markdown, { type Components } from "react-markdown";
import gfm from "remark-gfm";

const CodeTokens = lazy(() => import("../shared/CodeTokens"));
const REMARK_PLUGINS = [gfm];

function safeImageSrc(src: unknown): string | undefined {
  if (typeof src !== "string") return undefined;
  const trimmed = src.trim();
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("blob:")
  )
    return trimmed;
  return undefined;
}

const components: Components = {
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }) => {
    const safe = safeImageSrc(src);
    if (!safe) return <span>{alt}</span>;
    return <img src={safe} alt={alt ?? ""} loading="lazy" />;
  },
  code: ({ node, children, className, ...props }) => {
    const language = className?.match(/\blanguage-(\S+)/)?.[1].toLowerCase();
    if (!language || typeof children !== "string")
      return (
        <code {...props} className={className}>
          {children}
        </code>
      );
    return (
      <code {...props} className={className} data-suo-slot="syntax">
        <Suspense fallback={children}>
          <CodeTokens language={language} source={children} />
        </Suspense>
      </code>
    );
  },
};

export const Reply = memo(function Reply({
  text,
  error,
}: {
  text: string;
  error?: boolean;
}) {
  return (
    <div className={"markdown" + (error ? " red" : "")}>
      <Markdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {text}
      </Markdown>
    </div>
  );
});
