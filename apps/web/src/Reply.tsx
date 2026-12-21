import { lazy, Suspense } from "react";
import Markdown, { type Components } from "react-markdown";
import gfm from "remark-gfm";

const CodeTokens = lazy(() => import("./CodeTokens"));
const components: Components = {
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ alt }) => <span>{alt}</span>,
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

export function Reply({ text, error }: { text: string; error?: boolean }) {
  return (
    <div className={"markdown" + (error ? " red" : "")}>
      <Markdown remarkPlugins={[gfm]} components={components}>
        {text}
      </Markdown>
    </div>
  );
}
