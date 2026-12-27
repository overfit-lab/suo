import {
  isValidElement,
  lazy,
  memo,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, Copy } from "lucide-react";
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

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return extractText(node.props.children);
  return "";
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    const raw = extractText(children).replace(/\n$/, "");
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      if (timer.current !== undefined) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="codeblock" data-suo-slot="codeblock">
      <button
        type="button"
        className="codeblock-copy"
        aria-label={copied ? "已复制代码" : "复制代码"}
        title={copied ? "已复制" : "复制代码"}
        onClick={() => void copy()}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </button>
      <pre>{children}</pre>
    </div>
  );
}

const components: Components = {
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  img: ({ src, alt }) => {
    const safe = safeImageSrc(src);
    if (!safe) return <span>{alt}</span>;
    return <img src={safe} alt={alt ?? ""} loading="lazy" />;
  },
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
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
