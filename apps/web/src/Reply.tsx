import Markdown from "react-markdown";
import gfm from "remark-gfm";
export function Reply({ text, error }: { text: string; error?: boolean }) {
  return (
    <div className={"markdown" + (error ? " red" : "")}>
      <Markdown
        remarkPlugins={[gfm]}
        components={{
          a: ({ node, ...props }) => (
            <a {...props} target="_blank" rel="noreferrer" />
          ),
          img: ({ alt }) => <span>{alt}</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
